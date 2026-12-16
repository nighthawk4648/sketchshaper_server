import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../db/prisma.mjs";
import { proStatus } from "../pro/pro.service.mjs";
import { limitFor, hasSearchLeft, recordSearch } from "./image.quota.mjs";

// Local dev database, throwaway users (their rows cascade)
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const stamp = Date.now();
const users = [];
const makeUser = async (tag, data = {}) => {
  const user = await prisma.siteUser.create({ data: { email: `quota-${tag}-${stamp}@example.test`, ...data } });
  users.push(user.id);
  return user.id;
};
const addRows = (id, count, ageMs) =>
  prisma.imageSearchUse.createMany({ data: Array.from({ length: count }, () => ({ site_user_id: id, created_at: new Date(Date.now() - ageMs) })) });

test.after(async () => {
  await prisma.siteUser.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
});

test("limitFor: no plan or an unknown one is free, sponsor has no limit", () => {
  const free = { max: 10, windowMs: 7 * DAY };
  assert.deepEqual(limitFor(null), free);
  assert.deepEqual(limitFor("blocked-anything"), free);
  assert.deepEqual(limitFor("early_access"), { max: 10, windowMs: DAY });
  assert.equal(limitFor("pro").max, 30);
  assert.equal(limitFor("sponsor"), null);
});

test("free: the last 7 days count, older rows do not", async () => {
  const id = await makeUser("free");
  await addRows(id, 9, 6 * DAY);
  assert.equal(await hasSearchLeft(id, null), true);
  await addRows(id, 1, 6 * DAY);
  assert.equal(await hasSearchLeft(id, null), false);
  const old = await makeUser("free-old");
  await addRows(old, 10, 8 * DAY);
  assert.equal(await hasSearchLeft(old, null), true);
});

test("pro: 30 in the last 24 hours", async () => {
  const id = await makeUser("pro");
  await addRows(id, 29, 23 * HOUR);
  assert.equal(await hasSearchLeft(id, "pro"), true);
  await addRows(id, 1, 23 * HOUR);
  assert.equal(await hasSearchLeft(id, "pro"), false);
  const old = await makeUser("pro-old");
  await addRows(old, 30, 25 * HOUR);
  assert.equal(await hasSearchLeft(old, "pro"), true);
});

test("sponsor is never refused", async () => {
  const id = await makeUser("sponsor");
  await addRows(id, 500, HOUR);
  assert.equal(await hasSearchLeft(id, "sponsor"), true);
});

test("a blocked account gets the free limit, not an error", async () => {
  const id = await makeUser("blocked", { access: "blocked" });
  await addRows(id, 9, HOUR);
  const { plan } = await proStatus(id);
  assert.equal(plan, null);
  assert.equal(await hasSearchLeft(id, plan), true);
});

test("recordSearch adds one row and drops this user's rows older than 7 days", async () => {
  const id = await makeUser("record");
  const other = await makeUser("record-other");
  await addRows(id, 1, 8 * DAY);
  await addRows(id, 1, 6 * DAY);
  await addRows(other, 1, 8 * DAY);
  await recordSearch(id);
  assert.equal(await prisma.imageSearchUse.count({ where: { site_user_id: id } }), 2); // the 6-day-old row and the new one
  assert.equal(await prisma.imageSearchUse.count({ where: { site_user_id: other } }), 1); // other users are left alone
});
