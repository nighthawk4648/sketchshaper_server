import test from "node:test";
import assert from "node:assert/strict";
import { accountId, memberFacts, orderPayment, rowsOfMember, summarise } from "./summary.mjs";

const NOW = new Date("2026-12-24T12:00:00Z");
const OFFER = { monthly: "disc-m", yearly: "disc-y", from: "2026-12-20T00:00:00Z", until: "2027-01-03T00:00:00Z" };

// ---- what Polar sends ----
const customer = (n) => ({ external_id: n == null ? null : String(n), name: `Person ${n}`, email: `p${n}@example.test` });
const product = (plan = "pro", period = "monthly") => ({ name: plan, metadata: { plan, period }, recurring_interval: period === "yearly" ? "year" : "month" });
const order = ({ id, who = 1, net = 1000, fee = 0, tax = 0, plan, period, ...over }) => ({
  id,
  created_at: "2026-12-10T10:00:00Z",
  status: "paid",
  billing_reason: "subscription_create",
  subscription_id: `s-${id}`,
  subtotal_amount: net + tax,
  discount_amount: 0,
  net_amount: net,
  tax_amount: tax,
  total_amount: net + tax,
  refunded_amount: 0,
  refunded_tax_amount: 0,
  platform_fee_amount: fee,
  currency: "usd",
  discount_id: null,
  discount: null,
  customer: customer(who),
  product: product(plan, period),
  ...over,
});
const sub = ({ id, who = 1, amount = 1000, plan = "pro", period = "monthly", ...over }) => ({
  id,
  status: "active",
  amount,
  currency: "usd",
  recurring_interval: period === "yearly" ? "year" : "month",
  started_at: "2026-12-10T10:00:00Z",
  current_period_end: "2027-01-10T10:00:00Z",
  cancel_at_period_end: false,
  canceled_at: null,
  ends_at: null,
  ended_at: null,
  customer: customer(who),
  product: product(plan, period),
  customer_cancellation_reason: null,
  customer_cancellation_comment: null,
  ...over,
});
const checkout = ({ id, who = 1, status = "expired", plan, period, ...over }) => ({
  id,
  status,
  created_at: "2026-12-10T09:00:00Z",
  external_customer_id: who == null ? null : String(who),
  customer_name: who == null ? null : `Person ${who}`,
  customer_email: who == null ? null : `p${who}@example.test`,
  product: product(plan, period),
  discount_id: null,
  discount: null,
  ...over,
});
const numbers = (data) => summarise({ orders: [], subscriptions: [], checkouts: [], testIds: [], offer: {}, now: NOW, ...data });

// The two real December orders: Studio (cancelled at the end of its month) and PRO
const studioOrder = order({ id: "a", who: 1, net: 2727, tax: 273, fee: 245, plan: "sponsor", created_at: "2026-12-12T10:00:00Z" });
const proOrder = order({ id: "b", who: 2, net: 407, tax: 93, fee: 83, created_at: "2026-12-18T10:00:00Z" });
const studioSub = sub({
  id: "s-a", who: 1, amount: 3000, plan: "sponsor", started_at: "2026-12-12T10:00:00Z", current_period_end: "2027-01-12T10:00:00Z",
  cancel_at_period_end: true, canceled_at: "2026-12-12T11:00:00Z", ends_at: "2027-01-12T10:00:00Z",
  customer_cancellation_reason: "switched_service", customer_cancellation_comment: "moved",
});
const proSub = sub({ id: "s-b", who: 2, amount: 500, started_at: "2026-12-18T10:00:00Z", current_period_end: "2027-01-18T10:00:00Z" });
const december = { orders: [proOrder, studioOrder], subscriptions: [proSub, studioSub] };

