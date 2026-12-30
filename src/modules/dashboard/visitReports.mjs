// The Visitors tab and "right now": our own visits, counted by the database
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.mjs";
import { visitorsAdvice } from "./advice.mjs";
import { pageNames, sourceName } from "./names.mjs";
import { dayKey, dayList, endOf, periodOf, startOf } from "./range.mjs";

const MINUTE = 60 * 1000;
const ACTION_NAMES = {
  read_end: "Read a page to the end",
  search: "Used the search",
  wall: "Saw the ad-block wall",
  outbound: "Clicked a link to another site",
  download: "Downloaded something",
};
const countries = new Intl.DisplayNames(["en"], { type: "region" });

// A percentage with one decimal
export const share = (part, all) => (all ? Math.round((part / all) * 1000) / 10 : 0);

const between = (column, from, to) => Prisma.sql`${Prisma.raw(column)} >= ${startOf(from)} AND ${Prisma.raw(column)} < ${endOf(to)}`;

const FIGURES = Prisma.sql`COUNT(DISTINCT v.visitor) AS visitors, COUNT(DISTINCT CASE WHEN v.is_new THEN v.visitor END) AS fresh,
  COUNT(*) AS visits, SUM(v.views) AS views, SUM(v.seconds) AS seconds, SUM(v.seconds >= 10 OR v.views >= 2) AS engaged`;

function figures(row) {
  const visits = Number(row?.visits ?? 0);
  return {
    visitors: Number(row?.visitors ?? 0),
    fresh: Number(row?.fresh ?? 0),
    visits,
    views: Number(row?.views ?? 0),
    secs: visits ? Math.round(Number(row.seconds) / visits) : 0,
    engaged: share(Number(row?.engaged ?? 0), visits),
  };
}
const UNKNOWN = { visitors: null, fresh: null, visits: null, views: null, secs: null, engaged: null };

// The first day ever counted, or null
async function countingSince() {
  const first = await prisma.visit.findFirst({ orderBy: { started_at: "asc" }, select: { started_at: true } });
  return first && dayKey(first.started_at);
}

// Days and totals of a period and the one before. Null where counting had not begun; `previous` and `full` only
// when the whole of both periods was counted.
export async function visitorNumbers({ from, to, beforeFrom, beforeTo }) {
  const since = await countingSince();
  const counted = since !== null && since <= to;
  const full = since !== null && since <= beforeFrom;
  const totals = (a, b) => prisma.$queryRaw`SELECT ${FIGURES} FROM Visit v WHERE ${between("v.started_at", a, b)}`;
  const [rows, [current], [before]] = counted
    ? await Promise.all([
        prisma.$queryRaw`SELECT DATE(v.started_at) AS day, ${FIGURES} FROM Visit v WHERE ${between("v.started_at", beforeFrom, to)} GROUP BY day`,
        totals(from, to),
        totals(beforeFrom, beforeTo),
      ])
    : [[], [], []];
  const found = new Map(rows.map((row) => [dayKey(row.day), row]));
  const days = (a, b) => dayList(a, b).map((day) => ({ day, ...(counted && day >= since ? figures(found.get(day)) : UNKNOWN) }));
  return {
    since,
    full,
    days: days(from, to),
    before: days(beforeFrom, beforeTo),
    totals: counted ? figures(current) : null,
    previous: full ? figures(before) : null,
  };
}

// The database puts raw sources into names, so a visitor who came by two of one name counts once
async function sourceCase(from, to) {
  const found = await prisma.$queryRaw`SELECT v.source AS source FROM Visit v WHERE ${between("v.started_at", from, to)} AND v.source IS NOT NULL
    GROUP BY v.source ORDER BY COUNT(*) DESC LIMIT 1000`; // a query takes only so many values
  const named = new Map();
  for (const { source } of found) {
    const name = sourceName(source);
    if (name !== "Other websites") named.set(name, [...(named.get(name) ?? []), source]);
  }
  const known = [...named].map(([name, sources]) => Prisma.sql`WHEN v.source IN (${Prisma.join(sources)}) THEN ${name}`);
  return Prisma.sql`CASE WHEN v.source IS NULL THEN 'Direct' ${known.length ? Prisma.join(known, " ") : Prisma.empty} ELSE 'Other websites' END`;
}

