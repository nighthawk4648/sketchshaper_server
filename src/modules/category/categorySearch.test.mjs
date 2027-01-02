import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import categoryRouter from "../../routes/api/category.route.mjs";
import subcategoryRouter from "../../routes/api/sub.category.route.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";

// Uses the local dev database: throwaway categories tagged with this run, removed at the end
const tag = `srch${Date.now()}`;
const long = `${tag}-${"x".repeat(99 - tag.length)}`; // exactly as long as a search may be

const make = (name, slug, subName, subSlug) =>
  prisma.category.create({
    data: { name, slug, short_description: "t", sub_categories: { create: { name: subName, slug: subSlug, short_description: "t" } } },
  });
const chairs = await make(`Alpha ${tag}`, `first-${tag}`, `Stool ${tag}`, `seat-${tag}`);
const lamps = await make(`Bravo ${tag}`, `second-${tag}`, `Lamp ${tag}`, `light-${tag}`);
const wordy = await prisma.category.create({ data: { name: long, short_description: "t" } });

const app = express();
app.use("/categories", categoryRouter);
app.use("/sub-categories", subcategoryRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

test.after(async () => {
  server.close();
  await prisma.category.deleteMany({ where: { id: { in: [chairs.id, lamps.id, wordy.id] } } });
  await prisma.$disconnect();
});

const find = async (list, search, extra = "") =>
  (await (await fetch(`${base}/${list}/pages?search=${encodeURIComponent(search)}${extra}`)).json()).data;
const names = async (list, search) => (await find(list, search)).result.map((row) => row.name).sort();

test("categories are found by name or slug, and the totals follow", async () => {
  assert.deepEqual(await names("categories", `  alpha ${tag}  `), [`Alpha ${tag}`]);
  assert.deepEqual(await names("categories", `second-${tag}`), [`Bravo ${tag}`]);
  assert.deepEqual(await names("categories", `%${tag}`), [], "% is a plain character");
  assert.deepEqual(await names("categories", `${long} and more`), [long], "cut at 100 characters");

  const { result, pagination } = await find("categories", tag, "&limit=1");
  assert.equal(result.length, 1);
  assert.deepEqual([pagination.total, pagination.totalPage], [3, 3]);
  assert.ok((await find("categories", "")).pagination.total >= 3, "empty means everything");
});

test("sub-categories are found by name, slug or the parent's name", async () => {
  assert.deepEqual(await names("sub-categories", `stool ${tag}`), [`Stool ${tag}`]);
  assert.deepEqual(await names("sub-categories", `light-${tag}`), [`Lamp ${tag}`]);
  assert.deepEqual(await names("sub-categories", `Bravo ${tag}`), [`Lamp ${tag}`]);

  const { result, pagination } = await find("sub-categories", tag, "&limit=1");
  assert.equal(result.length, 1);
  assert.deepEqual([pagination.total, pagination.totalPage], [2, 2]);
  assert.ok((await find("sub-categories", "")).pagination.total >= 2, "empty means everything");
});