test("the two December orders give what you receive, the monthly income and what is left after the cancellation", () => {
  const data = numbers(december);
  assert.deepEqual(data.summary, {
    month: "2026-12", received: 2806, beforeFees: 3134, receivedLastMonth: 0, monthlyIncome: 3134, incomeAfterCancelled: 407,
    paying: 2, cancelledStillActive: 1, peoplePaid: 0, people: 0,
  });
  assert.equal(data.months.length, 12);
  assert.deepEqual([data.months[0].month, data.months[11].month], ["2026-01", "2026-12"]);
  assert.deepEqual(data.months[11], { month: "2026-12", newMoney: 2806, renewalMoney: 0, joined: 2, left: 0 });
  assert.deepEqual(data.plans, [
    { plan: "early_access", members: 0, yearly: 0, monthlyIncome: 0 },
    { plan: "pro", members: 1, yearly: 0, monthlyIncome: 407 },
    { plan: "sponsor", members: 1, yearly: 0, monthlyIncome: 2727 },
  ]);
  assert.deepEqual(data.comingUp, [
    { type: "ends", at: "2027-01-12T10:00:00Z", member: { id: 1, name: "Person 1", email: "p1@example.test" }, plan: "sponsor", reason: "switched_service" },
  ]);
  assert.deepEqual(data.renewals, { month: "2027-01", count: 1, expected: 500 });
  assert.deepEqual(data.members.map((m) => [m.id, m.member.id, m.plan, m.period, m.since, m.paidSoFar, m.nextAt, m.status]), [
    ["s-b", 2, "pro", "monthly", "2026-12-18T10:00:00Z", 500, "2027-01-18T10:00:00Z", "renews"],
    ["s-a", 1, "sponsor", "monthly", "2026-12-12T10:00:00Z", 3000, "2027-01-12T10:00:00Z", "cancelled"],
  ]);
  assert.deepEqual(data.cancellations, [{
    id: "s-a", member: { id: 1, name: "Person 1", email: "p1@example.test" }, plan: "sponsor", period: "monthly",
    cancelledAt: "2026-12-12T11:00:00Z", endsAt: "2027-01-12T10:00:00Z", over: false, reason: "switched_service", comment: "moved", paidSoFar: 3000,
  }]);
});

test("a payment has every field of the contract, in cents", () => {
  const discounted = order({
    id: "p", who: 7, net: 1500, tax: 150, fee: 100, subtotal_amount: 3300, discount_amount: 1650,
    discount: { name: "New year", duration: "once", basis_points: 5000 }, plan: "sponsor", period: "yearly",
  });
  assert.deepEqual(orderPayment(discounted), {
    id: "p", source: "polar", at: "2026-12-10T10:00:00Z", member: { id: 7, name: "Person 7", email: "p7@example.test" },
    plan: "sponsor", period: "yearly", kind: "new", price: 3300, discount: 1650, discountName: "New year", paid: 1650, tax: 150,
    fee: 100, refunded: 0, received: 1400, currency: "USD", status: "paid", note: null,
  });
  const odd = orderPayment(order({ id: "q", billing_reason: "purchase", product: null, customer: null }));
  assert.deepEqual([odd.kind, odd.plan, odd.period, odd.member], ["other", "other", null, { id: null, name: null, email: null }]);
  // Without metadata the period comes from the billing interval
  assert.equal(orderPayment(order({ id: "r", product: { metadata: {}, recurring_interval: "year" } })).period, "yearly");
  assert.deepEqual(["12", "012", "abc", "", "1e3", null, "99999999999"].map(accountId), [12, 12, null, null, null, null, null]);
});

test("refunds, another currency and unpaid orders each give correct totals", () => {
  const data = numbers({
    orders: [
      order({ id: "a", who: 1, net: 1000, tax: 100, fee: 90 }),
      order({ id: "b", who: 2, net: 1000, tax: 100, fee: 90, status: "refunded", refunded_amount: 1000, refunded_tax_amount: 100 }),
      order({ id: "c", who: 3, net: 1000, fee: 90, status: "partially_refunded", refunded_amount: 400 }),
      order({ id: "d", who: 4, net: 5000, fee: 90, currency: "eur" }),
      order({ id: "e", who: 5, net: 7000, status: "pending" }),
    ],
    subscriptions: [sub({ id: "s-a", who: 1 }), sub({ id: "s-d", who: 4, amount: 5000, currency: "eur" })],
  });
  assert.equal(data.summary.received, 910 - 90 + 510);
  assert.equal(data.summary.beforeFees, 1000 + 0 + 600);
  assert.equal(data.summary.monthlyIncome, 1000);
  assert.equal(data.summary.paying, 2, "the other currency is still a paying member");
  assert.deepEqual(data.payments.map((p) => [p.id, p.status, p.received, p.currency]), [
    ["a", "paid", 910, "USD"],
    ["b", "refunded", -90, "USD"],
    ["c", "part_refunded", 510, "USD"],
    ["d", "paid", 4910, "EUR"],
  ]);
  assert.deepEqual(data.members.map((m) => m.paidSoFar), [1100, 0]);
});

