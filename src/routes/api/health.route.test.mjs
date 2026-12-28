import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import healthRouter, { health } from "./health.route.mjs";

const app = express();
app.use("/real", healthRouter); // the real database and disk
app.get("/ok", health({ minFree: 0 }));
app.get("/no-database", health({ ping: () => Promise.reject(new Error("database is away")), minFree: 0 }));
app.get("/no-space", health({ minFree: Infinity }));
app.get("/neither", health({ ping: () => Promise.reject(new Error("database is away")), minFree: Infinity }));
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

test.after(async () => {
  server.close();
  await prisma.$disconnect();
});

const get = async (path) => {
  const res = await fetch(base + path);
  return [res.status, await res.json()];
};
const down = (...problems) => [503, { status: "error", code: 503, problems }];

test("healthy says success and nothing else", async () => {
  assert.deepEqual(await get("/ok"), [200, { status: "success" }]);
  const [status, body] = await get("/real");
  assert.ok(status === 200 || status === 503);
  assert.ok(!body.problems?.includes("database"), "the real database answers");
});

test("503 names what is wrong, and the database error is logged once", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  assert.deepEqual(await get("/no-database"), down("database"));
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [["[health]", "database is away"]]);
  assert.deepEqual(await get("/no-space"), down("disk"));
  assert.deepEqual(await get("/neither"), down("database", "disk"));
});
