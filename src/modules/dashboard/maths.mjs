// The dashboard's numbers. Pure: no database, no Polar, no settings, no clock (`now` is passed).
import {
  accountId,
  checkoutFacts,
  countedOrders,
  isPaidCheckout,
  memberFacts,
  orderPayment,
  peopleOf,
  rowsOfMember,
  who,
} from "../payments/summary.mjs";
import { DAY, dayKey, dayList, inside } from "./range.mjs";

const time = (value) => new Date(value).getTime();

// Polar's lists without the owner's test accounts
export function withoutTests(data, testIds) {
  const test = new Set(testIds);
  const counted = (external) => !test.has(accountId(external));
  return {
    ...data,
    orders: data.orders.filter((o) => counted(o.customer?.external_id)),
    subscriptions: data.subscriptions.filter((s) => counted(s.customer?.external_id)),
    checkouts: data.checkouts.filter((c) => counted(c.external_customer_id)),
  };
}

// Months until the goal, at the pace of the last 60 days; null when nobody first paid then
export function monthsToGoal({ paying, goal, orders, now }) {
  if (paying >= goal) return 0;
  const firstPaid = new Map();
  for (const o of countedOrders(orders)) {
    const key = who(orderPayment(o).member, o.id);
    firstPaid.set(key, Math.min(firstPaid.get(key) ?? Infinity, time(o.created_at)));
  }
  const recent = [...firstPaid.values()].filter((at) => at >= now.getTime() - 60 * DAY).length;
  return recent ? Math.ceil((goal - paying) / (recent / 2)) : null;
}

// Who opened the payment page: each person once. Someone who paid is in `paid` on that day and nowhere else,
// anyone else is in `left` on each day they opened it.
export function pageVisits(checkouts, range) {
  const days = new Map(dayList(range.from, range.to).map((day) => [day, { day, paid: 0, left: 0 }]));
  const everyone = [...peopleOf(checkouts.filter((c) => inside(c.created_at, range)), new Set()).values()];
  let paid = 0;
  for (const rows of everyone) {
    const bought = rows.filter(isPaidCheckout).sort((a, b) => time(a.created_at) - time(b.created_at))[0];
    if (bought) {
      paid += 1;
      days.get(dayKey(bought.created_at)).paid += 1;
    } else {
      for (const day of new Set(rows.map((c) => dayKey(c.created_at)))) days.get(day).left += 1;
    }
  }
  return { opened: everyone.length, paid, days: [...days.values()] };
}

// What came in, the same net amount as the Payments page. USD only, newest first.
export function receivedRows(orders, range) {
  const rows = countedOrders(orders)
    .map(orderPayment)
    .filter((p) => p.currency === "USD" && inside(p.at, range))
    .map((p) => ({ at: p.at, amount: p.received }))
    .sort((a, b) => time(b.at) - time(a.at));
  return { total: rows.reduce((sum, row) => sum + row.amount, 0), rows };
}

// The overview's line per day and totals for one period. `members` are without test accounts; `polar` may be null.
export function periodNumbers({ members, marks, polar, range }) {
  const ids = new Set(members.map((m) => m.id));
  const joined = members.filter((m) => inside(m.created_at, range));
  const visits = polar && pageVisits(polar.checkouts, range);
  const days = dayList(range.from, range.to).map((day, i) => ({
    day,
    visitors: null,
    joined: joined.filter((m) => dayKey(m.created_at) === day).length,
    opened: visits ? visits.days[i].paid + visits.days[i].left : null,
    paid: visits ? visits.days[i].paid : null,
  }));
  return {
    days,
    totals: {
      visitors: null,
      joined: joined.length,
      downloaded: marks.filter((m) => m.step === "downloaded" && ids.has(m.site_user_id) && inside(m.first_at, range)).length,
      opened: visits?.opened ?? null,
      paid: visits?.paid ?? null,
      received: polar ? receivedRows(polar.orders, range).total : null,
    },
  };
}

export const STEPS = ["joined", "downloaded", "wanted_pro", "prices", "opened", "paid"];

