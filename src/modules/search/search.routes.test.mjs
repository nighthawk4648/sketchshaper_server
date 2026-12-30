import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import sharp from "sharp";
import { createEmbedderServer } from "../../imageEmbedder/server.mjs";

const HOST = "http://127.0.0.1:7700";
const up = await fetch(`${HOST}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
if (up) process.env.SEARCH_INDEX_PREFIX = `test_${Date.now()}_${process.pid}_`;

// Fake embedder for the photo search tests: a body ending "BAD" is unreadable, one ending "DOWN" fails
const vec = Object.assign(new Array(768).fill(0), { 0: 1 });
const embedder = createEmbedderServer({
  embed: async (body) => {
    const end = body.toString("latin1").slice(-4);
    if (end.endsWith("BAD")) throw Object.assign(new Error("bad"), { code: "unreadable" });
    if (end === "DOWN") throw new Error("down");
    return vec;
  },
});
await new Promise((resolve) => embedder.listen(0, "127.0.0.1", resolve));
process.env.IMAGE_EMBEDDER_URL = `http://127.0.0.1:${embedder.address().port}`;

const { default: searchRouter } = await import("../../routes/api/search.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { client, INDEX } = await import("./search.client.mjs");
const { writeIndexes } = await import("./search.indexer.mjs");
const { toAssetDocument, groupDocuments } = await import("./search.documents.mjs");
const { withVectors } = await import("./image.vectors.mjs");
const { prisma } = await import("../../db/prisma.mjs");
const { createSession } = await import("../../utils/session.mjs");
const { config } = await import("../../config/config.mjs");

const app = express();
app.use("/api", searchRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;
console.error = () => {};

const stamp = Date.now();
const userIds = [];
const fakeReq = { get: () => null, ip: "127.0.0.1" };
// A throwaway signed-in account; the cookie header to send as them
const signedIn = async (tag) => {
  const user = await prisma.siteUser.create({ data: { email: `routes-${tag}-${stamp}@example.test` } });
  userIds.push(user.id);
  const { token } = await createSession({ kind: "website", siteUserId: user.id, ttlMs: 60_000 }, fakeReq);
  return { id: user.id, cookie: `ss_site=${token}` };
};
const uses = (id) => prisma.imageSearchUse.count({ where: { site_user_id: id } });
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 1, 2];
const postImage = (cookie, body = Buffer.from(JPEG), type = "image/jpeg") =>
  fetch(`${base}/search/image`, { method: "POST", headers: { "Content-Type": type, ...(cookie && { Cookie: cookie }) }, body });

test.after(async () => {
  server.close();
  embedder.close();
  embedder.closeAllConnections();
  await prisma.siteUser.deleteMany({ where: { id: { in: userIds } } }); // their sessions and uses cascade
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

test("photo search refuses a signed-out upload with a 401 without reading it", async () => {
  const res = await postImage(null, Buffer.alloc(6 * 1024 * 1024, 1), "image/png"); // over the 5 MB cap: a 413 would mean the body was read
  assert.equal(res.status, 401);
  assert.equal((await res.json()).message, "Sign in to search by image.");
});

test("photo search refuses an account over its limit with a 429 and counts nothing", async () => {
  const { id, cookie } = await signedIn("limit");
  await prisma.imageSearchUse.createMany({ data: Array.from({ length: 10 }, () => ({ site_user_id: id })) });
  const res = await postImage(cookie);
  assert.equal(res.status, 429);
  assert.equal((await res.json()).message, "You've reached your image search limit for now. Try again later, or upgrade for more.");
  assert.equal(await uses(id), 10);
});

test("a photo search that fails does not use up a search", async (t) => {
  const recorded = [];
  app.locals.onServerError = (error, req) => recorded.push(req.originalUrl);
  t.after(() => delete app.locals.onServerError);
  const { id, cookie } = await signedIn("fail");
  assert.equal((await postImage(cookie, Buffer.from("not an image"), "image/jpeg")).status, 400); // not an image
  assert.equal((await postImage(cookie, Buffer.from([...JPEG, 0x42, 0x41, 0x44]))).status, 400); // the embedder cannot read it
  assert.equal((await postImage(cookie, Buffer.from([...JPEG, 0x44, 0x4f, 0x57, 0x4e]))).status, 503); // the embedder fails
  assert.equal(await uses(id), 0);
  assert.deepEqual(recorded, ["/api/search/image"], "only the 503 is kept for the dashboard");
});

test("a photo search that answers 200 adds exactly one row", async () => {
  const { id, cookie } = await signedIn("ok");
  const res = await postImage(cookie);
  assert.equal(res.status, 200);
  await res.json();
  for (let i = 0; i < 50 && !(await uses(id)); i++) await new Promise((r) => setTimeout(r, 20)); // the row is written just after the answer
  assert.equal(await uses(id), 1);
});

test("a photo search is logged with the member who made it", async (t) => {
  const { id, cookie } = await signedIn("log");
  t.after(() => prisma.photoSearch.deleteMany({ where: { site_user_id: id } }));
  await prisma.siteUser.update({ where: { id }, data: { is_test: true } }); // or this guess is counted on the dashboard
  const picture = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#c33" } }).jpeg().toBuffer();
  const res = await postImage(cookie, picture);
  assert.equal(res.status, 200);
  await res.json();
  const logged = () => prisma.photoSearch.count({ where: { site_user_id: id } });
  for (let i = 0; i < 100 && !(await logged()); i++) await new Promise((r) => setTimeout(r, 20)); // written just after the answer
  assert.equal(await logged(), 1);
});

test("the SketchUp extension searches by photo with its own key, within the same limit as the website", async () => {
  const { id, cookie } = await signedIn("extension");
  const { token } = await createSession({ kind: "extension", siteUserId: id, ttlMs: 60_000 }, fakeReq);
  const post = (key) =>
    fetch(`${base}/search/image`, { method: "POST", headers: { "Content-Type": "image/jpeg", Authorization: `Bearer ${key}` }, body: Buffer.from(JPEG) });

  assert.equal((await post("not-a-key")).status, 401);
  assert.equal((await post(cookie.split("=")[1])).status, 401); // a website session is not an extension key
  assert.equal((await post(token)).status, 200);
  for (let i = 0; i < 50 && !(await uses(id)); i++) await new Promise((r) => setTimeout(r, 20)); // the row is written just after the answer

  await prisma.imageSearchUse.createMany({ data: Array.from({ length: 9 }, () => ({ site_user_id: id })) });
  assert.equal((await postImage(cookie)).status, 429); // the extension's search was the tenth
  assert.equal((await post(token)).status, 429);
});

test("photo search takes the extension's key from any Origin, but a cookie only from the website", async (t) => {
  const mode = config.mode;
  config.mode = "prod"; // dev trusts every origin
  t.after(() => (config.mode = mode));
  const { id, cookie } = await signedIn("origin");
  const { token } = await createSession({ kind: "extension", siteUserId: id, ttlMs: 60_000 }, fakeReq);
  const status = async (Origin, headers) =>
    (await fetch(`${base}/search/image`, { method: "POST", headers: { "Content-Type": "image/jpeg", Origin, ...headers }, body: Buffer.from(JPEG) })).status;

  for (const origin of ["null", "file://", "https://evil.test"]) {
    assert.equal(await status(origin, { Authorization: `Bearer ${token}` }), 200, origin);
    assert.equal(await status(origin, { Cookie: cookie }), 403, origin);
    assert.equal(await status(origin, { Cookie: cookie, Authorization: "Bearer made-up" }), 401, origin); // the cookie is not used instead
    assert.equal(await status(origin, { Cookie: cookie, Authorization: "Bearer" }), 403, origin); // no key, so the origin still counts
  }
  assert.equal(await status("https://www.sketchshaper.com", { Cookie: cookie }), 200);
});
