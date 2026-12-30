// Reads what each tab of the dashboard needs and puts the answer together. The maths is in maths.mjs.
import { prisma } from "../../db/prisma.mjs";
import { config } from "../../config/config.mjs";
import { cut } from "../admin/adminLog.mjs";
import { AuthError } from "../auth/auth.service.mjs";
import { polarData } from "../payments/polarData.mjs";
import { summarise } from "../payments/summary.mjs";
import { errorsAdvice, makeAdvice, messagesAdvice, overviewTitle, paidAdvice, payingNote } from "./advice.mjs";
import {
  errorNumbers,
  groupOf,
  makeGroups,
  memberSteps,
  messageNumbers,
  monthsToGoal,
  pageVisits,
  periodNumbers,
  receivedRows,
  topCards,
  withoutTests,
} from "./maths.mjs";
import { googleClicks, promoteJob, promoteNumbers, searchWords } from "./google/reports.mjs";
import { DAY, dayKey, endOf, isoWeek, periodOf, startOf } from "./range.mjs";
import { groupWords } from "./topics.mjs";
import { visitorNumbers } from "./visitReports.mjs";

const JOB_PARTS = ["make", "promote", "paid"];
const DEFAULT_GOAL = 20;
const GOOGLE_WAIT = 3000;

// A cold or silent Google must not hold the overview: the read goes on and is remembered for the next time
function soon(promise, ms) {
  let timer;
  const late = new Promise((resolve) => (timer = setTimeout(resolve, ms, null)));
  return Promise.race([promise.catch(() => null), late]).finally(() => clearTimeout(timer));
}

const testAccounts = () => prisma.siteUser.findMany({ where: { is_test: true }, select: { id: true, email: true } });

// Polar's lists and the Payments page's numbers, both without test accounts; null when Polar cannot be reached
async function payments(tests, now) {
  const data = await polarData().catch(() => null);
  const polar = data && withoutTests(data, tests.map((u) => u.id));
  return { polar, numbers: polar && summarise({ ...polar, offer: config.polar_offer, now }) };
}

const memberRows = () =>
  Promise.all([
    prisma.siteUser.findMany({ where: { is_test: false }, select: { id: true, name: true, email: true, source: true, created_at: true } }),
    prisma.memberStep.findMany(),
  ]);

// No descriptions or pictures: only what the cards and counts need
const catalog = () =>
  prisma.asset.findMany({
    select: {
      id: true,
      name: true,
      cover: true,
      download_count: true,
      access_type: true,
      created_at: true,
      sub_category: { select: { id: true, name: true, category: { select: { name: true, slug: true } } } },
    },
  });

const readGoal = async () => Number((await prisma.dashboardNote.findUnique({ where: { name: "goal" } }))?.value) || DEFAULT_GOAL;

const jobNote = (part, now) => `job:${isoWeek(now)}:${part}`;

// Gives a function that adds this week's tick to a job
async function ticks(now) {
  const notes = await prisma.dashboardNote.findMany({ where: { name: { in: JOB_PARTS.map((part) => jobNote(part, now)) } } });
  const done = new Set(notes.map((note) => note.name));
  return (job) => job && { ...job, done: done.has(jobNote(job.part, now)) };
}

async function waitingMessages(testEmails, now) {
  const { _count, _min } = await prisma.contactMessage.aggregate({
    where: { status: "NEW", email: { notIn: testEmails } },
    _count: { _all: true },
    _min: { created_at: true },
  });
  return { count: _count._all, oldestDays: _min.created_at ? Math.max(0, Math.floor((now - _min.created_at) / DAY)) : null };
}

export async function summaryReport({ now = new Date() } = {}) {
  const tests = await testAccounts();
  const [{ polar, numbers }, goal, waiting, newErrors] = await Promise.all([
    payments(tests, now),
    readGoal(),
    waitingMessages(tests.map((u) => u.email), now),
    prisma.siteError.count({ where: { solved_at: null } }),
  ]);
  const paying = numbers?.summary.paying ?? null;
  return {
    paying,
    goal,
    monthsToGoal: polar && monthsToGoal({ paying, goal, orders: polar.orders, now }),
    newMessages: waiting.count,
    oldestDays: waiting.oldestDays,
    failedPayments: numbers ? numbers.comingUp.filter((r) => r.type === "declined").length : null,
    newErrors,
  };
}

// The payment part of a period: its steps, who opened the payment page, and what to say about it
function paidPart({ polar, numbers, members, marks, range }) {
  const steps = memberSteps({ members, marks, polar, range });
  const visits = polar && pageVisits(polar.checkouts, range);
  const offer = numbers?.offer;
  // "since the sale began" starts at its hour, whatever period is shown
  const sale = offer?.running
    ? pageVisits(
        polar.checkouts.filter((c) => Date.parse(c.created_at) >= Date.parse(offer.from)),
        { from: dayKey(offer.from), to: range.to },
      )
    : null;
  const advice = paidAdvice({ joined: steps[0].people, opened: visits?.opened ?? null, paid: visits?.paid ?? null, sale, steps });
  return { steps, visits, offer, advice };
}

