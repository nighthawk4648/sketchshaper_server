import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import express from "express";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import supportedByRouter from "../../routes/api/supported.by.route.mjs";
import { adminWrites } from "../../middlewares/auth/requireAdminForWrites.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { keepRows } from "../../utils/keepRows.mjs";

// Uses the local dev database and uploads/ folder. The section is one real row and the logos may be the owner's:
// both are remembered and put back at the end, and every save here keeps the owner's logos in its list.
// This is the only test file that writes to these two tables.
const uploads = path.resolve("uploads");
const stamp = Date.now();
const prefix = `supported-test-${stamp}`;
const NOBODY = 2147483647;
const STALE = "Someone else changed this meanwhile. Reload the page to see the newest version.";
const URL_ERROR = "Paste the whole link, starting with https://";
const LINK_ERROR = "Start with / for your own page, or https:// for another website";

// Logos of a run that was killed are not the owner's
await prisma.supportedLogo.deleteMany({ where: { name: { startsWith: "supported-test-" } } });
const putBack = await keepRows(
  "supported-by",
  async () => ({
    logos: await prisma.supportedLogo.findMany(),
    section: await prisma.supportedSection.findUnique({ where: { id: 1 } }),
  }),
  async ({ logos, section }) => {
    for (const row of logos) await prisma.supportedLogo.upsert({ where: { id: row.id }, update: row, create: row });
    await prisma.supportedSection.update({ where: { id: 1 }, data: section });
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
app.use("/api/supportedBy", adminWrites("content"), supportedByRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
process.env.FRONTEND_REVALIDATE_URL = `${origin}/revalidate`;
process.env.REVALIDATION_SECRET = "test";

test.after(async () => {
  server.close();
  await prisma.supportedLogo.deleteMany({ where: { name: { startsWith: prefix } } });
  await putBack();
  await prisma.supportedSection.deleteMany({ where: { id: 2 } });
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
  const res = await fetch(`${origin}/api/supportedBy${route}`, {
    method,
    headers: { ...(as && { Cookie: as }), ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(body) : body,
  });
  const answer = res.headers.get("content-type")?.includes("json") ? await res.json() : {};
  return { ...answer, status: res.status };
}
const edit = async () => (await send("GET", "/edit")).data;
const site = async () => (await send("GET", "/site", undefined, "")).data;
const oldList = async () => (await send("GET", "", undefined, "")).data;

const png = (width = 60, height = 30, alpha = 1) =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 30, b: 30, alpha } } }).png().toBuffer();
const small = await png();
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>`;

function form(data, files = []) {
  const body = new FormData();
  if (data !== undefined) body.append("data", typeof data === "string" ? data : JSON.stringify(data));
  for (const [field, name, content = small, type = "image/png"] of files) {
    body.append(field, new Blob([content], { type }), `${prefix}-${name}`);
  }
  return body;
}
const pictureFor = (key, name = `${key}.png`, content, type) => [`image-${key}`, name, content, type];
const svgFor = (key) => pictureFor(key, `${key}.svg`, SVG, "image/svg+xml");

const LOOK = {
  layout: "still", speed: "normal", card: "dark", size: "medium", colour: "own", align: "center", cols: 5, phone: 3,
  ticks: true, glow: true,
};
const SECTION = { title: "", text: "", button_on: false, button_text: "Become a supporter", button_link: "/contact" };
const BLANK = { name: "", url: "", is_shown: true, zoom: 100, back: "same", last_day: null };
// A stored logo the way the panel sends it back
const asSent = (logo, fields) => ({
  ...Object.fromEntries(Object.keys(BLANK).map((key) => [key, logo[key]])),
  id: logo.id,
  key: `l-${logo.id}`,
  ...fields,
});
const newLogo = (key, fields) => ({ ...BLANK, name: `${prefix} ${key}`, id: null, key, ...fields });

const owners = (await edit()).logos.map((logo) => asSent(logo));
const isOwners = (logo) => owners.some((o) => o.id === logo.id);
const mine = (logos) => logos.filter((logo) => !isOwners(logo));
const ids = (logos) => mine(logos).map((logo) => logo.id);
const stored = () =>
  Promise.all([
    prisma.supportedSection.findUnique({ where: { id: 1 } }),
    prisma.supportedLogo.findMany({ orderBy: { id: "asc" } }),
  ]);
const onDisk = (name) => fs.existsSync(path.join(uploads, name));
const onDiskFor = (name) => fs.readdirSync(uploads).filter((f) => f.startsWith(`${prefix}-${name}`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const dayFromNow = (days) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

// The body of a save: this file's logos first, the owner's after them, so no save ever drops one
async function saveForm(logos, { section, look, version, files, hideOwners } = {}) {
  const current = await edit();
  const added = current.logos.some((logo) => !isOwners(logo) && !logo.name.startsWith("supported-test-"));
  assert.ok(!added, "a logo was added in the panel meanwhile; this save would delete it");
  const theirs = hideOwners ? owners.map((logo) => ({ ...logo, is_shown: false })) : owners;
  return form(
    { version: version ?? current.version, ...SECTION, ...section, look: { ...LOOK, ...look }, logos: [...logos, ...theirs] },
    files,
  );
}
const save = async (logos, { as, ...options } = {}) => send("PUT", "", await saveForm(logos, options), as);
const saved = async (logos, options) => {
  const res = await save(logos, options);
  assert.equal(res.status, 200, res.message);
  return res.data;
};
// This file's stored logos, as they would be sent back unchanged
const current = async () => mine((await edit()).logos).map((logo) => asSent(logo));

test("saving, the switch and the edit view need an admin with the content area; the old calls are gone", async () => {
  const before = await stored();
  for (const [method, route, body] of [["GET", "/edit"], ["PUT", "", form({}, [pictureFor("anon")])], ["PUT", "/on", { is_on: false }]]) {
    assert.equal((await send(method, route, body, "")).status, 401, `${method} ${route}`);
    assert.equal((await send(method, route, body, catalogOnly)).status, 403, `${method} ${route}`);
  }
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("anon"), []);
  for (const route of ["/site", ""]) assert.equal((await send("GET", route, undefined, "")).status, 200);
  for (const [method, route] of [["POST", ""], ["GET", "/pages"], ["GET", "/1"], ["PUT", "/1"], ["DELETE", "/1"]]) {
    assert.equal((await send(method, route)).status, 404, `${method} ${route}`);
  }
});

test("new rows get the contract's defaults", async () => {
  const section = await prisma.supportedSection.create({ data: { id: 2 } });
  assert.deepEqual(section, { id: 2, version: 1, is_on: true, ...SECTION, ...LOOK });
  const row = await prisma.supportedLogo.create({ data: { name: `${prefix} row`, image: "" } });
  assert.deepEqual(row, { ...BLANK, id: row.id, name: `${prefix} row`, image: "", order: 0 });
  await prisma.supportedLogo.delete({ where: { id: row.id } });
});

test("a save stores the words, the look and the logos, and all three reads give them", async () => {
  const before = await edit();
  const section = {
    title: "  Supported by  ", text: "First line\r\nsecond line", button_on: true, button_text: " Join ",
    button_link: "https://example.com/join",
  };
  const look = {
    layout: "moving", speed: "fast", card: "light", size: "large", colour: "grey", align: "left", cols: 4, phone: 2,
    ticks: false, glow: false,
  };
  const data = await saved(
    [
      newLogo("a", { url: "  https://example.com/a  ", zoom: 120, back: "none", image: "sneaky.png", order: 99 }),
      newLogo("b", { back: "light" }),
    ],
    { section, look, files: [pictureFor("a"), svgFor("b")] },
  );

  const words = { title: "Supported by", text: "First line second line", button_on: true, button_text: "Join", button_link: section.button_link };
  const [a, b] = data.logos;
  assert.ok(a.image.startsWith(`${prefix}-a-`) && a.image.endsWith(".webp") && onDisk(a.image), a.image);
  assert.ok(b.image.startsWith(`${prefix}-b-`) && b.image.endsWith(".svg") && onDisk(b.image), b.image);
  assert.deepEqual(onDiskFor("a"), [a.image], "the upload as it came is gone");
  const first = { id: a.id, name: a.name, url: "https://example.com/a", image: a.image, zoom: 120, back: "none" };
  const second = { id: b.id, name: b.name, url: "", image: b.image, zoom: 100, back: "light" };
  assert.deepEqual(mine(data.logos), [first, second].map((logo) => ({ ...logo, is_shown: true, last_day: null })));
  assert.equal(data.version, before.version + 1);
  assert.deepEqual(data, { version: data.version, is_on: before.is_on, ...words, look, logos: data.logos });
  assert.deepEqual(data, await edit());

  await send("PUT", "/on", { is_on: true });
  const visitors = await site();
  assert.deepEqual(visitors, {
    is_on: true, title: words.title, text: words.text, button: { text: "Join", link: section.button_link }, look,
    logos: visitors.logos,
  });
  assert.deepEqual(mine(visitors.logos), [first, second]);
  const [entry, ...others] = await oldList();
  assert.deepEqual(others, []);
  assert.deepEqual(
    [entry.id, entry.title, entry.short_description, entry.imageOne, entry.imageTwo],
    [1, words.title, words.text, a.image, b.image],
  );

  // without the button, its text and link are still stored
  const off = await saved(await current(), { section: { button_text: "Join", button_link: "/about-us" } });
  assert.deepEqual([off.button_on, off.button_text, off.button_link], [false, "Join", "/about-us"]);
  assert.equal((await site()).button, null);
  const empty = await saved(await current(), { section: { button_text: "", button_link: "" } });
  assert.deepEqual([empty.button_text, empty.button_link], ["", ""]);
});

test("hidden and ended logos stay in the panel only, and the order of the list is the order on the website", async () => {
  const added = await saved(
    [
      ...(await current()),
      newLogo("ended", { last_day: dayFromNow(-1) }),
      newLogo("today", { last_day: dayFromNow(0) }),
      newLogo("hidden", { is_shown: false }),
    ],
    { files: ["ended", "today", "hidden"].map((key) => pictureFor(key)) },
  );
  const [a, b, ended, today, hidden] = mine(added.logos);
  assert.deepEqual([ended.last_day, today.last_day], [dayFromNow(-1), dayFromNow(0)]);

  const [sentA, sentB, sentEnded, sentToday, sentHidden] = await current();
  const data = await saved([sentToday, sentEnded, sentB, sentHidden, sentA]);
  assert.deepEqual(ids(data.logos), [today.id, ended.id, b.id, hidden.id, a.id]);
  assert.deepEqual(ids((await site()).logos), [today.id, b.id, a.id]);
  const [entry] = await oldList();
  assert.deepEqual([entry.imageOne, entry.imageTwo, entry.imageThree], [today.image, b.image, a.image]);
});

test("the old shape holds the first five logos, and is empty without one", async () => {
  await send("PUT", "/on", { is_on: true });
  const names = ["imageOne", "imageTwo", "imageThree", "imageFour", "imageFive"];
  const entry = (images) => [
    { id: 1, title: "T", short_description: "S", ...Object.fromEntries(names.map((name, i) => [name, images[i] ?? ""])) },
  ];
  const options = { section: { title: "T", text: "S" }, hideOwners: true };

  await saved([], options);
  assert.deepEqual(await oldList(), []);
  assert.deepEqual((await site()).logos, []);

  for (const count of [2, 7]) {
    const keys = Array.from({ length: count }, (_, i) => `old${count}-${i}`);
    const data = await saved(keys.map((key) => newLogo(key)), { ...options, files: keys.map((key) => pictureFor(key)) });
    assert.deepEqual(await oldList(), entry(mine(data.logos).map((logo) => logo.image)), `${count} logos`);
  }
});

test("the limits themselves are allowed, one more is not", async (t) => {
  t.mock.method(console, "error", () => {});
  const keys = Array.from({ length: 30 - owners.length }, (_, i) => `max-${i}`);
  const name = `${prefix} `.padEnd(80, "n");
  const url = `https://example.com/${"x".repeat(480)}`;
  const section = {
    title: "t".repeat(80), text: "x".repeat(190), button_on: true, button_text: "b".repeat(40), button_link: url,
  };
  const logos = keys.map((key) => newLogo(key));
  logos[0] = { ...logos[0], name, url, zoom: 50 };
  logos[1] = { ...logos[1], zoom: 150 };
  const data = await saved(logos, { section, look: { cols: 3, phone: 4 }, files: keys.map((key) => pictureFor(key)) });
  assert.equal(data.logos.length, 30);
  assert.deepEqual(
    [data.logos[0].name, data.logos[0].url, data.logos[0].zoom, data.logos[1].zoom, data.title, data.text, data.button_link],
    [name, url, 50, 150, section.title, section.text, url],
  );
  await saved(await current(), { look: { cols: 6, phone: 2 } });

  const res = await save([...(await current()), newLogo("over")], { files: [pictureFor("over")] });
  assert.deepEqual([res.status, res.message], [400, "The list takes at most 30 logos."]);
  assert.deepEqual(onDiskFor("over"), []);
  await saved([]);
});

