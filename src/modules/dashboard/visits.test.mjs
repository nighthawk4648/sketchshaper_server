import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import siteEventsRouter from "../../routes/api/site-events.route.mjs";
import { ADMIN_COOKIE } from "../../utils/session.mjs";
import { DAY } from "./range.mjs";
import { purgeDashboard } from "./record.mjs";
import { ignoreUnreadable, readEvent } from "./siteEvents.mjs";
import { deviceOf } from "./visits.mjs";

// Uses the local dev database: throwaway rows, removed at the end
const tag = `tv${Date.now().toString(36)}`;
let made = 0;
const id = () => `${tag}-${(made += 1)}`.padEnd(22, "_"); // 22 characters, as the website makes them

const app = express();
app.use("/api/site-events", readEvent);
app.use(express.json());
app.use("/api/site-events", ignoreUnreadable);
app.use("/api/site-events", siteEventsRouter);
const server = app.listen(0);
const url = `http://127.0.0.1:${server.address().port}/api/site-events`;
console.error = () => {};

test.after(async () => {
  server.close();
  await prisma.visit.deleteMany({ where: { visitor: { startsWith: tag } } });
  await prisma.$disconnect();
});

const CHROME = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140 Safari/537.36";
const SAMSUNG = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 SamsungBrowser/27.0 Chrome/125 Mobile Safari/537.36";
let from = 0;
async function send(body, { agent = CHROME, headers = {} } = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8", "User-Agent": agent, "cf-connecting-ip": `${tag}-${(from += 1)}`, ...headers },
    body: JSON.stringify(body),
  });
  await res.arrayBuffer();
  assert.equal(res.status, 204);
}
const view = (visitor, key, path = `/${tag}/a`, options) => send({ type: "view", visitor, view: key, path }, options);
const visits = (visitor) =>
  prisma.visit.findMany({
    where: { visitor },
    orderBy: { id: "asc" },
    include: { pages: { orderBy: { id: "asc" } }, actions: { orderBy: { action: "asc" } } },
  });
const none = async () => prisma.visit.count({ where: { visitor: { startsWith: tag } } });

test("phones, tablets and computers", () => {
  assert.equal(deviceOf(CHROME), "computer");
  assert.equal(deviceOf(SAMSUNG), "phone");
  assert.equal(deviceOf("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148"), "phone");
  assert.equal(deviceOf("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile/15E148"), "tablet");
  assert.equal(deviceOf("Mozilla/5.0 (Linux; Android 14; SM-X700) Safari/537.36"), "tablet");
});

test("robots, the owner's browser and junk are not counted", async () => {
  for (const agent of ["Mozilla/5.0 (compatible; Googlebot/2.1)", "Mozilla/5.0 HeadlessChrome/140", "curl/8.11", "python-requests/2.3", "node", ""]) {
    await view(id(), id(), `/${tag}/a`, { agent });
  }
  await view(id(), id(), `/${tag}/a`, { headers: { Cookie: `other=1; ${ADMIN_COOKIE}=anything` } });
  const [visitor, key] = [id(), id()];
  const junk = [
    { visitor: visitor.slice(1), view: key }, { visitor: `${visitor}x`, view: key }, { visitor: visitor.replace("_", "."), view: key },
    { visitor: [visitor], view: key }, { visitor, view: 5 }, { view: key }, { visitor },
    { visitor, view: key, path: "no-slash" }, { visitor, view: key, path: "https://evil.example/" }, { visitor, view: key, path: ["/a"] },
  ];
  for (const body of junk) await send({ type: "view", path: `/${tag}/a`, ...body });
  assert.equal(await none(), 0);
  // a tablet of a maker whose name holds "bot" is a visitor
  await view(visitor, key, `/${tag}/a`, { agent: "Mozilla/5.0 (Linux; Android 13; CUBOT P80) Chrome/140 Mobile Safari/537.36" });
  assert.equal(await none(), 1);
});

