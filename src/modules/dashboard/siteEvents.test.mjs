import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import siteEventsRouter from "../../routes/api/site-events.route.mjs";
import { config } from "../../config/config.mjs";
import { createSession, SITE_COOKIE } from "../../utils/session.mjs";
import { ignoreUnreadable, readEvent } from "./siteEvents.mjs";

// Uses the local dev database: throwaway rows, removed at the end. The tag has no digits, so it is never "a phone number".
const tag = `zz${String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[d])}`;
const member = await prisma.siteUser.create({ data: { email: `${tag}@example.test` } });
const category = await prisma.category.create({ data: { name: tag, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: tag, short_description: "t", category_id: category.id } });
const asset = await prisma.asset.create({ data: { name: tag, cover: "x.jpg", resolution: "x", size: "x", sub_category_id: sub.id } });
const { token } = await createSession({ kind: "website", siteUserId: member.id, ttlMs: 10 * 60_000 }, { ip: "1.1.1.1", get: () => "t" });

// The same order as server.mjs
const app = express();
app.use("/api/site-events", readEvent);
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.use("/api/site-events", ignoreUnreadable);
app.use("/api/site-events", siteEventsRouter);
const server = app.listen(0);
const url = `http://127.0.0.1:${server.address().port}/api/site-events`;
console.error = () => {};

const mine = { OR: [{ path: { contains: tag } }, { detail: { contains: tag } }] };

test.after(async () => {
  server.close();
  await prisma.dayCount.deleteMany({ where: { name: { contains: tag } } });
  await prisma.siteError.deleteMany({ where: mine });
  await prisma.category.delete({ where: { id: category.id } });
  await prisma.siteUser.delete({ where: { id: member.id } });
  await prisma.$disconnect();
});

const CHROME = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140 Safari/537.36";
let from = 0; // each request from its own address unless a test says otherwise
async function send(body, { signedIn = false, ip = `${tag}-${(from += 1)}`, headers = {}, raw } = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": CHROME, "cf-connecting-ip": ip, ...(signedIn && { Cookie: `${SITE_COOKIE}=${token}` }), ...headers },
    body: raw ?? JSON.stringify(body),
  });
  await res.arrayBuffer();
  return res.status;
}
const counts = async (kind) =>
  (await prisma.dayCount.findMany({ where: { kind, name: { contains: tag } }, orderBy: { name: "asc" } })).map((r) => [r.name, r.count]);
const steps = () => prisma.memberStep.findMany({ where: { site_user_id: member.id }, orderBy: { step: "asc" } });
const errors = () => prisma.siteError.findMany({ where: mine, include: { days: true }, orderBy: { id: "asc" } });

test("junk is answered with 204 and saves nothing", async () => {
  const junk = [
    {}, { type: "nope" }, { type: "__proto__" }, { type: "constructor" }, { type: ["prices"] }, { type: 5 }, [], [{ type: "prices" }],
    { type: "not_found" }, { type: "not_found", path: `no-slash/${tag}` }, { type: "not_found", path: [`/${tag}`] },
    { type: "search" }, { type: "search", text: [tag] }, { type: "search", text: { tag } },
    { type: "error", path: `/${tag}` }, { type: "error", message: tag }, { type: "error", message: "  ", path: `/${tag}` },
    { type: "error", message: tag, path: "https://evil.example/" },
    { type: "wanted_pro" }, { type: "wanted_pro", assetId: "1 OR 1=1" }, { type: "wanted_pro", assetId: -1 },
    { type: "wanted_pro", assetId: 999999999 }, { type: "wanted_pro", assetId: 1e20 },
  ];
  for (const body of junk) assert.equal(await send(body, { signedIn: true }), 204, JSON.stringify(body));
  for (const raw of ["{ broken", "null", '"text"']) assert.equal(await send(null, { raw }), 204, raw);
  assert.equal(await send(null, { raw: tag, headers: { "Content-Type": "text/plain" } }), 204);
  assert.deepEqual([await counts("search"), await counts("not_found"), await errors(), await steps()], [[], [], [], []]);
});

test("searches are tidied; too short, too long, addresses and phone numbers are dropped", async () => {
  for (const text of [`  ${tag}   Office\n CHAIR `, `${tag} office chair`, `${tag} 3d model 2026`]) await send({ type: "search", text });
  for (const text of ["a", `${tag} ${"x".repeat(60)}`, `${tag} me@mail.com`, `${tag} 01712 345 678`, `${tag} +8801712345678`]) {
    assert.equal(await send({ type: "search", text }), 204);
  }
  assert.deepEqual(await counts("search"), [[`${tag} 3d model 2026`, 1], [`${tag} office chair`, 2]]);
});