test("monthly income: full price after a one-time discount, a yearly plan by twelve, no change orders", () => {
  const once = { name: "Half", duration: "once", basis_points: 5000 };
  const forever = { name: "Friend", duration: "forever", basis_points: 5000 };
  const income = (orders, subscription) => numbers({ orders, subscriptions: [subscription] }).summary.monthlyIncome;
  const expected = (orders, subscription) => numbers({ orders, subscriptions: [subscription] }).renewals.expected;

  // Half price once, tax included in the price: net 455 of subtotal 500 is 910 at full price
  const half = [order({ id: "a", net: 455, subtotal_amount: 1000, discount_amount: 500, discount: once })];
  assert.equal(income(half, sub({ id: "s-a", amount: 500 })), 910);
  assert.equal(expected(half, sub({ id: "s-a", amount: 500 })), 1000);
  const free = [order({ id: "a", net: 0, subtotal_amount: 500, discount_amount: 500, discount: once })];
  assert.equal(income(free, sub({ id: "s-a", amount: 0 })), 500);
  const kept = [order({ id: "a", net: 500, subtotal_amount: 1000, discount_amount: 500, discount: forever })];
  assert.equal(income(kept, sub({ id: "s-a", amount: 500 })), 500);
  assert.equal(expected(kept, sub({ id: "s-a", amount: 500 })), 500);

  assert.equal(income([order({ id: "a", net: 10000, period: "yearly" })], sub({ id: "s-a", period: "yearly" })), 833);
  const changed = [
    order({ id: "a", net: 500 }),
    order({ id: "u", net: 2300, subscription_id: "s-a", billing_reason: "subscription_update", created_at: "2026-12-20T10:00:00Z" }),
  ];
  assert.equal(income(changed, sub({ id: "s-a" })), 500);
  assert.equal(income([], sub({ id: "s-a", amount: 700 })), 700, "no order yet");
  assert.equal(income([], sub({ id: "s-a", amount: 12000, period: "yearly" })), 1000);
});

test("months split new from renewal money; left counts only people who had paid; a declined card shows", () => {
  const data = numbers({
    orders: [
      order({ id: "a", net: 100, created_at: "2026-11-05T00:00:00Z", subscription_id: "s-1" }),
      order({ id: "b", net: 200, created_at: "2026-12-05T00:00:00Z", subscription_id: "s-1", billing_reason: "subscription_cycle" }),
      order({ id: "c", net: 30, created_at: "2026-12-06T00:00:00Z", subscription_id: "s-1", billing_reason: "subscription_update" }),
      order({ id: "d", net: 4, created_at: "2026-12-07T00:00:00Z", billing_reason: "purchase" }),
    ],
    subscriptions: [
      sub({ id: "s-1", status: "canceled", started_at: "2026-11-05T00:00:00Z", ended_at: "2026-12-15T00:00:00Z", canceled_at: "2026-12-15T00:00:00Z" }),
      sub({ id: "s-2", status: "canceled", ended_at: "2026-12-15T00:00:00Z" }), // never paid
      sub({ id: "s-3", who: 3, status: "past_due", current_period_end: "2026-12-20T00:00:00Z" }),
    ],
  });
  assert.deepEqual(data.months.slice(-2), [
    { month: "2026-11", newMoney: 100, renewalMoney: 0, joined: 1, left: 0 },
    { month: "2026-12", newMoney: 4, renewalMoney: 230, joined: 0, left: 1 },
  ]);
  assert.equal(data.summary.receivedLastMonth, 100);
  assert.deepEqual(data.comingUp.map((c) => [c.type, c.at, c.member.id]), [["declined", "2026-12-20T00:00:00Z", 3]]);
  assert.deepEqual(data.members.map((m) => m.status), ["declined"]);
  assert.deepEqual(data.cancellations.map((c) => [c.id, c.over]), [["s-1", true]]);
  assert.equal(data.renewals.count, 0);
});

