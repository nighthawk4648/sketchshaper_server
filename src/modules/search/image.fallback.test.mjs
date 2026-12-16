import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createEmbedderServer } from "../../imageEmbedder/server.mjs";
import { EMBED_MODEL } from "../../imageEmbedder/model.mjs";

// Meilisearch is pointed at a dead port, so photo search must answer from the database (local dev database, throwaway rows)
process.env.MEILI_HOST = "http://127.0.0.1:9";
const vec = (cosine) => Object.assign(new Array(768).fill(0), { 0: cosine, 1: Math.sqrt(1 - cosine ** 2) });
const embedder = createEmbedderServer({ embed: async () => vec(1) });
await new Promise((resolve) => embedder.listen(0, "127.0.0.1", resolve));
process.env.IMAGE_EMBEDDER_URL = `http://127.0.0.1:${embedder.address().port}`;

const { prisma } = await import("../../db/prisma.mjs");
const { toBytes } = await import("./image.vectors.mjs");
const { default: searchRouter } = await import("../../routes/api/search.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { createSession } = await import("../../utils/session.mjs");
// Photo search needs a signed-in account (throwaway; deleted at the end, its sessions cascade)
const user = await prisma.siteUser.create({ data: { email: `fallback-${Date.now()}@example.test` } });
const { token } = await createSession({ kind: "website", siteUserId: user.id, ttlMs: 60_000 }, { get: () => null, ip: "127.0.0.1" });
const cookie = `ss_site=${token}`;

const stamp = Date.now();
const category = await prisma.category.create({ data: { name: `imgsearch-${stamp}`, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: `imgsearch-${stamp}`, short_description: "t", category_id: category.id } });
const make = (name) => prisma.asset.create({ data: { name, cover: "x.jpg", resolution: "2K", size: "1 MB", sub_category_id: sub.id } });
const assets = { far: await make("Far Chair"), related: await make("Related Chair"), close: await make("Close Chair"), bare: await make("Bare Chair") };
const cosines = { far: 0.4, related: 0.65, close: 0.9 };
for (const [key, cosine] of Object.entries(cosines)) {
  await prisma.imageVector.create({ data: { uid: `asset-${assets[key].id}`, source: "x.jpg", model: EMBED_MODEL, vector: toBytes(vec(cosine)) } });
}

const app = express();
app.use("/api", searchRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const realError = console.error;
const realLog = console.log;
console.error = () => {};
console.log = () => {};

test.after(async () => {
  server.close();
  embedder.close();
  embedder.closeAllConnections();
  console.error = realError;
  console.log = realLog;
  await prisma.imageVector.deleteMany({ where: { uid: { in: Object.values(assets).map((a) => `asset-${a.id}`) } } });
  await prisma.category.delete({ where: { id: category.id } }); // cascades to sub-category and assets
  await prisma.siteUser.delete({ where: { id: user.id } });
  await prisma.$disconnect();
});

test("photo search is answered from the database when the engine is down, in the same order", async () => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/search/image`, {
    method: "POST", headers: { "Content-Type": "image/jpeg", Cookie: cookie }, body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]),
  });
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.equal(data.fallback, true);
  assert.deepEqual(Object.keys(data).sort(), ["fallback", "result"]); // the log facts never reach the answer
  const own = data.result.filter((item) => Object.values(assets).some((a) => a.id === item.id)); // other rows in the dev database do not matter
  assert.deepEqual(own.map((item) => [item.name, item.match]), [["Close Chair", "close"], ["Related Chair", "related"]]);
});