export async function overviewReport({ days, now = new Date(), gsc, wait = GOOGLE_WAIT } = {}) {
  const period = periodOf(days, now);
  const { range } = period;
  const tests = await testAccounts();
  const [{ polar, numbers }, [members, marks], assets, goal, tick, visitors, clicks, promote] = await Promise.all([
    payments(tests, now),
    memberRows(),
    catalog(),
    readGoal(),
    ticks(now),
    visitorNumbers(range),
    soon(googleClicks({ days: period.days, now, gsc }), wait),
    soon(promoteJob({ days: period.days, now, gsc }), wait),
  ]);
  const of = (from, to) => periodNumbers({ members, marks, polar, range: { from, to } });
  const current = of(range.from, range.to);
  const before = of(range.beforeFrom, range.beforeTo);
  const make = makeGroups(assets, now);
  const group = make.models.kinds.length ? "models" : "textures";
  const jobs = [makeAdvice(make[group].kinds, group).job, promote, paidPart({ polar, numbers, members, marks, range }).advice.job];
  const counted = (rows, own) => rows.map((row, i) => ({ ...row, visitors: own[i].visitors }));
  return {
    range,
    // Visitors lead only when both periods were counted whole
    title: overviewTitle({
      visitors: visitors.full ? { now: visitors.totals.visitors, before: visitors.previous.visitors } : null,
      google: clicks,
      days: period.days,
    }),
    note: payingNote(numbers?.summary.paying ?? null, goal),
    days: counted(current.days, visitors.days),
    before: counted(before.days, visitors.before),
    totals: { ...current.totals, visitors: visitors.totals?.visitors ?? null },
    previous: { ...before.totals, visitors: visitors.previous?.visitors ?? null },
    jobs: jobs.filter(Boolean).map(tick),
    top: topCards(assets, 5),
  };
}

// What people looked for is counted over 90 days, whatever period is shown
export async function makeReport({ now = new Date(), gsc } = {}) {
  const { range } = periodOf(90, now);
  const testEmails = (await testAccounts()).map((u) => u.email);
  const [assets, words, messages, tick, google] = await Promise.all([
    catalog(),
    prisma.dayCount.groupBy({
      by: ["kind", "name"],
      where: { kind: { in: ["search", "photo"] }, name: { not: "other" }, day: { gte: startOf(range.from), lte: startOf(range.to) } },
      _sum: { count: true },
    }),
    prisma.contactMessage.findMany({
      where: { email: { notIn: testEmails }, created_at: { gte: startOf(range.from), lt: endOf(range.to) } },
      select: { message: true, custom_scope: true },
    }),
    ticks(now),
    searchWords({ now, gsc }),
  ]);
  const groups = makeGroups(assets, now);
  const group = groups.models.kinds.length ? "models" : "textures";
  const advice = makeAdvice(groups[group].kinds, group);
  const made = assets.filter((a) => groupOf(a.sub_category.category)).map((a) => ({ name: a.name, sub: a.sub_category.name }));
  const counted = (kind) => words.filter((w) => w.kind === kind).map((w) => ({ word: w.name, count: w._sum.count }));
  const written = messages.map((m) => ({ word: `${m.custom_scope ?? ""} ${m.message}`, count: 1 }));
  return {
    title: advice.title,
    note: advice.note,
    job: tick(advice.job),
    groups,
    asked: {
      google: google && groupWords(google.words, made, { onlyTopics: true }).slice(0, 8),
      search: groupWords(counted("search"), made).slice(0, 8),
      photo: groupWords(counted("photo"), made).slice(0, 8),
      messages: groupWords(written, made, { onlyTopics: true }).slice(0, 8),
    },
    almost: google && google.almost,
  };
}

export async function paidReport({ days, withMembers = false, now = new Date() } = {}) {
  const { range } = periodOf(days, now);
  const tests = await testAccounts();
  const [{ polar, numbers }, [members, marks], tick] = await Promise.all([payments(tests, now), memberRows(), ticks(now)]);
  const { steps, visits, offer, advice } = paidPart({ polar, numbers, members, marks, range });
  const wanted = steps.flatMap((s) => s.list ?? []).map((p) => p.assetId).filter(Boolean);
  const found = await prisma.asset.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, cover: true } });
  const assets = new Map(found.map((a) => [a.id, a]));
  const shown = ({ assetId, ...person }) => ({
    ...person,
    ...(!withMembers && { name: null, email: null }),
    asset: assets.get(assetId) ?? null,
  });
  return {
    range,
    title: advice.title,
    note: advice.note,
    job: tick(advice.job),
    polarDown: !polar,
    saleFrom: offer ? dayKey(offer.from) : null,
    days: visits?.days ?? null,
    received: polar && {
      ...receivedRows(polar.orders, range),
      paying: numbers.summary.paying,
      leaving: numbers.comingUp.filter((r) => r.type === "ends").map((r) => ({ at: r.at })),
    },
    steps: steps.map((s) => ({ ...s, list: s.list && s.list.map(shown) })),
  };
}

