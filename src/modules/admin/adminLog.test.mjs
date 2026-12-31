import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import express from "express";
import bcrypt from "bcrypt";
import { prisma } from "../../db/prisma.mjs";
import indexRouter from "../../routes/api/index.mjs";
import generalRouter from "../../routes/api/general.route.mjs";
import sliderRouter from "../../routes/api/slider.route.mjs";
import popupRouter from "../../routes/api/popup.route.mjs";
import socialRouter from "../../routes/api/social.route.mjs";
import supportedByRouter from "../../routes/api/supported.by.route.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { devOutbox } from "../../utils/mailer.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { browserName, listHistory, purgeAdminLog, record } from "./adminLog.mjs";

// Uses the local dev database and uploads/ folder: throwaway rows and files, removed at the end.
// Application settings, the slider, the pop-up, the social links and Supported by are real rows, so their write handlers are replaced by stand-ins.
const stamp = Date.now();
const prefix = `log-test-${stamp}`;
const word = `zzlog${stamp}`; // search tests running at the same time must not match these
const mail = (n) => `${prefix}-${n}@example.test`;
const PASSWORD = "a long enough password";
const uploads = path.resolve("uploads");
console.error = () => {};
console.log = () => {};

for (const { route } of [...generalRouter.stack, ...sliderRouter.stack, ...popupRouter.stack, ...socialRouter.stack, ...supportedByRouter.stack]) {
  for (const method of ["post", "put"]) {
    const handler = route.stack.filter((l) => l.method === method).at(-1);
    if (handler) handler.handle = (req, res) => res.json({ status: "success" });
  }
}

const boss = await prisma.user.create({
  data: { email: mail("boss"), name: `${prefix} Boss`, password: await bcrypt.hash(PASSWORD, 10), full_access: true },
});
const signInBoss = async () =>
  `${ADMIN_COOKIE}=${(await createSession({ kind: "admin", adminId: boss.id, ttlMs: 10 * 60_000 }, { ip: "1.1.1.1", get: () => "t" })).token}`;
let bossCookie = await signInBoss();

const category = await prisma.category.create({ data: { name: word, short_description: "x" } });
const sub = await prisma.subCategory.create({ data: { name: word, short_description: "x", category_id: category.id } });
const makeAsset = (name) =>
  prisma.asset.create({ data: { name, cover: `${prefix}-cover.png`, resolution: "", size: "", sub_category_id: sub.id } });

