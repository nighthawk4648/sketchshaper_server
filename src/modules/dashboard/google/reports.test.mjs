import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../../db/prisma.mjs";
import { countryName } from "./countries.mjs";
import { googleClicks, googleReport, kindOf, mergeRows, pathOf, promoteJob, promoteNumbers, searchWords, totalsOf } from "./reports.mjs";
import { searchReader } from "./searchConsole.mjs";

// Uses the local dev database: throwaway rows, removed at the end. Google is never asked: the answers are here.
const tag = `zz${String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[d])}`;
const category = await prisma.category.create({ data: { name: `${tag} plugins`, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: tag, short_description: "t", category_id: category.id } });
const plugin = await prisma.asset.create({
  data: { name: `${tag} Bevel`, cover: "x.jpg", resolution: "x", size: "x", sub_category_id: sub.id, created_at: new Date("2002-03-14T10:00:00Z") },
});
await prisma.pageCheck.create({ data: { path: `/${tag}/x`, state: `${tag} indexed`, checked_at: new Date("2002-03-10T00:00:00Z") } });
console.error = () => {};

test.after(async () => {
  await prisma.pageCheck.deleteMany({ where: { path: { startsWith: `/${tag}/` } } });
  await prisma.category.delete({ where: { id: category.id } });
  await prisma.$disconnect();
});

const NOW = new Date("2002-03-20T12:00:00Z"); // Google has 1 to 17 March: 7 days are 11 to 17, before them 4 to 10
const day = (n) => `2002-03-${String(n).padStart(2, "0")}`;
const row = (keys, clicks, impressions, position) => ({ keys: [keys].flat(), clicks, impressions, position });
const site = "https://www.sketchshaper.com";
const bevel = `/sketchup-plugins/free/bevel-${plugin.id}`;

const history = Array.from({ length: 17 }, (_, i) => row(day(i + 1), i < 10 ? 1 : 2, 10, 5));
const dated = [
  row([day(5), site + bevel], 5, 9, 1),
  row([day(11), site + bevel], 2, 9, 1),
  row([day(11), `${site}/`], 4, 9, 1),
  row([day(17), `${site}/textures-5`], 3, 9, 1),
];
const tables = {
  query: {
    now: [row("bevel plugin", 5, 50, 2), row("office chair model", 1, 80, 12), row("sketch shaper", 9, 20, 1), row("3d warehouse sofa", 0, 100, 9)],
    before: [row("office chair model", 3, 60, 11), row("old words", 4, 9, 3)],
  },
  page: {
    now: [
      row(site + bevel, 6, 20, 3),
      row(`${site}${bevel}?utm=1`, 2, 10, 9),
      row(`${site}/textures-5`, 3, 30, 4),
      row(`${site}/`, 4, 10, 1),
      row(`${site}/blog/a-999999999`, 1, 5, 2),
    ],
    before: [row(site + bevel, 1, 5, 3), row(`${site}/gone-page`, 7, 70, 2)],
  },
  country: { now: [row("ind", 5, 100, 4), row("bgd", 2, 200, 6), row("zzz", 0, 5, 8)], before: [row("ind", 4, 90, 4)] },
  device: { now: [row("DESKTOP", 6, 90, 4), row("MOBILE", 1, 10, 6)], before: [] },
  "query+page": {
    now: [row(["bevel plugin", site + bevel], 5, 50, 2), row(["office chair model", `${site}/all-assets`], 1, 80, 12), row(["sketch shaper", `${site}/`], 9, 20, 1)],
  },
};
function query({ startDate, endDate, dimensions }) {
  const asked = dimensions.join("+");
  if (asked === "date") return history.filter((r) => r.keys[0] >= startDate && r.keys[0] <= endDate);
  if (asked === "date+page") return dated;
  return tables[asked][startDate === day(4) ? "before" : "now"] ?? [];
}
const sitemaps = [
  { lastDownloaded: "2002-03-16T01:00:00.000Z", errors: "0", contents: [{ type: "web", submitted: "12" }, { type: "image", submitted: "99" }] },
];
const google = () => searchReader({ query: async (body) => query(body), sitemaps: async () => sitemaps });
const down = () => {
  const fail = async () => {
    throw new Error("Google is down");
  };
  return searchReader({ query: fail, sitemaps: fail });
};
const pick = (rows, name) => rows.find((r) => r.name === name);

test("kinds of page, paths and sums", () => {
  for (const [path, kind] of [
    ["/", "home"], ["/sketchup-plugins-3", "plugins"], ["/sketchup-plugins/free/bevel-7", "plugins"], ["/textures-5", "textures"],
    ["/textures/wood/oak-texture", "textures"], ["/sketchup-3d-models-1/chairs-4", "models"], ["/all-assets", "models"],
    ["/blog", "blog"], ["/blog/news-4", "blog"], ["/pricing", "other"], ["/texturesque", "other"],
  ]) {
    assert.equal(kindOf(path), kind, path);
  }
  assert.equal(pathOf("https://sketchshaper.com/pricing/?a=1#b"), "/pricing");
  assert.equal(pathOf(site), "/");
  assert.deepEqual(totalsOf([]), { clicks: 0, shown: 0, rate: 0, place: null });
  assert.deepEqual(totalsOf([row("a", 1, 3, 2), row("b", 0, 1, 10)]), { clicks: 1, shown: 4, rate: 25, place: 4 });
  const many = Array.from({ length: 600 }, (_, i) => row(`w${i}`, i, 1, 1));
  assert.equal(mergeRows(many, []).length, 500);
  assert.deepEqual([countryName("bgd"), countryName("USA"), countryName("zzz")], ["Bangladesh", "United States", "Unknown"]);
});

