import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import socialRouter from "../../routes/api/social.route.mjs";
import { adminWrites } from "../../middlewares/auth/requireAdminForWrites.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { keepRows } from "../../utils/keepRows.mjs";

// Uses the local dev database and uploads/ folder. The look is one real row and the links may be the owner's:
// both are remembered and put back at the end, and every save here keeps the owner's links in its list.
// This is the only test file that writes to these two tables.
const uploads = path.resolve("uploads");
const stamp = Date.now();
const prefix = `social-test-${stamp}`;
const NOBODY = 2147483647;
const STALE = "Someone else changed this meanwhile. Reload the page to see the newest version.";
const URL_ERROR = "Paste the whole link, starting with https://";
const WRONG_PIECES = "The value for pieces is not allowed.";

// Links of a run that was killed are not the owner's
await prisma.social.deleteMany({ where: { name: { startsWith: "social-test-" } } });
const putBack = await keepRows(
  "social",
  async () => ({
    items: await prisma.social.findMany(),
    look: await prisma.socialLook.findUnique({ where: { id: 1 } }),
  }),
  async ({ items, look }) => {
    for (const row of items) await prisma.social.upsert({ where: { id: row.id }, update: row, create: row });
    await prisma.socialLook.update({ where: { id: 1 }, data: look });
  },
);