test("a refused save says why and leaves no file and no change", async (t) => {
  t.mock.method(console, "error", () => {});
  const added = await saved([newLogo("kept")], { files: [pictureFor("kept")] });
  const items = await current();
  const before = await stored();
  const unreadable = "The request could not be read.";
  const files = [pictureFor("bad", "refused.png")];

  // the stored logo as it is, plus a new one whose upload must not stay
  const refused = async (change, message, options = {}) => {
    const res = await save([...items, newLogo("bad", change)], { files, ...options });
    assert.equal(res.status, 400, `${JSON.stringify([change, options.section])} ${res.message}`);
    if (message) assert.equal(res.message, message, JSON.stringify([change, options.section]));
  };

  const wrongLinks = ["javascript:alert(1)", "//example.com", "http://example.com", "example.com"];
  for (const url of [...wrongLinks, "/own-page", "https://localhost/x", `https://example.com/${"x".repeat(481)}`, null]) {
    await refused({ url }, URL_ERROR);
  }
  for (const name of ["", "  "]) await refused({ name }, "Add a name");
  await refused({ name: "x".repeat(81) }, "The name is too long (at most 80 characters).");
  for (const zoom of [49, 151, 100.5, "100", null]) await refused({ zoom }, "The value for zoom is not allowed.");
  for (const change of [{ is_shown: "true" }, { back: "red" }, { last_day: "2026-02-30" }, { last_day: "" }, { id: 0 }, { name: null }]) {
    await refused(change);
  }
  await refused({ id: NOBODY }, "One of the logos no longer exists.");
  await refused({ id: items[0].id }, "A logo is listed twice.");
  await refused({ key: "Not Allowed" }, unreadable);
  await refused({ key: items[0].key }, unreadable); // the same key twice

  const on = { button_on: true };
  await refused({}, "Add the text of the button", { section: { ...on, button_text: "  " } });
  for (const button_link of ["", ...wrongLinks]) await refused({}, LINK_ERROR, { section: { ...on, button_link } });
  for (const button_link of wrongLinks) await refused({}, LINK_ERROR, { section: { button_link } });
  await refused({}, "The title is too long (at most 80 characters).", { section: { title: "x".repeat(81) } });
  await refused({}, "The text is too long (at most 190 characters).", { section: { text: "x".repeat(191) } });
  await refused({}, "The button text is too long (at most 40 characters).", { section: { button_text: "x".repeat(41) } });
  await refused({}, undefined, { section: { button_on: "false" } });
  for (const look of [
    { layout: "spin" }, { speed: 3 }, { card: "same" }, { size: "huge" }, { colour: "red" }, { align: "right" },
    { cols: 2 }, { cols: 7 }, { phone: 1 }, { phone: 5 }, { cols: 4.5 }, { ticks: 1 }, { glow: "true" },
  ]) {
    await refused({}, undefined, { look });
  }
  await refused({}, undefined, { version: "1" });

  const send400 = async (data, sentFiles, message) => {
    const res = await send("PUT", "", form(data, sentFiles));
    assert.equal(res.status, 400, `${res.status} ${res.message}`);
    if (message) assert.equal(res.message, message);
  };
  const full = (list) => ({ version: added.version, ...SECTION, look: LOOK, logos: [...list, ...owners] });
  await send400(full([...items, newLogo("bad")]), [], "Add a picture");
  await send400(full([...items, newLogo("bad")]), [pictureFor("other", "refused.png")], "Add a picture");
  for (const data of [undefined, "{", "null", "[]"]) await send400(data, files, unreadable);
  await send400({ version: added.version, ...SECTION, logos: owners }, files, unreadable);
  await send400({ version: added.version, ...SECTION, look: LOOK }, files, unreadable);
  await send400(full([null]), files, unreadable);
  assert.equal((await send("PUT", "", { data: "{}" })).status, 400, "a body that is not a form");

  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("refused"), []);
  assert.deepEqual(onDiskFor("kept"), [added.logos[0].image]);
});

