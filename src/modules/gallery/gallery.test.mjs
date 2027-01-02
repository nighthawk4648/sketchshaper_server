import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import galleryRouter from "../../routes/api/gallery.route.mjs";
import { requireAdminForWrites } from "../../middlewares/auth/requireAdminForWrites.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { getLinkedParentTags } from "../../utils/linkedAssets.mjs";

// Uses the local dev database and uploads/ folder: throwaway rows and files, removed at the end.
// Rows that were there before are never written to.
const uploads = path.resolve("uploads");
const stamp = Date.now();
const prefix = `gallery-test-${stamp}`;
const NOBODY = 2147483647; // an id no row has

// Other test files make short-lived "test-upload-" rows at the same time, so those are left out
const otherRows = () =>
  prisma.gallery.findMany({
    where: { NOT: [{ image: { startsWith: "test-upload-" } }, { image: { startsWith: "gallery-test-" } }] },
    select: { id: true, position: true, is_shown: true, updated_at: true },
    orderBy: { id: "asc" },
  });
const rowsBefore = await otherRows();

const admin = await prisma.user.create({ data: { email: `${prefix}@example.test`, password: "x", full_access: true } });
const session = await createSession(
  { kind: "admin", adminId: admin.id, ttlMs: 10 * 60_000 },
  { ip: "127.0.0.1", get: () => "test" },
);
const cookie = `${ADMIN_COOKIE}=${session.token}`;

// One made-up word: search tests running at the same time must not match these
const word = `zzgal${stamp}`;
const category = await prisma.category.create({ data: { name: word, short_description: "x" } });
const sub = await prisma.subCategory.create({ data: { name: word, short_description: "x", category_id: category.id } });
const makeAsset = (name) =>
  prisma.asset.create({
    data: { name, cover: `${prefix}-cover.png`, resolution: "", size: "", sub_category_id: sub.id },
  });
const chair = await makeAsset(`${word}a`);
const sofa = await makeAsset(`${word}b`);

// Stands in for the website's revalidate endpoint, so the purges can be read
const purged = [];
const app = express();
app.use(express.json());
app.post("/revalidate", (req, res) => {
  purged.push(req.body.tags);
  res.end();
});
app.use("/api/gallery", requireAdminForWrites, galleryRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
process.env.FRONTEND_REVALIDATE_URL = `${origin}/revalidate`;
process.env.REVALIDATION_SECRET = "test";

const made = []; // ids of this file's pictures

test.after(async () => {
  server.close();
  await prisma.gallery.deleteMany({ where: { OR: [{ id: { in: made } }, { image: { startsWith: prefix } }] } });
  await prisma.category.delete({ where: { id: category.id } }); // takes the assets and links with it
  await prisma.user.delete({ where: { id: admin.id } });
  for (const f of fs.readdirSync(uploads)) if (f.startsWith(prefix)) fs.rmSync(path.join(uploads, f));
  await prisma.$disconnect();
});

// `body` is sent as JSON unless it is a form; `headers` = {} means not signed in
async function send(method, route, body, headers = { Cookie: cookie }) {
  const json = body !== undefined && !(body instanceof FormData);
  const res = await fetch(`${origin}/api/gallery${route}`, {
    method,
    headers: json ? { ...headers, "Content-Type": "application/json" } : headers,
    body: json ? JSON.stringify(body) : body,
  });
  const { data, message } = await res.json();
  return { status: res.status, data, message };
}
const read = (route) => send("GET", route, undefined, {});
const all = async () => (await send("GET", "/all")).data;

const file = (name = "a.png", type = "image/png", field = "image") => ({ name, type, field });
function form(fields, ...files) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  for (const { field, name, type } of files) body.append(field, new Blob(["x"], { type }), `${prefix}-${name}`);
  return body;
}

async function create(fields = {}) {
  const res = await send("POST", "", form(fields, file()));
  assert.equal(res.status, 201);
  made.push(res.data.id);
  return res.data;
}