// What each table is grouped by. `amount` is what it is sorted by: visitors, or views for pages.
const tableSpecs = (source) => ({
  source: { name: source },
  first: { name: Prisma.sql`v.first_path` },
  page: {
    name: Prisma.sql`p.path`,
    from: Prisma.sql`PageView p JOIN Visit v ON v.id = p.visit_id`,
    at: "p.at",
    amount: Prisma.sql`COUNT(*)`,
    seconds: Prisma.sql`p.seconds`,
  },
  country: { name: Prisma.sql`COALESCE(v.country, '')` },
  device: { name: Prisma.sql`v.device` },
  browser: { name: Prisma.sql`v.browser` },
  action: {
    name: Prisma.sql`a.action`,
    from: Prisma.sql`VisitAction a JOIN Visit v ON v.id = a.visit_id`,
    extra: Prisma.sql`, SUM(a.count) AS times`,
  },
});

// The 100 biggest rows of a period; with `names`, just those rows
function tableRows({ name, from = Prisma.sql`Visit v`, at = "v.started_at", amount = Prisma.sql`COUNT(DISTINCT v.visitor)`, seconds = Prisma.sql`v.seconds`, extra = Prisma.empty }, period, names) {
  return prisma.$queryRaw`SELECT ${name} AS name, ${amount} AS amount, COUNT(DISTINCT v.visitor) AS visitors,
      COUNT(DISTINCT CASE WHEN v.is_new THEN v.visitor END) AS fresh, COUNT(*) AS entries, SUM(${seconds}) AS seconds,
      COUNT(DISTINCT v.id) AS visits, COUNT(DISTINCT CASE WHEN v.seconds >= 10 OR v.views >= 2 THEN v.id END) AS engaged ${extra}
    FROM ${from} WHERE ${between(at, period.from, period.to)} GROUP BY name
    ${names ? Prisma.sql`HAVING name IN (${Prisma.join(names)})` : Prisma.sql`ORDER BY amount DESC, name LIMIT 100`}`;
}

// How many members who joined in the counted part of the period came from each source and arrived on each page
async function joinedCounts({ from, to }, since) {
  const members = await prisma.siteUser.findMany({
    where: { is_test: false, created_at: { gte: startOf(since > from ? since : from), lt: endOf(to) } },
    select: { source: true, first_page: true },
  });
  const tally = (names) => names.filter(Boolean).reduce((map, name) => map.set(name, (map.get(name) ?? 0) + 1), new Map());
  return { source: tally(members.map((m) => m.source && sourceName(m.source))), first: tally(members.map((m) => m.first_page)) };
}

// Visitors and new members by where they came from, for "Where to promote"; null when nothing was counted
export async function sourceNumbers({ from, to }) {
  const since = await countingSince();
  if (!since || since > to) return null;
  const spec = tableSpecs(await sourceCase(from, to)).source;
  const [rows, joined] = await Promise.all([tableRows(spec, { from, to }), joinedCounts({ from, to }, since)]);
  if (!rows.length) return null;
  return rows.map((r) => {
    const [visitors, members] = [Number(r.amount), joined.source.get(r.name) ?? 0];
    return { name: r.name, visitors, joined: members, rate: share(members, visitors) };
  });
}

async function tables({ from, to, beforeFrom, beforeTo }, { since, full }) {
  const specs = tableSpecs(await sourceCase(beforeFrom, to));
  const read = [];
  // One after another: the website needs the few database connections too
  for (const [dim, spec] of Object.entries(specs)) {
    const rows = await tableRows(spec, { from, to });
    const old = full && rows.length ? await tableRows(spec, { from: beforeFrom, to: beforeTo }, rows.map((r) => r.name)) : [];
    read.push([dim, rows, new Map(old.map((r) => [r.name, Number(r.amount)]))]);
  }
  const joined = await joinedCounts({ from, to }, since);
  const paths = await pageNames(read.filter(([dim]) => dim === "first" || dim === "page").flatMap(([, rows]) => rows.map((r) => r.name)));
  const label = {
    first: (path) => ({ name: paths.get(path), path }),
    page: (path) => ({ name: paths.get(path), path }),
    country: (code) => ({ name: code ? countries.of(code) : "Unknown" }),
    device: (device) => ({ name: device[0].toUpperCase() + device.slice(1) }),
    action: (action) => ({ name: ACTION_NAMES[action] }),
  };
  return Object.fromEntries(
    read.map(([dim, rows, old]) => [
      dim,
      rows.map((r) => ({
        ...(label[dim]?.(r.name) ?? { name: r.name }),
        v: Number(r.amount),
        before: full ? (old.get(r.name) ?? 0) : null,
        fresh: share(Number(r.fresh), Number(r.visitors)),
        secs: Math.round(Number(r.seconds) / Number(r.entries)),
        engaged: share(Number(r.engaged), Number(r.visits)),
        ...(joined[dim] && { joined: share(joined[dim].get(r.name) ?? 0, Number(r.amount)) }),
        ...(dim === "action" && { times: Number(r.times) }),
      })),
    ]),
  );
}

