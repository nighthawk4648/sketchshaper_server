import test from "node:test";
import assert from "node:assert/strict";
import express from "express";

const HOST = "http://127.0.0.1:7700";
const up = await fetch(`${HOST}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
if (up) process.env.SEARCH_INDEX_PREFIX = `test_${Date.now()}_${process.pid}_`;

const { default: searchRouter } = await import("../../routes/api/search.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { client, INDEX } = await import("./search.client.mjs");
const { writeIndexes } = await import("./search.indexer.mjs");
const { toAssetDocument, groupDocuments } = await import("./search.documents.mjs");
const { withVectors } = await import("./image.vectors.mjs");
const { prisma } = await import("../../db/prisma.mjs");

const app = express();
app.use("/api", searchRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;
console.error = () => {};

test.after(async () => {
  server.close();
  if (up) {
    await client.deleteIndexIfExists(INDEX.catalog);
    await client.deleteIndexIfExists(INDEX.groups);
  }
  await prisma.$disconnect();
});

test("a bad query string gets a 400 with a message", async () => {
  const cases = {
    "sort=cheapest": "invalid sort",
    "material=wood,x": "unknown material: x",
    "page=0": "invalid page",
    "limit=49": "invalid limit",
    "q=a&q=b": "q must be given once",
  };
  for (const [query, message] of Object.entries(cases)) {
    const res = await fetch(`${base}/catalog?${query}`);
    assert.equal(res.status, 400, query);
    assert.deepEqual(await res.json(), { statusCode: 400, status: "error", message }, query);
  }
  const suggest = await fetch(`${base}/search/suggest?q=a&q=b`);
  assert.equal(suggest.status, 400);
});

test("catalog and suggest answer 200 with the documented shape", { skip: up ? false : `Meilisearch is not running at ${HOST}` }, async () => {
  const sub = { id: 3, name: "Chairs", slug: "chairs", category: { id: 2, name: "Furniture", slug: "furniture" } };
  const doc = toAssetDocument({
    id: 1, name: "Oak Chair", slug: "oak-chair", cover: "c.jpg", cover_alt: null, resolution: "2K", size: "1 MB",
    access_type: "free", download_count: 0, keywords: null, short_description: null, sub_category: sub, file: null,
  });
  await writeIndexes({ catalog: withVectors([doc], new Map()), groups: groupDocuments([{ ...sub.category, sub_categories: [{ id: 3, name: "Chairs", slug: "chairs" }] }]) });

  const res = await fetch(`${base}/catalog?q=chair`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.statusCode, 200);
  assert.equal(body.message, "Catalog retrieved successfully");
  assert.equal(body.data.fallback, false);
  assert.equal(body.data.close_results, false);
  assert.equal(body.data.sort, "best");
  assert.deepEqual(body.data.pagination, { total: 1, totalPage: 1, currentPage: 1, limit: 21 });
  assert.deepEqual(body.data.facets, { material: { wood: 1 }, style: {}, access: { free: 1 } });
  assert.deepEqual(body.data.result, [{ id: 1, source: "own", name: "Oak Chair", slug: "oak-chair", cover: "c.jpg", cover_alt: null, access_type: "free", size: "1 MB", resolution: "2K", file_bytes: 1048576, sub_category: sub }]); // no file: the bytes come from the typed size

  const suggested = await (await fetch(`${base}/search/suggest?q=chair`)).json();
  assert.equal(suggested.message, "Suggestions retrieved successfully");
  assert.equal(suggested.data.asset.length, 1);
  assert.deepEqual(suggested.data.subCategory.map((s) => s.name), ["Chairs"]);
});