const mine = (list) => list.filter((g) => made.includes(g.id)).map((g) => g.id);
const find = async (id) => (await all()).find((g) => g.id === id);
const onDisk = (name) => fs.existsSync(path.join(uploads, name));
const leftovers = (name) => fs.readdirSync(uploads).filter((f) => f.startsWith(`${prefix}-${name}`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("writes and the full list need an admin session", async () => {
  const attempts = [
    ["POST", "", form({}, file("anon.png"))],
    ["PUT", "/order", { ids: [NOBODY] }],
    ["PUT", "/shown", { ids: [NOBODY], is_shown: false }],
    ["POST", "/delete", { ids: [NOBODY] }],
    ["PUT", `/${NOBODY}`, { title: "x" }],
    ["DELETE", `/${NOBODY}`],
    ["GET", "/all"],
  ];
  for (const [method, route, body] of attempts) {
    assert.equal((await send(method, route, body, {})).status, 401, `${method} ${route}`);
  }
  assert.deepEqual(leftovers("anon"), []);
});

test("a new picture comes first, with its fields saved", async () => {
  const first = await create({ title: " Living room ", made_by: "Rafi", alt: "a".repeat(200), is_shown: "true" });
  const second = await create();

  assert.equal(first.title, "Living room");
  assert.equal(first.made_by, "Rafi");
  assert.equal(first.alt, "a".repeat(125));
  assert.equal(first.is_shown, true);
  assert.deepEqual(first.assets, []);
  assert.equal(second.title, "");
  assert.ok(second.position < first.position);
  assert.ok(onDisk(first.image));

  const list = await all();
  assert.equal(list[0].id, second.id);
  assert.deepEqual(mine(list), [second.id, first.id]);
});

test("public reads leave out hidden pictures; the admin list shows them", async () => {
  const hidden = await create({ is_shown: "false" });
  assert.equal(hidden.is_shown, false);
  const [first, second] = made;

  assert.deepEqual(mine((await read("")).data), [second, first]);
  assert.deepEqual(mine(await all()), [hidden.id, second, first]);
  assert.equal((await read(`/${hidden.id}`)).status, 404);
  const one = await read(`/${first}`);
  assert.equal(one.status, 200);
  assert.deepEqual(one.data.assets, []);

  // the old `order` parameter is ignored, and the total counts shown pictures only
  const { data } = await read("/pages?limit=100000&order=asc");
  assert.deepEqual(mine(data.result), [second, first]);
  assert.equal(data.pagination.total, data.result.length);

  assert.equal((await read("/pages?page=1&limit=1")).data.result[0].id, second);
  assert.equal((await read("/pages?page=2&limit=1")).data.result[0].id, first);
});

test("a bad or missing page or limit means page 1 of 10", async () => {
  for (const query of ["", "?page=abc&limit=-5", "?page=0&limit=0", "?page=1e30&limit=abc"]) {
    const res = await read(`/pages${query}`);
    assert.equal(res.status, 200, query);
    assert.equal(res.data.pagination.currentPage, 1);
    assert.ok(res.data.result.length <= 10);
    assert.equal(res.data.pagination.totalPage, Math.ceil(res.data.pagination.total / 10), query);
  }
  // A giant limit is cut to the largest page there is, as on every list
  const { pagination } = (await read("/pages?limit=99999999999999999999")).data;
  assert.equal(pagination.totalPage, Math.ceil(pagination.total / 10000));
});

test("the saved order follows the list; repeats count once and the rest stay put", async () => {
  const [a, b, c] = made;
  const outsider = await create();

  const res = await send("PUT", "/order", { ids: [a, NOBODY, c, b, a] });
  assert.equal(res.status, 200);

  const list = await all();
  assert.deepEqual(mine(list), [outsider.id, a, c, b]);
  const position = (id) => list.find((g) => g.id === id).position;
  assert.deepEqual([a, c, b].map(position), [0, 2, 3]);
  assert.equal(position(outsider.id), outsider.position);
});

test("several pictures can be hidden and shown at once", async () => {
  const [a, b, c] = made;
  const shownOfThree = async () => mine((await read("")).data).filter((id) => [a, b, c].includes(id));

  assert.equal((await send("PUT", "/shown", { ids: [a, b], is_shown: false })).status, 200);
  assert.deepEqual(await shownOfThree(), []);
  assert.equal((await send("PUT", "/shown", { ids: [a, b, c], is_shown: true })).status, 200);
  assert.deepEqual(await shownOfThree(), [a, c, b]);
});

test("an update changes only the keys sent and ignores unknown ones", async () => {
  const [a] = made;
  const before = await find(a);

  const res = await send("PUT", `/${a}`, {
    made_by: " Noyon ",
    id: NOBODY,
    position: -999999,
    created_at: "2000-01-01T00:00:00.000Z",
    image: "sneaky.png",
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.made_by, "Noyon");
  for (const key of ["id", "title", "alt", "image", "is_shown", "position", "created_at"]) {
    assert.equal(res.data[key], before[key], key);
  }

  const second = await send("PUT", `/${a}`, form({ alt: ` ${"b".repeat(200)} `, title: "t".repeat(300), is_shown: "false" }));
  assert.equal(second.data.alt, "b".repeat(125));
  assert.equal(second.data.title, "t".repeat(191));
  assert.equal(second.data.is_shown, false);
  assert.equal(second.data.made_by, "Noyon");

  assert.equal((await send("PUT", `/${a}`, { is_shown: true })).data.is_shown, true);
});

test("a new image replaces the old file; files in other fields are removed", async () => {
  const [a] = made;
  const old = (await find(a)).image;

  const res = await send("PUT", `/${a}`, form({}, file("new.webp", "image/webp"), file("extra.png", "image/png", "other")));
  assert.equal(res.status, 200);
  assert.notEqual(res.data.image, old);
  assert.ok(onDisk(res.data.image));
  assert.equal(onDisk(old), false);
  assert.deepEqual(leftovers("extra"), []);
});

test("a wrong file type or no picture is refused, and nothing is left on disk", async (t) => {
  t.mock.method(console, "error", () => {});
  const [a] = made;
  const rows = () => prisma.gallery.count({ where: { image: { startsWith: prefix } } });
  const count = await rows();
  const before = await find(a);

  for (const res of [
    await send("POST", "", form({}, file("bad.svg", "image/svg+xml"))),
    await send("PUT", `/${a}`, form({ title: "Changed" }, file("bad.txt", "text/plain"))),
    await send("PUT", `/${a}`, form({}, file("page.html", "image/png"))),
  ]) {
    assert.equal(res.status, 400);
    assert.equal(res.message, "This file type is not supported.");
  }
  for (const res of [
    await send("POST", "", form({ title: "x" }, file("wrong-field.png", "image/png", "photo"))),
    await send("POST", "", form({ title: "x" })),
    await send("POST", "", { image: "sneaky.png" }),
  ]) {
    assert.equal(res.status, 400);
    assert.equal(res.message, "Choose a picture.");
  }

  assert.equal(await rows(), count);
  assert.deepEqual([...leftovers("bad"), ...leftovers("wrong-field")], []);
  const after = await find(a);
  assert.equal(after.title, before.title);
  assert.equal(after.image, before.image);
});

test("bad ids are refused", async (t) => {
  t.mock.method(console, "error", () => {});
  const [a] = made;
  const lists = [undefined, [], a, String(a), [0], [-1], [a + 0.5], [String(a)], [a, "x"], [NOBODY + 1]];
  for (const ids of lists) {
    for (const [method, route] of [["PUT", "/order"], ["PUT", "/shown"], ["POST", "/delete"]]) {
      const res = await send(method, route, { ids, is_shown: false });
      assert.equal(res.status, 400, `${route} ${JSON.stringify(ids)}`);
    }
  }
  assert.equal((await send("POST", "/delete")).status, 400);
  for (const is_shown of [undefined, "true", 1]) {
    assert.equal((await send("PUT", "/shown", { ids: [a], is_shown })).status, 400);
  }
  assert.equal((await find(a)).is_shown, true);
});

test("linked models are saved in order and cleared with [], and mark the gallery for a refresh", async () => {
  const [a] = made;
  const ids = (item) => item.assets.map((x) => x.id);
  const update = async (body) => (await send("PUT", `/${a}`, body)).data;

  const saved = await update({ asset_ids: [sofa.id, NOBODY, chair.id, sofa.id] });
  assert.deepEqual(ids(saved), [sofa.id, chair.id]);
  assert.equal(saved.assets[0].sub_category.category.id, category.id);
  assert.ok((await getLinkedParentTags(chair.id)).includes("gallery"));

  // not sent or malformed: the links stay
  assert.deepEqual(ids(await update({ title: "t" })), [sofa.id, chair.id]);
  assert.deepEqual(ids(await update({ asset_ids: "oops" })), [sofa.id, chair.id]);

  // a multipart form sends a JSON string, and a new picture can be linked from the start
  const linked = await create({ asset_ids: JSON.stringify([chair.id]) });
  assert.deepEqual(ids(linked), [chair.id]);
  for (const route of ["", "/pages?limit=100000"]) {
    const { data } = await read(route);
    assert.deepEqual(ids((data.result ?? data).find((g) => g.id === linked.id)), [chair.id]);
  }
  assert.deepEqual(ids((await read(`/${linked.id}`)).data), [chair.id]);

  assert.deepEqual(ids(await update({ asset_ids: [] })), []);
  assert.deepEqual(ids((await send("PUT", `/${linked.id}`, form({ asset_ids: "[]" }))).data), []);
  assert.deepEqual(await getLinkedParentTags([chair.id, sofa.id]), []);
});

test("a missing id gives 404", async () => {
  for (const id of [NOBODY, "abc", "1.5", "99999999999999999999"]) {
    for (const res of [await read(`/${id}`), await send("PUT", `/${id}`, { title: "x" }), await send("DELETE", `/${id}`)]) {
      assert.equal(res.status, 404, String(id));
      assert.equal(res.message, "Gallery not found");
    }
  }
  assert.equal((await send("PUT", `/${NOBODY}`, form({}, file("lost.png")))).status, 404);
  assert.deepEqual(leftovers("lost"), []);
});

test("delete and bulk delete remove the rows and their files", async () => {
  const x = await create({ asset_ids: JSON.stringify([chair.id]) });
  const y = await create();
  const z = await create();

  const res = await send("POST", "/delete", { ids: [x.id, y.id, x.id, NOBODY] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { count: 2 });
  assert.equal(await prisma.galleryAsset.count({ where: { gallery_id: x.id } }), 0);

  assert.equal((await send("DELETE", `/${z.id}`)).status, 200);
  for (const g of [x, y, z]) {
    assert.equal(onDisk(g.image), false);
    assert.equal(await find(g.id), undefined);
  }
});

test("every successful write purges the gallery tag, a refused one does not", async (t) => {
  t.mock.method(console, "error", () => {});
  await sleep(200); // purges are not awaited: let the earlier ones land
  purged.length = 0;
  let id;
  const writes = [
    async () => ({ id } = await create()),
    () => send("PUT", `/${id}`, { title: "t" }),
    () => send("PUT", "/order", { ids: [id] }),
    () => send("PUT", "/shown", { ids: [id], is_shown: false }),
    () => send("DELETE", `/${id}`),
    () => send("POST", "/delete", { ids: [NOBODY] }),
  ];
  for (const [i, write] of writes.entries()) {
    await write();
    for (let tries = 0; tries < 200 && purged.length <= i; tries++) await sleep(10);
    assert.equal(purged.length, i + 1, `write ${i}`);
  }
  assert.deepEqual(purged, writes.map(() => ["gallery"]));

  await send("PUT", "/order", { ids: [] });
  await send("PUT", `/${NOBODY}`, { title: "x" });
  await sleep(200);
  assert.equal(purged.length, writes.length);
});

test("the rows that were there before are untouched", async () => {
  assert.deepEqual(await otherRows(), rowsBefore);
});