test("people are counted once a month, and a test account left out changes 2 of 8 to 2 of 7", () => {
  const checkouts = [
    ...Array.from({ length: 17 }, (_, i) => checkout({ id: `t${i}`, who: 8 })),
    checkout({ id: "p1", who: 1, status: "succeeded" }),
    checkout({ id: "p1b", who: 1 }),
    checkout({ id: "p2", who: 2, status: "confirmed" }),
    ...[3, 4, 5, 6].map((who) => checkout({ id: `u${who}`, who })),
    checkout({ id: "nobody", who: null }),
    checkout({ id: "old", who: 9, created_at: "2026-11-30T23:59:59Z" }),
  ];
  const all = numbers({ checkouts });
  assert.deepEqual([all.summary.peoplePaid, all.summary.people], [2, 8]);
  assert.equal(all.checkouts.find((c) => c.key === "u8").times, 17);
  const without = numbers({ checkouts, testIds: [8] });
  assert.deepEqual([without.summary.peoplePaid, without.summary.people], [2, 7]);
  assert.ok(!without.checkouts.some((c) => c.key === "u8"));
});

test("unpaid checkouts list one row per person, with no email in the key; a buyer is not on it", () => {
  const data = numbers({
    orders: [order({ id: "o", who: 2 })],
    checkouts: [
      checkout({ id: "c1", who: 1, created_at: "2026-12-01T00:00:00Z" }),
      checkout({ id: "c2", who: 1, plan: "sponsor", period: "yearly", discount_id: "disc-y", created_at: "2026-12-03T00:00:00Z" }),
      checkout({ id: "c3", who: 1, created_at: "2026-12-02T00:00:00Z" }),
      checkout({ id: "c4", who: 2 }),
      checkout({ id: "c5", who: null, customer_email: "Anon@example.test", created_at: "2026-12-05T00:00:00Z" }),
      checkout({ id: "c6", who: null, customer_email: "anon@example.test", created_at: "2026-12-04T00:00:00Z" }),
      checkout({ id: "c7", who: null, created_at: "2026-11-01T00:00:00Z" }),
    ],
    offer: OFFER,
  });
  assert.deepEqual(data.checkouts.map((c) => [c.key, c.member.id, c.times, c.lastAt, c.offer]), [
    ["cc5", null, 2, "2026-12-05T00:00:00Z", false],
    ["u1", 1, 3, "2026-12-03T00:00:00Z", true],
    ["cc7", null, 1, "2026-11-01T00:00:00Z", false],
  ]);
  assert.deepEqual(data.checkouts[1].plans, [{ plan: "sponsor", period: "yearly" }, { plan: "pro", period: "monthly" }]);
  assert.doesNotMatch(data.checkouts.map((c) => c.key).join(), /@/);
});

test("the offer counts its own checkouts and money, next to full price; none when unset or long over", () => {
  const half = { name: "New year offer", duration: "once", basis_points: 5000 };
  const data = {
    orders: [
      order({ id: "a", who: 1, net: 500, fee: 50, discount_id: "disc-m", discount: half, created_at: "2026-12-22T00:00:00Z" }),
      order({ id: "b", who: 4, net: 900, discount_id: "another" }),
    ],
    checkouts: [
      checkout({ id: "1", who: 1, status: "succeeded", discount_id: "disc-m", created_at: "2026-12-22T00:00:00Z" }),
      checkout({ id: "2", who: 2, discount_id: "disc-y", created_at: "2026-12-23T00:00:00Z" }),
      checkout({ id: "3", who: 3, discount_id: "disc-y", created_at: "2026-12-23T00:00:00Z" }),
      checkout({ id: "4", who: 4, status: "succeeded" }),
      checkout({ id: "5", who: 5 }),
      checkout({ id: "6", who: 6, created_at: "2027-01-02T00:00:00Z", status: "succeeded" }),
    ],
    testIds: [3],
    offer: OFFER,
  };
  assert.deepEqual(numbers(data).offer, {
    name: "New year offer", percent: 50, from: "2026-12-20T00:00:00.000Z", until: "2027-01-03T00:00:00.000Z", running: true,
    people: 2, paid: 1, received: 450, fullPrice: { month: "2026-12", people: 2, paid: 1 },
  });
  const over = numbers({ ...data, now: new Date("2027-01-10T00:00:00Z") }).offer;
  assert.deepEqual([over.running, over.fullPrice], [false, { month: "2026-12", people: 2, paid: 1 }], "still the month it began: later ones have no full price");
  assert.equal(numbers({ ...data, offer: { ...OFFER, from: "2026-12-01T00:00:00Z" } }).offer.fullPrice.month, "2026-11", "began on the 1st: the month before");
  assert.ok(numbers({ ...data, now: new Date("2027-02-02T00:00:00Z") }).offer, "30 days after");
  assert.equal(numbers({ ...data, now: new Date("2027-02-03T00:00:00Z") }).offer, null);
  assert.equal(numbers({ ...data, now: new Date("2026-12-19T00:00:00Z") }).offer, null, "not started");
  for (const offer of [{}, undefined, { ...OFFER, yearly: undefined }, { ...OFFER, until: "soon" }, { ...OFFER, from: undefined }]) {
    assert.equal(numbers({ ...data, offer }).offer, null, JSON.stringify(offer));
  }
  const unused = numbers({ offer: OFFER }).offer;
  assert.deepEqual([unused.name, unused.percent, unused.people, unused.received], [null, null, 0, 0]);
});

