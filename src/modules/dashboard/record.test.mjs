import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import catchError from "../../middlewares/errors/catchError.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { recordDownload } from "../activity/downloads.mjs";
import { recordPhotoSearch } from "../photoSearch/photoSearch.service.mjs";
import {
  cleanPath,
  cleanSource,
  countDay,
  errorTitle,
  keptFrom,
  purgeDashboard,
  recordError,
  recordServerError,
  recordStep,
} from "./record.mjs";

// Uses the local dev database: throwaway rows, removed at the end. The tag has no digits, so it survives fingerprints.
const tag = `zz${String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[d])}`;
const KIND = `t-${tag}`;
const member = await prisma.siteUser.create({ data: { email: `${tag}@example.test` } });
const tester = await prisma.siteUser.create({ data: { email: `${tag}-tester@example.test`, is_test: true } });
const category = await prisma.category.create({ data: { name: tag, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: tag, short_description: "t", category_id: category.id } });
const asset = await prisma.asset.create({ data: { name: tag, cover: "x.jpg", resolution: "x", size: "x", sub_category_id: sub.id } });

const realError = console.error;
const logged = [];
console.error = (...args) => logged.push(args[0]);

const mine = { OR: [{ path: { contains: tag } }, { detail: { contains: tag } }] };

test.after(async () => {
  console.error = realError;
  await prisma.dayCount.deleteMany({ where: { OR: [{ kind: KIND }, { name: { contains: tag } }] } });
  await prisma.siteError.deleteMany({ where: mine }); // their days cascade
  await prisma.photoSearch.deleteMany({ where: { guess: { startsWith: tag } } });
  await prisma.category.delete({ where: { id: category.id } });
  await prisma.siteUser.deleteMany({ where: { id: { in: [member.id, tester.id] } } });
  await prisma.$disconnect();
});

const counts = (name, kind = KIND) => prisma.dayCount.findMany({ where: { kind, name } });
const errors = () => prisma.siteError.findMany({ where: mine, include: { days: true }, orderBy: { id: "asc" } });
const step = (name) => prisma.memberStep.findUnique({ where: { site_user_id_step: { site_user_id: member.id, step: name } } });
const today = () => new Date().toISOString().slice(0, 10);

test("counts add up on today, also for events at the same moment", async () => {
  await Promise.all([countDay(KIND, "sofa"), countDay(KIND, "sofa"), countDay(KIND, "sofa"), countDay(KIND, "sofa")]);
  await countDay(KIND, "sofa", 3);
  const [row, ...more] = await counts("sofa");
  assert.deepEqual([row.count, row.day.toISOString().slice(0, 10), more.length], [7, today(), 0]);
  await countDay(KIND, "x".repeat(400));
  assert.equal((await counts("x".repeat(191))).length, 1);
});

test("at most 500 names a day for one kind, the rest are counted as other", async () => {
  await prisma.dayCount.deleteMany({ where: { kind: KIND } });
  const day = new Date(`${today()}T00:00:00Z`);
  await prisma.dayCount.createMany({ data: Array.from({ length: 500 }, (_, i) => ({ kind: KIND, name: `n${i}`, day })) });
  await countDay(KIND, "one too many");
  await countDay(KIND, "and another");
  await countDay(KIND, "n7"); // a name already counted keeps counting
  assert.equal((await counts("one too many")).length, 0);
  assert.equal((await counts("other"))[0].count, 2);
  assert.equal((await counts("n7"))[0].count, 2);
  assert.equal(await prisma.dayCount.count({ where: { kind: KIND } }), 501);
});

test("a step keeps the first time, counts, and remembers the last model", async () => {
  await recordStep(member.id, "wanted_pro", asset.id);
  const first = await step("wanted_pro");
  assert.ok(Math.abs(Date.now() - first.first_at.getTime()) < 60_000, "stored in UTC");
  await recordStep(member.id, "wanted_pro");
  const again = await step("wanted_pro");
  assert.deepEqual([again.count, again.asset_id, +again.first_at], [2, asset.id, +first.first_at]);
  assert.ok(again.last_at >= first.last_at);
});

test("recording never throws, it only logs", async () => {
  logged.length = 0;
  await recordStep(999999999, "prices");
  await countDay("a kind that is far too long for the column", tag);
  await recordError({ place: "a place that is too long", title: "t", path: `/${tag}/broken` });
  assert.deepEqual(logged, ["[member-step]", "[day-count]", "[error-log]"]);
});

