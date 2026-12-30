import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import photoSearchRouter from "../../routes/api/photo-search.route.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { createSession, ADMIN_COOKIE } from "../../utils/session.mjs";
import { purgeBefore, recordPhotoSearch } from "./photoSearch.service.mjs";

// Uses the local dev database: rows are tagged with this run's guess and removed at the end
const stamp = Date.now();
const GUESS = `ps-test-${stamp}`;
const fakeReq = { ip: "1.1.1.1", get: () => "test" };
const facts = { guess: GUESS, guess_kind: "missing", margin: 0.05, best_score: 0.8, results: 3, first_sub_category: "Chairs", outcome: "not_in_catalog" };

const admin = await prisma.user.create({ data: { email: `ps-test-${stamp}@example.test`, password: "x", full_access: true } });
const { token } = await createSession({ kind: "admin", adminId: admin.id, ttlMs: 60_000 }, fakeReq);
const cookie = `${ADMIN_COOKIE}=${token}`;

const app = express();
app.use("/api/photo-searches", photoSearchRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/photo-searches`;
const realError = console.error;

test.after(async () => {
  server.close();
  console.error = realError;
  await prisma.photoSearch.deleteMany({ where: { guess: GUESS } });
  await prisma.dayCount.deleteMany({ where: { name: { startsWith: GUESS } } });
  await prisma.user.delete({ where: { id: admin.id } });
  await prisma.$disconnect();
});

const png = (width, height) => sharp({ create: { width, height, channels: 3, background: "#c33" } }).png().toBuffer();

test("purgeBefore is 30 days back", () => {
  assert.equal(purgeBefore(new Date("2026-12-31T00:00:00Z")).toISOString(), "2026-12-01T00:00:00.000Z");
});

test("recordPhotoSearch stores a small webp copy, and garbage bytes make no row and no throw", async () => {
  await recordPhotoSearch({ buffer: await png(600, 300), area: true, ...facts });
  const rows = await prisma.photoSearch.findMany({ where: { guess: GUESS } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].area, true);
  assert.equal(rows[0].outcome, "not_in_catalog");
  const meta = await sharp(rows[0].thumb).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 200, 100]);

  console.error = () => {};
  await recordPhotoSearch({ buffer: Buffer.from("not a picture"), area: false, ...facts });
  console.error = realError;
  assert.equal(await prisma.photoSearch.count({ where: { guess: GUESS } }), 1);

  await recordPhotoSearch({ buffer: await png(50, 40), area: false, ...facts }); // never enlarged
  const small = await prisma.photoSearch.findFirst({ where: { guess: GUESS }, orderBy: { id: "desc" } });
  assert.equal((await sharp(small.thumb).metadata()).width, 50);
});

test("every route needs an admin session", async () => {
  for (const path of ["/", "/stats", "/1/thumb"]) assert.equal((await fetch(`${base}${path}`)).status, 401);
});

test("the list has no pictures and can filter by guess; stats count per guess and outcome", async () => {
  const res = await fetch(`${base}?guess=${GUESS}&limit=1`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.equal(data.pagination.total, 2);
  assert.equal(data.pagination.totalPages, 2);
  assert.equal(data.result.length, 1);
  assert.equal(data.result[0].guess, GUESS);
  assert.equal("thumb" in data.result[0], false);

  const stats = (await (await fetch(`${base}/stats`, { headers: { Cookie: cookie } })).json()).data;
  assert.deepEqual(stats.guesses.find((g) => g.guess === GUESS), { guess: GUESS, guess_kind: "missing", count: 2 });
  assert.ok(stats.outcomes.find((o) => o.outcome === "not_in_catalog").count >= 2);
  assert.equal(stats.days, 30);
});

test("the thumb route sends the webp privately, and a missing or invalid id is a 404", async () => {
  const { id } = await prisma.photoSearch.findFirst({ where: { guess: GUESS } });
  const res = await fetch(`${base}/${id}/thumb`, { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/webp");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).format, "webp");
  console.error = () => {};
  for (const bad of ["0", "abc", "99999999"]) assert.equal((await fetch(`${base}/${bad}/thumb`, { headers: { Cookie: cookie } })).status, 404);
  console.error = realError;
});

const GUESS2 = `${GUESS}-b`;

test("outcome filter and stats agree", async () => {
  const get = async (path) => (await (await fetch(`${base}${path}`, { headers: { Cookie: cookie } })).json()).data;
  const before = await get("/stats");
  try {
    const row = (outcome, guess_kind, created_at = new Date()) =>
      prisma.photoSearch.create({ data: { ...facts, guess: GUESS2, guess_kind, outcome, area: false, thumb: Buffer.from("x"), created_at } });
    await row("not_in_catalog", "missing");
    await row("not_in_catalog", "missing");
    await row("no_match", "off");
    await row("results", "off");
    await row("results", "match");
    await row("not_in_catalog", "missing", new Date(Date.now() - 31 * 86400_000)); // past the 30 days

    const stats = await get("/stats");
    const count = (s, outcome) => s.outcomes.find((o) => o.outcome === outcome)?.count ?? 0;
    const list = await get("?outcome=not_in_catalog&limit=1");
    assert.equal(list.pagination.total, count(stats, "not_in_catalog"));
    assert.equal(list.pagination.total, stats.notInCatalog.reduce((sum, g) => sum + g.count, 0));
    assert.equal(stats.notInCatalog.find((g) => g.guess === GUESS2).count, 2, "the old row is not counted");
    assert.equal((await get(`?outcome=not_in_catalog&guess=${GUESS2}`)).pagination.total, 2, "nor listed");
    assert.equal((await get(`?guess=${GUESS2}`)).pagination.total, 5);
    // Own guess only: other test files add searches at the same time
    assert.equal((await get(`?outcome=bogus&guess=${GUESS2}`)).pagination.total, 5, "an unknown outcome is ignored");
    assert.ok(stats.notInCatalog.every((g, i, all) => !i || all[i - 1].count >= g.count), "biggest first");
    assert.equal(stats.offTopic - before.offTopic, 1, "off + no_match counts, off + results does not");
    assert.equal(stats.byDay.length, 30);
    assert.equal(stats.total, stats.outcomes.reduce((sum, o) => sum + o.count, 0));
    assert.equal(stats.guesses.filter((g) => g.guess === GUESS2).reduce((sum, g) => sum + g.count, 0), 5);
  } finally {
    await prisma.photoSearch.deleteMany({ where: { guess: GUESS2 } }); // the file-wide cleanup only knows GUESS
  }
});

test("a search remembers its member; old rows have none; the filter works and a deleted account keeps the search", async (t) => {
  const get = async (path) => (await (await fetch(`${base}${path}`, { headers: { Cookie: cookie } })).json()).data;
  const user = await prisma.siteUser.create({ data: { email: `ps-test-${stamp}-member@example.test`, name: "Ps Member" } });
  const GUESS3 = `${GUESS}-c`;
  t.after(async () => {
    await prisma.photoSearch.deleteMany({ where: { guess: GUESS3 } });
    await prisma.siteUser.deleteMany({ where: { id: user.id } });
  });
  await prisma.photoSearch.create({ data: { ...facts, guess: GUESS3, area: false, thumb: Buffer.from("x"), created_at: new Date(Date.now() - 60_000) } }); // from before
  await recordPhotoSearch({ buffer: await png(60, 40), area: false, siteUserId: user.id, ...facts, guess: GUESS3 });

  const member = { id: user.id, name: "Ps Member", email: user.email };
  const all = await get(`?guess=${GUESS3}`);
  assert.deepEqual(all.result.map((r) => r.member), [member, null]);
  assert.deepEqual(Object.keys(all.result[0]).sort(), ["area", "best_score", "created_at", "first_sub_category", "guess", "guess_kind", "id", "margin", "member", "outcome", "results"]);

  const theirs = await get(`?member=${user.id}`);
  assert.equal(theirs.pagination.total, 1);
  assert.deepEqual(theirs.result[0].member, member);
  for (const bad of ["abc", "0", "99999999999"]) assert.equal((await get(`?member=${bad}`)).pagination.total, 0, bad);

  // Without the Members area: nobody is named, and the member filter is ignored
  const limited = await prisma.user.create({ data: { email: `ps-test-${stamp}-limited@example.test`, password: "x", areas: "photos" } });
  t.after(() => prisma.user.delete({ where: { id: limited.id } }));
  const { token: limitedToken } = await createSession({ kind: "admin", adminId: limited.id, ttlMs: 60_000 }, fakeReq);
  for (const query of [`?guess=${GUESS3}`, `?guess=${GUESS3}&member=${user.id}`]) {
    const res = await fetch(`${base}${query}`, { headers: { Cookie: `${ADMIN_COOKIE}=${limitedToken}` } });
    assert.deepEqual((await res.json()).data.result.map((r) => r.member), [null, null], query);
  }

  await prisma.siteUser.delete({ where: { id: user.id } });
  assert.deepEqual((await get(`?guess=${GUESS3}`)).result.map((r) => r.member), [null, null]);
});