test("an old version is refused with 409, and of two saves at once only one wins", async (t) => {
  t.mock.method(console, "error", () => {});
  const items = await current();
  const { version } = await edit();
  const before = await stored();

  const late = await save([...items, newLogo("late")], { version: version - 1, files: [pictureFor("late")] });
  assert.deepEqual([late.status, late.message], [409, STALE]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("late"), []);

  const bodies = [await saveForm(items, { version, look: { size: "small" } }), await saveForm(items, { version, look: { size: "large" } })];
  const both = await Promise.all(bodies.map((body) => send("PUT", "", body)));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await edit()).version, version + 1);

  // a save that has to wait for another one to commit must find the newer version, not overwrite it
  const body = await saveForm(items, { version: version + 1, look: { card: "none" } });
  let waiting;
  await prisma.$transaction(async (tx) => {
    await tx.supportedSection.update({ where: { id: 1 }, data: { version: { increment: 1 } } });
    waiting = send("PUT", "", body);
    await sleep(300);
  });
  const res = await waiting;
  assert.deepEqual([res.status, res.message], [409, STALE]);
  assert.notEqual((await edit()).look.card, "none");
});

test("dropping a logo needs the delete right, and takes its picture along", async (t) => {
  t.mock.method(console, "error", () => {});
  const added = await saved([...(await current()), newLogo("gone")], { files: [pictureFor("gone")] });
  const gone = mine(added.logos).at(-1);
  const items = (await current()).slice(0, -1);
  const before = await stored();

  const res = await save([...items, newLogo("extra")], { as: noDelete, files: [pictureFor("extra")] });
  assert.deepEqual([res.status, res.code, res.message], [403, 403, "You do not have access to this."]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("extra"), []);
  assert.ok(onDisk(gone.image));

  // the same admin may save when every stored logo is listed
  assert.equal((await save(await current(), { as: noDelete })).status, 200);

  const data = await saved(items, { as: canDelete });
  assert.equal(data.logos.find((logo) => logo.id === gone.id), undefined);
  assert.equal(onDisk(gone.image), false);
  for (const logo of mine(data.logos)) assert.ok(onDisk(logo.image), logo.name);
});