const purged = []; // stands in for the website's revalidate endpoint
const app = express();
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.post("/revalidate", (req, res) => {
  purged.push(req.body.tags);
  res.end();
});
app.use("/api/social", adminWrites("content"), socialRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
process.env.FRONTEND_REVALIDATE_URL = `${origin}/revalidate`;
process.env.REVALIDATION_SECRET = "test";

test.after(async () => {
  server.close();
  await prisma.social.deleteMany({ where: { name: { startsWith: prefix } } });
  await putBack();
  await prisma.socialLook.deleteMany({ where: { id: 2 } });
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  for (const f of fs.readdirSync(uploads)) if (f.startsWith(prefix)) fs.rmSync(path.join(uploads, f));
  await prisma.$disconnect();
});

const signIn = async (name, access) => {
  const user = await prisma.user.create({ data: { email: `${prefix}-${name}@example.test`, password: "x", ...access } });
  const { token } = await createSession({ kind: "admin", adminId: user.id, ttlMs: 10 * 60_000 }, { ip: "127.0.0.1", get: () => "test" });
  return `${ADMIN_COOKIE}=${token}`;
};
const cookie = await signIn("full", { full_access: true });
const noDelete = await signIn("editor", { areas: "content" });
const canDelete = await signIn("remover", { areas: "content", can_delete: true });
const catalogOnly = await signIn("catalog", { areas: "catalog" });

// `body` is sent as JSON unless it is a form; `as` = "" means not signed in
async function send(method, route, body, as = cookie) {
  const json = body !== undefined && !(body instanceof FormData);
  const res = await fetch(`${origin}/api/social${route}`, {
    method,
    headers: { ...(as && { Cookie: as }), ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(body) : body,
  });
  const answer = res.headers.get("content-type")?.includes("json") ? await res.json() : {};
  return { ...answer, status: res.status };
}
const edit = async () => (await send("GET", "/edit")).data;
const site = async () => (await send("GET", "/site", undefined, "")).data;
const plainList = async () => (await send("GET", "", undefined, "")).data;

function form(data, files = []) {
  const body = new FormData();
  if (data !== undefined) body.append("data", typeof data === "string" ? data : JSON.stringify(data));
  for (const [field, name, type = "image/png"] of files) body.append(field, new Blob(["x"], { type }), `${prefix}-${name}`);
  return body;
}

const BLANK = {
  type: "network", name: "", url: "https://example.com/x", is_shown: true, svg: "", code: "", pieces: [],
  closed: false, box_width: 240, box_height: 56, height: "medium", back: "none",
};
// What a stored item holds where its type uses nothing else
const UNUSED = { ...BLANK, url: "", icon: "" };
// A stored item the way the panel sends it back
const asSent = (item, fields) => ({
  ...Object.fromEntries(Object.keys(BLANK).map((key) => [key, item[key]])),
  id: item.id,
  key: `i-${item.id}`,
  ...fields,
});
const newItem = (key, fields) => ({ ...BLANK, name: `${prefix} ${key}`, id: null, key, ...fields });
const newCode = (key, fields) => newItem(key, { type: "code", code: "<a>x</a>", pieces: [{ t: "x" }], ...fields });
const pictureFor = (key, name = `${key}.png`, type) => [`image-${key}`, name, type];
const svgFor = (key) => pictureFor(key, `${key}.svg`, "image/svg+xml");

const owners = (await edit()).items.map((item) => asSent(item));
const isOwners = (item) => owners.some((o) => o.id === item.id);
const mine = (items) => items.filter((item) => !isOwners(item));
const ids = (items) => mine(items).map((item) => item.id);
const stored = () =>
  Promise.all([prisma.socialLook.findUnique({ where: { id: 1 } }), prisma.social.findMany({ orderBy: { id: "asc" } })]);
const onDisk = (name) => fs.existsSync(path.join(uploads, name));
const onDiskFor = (name) => fs.readdirSync(uploads).filter((f) => f.startsWith(`${prefix}-${name}`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The body of a save: this file's items first, the owner's after them, so no save ever drops one
async function saveForm(items, { look, version, files } = {}) {
  const current = await edit();
  const added = current.items.some((item) => !isOwners(item) && !item.name.startsWith("social-test-"));
  assert.ok(!added, "a link was added in the panel meanwhile; this save would delete it");
  return form({ version: version ?? current.version, look: { ...current.look, ...look }, items: [...items, ...owners] }, files);
}
const save = async (items, { as, ...options } = {}) => send("PUT", "", await saveForm(items, options), as);
const saved = async (items, options) => {
  const res = await save(items, options);
  assert.equal(res.status, 200, res.message);
  return res.data;
};
// This file's stored items, as they would be sent back unchanged
const current = async () => mine((await edit()).items).map((item) => asSent(item));

test("saving and the edit view need an admin with the content area; the old calls are gone", async () => {
  const before = await stored();
  for (const [method, route, body] of [["GET", "/edit"], ["PUT", "", form({}, [pictureFor("anon")])]]) {
    assert.equal((await send(method, route, body, "")).status, 401, `${method} ${route}`);
    assert.equal((await send(method, route, body, catalogOnly)).status, 403, `${method} ${route}`);
  }
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("anon"), []);
  for (const route of ["/site", ""]) assert.equal((await send("GET", route, undefined, "")).status, 200);
  for (const [method, route] of [["POST", ""], ["GET", "/pages"], ["GET", "/1"], ["PUT", "/1"]]) {
    assert.equal((await send(method, route)).status, 404, `${method} ${route}`);
  }
});

test("a row as the server before this one saves it gets the contract's defaults", async () => {
  const url = `https://example.com/${"x".repeat(480)}`;
  const row = await prisma.social.create({ data: { name: `${prefix} old`, url, icon: "" } });
  assert.deepEqual(
    [row.url, row.order, row.type, row.is_shown, row.svg, row.code, row.pieces, row.closed, row.box_width, row.box_height, row.height, row.back],
    [url, 0, "network", true, null, null, null, false, 240, 56, "medium", "none"],
  );
  const item = (await edit()).items.find((i) => i.id === row.id);
  assert.deepEqual(item, { ...UNUSED, id: row.id, name: `${prefix} old`, url });

  const look = await prisma.socialLook.create({ data: { id: 2 } });
  assert.deepEqual(look, { id: 2, version: 1, shape: "circle", size: "medium", colors: "site", contact: false });
  await prisma.social.delete({ where: { id: row.id } });
});

test("a save stores every type with the look, and all three reads give it", async () => {
  const before = await edit();
  const look = { shape: "rounded", size: "large", colors: "brand", contact: true };
  // sent with types that do not use them
  const junk = {
    svg: "<svg></svg>", code: "<b>x</b>", pieces: [{ t: "x" }], closed: true, box_width: 100, box_height: 100, height: "large", back: "dark",
  };
  const pieces = [{ t: "Rated", b: true, onclick: "x" }, { img: "https://example.com/a.png", alt: "Badge", a: "https://example.com", style: "x" }];
  const data = await saved(
    [
      newItem("net", { ...junk, url: "  https://www.instagram.com/sketchshaper  ", icon: "sneaky.png", order: 99 }),
      newItem("pic", { ...junk, type: "icon", svg: "" }),
      newItem("svg", { ...junk, type: "icon", svg: "  <svg viewBox='0 0 1 1'></svg>  " }),
      newItem("badge", { ...junk, type: "badge", back: "light" }),
      newCode("open", { url: "javascript:x", code: "  <a>x</a>  ", pieces, box_width: 20, box_height: 600, height: "small", back: "dark" }),
      newCode("box", { code: "<script>1</script>", closed: true, pieces: "not even read", box_width: 300, box_height: 80 }),
    ],
    { look, files: ["net", "pic", "svg", "badge", "open"].map((key) => pictureFor(key)) },
  );

  assert.equal(data.version, before.version + 1);
  assert.deepEqual(data.look, look);
  const [net, pic, svg, badge, open, box] = data.items;
  for (const item of [pic, badge]) assert.ok(item.icon.startsWith(`${prefix}-`) && onDisk(item.icon), item.name);
  assert.deepEqual([...onDiskFor("net"), ...onDiskFor("svg"), ...onDiskFor("open")], []);

  const kept = [{ t: "Rated", b: true }, { img: "https://example.com/a.png", alt: "Badge", a: "https://example.com" }];
  const of = (item, fields) => ({ ...UNUSED, id: item.id, name: item.name, ...fields });
  assert.deepEqual(mine(data.items), [
    of(net, { url: "https://www.instagram.com/sketchshaper" }),
    of(pic, { type: "icon", url: BLANK.url, icon: pic.icon }),
    of(svg, { type: "icon", url: BLANK.url, svg: "<svg viewBox='0 0 1 1'></svg>" }),
    of(badge, { type: "badge", url: BLANK.url, icon: badge.icon, height: "large", back: "light" }),
    of(open, { type: "code", code: "<a>x</a>", pieces: kept, box_width: 20, box_height: 600, height: "small", back: "dark" }),
    of(box, { type: "code", code: "<script>1</script>", closed: true, box_width: 300, box_height: 80 }),
  ]);
  assert.deepEqual(data, await edit());

  const row = await prisma.social.findUnique({ where: { id: net.id } });
  assert.deepEqual([row.order, row.svg, row.code, row.pieces, row.icon], [0, null, null, null, ""]);

  const visitors = await site();
  assert.deepEqual(visitors.look, look);
  assert.deepEqual(mine(visitors.items), [
    { id: net.id, type: "network", name: net.name, url: net.url },
    { id: pic.id, type: "icon", name: pic.name, url: pic.url, icon: pic.icon, svg: "" },
    { id: svg.id, type: "icon", name: svg.name, url: svg.url, icon: "", svg: svg.svg },
    { id: badge.id, type: "badge", name: badge.name, url: badge.url, icon: badge.icon, height: "large", back: "light" },
    { id: open.id, type: "code", name: open.name, height: "small", back: "dark", closed: false, pieces: kept },
    {
      id: box.id, type: "code", name: box.name, height: "medium", back: "none", closed: true, pieces: [],
      code: "<script>1</script>", box_width: 300, box_height: 80,
    },
  ]);
  assert.deepEqual(mine(await plainList()), [net, pic, svg, badge].map(({ id, name, url, icon }) => ({ id, name, url, icon })));
});

test("hidden items stay in the panel only, and the order of the list is the order on the website", async () => {
  const [net, pic, svg, badge, open, box] = await current();
  const data = await saved([box, { ...badge, is_shown: false }, net, { ...open, is_shown: false }, svg, { ...pic, is_shown: false }]);
  assert.deepEqual(ids(data.items), [box.id, badge.id, net.id, open.id, svg.id, pic.id]);
  assert.deepEqual(ids((await site()).items), [box.id, net.id, svg.id]);
  assert.deepEqual(ids(await plainList()), [net.id, svg.id]);
});

test("the limits themselves are allowed", async () => {
  const name = `${prefix} `.padEnd(80, "n");
  const url = `https://example.com/${"x".repeat(480)}`;
  const svg = `<svg${"x".repeat(19996)}`;
  const code = "c".repeat(20000);
  const data = await saved([
    newItem("max-net", { name, url }),
    newItem("max-svg", { type: "icon", svg }),
    newCode("max-code", { code, pieces: Array.from({ length: 40 }, () => ({ t: "x".repeat(500) })) }),
  ]);
  const [net, icon, box] = data.items;
  assert.deepEqual([net.name, net.url, icon.svg, box.code, box.pieces.length], [name, url, svg, code, 40]);
});

test("a change of type keeps the picture between icon and badge and clears what the new type does not use", async (t) => {
  t.mock.method(console, "error", () => {});
  const first = await saved(
    [newItem("a", { type: "badge", height: "large", back: "light" }), newItem("b", { type: "icon" })],
    { files: [pictureFor("a"), pictureFor("b")] },
  );
  const [a, b] = first.items;
  let [sentA, sentB] = await current();

  let data = await saved([{ ...sentA, type: "icon" }, { ...sentB, type: "badge", height: "small" }]);
  assert.deepEqual(data.items.slice(0, 2).map((i) => [i.type, i.icon, i.height, i.back]), [
    ["icon", a.icon, "medium", "none"],
    ["badge", b.icon, "small", "none"],
  ]);

  [sentA, sentB] = await current();
  data = await saved([{ ...sentA, type: "network" }, { ...sentB, type: "icon", svg: "<svg></svg>" }]);
  assert.deepEqual(data.items.slice(0, 2).map((i) => [i.type, i.icon, i.svg, i.height]), [
    ["network", "", "", "medium"],
    ["icon", "", "<svg></svg>", "medium"],
  ]);
  assert.deepEqual([onDisk(a.icon), onDisk(b.icon)], [false, false]);

  [sentA, sentB] = await current();
  const toCode = { ...sentA, type: "code", code: "<a>x</a>", pieces: [{ t: "x" }] };
  const noPicture = await save([toCode, { ...sentB, type: "badge" }]);
  assert.deepEqual([noPicture.status, noPicture.message], [400, "Add a picture"]);
  data = await saved([toCode, { ...sentB, type: "badge" }], { files: [pictureFor(sentB.key, "c.png")] });
  assert.deepEqual(data.items.slice(0, 2).map((i) => [i.type, i.url, i.svg, i.pieces.length]), [
    ["code", "", "", 1],
    ["badge", BLANK.url, "", 0],
  ]);

  [sentA, sentB] = await current();
  data = await saved([{ ...sentA, closed: true, pieces: [{ t: "kept?" }] }, sentB]);
  assert.deepEqual(data.items[0].pieces, []);
  assert.equal((await prisma.social.findUnique({ where: { id: a.id } })).pieces, "[]");
  assert.equal(mine((await site()).items)[0].code, "<a>x</a>");

  [sentA, sentB] = await current();
  const icon = await save([{ ...sentA, type: "icon", url: BLANK.url }, sentB]);
  assert.deepEqual([icon.status, icon.message], [400, "Add a picture"]);
  data = await saved([{ ...sentA, type: "network", url: BLANK.url }, sentB]);
  assert.deepEqual(data.items[0], { ...UNUSED, id: a.id, name: a.name, url: BLANK.url });
});

test("a replaced picture is removed after the save, SVG files are taken, and other files never stay", async () => {
  const added = await saved([...(await current()), newItem("r", { type: "badge" }), newItem("s", { type: "icon" })], {
    files: [svgFor("r"), svgFor("s")],
  });
  const [r, s] = mine(added.items).slice(-2);
  assert.ok(r.icon.endsWith(".svg") && onDisk(r.icon));
  assert.ok(s.icon.endsWith(".svg") && onDisk(s.icon));

  const items = await current();
  const data = await saved(items, {
    files: [pictureFor(`i-${r.id}`, "new.jpg", "image/jpeg"), pictureFor("nobody"), ["stray", "stray.png"]],
  });
  const now = data.items.find((i) => i.id === r.id);
  assert.notEqual(now.icon, r.icon);
  assert.deepEqual([onDisk(now.icon), onDisk(r.icon), onDisk(s.icon)], [true, false, true]);
  assert.deepEqual([...onDiskFor("stray"), ...onDiskFor("nobody")], []);
});

test("a file that is not a picture is refused, also under the name .svg", async (t) => {
  t.mock.method(console, "error", () => {});
  const items = await current();
  const before = await stored();
  const files = [
    ["refused.svg", "text/html"], ["refused.svg", "text/plain"], ["refused.svg", "image/png"], ["refused.html", "image/svg+xml"],
    ["refused.png", "image/svg+xml"], ["refused.html", "text/html"], ["refused.txt", "text/plain"],
  ];
  for (const [name, type] of files) {
    const res = await save([...items, newItem("bad", { type: "badge" })], { files: [pictureFor("bad", name, type)] });
    assert.deepEqual([res.status, res.message], [400, "This file type is not supported."], `${name} ${type}`);
  }
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("refused"), []);
});

test("a refused save leaves no file and no change", async (t) => {
  t.mock.method(console, "error", () => {});
  const items = await current();
  const before = await stored();
  const unreadable = "The request could not be read.";
  const files = [pictureFor("bad", "refused.png")];

  // the items as they are, plus a new one whose upload must not stay
  const refused = async (change, message, options = {}) => {
    const res = await save([...items, newItem("bad", { type: "badge", ...change })], { look: { shape: "none" }, files, ...options });
    assert.equal(res.status, 400, `${JSON.stringify(change).slice(0, 200)} ${res.message}`);
    if (message) assert.equal(res.message, message, JSON.stringify(change).slice(0, 200));
  };

  const links = [
    "", "javascript:alert(1)", "http://example.com", "https://localhost/x", "https://exa\tmple.com", "/own-page", "//example.com",
    "data:text/html,x",
  ];
  for (const url of [...links, `https://example.com/${"x".repeat(481)}`]) await refused({ type: "network", url }, URL_ERROR);
  for (const type of ["icon", "badge"]) await refused({ type, url: "javascript:alert(1)" }, URL_ERROR);
  const code = { type: "code", code: "<a>x</a>" };
  for (const a of links) await refused({ ...code, pieces: [{ t: "x", a }] }, URL_ERROR);
  for (const img of links) await refused({ ...code, pieces: [{ img }] }, WRONG_PIECES);
  await refused({ ...code, pieces: [{ html: "<b>x</b>" }] }, WRONG_PIECES);
  await refused({ ...code, pieces: [{ t: "x", br: true }] }, WRONG_PIECES);
  await refused({ ...code, pieces: "<p>x</p>" }, WRONG_PIECES);
  await refused({ ...code, pieces: [{ br: true }] }, "Nothing in this code can be shown");
  await refused({ ...code, pieces: [] }, "Nothing in this code can be shown");
  await refused({ ...code, pieces: Array.from({ length: 41 }, () => ({ t: "x" })) }, "The code is too long.");
  for (const empty of ["", "  "]) await refused({ ...code, code: empty, closed: true }, "Paste the code first");
  await refused({ ...code, code: "x".repeat(20001), closed: true }, "The code is too long (at most 20000 characters).");
  await refused({ ...code, code: "😀".repeat(17000), closed: true }, "The code is too long.");
  await refused({ type: "icon", svg: "<p></p>" }, "Paste the SVG code first");
  await refused({ type: "icon", svg: `<svg${"x".repeat(19997)}` }, "The SVG code is too long (at most 20000 characters).");
  await refused({ type: "icon", svg: `<svg${"😀".repeat(19000)}` }, "The SVG code is too long.");
  for (const name of ["", "  "]) await refused({ name }, "Add a name");
  await refused({ name: "x".repeat(81) }, "The name is too long (at most 80 characters).");
  for (const change of [
    { type: "video" }, { is_shown: "true" }, { height: "huge" }, { back: "red" }, { ...code, closed: "true" },
    { ...code, box_width: 19 }, { ...code, box_width: 601 }, { ...code, box_height: 19 }, { ...code, box_height: 601 },
    { ...code, box_height: 56.5 }, { id: 0 }, { id: String(items[0].id) }, { name: null },
  ]) {
    await refused(change);
  }
  await refused({ id: NOBODY }, "One of the links no longer exists.");
  await refused({ id: items[0].id }, "A link is listed twice.");
  await refused({ key: "Not Allowed" }, unreadable);
  await refused({ key: items[0].key }, unreadable); // the same key twice
  for (const look of [{ shape: "square" }, { size: "huge" }, { colors: "own" }, { contact: 1 }]) await refused({}, undefined, { look });
  await refused({}, undefined, { version: "1" });

  const { version, look } = await edit();
  const send400 = async (data, sentFiles, message) => {
    const res = await send("PUT", "", form(data, sentFiles));
    assert.equal(res.status, 400, `${res.status} ${res.message}`);
    if (message) assert.equal(res.message, message);
  };
  const full = (list) => ({ version, look, items: [...list, ...owners] });
  const noPicture = "Add a picture";
  await send400(full([...items, newItem("bad", { type: "badge" })]), [], noPicture);
  await send400(full([...items, newItem("bad", { type: "icon" })]), [], noPicture);
  await send400(full([...items, newItem("bad", { type: "badge" })]), [pictureFor("other", "refused.png")], noPicture);
  const many = Array.from({ length: 41 - owners.length }, (_, i) => newItem(`n${i}`));
  await send400(full(many), files, "The footer takes at most 40 links and badges.");
  for (const data of [undefined, "{", "null", "[]"]) await send400(data, files, unreadable);
  await send400({ version, items: owners }, files, unreadable);
  await send400({ version, look }, files, unreadable);
  await send400({ version, look, items: [null] }, files, unreadable);
  assert.equal((await send("PUT", "", { data: "{}" })).status, 400, "a body that is not a form");

  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("refused"), []);
});

test("an old version is refused with 409, and of two saves at once only one wins", async (t) => {
  t.mock.method(console, "error", () => {});
  const items = await current();
  const { version } = await edit();
  const before = await stored();

  const late = await save([...items, newItem("late", { type: "badge" })], {
    version: version - 1, look: { shape: "none" }, files: [pictureFor("late")],
  });
  assert.deepEqual([late.status, late.message], [409, STALE]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("late"), []);

  const bodies = [await saveForm(items, { version, look: { size: "small" } }), await saveForm(items, { version, look: { size: "large" } })];
  const both = await Promise.all(bodies.map((body) => send("PUT", "", body)));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await edit()).version, version + 1);

  // a save that has to wait for another one to commit must find the newer version, not overwrite it
  const body = await saveForm(items, { version: version + 1, look: { shape: "none" } });
  let waiting;
  await prisma.$transaction(async (tx) => {
    await tx.socialLook.update({ where: { id: 1 }, data: { version: { increment: 1 } } });
    waiting = send("PUT", "", body);
    await sleep(300);
  });
  const res = await waiting;
  assert.deepEqual([res.status, res.message], [409, STALE]);
  assert.notEqual((await edit()).look.shape, "none");
});