const app = express();
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.post("/revalidate", (req, res) => res.end());
app.use("/api", indexRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
process.env.FRONTEND_REVALIDATE_URL = `${origin}/revalidate`;
process.env.REVALIDATION_SECRET = "test";

const galleryIds = [];
const files = []; // uploaded files this run has to remove itself

test.after(async () => {
  server.close();
  const named = { startsWith: prefix };
  await prisma.gallery.deleteMany({ where: { OR: [{ id: { in: galleryIds } }, { image: { startsWith: `gallery-test-${prefix}` } }] } });
  await prisma.category.deleteMany({ where: { name: { startsWith: word } } }); // takes sub-categories and assets along
  await prisma.blog.deleteMany({ where: { title: named } });
  await prisma.page.deleteMany({ where: { title: named } });
  await prisma.contactMessage.deleteMany({ where: { name: named } });
  await prisma.manualPayment.deleteMany({ where: { site_user: { email: named } } });
  await prisma.siteUser.deleteMany({ where: { email: named } });
  await prisma.user.deleteMany({ where: { email: named } });
  await prisma.adminLog.deleteMany({ where: { admin_name: named } });
  for (const file of files) fs.rmSync(path.join(uploads, file), { force: true });
  for (const f of fs.readdirSync(uploads)) if (f.includes(prefix)) fs.rmSync(path.join(uploads, f));
  await new Promise((r) => setTimeout(r, 500)); // the background search sync must end before the database closes
  await prisma.$disconnect();
});

async function send(method, route, body, { cookie = bossCookie, headers = {} } = {}) {
  const json = body !== undefined && !(body instanceof FormData);
  const res = await fetch(`${origin}/api${route}`, {
    method,
    headers: { Cookie: cookie, ...(json && { "Content-Type": "application/json" }), ...headers },
    body: json ? JSON.stringify(body) : body,
  });
  return { ...(await res.json()), status: res.status, cookie: res.headers.getSetCookie()[0]?.split(";")[0] };
}
const done = async (...args) => {
  const res = await send(...args);
  assert.ok(res.status < 300, `${args[0]} ${args[1]}: ${res.status} ${res.message}`);
  return res;
};

// What one admin did since the last look, as [action, item, where, itemId]. History is not waited for by the request.
let seen = 0;
async function entries(count = 1, adminId = boss.id) {
  const read = () => prisma.adminLog.findMany({ where: { admin_id: adminId, id: { gt: seen } }, orderBy: { id: "asc" } });
  let rows = await read();
  for (let i = 0; i < 200 && rows.length < count; i++) {
    await new Promise((r) => setTimeout(r, 25));
    rows = await read();
  }
  if (count === 0) await new Promise((r) => setTimeout(r, 200));
  rows = await read();
  seen = Math.max(seen, ...rows.map((r) => r.id));
  return rows.map((r) => [r.action, r.item, r.place, r.item_id]);
}
const logged = async (...expected) => assert.deepEqual(await entries(expected.length), expected);
const nothing = () => entries(0).then((rows) => assert.deepEqual(rows, []));

const form = (fields, uploaded = []) => {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  for (const [field, name] of uploaded) body.append(field, new Blob(["x"], { type: "image/png" }), name);
  return body;
};

test("a category: added with the name from the answer, changed and deleted with the name it had", async () => {
  const { data } = await done("POST", "/categories", { name: `${word}-new`, short_description: "x" });
  await logged(["added", `${word}-new`, "Categories", data.id]);
  await done("PUT", `/categories/${data.id}`, { name: `${word}-renamed` });
  await logged(["changed", `${word}-new`, "Categories", data.id]);
  await done("DELETE", `/categories/${data.id}`);
  await logged(["deleted", `${word}-renamed`, "Categories", data.id]);
});

test("every other kind of item is recorded with its own name and place", async () => {
  const blank = { short_description: "x" };
  const kinds = [
    ["sub-categories", "Sub-categories", "subCategory", "name", { ...blank, category_id: category.id }],
    ["blogs", "Blogs", "blog", "title", { ...blank, name: "x", paragraph_one: "x", paragraph_two: "x", paragraph_three: "x", image: "", bgImage: "", back_link: "x" }],
    ["pages", "Footer pages", "page", "title", { ...blank, slug: `${prefix}-page`, cover: "", content: "x" }],
  ];
  for (const [address, place, model, field, data] of kinds) {
    const name = `${prefix} ${model}`;
    const { id } = await prisma[model].create({ data: { ...data, [field]: name } });
    await done("PUT", `/${address}/${id}`, {});
    await logged(["changed", name, place, id]);
    await done("DELETE", `/${address}/${id}`);
    await logged(["deleted", name, place, id]);
  }
});

test("gallery: the single and the bulk actions", async () => {
  const picture = async (title) => {
    const { data } = await done("POST", "/gallery", form(title ? { title } : {}, [["image", `gallery-test-${prefix}.png`]]));
    galleryIds.push(data.id);
    await logged(["added", title || "Picture", "Gallery", data.id]);
    return data.id;
  };
  const a = await picture();
  const b = await picture(`${prefix} b`);
  await done("PUT", "/gallery/order", { ids: [a, b] });
  await logged(["changed", "Order of the pictures", "Gallery", null]);
  await done("PUT", "/gallery/shown", { ids: [a, b, b], is_shown: false });
  await logged(["changed", "2 pictures hidden", "Gallery", null]);
  await done("PUT", "/gallery/shown", { ids: [a], is_shown: true });
  await logged(["changed", "1 picture shown", "Gallery", null]);
  await done("PUT", `/gallery/${a}`, { title: `${prefix} a` });
  await logged(["changed", "Picture", "Gallery", a]);
  await done("DELETE", `/gallery/${a}`);
  await logged(["deleted", `${prefix} a`, "Gallery", a]);

  await done("POST", "/gallery/delete", { ids: [b] });
  await logged(["deleted", `${prefix} b`, "Gallery", b]);
  const [c, d, e] = [await picture(), await picture(), await picture()];
  await done("POST", "/gallery/delete", { ids: [c, d] });
  await logged(["deleted", "2 pictures", "Gallery", null]);
  await done("POST", "/gallery/delete", { ids: [e] });
  await logged(["deleted", "1 picture", "Gallery", e]);
  await done("POST", "/gallery/delete", { ids: [e] }); // nothing left to delete
  await nothing();
});

test("assets: add, access, preview, the finished 3D file and delete; the pieces of an upload are not recorded", async () => {
  const name = `${word}-model`;
  const { data } = await done("POST", "/assets", form({ name, sub_category_id: String(sub.id) }, [["cover", `${prefix}.png`]]));
  const id = data.id;
  await logged(["added", name, "Assets", id]);
  const other = await makeAsset(`${word}-other`);

  await done("PATCH", `/assets/${id}/access-type`, { access_type: "paid" });
  await logged(["changed", name, "Assets", id]);
  await done("POST", "/assets/bulk-access-type", { ids: [id, other.id], access_type: "paid" });
  await logged(["changed", "2 assets set to PRO", "Assets", null]);
  await done("POST", "/assets/bulk-access-type", { ids: [other.id], access_type: "free" });
  await logged(["changed", "1 asset set to Free", "Assets", null]);
  await done("PUT", `/assets/${other.id}/preview`, { cover: `${prefix}-preview.png` });
  await logged(["changed", `${word}-other`, "Assets", other.id]);

  const start = async () =>
    (await done("POST", "/assets/initialize", { assetId: id, totalChunks: 1, totalSize: 3, originalFilename: "a.skp" })).data.uploadSessionId;
  await done("DELETE", `/assets/cancel/${await start()}`);
  const uploadSessionId = await start();
  const chunk = form({ uploadSessionId, chunkIndex: "0" });
  chunk.append("chunk", new Blob(["skp"]), "chunk");
  await done("POST", "/assets/upload-chunk", chunk);
  await nothing();
  const finished = await done("POST", "/assets/complete", { uploadSessionId, assetId: id, totalChunks: 1, originalFilename: "a.skp" });
  files.push(finished.data.main_file);
  await logged(["changed", name, "Assets", id]);

  await done("PUT", `/assets/${id}`, form({ name: `${word}-renamed` }));
  await logged(["changed", name, "Assets", id]);
  await done("DELETE", `/assets/${id}`);
  await logged(["deleted", `${word}-renamed`, "Assets", id]);
});

test("the slider, the pop-up, the social links and Supported by: a save, the switches and showing the pop-up again", async () => {
  const writes = [
    ["PUT", "/sliders", {}, "Homepage slider", "Slider"],
    ["PUT", "/sliders/on", { is_on: true }, "Slider switched on", "Slider"],
    ["PUT", "/sliders/on", { is_on: false }, "Slider switched off", "Slider"],
    ["PUT", "/popup", {}, "Pop-up", "Pop-up"],
    ["PUT", "/popup/on", { is_on: true }, "Pop-up switched on", "Pop-up"],
    ["PUT", "/popup/on", { is_on: false }, "Pop-up switched off", "Pop-up"],
    ["POST", "/popup/again", {}, "Pop-up shown to everyone again", "Pop-up"],
    ["PUT", "/social", {}, "Social links", "Social"],
    ["PUT", "/supportedBy", {}, "Supported by", "Supported by"],
    ["PUT", "/supportedBy/on", { is_on: true }, "Supported by switched on", "Supported by"],
    ["PUT", "/supportedBy/on", { is_on: false }, "Supported by switched off", "Supported by"],
  ];
  for (const [method, route, body, item, place] of writes) {
    await done(method, route, body);
    await logged(["changed", item, place, null]);
  }
});

test("members: access, test mark and payments say whose", async () => {
  const email = mail("member");
  const { id } = await prisma.siteUser.create({ data: { email } });
  const year = new Date().getUTCFullYear() + 1;
  const access = async (body, item) => {
    await done("PATCH", `/members/${id}/access`, body);
    await logged(["changed", item, "Members", id]);
  };
  await access({ access: "pro", until: `${year}-01-27T17:59:59.000Z` }, `PRO for ${email}, until 27 Jan ${year}`);
  await access({ access: "pro" }, `PRO for ${email}`);
  await access({ access: "blocked" }, `Blocked ${email}`);
  await access({ access: "normal" }, `Normal access for ${email}`);
  await done("PUT", `/members/${id}/test`, { isTest: true });
  await logged(["changed", email, "Members", id]);

  const today = new Date().toISOString().slice(0, 10);
  const paid = await done("POST", `/members/${id}/payments`, { amount: "5", currency: "USD", paidOn: today });
  await logged(["added", `Payment of ${email}`, "Members", id]);
  await done("DELETE", `/members/${id}/payments/${paid.data.payments[0].id}`);
  await logged(["deleted", `Payment of ${email}`, "Members", id]);
});

test("messages: only deleting is recorded; application settings and the bar's switch are changes", async () => {
  const name = `${prefix} Sender`;
  const { id } = await prisma.contactMessage.create({ data: { name, email: mail("sender"), message: "x" } });
  await done("PATCH", `/contact/${id}/status`, { status: "READ" });
  await nothing();
  await done("DELETE", `/contact/${id}`);
  await logged(["deleted", `Message from ${name}`, "Messages", id]);

  await done("POST", "/general/about-us", {});
  await nothing();
  for (const [route, body, item] of [
    ["/general/site", {}, "Application settings"],
    ["/general/site/bar", { is_on: true }, "Announcement bar switched on"],
    ["/general/site/bar", { is_on: false }, "Announcement bar switched off"],
  ]) {
    await done("PUT", route, body);
    await logged(["changed", item, "Application settings", null]);
  }
});

test("a write that fails is not recorded", async () => {
  for (const [method, route] of [["DELETE", "/categories/999999999"], ["PUT", "/assets/999999999"], ["POST", "/gallery"], ["DELETE", "/contact/999999999"]]) {
    assert.ok((await send(method, route)).status >= 400, route);
  }
  await nothing();
});

test("accounts: who was added, changed, signed out and deleted", async () => {
  const name = `${prefix} Nadia`;
  const { data } = await done("POST", "/admins", { name, email: mail("nadia"), fullAccess: false, areas: [] });
  const id = data.id;
  await logged(["added", `Account of ${name}`, "Accounts", id]);
  const change = async (body, item) => {
    await done("PUT", `/admins/${id}`, { name, email: mail("nadia"), ...body });
    await logged(["changed", item, "Accounts", id]);
  };
  await change({}, `Account of ${name}`);
  await change({ areas: ["content", "catalog"] }, `Access of ${name}: Catalog and Content`);
  await change({ areas: ["catalog", "content", "members"] }, `Access of ${name}: Catalog, Content and Members`);
  await change({ areas: [] }, `Access of ${name}: Nothing yet`);
  await change({ fullAccess: true }, `Full access for ${name}`);
  await done("POST", `/admins/${id}/sign-out`);
  await logged(["changed", `Signed out ${name} everywhere`, "Accounts", id]);
  await done("DELETE", `/admins/${id}`);
  await logged(["deleted", `Account of ${name}`, "Accounts", id]);
});

test("sign-ins name the browser; a changed or reset password is the person's own entry", async () => {
  const agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
  const signedIn = await done("POST", "/admins/login", { email: boss.email, password: PASSWORD }, { cookie: "", headers: { "user-agent": agent } });
  await logged(["signed_in", "", "Chrome on Windows", null]);

  await done("POST", "/admins/change-password", { currentPassword: PASSWORD, newPassword: `${PASSWORD} 2` }, { cookie: signedIn.cookie });
  await logged(["changed", "Password", "Own account", null]);

  const tokenFor = async (to) => {
    const find = () => devOutbox.findLast((m) => m.to === to && m.text.includes("set-password#"));
    for (let i = 0; i < 200 && !find(); i++) await new Promise((r) => setTimeout(r, 25));
    return /set-password#([A-Za-z0-9_-]+)/.exec(find().text)[1];
  };
  await done("POST", "/admins/forgot-password", { email: boss.email }, { cookie: "" });
  await done("POST", "/admins/set-password", { token: await tokenFor(boss.email), password: PASSWORD }, { cookie: "" });
  assert.deepEqual((await entries(2)).map((e) => e.slice(0, 2)).sort(), [["changed", "Password"], ["signed_in", ""]]);
  bossCookie = await signInBoss(); // the reset ended every session

  // Choosing the first password is a sign-in, not a change
  const made = await prisma.user.create({ data: { email: mail("first"), name: `${prefix} First` } });
  await prisma.adminToken.create({ data: { admin_id: made.id, type: "invite", expires_at: new Date(Date.now() + 60_000), token_hash: crypto.createHash("sha256").update(prefix).digest("hex") } });
  await done("POST", "/admins/set-password", { token: prefix, password: PASSWORD }, { cookie: "" });
  seen = 0;
  assert.deepEqual((await entries(1, made.id)).map((e) => e[0]), ["signed_in"]);
});

test("browser names", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  assert.equal(browserName(`${mac} Version/18.0 Safari/605.1.15`), "Safari on Mac");
  assert.equal(browserName("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"), "Firefox on Linux");
  assert.equal(browserName("Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0"), "Edge on Windows");
  assert.equal(browserName("Mozilla/5.0 (Linux; Android 10; K) Chrome/140.0 Mobile Safari/537.36"), "Chrome on Android");
  assert.equal(browserName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/140.0 Safari/604.1"), "Chrome on iOS");
  assert.equal(browserName("curl/8.0"), "Unknown browser");
  assert.equal(browserName(undefined), "Unknown browser");
});

test("the history list: newest first, by action and person, in pages, and it outlives the account", async () => {
  const gone = await prisma.user.create({ data: { email: mail("gone"), name: `${prefix} Gone` } });
  // A minute ahead, so what other test files write meanwhile never pushes these off the first page
  const at = (n) => new Date(Date.now() + 60_000 - n * 1000);
  await prisma.adminLog.createMany({
    data: [["added", 30], ["deleted", 20], ["added", 10], ["added", 10]].map(([action, ago], i) => ({
      admin_id: gone.id, admin_name: gone.name, action, item: `row ${i}`, item_id: i + 1, place: "Blogs", created_at: at(ago),
    })),
  });
  const history = async (query) => (await done("GET", `/admins/history?${query}`)).data;

  const all = await history(`admin=${gone.id}`);
  assert.deepEqual(all.result.map((r) => r.item), ["row 3", "row 2", "row 1", "row 0"], "newest first, then by id");
  assert.deepEqual(all.pagination, { total: 4, totalPages: 1, currentPage: 1, limit: 20 });
  const { id, at: when, ...first } = all.result[0];
  assert.ok(id && !Number.isNaN(Date.parse(when)));
  assert.deepEqual(first, { admin: { id: gone.id, name: gone.name }, name: gone.name, action: "added", item: "row 3", itemId: 4, where: "Blogs" });

  const page = await history(`admin=${gone.id}&action=added&limit=2&page=2`);
  assert.deepEqual(page.result.map((r) => r.item), ["row 0"]);
  assert.deepEqual(page.pagination, { total: 3, totalPages: 2, currentPage: 2, limit: 2 });
  assert.equal((await history("limit=5000")).pagination.limit, 100);
  assert.deepEqual((await history("admin=nobody")).result, []);

  await prisma.user.delete({ where: { id: gone.id } });
  const after = (await listHistory({ limit: 100 })).result.find((r) => r.id === id);
  assert.deepEqual([after.admin, after.name], [null, gone.name]);
});

test("entries older than a year are purged", async () => {
  const person = await prisma.user.create({ data: { email: mail("old") } });
  const daysAgo = (n) => new Date(Date.now() - n * 86400_000);
  await prisma.adminLog.createMany({
    data: [400, 366, 364, 0].map((n) => ({ admin_id: person.id, admin_name: person.email, action: "changed", item: String(n), place: "Blogs", created_at: daysAgo(n) })),
  });
  assert.equal((await purgeAdminLog({ admin_id: person.id })).count, 2);
  const left = await prisma.adminLog.findMany({ where: { admin_id: person.id }, orderBy: { id: "asc" } });
  assert.deepEqual(left.map((r) => r.item), ["364", "0"]);
});

test("recording never throws, and long texts are cut to the column", async () => {
  const person = await prisma.user.create({ data: { email: mail("long") } });
  await record({ admin: person, action: "added", item: "é".repeat(400), itemId: "7", place: "x".repeat(400) });
  const row = await prisma.adminLog.findFirst({ where: { admin_id: person.id } });
  assert.deepEqual([[...row.item].length, row.place.length, row.item_id, row.admin_name], [255, 100, null, person.email]);
  await record({ admin: { id: 2147483647, email: mail("nobody") }, action: "added", place: "Blogs" });
});
