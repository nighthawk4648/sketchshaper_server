import test from "node:test";
import assert from "node:assert/strict";
import {
  STEPS,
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
import { dayKey, dayList, isoWeek, periodOf } from "./range.mjs";

// No database: everything here is worked out from lists
const NOW = new Date("2026-12-29T15:00:00Z");
const at = (day, hour = 10) => `${day}T${String(hour).padStart(2, "0")}:00:00Z`;
const range = periodOf(7, NOW).range; // 23 to 29 December

const member = (id, joined = "2026-01-01", over = {}) => ({
  id, name: `Member ${id}`, email: `m${id}@example.test`, source: null, created_at: new Date(at(joined)), ...over,
});
const mark = (id, step, first, over = {}) => ({
  site_user_id: id, step, count: 1, asset_id: null, first_at: new Date(at(first)), last_at: new Date(at(first)), ...over,
});
const product = (plan, period) => ({ metadata: { plan, period } });
const checkout = (id, who, created, over) => ({
  id, created_at: created, status: "expired", external_customer_id: who === null ? null : String(who),
  customer_email: who === null ? `${id}@example.test` : null, product: product("pro", "monthly"), ...over,
});
const paidCheckout = (id, who, created, over) => checkout(id, who, created, { status: "succeeded", ...over });
const order = (id, who, created, over) => ({
  id, created_at: created, status: "paid", billing_reason: "subscription_create", subscription_id: `sub-${who}`,
  net_amount: 407, platform_fee_amount: 83, refunded_amount: 0, currency: "usd", total_amount: 500, subtotal_amount: 500,
  discount_amount: 0, tax_amount: 93, customer: { external_id: String(who) }, product: product("pro", "monthly"), ...over,
});
const polar = (over) => ({ orders: [], subscriptions: [], checkouts: [], ...over });
const step = (steps, name) => steps.find((s) => s.step === name);

test("the period is 7, 30 or 90 UTC days ending today, and the same number before", () => {
  assert.deepEqual(periodOf("7", NOW), { days: 7, range: { from: "2026-12-23", to: "2026-12-29", beforeFrom: "2026-12-16", beforeTo: "2026-12-22" } });
  assert.equal(periodOf("90", NOW).days, 90);
  for (const value of [undefined, "", "8", "-7", "7abc", ["7", "7"], "1000"]) assert.equal(periodOf(value, NOW).days, 30, String(value));
  assert.equal(periodOf(30, new Date("2026-03-01T23:59:59Z")).range.from, "2026-01-31");
  assert.equal(dayList("2026-12-30", "2027-01-02").length, 4);
  assert.equal(dayKey("2026-12-29T23:30:00-02:00"), "2026-12-30");
});

test("the ISO week belongs to the year of its Thursday", () => {
  const weeks = { "2026-12-28": "2026-W53", "2027-01-03": "2026-W53", "2027-01-04": "2027-W01", "2026-01-01": "2026-W01", "2024-12-30": "2025-W01" };
  for (const [day, week] of Object.entries(weeks)) assert.equal(isoWeek(new Date(`${day}T23:00:00Z`)), week, day);
});

test("steps: the first time in the period counts, and stopped means no later step ever", () => {
  const members = [
    member(1, "2026-12-24", { source: "google" }), // joined only
    member(2, "2026-12-24"), // joined, then downloaded
    member(3), // old: downloaded this period, wanted PRO long ago
    member(4), // old: wanted PRO this period
    member(5, "2026-12-25"), // joined and paid
    member(6), // downloaded first before the period
  ];
  const marks = [
    mark(2, "downloaded", "2026-12-25", { count: 3, asset_id: 11, last_at: new Date(at("2026-12-28")) }),
    mark(3, "downloaded", "2026-12-26"),
    mark(3, "wanted_pro", "2026-01-05"),
    mark(4, "wanted_pro", "2026-12-27", { count: 2, asset_id: 12 }),
    mark(6, "downloaded", "2026-01-05", { last_at: new Date(at("2026-12-29")) }),
    mark(999, "downloaded", "2026-12-26"), // not a counted member
  ];
  const data = polar({ checkouts: [paidCheckout("c5", 5, at("2026-12-26"))] });
  const steps = memberSteps({ members, marks, polar: data, range });
  assert.deepEqual(steps.map((s) => s.step), STEPS);
  assert.deepEqual(steps.map((s) => [s.people, s.stopped]), [[3, 1], [2, 1], [1, 1], [0, 0], [1, 0], [1, 1]]);

  assert.deepEqual(step(steps, "joined").list, [{
    id: 1, name: "Member 1", email: "m1@example.test", at: new Date(at("2026-12-24")), count: null, source: "google",
    plan: null, period: null, endsAt: null, assetId: null,
  }]);
  const [downloaded] = step(steps, "downloaded").list;
  assert.deepEqual([downloaded.id, downloaded.count, downloaded.assetId, downloaded.source], [2, 3, 11, null]);
  assert.equal(+downloaded.at, +new Date(at("2026-12-28")), "when they were last seen");
  const [wanted] = step(steps, "wanted_pro").list;
  assert.deepEqual([wanted.id, wanted.count, wanted.assetId], [4, 2, 12]);
  const [paid] = step(steps, "paid").list;
  assert.deepEqual([paid.id, paid.plan, paid.period, paid.count, paid.endsAt], [5, "pro", "monthly", null, null]);
});

test("steps: someone who opens the payment page twice and then pays is counted once, as paid", () => {
  const data = polar({
    checkouts: [checkout("a", 1, at("2026-12-24")), checkout("b", 1, at("2026-12-25")), paidCheckout("c", 1, at("2026-12-26"))],
    orders: [order("o", 1, at("2026-12-26", 11))],
  });
  const steps = memberSteps({ members: [member(1)], marks: [mark(1, "prices", "2026-12-24")], polar: data, range });
  assert.deepEqual([step(steps, "prices").people, step(steps, "prices").stopped], [1, 0]);
  assert.deepEqual([step(steps, "opened").people, step(steps, "opened").stopped], [1, 0]);
  assert.deepEqual([step(steps, "paid").people, step(steps, "paid").stopped, step(steps, "paid").list.length], [1, 1, 1]);

  const visits = pageVisits(data.checkouts, range);
  assert.deepEqual([visits.opened, visits.paid], [1, 1]);
  assert.deepEqual(visits.days.filter((d) => d.paid || d.left), [{ day: "2026-12-26", paid: 1, left: 0 }]);
});

test("steps: a member who paid before the period and opens again is not new to paying, nor stopped", () => {
  const data = polar({ checkouts: [checkout("again", 1, at("2026-12-27"))], orders: [order("old", 1, at("2026-05-01"))] });
  const steps = memberSteps({ members: [member(1)], marks: [], polar: data, range });
  assert.deepEqual([step(steps, "opened").people, step(steps, "opened").stopped], [1, 0]);
  assert.equal(step(steps, "paid").people, 0);
});

test("steps: who left the payment page, how often and at which plan, and when a paid plan ends", () => {
  const studio = product("sponsor", "yearly");
  const data = polar({
    checkouts: [
      checkout("a", 1, at("2026-12-24"), { product: studio }),
      checkout("b", 1, at("2026-12-28"), { product: product("pro", "yearly") }),
    ],
    orders: [order("o", 2, at("2026-12-27"), { product: studio })],
    subscriptions: [{
      id: "sub-2", status: "active", cancel_at_period_end: true, ends_at: "2027-01-12T00:00:00Z", started_at: at("2026-12-27"),
      amount: 500, currency: "usd", recurring_interval: "year", customer: { external_id: "2" }, product: studio,
    }],
  });
  const steps = memberSteps({ members: [member(1), member(2)], marks: [], polar: data, range });
  const [left] = step(steps, "opened").list;
  assert.deepEqual([left.id, left.count, left.plan, left.period, left.at], [1, 2, "pro", "yearly", at("2026-12-28")]);
  const [paid] = step(steps, "paid").list;
  assert.deepEqual([paid.id, paid.plan, paid.period, paid.endsAt], [2, "sponsor", "yearly", "2027-01-12T00:00:00Z"]);
});

test("steps: the list is the 5 seen last", () => {
  const members = [1, 2, 3, 4, 5, 6, 7].map((id) => member(id));
  const marks = members.map((m) => mark(m.id, "prices", "2026-12-23", { last_at: new Date(at("2026-12-23", m.id)) }));
  const prices = step(memberSteps({ members, marks, polar: polar(), range }), "prices");
  assert.deepEqual([prices.people, prices.stopped, prices.list.map((p) => p.id)], [7, 7, [7, 6, 5, 4, 3]]);
});

test("steps without Polar: nothing is said about the payment page", () => {
  const steps = memberSteps({ members: [member(1, "2026-12-24")], marks: [mark(1, "prices", "2026-12-24")], polar: null, range });
  assert.deepEqual(step(steps, "opened"), { step: "opened", people: null, stopped: null, list: null });
  assert.deepEqual(step(steps, "paid"), { step: "paid", people: null, stopped: null, list: null });
  assert.deepEqual(step(steps, "prices"), { step: "prices", people: 1, stopped: null, list: null });
  assert.equal(step(steps, "joined").people, 1);
});

test("the payment page counts a person once a day, on each day they left", () => {
  const visits = pageVisits(
    [
      checkout("a", 1, at("2026-12-24", 9)), checkout("b", 1, at("2026-12-24", 20)), checkout("c", 1, at("2026-12-25")),
      checkout("d", null, at("2026-12-25")), // no account: known by their email
      checkout("old", 2, at("2026-12-01")),
    ],
    range,
  );
  assert.deepEqual([visits.opened, visits.paid], [2, 0]);
  assert.deepEqual(visits.days.filter((d) => d.left), [{ day: "2026-12-24", paid: 0, left: 1 }, { day: "2026-12-25", paid: 0, left: 2 }]);
  assert.equal(visits.days.length, 7);
});

test("received is the Payments page's net amount, USD only, newest first", () => {
  const rows = receivedRows(
    [order("a", 1, at("2026-12-24")), order("b", 2, at("2026-12-26"), { refunded_amount: 100 }), order("c", 3, at("2026-12-26"), { currency: "eur" }),
      order("d", 4, at("2026-12-26"), { status: "pending" }), order("e", 5, at("2026-01-01"))],
    range,
  );
  assert.deepEqual(rows, { total: 224 + 324, rows: [{ at: at("2026-12-26"), amount: 224 }, { at: at("2026-12-24"), amount: 324 }] });
});

test("test accounts are left out of Polar's lists", () => {
  const data = polar({
    at: "kept",
    orders: [order("a", 1, at("2026-12-24")), order("b", 2, at("2026-12-24"))],
    subscriptions: [{ id: "s", customer: { external_id: "1" } }],
    checkouts: [checkout("c", 1, at("2026-12-24")), checkout("d", null, at("2026-12-24"))],
  });
  const clean = withoutTests(data, [1]);
  assert.deepEqual([clean.orders.map((o) => o.id), clean.subscriptions.length, clean.checkouts.map((c) => c.id), clean.at], [["b"], 0, ["d"], "kept"]);
});

test("months to the goal go by who first paid in the last 60 days", () => {
  const orders = [order("a", 1, at("2026-12-01")), order("b", 2, at("2026-11-01")), order("c", 3, at("2026-05-01")), order("d", 3, at("2026-12-01"))];
  const months = (paying, goal) => monthsToGoal({ paying, goal, orders, now: NOW });
  assert.equal(months(2, 20), 18); // two new people in 60 days is one a month
  assert.equal(months(19, 20), 1);
  assert.equal(months(20, 20), 0);
  assert.equal(months(25, 20), 0);
  assert.equal(monthsToGoal({ paying: 2, goal: 20, orders: [orders[2]], now: NOW }), null);
  assert.equal(monthsToGoal({ paying: 0, goal: 20, orders: [], now: NOW }), null);
});

test("a period with nothing in it is all zeros, and unknown numbers are null", () => {
  const empty = periodNumbers({ members: [], marks: [], polar: polar(), range });
  assert.deepEqual(empty.totals, { visitors: null, joined: 0, downloaded: 0, opened: 0, paid: 0, received: 0 });
  assert.equal(empty.days.length, 7);
  assert.deepEqual(empty.days[0], { day: "2026-12-23", visitors: null, joined: 0, opened: 0, paid: 0 });
  const down = periodNumbers({ members: [member(1, "2026-12-23")], marks: [mark(1, "downloaded", "2026-12-23"), mark(9, "downloaded", "2026-12-23")], polar: null, range });
  assert.deepEqual(down.totals, { visitors: null, joined: 1, downloaded: 1, opened: null, paid: null, received: null });
  assert.deepEqual(down.days[0], { day: "2026-12-23", visitors: null, joined: 1, opened: null, paid: null });
  const steps = memberSteps({ members: [], marks: [], polar: polar(), range });
  assert.deepEqual(steps.map((s) => [s.people, s.stopped, s.list]), STEPS.map(() => [0, 0, []]));
});

const asset = (id, sub, category, downloads, over = {}) => ({
  id, name: `Asset ${id}`, cover: `${id}.jpg`, download_count: downloads, access_type: "free", created_at: new Date(at("2026-11-01")),
  sub_category: { id: sub.length, name: sub, category: { name: category, slug: null } }, ...over,
});

test("categories say what is a texture, a plugin or a model", () => {
  assert.equal(groupOf({ name: "Textures" }), "textures");
  assert.equal(groupOf({ name: "Vray", slug: "vray-materials" }), "textures");
  assert.equal(groupOf({ name: "Sketchup plugins" }), null);
  assert.equal(groupOf({ name: "SketchUp Extensions", slug: null }), null);
  assert.equal(groupOf({ name: "Sketchup 3D models", slug: "sketchup-3d-models" }), "models");
});

test("kinds of 3 or more assets, the most downloads per asset first; never used means older than 14 days", () => {
  const assets = [
    asset(1, "Storage ", "Models", 10), asset(2, "Storage ", "Models", 4, { access_type: "paid" }), asset(3, "Storage ", "Models", 0),
    asset(4, "Chairs", "Models", 1), asset(5, "Chairs", "Models", 0, { created_at: new Date(at("2026-12-20")) }),
    asset(6, "Chairs", "Models", 0, { created_at: new Date(at("2026-10-01")) }), asset(7, "Chairs", "Models", 0),
    asset(8, "Vases", "Models", 100), asset(9, "Vases", "Models", 100),
    asset(10, "Bevel plugins", "Plugins", 500),
  ];
  const { models, textures } = makeGroups(assets, NOW);
  assert.deepEqual(models.kinds.map((k) => [k.name, k.items, k.each, k.never]), [["Storage", 3, 4.7, 1], ["Chairs", 4, 0.3, 2]]);
  assert.deepEqual(models.kinds[1].unused.map((c) => c.id), [6, 7], "oldest first, not the one from last week");
  assert.deepEqual(models.kinds[0].top[1], { id: 2, name: "Asset 2", cover: "2.jpg", downloads: 4, pro: true });
  assert.deepEqual([models.items, models.never, models.unused.map((c) => c.id)], [9, 3, [6, 3, 7]]);
  assert.deepEqual(textures, { kinds: [], items: 0, never: 0, unused: [] });
  assert.deepEqual(topCards(assets, 3).map((c) => c.id), [9, 8, 1], "plugins are left out");
});

test("at most the 8 biggest kinds, and 8 unused", () => {
  const assets = [];
  for (let k = 1; k <= 10; k++) for (let i = 0; i < k + 2; i++) assets.push(asset(k * 100 + i, "x".repeat(k), "Models", 0));
  const { models } = makeGroups(assets, NOW);
  assert.deepEqual([models.kinds.length, Math.min(...models.kinds.map((k) => k.items)), models.unused.length], [8, 5, 8]);
  assert.ok(models.kinds.every((k) => k.top.length === 5 && k.unused.length <= 8));
});

const message = (day, service_type = null, member_plan = null) => ({ created_at: new Date(at(day)), service_type, member_plan });

test("message numbers: this period, the one before, and each day", () => {
  const numbers = messageNumbers(
    [message("2026-12-24", "single-model", "pro"), message("2026-12-24", "support"), message("2026-12-29", "textures"), message("2026-12-17", "architecture")],
    range,
  );
  assert.deepEqual(numbers.totals, { received: 3, fromMembers: 1, paidWork: 2 });
  assert.deepEqual(numbers.previous, { received: 1, fromMembers: 0, paidWork: 1 });
  assert.deepEqual(numbers.about.map((a) => a.type).sort(), ["single-model", "support", "textures"]);
  assert.deepEqual(numbers.days.map((d) => d.count), [0, 2, 0, 0, 0, 0, 1]);
  assert.deepEqual(messageNumbers([], range).totals, { received: 0, fromMembers: 0, paidWork: 0 });
});

test("error numbers: this period, the one before, and each day", () => {
  const errors = [{ day: new Date("2026-12-24T00:00:00Z"), count: 4 }, { day: new Date("2026-12-16T00:00:00Z"), count: 2 }];
  const numbers = errorNumbers(errors, [{ day: new Date("2026-12-29T00:00:00Z"), count: 7 }], range);
  assert.deepEqual([numbers.totals, numbers.previous], [{ errors: 4, notFound: 7 }, { errors: 2, notFound: 0 }]);
  assert.deepEqual(numbers.days.map((d) => d.errors), [0, 4, 0, 0, 0, 0, 0]);
  assert.deepEqual(errorNumbers([], [], range).totals, { errors: 0, notFound: 0 });
});
