import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import indexRouter from "../../routes/api/index.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { createSession, ADMIN_COOKIE } from "../../utils/session.mjs";
import { DAY, startOf } from "../dashboard/range.mjs";
import { answerOf, buildReport, downloadMatcher, reportRange } from "./photoReport.mjs";
import { purgeBefore, recordPhotoSearch } from "./photoSearch.service.mjs";

// Uses the local dev database: rows are tagged with this run's guess and removed at the end
const stamp = Date.now();
const GUESS = `ps-test-${stamp}`;
const MINUTE = 60_000;
const ago = (ms) => new Date(stamp - ms);
const fakeReq = { ip: "1.1.1.1", get: () => "test" };
const facts = { guess: GUESS, guess_kind: "missing", margin: 0.05, best_score: 0.8, results: 3, first_sub_category: "Chairs", outcome: "not_in_catalog" };

// An admin and the cookie to send as them
const signedInAdmin = async (tag, data) => {
  const user = await prisma.user.create({ data: { email: `${GUESS}-${tag}@example.test`, password: "x", ...data } });
  const { token } = await createSession({ kind: "admin", adminId: user.id, ttlMs: 10 * MINUTE }, fakeReq);
  return { id: user.id, cookie: `${ADMIN_COOKIE}=${token}` };
};
const admin = await signedInAdmin("admin", { full_access: true });
const viewer = await signedInAdmin("viewer", { areas: "photos" }); // no Members area, no delete right
const member = (tag, data) => prisma.siteUser.create({ data: { email: `${GUESS}-${tag}@example.test`, ...data } });

