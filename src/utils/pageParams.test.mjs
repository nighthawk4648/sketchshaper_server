import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../db/prisma.mjs";
import indexRouter from "../routes/api/index.mjs";
import globalErrorHandler from "../middlewares/errors/globalErrorHandler.mjs";
import { ADMIN_COOKIE, createSession } from "./session.mjs";
import { pageParams } from "./pageParams.mjs";

// Uses the local dev database for one throwaway admin, removed at the end
const email = `paging-test-${Date.now()}@example.test`;
const admin = await prisma.user.create({ data: { email, password: "x", full_access: true } });
const { token } = await createSession({ kind: "admin", adminId: admin.id, ttlMs: 60_000 }, { ip: "1.1.1.1", get: () => "t" });

const app = express();
app.use("/api", indexRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;

test.after(async () => {
  server.close();
  await prisma.user.delete({ where: { id: admin.id } });
  await prisma.$disconnect();
});

test("page and limit become safe numbers", () => {
  assert.deepEqual(pageParams(), { page: 1, limit: 10 });
  assert.deepEqual(pageParams({ page: "3", limit: "25" }), { page: 3, limit: 25 });
  for (const page of ["-1", "0", "abc", ""]) assert.equal(pageParams({ page }).page, 1, page);
  for (const limit of ["-5", "0", "abc"]) assert.equal(pageParams({ limit }).limit, 10, limit);
  assert.equal(pageParams({ limit: "10000" }).limit, 10000, "View All");
  assert.equal(pageParams({ limit: "99999999999999999999" }).limit, 10000);
  for (const limit of [1, 7, 10, 10000]) {
    const { page } = pageParams({ page: "99999999999999999999", limit });
    assert.ok((page - 1) * limit <= 2147483647 && page * limit > 2147483647, `the last page that fits, limit ${limit}`);
  }
});

const LISTS = [
  "/blogs/pages", "/assets/pages", "/categories/pages", "/sub-categories/pages", "/pages/pages", "/gallery/pages",
  "/members", "/photo-searches", "/admins/history", "/contact",
];
const HUGE = "99999999999999999999";
const QUERIES = [
  "", "page=-1", "page=0", "page=abc", `page=${HUGE}`, "page=2147483647", "limit=0", "limit=-5", `limit=${HUGE}`,
  `page=${HUGE}&limit=${HUGE}`,
];

test("no page or limit makes a list fail", async () => {
  const bad = [];
  for (const list of LISTS) {
    for (const query of QUERIES) {
      const res = await fetch(`${base}${list}?${query}`, { headers: { Cookie: `${ADMIN_COOKIE}=${token}` } });
      // The message list has always refused a page below 1
      const expected = list === "/contact" && query === "page=-1" ? 400 : 200;
      if (res.status !== expected) bad.push(`${list}?${query} -> ${res.status}`);
    }
  }
  assert.deepEqual(bad, []);
});
