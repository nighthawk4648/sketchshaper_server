import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import { AuthError } from "../auth/auth.service.mjs";
import { countsByDay, fillDownloadDays } from "../asset/downloadDays.mjs";
import { countDay } from "../dashboard/record.mjs";

const KEEP_DAYS = 30;
const THUMB_SIZE = 200;
const DAY = 24 * 60 * 60 * 1000;
// Guesses that name a thing we have or could make; "off" is a person, a street and so on
const SUBJECTS = ["have", "missing"];

// Rows created before this are deleted
export const purgeBefore = (now = new Date()) => new Date(now.getTime() - KEEP_DAYS * DAY);

// Called after the answer is sent: never throws, logs no picture data
export async function recordPhotoSearch({ buffer, area, siteUserId, ...facts }) {
  try {
    const thumb = await sharp(buffer, { limitInputPixels: 50_000_000 })
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 70 })
      .toBuffer();
    await prisma.photoSearch.create({ data: { ...facts, area, thumb, site_user_id: siteUserId } });
    if (SUBJECTS.includes(facts.guess_kind)) {
      const user = siteUserId && (await prisma.siteUser.findUnique({ where: { id: siteUserId }, select: { is_test: true } }));
      if (!user?.is_test) await countDay("photo", facts.guess);
    }
  } catch (error) {
    console.error("[photo-search-log]", error.message);
  }
}

// Newest first; never selects the pictures
const OUTCOMES = ["results", "not_in_catalog", "no_match"];

// Without `withMembers` nobody is named and the member filter is ignored
export async function listPhotoSearches({ page = 1, limit = 20, guess = "", outcome = "", member = "" } = {}, { withMembers = true } = {}) {
  // The same 30-day window as the stats
  const where = {
    created_at: { gte: purgeBefore() },
    ...(guess && { guess: String(guess) }),
    ...(OUTCOMES.includes(outcome) && { outcome }),
    // Anything that is not an id matches nobody, rather than showing everyone's searches
    ...(withMembers && member && { site_user_id: /^\d{1,9}$/.test(member) ? Number(member) : 0 }),
  };
  const take = Math.min(Math.max(parseInt(limit) || 20, 1), 100);
  const safePage = Math.max(parseInt(page) || 1, 1);
  const [rows, total] = await Promise.all([
    prisma.photoSearch.findMany({
      where,
      omit: { thumb: true, site_user_id: true },
      include: { site_user: { select: { id: true, name: true, email: true } } },
      orderBy: { created_at: "desc" },
      skip: (safePage - 1) * take,
      take,
    }),
    prisma.photoSearch.count({ where }),
  ]);
  const result = rows.map(({ site_user, ...row }) => ({ ...row, member: withMembers ? site_user : null }));
  return { result, pagination: { total, totalPages: Math.ceil(total / take) || 1, currentPage: safePage, limit: take } };
}

export async function photoSearchStats() {
  const since = purgeBefore();
  const where = { created_at: { gte: since } };
  const [guesses, outcomes, offTopic, missing, perDay] = await Promise.all([
    prisma.photoSearch.groupBy({ by: ["guess", "guess_kind"], where, _count: { _all: true }, orderBy: { _count: { guess: "desc" } } }),
    prisma.photoSearch.groupBy({ by: ["outcome"], where, _count: { _all: true } }),
    // A guess that was unsure still searched and may have shown results, so only "off" without results counts
    prisma.photoSearch.count({ where: { ...where, guess_kind: "off", outcome: { not: "results" } } }),
    prisma.photoSearch.groupBy({ by: ["guess"], where: { ...where, outcome: "not_in_catalog" }, _count: { _all: true }, orderBy: { _count: { guess: "desc" } } }),
    countsByDay("PhotoSearch", since),
  ]);
  return {
    guesses: guesses.map((g) => ({ guess: g.guess, guess_kind: g.guess_kind, count: g._count._all })),
    outcomes: outcomes.map((o) => ({ outcome: o.outcome, count: o._count._all })),
    days: KEEP_DAYS,
    total: outcomes.reduce((sum, o) => sum + o._count._all, 0),
    offTopic,
    notInCatalog: missing.map((g) => ({ guess: g.guess, count: g._count._all })),
    byDay: fillDownloadDays(perDay, new Date(), KEEP_DAYS, { clipToFirst: false }),
  };
}

export async function photoSearchThumb(id) {
  const row = /^\d+$/.test(String(id)) ? await prisma.photoSearch.findUnique({ where: { id: Number(id) }, select: { thumb: true } }) : null;
  if (!row) throw new AuthError("Photo search not found", 404);
  return row.thumb;
}

const purge = () =>
  prisma.photoSearch.deleteMany({ where: { created_at: { lt: purgeBefore() } } }).catch((error) => console.error("[photo-search-purge]", error.message));

export function startPhotoSearchPurge() {
  setTimeout(purge, 5000).unref();
  setInterval(purge, DAY).unref();
}
