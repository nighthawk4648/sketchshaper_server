import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import { AuthError } from "../auth/auth.service.mjs";
import { countDay } from "../dashboard/record.mjs";
import { startOf } from "../dashboard/range.mjs";
import { ANSWER_WHERE, answerOf, buildReport, downloadMatcher, reportRange, toldWrong } from "./photoReport.mjs";
import { pageParams } from "../../utils/pageParams.mjs";

const KEEP_DAYS = 30;
const THUMB_SIZE = 200;
const PHOTO_SIZE = 768;
const MAX_DELETE = 100;
const FIT = { fit: "inside", withoutEnlargement: true };
const DAY = 24 * 60 * 60 * 1000;
// Guesses that name a thing we have or could make; "off" is a person, a street and so on
const SUBJECTS = ["have", "missing"];

// Rows created before this are deleted
export const purgeBefore = (now = new Date()) => new Date(now.getTime() - KEEP_DAYS * DAY);

// Called after the answer is sent: never throws, logs no picture data
export async function recordPhotoSearch({ buffer, area, siteUserId, ...facts }) {
  try {
    // Decoded once, turned upright: both copies are made from these pixels
    const { data, info } = await sharp(buffer, { limitInputPixels: 50_000_000 }).rotate().resize(PHOTO_SIZE, PHOTO_SIZE, FIT).raw().toBuffer({ resolveWithObject: true });
    const { width, height, channels } = info;
    const webp = (size, quality) => sharp(data, { raw: { width, height, channels } }).resize(size, size, FIT).webp({ quality }).toBuffer();
    const [thumb, photo] = await Promise.all([webp(THUMB_SIZE, 70), webp(PHOTO_SIZE, 80)]);
    await prisma.photoSearch.create({ data: { ...facts, area, thumb, photo, site_user_id: siteUserId } });
    const user = siteUserId && (await prisma.siteUser.findUnique({ where: { id: siteUserId }, select: { is_test: true } }));
    if (user?.is_test) return;
    await countDay("photo_answer", answerOf(facts));
    if (SUBJECTS.includes(facts.guess_kind)) await countDay("photo", facts.guess);
  } catch (error) {
    console.error("[photo-search-log]", error.message);
  }
}

// The downloads of these searches' members from `since` on, in one query, and since when anyone's are saved
async function downloadsFor(searches, since) {
  const members = [...new Set(searches.map((s) => s.site_user_id).filter(Boolean))];
  const [downloads, oldest] = await Promise.all([
    members.length
      ? prisma.assetDownload.findMany({ where: { site_user_id: { in: members }, created_at: { gte: since } }, select: { site_user_id: true, created_at: true } })
      : [],
    prisma.assetDownload.findFirst({ orderBy: { created_at: "asc" }, select: { created_at: true } }),
  ]);
  return { downloads, savedSince: oldest?.created_at };
}

// Newest first, only the ones whose photo is still there; never selects the pictures.
// Without `withMembers` nobody is named and the member filter is ignored
export async function listPhotoSearches({ page = 1, limit = 20, guess = "", answer = "", member = "" } = {}, { withMembers = true } = {}) {
  const where = {
    created_at: { gte: startOf(reportRange().from) }, // the same days as the report
    thumb: { not: null },
    ...(guess && { guess: String(guess) }),
    ...(Object.hasOwn(ANSWER_WHERE, answer) && ANSWER_WHERE[answer]),
    // Anything that is not an id matches nobody, rather than showing everyone's searches
    ...(withMembers && member && { site_user_id: /^\d{1,9}$/.test(member) ? Number(member) : 0 }),
  };
  const take = Math.min(Math.max(parseInt(limit) || 20, 1), 100);
  const { page: safePage } = pageParams({ page, limit: take });
  const [rows, total] = await Promise.all([
    prisma.photoSearch.findMany({
      where,
      omit: { thumb: true, photo: true, site_user_id: true },
      include: { site_user: { select: { id: true, name: true, email: true } } },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      skip: (safePage - 1) * take,
      take,
    }),
    prisma.photoSearch.count({ where }),
  ]);
  const searches = rows.map((row) => ({ site_user_id: row.site_user?.id, created_at: row.created_at }));
  const { downloads, savedSince } = await downloadsFor(searches, rows.at(-1)?.created_at);
  const match = downloadMatcher(downloads, savedSince);
  const result = rows.map(({ site_user, ...row }, i) => ({
    ...row,
    answer: answerOf(row),
    told_wrong: toldWrong(row),
    ...match(searches[i]),
    member: withMembers ? site_user : null,
  }));
  return { result, pagination: { total, totalPages: Math.ceil(total / take) || 1, currentPage: safePage, limit: take } };
}

export async function photoSearchReport(now = new Date()) {
  const { from, beforeFrom } = reportRange(now);
  const since = startOf(from);
  const answerDays = { kind: "photo_answer" };
  const [searches, first, beforeSums] = await Promise.all([
    prisma.photoSearch.findMany({
      // Deleted photos are counted, test accounts are not
      where: { created_at: { gte: since }, OR: [{ site_user_id: null }, { site_user: { is_test: false } }] },
      select: { created_at: true, area: true, guess: true, guess_kind: true, best_score: true, outcome: true, site_user_id: true },
    }),
    prisma.dayCount.findFirst({ where: answerDays, orderBy: { day: "asc" }, select: { day: true } }),
    prisma.dayCount.groupBy({ by: ["name"], where: { ...answerDays, day: { gte: startOf(beforeFrom), lt: since } }, _sum: { count: true } }),
  ]);
  return buildReport({
    searches,
    ...(await downloadsFor(searches, since)),
    firstCounted: first?.day,
    beforeSums: beforeSums.map((row) => ({ name: row.name, count: row._sum.count })),
    now,
  });
}

const isId = (n) => Number.isInteger(n) && n > 0 && n <= 2147483647; // ids are INT columns

// `size` "photo" is the large one, which older rows do not have
export async function photoSearchPicture(id, size) {
  const number = /^\d+$/.test(String(id)) ? Number(id) : 0;
  const row = isId(number) ? await prisma.photoSearch.findUnique({ where: { id: number }, select: { thumb: true, photo: size === "photo" } }) : null;
  const picture = row?.photo ?? row?.thumb;
  if (!picture) throw new AuthError("Photo search not found", 404);
  return picture;
}

// The row stays for the numbers, only its pictures go. `count`: how many still had them
export async function deletePhotoSearches(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_DELETE || !ids.every(isId)) {
    throw new AuthError("ids must be a list of photo search ids.", 400);
  }
  const { count } = await prisma.photoSearch.updateMany({ where: { id: { in: ids }, thumb: { not: null } }, data: { thumb: null, photo: null } });
  return { count };
}

const purge = () =>
  prisma.photoSearch.deleteMany({ where: { created_at: { lt: purgeBefore() } } }).catch((error) => console.error("[photo-search-purge]", error.message));

export function startPhotoSearchPurge() {
  setTimeout(purge, 5000).unref();
  setInterval(purge, DAY).unref();
}
