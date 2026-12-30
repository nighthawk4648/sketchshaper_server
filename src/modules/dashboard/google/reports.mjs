// What the dashboard says about Google Search: the Google Search and "Where to promote" tabs, the words for
// "What to make" and the overview's line. `gsc` is a searchReader; tests pass one that never leaves the machine.
import { prisma } from "../../../db/prisma.mjs";
import { googleAdvice, promoteAdvice } from "../advice.mjs";
import { pageNames } from "../names.mjs";
import { DAY, dayKey, dayList, inside, periodOf, startOf } from "../range.mjs";
import { isBrand } from "../topics.mjs";
import { share, sourceNumbers } from "../visitReports.mjs";
import { countryName } from "./countries.mjs";
import { ROWS, search } from "./searchConsole.mjs";

const TABLE_ROWS = 500;
const DOORS = ["plugins", "models", "textures", "blog"];
const WEEK_KINDS = ["plugins", "home", "models", "textures"];
const DEVICES = { DESKTOP: "Computer", MOBILE: "Phone", TABLET: "Tablet" };

const tenth = (value) => Math.round(value * 10) / 10;
const daysBefore = (day, count) => dayKey(startOf(day).getTime() - count * DAY);

export function pathOf(url) {
  try {
    return new URL(url).pathname.replace(/(.)\/+$/, "$1");
  } catch {
    return url;
  }
}

// The kind of a page by its address. An asset's address has no numbers in its folders, a category's has.
export function kindOf(path) {
  const first = (path.split("/")[1] ?? "").replace(/-\d+$/, "");
  if (!first) return "home";
  if (/plugin/i.test(path)) return "plugins";
  if (first === "textures") return "textures";
  if (first === "sketchup-3d-models" || first === "all-assets") return "models";
  return first === "blog" ? "blog" : "other";
}

// Rows of Search Console put together. `place` is the average, weighted by how often each was shown.
export function totalsOf(rows) {
  let [clicks, shown, placed] = [0, 0, 0];
  for (const row of rows) {
    clicks += row.clicks;
    shown += row.impressions;
    placed += row.position * row.impressions;
  }
  return { clicks, shown, rate: share(clicks, shown), place: shown ? tenth(placed / shown) : null };
}

// Now and before side by side by name, so what fell away is listed too
export function mergeRows(current, before, keyOf = (row) => row.keys[0]) {
  const rows = new Map();
  const of = (row) => {
    const key = keyOf(row);
    if (!rows.has(key)) rows.set(key, { key, clicks: 0, shown: 0, placed: 0, before: 0 });
    return rows.get(key);
  };
  for (const row of current) {
    const own = of(row);
    own.clicks += row.clicks;
    own.shown += row.impressions;
    own.placed += row.position * row.impressions;
  }
  for (const row of before) of(row).before += row.clicks;
  return [...rows.values()]
    .filter((r) => r.shown || r.before)
    .sort((a, b) => Math.max(b.clicks, b.before) - Math.max(a.clicks, a.before) || b.shown - a.shown)
    .slice(0, TABLE_ROWS)
    .map(({ placed, ...r }) => ({ ...r, place: r.shown ? tenth(placed / r.shown) : null }));
}