// Visits started in each hour of each weekday (UTC), Monday first
async function busyHours({ from, to }) {
  const rows = await prisma.$queryRaw`SELECT WEEKDAY(v.started_at) AS d, HOUR(v.started_at) AS h, COUNT(*) AS visits
    FROM Visit v WHERE ${between("v.started_at", from, to)} GROUP BY d, h`;
  const hours = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const { d, h, visits } of rows) hours[Number(d)][Number(h)] = Number(visits);
  return hours;
}

// Share of the period's visitors who had been here before it, or came on a second day
async function returningShare({ from, to }) {
  const [row] = await prisma.$queryRaw`SELECT COUNT(*) AS visitors, SUM(t.fresh = 0 OR t.on_days > 1) AS back FROM
    (SELECT MAX(v.is_new) AS fresh, COUNT(DISTINCT DATE(v.started_at)) AS on_days
      FROM Visit v WHERE ${between("v.started_at", from, to)} GROUP BY v.visitor) t`;
  return share(Number(row.back ?? 0), Number(row.visitors));
}

export async function visitorsReport({ days, now = new Date() } = {}) {
  const period = periodOf(days, now);
  const { range } = period;
  const numbers = await visitorNumbers(range);
  const { since, full, totals, previous } = numbers;
  const head = { since, ...visitorsAdvice(totals, previous, period.days), range };
  if (!totals) {
    const empty = Object.fromEntries(Object.keys(tableSpecs()).map((dim) => [dim, []]));
    return { ...head, days: [], before: null, totals: null, previous: null, tables: empty, hours: [], returning: null };
  }
  const [rows, hours, returning] = await Promise.all([tables(range, numbers), busyHours(range), returningShare(range)]);
  return { ...head, days: numbers.days, before: full ? numbers.before : null, totals, previous, tables: rows, hours, returning };
}

export async function nowReport({ now = new Date() } = {}) {
  const ago = (minutes) => new Date(now.getTime() - minutes * MINUTE);
  const [[{ people }], views] = await Promise.all([
    prisma.$queryRaw`SELECT COUNT(DISTINCT visitor) AS people FROM Visit WHERE last_at >= ${ago(5)} AND last_at <= ${now}`,
    // One page is on screen an hour at most, so nothing older can reach into the last 30 minutes
    prisma.pageView.findMany({
      where: { at: { gte: ago(90), lte: now } },
      select: { at: true, seconds: true, path: true, visit: { select: { visitor: true, last_at: true } } },
      orderBy: [{ at: "asc" }, { id: "asc" }],
    }),
  ]);
  const minutes = Array.from({ length: 30 }, (_, i) => {
    const [start, end] = [ago(30 - i), ago(29 - i)];
    const on = views.filter((p) => p.at <= end && p.at.getTime() + p.seconds * 1000 > start.getTime());
    return new Set(on.map((p) => p.visit.visitor)).size;
  });
  // The page each of them opened last
  const latest = new Map(views.filter((p) => p.visit.last_at >= ago(5)).map((p) => [p.visit.visitor, p.path]));
  const counts = new Map();
  for (const path of latest.values()) counts.set(path, (counts.get(path) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  const names = await pageNames(top.map(([path]) => path));
  return { people: Number(people), minutes, pages: top.map(([path, count]) => ({ name: names.get(path), people: count })) };
}