test("without the delete right a save that drops an item changes nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  const [first, ...rest] = await current();
  const before = await stored();

  const res = await save([...rest, newItem("extra", { type: "badge" })], {
    as: noDelete, look: { shape: "none" }, files: [pictureFor("extra")],
  });
  assert.deepEqual([res.status, res.code, res.message], [403, 403, "You do not have access to this."]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("extra"), []);

  // the same admin may save when every stored item is listed
  assert.equal((await save([first, ...rest], { as: noDelete })).status, 200);
});

test("with the delete right an unlisted item goes, and its picture with it", async () => {
  const items = await current();
  const added = await saved([...items, newItem("gone", { type: "badge" })], { files: [pictureFor("gone")] });
  const gone = mine(added.items).at(-1);
  assert.ok(onDisk(gone.icon));

  const data = await saved(items, { as: canDelete });
  assert.equal(data.items.find((i) => i.id === gone.id), undefined);
  assert.equal(onDisk(gone.icon), false);
  for (const item of mine(data.items)) assert.ok(!item.icon || onDisk(item.icon), item.name);
});

test("every save purges the social tag, a refused one does not", async (t) => {
  t.mock.method(console, "error", () => {});
  await sleep(200); // purges are not awaited: let the earlier ones land
  purged.length = 0;
  const items = await current();
  assert.equal((await save(items)).status, 200);
  for (let tries = 0; tries < 200 && !purged.length; tries++) await sleep(10);
  assert.deepEqual(purged, [["social"]]);

  assert.equal((await save(items, { version: 1_000_000 })).status, 409);
  await sleep(200);
  assert.equal(purged.length, 1);
});
