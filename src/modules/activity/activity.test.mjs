import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { startFakePolar } from "../polar/fakePolar.mjs";

// The fake Polar and the settings must exist before the app code reads its config
const fake = await startFakePolar();
Object.assign(process.env, { POLAR_API_URL: fake.url, POLAR_ACCESS_TOKEN: "test-token" });
const { prisma } = await import("../../db/prisma.mjs");
const { config } = await import("../../config/config.mjs");
const { default: membersRouter } = await import("../../routes/api/members.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { createSession, ADMIN_COOKIE } = await import("../../utils/session.mjs");
const { resetPolarData } = await import("../payments/polarData.mjs");
const { deviceName, firstDay, hasWeekBefore, weekStart } = await import("./activity.service.mjs");

// Uses the local dev database: throwaway rows, removed at the end
const stamp = Date.now();
const mail = (n) => `act-test-${stamp}-${n}@example.test`;
const GUESS = `act-test-${stamp}`;
const DAY = 86400_000;
const ago = (ms) => new Date(stamp - ms);
config.polar_offer = { monthly: "disc-m", yearly: "disc-y" };

const UA = {
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  opera: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0",
  firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
};

const category = await prisma.category.create({ data: { name: `act-test-${stamp}`, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: `Chairs ${stamp}`, short_description: "t", category_id: category.id } });
const asset = (name, access_type) =>
  prisma.asset.create({ data: { name, cover: `${name}.jpg`, resolution: "x", size: "x", sub_category_id: sub.id, access_type } });
const freeModel = await asset("free", "free");
const proModel = await asset("pro", "paid");

const users = [];
const makeUser = async (tag, data = {}) => {
  const user = await prisma.siteUser.create({ data: { email: mail(tag), created_at: ago(60 * DAY), ...data } });
  users.push(user.id);
  return user;
};
const member = await makeUser("member");
const other = await makeUser("other");
const newcomer = await makeUser("new", { created_at: ago(60_000), access: "pro", access_tier: "Studio" });

const downloaded = (user, model, ms, source = "website") =>
  prisma.assetDownload.create({ data: { site_user_id: user.id, asset_id: model.id, source, created_at: ago(ms) } });
const searched = (user, ms, data) =>
  prisma.photoSearch.create({
    data: {
      site_user_id: user.id, created_at: ago(ms), area: false, guess: GUESS, guess_kind: "have", margin: 0.1, best_score: 0.8,
      results: 4, outcome: "results", thumb: Buffer.from("x"), ...data,
    },
  });
const session = async (user, kind, userAgent, ms, ttlMs = 60_000) => {
  const { token } = await createSession({ kind, siteUserId: user.id, ttlMs }, { ip: "9.9.9.9", get: () => userAgent });
  await prisma.session.updateMany({ where: { site_user_id: user.id, user_agent: userAgent }, data: { created_at: ago(ms) } });
  return token;
};

await downloaded(member, freeModel, 3600_000);
await downloaded(member, proModel, 2 * DAY, "extension");
for (const days of [8, 10, 20]) await downloaded(member, freeModel, days * DAY);
await downloaded(other, freeModel, 3600_000);
const search = await searched(member, 2 * 3600_000);
await searched(member, 9 * DAY);
await searched(other, 3600_000);
await session(member, "website", UA.chrome, 3 * DAY);
await session(member, "website", UA.firefox, 4 * DAY);
await session(member, "website", `${UA.chrome} again`, 5 * DAY);
await session(member, "extension", "SketchUp", 6 * DAY);
await session(other, "website", UA.iphone, 0);
await session(newcomer, "extension", "SketchUp new", 30_000);
await session(member, "website", UA.android, DAY, -1000); // expired: not a device any more
await prisma.imageSearchUse.createMany({ data: [1, 2, 8].map((days) => ({ site_user_id: member.id, created_at: ago(days * DAY) })) });
const pay = (user, days) =>
  prisma.manualPayment.create({
    data: { site_user_id: user.id, amount_minor: 500, currency: "USD", paid_on: new Date(ago(days * DAY).toISOString().slice(0, 10)) },
  });
const paid = await pay(member, 3);
await pay(member, 30);
await pay(other, 3);

const product = { id: "prod-pro-monthly", name: "PRO", metadata: { plan: "pro", period: "monthly" }, recurring_interval: "month" };
const order = (id, user, ms) => ({
  id, created_at: ago(ms).toISOString(), status: "paid", billing_reason: "subscription_create", subtotal_amount: 500,
  discount_amount: 0, net_amount: 407, tax_amount: 93, total_amount: 500, refunded_amount: 0, refunded_tax_amount: 0,
  platform_fee_amount: 83, currency: "usd", customer: { external_id: String(user.id) }, product,
});
const checkout = (id, user, ms, status) => ({
  id, status, created_at: ago(ms).toISOString(), external_customer_id: String(user.id), product_id: product.id,
  product: { id: product.id, name: "PRO", recurring_interval: "month" }, discount_id: "disc-m",
});
const sell = () => {
  Object.assign(fake.data, {
    orders: [order("new-order", member, 4 * DAY), order("theirs", other, DAY), order("old-order", member, 12 * DAY)],
    subscriptions: [],
    checkouts: [
      checkout("paid-co", member, 4 * DAY + 1000, "succeeded"),
      checkout("open-co", member, 5 * DAY, "open"),
      checkout("theirs", other, DAY, "open"),
      checkout("old-co", member, 9 * DAY, "open"),
    ],
  });
  fake.state.fail = false;
  resetPolarData();
};

const admin = await prisma.user.create({ data: { email: mail("admin"), password: "x", full_access: true } });
const { token: adminToken } = await createSession({ kind: "admin", adminId: admin.id, ttlMs: 60_000 }, { ip: "1.1.1.1", get: () => "t" });

const app = express();
app.use("/api/members", membersRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/members`;
console.error = () => {};

test.after(async () => {
  server.close();
  fake.close();
  await prisma.photoSearch.deleteMany({ where: { guess: GUESS } });
  await prisma.manualPayment.deleteMany({ where: { site_user_id: { in: users } } });
  await prisma.category.delete({ where: { id: category.id } });
  await prisma.siteUser.deleteMany({ where: { id: { in: users } } }); // sessions, downloads and search uses cascade
  await prisma.user.delete({ where: { id: admin.id } });
  await prisma.adminLog.deleteMany({ where: { admin_name: mail("admin") } });
  await prisma.$disconnect();
});

const activity = async (id, query = "") => {
  const res = await fetch(`${base}/${id}/activity${query}`, { headers: { Cookie: `${ADMIN_COOKIE}=${adminToken}` } });
  const text = await res.text();
  return { status: res.status, text, data: JSON.parse(text).data };
};
const startOfDefault = () => new Date(Date.parse(new Date().toISOString().slice(0, 10)) - 6 * DAY).toISOString();

test("a week of one member's activity, newest first, with nothing of anyone else and nothing older", async () => {
  sell();
  const { status, data } = await activity(member.id);
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(data).sort(), [
    "devices", "extensionConnected", "from", "items", "lastActive", "polarMissing", "quota", "weekBefore",
  ]);
  assert.equal(data.from, startOfDefault());
  assert.equal(data.polarMissing, false);
  assert.deepEqual(data.items.map((i) => i.type), ["download", "search", "download", "manual", "payment", "checkout"]);
  const [first, second, third, manual, payment, open] = data.items;
  assert.deepEqual(first, {
    type: "download", at: ago(3600_000).toISOString(), source: "website",
    asset: { id: freeModel.id, name: "free", cover: "free.jpg", isPro: false, subCategory: sub.name },
  });
  assert.deepEqual(second, { type: "search", at: ago(2 * 3600_000).toISOString(), id: search.id, guess: GUESS, results: 4, outcome: "results" });
  assert.deepEqual([third.source, third.asset.isPro], ["extension", true]);
  assert.deepEqual(manual, { type: "manual", at: paid.paid_on.toISOString(), id: paid.id, paid: 500, currency: "USD" });
  assert.deepEqual(payment, {
    type: "payment", at: ago(4 * DAY).toISOString(), id: "new-order", plan: "pro", period: "monthly", kind: "new", paid: 500, currency: "USD",
  });
  assert.deepEqual(open, { type: "checkout", at: ago(5 * DAY).toISOString(), plan: "pro", period: "monthly", offer: true });
});

test("a search whose photo an admin deleted is not listed, counted or taken as a visit", async () => {
  sell();
  const gone = await makeUser("gone");
  await searched(gone, 3600_000, { thumb: null });
  await searched(gone, 9 * DAY, { thumb: null }); // the week before
  const { data } = await activity(gone.id);
  assert.deepEqual([data.items, data.weekBefore, data.lastActive], [[], { downloads: 0, searches: 0 }, null]);
});

test("the admin says where the week starts; an odd or too old start means the last 7 UTC days", async () => {
  sell();
  const from = ago(DAY).toISOString();
  const short = (await activity(member.id, `?from=${from}`)).data;
  assert.equal(short.from, from);
  assert.deepEqual(short.items.map((i) => i.type), ["download", "search"]);
  for (const bad of ["yesterday", ago(9 * DAY).toISOString(), new Date(stamp + DAY).toISOString()]) {
    assert.equal((await activity(member.id, `?from=${encodeURIComponent(bad)}`)).data.from, startOfDefault(), bad);
  }
  const now = new Date("2026-12-24T01:00:00Z");
  assert.equal(weekStart("2026-12-17T18:00:00Z", now).toISOString(), "2026-12-17T18:00:00.000Z");
  assert.equal(weekStart(undefined, now).toISOString(), "2026-12-18T00:00:00.000Z");
});

test("the week before is counted only when the member and the download log go back that far", async () => {
  sell();
  assert.deepEqual((await activity(member.id)).data.weekBefore, { downloads: 2, searches: 1 });
  assert.equal((await activity(newcomer.id)).data.weekBefore, null);
  const start = new Date("2026-12-11T00:00:00Z");
  const [earlier, later] = [new Date("2026-12-01T00:00:00Z"), new Date("2026-12-12T00:00:00Z")];
  assert.equal(hasWeekBefore(earlier, earlier, start), true);
  assert.equal(hasWeekBefore(later, earlier, start), false, "joined after it began");
  assert.equal(hasWeekBefore(earlier, later, start), false, "nothing was saved yet");
  assert.equal(hasWeekBefore(earlier, undefined, start), false);
});

test("quota, devices, extension and last visit", async () => {
  sell();
  const { data, text } = await activity(member.id);
  assert.deepEqual(data.quota, { used: 2, max: 10, windowMs: 7 * DAY });
  assert.deepEqual(data.devices, ["Chrome on Windows", "Firefox on Mac"]);
  assert.equal(data.extensionConnected, true);
  assert.deepEqual(data.lastActive, { at: ago(3600_000).toISOString(), source: "website" });
  assert.doesNotMatch(text, /Mozilla|9\.9\.9\.9|token_hash/, "no raw browser text or address");

  const fresh = (await activity(newcomer.id)).data;
  assert.equal(fresh.quota, null, "Studio has no limit");
  assert.deepEqual([fresh.devices, fresh.extensionConnected], [[], true]);
  assert.deepEqual(fresh.lastActive, { at: ago(30_000).toISOString(), source: "extension" });
  assert.deepEqual(fresh.items, [{ type: "joined", at: newcomer.created_at.toISOString() }]);
});

test("Polar down still answers, and says so", async (t) => {
  sell();
  fake.state.fail = true;
  t.after(() => (fake.state.fail = false));
  const { status, data } = await activity(member.id);
  assert.equal(status, 200);
  assert.equal(data.polarMissing, true);
  assert.deepEqual(data.items.map((i) => i.type), ["download", "search", "download", "manual"]);
});

test("an unknown member is a 404", async () => {
  assert.equal((await activity(999999999)).status, 404);
});

test("browser and system from a user agent", () => {
  assert.deepEqual(Object.values(UA).map(deviceName), [
    "Chrome on Windows", "Edge on Windows", "Opera on Linux", "Firefox on Mac", "Safari on iPhone", "Chrome on iPad", "Chrome on Android",
  ]);
  for (const odd of ["node", "curl/8.0", "", null]) assert.equal(deviceName(odd), "Unknown device");
});

test("a hand-recorded date counts from the day the admin's week starts, in any time zone", () => {
  const day = (start) => firstDay(new Date(start)).toISOString().slice(0, 10);
  assert.equal(day("2026-12-17T18:00:00Z"), "2026-12-18", "midnight in Dhaka");
  assert.equal(day("2026-12-18T00:00:00Z"), "2026-12-18", "midnight in UTC");
  assert.equal(day("2026-12-18T05:00:00Z"), "2026-12-18", "midnight in New York");
});
