import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createEmbedderServer } from "../../imageEmbedder/server.mjs";

// Photo search against the local Meilisearch (unique test prefix, removed at the end) and a fake embedder
const HOST = "http://127.0.0.1:7700";
const up = await fetch(`${HOST}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
const skip = up ? false : `Meilisearch is not running at ${HOST}`;
const t = (name, fn) => test(name, { skip }, fn);

// Unit vectors at a known cosine to the query (axis 0)
const vec = (cosine) => Object.assign(new Array(768).fill(0), { 0: cosine, 1: Math.sqrt(1 - cosine ** 2) });
const embedder = createEmbedderServer({
  embed: async (body) => {
    if (body.toString("latin1").endsWith("BAD")) throw Object.assign(new Error("bad"), { code: "unreadable" });
    return vec(1);
  },
});
await new Promise((resolve) => embedder.listen(0, "127.0.0.1", resolve));
process.env.IMAGE_EMBEDDER_URL = `http://127.0.0.1:${embedder.address().port}`;
if (up) process.env.SEARCH_INDEX_PREFIX = `test_${Date.now()}_${process.pid}_`;

const { default: searchRouter } = await import("../../routes/api/search.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { client, INDEX } = await import("./search.client.mjs");
const { writeIndexes } = await import("./search.indexer.mjs");
const { toAssetDocument, groupDocuments } = await import("./search.documents.mjs");
const { prisma } = await import("../../db/prisma.mjs");
const { createSession } = await import("../../utils/session.mjs");
// Photo search needs a signed-in account (throwaway; deleted at the end, its sessions cascade)
const user = await prisma.siteUser.create({ data: { email: `engine-${Date.now()}@example.test` } });
const { token } = await createSession({ kind: "website", siteUserId: user.id, ttlMs: 60_000 }, { get: () => null, ip: "127.0.0.1" });
const cookie = `ss_site=${token}`;

const app = express();
app.use("/api", searchRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;
const realLog = console.log;
const realError = console.error;
console.error = () => {};
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const post = (body, type = "image/jpeg") => fetch(`${base}/search/image`, { method: "POST", headers: { "Content-Type": type, Cookie: cookie }, body });

test.after(async () => {
  server.close();
  embedder.close();
  embedder.closeAllConnections();
  console.error = realError;
  if (up) {
    await client.deleteIndexIfExists(INDEX.catalog);
    await client.deleteIndexIfExists(INDEX.groups);
  }
  await prisma.siteUser.delete({ where: { id: user.id } });
  await prisma.$disconnect();
});

t("photo search returns close and related items, and leaves out weak matches and items with no fingerprint", async () => {
  const sub = { id: 3, name: "Chairs", slug: "chairs", category: { id: 2, name: "Furniture", slug: "furniture" } };
  const doc = (id, name, cosine) => ({
    ...toAssetDocument({
      id, name, slug: name.toLowerCase().replace(/ /g, "-"), cover: `${id}.jpg`, cover_alt: null, resolution: "2K", size: "1 MB",
      access_type: "free", download_count: 0, keywords: null, short_description: null, sub_category: sub, file: null,
    }),
    _vectors: { image: cosine && vec(cosine) },
  });
  const catalog = [doc(1, "Far Chair", 0.4), doc(2, "Related Chair", 0.65), doc(3, "Close Chair", 0.9), doc(4, "Bare Chair", null)];
  await writeIndexes({ catalog, groups: groupDocuments([{ ...sub.category, sub_categories: [{ id: 3, name: "Chairs", slug: "chairs" }] }]) });

  const lines = [];
  console.log = (line) => lines.push(line);
  let res;
  try {
    res = await post(JPEG);
  } finally {
    console.log = realLog;
  }
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.message, "Image search done");
  assert.equal(body.data.fallback, false);
  assert.deepEqual(body.data.result.map((item) => [item.name, item.match]), [["Close Chair", "close"], ["Related Chair", "related"]]);
  assert.equal(body.data.result[0].sub_category.category.name, "Furniture"); // the same card shape as the catalog
  assert.deepEqual(lines, ["[image-search] best 0.900"]);
});

t("something that is not a JPEG, PNG or WebP is a 400", async () => {
  const message = "Send one JPEG, PNG or WebP image.";
  for (const res of [await post("hello", "text/plain"), await post(Buffer.from("not really a jpeg"), "image/jpeg"), await post(Buffer.alloc(0))]) {
    assert.equal(res.status, 400);
    assert.equal((await res.json()).message, message);
  }
});

t("an unreadable image is a 400, and a body over the limit is a 413", async () => {
  const bad = await post(Buffer.concat([JPEG, Buffer.from("BAD")]));
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).message, "Could not read this image.");
  const big = await post(Buffer.concat([JPEG, Buffer.alloc(5 * 1024 * 1024)]));
  assert.equal(big.status, 413);
  assert.equal((await big.json()).code, 413);
});

t("with the embedder stopped, photo search is a 503", async () => {
  embedder.close();
  embedder.closeAllConnections();
  const res = await post(JPEG);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).message, "Photo search is unavailable right now. Please try again.");
});