test("a picture becomes a WebP of at most 800 x 480, upright and with its transparency", async () => {
  const upright = await sharp({ create: { width: 100, height: 200, channels: 3, background: "#ff0000" } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const sizes = [
    ["wide", await png(1600, 600, 0.5), "png", [800, 300]],
    ["tall", await png(500, 1000), "png", [240, 480]],
    ["tiny", await png(40, 20), "png", [40, 20]],
    ["turned", upright, "jpeg", [200, 100]],
  ];
  for (const type of ["webp", "avif", "gif"]) sizes.push([type, await sharp(await png(60, 30)).toFormat(type).toBuffer(), type, [60, 30]]);

  const data = await saved(sizes.map(([key]) => newLogo(key)), {
    files: sizes.map(([key, content, type]) => pictureFor(key, `${key}.${type}`, content, `image/${type}`)),
  });
  for (const [i, [key, , , size]] of sizes.entries()) {
    const { image } = mine(data.logos)[i];
    const meta = await sharp(path.join(uploads, image)).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ["webp", ...size], key);
    assert.deepEqual(onDiskFor(`${key}-`), [image], key);
  }
  const { data: pixels, info } = await sharp(path.join(uploads, mine(data.logos)[0].image)).raw().toBuffer({ resolveWithObject: true });
  assert.equal(info.channels, 4);
  assert.ok(Math.abs(pixels[3] - 128) < 5, `alpha ${pixels[3]}`);
  await saved([]);
});

test("a file that is not a picture is refused, and the pictures made before it do not stay", async (t) => {
  t.mock.method(console, "error", () => {});
  const before = await stored();
  const refused = async (message, ...upload) => {
    const res = await save([newLogo("good"), newLogo("bad")], { files: [pictureFor("good"), pictureFor("bad", ...upload)] });
    assert.deepEqual([res.status, res.message], [400, message], upload[0]);
    assert.deepEqual([...onDiskFor("good"), ...onDiskFor("refused")], []);
  };
  await refused("This file is not a picture", "refused.png", "just text");
  await refused("This file is not a picture", "refused.png", small.subarray(0, 40));
  await refused("This file is not a picture", "refused.png", SVG); // an SVG under another name
  await refused("This file is not a picture", "refused.svg", "just text", "image/svg+xml");
  await refused("This picture is too large", "refused.svg", `${SVG}${" ".repeat(1024 * 1024)}`, "image/svg+xml");
  await refused("This picture is too large", "refused.png", await png(10000, 6000));
  for (const [name, type] of [["refused.svg", "text/html"], ["refused.svg", "image/png"], ["refused.png", "image/svg+xml"], ["refused.txt", "text/plain"]]) {
    await refused("This file type is not supported.", name, SVG, type);
  }
  assert.deepEqual(await stored(), before);
});

test("an SVG is kept as it came; replaced files are removed and stray ones never stay", async () => {
  const added = await saved([newLogo("s")], { files: [svgFor("s")] });
  const [s] = mine(added.logos);
  assert.equal(fs.readFileSync(path.join(uploads, s.image), "utf8"), SVG);

  const same = await saved(await current(), { files: [pictureFor("nobody"), ["stray", "stray.png"]] });
  assert.equal(mine(same.logos)[0].image, s.image);
  assert.ok(onDisk(s.image));
  assert.deepEqual([...onDiskFor("stray"), ...onDiskFor("nobody")], []);

  const data = await saved(await current(), { files: [pictureFor(`l-${s.id}`, "new.png")] });
  const [now] = mine(data.logos);
  assert.ok(now.image.endsWith(".webp") && onDisk(now.image));
  assert.equal(onDisk(s.image), false);

  const back = await saved(await current(), { files: [svgFor(`l-${s.id}`)] });
  assert.ok(mine(back.logos)[0].image.endsWith(".svg"));
  assert.equal(onDisk(now.image), false);
});

test("a picture the server before this one still shows stays on the disk", async (t) => {
  const { logos } = await saved([newLogo("old")], { files: [pictureFor("old")] });
  const [{ image }] = mine(logos);
  const row = await prisma.supportedBy.create({
    data: { title: prefix, short_description: "x", imageOne: "", imageTwo: image, imageThree: "", imageFour: "", imageFive: "" },
  });
  t.after(() => prisma.supportedBy.delete({ where: { id: row.id } }));
  await saved([]);
  assert.ok(onDisk(image)); // removed with the other test files
});

test("the switch works at once, without a new version", async (t) => {
  t.mock.method(console, "error", () => {});
  await send("PUT", "/on", { is_on: true });
  await saved([newLogo("on")], { section: { title: "T" }, files: [pictureFor("on")] });
  const { version } = await edit();
  assert.ok((await oldList()).length);

  const off = await send("PUT", "/on", { is_on: false });
  assert.deepEqual([off.status, off.data], [200, { is_on: false }]);
  assert.deepEqual(await site(), { is_on: false });
  assert.deepEqual(await oldList(), []);
  const after = await edit();
  assert.deepEqual([after.is_on, after.version], [false, version]);

  // a save leaves the switch as it is
  assert.equal((await saved(await current())).is_on, false);

  for (const body of [{}, { is_on: "true" }]) assert.equal((await send("PUT", "/on", body)).status, 400);
  assert.equal((await edit()).is_on, false);
  assert.deepEqual((await send("PUT", "/on", { is_on: true })).data, { is_on: true });
  assert.equal((await site()).is_on, true);
});

test("a save and the switch purge the supportedby tag, a refused save does not", async (t) => {
  t.mock.method(console, "error", () => {});
  await sleep(200); // purges are not awaited: let the earlier ones land
  const land = async (count) => {
    for (let tries = 0; tries < 200 && purged.length < count; tries++) await sleep(10);
  };
  purged.length = 0;
  const items = await current();
  assert.equal((await save(items)).status, 200);
  await land(1);
  assert.equal((await send("PUT", "/on", { is_on: true })).status, 200);
  await land(2);
  assert.deepEqual(purged, [["supportedby"], ["supportedby"]]);

  assert.equal((await save(items, { version: 1_000_000 })).status, 409);
  await sleep(200);
  assert.equal(purged.length, 2);
});