// From rows by word and page: up to 5 pages of each word and 5 words of each page
export function subRows(pairs) {
  const word = (row) => row.keys[0];
  const path = (row) => pathOf(row.keys[1]);
  const group = (keyOf, subOf) => {
    const groups = new Map();
    for (const row of pairs) {
      const key = keyOf(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return new Map([...groups].map(([key, rows]) => [key, mergeRows(rows, [], subOf).slice(0, 5)]));
  };
  return { query: group(word, path), page: group(path, word) };
}

// How many pages of each kind Google showed, the visits they got, and the best page of each kind
export function doorNumbers(rows) {
  const clicks = new Map();
  for (const row of rows) {
    const path = pathOf(row.keys[0]);
    clicks.set(path, (clicks.get(path) ?? 0) + row.clicks);
  }
  const doors = new Map(DOORS.map((kind) => [kind, { kind, pages: 0, visits: 0 }]));
  const tops = new Map();
  for (const [path, visits] of clicks) {
    const door = doors.get(kindOf(path));
    if (!door) continue;
    door.pages += 1;
    door.visits += visits;
    if (visits > (tops.get(door.kind)?.visits ?? 0)) tops.set(door.kind, { kind: door.kind, path, visits });
  }
  return { doors: [...doors.values()], tops: [...tops.values()] };
}

// For each day, the visits of the 7 days up to it by kind of page. `rows` are by date and page.
export function weekRows(rows, from, to) {
  const byDay = new Map();
  for (const row of rows) {
    const [day, url] = row.keys;
    const kind = kindOf(pathOf(url));
    if (!byDay.has(day)) byDay.set(day, {});
    byDay.get(day)[kind] = (byDay.get(day)[kind] ?? 0) + row.clicks;
  }
  return dayList(from, to).map((day) => {
    const week = Array.from({ length: 7 }, (_, back) => byDay.get(daysBefore(day, back)));
    return { day, ...Object.fromEntries(WEEK_KINDS.map((kind) => [kind, week.reduce((sum, d) => sum + (d?.[kind] ?? 0), 0)])) };
  });
}

// ----- reading -----

async function allRows(gsc, body) {
  const rows = [];
  for (let startRow = 0; ; startRow += ROWS) {
    const page = await gsc.query({ ...body, rowLimit: ROWS, startRow });
    rows.push(...page);
    if (page.length < ROWS) return rows;
  }
}

// The days of a report end on the last day Google has; null when Google cannot be read
async function latest(gsc, days, now) {
  // Long enough for two periods of 90 days, whichever is asked
  const rows = await gsc.remember("days", () =>
    allRows(gsc, { startDate: daysBefore(dayKey(now), 200), endDate: dayKey(now), dimensions: ["date"] }),
  );
  if (!rows?.length) return null;
  const end = rows.reduce((last, row) => (row.keys[0] > last ? row.keys[0] : last), "");
  return { rows, ...periodOf(days, startOf(end)) };
}

const within = (rows, from, to) => rows.filter((row) => row.keys[0] >= from && row.keys[0] <= to);

const read = (gsc, key, dimensions, from, to) => gsc.remember(key, () => allRows(gsc, { startDate: from, endDate: to, dimensions }));

// One dimension for the period and the one before
const both = (gsc, name, seen) =>
  gsc.remember(`${name}:${seen.days}`, async () => ({
    now: await allRows(gsc, { startDate: seen.range.from, endDate: seen.range.to, dimensions: [name] }),
    before: await allRows(gsc, { startDate: seen.range.beforeFrom, endDate: seen.range.beforeTo, dimensions: [name] }),
  }));

const pairsOf = (gsc, seen) => read(gsc, `pairs:${seen.days}`, ["query", "page"], seen.range.from, seen.range.to);

async function sitemapNumbers(gsc) {
  const list = await gsc.remember("sitemaps", () => gsc.sitemaps());
  if (!list?.length) return null;
  const web = list.flatMap((s) => s.contents ?? []).filter((c) => c.type === "web");
  return {
    readAt: list.map((s) => s.lastDownloaded).filter(Boolean).sort().at(-1) ?? null,
    pages: web.reduce((sum, c) => sum + Number(c.submitted ?? 0), 0),
    errors: list.reduce((sum, s) => sum + Number(s.errors ?? 0), 0),
  };
}

// What the page checks found so far
async function indexStates() {
  const rows = await prisma.pageCheck.groupBy({ by: ["state"], _count: { _all: true }, _max: { checked_at: true } });
  if (!rows.length) return null;
  return {
    total: rows.reduce((sum, r) => sum + r._count._all, 0),
    checkedAt: new Date(Math.max(...rows.map((r) => r._max.checked_at))),
    states: rows.map((r) => ({ name: r.state, count: r._count._all })).sort((a, b) => b.count - a.count),
  };
}

export async function googleReport({ days, now = new Date(), gsc = search } = {}) {
  const [seen, index] = await Promise.all([latest(gsc, days, now), indexStates()]);
  if (!seen) {
    const nothing = { range: null, days: null, before: null, totals: null, previous: null, tables: null, brand: null, sitemap: null };
    return { connected: false, ...googleAdvice(null), ...nothing, index };
  }
  const { range, rows } = seen;
  const [queries, pages, countries, devices, pairs, sitemap] = await Promise.all([
    both(gsc, "query", seen),
    both(gsc, "page", seen),
    both(gsc, "country", seen),
    both(gsc, "device", seen),
    pairsOf(gsc, seen),
    sitemapNumbers(gsc),
  ]);
  const totals = totalsOf(within(rows, range.from, range.to));
  const previous = totalsOf(within(rows, range.beforeFrom, range.beforeTo));
  const daily = (from, to) => {
    const found = new Map(rows.map((row) => [row.keys[0], row]));
    return dayList(from, to).map((day) => {
      const { clicks, shown, place } = totalsOf(found.has(day) ? [found.get(day)] : []);
      return { day, clicks, shown, place };
    });
  };

  const merged = {
    query: queries && mergeRows(queries.now, queries.before),
    page: pages && mergeRows(pages.now, pages.before, (row) => pathOf(row.keys[0])),
    country: countries && mergeRows(countries.now, countries.before),
    device: devices && mergeRows(devices.now, devices.before),
  };
  const sub = pairs && subRows(pairs);
  const subOf = (dim, key) => sub?.[dim].get(key) ?? [];
  const names = await pageNames([
    ...(merged.page ?? []).map((r) => r.key),
    ...(merged.query ?? []).flatMap((r) => subOf("query", r.key).map((s) => s.key)),
  ]);
  const figures = ({ clicks, shown, place }) => ({ clicks, shown, place });
  const shape = {
    query: (r) => ({
      name: r.key,
      ...figures(r),
      before: r.before,
      sub: subOf("query", r.key).map((s) => ({ name: names.get(s.key), path: s.key, ...figures(s) })),
    }),
    page: (r) => ({
      name: names.get(r.key),
      path: r.key,
      ...figures(r),
      before: r.before,
      sub: subOf("page", r.key).map((s) => ({ name: s.key, ...figures(s) })),
    }),
    country: (r) => ({ name: countryName(r.key), ...figures(r), before: r.before }),
    device: (r) => ({ name: DEVICES[r.key] ?? r.key, ...figures(r), before: r.before }),
  };

  const clicksOf = (list) => list.reduce((sum, row) => sum + row.clicks, 0);
  return {
    connected: true,
    ...googleAdvice(totals, previous, seen.days),
    range,
    days: daily(range.from, range.to),
    before: daily(range.beforeFrom, range.beforeTo),
    totals,
    previous,
    tables: Object.fromEntries(Object.entries(merged).map(([dim, list]) => [dim, list && list.map(shape[dim])])),
    brand: queries && {
      name: clicksOf(queries.now.filter((r) => isBrand(r.keys[0]))),
      other: clicksOf(queries.now.filter((r) => !isBrand(r.keys[0]))),
    },
    sitemap,
    index,
  };
}

// The day the first plugin's page appeared, to mark on the chart
async function pluginMark(range) {
  const first = await prisma.asset.findFirst({
    where: { sub_category: { category: { name: { contains: "plugin" } } } },
    orderBy: { created_at: "asc" },
    select: { created_at: true },
  });
  return first && inside(first.created_at, range) ? { day: dayKey(first.created_at), text: "First plugin page" } : null;
}

async function doorsAndTops(rows) {
  const { doors, tops } = doorNumbers(rows);
  const names = await pageNames(tops.map((t) => t.path));
  return { doors, tops: tops.map(({ kind, path, visits }) => ({ kind, name: names.get(path), visits })) };
}

export async function promoteNumbers({ days, now = new Date(), gsc = search } = {}) {
  // Our own visits run up to today, Google's numbers stop a few days before
  const [seen, sources] = await Promise.all([latest(gsc, days, now), sourceNumbers(periodOf(days, now).range)]);
  const [pages, dated, countries, mark] = seen
    ? await Promise.all([
        both(gsc, "page", seen),
        read(gsc, `weeks:${seen.days}`, ["date", "page"], daysBefore(seen.range.from, 6), seen.range.to),
        both(gsc, "country", seen),
        pluginMark(seen.range),
      ])
    : [null, null, null, null];
  const { doors, tops } = pages ? await doorsAndTops(pages.now) : { doors: null, tops: [] };
  const weeks = dated && weekRows(dated, seen.range.from, seen.range.to);
  const { title, note, job } = promoteAdvice({ doors: doors ?? [], weeks: weeks ?? [], tops });
  return {
    range: seen?.range ?? null,
    title,
    note,
    job,
    connected: Boolean(seen),
    weeks,
    mark,
    doors,
    countries:
      countries &&
      countries.now
        .map((r) => ({ name: countryName(r.keys[0]), shown: r.impressions, clicks: r.clicks }))
        .sort((a, b) => b.shown - a.shown)
        .slice(0, 7),
    sources,
  };
}

// The job alone, for the overview: it needs no more than the pages
export async function promoteJob({ days, now = new Date(), gsc = search } = {}) {
  const seen = await latest(gsc, days, now);
  const pages = seen && (await both(gsc, "page", seen));
  if (!pages) return null;
  return promoteAdvice({ ...(await doorsAndTops(pages.now)), weeks: [] }).job;
}

// Clicks of the period and the one before, for the overview's title; null when Google cannot be read
export async function googleClicks({ days, now = new Date(), gsc = search } = {}) {
  const seen = await latest(gsc, days, now);
  if (!seen) return null;
  const clicks = (from, to) => totalsOf(within(seen.rows, from, to)).clicks;
  return { now: clicks(seen.range.from, seen.range.to), before: clicks(seen.range.beforeFrom, seen.range.beforeTo) };
}

// What people typed into Google over 90 days, without the brand: the words with how often we were shown for them,
// and those just off the first page. Null when Google cannot be read.
export async function searchWords({ now = new Date(), gsc = search } = {}) {
  const seen = await latest(gsc, 90, now);
  if (!seen) return null;
  const [queries, pairs] = await Promise.all([both(gsc, "query", seen), pairsOf(gsc, seen)]);
  if (!queries) return null;
  const wanted = queries.now.filter((r) => !isBrand(r.keys[0]) && !/warehouse/i.test(r.keys[0]));
  const near = wanted
    .filter((r) => r.position >= 8 && r.position <= 20)
    .sort((a, b) => b.impressions - a.impressions)
    .slice(0, 8);
  const leads = pairs && subRows(pairs).query;
  return {
    words: wanted.map((r) => ({ word: r.keys[0], count: r.impressions })),
    almost: near.map((r) => ({
      name: r.keys[0],
      path: leads?.get(r.keys[0])?.[0]?.key ?? null,
      place: tenth(r.position),
      shown: r.impressions,
    })),
  };
}