test("one view counts once; a visit goes on until 30 minutes pass without one", async () => {
  const [visitor, first, second, third] = [id(), id(), id(), id()];
  await send(
    { type: "view", visitor, view: first, path: `/${tag}/a?x=1#y`, source: " Google.com " },
    { agent: SAMSUNG, headers: { "cf-ipcountry": "bd" } },
  );
  await view(visitor, first);
  await view(visitor, second, `/${tag}/b`);
  let [visit, ...more] = await visits(visitor);
  assert.equal(more.length, 0);
  assert.deepEqual(
    [visit.is_new, visit.source, visit.first_path, visit.country, visit.device, visit.browser, visit.views, visit.seconds],
    [true, "google.com", `/${tag}/a`, "BD", "phone", "Samsung Internet", 2, 0],
  );
  assert.deepEqual(visit.pages.map((p) => p.path), [`/${tag}/a`, `/${tag}/b`]);

  await prisma.visit.update({ where: { id: visit.id }, data: { last_at: new Date(Date.now() - 31 * 60_000) } });
  await view(visitor, third, `/${tag}/c`, { headers: { "cf-ipcountry": "XX" } });
  [, visit] = await visits(visitor);
  assert.deepEqual([visit.is_new, visit.first_path, visit.country, visit.source, visit.views], [false, `/${tag}/c`, null, null, 1]);
});

test("time from an old tab does not reopen a finished visit", async () => {
  const [visitor, first] = [id(), id()];
  await view(visitor, first);
  const [old] = await visits(visitor);
  await prisma.visit.update({ where: { id: old.id }, data: { last_at: new Date(Date.now() - 31 * 60_000) } });
  await send({ type: "stay", view: first, seconds: 60 });
  await view(visitor, id(), `/${tag}/b`);
  const [before, now, ...more] = await visits(visitor);
  assert.deepEqual([more.length, before.views, before.seconds, now.views, now.first_path], [0, 1, 60, 1, `/${tag}/b`]);
});

test("two pages opened together make one visit", async () => {
  const visitor = id();
  await Promise.all([view(visitor, id()), view(visitor, id(), `/${tag}/b`), view(visitor, id(), `/${tag}/c`)]);
  const [visit, ...more] = await visits(visitor);
  assert.deepEqual([more.length, visit.views, visit.pages.length], [0, 3, 3]);
});

test("time on a page is a total: never lowered, at most an hour, and the visit grows by the difference", async () => {
  const [visitor, first, second] = [id(), id(), id()];
  await view(visitor, first);
  const times = async () => {
    const [visit] = await visits(visitor);
    return [visit.seconds, ...visit.pages.map((p) => p.seconds)];
  };
  const stay = (key, seconds, options) => send({ type: "stay", view: key, seconds }, options);
  await stay(first, 30);
  await stay(first, 10);
  assert.deepEqual(await times(), [30, 30]);
  await stay(first, 90.9);
  assert.deepEqual(await times(), [90, 90]);
  for (const junk of [-1, "50", null, {}]) await stay(first, junk);
  await stay(id(), 60); // a page that was never seen
  await stay(first, 200, { agent: "Googlebot" });
  await stay(first, 200, { headers: { Cookie: `${ADMIN_COOKIE}=x` } });
  assert.deepEqual(await times(), [90, 90]);
  await stay(first, 999999);
  await Promise.all([view(visitor, second, `/${tag}/b`), stay(second, 5)]); // the time may come right behind its page
  await Promise.all([stay(second, 20), stay(second, 20)]);
  assert.deepEqual(await times(), [3620, 3600, 20]);
});

test("actions are counted for the visit of that page", async () => {
  const [visitor, key] = [id(), id()];
  const action = (name, of = key) => send({ type: "action", view: of, name });
  await Promise.all([view(visitor, key), action("search")]);
  for (const name of ["search", "read_end", "wall", "outbound", "download"]) await action(name);
  for (const name of ["hack", "", ["search"], undefined]) await action(name);
  await action("search", id());
  await send({ type: "action", view: key, name: "search" }, { agent: "curl/8" });
  const [visit] = await visits(visitor);
  assert.deepEqual(visit.actions.map((a) => [a.action, a.count]), [["download", 1], ["outbound", 1], ["read_end", 1], ["search", 2], ["wall", 1]]);
});

test("visits are deleted after 400 days, with their pages", async () => {
  const [gone, kept] = [id(), id()];
  const make = (visitor, age) => {
    const at = new Date(Date.now() - age * DAY);
    return prisma.visit.create({
      data: {
        visitor, started_at: at, last_at: at, is_new: true, first_path: "/", device: "computer", browser: "Chrome", views: 1,
        pages: { create: { key: visitor, path: "/", at } },
      },
    });
  };
  await make(gone, 401);
  await make(kept, 399);
  await purgeDashboard({ counts: { kind: tag }, errors: { path: `/${tag}/none` }, visits: { visitor: { in: [gone, kept] } } });
  assert.deepEqual((await prisma.visit.findMany({ where: { visitor: { in: [gone, kept] } } })).map((v) => v.visitor), [kept]);
  assert.equal(await prisma.pageView.count({ where: { key: gone } }), 0);
});
