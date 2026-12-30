import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../db/prisma.mjs";
import { nowReport, sourceNumbers, visitorsReport } from "./visitReports.mjs";

// Uses the local dev database: throwaway rows of June 2003, so the reports are theirs alone
const tag = `tr${Date.now().toString(36)}`;
const NOW = new Date("2003-06-15T12:00:00Z"); // 7 days: 9 to 15 June, the period before: 2 to 8
const [a, b] = [`/${tag}/a`, `/${tag}/b`];
const person = (name) => `${tag}-${name}`.padEnd(22, "_");

let keys = 0;
function visit(name, at, { pages = [[a, 0]], actions = [], ...data }) {
  const started = new Date(`2003-06-${at}:00Z`);
  return prisma.visit.create({
    data: {
      visitor: person(name), started_at: started, last_at: started, is_new: false, first_path: pages[0][0], device: "computer",
      browser: "Chrome", views: pages.length, seconds: pages.reduce((sum, [, s]) => sum + s, 0), ...data,
      pages: { create: pages.map(([path, seconds]) => ({ key: `${tag}-p${(keys += 1)}`.padEnd(22, "_"), path, at: started, seconds })) },
      actions: { create: actions.map(([action, count]) => ({ action, count })) },
    },
  });
}

await visit("A", "03T10:00", { is_new: true, source: "google.com", pages: [[a, 5]] });
await visit("A", "10T10:00", { source: "google.co.in", country: "BD", pages: [[a, 60], [a, 20], [b, 20]], actions: [["search", 2]] });
await visit("B", "10T21:00", { is_new: true, source: "google.com", device: "phone", browser: "Safari", pages: [[b, 4]], actions: [["search", 1], ["read_end", 1]] });
await visit("B", "12T08:00", { source: "youtube.com", country: "BD", pages: [[a, 10], [b, 10]] });
await visit("C", "12T09:00", { is_new: true, country: "IN" });
const member = (name, data) =>
  prisma.siteUser.create({ data: { email: `${tag}-${name}@example.test`, created_at: new Date("2003-06-10T12:00:00Z"), ...data } });
await member("joined", { source: "google.com", first_page: a });
await member("tester", { source: "google.com", first_page: a, is_test: true });

test.after(async () => {
  await prisma.visit.deleteMany({ where: { visitor: { startsWith: tag } } });
  await prisma.siteUser.deleteMany({ where: { email: { startsWith: `${tag}-` } } });
  await prisma.$disconnect();
});

const day = (report, date) => report.days.find((d) => d.day === date);

test("days before counting began are unknown, days without visits are zero, and no comparison is made", async () => {
  const report = await visitorsReport({ days: 7, now: NOW });
  assert.deepEqual([report.since, report.title, report.note, report.before, report.previous], ["2003-06-03", "3 visitors", "", null, null]);
  assert.deepEqual(report.totals, { visitors: 3, fresh: 2, visits: 4, views: 7, secs: 31, engaged: 50 });
  assert.deepEqual(day(report, "2003-06-09"), { day: "2003-06-09", visitors: 0, fresh: 0, visits: 0, views: 0, secs: 0, engaged: 0 });
  assert.deepEqual(day(report, "2003-06-10"), { day: "2003-06-10", visitors: 2, fresh: 1, visits: 2, views: 4, secs: 52, engaged: 50 });
  assert.ok(report.tables.source.every((row) => row.before === null));

  const early = await visitorsReport({ days: 7, now: new Date("2002-06-15T12:00:00Z") });
  assert.deepEqual([early.totals, early.days, early.tables.page, early.returning], [null, [], [], null]);
});

test("the tables, the busy hours and who came back, against the whole period before", async (t) => {
  const d = await visit("D", "02T10:00", { is_new: true, source: "direct" });
  t.after(() => prisma.visit.delete({ where: { id: d.id } }));
  const report = await visitorsReport({ days: 7, now: NOW });
  assert.deepEqual([report.title, report.note, report.previous.visitors, report.before.length], ["3 visitors", "50% more than the 7 days before", 2, 7]);

  const { tables } = report;
  assert.deepEqual(tables.source, [
    { name: "Google", v: 2, before: 1, fresh: 50, secs: 52, engaged: 50, joined: 50 },
    { name: "Direct", v: 1, before: 1, fresh: 100, secs: 0, engaged: 0, joined: 0 },
    { name: "YouTube", v: 1, before: 0, fresh: 0, secs: 20, engaged: 100, joined: 0 },
  ]);
  assert.deepEqual(tables.first, [
    { name: a, path: a, v: 3, before: 2, fresh: 33.3, secs: 40, engaged: 66.7, joined: 33.3 },
    { name: b, path: b, v: 1, before: 0, fresh: 100, secs: 4, engaged: 0, joined: 0 },
  ]);
  assert.deepEqual(tables.page, [
    { name: a, path: a, v: 4, before: 2, fresh: 33.3, secs: 23, engaged: 66.7 },
    { name: b, path: b, v: 3, before: 0, fresh: 50, secs: 11, engaged: 66.7 },
  ]);
  const short = (rows) => rows.map((r) => [r.name, r.v]);
  assert.deepEqual(short(tables.country), [["Bangladesh", 2], ["Unknown", 1], ["India", 1]]); // a tie goes by code, none first
  assert.deepEqual(short(tables.device), [["Computer", 3], ["Phone", 1]]);
  assert.deepEqual(short(tables.browser), [["Chrome", 3], ["Safari", 1]]);
  assert.deepEqual(tables.action.map((r) => [r.name, r.v, r.times]), [["Used the search", 2, 3], ["Read a page to the end", 1, 1]]);

  // Tuesday 10:00 and 21:00, Thursday 08:00 and 09:00
  assert.equal(report.hours.length, 7);
  assert.deepEqual([report.hours[1][10], report.hours[1][21], report.hours[3][8], report.hours[3][9]], [1, 1, 1, 1]);
  assert.equal(report.hours.flat().reduce((sum, n) => sum + n, 0), 4);
  assert.equal(report.returning, 66.7); // A had been here before, B came on a second day
});

test("visitors and new members by where they came from", async () => {
  assert.deepEqual(await sourceNumbers({ from: "2003-06-09", to: "2003-06-15" }), [
    { name: "Google", visitors: 2, joined: 1, rate: 50 },
    { name: "Direct", visitors: 1, joined: 0, rate: 0 },
    { name: "YouTube", visitors: 1, joined: 0, rate: 0 },
  ]);
  assert.equal(await sourceNumbers({ from: "2002-06-09", to: "2002-06-15" }), null);
});

test("right now: who is here, on which page, and the last 30 minutes", async () => {
  const report = await nowReport({ now: new Date("2003-06-12T09:03:00Z") });
  assert.deepEqual([report.people, report.pages, report.minutes.length], [1, [{ name: a, people: 1 }], 30]);
  assert.deepEqual(report.minutes.flatMap((n, i) => (n ? [[i, n]] : [])), [[26, 1]]);

  // still on screen two minutes later
  const longer = await visit("E", "12T10:00", { pages: [[b, 120]] });
  const later = await nowReport({ now: new Date("2003-06-12T10:03:00Z") });
  assert.deepEqual(later.minutes.flatMap((n, i) => (n ? [i] : [])), [26, 27, 28]);
  await prisma.visit.delete({ where: { id: longer.id } });
});