test("a download becomes a step once per saved row", async () => {
  await recordDownload({ siteUserId: member.id, assetId: asset.id, source: "website" });
  await recordDownload({ siteUserId: member.id, assetId: asset.id, source: "website" }); // within 10 minutes
  const row = await step("downloaded");
  assert.deepEqual([row.count, row.asset_id], [1, asset.id]);
});

test("a photo search counts the thing looked for, not off-topic pictures or test accounts", async (t) => {
  // The daily answers are shared with the real ones: what these searches add is taken back
  t.after(async () => {
    for (const [name, count] of [["none", 2], ["missing", 1], ["off", 1]]) {
      await prisma.$executeRaw`UPDATE DayCount SET count = count - ${count} WHERE kind = 'photo_answer' AND name = ${name} AND day = UTC_DATE()`;
    }
    await prisma.dayCount.deleteMany({ where: { kind: "photo_answer", count: { lte: 0 } } });
  });
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#c33" } }).png().toBuffer();
  const search = (guess, guess_kind, siteUserId) =>
    recordPhotoSearch({ buffer: picture, area: false, siteUserId, guess, guess_kind, margin: 0.1, results: 0, outcome: "no_match" });
  await search(`${tag} have`, "have", member.id);
  await search(`${tag} have`, "have");
  await search(`${tag} missing`, "missing");
  await search(`${tag} off`, "off");
  await search(`${tag} tester`, "have", tester.id);
  const rows = await prisma.dayCount.findMany({ where: { kind: "photo", name: { startsWith: tag } }, orderBy: { name: "asc" } });
  assert.deepEqual(rows.map((r) => [r.name, r.count]), [[`${tag} have`, 2], [`${tag} missing`, 1]]);
});

test("an error is one row however often it happens, whatever numbers it holds", async () => {
  await prisma.siteError.deleteMany({ where: mine });
  const report = (n, ref) => recordError({ place: "server", title: "A download failed", detail: `${tag} chunk ${n} lost`, path: `/${tag}/assets/${n}?token=secret#top`, ref });
  await report(12, "AAAAAA");
  const [first] = await errors();
  assert.deepEqual([first.path, first.ref, first.solved_at], [`/${tag}/assets/12`, "AAAAAA", null]);
  await prisma.siteError.update({ where: { id: first.id }, data: { solved_at: new Date(), last_at: new Date(0) } });
  await report(345, "BBBBBB");
  const [row, ...more] = await errors();
  assert.equal(more.length, 0);
  assert.deepEqual([row.ref, row.solved_at], ["BBBBBB", null], "it came back, so it is not solved");
  assert.ok(Date.now() - row.last_at.getTime() < 60_000);
  assert.deepEqual(row.days.map((d) => [d.day.toISOString().slice(0, 10), d.count]), [[today(), 2]]);
  await recordError({ place: "website", title: "A download failed", detail: `${tag} chunk 12 lost`, path: `/${tag}/assets/12` });
  assert.equal((await errors()).length, 2, "another place is another error");
});

test("past 100 new errors a day the rest share one row, known ones still count", async () => {
  const place = `t${Date.now().toString(36)}`.slice(-10);
  const at = new Date();
  try {
    await prisma.siteError.createMany({
      data: Array.from({ length: 99 }, (_, i) => ({ fingerprint: `${place}-${i}`.padEnd(40, "_"), place, title: "t", detail: "", path: "", first_at: at, last_at: at })),
    });
    for (const word of ["last", "one", "two", "last"]) await recordError({ place, title: "t", detail: word });
    const rows = await prisma.siteError.findMany({ where: { place, days: { some: {} } }, orderBy: { id: "asc" }, include: { days: true } });
    assert.deepEqual(rows.map((r) => [r.title, r.detail.slice(0, 4), r.days[0].count]), [["t", "last", 2], ["Many different errors", "More", 2]]);
  } finally {
    await prisma.siteError.deleteMany({ where: { place } });
  }
});

test("the extension's sign-in secret is not kept", () => {
  assert.equal(cleanPath("/api/extension/poll/abcDEF123?x=1"), "/api/extension/poll/...");
});

test("what is stored of an error has one line, no email address, and fits", async () => {
  await prisma.siteError.deleteMany({ where: mine });
  const detail = `Invalid query with { password: 'x' }\n\n${tag} no account for Jane.O'Neil+1@mail.example.co.uk, a@b.io ${"y".repeat(400)}\n  \n`;
  await recordError({ place: "server", title: "t", detail, path: `/${tag}/members/a%40b.com/x@y.org` });
  const [row] = await errors();
  assert.ok(row.detail.startsWith(`${tag} no account for [email], [email] yyy`), row.detail);
  assert.equal(row.detail.length, 300);
  assert.equal(row.path, `/${tag}/members/[email]/[email]`);
});

