import test from "node:test";
import assert from "node:assert/strict";
import { startFakePolar } from "../polar/fakePolar.mjs";

// The fake Polar and the settings must exist before the app code reads its config
const fake = await startFakePolar();
const TOKEN = "secret-test-token-never-shown";
Object.assign(process.env, { POLAR_API_URL: fake.url, POLAR_ACCESS_TOKEN: TOKEN });
const { prisma } = await import("../../db/prisma.mjs");
const { PolarApiError } = await import("../polar/polar.client.mjs");
const { polarData, resetPolarData } = await import("./polarData.mjs");

const realNow = Date.now;
const realError = console.error;
const logged = [];
console.error = (...args) => logged.push(args.join(" "));

test.beforeEach(() => {
  resetPolarData();
  Date.now = realNow;
  fake.state.fail = false;
  fake.calls.lists.length = 0;
  Object.assign(fake.data, { orders: [], subscriptions: [], checkouts: [] });
});
test.after(async () => {
  Date.now = realNow;
  console.error = realError;
  fake.close();
  await prisma.$disconnect();
});

const later = (ms) => (Date.now = () => realNow() + ms);
const daysAgo = (days) => new Date(realNow() - days * 86400_000).toISOString();
const asked = (path) => fake.calls.lists.filter((url) => url.startsWith(`/${path}/`));
const orders = (count) => Array.from({ length: count }, (_, i) => ({ id: `o${i}`, created_at: daysAgo(1) }));

test("every page is read, newest first", async () => {
  fake.data.orders = orders(150);
  const data = await polarData();
  assert.equal(data.orders.length, 150);
  assert.equal(data.stale, false);
  assert.ok(data.at instanceof Date);
  assert.deepEqual(asked("orders"), ["/orders/?limit=100&page=1&sorting=-created_at", "/orders/?limit=100&page=2&sorting=-created_at"]);
  assert.deepEqual(asked("subscriptions"), ["/subscriptions/?limit=100&page=1&sorting=-started_at"]);
  assert.deepEqual(asked("checkouts"), ["/checkouts/?limit=100&page=1&sorting=-created_at"]);
  assert.deepEqual(asked("products"), ["/products/?limit=100&page=1"]);
});

test("an order that arrives between two pages is not counted twice", async () => {
  // The new order pushed o99 from page 1 onto page 2
  const moved = orders(150);
  moved.splice(100, 0, moved[99]);
  fake.data.orders = moved;
  assert.equal((await polarData()).orders.length, 150);
});

test("checkouts older than 12 months are left out, and reading stops there", async () => {
  const checkout = (i, days) => ({ id: `c${i}`, created_at: daysAgo(days), product_id: "prod-pro-monthly" });
  fake.data.checkouts = Array.from({ length: 350 }, (_, i) => checkout(i, i < 120 ? 10 : 400));
  const data = await polarData();
  assert.equal(data.checkouts.length, 120);
  assert.equal(asked("checkouts").length, 2);
});

test("a checkout gets its plan and period from its product, archived ones included", async () => {
  fake.data.orders = [{ id: "o1", created_at: daysAgo(1), product: { id: "prod-gone", metadata: { plan: "sponsor", period: "yearly" } } }];
  const checkout = (id, product_id) => ({ id, created_at: daysAgo(1), product_id, product: { id: product_id, name: id, recurring_interval: "month" } });
  fake.data.checkouts = [checkout("a", "prod-pro-monthly-old"), checkout("b", "prod-gone"), checkout("c", "prod-nobody-knows")];
  const data = await polarData();
  assert.deepEqual(data.checkouts.map((c) => c.product.metadata), [{ plan: "pro", period: "monthly" }, { plan: "sponsor", period: "yearly" }, {}]);
  assert.equal(data.checkouts[0].product.recurring_interval, "month");
});

test("kept for five minutes, and requests at the same moment share one read", async () => {
  fake.data.orders = orders(1);
  const [a, b] = await Promise.all([polarData(), polarData()]);
  assert.equal(a.at, b.at);
  assert.equal(asked("orders").length, 1);
  later(4 * 60_000);
  await polarData();
  assert.equal(asked("orders").length, 1);
  later(6 * 60_000);
  await polarData();
  assert.equal(asked("orders").length, 2);
});

test("after a failure the last good data comes back as stale, and Polar is left alone for 30 seconds", async () => {
  fake.data.orders = orders(2);
  const good = await polarData();
  fake.state.fail = true;
  later(6 * 60_000);
  const stale = await polarData();
  assert.equal(stale.stale, true);
  assert.equal(stale.at, good.at);
  assert.equal(stale.orders.length, 2);

  fake.state.fail = false;
  const calls = fake.calls.auth.length;
  later(6 * 60_000 + 20_000);
  assert.equal((await polarData()).stale, true);
  assert.equal(fake.calls.auth.length, calls, "not asked again yet");
  later(6 * 60_000 + 40_000);
  assert.equal((await polarData()).stale, false);
});

test("with nothing saved a failure is a PolarApiError, also for the next 30 seconds", async () => {
  fake.state.fail = true;
  await assert.rejects(polarData(), PolarApiError);
  const calls = fake.calls.auth.length;
  fake.state.fail = false;
  await assert.rejects(polarData(), PolarApiError);
  assert.equal(fake.calls.auth.length, calls);
  later(31_000);
  assert.equal((await polarData()).stale, false);
});

test("an answer that is not a list is a PolarApiError too", async () => {
  fake.data.orders = { slice: () => null, length: 1 };
  await assert.rejects(polarData(), PolarApiError);
});

test("the key is sent to Polar and never appears in an answer or a log", async () => {
  logged.length = 0;
  fake.data.orders = orders(1);
  const data = await polarData();
  fake.state.fail = true;
  later(6 * 60_000);
  await polarData();
  assert.ok(fake.calls.auth.every((a) => a === `Bearer ${TOKEN}`));
  assert.ok(logged.length > 0, "the failure was logged");
  assert.doesNotMatch(JSON.stringify([data, logged]), new RegExp(TOKEN));
});