// How far members got. `members` are without test accounts, `marks` are MemberStep rows, `polar` may be null.
// people = reached the step for the first time in the period; stopped = of those, never any later step (ever);
// list = the 5 of the stopped seen last. For "paid", stopped are the people who paid.
export function memberSteps({ members, marks, polar, range }) {
  const reached = new Map(members.map((m) => [m.id, { member: m, joined: { firstAt: m.created_at, lastAt: m.created_at } }]));
  for (const mark of marks) {
    const own = reached.get(mark.site_user_id);
    if (own) own[mark.step] = { firstAt: mark.first_at, lastAt: mark.last_at, count: mark.count, assetId: mark.asset_id };
  }
  const add = (id, step, { at, plan, period }) => {
    const own = reached.get(id);
    if (!own) return;
    const row = (own[step] ||= { firstAt: at, lastAt: at, count: 0 });
    row.count += 1;
    if (time(at) < time(row.firstAt)) row.firstAt = at;
    if (time(at) >= time(row.lastAt)) Object.assign(row, { lastAt: at, plan, period });
  };
  for (const c of polar?.checkouts ?? []) {
    const id = accountId(c.external_customer_id);
    const facts = checkoutFacts(c, []);
    add(id, "opened", facts);
    if (isPaidCheckout(c)) add(id, "paid", facts);
  }
  for (const payment of countedOrders(polar?.orders ?? []).map(orderPayment)) add(payment.member.id, "paid", payment);

  return STEPS.map((step, i) => {
    if (!polar && (step === "opened" || step === "paid")) return { step, people: null, stopped: null, list: null };
    const people = [...reached.values()].filter((own) => own[step] && inside(own[step].firstAt, range));
    // Without Polar nobody knows who went on from the prices
    if (!polar && step === "prices") return { step, people: people.length, stopped: null, list: null };
    const stopped = people.filter((own) => !STEPS.slice(i + 1).some((later) => own[later]));
    const list = [...stopped]
      .sort((a, b) => time(b[step].lastAt) - time(a[step].lastAt))
      .slice(0, 5)
      .map(({ member, [step]: row }) => ({
        id: member.id,
        name: member.name,
        email: member.email,
        at: row.lastAt,
        count: (step !== "paid" && row.count) || null,
        source: step === "joined" ? member.source : null,
        plan: row.plan ?? null,
        period: row.period ?? null,
        endsAt: step === "paid" ? memberFacts(rowsOfMember(polar, member.id)).endsAt : null,
        assetId: row.assetId ?? null,
      }));
    return { step, people: people.length, stopped: stopped.length, list };
  });
}

// ----- what to make -----

export const card = (a) => ({ id: a.id, name: a.name, cover: a.cover, downloads: a.download_count, pro: a.access_type !== "free" });
const mostDownloaded = (a, b) => b.download_count - a.download_count || b.id - a.id;

// By category: "textures", "models", or null for plugins
export function groupOf({ name, slug }) {
  const text = `${name} ${slug ?? ""}`;
  if (/texture|material/i.test(text)) return "textures";
  return /plugin|extension/i.test(text) ? null : "models";
}

export const topCards = (assets, count) =>
  assets.filter((a) => groupOf(a.sub_category.category)).sort(mostDownloaded).slice(0, count).map(card);

// A kind is a sub-category with 3 or more assets; the 8 biggest, the most downloads per asset first
function groupNumbers(assets, now) {
  const never = (rows) => rows.filter((a) => !a.download_count && now - a.created_at > 14 * DAY).sort((a, b) => a.created_at - b.created_at);
  const kinds = new Map();
  for (const a of assets) {
    const { id, name } = a.sub_category;
    if (!kinds.has(id)) kinds.set(id, { id, name: name.trim(), rows: [] });
    kinds.get(id).rows.push(a);
  }
  const unused = never(assets);
  return {
    kinds: [...kinds.values()]
      .filter((k) => k.rows.length >= 3)
      .sort((a, b) => b.rows.length - a.rows.length || a.name.localeCompare(b.name))
      .slice(0, 8)
      .map(({ id, name, rows }) => {
        const idle = never(rows);
        return {
          id,
          name,
          items: rows.length,
          each: Math.round((rows.reduce((sum, a) => sum + a.download_count, 0) / rows.length) * 10) / 10,
          never: idle.length,
          top: [...rows].sort(mostDownloaded).slice(0, 5).map(card),
          unused: idle.slice(0, 8).map(card),
        };
      })
      .sort((a, b) => b.each - a.each),
    items: assets.length,
    never: unused.length,
    unused: unused.slice(0, 8).map(card),
  };
}

export function makeGroups(assets, now) {
  const of = (group) => groupNumbers(assets.filter((a) => groupOf(a.sub_category.category) === group), now);
  return { models: of("models"), textures: of("textures") };
}

// ----- messages and errors -----

const PAID_WORK = ["architecture", "single-model", "textures"];

const messageTotals = (rows) => ({
  received: rows.length,
  fromMembers: rows.filter((m) => m.member_plan).length,
  paidWork: rows.filter((m) => PAID_WORK.includes(m.service_type)).length,
});

// `rows` are messages of both periods, without their texts
export function messageNumbers(rows, range) {
  const current = rows.filter((m) => inside(m.created_at, range));
  const before = rows.filter((m) => inside(m.created_at, { from: range.beforeFrom, to: range.beforeTo }));
  const types = new Map();
  for (const m of current) types.set(m.service_type, (types.get(m.service_type) || 0) + 1);
  return {
    about: [...types].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count),
    totals: messageTotals(current),
    previous: messageTotals(before),
    days: dayList(range.from, range.to).map((day) => ({ day, count: current.filter((m) => dayKey(m.created_at) === day).length })),
  };
}

// `errorDays` and `missingDays` are [{day, count}] sums over both periods
export function errorNumbers(errorDays, missingDays, range) {
  const sum = (rows, from, to) => rows.filter((r) => inside(r.day, { from, to })).reduce((total, r) => total + r.count, 0);
  const totals = (from, to) => ({ errors: sum(errorDays, from, to), notFound: sum(missingDays, from, to) });
  return {
    totals: totals(range.from, range.to),
    previous: totals(range.beforeFrom, range.beforeTo),
    days: dayList(range.from, range.to).map((day) => ({ day, errors: sum(errorDays, day, day) })),
  };
}