export async function messagesReport({ days, withMembers = false, withMessages = false, now = new Date() } = {}) {
  const { range } = periodOf(days, now);
  const testEmails = (await testAccounts()).map((u) => u.email);
  const real = { email: { notIn: testEmails } };
  const [waiting, unread, rows] = await Promise.all([
    waitingMessages(testEmails, now),
    withMessages
      ? prisma.contactMessage.findMany({
          where: { ...real, status: "NEW" },
          orderBy: { created_at: "desc" },
          take: 3,
          select: { id: true, created_at: true, name: true, message: true },
        })
      : null,
    prisma.contactMessage.findMany({
      where: { ...real, created_at: { gte: startOf(range.beforeFrom), lt: endOf(range.to) } },
      select: { service_type: true, member_plan: true, created_at: true },
    }),
  ]);
  return {
    range,
    ...messagesAdvice(waiting.count, waiting.oldestDays),
    unread: unread && unread.map((m) => ({ id: m.id, at: m.created_at, name: withMembers ? m.name : null, message: cut(m.message, 140) })),
    ...messageNumbers(rows, range),
  };
}

export async function errorsReport({ days, now = new Date() } = {}) {
  const { range } = periodOf(days, now);
  const both = { gte: startOf(range.beforeFrom), lte: startOf(range.to) };
  const current = { gte: startOf(range.from), lte: startOf(range.to) };
  const [list, fresh, solved, errorDays, missingDays, missing] = await Promise.all([
    prisma.siteError.findMany({ orderBy: [{ last_at: "desc" }, { id: "desc" }], take: 20 }),
    prisma.siteError.count({ where: { solved_at: null } }),
    prisma.siteError.count({ where: { solved_at: { gte: startOf(range.from), lt: endOf(range.to) } } }),
    prisma.siteErrorDay.groupBy({ by: ["day"], where: { day: both }, _sum: { count: true } }),
    prisma.dayCount.groupBy({ by: ["day"], where: { kind: "not_found", day: both }, _sum: { count: true } }),
    prisma.dayCount.groupBy({
      by: ["name"],
      where: { kind: "not_found", name: { not: "other" }, day: current },
      _sum: { count: true },
      orderBy: { _sum: { count: "desc" } },
      take: 5,
    }),
  ]);
  // How often each listed one happened, in all the time it is kept
  const times = await prisma.siteErrorDay.groupBy({
    by: ["error_id"],
    where: { error_id: { in: list.map((e) => e.id) } },
    _sum: { count: true },
  });
  const count = new Map(times.map((t) => [t.error_id, t._sum.count]));
  const summed = (rows) => rows.map((r) => ({ day: r.day, count: r._sum.count }));
  return {
    range,
    ...errorsAdvice(fresh, solved),
    list: list.map((e) => ({
      id: e.id,
      title: e.title,
      detail: e.detail,
      place: e.place,
      path: e.path,
      ref: e.ref,
      count: count.get(e.id) ?? 0,
      firstAt: e.first_at,
      lastAt: e.last_at,
      solved: Boolean(e.solved_at),
    })),
    ...errorNumbers(summed(errorDays), summed(missingDays), range),
    notFound: missing.map((m) => ({ path: m.name, count: m._sum.count })),
  };
}

export async function promoteReport({ days, now = new Date(), gsc } = {}) {
  const [report, tick] = await Promise.all([promoteNumbers({ days, now, gsc }), ticks(now)]);
  return { ...report, job: tick(report.job) };
}

// ----- what the admin saves -----

const saveNote = (name, value) => prisma.dashboardNote.upsert({ where: { name }, update: { value }, create: { name, value } });

export async function setGoal({ goal } = {}) {
  if (!Number.isInteger(goal) || goal < 1 || goal > 10000) throw new AuthError("The goal must be a whole number from 1 to 10,000.");
  await saveNote("goal", String(goal));
  return { goal };
}

export async function setJob(part, { done } = {}, now = new Date()) {
  if (!JOB_PARTS.includes(part)) throw new AuthError("Job not found", 404);
  if (typeof done !== "boolean") throw new AuthError("done must be true or false.");
  const name = jobNote(part, now);
  if (done) await saveNote(name, "done");
  else await prisma.dashboardNote.deleteMany({ where: { name } });
  return { part, done };
}

export async function setSolved(id, { solved } = {}) {
  if (typeof solved !== "boolean") throw new AuthError("solved must be true or false.");
  const { count } = await prisma.siteError.updateMany({
    where: { id: /^\d{1,9}$/.test(id) ? Number(id) : 0 },
    data: { solved_at: solved ? new Date() : null },
  });
  if (!count) throw new AuthError("Error not found", 404);
  return { id: Number(id), solved };
}