test("the Google tab ends on the last day Google has, with what fell away listed too", async () => {
  const report = await googleReport({ days: 7, now: NOW, gsc: google() });
  assert.deepEqual(
    [report.connected, report.title, report.note],
    [true, "14 clicks from Google", "100% more than the 7 days before"],
  );
  assert.deepEqual(report.range, { from: day(11), to: day(17), beforeFrom: day(4), beforeTo: day(10) });
  assert.deepEqual(report.totals, { clicks: 14, shown: 70, rate: 20, place: 5 });
  assert.deepEqual(report.previous, { clicks: 7, shown: 70, rate: 10, place: 5 });
  assert.deepEqual([report.days.length, report.before.length], [7, 7]);
  assert.deepEqual(report.days[0], { day: day(11), clicks: 2, shown: 10, place: 5 });

  const { query: words, page, country, device } = report.tables;
  assert.deepEqual(words.map((r) => r.name), ["sketch shaper", "bevel plugin", "old words", "office chair model", "3d warehouse sofa"]);
  assert.deepEqual(pick(words, "office chair model"), {
    name: "office chair model", clicks: 1, shown: 80, place: 12, before: 3,
    sub: [{ name: "All models", path: "/all-assets", clicks: 1, shown: 80, place: 12 }],
  });
  assert.deepEqual(pick(words, "old words"), { name: "old words", clicks: 0, shown: 0, place: null, before: 4, sub: [] });
  assert.deepEqual(pick(page, `${tag} Bevel`), {
    name: `${tag} Bevel`, path: bevel, clicks: 8, shown: 30, place: 5, before: 1,
    sub: [{ name: "bevel plugin", clicks: 5, shown: 50, place: 2 }],
  });
  assert.deepEqual([pick(page, "/gone-page").clicks, pick(page, "/gone-page").before], [0, 7]);
  assert.deepEqual(country.map((r) => r.name), ["India", "Bangladesh", "Unknown"]);
  assert.deepEqual(device.map((r) => r.name), ["Computer", "Phone"]);
  assert.deepEqual(report.brand, { name: 9, other: 6 });
  assert.deepEqual(report.sitemap, { readAt: "2002-03-16T01:00:00.000Z", pages: 12, errors: 0 });
  assert.deepEqual(pick(report.index.states, `${tag} indexed`), { name: `${tag} indexed`, count: 1 });
  assert.ok(report.index.total >= 1 && report.index.checkedAt instanceof Date);
});

test("where to promote: the doors, the weeks, the countries and one job", async () => {
  const gsc = google();
  const report = await promoteNumbers({ days: 7, now: NOW, gsc });
  assert.deepEqual([report.connected, report.title, report.note], [true, "Start with the plugin pages", "From 7 to 2 Google visits a week"]);
  const job = { part: "promote", title: `Show 4 models on the ${tag} Bevel page`, why: "8 visits from Google" };
  assert.deepEqual(report.job, job);
  assert.deepEqual(report.doors, [
    { kind: "plugins", pages: 1, visits: 8 },
    { kind: "models", pages: 0, visits: 0 },
    { kind: "textures", pages: 1, visits: 3 },
    { kind: "blog", pages: 1, visits: 1 },
  ]);
  assert.equal(report.weeks.length, 7);
  assert.deepEqual(report.weeks[0], { day: day(11), plugins: 7, home: 4, models: 0, textures: 0 });
  assert.deepEqual(report.weeks.at(-1), { day: day(17), plugins: 2, home: 4, models: 0, textures: 3 });
  assert.deepEqual(report.mark, { day: day(14), text: "First plugin page" });
  assert.deepEqual(report.countries.map((c) => [c.name, c.shown, c.clicks]), [["Bangladesh", 200, 2], ["India", 100, 5], ["Unknown", 5, 0]]);
  assert.equal(report.sources, null); // no visits of our own were counted then

  assert.deepEqual(await promoteJob({ days: 7, now: NOW, gsc }), job);
  assert.deepEqual(await googleClicks({ days: 7, now: NOW, gsc }), { now: 14, before: 7 });
});

test("words for what to make leave out the brand and the warehouse", async () => {
  assert.deepEqual(await searchWords({ now: NOW, gsc: google() }), {
    words: [{ word: "bevel plugin", count: 50 }, { word: "office chair model", count: 80 }],
    almost: [{ name: "office chair model", path: "/all-assets", place: 12, shown: 80 }],
  });
});

test("when Google does not answer, only its parts are missing", async () => {
  const report = await googleReport({ days: 7, now: NOW, gsc: down() });
  assert.deepEqual(
    [report.connected, report.title, report.totals, report.tables, report.brand, report.sitemap],
    [false, "Google Search", null, null, null, null],
  );
  assert.ok(report.index.total >= 1); // what was checked before is ours

  const promote = await promoteNumbers({ days: 7, now: NOW, gsc: down() });
  assert.deepEqual(
    [promote.connected, promote.title, promote.job, promote.weeks, promote.doors, promote.countries, promote.range],
    [false, "Nothing from Google yet", null, null, null, null, null],
  );
  assert.equal(await googleClicks({ days: 7, now: NOW, gsc: down() }), null);
  assert.equal(await promoteJob({ days: 7, now: NOW, gsc: down() }), null);
  assert.equal(await searchWords({ now: NOW, gsc: down() }), null);
});
