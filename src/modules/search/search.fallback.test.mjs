import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

// Meilisearch is pointed at a dead port, so every answer must come from the database (local dev database, throwaway rows)
process.env.MEILI_HOST = "http://127.0.0.1:9";

const { prisma } = await import("../../db/prisma.mjs");
const { default: searchRouter } = await import("../../routes/api/search.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");

const stamp = Date.now();
const unique = `fallbackzebra${stamp}`;
const category = await prisma.category.create({ data: { name: `fb-test-${stamp}`, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: `fb-test-${stamp}`, short_description: "t", category_id: category.id } });
const asset = await prisma.asset.create({
  data: { name: `Oak ${unique} Chair`, cover: "x.jpg", resolution: "2K", size: "1 MB", sub_category_id: sub.id, access_type: "paid" },
});

// Mentions the unique word only in its description, and has a word of its own that only a description holds
const describedOnly = `descword${stamp}`;
const other = await prisma.asset.create({
  data: { name: "Plain Stool", cover: "y.jpg", resolution: "2K", size: "1 MB", sub_category_id: sub.id, short_description: `Goes with ${unique} and ${describedOnly}` },
});

const app = express();
app.use("/api", searchRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;
const realError = console.error;
const logged = [];
console.error = (line) => logged.push(line);

test.after(async () => {
  server.close();
  console.error = realError;
  await prisma.category.delete({ where: { id: category.id } }); // cascades to sub-category and asset
  await prisma.$disconnect();
});

test("the catalog is answered from the database when the engine is down", async () => {
  const res = await fetch(`${base}/catalog?q=${unique}`);
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.equal(data.fallback, true);
  assert.equal(data.close_results, false);
  assert.deepEqual(data.result.map((item) => item.id), [asset.id]);
  assert.equal(data.result[0].access_type, "paid");
  assert.deepEqual(data.pagination, { total: 1, totalPage: 1, currentPage: 1, limit: 21 });
  assert.deepEqual(data.facets, { material: { wood: 1 }, style: {}, access: { paid: 1 } });
  assert.equal(logged.filter((line) => line.startsWith("[search] engine unavailable, answering from the database: ")).length, 1);
});

test("the fallback applies filters, synonyms and the same disjunctive facets", async () => {
  const get = async (query) => (await (await fetch(`${base}/catalog?${query}`)).json()).data;
  const free = await get(`q=${unique}&access=free`); // the unique word is in the paid chair's name, so that pass wins before filters
  assert.equal(free.pagination.total, 0);
  assert.equal(free.facets.access.paid, 1); // the other values of an active facet are still counted
  assert.equal((await get(`q=wooden+${unique}`)).pagination.total, 1); // wooden -> wood, from the material tag
  assert.equal((await get(`q=${unique}&category=${category.id}&subcategory=${sub.id}&material=wood`)).pagination.total, 1);
  assert.equal((await get(`q=${unique}+sketchup+3d+model`)).pagination.total, 1); // stop words are dropped
  assert.equal((await get(`category=${category.id}&limit=1&page=2`)).result.length, 1);
  assert.equal((await get(`category=${category.id}&limit=1&page=3`)).result.length, 0);
});

test("the fallback searches names and tags first, and descriptions only when they find nothing", async () => {
  const get = async (query) => (await (await fetch(`${base}/catalog?${query}`)).json()).data;
  // the stool's description mentions the unique word, but the chair's name has it, so only the chair comes back
  assert.deepEqual((await get(`q=${unique}`)).result.map((item) => item.id), [asset.id]);
  // a word only a description holds still finds its item
  assert.deepEqual((await get(`q=${describedOnly}`)).result.map((item) => item.id), [other.id]);
  const suggested = async (q) => (await (await fetch(`${base}/search/suggest?q=${q}`)).json()).data.asset.map((item) => item.id);
  assert.deepEqual(await suggested(unique), [asset.id]);
  assert.deepEqual(await suggested(describedOnly), [other.id]);
});

test("suggest is answered from the database too", async () => {
  const res = await fetch(`${base}/search/suggest?q=${unique}`);
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.equal(data.fallback, true);
  assert.deepEqual(data.asset.map((item) => item.id), [asset.id]);
  assert.deepEqual(data.category, []);
  const byName = (await (await fetch(`${base}/search/suggest?q=fb-test-${stamp}`)).json()).data;
  assert.deepEqual(byName.category.map((c) => c.id), [category.id]);
  assert.deepEqual(byName.subCategory, [{ id: sub.id, name: sub.name, slug: sub.slug, category: { id: category.id, name: category.name, slug: category.slug } }]);
});