test("empty data gives zeros", () => {
  const data = numbers({});
  const { month, ...zeros } = data.summary;
  assert.ok(Object.values(zeros).every((v) => v === 0));
  assert.ok(data.months.every((m) => !m.newMoney && !m.renewalMoney && !m.joined && !m.left));
  assert.equal(data.plans.length, 3);
  assert.deepEqual(data.renewals, { month: "2027-01", count: 0, expected: 0 });
  assert.equal(data.offer, null);
  for (const list of [data.comingUp, data.payments, data.members, data.checkouts, data.cancellations]) assert.deepEqual(list, []);
});

test("member facts come from their own rows only", () => {
  const data = {
    orders: [
      studioOrder,
      proOrder,
      order({ id: "r", who: 2, net: 407, fee: 83, tax: 93, subscription_id: "s-b", billing_reason: "subscription_cycle" }),
    ],
    subscriptions: [studioSub, proSub],
    checkouts: [
      checkout({ id: "1", who: 2, status: "succeeded", created_at: "2026-12-18T09:00:00Z" }),
      checkout({ id: "2", who: 2, plan: "sponsor", discount_id: "disc-m", created_at: "2026-12-21T09:00:00Z" }),
      checkout({ id: "3", who: 1 }),
    ],
  };
  assert.deepEqual(memberFacts(rowsOfMember(data, 2), OFFER), {
    payingSince: "2026-12-18T10:00:00Z", renewed: 1, nextAt: "2027-01-18T10:00:00Z", nextAmount: 500, endsAt: null,
    checkoutsOpened: 2, lastCheckout: { at: "2026-12-21T09:00:00Z", plan: "sponsor", period: "monthly", offer: true }, paid: 1000, received: 648,
  });
  const cancelled = memberFacts(rowsOfMember(data, 1), OFFER);
  assert.deepEqual([cancelled.nextAt, cancelled.nextAmount, cancelled.endsAt], [null, null, "2027-01-12T10:00:00Z"]);
  assert.deepEqual(memberFacts(rowsOfMember(data, 99), OFFER), {
    payingSince: null, renewed: 0, nextAt: null, nextAmount: null, endsAt: null, checkoutsOpened: 0, lastCheckout: null, paid: 0, received: 0,
  });
});

test("a monthly plan that still renews this month is expected next month too; a yearly one is not", () => {
  const soon = { current_period_end: "2026-12-28T00:00:00Z" };
  const { renewals } = numbers({ subscriptions: [sub({ id: "s-1", ...soon }), sub({ id: "s-2", period: "yearly", amount: 5000, ...soon })] });
  assert.deepEqual(renewals, { month: "2027-01", count: 1, expected: 1000 });
});

test("someone who moved to another plan counts with the new plan's price", () => {
  const pro = { ...product("pro"), id: "prod-pro" };
  const studio = { ...product("sponsor"), id: "prod-studio" };
  const data = numbers({ orders: [order({ id: "a", net: 500, product: pro })], subscriptions: [sub({ id: "s-a", amount: 3000, product: studio })] });
  assert.equal(data.summary.monthlyIncome, 3000);
  assert.equal(data.renewals.expected, 3000);
});
