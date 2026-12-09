import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createEmbedderServer } from "../../imageEmbedder/server.mjs";
import { EMBED_MODEL, DIMENSIONS } from "../../imageEmbedder/model.mjs";

// Local dev database: throwaway rows, covers as temp files in uploads/, a fake embedder. Everything is removed at the end.
// The fake embedder refuses every image that is not one of our covers, so a full run never writes a fingerprint for a real asset.
const stamp = Date.now();
const MARK = `TESTCOVER-${stamp}`;
let calls = 0;
const embedder = createEmbedderServer({
  embed: async (body) => {
    if (!body.toString("latin1").startsWith(MARK)) throw Object.assign(new Error("not ours"), { code: "unreadable" });
    calls++;
    return Object.assign(new Array(DIMENSIONS).fill(0), { 0: 1 });
  },
});
await new Promise((resolve) => embedder.listen(0, "127.0.0.1", resolve));
process.env.IMAGE_EMBEDDER_URL = `http://127.0.0.1:${embedder.address().port}`;
process.env.SEARCH_INDEX_PREFIX = `test_${stamp}_${process.pid}_`; // the syncs after a fill go to throwaway indexes
process.env.REVALIDATION_SECRET = ""; // and never ping the website

const { prisma } = await import("../../db/prisma.mjs");
const { client, INDEX } = await import("./search.client.mjs");
const { cachedTextureList } = await import("./polyhaven.mjs");
const { toBytes, fromBytes, withVectors, fillVectors, fillNeeded } = await import("./image.vectors.mjs");

const uploads = fileURLToPath(new URL("../../../uploads/", import.meta.url));
const cover = (name) => `imgfill-${stamp}-${name}.jpg`;
const files = ["a", "a2", "a3", "b"].map(cover);
for (const file of files) await writeFile(uploads + file, `${MARK}-${file}`);

const before = await prisma.imageVector.findMany(); // to put back anything a full run removes that we did not create
const category = await prisma.category.create({ data: { name: `imgvec-${stamp}`, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: `imgvec-${stamp}`, short_description: "t", category_id: category.id } });
const make = (name, coverName) => prisma.asset.create({ data: { name, cover: coverName, resolution: "2K", size: "1 MB", sub_category_id: sub.id } });
const a = await make("Asset A", cover("a"));
const b = await make("Asset B", cover("b"));
const missing = await make("Asset Missing", cover("nope"));
const sneaky = await make("Asset Sneaky", "../package.json");
const phUid = `ph-test-${stamp}`;
const row = (uid) => prisma.imageVector.findUnique({ where: { uid } });

const realLog = console.log;
const realError = console.error;
const lines = [];
console.log = (line) => lines.push(line);
console.error = (line) => lines.push(line);

test.after(async () => {
  console.log = realLog;
  console.error = realError;
  embedder.close();
  embedder.closeAllConnections();
  await prisma.imageVector.deleteMany({ where: { uid: { in: [a, b, missing, sneaky].map((x) => `asset-${x.id}`).concat(phUid) } } });
  const now = new Set((await prisma.imageVector.findMany({ select: { uid: true } })).map((r) => r.uid));
  await prisma.imageVector.createMany({ data: before.filter((r) => !now.has(r.uid)) });
  await prisma.category.delete({ where: { id: category.id } }); // cascades to sub-category and assets
  await Promise.all(files.map((file) => rm(uploads + file, { force: true })));
  await client.deleteIndexIfExists(INDEX.catalog).catch(() => {});
  await client.deleteIndexIfExists(INDEX.groups).catch(() => {});
  await prisma.$disconnect();
});

test("toBytes and fromBytes round-trip float32 values, from a Buffer or a plain Uint8Array", () => {
  const v = [0.5, -1, Math.fround(0.123456789), 0];
  assert.equal(toBytes(v).length, 16);
  assert.deepEqual(fromBytes(toBytes(v)), v);
  assert.deepEqual(fromBytes(new Uint8Array(toBytes(v))), v);
});

test("withVectors sets image: null on documents without a fingerprint", () => {
  const docs = withVectors([{ uid: "asset-1" }, { uid: "asset-2" }], new Map([["asset-1", [1, 2]]]));
  assert.deepEqual(docs.map((d) => d._vectors), [{ image: [1, 2] }, { image: null }]);
});

test("a missing fingerprint is made; a missing file and a cover outside uploads are skipped", async () => {
  await fillVectors({ ids: [a.id, missing.id, sneaky.id] });
  const made = await row(`asset-${a.id}`);
  assert.equal(made.source, cover("a"));
  assert.equal(made.model, EMBED_MODEL);
  assert.deepEqual(fromBytes(made.vector).slice(0, 2), [1, 0]);
  assert.equal(await row(`asset-${missing.id}`), null);
  assert.equal(await row(`asset-${sneaky.id}`), null);
  assert.ok(lines.some((l) => l.startsWith(`[image-search] skipped asset-${missing.id}: `)));
  assert.ok(lines.includes(`[image-search] skipped asset-${sneaky.id}: cover is not a plain file name`));
  assert.equal(calls, 1);
});

test("an up-to-date fingerprint is skipped, a changed cover is redone", async () => {
  await fillVectors({ ids: [a.id] });
  assert.equal(calls, 1);
  await prisma.asset.update({ where: { id: a.id }, data: { cover: cover("a2") } });
  await fillVectors({ ids: [a.id] });
  assert.equal(calls, 2);
  assert.equal((await row(`asset-${a.id}`)).source, cover("a2"));
});

test("a full run removes the row of a deleted asset and keeps Poly Haven rows while the texture list is unavailable", async () => {
  assert.equal(cachedTextureList(), null); // no Poly Haven list was fetched in this test
  await fillVectors({ ids: [b.id] });
  assert.ok(await row(`asset-${b.id}`));
  await prisma.imageVector.create({ data: { uid: phUid, source: "https://cdn.polyhaven.com/x", model: EMBED_MODEL, vector: toBytes([1]) } });
  await prisma.asset.delete({ where: { id: b.id } });
  await fillVectors();
  assert.equal(await row(`asset-${b.id}`), null);
  assert.ok(await row(phUid));
  assert.ok(await row(`asset-${a.id}`));
  assert.equal(fillNeeded(), false);
});

test("with the embedder down the run stops, loses no rows and asks for another run", async () => {
  await prisma.asset.update({ where: { id: a.id }, data: { cover: cover("a3") } });
  embedder.close();
  embedder.closeAllConnections();
  await fillVectors({ ids: [a.id] });
  assert.equal((await row(`asset-${a.id}`)).source, cover("a2")); // the old row is still there
  assert.equal(fillNeeded(), true);
});
