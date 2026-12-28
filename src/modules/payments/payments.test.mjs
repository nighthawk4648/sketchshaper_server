import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { startFakePolar } from "../polar/fakePolar.mjs";

// The fake Polar and the settings must exist before the app code reads its config
const fake = await startFakePolar();
const TOKEN = "secret-test-token-never-shown";
Object.assign(process.env, { POLAR_API_URL: fake.url, POLAR_ACCESS_TOKEN: TOKEN });
const { prisma } = await import("../../db/prisma.mjs");
const { config } = await import("../../config/config.mjs");
const { default: paymentsRouter } = await import("../../routes/api/payments.route.mjs");
const { default: membersRouter } = await import("../../routes/api/members.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { cacheControlFor, NO_STORE } = await import("../../middlewares/uploads/publicUploads.mjs");
const { createSession, ADMIN_COOKIE, SITE_COOKIE } = await import("../../utils/session.mjs");
const { resetPolarData } = await import("./polarData.mjs");

// Uses the local dev database: throwaway rows, removed at the end. Lists are compared for this run's people only.
const stamp = Date.now();
const mail = (n) => `pay-test-${stamp}-${n}@example.test`;
const fakeReq = { ip: "1.1.1.1", get: () => "test" };
const realNow = Date.now;
config.polar_offer = {}; // the local settings may have a sale on

const admin = await prisma.user.create({ data: { email: mail("admin"), password: "x", full_access: true } });
const { token: adminToken } = await createSession({ kind: "admin", adminId: admin.id, ttlMs: 60_000 }, fakeReq);
const adminCookie = `${ADMIN_COOKIE}=${adminToken}`;
const buyer = await prisma.siteUser.create({ data: { email: mail("buyer"), name: "Database Name", access_note: "keep me" } });
const looker = await prisma.siteUser.create({ data: { email: mail("looker") } });
const manual = await prisma.manualPayment.create({
  data: { site_user_id: buyer.id, amount_minor: 600000, currency: "BDT", paid_on: new Date("2026-01-05T00:00:00Z"), note: "bKash" },
});
const GONE = 999999999;

const app = express();
app.use(express.json());
app.use("/api/payments", paymentsRouter);
app.use("/api/members", membersRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;
console.error = () => {};

test.after(async () => {
  Date.now = realNow;
  server.close();
  fake.close();
  await prisma.manualPayment.deleteMany({ where: { id: manual.id } }); // payments protect their account, so it goes first
  await prisma.siteUser.deleteMany({ where: { id: { in: [buyer.id, looker.id] } } });
  await prisma.user.delete({ where: { id: admin.id } });
  await prisma.adminLog.deleteMany({ where: { admin_name: mail("admin") } });
  await prisma.$disconnect();
});

const call = async (path, { method = "GET", body, cookie = adminCookie } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie && { Cookie: cookie }), ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, data: JSON.parse(text).data };
};

// ---- what Polar sends ----
const recent = new Date(realNow() - 60_000).toISOString();
const customer = (id, email = `polar-${id}@example.test`) => ({ external_id: id == null ? null : String(id), name: `Polar ${id}`, email });
const product = { id: "prod-pro-monthly", name: "PRO", metadata: { plan: "pro", period: "monthly" }, recurring_interval: "month" };
const order = (id, who, over) => ({
  id, created_at: recent, status: "paid", billing_reason: "subscription_create", subscription_id: `sub-${id}`,
  subtotal_amount: 500, discount_amount: 0, net_amount: 407, tax_amount: 93, total_amount: 500, refunded_amount: 0,
  refunded_tax_amount: 0, platform_fee_amount: 83, currency: "usd", discount_id: null, discount: null, customer: customer(who), product, ...over,
});
const checkout = (id, who, over) => ({
  id, created_at: recent, status: "expired", external_customer_id: who == null ? null : String(who), customer_name: null,
  customer_email: who == null ? null : `polar-${who}@example.test`, product_id: product.id,
  product: { id: product.id, name: "PRO", recurring_interval: "month" }, discount_id: null, discount: null, ...over,
});
const sell = () => {
  Object.assign(fake.data, {
    orders: [order("mine", buyer.id), order("gone", GONE), order("same-email", null, { customer: customer(null, buyer.email) })],
    subscriptions: [{
      id: "sub-mine", status: "active", amount: 500, currency: "usd", recurring_interval: "month", started_at: recent,
      current_period_end: "2027-02-10T00:00:00Z", cancel_at_period_end: false, canceled_at: null, ends_at: null, ended_at: null,
      customer: customer(buyer.id), product,
    }],
    checkouts: [checkout("open-1", looker.id), checkout("open-2", null), checkout("done", buyer.id, { status: "succeeded" })],
  });
  resetPolarData();
  fake.state.fail = false;
};
const ours = (rows) => rows.filter((r) => [buyer.id, looker.id].includes(r.member.id));

test("every route needs an admin session, and none may be cached", async () => {
  const { token } = await createSession({ kind: "website", siteUserId: buyer.id, ttlMs: 60_000 }, fakeReq);
  const routes = [["/payments"], [`/members/${buyer.id}/polar`], [`/members/${buyer.id}/activity`], [`/members/${buyer.id}/test`, "PUT"]];
  for (const [path, method] of routes) {
    for (const cookie of [null, `${ADMIN_COOKIE}=${token}`, `${SITE_COOKIE}=${token}`]) {
      const res = await call(path, { method, cookie, body: method && { isTest: true } });
      assert.equal(res.status, 401, `${method || "GET"} ${path}`);
    }
    assert.equal(cacheControlFor(`/api${path}`), NO_STORE);
  }
  assert.equal((await prisma.siteUser.findUnique({ where: { id: buyer.id } })).is_test, false);
});