test("errors are named by their address", () => {
  const titles = [
    ["POST", "/api/polar/checkout", "Payment page did not load"],
    ["POST", "/api/search/image?area=1", "Photo search did not answer"],
    ["GET", "/api/search/suggest?q=a", "Search did not answer"],
    ["GET", "/api/catalog", "Search did not answer"],
    ["GET", "/api/assets/12/download", "A download failed"],
    ["POST", "/api/auth/register", "Signing in or up failed"],
    ["GET", "/api/google/callback?code=x", "Signing in or up failed"],
    ["POST", "/api/contact/", "A message was not sent"],
    ["PUT", "/api/assets/12", "Saving in the admin panel failed"],
    ["DELETE", "/api/contact/4", "Saving in the admin panel failed"],
    ["POST", "/api/photo-searches/delete", "Saving in the admin panel failed"],
    ["POST", "/api/popup/again", "Saving in the admin panel failed"],
    ["PUT", "/api/dashboard/goal", "Saving in the admin panel failed"],
    ["POST", "/api/admins/login", "The server could not answer"],
    ["POST", "/api/extension-downloads/increment", "The server could not answer"],
    ["GET", "/api/assets/12", "The server could not answer"],
    ["POST", "/api/polar/portal", "The server could not answer"],
  ];
  for (const [method, path, title] of titles) assert.equal(errorTitle(method, path), title, `${method} ${path}`);
});

test("a source is one lowercase hostname or word", () => {
  assert.equal(cleanSource(" WWW.Google.com "), "www.google.com");
  assert.equal(cleanSource("new_year-post"), "new_year-post");
  for (const bad of [undefined, null, 5, ["x"], "", "a b", "http://x.com", "x@y.com", "a".repeat(101), "খাট"]) {
    assert.equal(cleanSource(bad), null, String(bad));
  }
});

test("the error handler records what is 500 or more, without making the answer wait", async (t) => {
  await prisma.siteError.deleteMany({ where: mine });
  const fail = (status, message) => catchError(async () => {
    throw Object.assign(new Error(message), status && { status });
  });
  const app = express();
  app.get("/api/assets/:id/download", fail(0, `first line\n${tag} disk gone`));
  app.get("/api/nothing", fail(404, `${tag} not there`));
  app.use(globalErrorHandler);
  let saved;
  app.locals.onServerError = (...args) => (saved = recordServerError(...args));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api`;

  const res = await fetch(`${base}/assets/7/download?x=1`);
  const body = await res.json();
  assert.equal(res.status, 500);
  await saved;
  const [row] = await errors();
  assert.deepEqual([row.title, row.detail, row.path, row.place, row.ref], ["A download failed", `${tag} disk gone`, "/api/assets/7/download", "server", body.ref]);

  await fetch(`${base}/nothing`);
  assert.equal((await errors()).length, 1, "a 404 is not recorded");

  app.locals.onServerError = () => new Promise(() => {}); // a database that never answers
  const stuck = await fetch(`${base}/assets/7/download`);
  assert.equal(stuck.status, 500);
  assert.deepEqual(Object.keys(await stuck.json()), ["status", "code", "message", "ref"]);
});

test("the purge removes what is older than 400 days", async () => {
  assert.equal(keptFrom(new Date("2027-02-05T00:00:00Z")).toISOString(), "2026-01-01T00:00:00.000Z");
  const ago = (days) => new Date(Date.now() - days * 86400_000);
  await prisma.dayCount.deleteMany({ where: { kind: KIND } });
  await prisma.dayCount.createMany({ data: [399, 402].map((d) => ({ kind: KIND, name: `d${d}`, day: ago(d) })) });
  const make = (name, lastSeen, days) =>
    prisma.siteError.create({
      data: {
        fingerprint: `${tag}${name}`.padEnd(40, "x").slice(-40), place: "server", title: "t", detail: tag, path: `/${tag}/${name}`,
        last_at: ago(lastSeen), days: { create: days.map((d) => ({ day: ago(d) })) },
      },
    });
  await prisma.siteError.deleteMany({ where: mine });
  await make("gone", 401, [401]);
  await make("kept", 1, [1, 401]);
  await purgeDashboard({ counts: { kind: KIND }, errors: { path: { startsWith: `/${tag}/` } }, visits: { visitor: KIND } }); // only this run's rows
  assert.deepEqual((await prisma.dayCount.findMany({ where: { kind: KIND } })).map((r) => r.name), ["d399"]);
  assert.deepEqual((await errors()).map((e) => [e.path, e.days.length]), [[`/${tag}/kept`, 1]]);
});
