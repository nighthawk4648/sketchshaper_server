import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../db/prisma.mjs";
import contactService from "./contact.service.mjs";

// Uses the local dev database: throwaway messages tagged with this run's stamp, removed at the end
const stamp = Date.now();
const make = (message, status) => prisma.contactMessage.create({ data: { name: "List test", email: `lt-${stamp}@example.test`, message, status } });
const rows = [await make(`one ct-${stamp}`, "NEW"), await make(`two ct-${stamp}`, "NEW"), await make(`three ct-${stamp}`, "READ")];
await make(`50%_off-${stamp}`, "NEW");

test.after(async () => {
  await prisma.contactMessage.deleteMany({ where: { email: `lt-${stamp}@example.test` } });
  await prisma.siteUser.deleteMany({ where: { email: `lt-${stamp}@example.test` } });
  await prisma.$disconnect();
});

const find = (query) => contactService.getContactMessages({ page: 1, limit: 15, ...query });

test("search finds messages anywhere in the text and counts each status", async () => {
  const all = await find({ search: `ct-${stamp}` });
  assert.equal(all.pagination.total, 3);
  assert.deepEqual(all.counts, { NEW: 2, READ: 1, ARCHIVED: 0, all: 3 });
  const news = await find({ search: `ct-${stamp}`, status: "NEW" });
  assert.equal(news.pagination.total, 2);
  assert.deepEqual(news.counts, all.counts, "counts ignore the status tab");
});

test("listing and searching never change a status", async () => {
  await find({ search: `ct-${stamp}`, status: "NEW" });
  await find({});
  const after = await prisma.contactMessage.findMany({ where: { id: { in: rows.map((r) => r.id) } }, orderBy: { id: "asc" } });
  assert.deepEqual(after.map((r) => r.status), ["NEW", "NEW", "READ"]);
});

test("% and _ in a search are plain characters", async () => {
  assert.equal((await find({ search: `50%_off-${stamp}` })).pagination.total, 1);
  assert.equal((await find({ search: "5%off" })).pagination.total, 0);
  assert.equal((await find({ search: `50x_off-${stamp}` })).pagination.total, 0);
});

test("a message carries the member when its email has an account", async () => {
  const before = await find({ search: `one ct-${stamp}` });
  assert.equal(before.result[0].member, null);
  const user = await prisma.siteUser.create({ data: { name: "List test", email: `lt-${stamp}@example.test`, access: "pro" } });
  await prisma.contactMessage.update({ where: { id: rows[0].id }, data: { email: `LT-${stamp}@Example.test` } });
  const { member } = (await find({ search: `one ct-${stamp}` })).result[0];
  assert.equal(member.id, user.id);
  assert.equal(member.proSource, "manual");
  assert.ok(!JSON.stringify(member).includes("password"));
});
