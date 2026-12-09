import test from "node:test";
import assert from "node:assert/strict";

// Local dev database and local Meilisearch (unique test prefix): throwaway rows and indexes, removed at the end
const HOST = "http://127.0.0.1:7700";
const up = await fetch(`${HOST}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
const skip = up ? false : `Meilisearch is not running at ${HOST}`;
const t = (name, fn) => test(name, { skip }, fn);

const stamp = Date.now();
let mods = {};
let category;
let asset;
if (up) {
  process.env.SEARCH_INDEX_PREFIX = `test_${stamp}_${process.pid}_`;
  process.env.IMAGE_EMBEDDER_URL = "http://127.0.0.1:9"; // a rebuild or sync starts a background fill: it must never reach a real embedder
  const [client, indexer, db] = await Promise.all([import("./search.client.mjs"), import("./search.indexer.mjs"), import("../../db/prisma.mjs")]);
  mods = { ...client, ...indexer, prisma: db.prisma };
  const { prisma } = mods;
  category = await prisma.category.create({ data: { name: `sync-test-${stamp}`, short_description: "t" } });
  const sub = await prisma.subCategory.create({ data: { name: `sync-test-${stamp}`, short_description: "t", category_id: category.id } });
  asset = await prisma.asset.create({
    data: { name: `Zebra ${stamp}`, cover: "x.jpg", resolution: "2K", size: "", sub_category_id: sub.id, file: { create: { main_file: "x.skp", file_type: ".skp", file_size: 2048, upload_status: "completed" } } },
  });
}

const realFetch = globalThis.fetch;
const realLog = console.log;
const realError = console.error;
test.after(async () => {
  globalThis.fetch = realFetch;
  console.log = realLog;
  console.error = realError;
  if (!up) return;
  await mods.client.deleteIndexIfExists(mods.INDEX.catalog);
  await mods.client.deleteIndexIfExists(mods.INDEX.groups);
  await mods.client.deleteIndexIfExists(`${mods.INDEX.catalog}_next`);
  await mods.client.deleteIndexIfExists(`${mods.INDEX.groups}_next`);
  await mods.prisma.category.delete({ where: { id: category.id } }); // cascades to sub-category, asset, file
  await mods.prisma.$disconnect();
});

const doc = (uid) => mods.client.index(mods.INDEX.catalog).getDocument(uid).catch((error) => (error.cause?.code === "document_not_found" ? null : Promise.reject(error)));

t("syncAssets adds, updates and removes one asset's document", async () => {
  const uid = `asset-${asset.id}`;
  await mods.syncAssets([asset.id, String(asset.id), "x", null]); // ids are cleaned and deduplicated
  const added = await doc(uid);
  assert.equal(added.name, `Zebra ${stamp}`);
  assert.equal(added.size, "2 KB"); // from the file size, as the size column is empty
  assert.equal(added.category_name, `sync-test-${stamp}`);

  await mods.prisma.asset.update({ where: { id: asset.id }, data: { name: `Giraffe ${stamp}`, access_type: "paid" } });
  await mods.syncAssets([asset.id]);
  const renamed = await doc(uid);
  assert.equal(renamed.name, `Giraffe ${stamp}`);
  assert.equal(renamed.access, "paid");

  await mods.prisma.asset.delete({ where: { id: asset.id } });
  await mods.syncAssets([asset.id]);
  assert.equal(await doc(uid), null);
  // put it back for the rebuild test
  asset = await mods.prisma.asset.create({
    data: { name: `Zebra ${stamp}`, cover: "x.jpg", resolution: "2K", size: "1 MB", sub_category_id: asset.sub_category_id },
  });
});

t("syncAssets never rejects: a failure is logged and left for the next rebuild", async () => {
  const logged = [];
  console.error = (line) => logged.push(line);
  globalThis.fetch = (url, init) => (String(url).startsWith(HOST) ? Promise.reject(new Error("engine gone")) : realFetch(url, init));
  await assert.doesNotReject(mods.syncAssets([asset.id]));
  globalThis.fetch = realFetch;
  console.error = realError;
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^\[search\] sync failed: /);
});

t("rebuildAll keeps the Poly Haven documents when Poly Haven fails, and leaves no _next index", async () => {
  const live = mods.client.index(mods.INDEX.catalog);
  await live.updateSettings({ filterableAttributes: ["source"] }).waitTask(); // like the real live index
  await live.addDocuments([{ uid: "ph-fake", source: "polyhaven", name: "Fake Texture" }], { primaryKey: "uid" }).waitTask();
  globalThis.fetch = (url, init) => (String(url).startsWith("https://api.polyhaven.com") ? Promise.reject(new Error("blocked in test")) : realFetch(url, init));
  console.log = () => {};
  console.error = () => {};
  try {
    await mods.rebuildAll();
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
    console.error = realError;
  }
  assert.equal((await doc("ph-fake")).name, "Fake Texture");
  assert.equal((await doc(`asset-${asset.id}`)).name, `Zebra ${stamp}`);
  const indexes = await mods.client.getRawIndexes({ limit: 100 });
  const left = indexes.results.map((index) => index.uid).filter((uid) => uid.startsWith(mods.INDEX.catalog) || uid.startsWith(mods.INDEX.groups));
  assert.deepEqual(left.sort(), [mods.INDEX.catalog, mods.INDEX.groups].sort());
});

t("a sync tells the website to drop its cached search results, once the change is searchable", async () => {
  const sent = [];
  process.env.REVALIDATION_SECRET = "test-secret";
  process.env.FRONTEND_REVALIDATE_URL = "http://website.test/api/revalidate";
  globalThis.fetch = (url, init) => {
    if (String(url) !== process.env.FRONTEND_REVALIDATE_URL) return realFetch(url, init);
    sent.push(JSON.parse(init.body));
    return Promise.resolve(new Response("{}"));
  };
  try {
    await mods.syncAssets([asset.id]);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.REVALIDATION_SECRET;
    delete process.env.FRONTEND_REVALIDATE_URL;
  }
  assert.deepEqual(sent, [{ tags: ["catalog"], paths: [] }]);
});