// The real router, so the history is mounted as it is on the server
const app = express();
app.use(express.json());
app.use("/api", indexRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/photo-searches`;
const realError = console.error;
console.error = () => {};

test.after(async () => {
  server.close();
  console.error = realError;
  await prisma.photoSearch.deleteMany({ where: { guess: { startsWith: GUESS } } });
  await prisma.siteUser.deleteMany({ where: { email: { startsWith: GUESS } } }); // their downloads cascade
  await prisma.category.deleteMany({ where: { name: GUESS } });
  await prisma.adminLog.deleteMany({ where: { admin_name: { startsWith: GUESS } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: GUESS } } });
  await prisma.$disconnect();
});

// A body makes it a POST; `who: null` is nobody
const call = (path, { who = admin, body } = {}) =>
  fetch(`${base}${path}`, {
    ...(body && { method: "POST", body: JSON.stringify(body) }),
    headers: { "Content-Type": "application/json", ...(who && { Cookie: who.cookie }) },
  });
const get = async (path, who) => (await (await call(path, { who })).json()).data;

const png = (width, height, channels = 3) =>
  sharp({ create: { width, height, channels, background: { r: 200, g: 50, b: 50, alpha: 0.5 } } }).png().toBuffer();
const make = (data) => prisma.photoSearch.create({ data: { ...facts, area: false, thumb: Buffer.from("x"), ...data } });
const sizeOf = async (bytes) => {
  const { format, width, height } = await sharp(bytes).metadata();
  return [format, width, height];
};

// Records a search with the day counts caught instead of written: those rows are shared with the real ones
async function record(search) {
  const counted = [];
  const real = prisma.$executeRaw;
  prisma.$executeRaw = async (_sql, _by, kind, name) => (counted.push([kind, name]), 1);
  try {
    await recordPhotoSearch(search);
  } finally {
    prisma.$executeRaw = real;
  }
  return counted;
}

// outcome, guess_kind, best_score, answer
const TABLE = [
  ["results", "have", 0.7, "close"],
  ["results", "have", 0.93, "close"],
  ["results", "have", 0.6999, "related"],
  ["results", "have", null, "related"],
  ["results", "missing", 0.8, "close"], // an unsure guess still searched
  ["results", "off", 0.65, "related"],
  ["no_match", "off", null, "off"],
  ["not_in_catalog", "off", 0.8, "off"],
  ["not_in_catalog", "missing", 0.7, "missing"],
  ["no_match", "missing", null, "missing"],
  ["no_match", "have", null, "none"],
  ["not_in_catalog", "have", 0.8, "none"],
];

// Made-up searches for the report, by answer
const NOW = new Date("2026-12-31T12:00:00Z");
const at = (day, time = "10:00:00") => new Date(`${day}T${time}Z`);
const SHAPES = {
  close: { guess_kind: "have", outcome: "results", best_score: 0.8 },
  related: { guess_kind: "have", outcome: "results", best_score: 0.65 },
  none: { guess_kind: "have", outcome: "no_match", best_score: null },
  missing: { guess_kind: "missing", outcome: "not_in_catalog", best_score: 0.65 },
  off: { guess_kind: "off", outcome: "no_match", best_score: null },
};
const search = (guess, answer, more) => ({ guess, area: false, created_at: at("2026-12-30"), site_user_id: null, ...SHAPES[answer], ...more });
const times = (n, ...args) => Array.from({ length: n }, () => search(...args));
const report = (searches, more) => buildReport({ searches, downloads: [], savedSince: at("2026-12-01"), beforeSums: [], now: NOW, ...more });

test("answerOf: every row of the table, close from exactly 0.70", () => {
  for (const [outcome, guess_kind, best_score, answer] of TABLE) {
    assert.equal(answerOf({ outcome, guess_kind, best_score }), answer, `${outcome} ${guess_kind} ${best_score}`);
  }
});

test("purgeBefore is 30 days back", () => {
  assert.equal(purgeBefore(new Date("2026-12-31T00:00:00Z")).toISOString(), "2026-12-01T00:00:00.000Z");
});

test("the report has 30 days, counts every answer, and compares the whole photo with a part of it", () => {
  const zero = { close: 0, related: 0, none: 0, missing: 0, off: 0 };
  const empty = report([]);
  assert.deepEqual([empty.from, empty.to, empty.days.length], ["2026-12-02", "2026-12-31", 30]);
  assert.deepEqual([empty.days[0].day, empty.days.at(-1).day], ["2026-12-02", "2026-12-31"]);
  assert.deepEqual([empty.answers, empty.before, empty.downloaded, empty.improve, empty.missing], [zero, null, null, [], []]);

  const some = report([
    search("chair", "close"),
    search("chair", "close", { area: true }),
    search("chair", "related", { area: true }),
    search("chair", "none", { created_at: at("2026-12-02", "00:00:00") }),
    search("mirror", "missing"),
    search("person", "off"),
    search("chair", "close", { created_at: at("2026-12-01", "23:59:59") }), // the day before the report
  ]);
  assert.deepEqual(some.answers, { close: 2, related: 1, none: 1, missing: 1, off: 1 });
  assert.equal(some.days.length, 30);
  assert.deepEqual([some.days[0], some.days[28]], [
    { day: "2026-12-02", close: 0, related: 0, none: 1 },
    { day: "2026-12-30", close: 2, related: 1, none: 0 },
  ]);
  assert.deepEqual([some.whole, some.part], [{ close: 1, total: 2 }, { close: 1, total: 2 }]);
});

test("improve: 10 searches and a share below the overall one, weakest first, at most 6", () => {
  const subject = (guess, close, total) => [...times(close, guess, "close"), ...times(total - close, guess, "related")];
  const unsure = times(12, "mirror", "related", { guess_kind: "missing" }); // not a subject we have
  assert.deepEqual(report([...subject("lamp", 40, 40), ...subject("vase", 3, 10), ...subject("bed", 0, 9), ...unsure]).improve, [
    { guess: "vase", searches: 10, close: 3, related: 7, none: 0, downloaded: null },
  ]);
  assert.deepEqual(report([...subject("a", 5, 10), ...subject("b", 5, 10)]).improve, []); // level with the overall share is not below it

  const weak = [["e", 5, 10], ["a", 0, 10], ["b", 0, 20], ["c", 1, 10], ["d", 2, 10], ["f", 3, 10], ["g", 4, 10], ["h", 6, 10]];
  const { improve } = report([...subject("lamp", 200, 200), ...weak.flatMap((args) => subject(...args))]);
  assert.deepEqual(improve.map((s) => s.guess), ["b", "a", "c", "d", "f", "g"]); // a and b tie: the busier one first
});

test("missing: most asked first, at most 8, told wrong when at least half were", () => {
  const asked = (guess, wrong, total) => [...times(wrong, guess, "missing", { best_score: 0.7 }), ...times(total - wrong, guess, "missing")];
  const subjects = [["i", 0, 1], ["a", 5, 9], ["b", 4, 8], ["c", 3, 7], ["d", 0, 6], ["e", 0, 5], ["f", 0, 4], ["g", 0, 3], ["h", 0, 2]];
  const { missing } = report(subjects.flatMap((args) => asked(...args)));
  assert.deepEqual(missing.map((m) => [m.guess, m.count, m.told_wrong]), [
    ["a", 9, true], ["b", 8, true], ["c", 7, false], ["d", 6, false], ["e", 5, false], ["f", 4, false], ["g", 3, false], ["h", 2, false],
  ]);
  assert.deepEqual(report(times(3, "rug", "missing", { outcome: "results" })).missing, []); // it was shown results
});

test("downloaded: the same member, from the search until 60 minutes after it", () => {
  const download = (time, site_user_id = 7) => ({ site_user_id, created_at: at("2026-12-20", time) });
  const match = (downloads, more, savedSince = at("2026-12-01")) =>
    downloadMatcher(downloads, savedSince)({ site_user_id: 7, created_at: at("2026-12-20"), ...more }); // searched at 10:00
  const yes = (downloaded_after) => ({ downloaded: true, downloaded_after });
  const no = { downloaded: false, downloaded_after: null };
  const unknown = { downloaded: null, downloaded_after: null };
  assert.deepEqual(match([download("10:00:00")]), yes(0));
  assert.deepEqual(match([download("10:01:59")]), yes(1)); // rounded down
  assert.deepEqual(match([download("11:00:00")]), yes(60));
  assert.deepEqual(match([download("11:01:00")]), no);
  assert.deepEqual(match([download("09:59:59")]), no); // before the search
  assert.deepEqual(match([download("10:05:00", 8)]), no); // someone else's
  assert.deepEqual(match([download("10:30:00"), download("10:05:00")]), yes(5)); // the first one
  assert.deepEqual(match([download("10:05:00")], { site_user_id: null }), unknown);
  assert.deepEqual(match([download("10:05:00")], {}, at("2026-12-21")), unknown); // searched before downloads were saved
  assert.deepEqual(match([], {}, null), unknown); // none saved at all
});

test("the report's downloads count the known ones, leave out off-topic, and go per subject", () => {
  const searches = [
    ...times(10, "vase", "related", { site_user_id: 7 }),
    search("vase", "related"), // no member
    search("person", "off", { site_user_id: 7 }),
    ...times(50, "lamp", "close", { site_user_id: 9 }),
  ];
  const { downloaded, improve } = report(searches, { downloads: [{ site_user_id: 7, created_at: at("2026-12-30", "10:30:00") }] });
  assert.deepEqual(downloaded, { count: 10, total: 60 });
  assert.deepEqual(improve.map((s) => [s.guess, s.downloaded]), [["vase", { count: 10, total: 10 }]]);
});

test("before is null until the daily answers reach back over the 30 days before", () => {
  const beforeSums = [{ name: "close", count: 4 }, { name: "off", count: 2 }];
  const before = (firstCounted) => report([], { firstCounted, beforeSums }).before;
  assert.equal(before(undefined), null);
  assert.equal(before(at("2026-11-03", "00:00:00")), null); // that period starts on 2 November
  assert.deepEqual(before(at("2026-11-02", "00:00:00")), { close: 4, related: 0, none: 0, missing: 0, off: 2 });
});

test("recordPhotoSearch stores a 768 and a 200 px copy, never enlarged; garbage bytes make no row and no throw", async () => {
  const guess = `${GUESS}-r`;
  const newest = () => prisma.photoSearch.findFirst({ where: { guess }, orderBy: { id: "desc" } });
  await record({ buffer: await png(1200, 600), area: true, ...facts, guess });
  let row = await newest();
  assert.deepEqual([row.area, row.outcome], [true, "not_in_catalog"]);
  assert.deepEqual(await sizeOf(row.photo), ["webp", 768, 384]);
  assert.deepEqual(await sizeOf(row.thumb), ["webp", 200, 100]);

  await record({ buffer: Buffer.from("not a picture"), area: false, ...facts, guess });
  assert.equal(await prisma.photoSearch.count({ where: { guess } }), 1);

  await record({ buffer: await png(50, 40), area: false, ...facts, guess });
  row = await newest();
  assert.deepEqual([await sizeOf(row.thumb), await sizeOf(row.photo)], [["webp", 50, 40], ["webp", 50, 40]]);

  await record({ buffer: await png(300, 400, 4), area: false, ...facts, guess }); // see-through stays see-through
  row = await newest();
  assert.deepEqual([await sizeOf(row.thumb), await sizeOf(row.photo)], [["webp", 150, 200], ["webp", 300, 400]]);
  assert.equal((await sharp(row.photo).metadata()).channels, 4);

  const sideways = await sharp(await png(60, 40)).jpeg().withMetadata({ orientation: 6 }).toBuffer(); // a phone held upright
  await record({ buffer: sideways, area: false, ...facts, guess });
  assert.deepEqual(await sizeOf((await newest()).photo), ["webp", 40, 60]);
});

test("a search counts its answer for the day; a test account's counts nothing but is kept", async () => {
  const guess = `${GUESS}-k`;
  const picture = await png(8, 8);
  const someone = await member("counted");
  const tester = await member("tester", { is_test: true });
  const counted = (more, siteUserId) => record({ buffer: picture, area: false, siteUserId, ...facts, guess, ...more });
  assert.deepEqual(await counted({ guess_kind: "have", outcome: "results", best_score: 0.7 }, someone.id), [["photo_answer", "close"], ["photo", guess]]);
  assert.deepEqual(await counted({ guess_kind: "off", outcome: "no_match" }), [["photo_answer", "off"]]);
  assert.deepEqual(await counted({}), [["photo_answer", "missing"], ["photo", guess]]);
  assert.deepEqual(await counted({}, tester.id), []);
  assert.equal(await prisma.photoSearch.count({ where: { guess } }), 4);
});

test("every route needs an admin session", async () => {
  for (const path of ["/", "/report", "/1/thumb", "/1/photo"]) assert.equal((await call(path, { who: null })).status, 401, path);
  assert.equal((await call("/delete", { who: null, body: { ids: [2147483647] } })).status, 401);
});

test("the list filters by answer the way answerOf reads a row, ignores an unknown one, and sends no picture bytes", async () => {
  const guess = `${GUESS}-a`;
  const made = [];
  for (const [outcome, guess_kind, best_score, answer] of TABLE) {
    made.push({ answer, ...(await make({ guess, outcome, guess_kind, best_score, photo: Buffer.from("large") })) });
  }
  await make({ guess, thumb: null }); // deleted
  await make({ guess, created_at: ago(31 * DAY) }); // older than the report's days

  const all = await get(`?guess=${guess}&limit=100`);
  assert.equal(all.pagination.total, TABLE.length);
  assert.ok(all.result.every((r) => !("thumb" in r) && !("photo" in r) && !("site_user_id" in r)));
  assert.deepEqual(all.result.filter((r) => r.told_wrong).map((r) => [r.answer, r.best_score]), [["missing", 0.7]]);
  for (const answer of ["close", "related", "off", "missing", "none"]) {
    const list = await get(`?guess=${guess}&answer=${answer}&limit=100`);
    assert.deepEqual(list.result.map((r) => r.id).sort(), made.filter((r) => r.answer === answer).map((r) => r.id).sort(), answer);
    assert.equal(list.pagination.total, list.result.length);
    assert.ok(list.result.every((r) => r.answer === answer));
  }
  for (const unknown of ["bogus", "toString", "results"]) {
    assert.equal((await get(`?guess=${guess}&answer=${unknown}`)).pagination.total, TABLE.length, unknown);
  }
  const page = await get(`?guess=${guess}&limit=1`);
  assert.deepEqual([page.result.length, page.pagination.totalPages], [1, TABLE.length]);
});

test("a list row says whether the member downloaded a model within the hour", async () => {
  const guess = `${GUESS}-d`;
  const who = await member("downloader");
  const category = await prisma.category.create({ data: { name: GUESS, short_description: "t" } });
  const sub = await prisma.subCategory.create({ data: { name: GUESS, short_description: "t", category_id: category.id } });
  const asset = await prisma.asset.create({ data: { name: GUESS, cover: "x.jpg", resolution: "x", size: "x", sub_category_id: sub.id } });
  const download = (ms) => prisma.assetDownload.create({ data: { site_user_id: who.id, asset_id: asset.id, source: "website", created_at: ago(ms) } });
  await download(3 * DAY); // so downloads were already being saved when these searches were made
  await download(5 * MINUTE);
  await make({ guess, site_user_id: who.id, created_at: ago(10 * MINUTE) });
  await make({ guess, created_at: ago(20 * MINUTE) }); // no member
  await make({ guess, site_user_id: who.id, created_at: ago(180 * MINUTE) }); // the next download came too late

  for (const account of [admin, viewer]) {
    const rows = (await get(`?guess=${guess}`, account)).result;
    assert.deepEqual(rows.map((r) => [r.downloaded, r.downloaded_after]), [[true, 5], [null, null], [false, null]]);
  }
});

test("a search remembers its member; old rows have none; the filter works and a deleted account keeps the search", async () => {
  const user = await member("member", { name: "Ps Member" });
  const guess = `${GUESS}-c`;
  await make({ guess, created_at: new Date(Date.now() - MINUTE) }); // from before
  await record({ buffer: await png(60, 40), area: false, siteUserId: user.id, ...facts, guess });

  const named = { id: user.id, name: "Ps Member", email: user.email };
  const all = await get(`?guess=${guess}`);
  assert.deepEqual(all.result.map((r) => r.member), [named, null]);
  assert.deepEqual(Object.keys(all.result[0]).sort(), [
    "answer", "area", "best_score", "created_at", "downloaded", "downloaded_after", "first_sub_category", "guess", "guess_kind", "id",
    "margin", "member", "outcome", "results", "told_wrong",
  ]);

  const theirs = await get(`?member=${user.id}`);
  assert.equal(theirs.pagination.total, 1);
  assert.deepEqual(theirs.result[0].member, named);
  for (const bad of ["abc", "0", "99999999999"]) assert.equal((await get(`?member=${bad}`)).pagination.total, 0, bad);

  // Without the Members area: nobody is named, and the member filter is ignored
  for (const query of [`?guess=${guess}`, `?guess=${guess}&member=${user.id}`]) {
    assert.deepEqual((await get(query, viewer)).result.map((r) => r.member), [null, null], query);
  }

  await prisma.siteUser.delete({ where: { id: user.id } });
  assert.deepEqual((await get(`?guess=${guess}`)).result.map((r) => r.member), [null, null]);
});

test("thumb and photo send the webp privately, photo falls back to the small one, and a missing or invalid id is a 404", async () => {
  const guess = `${GUESS}-p`;
  await record({ buffer: await png(900, 900), area: false, ...facts, guess });
  const { id } = await prisma.photoSearch.findFirst({ where: { guess }, select: { id: true } });
  const width = async (path) => {
    const res = await call(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("content-type"), "image/webp");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    return (await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width;
  };
  assert.equal(await width(`/${id}/thumb`), 200);
  assert.equal(await width(`/${id}/photo`), 768);

  const old = await make({ guess, thumb: await sharp(await png(120, 90)).webp().toBuffer() }); // from before large copies
  assert.equal(await width(`/${old.id}/photo`), 120);
  for (const bad of ["0", "abc", "1.5", "2147483647", "99999999999"]) {
    for (const size of ["thumb", "photo"]) assert.equal((await call(`/${bad}/${size}`)).status, 404, `${bad} ${size}`);
  }
});

test("delete takes only the pictures: the row leaves the list, stays in the report, and only a real delete is in the history", async () => {
  const guess = `${GUESS}-x`;
  const tester = await member("left-out", { is_test: true });
  // Enough of one subject to be among the report's most asked, so its number can be read
  const ids = [];
  for (let i = 0; i < 20; i++) ids.push((await make({ guess, best_score: 0.5, photo: Buffer.from("large") })).id);
  await make({ guess, site_user_id: tester.id }); // not in the report
  const asked = async () => (await get("/report")).missing.find((m) => m.guess === guess);
  assert.deepEqual(await asked(), { guess, count: 20, told_wrong: false });

  const [a, b, c] = ids;
  const remove = (list, who) => call("/delete", { who, body: { ids: list } });
  const pictured = () => prisma.photoSearch.count({ where: { guess, thumb: { not: null } } });
  for (const bad of [undefined, [], String(a), [a + 0.5], [0], [-1], [String(a)], [a, 2147483648], Array(101).fill(a)]) {
    const res = await remove(bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal((await res.json()).message, "ids must be a list of photo search ids.");
  }
  assert.equal((await remove([a], viewer)).status, 403); // no delete right
  const updateMany = prisma.photoSearch.updateMany;
  prisma.photoSearch.updateMany = async () => {
    throw new Error("database down");
  };
  try {
    assert.equal((await remove([a])).status, 500);
  } finally {
    prisma.photoSearch.updateMany = updateMany;
  }
  assert.equal(await pictured(), 21);

  assert.deepEqual((await (await remove([a, b, a, 2147483647])).json()).data, { count: 2 });
  assert.deepEqual((await (await remove([a, b])).json()).data, { count: 0 }); // gone already
  assert.deepEqual((await (await remove(Array(100).fill(c))).json()).data, { count: 1 }); // 100 is allowed

  assert.equal((await get(`?guess=${guess}&limit=100`)).pagination.total, 18); // 17 of the 20 and the test account's
  const gone = await prisma.photoSearch.findUnique({ where: { id: a } });
  assert.deepEqual([gone.thumb, gone.photo], [null, null]);
  for (const size of ["thumb", "photo"]) assert.equal((await call(`/${a}/${size}`)).status, 404, size);
  assert.deepEqual(await asked(), { guess, count: 20, told_wrong: false });

  // The history is written after the answer
  const history = () => prisma.adminLog.findMany({ where: { admin_id: { in: [admin.id, viewer.id] } }, orderBy: { item: "asc" } });
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (let i = 0; i < 100 && (await history()).length < 2; i++) await pause(20);
  await pause(100);
  // nothing from the refused and failed requests, or from the one that removed nothing
  assert.deepEqual((await history()).map((l) => [l.admin_id, l.place, l.action, l.item, l.item_id]), [
    [admin.id, "Photo searches", "deleted", "1 photo", null],
    [admin.id, "Photo searches", "deleted", "2 photos", null],
  ]);
});

test("the report route answers with the contract's keys over the last 30 days", async () => {
  const data = await get("/report");
  assert.deepEqual(Object.keys(data), ["from", "to", "days", "answers", "before", "whole", "part", "downloaded", "improve", "missing"]);
  assert.deepEqual([data.from, data.to, data.days.length], [reportRange().from, reportRange().to, 30]);
});

test("before is the saved daily answers of the 30 days before the report", async (t) => {
  const { from, beforeFrom } = reportRange();
  const added = [];
  // The day counts are shared with the real ones: only what is added here is taken back
  const bump = (day, count) =>
    prisma.dayCount.upsert({
      where: { kind_name_day: { kind: "photo_answer", name: "close", day } },
      create: { kind: "photo_answer", name: "close", day, count },
      update: { count: { increment: count } },
    });
  const add = async (day, count) => {
    await bump(day, count);
    added.push([day, count]);
  };
  t.after(async () => {
    for (const [day, count] of added) await bump(day, -count);
    await prisma.dayCount.deleteMany({ where: { kind: "photo_answer", count: { lte: 0 } } });
  });

  await add(new Date(startOf(beforeFrom) - DAY), 1000); // older than that period, so there is something to compare with
  const start = (await get("/report")).before.close;
  await add(startOf(beforeFrom), 3); // its first day
  await add(new Date(startOf(from) - DAY), 4); // its last day
  await add(startOf(from), 500); // the report's own days
  assert.equal((await get("/report")).before.close - start, 7);
});