test("GET /payments names members from our database by id, never by email, and lists manual payments apart", async () => {
  sell();
  const { status, data } = await call("/payments");
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(data).sort(), [
    "at", "cancellations", "checkouts", "comingUp", "members", "months", "notCounted", "offer", "payments", "plans", "polarDown", "renewals", "stale", "summary",
  ]);
  assert.deepEqual([data.polarDown, data.stale, data.offer], [false, false, null]);
  assert.ok(!Number.isNaN(Date.parse(data.at)));

  const me = { id: buyer.id, name: "Database Name", email: buyer.email };
  const byId = Object.fromEntries(data.payments.map((p) => [p.id, p]));
  assert.deepEqual(byId.mine.member, me);
  assert.deepEqual(byId.gone.member, { id: null, name: `Polar ${GONE}`, email: `polar-${GONE}@example.test` });
  assert.deepEqual(byId["same-email"].member, { id: null, name: "Polar null", email: buyer.email });
  assert.deepEqual(data.payments.find((p) => p.source === "manual" && p.id === manual.id), {
    id: manual.id, source: "manual", at: "2026-01-05T00:00:00.000Z", member: me, plan: null, period: null, kind: "manual", price: null,
    discount: null, discountName: null, paid: 600000, tax: null, fee: null, refunded: null, received: null, currency: "BDT",
    status: "recorded", note: "bKash",
  });
  assert.ok(data.payments.every((p, i) => !i || Date.parse(data.payments[i - 1].at) >= Date.parse(p.at)), "newest first");

  assert.equal(data.summary.received, 3 * 324, "the manual payment is not added in");
  assert.deepEqual(data.members.map((m) => [m.id, m.member]), [["sub-mine", me]]);
  assert.deepEqual(data.checkouts.map((c) => [c.key, c.member]), [
    [`u${looker.id}`, { id: looker.id, name: null, email: looker.email }],
    ["copen-2", { id: null, name: null, email: null }],
  ]);
});

test("PUT /members/:id/test leaves an account out of the checkout numbers and back in", async () => {
  sell();
  const set = (id, body) => call(`/members/${id}/test`, { method: "PUT", body });
  const before = await prisma.siteUser.findUnique({ where: { id: looker.id } });
  const counted = (await call("/payments")).data;
  assert.equal(ours(counted.checkouts).length, 1);

  for (const body of [{}, { isTest: "yes" }, { isTest: 1 }]) assert.equal((await set(looker.id, body)).status, 400, JSON.stringify(body));
  assert.equal((await set(GONE, { isTest: true })).status, 404);

  const on = await set(looker.id, { isTest: true });
  assert.deepEqual([on.status, on.data], [200, { id: looker.id, isTest: true }]);
  const without = (await call("/payments")).data;
  assert.deepEqual(without.notCounted.filter((p) => p.id === looker.id), [{ id: looker.id, name: null, email: looker.email }]);
  assert.equal(ours(without.checkouts).length, 0);
  assert.equal(without.summary.people, counted.summary.people - 1);

  assert.deepEqual((await set(looker.id, { isTest: false })).data, { id: looker.id, isTest: false });
  assert.equal(ours((await call("/payments")).data.checkouts).length, 1);
  const after = await prisma.siteUser.findUnique({ where: { id: looker.id } });
  for (const key of ["access", "access_tier", "access_until", "access_note", "is_test"]) assert.equal(after[key], before[key], key);
});

test("GET /members/:id/polar gives that member's own payments and facts", async () => {
  sell();
  const { data } = await call(`/members/${buyer.id}/polar`);
  assert.deepEqual([data.missing, data.stale], [false, false]);
  assert.deepEqual(data.payments.map((p) => [p.id, p.member.name]), [["mine", "Database Name"]]);
  assert.deepEqual(data.facts, {
    payingSince: recent, renewed: 0, nextAt: "2027-02-10T00:00:00Z", nextAmount: 500, endsAt: null,
    checkoutsOpened: 1, lastCheckout: { at: recent, plan: "pro", period: "monthly", offer: false }, paid: 500, received: 324,
  });
  const never = (await call(`/members/${looker.id}/polar`)).data;
  assert.deepEqual([never.payments, never.facts.payingSince, never.facts.renewed, never.facts.checkoutsOpened], [[], null, 0, 1]);
  assert.equal((await call(`/members/${GONE}/polar`)).status, 404);
});

test("Polar down shows the last good numbers with their time; with none saved, no numbers at all", async (t) => {
  t.after(() => {
    Date.now = realNow;
    fake.state.fail = false;
  });
  sell();
  const good = (await call("/payments")).data;
  fake.state.fail = true;
  Date.now = () => realNow() + 6 * 60_000;
  const stale = (await call("/payments")).data;
  assert.deepEqual([stale.stale, stale.polarDown, stale.at, stale.summary], [true, false, good.at, good.summary]);

  Date.now = realNow;
  resetPolarData();
  const down = await call("/payments");
  assert.equal(down.status, 200);
  const { payments, notCounted, ...rest } = down.data;
  assert.deepEqual(rest, {
    at: null, stale: false, polarDown: true, summary: null, months: [], plans: [], comingUp: [], renewals: null,
    offer: null, members: [], checkouts: [], cancellations: [],
  });
  assert.ok(payments.every((p) => p.source === "manual"));
  assert.equal(payments.find((p) => p.id === manual.id).member.id, buyer.id);
  assert.ok(Array.isArray(notCounted));

  const mine = await call(`/members/${buyer.id}/polar`);
  assert.deepEqual(mine.data, { missing: true, at: null, stale: false, payments: [], facts: null });
  assert.doesNotMatch(down.text + mine.text, new RegExp(TOKEN));
});