// How the website sends them, so the browser asks no permission first
test("a body called plain text is read as JSON, small and from the website only", async (t) => {
  const headers = { "Content-Type": "text/plain;charset=UTF-8" };
  const names = async () => (await counts("not_found")).map(([name]) => name);
  assert.equal(await send({ type: "not_found", path: `/${tag}-plain` }, { headers }), 204);
  assert.deepEqual(await names(), [`/${tag}-plain`]);

  const huge = JSON.stringify({ type: "not_found", path: `/${tag}-huge`, more: "x".repeat(11_000) });
  for (const raw of ["{ broken", huge]) {
    assert.equal(await send(null, { headers, raw }), 204);
    assert.equal(await send(null, { raw }), 204); // and as application/json
  }
  const mode = config.mode;
  config.mode = "prod"; // dev trusts every origin
  t.after(() => (config.mode = mode));
  const evil = await send({ type: "not_found", path: `/${tag}-evil` }, { headers: { ...headers, Origin: "https://evil.example" } });
  assert.equal(evil, 403);
  assert.deepEqual(await names(), [`/${tag}-plain`]);
  await prisma.dayCount.deleteMany({ where: { name: `/${tag}-plain` } });
});

test("a page not found is counted by its address alone", async () => {
  await send({ type: "not_found", path: `/${tag}/old?utm=1#x` });
  await send({ type: "not_found", path: `/${tag}/old` });
  await send({ type: "not_found", path: `/${tag}/unsubscribe/a@b.com` });
  await send({ type: "not_found", path: `/${tag}/${"y".repeat(400)}` });
  const rows = await counts("not_found");
  assert.deepEqual(rows.slice(0, 2), [[`/${tag}/old`, 2], [`/${tag}/unsubscribe/[email]`, 1]]);
  assert.equal(rows[2][0].length, 191);
});

test("the two member events need a signed-in member", async () => {
  await send({ type: "prices" });
  await send({ type: "wanted_pro", assetId: asset.id });
  await send({ type: "prices" }, { headers: { Cookie: `${SITE_COOKIE}=forged` } });
  assert.deepEqual(await steps(), []);

  await send({ type: "prices" }, { signedIn: true });
  await send({ type: "prices" }, { signedIn: true });
  await send({ type: "wanted_pro", assetId: asset.id }, { signedIn: true });
  await send({ type: "wanted_pro", assetId: String(asset.id) }, { signedIn: true });
  assert.deepEqual((await steps()).map((s) => [s.step, s.count, s.asset_id]), [["prices", 2, null], ["wanted_pro", 2, asset.id]]);
});

test("a broken page is kept once, with the browser, and comes back after it was solved", async () => {
  const body = (n) => ({ type: "error", message: `stack\n${tag} Cannot read chunk ${n} for someone@mail.com`, path: `/${tag}/pricing?session=abc` });
  assert.equal(await send(body(12)), 204);
  const [first] = await errors();
  assert.deepEqual(
    [first.place, first.title, first.detail, first.path, first.ref],
    ["website", "A page stopped working", `${tag} Cannot read chunk 12 for [email] (Chrome on Windows)`, `/${tag}/pricing`, null],
  );
  await prisma.siteError.update({ where: { id: first.id }, data: { solved_at: new Date() } });
  await send(body(34567)); // only the numbers differ
  const [row, ...more] = await errors();
  assert.deepEqual([more.length, row.solved_at, row.days[0].count], [0, null, 2]);

  await send({ type: "error", message: `${tag} ${"z".repeat(500)}`, path: `/${tag}/long` });
  const long = (await errors()).at(-1);
  assert.equal(long.detail.length, 200 + " (Chrome on Windows)".length);
  await send({ type: "error", message: `${tag} ${"w".repeat(180)} person@mail.com`, path: `/${tag}/cut` });
  assert.ok(!(await errors()).at(-1).detail.includes("person"), "an address is hidden before the cut");
});

test("other sites are refused, and one visitor can send 300 in 10 minutes", async (t) => {
  const mode = config.mode;
  config.mode = "prod"; // dev trusts every origin
  t.after(() => (config.mode = mode));
  assert.equal(await send({ type: "search", text: `${tag} evil` }, { headers: { Origin: "https://evil.example" } }), 403);
  assert.equal(await send({ type: "nothing" }, { headers: { Origin: "https://www.sketchshaper.com" } }), 204);

  const ip = `${tag}-flood`;
  for (let i = 0; i < 300; i++) assert.equal(await send({ type: "nothing" }, { ip }), 204);
  assert.equal(await send({ type: "search", text: `${tag} late` }, { ip }), 429);
  assert.ok((await counts("search")).every(([name]) => !name.endsWith("evil") && !name.endsWith("late")));
});
