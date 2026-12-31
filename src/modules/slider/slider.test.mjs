import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import sliderRouter from "../../routes/api/slider.route.mjs";
import siteEventsRouter from "../../routes/api/site-events.route.mjs";
import { requireAdminForWrites } from "../../middlewares/auth/requireAdminForWrites.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { keepRows } from "../../utils/keepRows.mjs";

// Uses the local dev database and uploads/ folder. The settings are one real row and the slides may be the owner's:
// both are remembered and put back at the end, and every save here keeps the owner's slides in its list.
// This is the only test file that writes to these two tables.
const uploads = path.resolve("uploads");
const stamp = Date.now();
const prefix = `slider-test-${stamp}`;
const NOBODY = 2147483647;
const STALE = "Someone else changed this meanwhile. Reload the page to see the newest version.";

// Slides of a run that was killed are not the owner's
await prisma.slider.deleteMany({ where: { image: { startsWith: "slider-test-" } } });
const putBack = await keepRows(
  "slider",
  async () => ({
    slides: await prisma.slider.findMany(),
    settings: await prisma.homeSlider.findUnique({ where: { id: 1 } }),
  }),
  async ({ slides, settings }) => {
    for (const row of slides) await prisma.slider.upsert({ where: { id: row.id }, update: row, create: row });
    await prisma.homeSlider.update({ where: { id: 1 }, data: settings });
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
app.use("/api/sliders", requireAdminForWrites, sliderRouter);
app.use("/api/site-events", siteEventsRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
process.env.FRONTEND_REVALIDATE_URL = `${origin}/revalidate`;
process.env.REVALIDATION_SECRET = "test";

const made = new Set(); // ids of this file's slides

test.after(async () => {
  server.close();
  await prisma.slider.deleteMany({ where: { OR: [{ id: { in: [...made] } }, { image: { startsWith: prefix } }] } });
  await putBack();
  await prisma.homeSlider.deleteMany({ where: { id: 2 } });
  await prisma.dayCount.deleteMany({ where: { kind: "slide", name: { in: [...made].map(String) } } });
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
  const res = await fetch(`${origin}/api/sliders${route}`, {
    method,
    headers: { ...(as && { Cookie: as }), ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(body) : body,
  });
  return { ...(await res.json()), status: res.status };
}
const all = async () => (await send("GET", "/all")).data;
const home = async () => (await send("GET", "/home", undefined, "")).data;
const plainList = async () => (await send("GET", "", undefined, "")).data;

function form(data, files = []) {
  const body = new FormData();
  if (data !== undefined) body.append("data", typeof data === "string" ? data : JSON.stringify(data));
  for (const [field, name, type = "image/png"] of files) body.append(field, new Blob(["x"], { type }), `${prefix}-${name}`);
  return body;
}

const BLANK = {
  title: [], button_text: "", button_link: "", button_color: "green", place: "low",
  focus_x: 50, focus_y: 50, is_shown: true, first_day: null, last_day: null,
};
// A stored slide the way the panel sends it back
const asSent = (slide, fields) => ({
  ...Object.fromEntries(Object.keys(BLANK).map((key) => [key, slide[key]])),
  id: slide.id,
  key: `s-${slide.id}`,
  ...fields,
});
const newSlide = (key, fields) => ({ ...BLANK, id: null, key, ...fields });
const pictureFor = (key, name = `${key}.png`, type) => [`image-${key}`, name, type];
const line = (t) => [[{ t }]];
const dayFromNow = (days) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

const owners = (await all()).slides.map((slide) => asSent(slide));
const isOwners = (slide) => owners.some((o) => o.id === slide.id);
const mine = (slides) => slides.filter((slide) => !isOwners(slide));
const names = (slides) => mine(slides).map((slide) => slide.name);
const find = async (id) => (await all()).slides.find((slide) => slide.id === id);
const stored = () =>
  Promise.all([prisma.homeSlider.findUnique({ where: { id: 1 } }), prisma.slider.findMany({ orderBy: { id: "asc" } })]);
const onDisk = (name) => fs.existsSync(path.join(uploads, name));
const onDiskFor = (name) => fs.readdirSync(uploads).filter((f) => f.startsWith(`${prefix}-${name}`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The body of a save: this file's slides first, the owner's after them, so no save ever drops one
async function saveForm(slides, { settings, version, files } = {}) {
  const current = await all();
  const added = current.slides.some((slide) => !isOwners(slide) && !slide.image.startsWith("slider-test-"));
  assert.ok(!added, "a slide was added in the panel meanwhile; this save would delete it");
  return form(
    { version: version ?? current.version, settings: { ...current.settings, ...settings }, slides: [...slides, ...owners] },
    files,
  );
}
async function save(slides, { as, ...options } = {}) {
  const res = await send("PUT", "", await saveForm(slides, options), as);
  for (const slide of mine(res.data?.slides ?? [])) made.add(slide.id);
  return res;
}
const saved = async (slides, options) => {
  const res = await save(slides, options);
  assert.equal(res.status, 200, res.message);
  return res.data;
};
// This file's stored slides, as they would be sent back unchanged
const current = async () => mine((await all()).slides).map((slide) => asSent(slide));

test("saves, switches and the full list need an admin with the content area", async () => {
  for (const [method, route, body] of [
    ["GET", "/all"],
    ["PUT", "", form({}, [pictureFor("anon")])],
    ["PUT", "/on", { is_on: false }],
  ]) {
    assert.equal((await send(method, route, body, "")).status, 401, `${method} ${route}`);
  }
  assert.equal((await send("GET", "/all", undefined, catalogOnly)).status, 403);
  assert.deepEqual(onDiskFor("anon"), []);
  assert.equal((await send("GET", "/home", undefined, "")).status, 200);
});

test("a row as the migration leaves it looks as before, and the columns have the contract's defaults", async () => {
  const image = `${prefix}-old.png`;
  const row = await prisma.slider.create({
    data: { name: `${prefix} Old`, image, logo: "", short_description: "its own text" },
  });
  made.add(row.id);
  assert.deepEqual(
    [row.place, row.button_color, row.button_text, row.button_link, row.focus_x, row.focus_y, row.is_shown, row.position, row.first_day, row.last_day],
    ["low", "green", "", "", 50, 50, true, 0, null, null],
  );
  // what the migration adds to the slides that were there already
  await prisma.slider.update({ where: { id: row.id }, data: { place: "middle", position: row.id } });

  const { settings, slides } = await all();
  assert.deepEqual(slides.find((s) => s.id === row.id), {
    id: row.id, name: `${prefix} Old`, image, logo: "", title: line(`${prefix} Old`), button_text: "", button_link: "",
    button_color: "green", place: "middle", focus_x: 50, focus_y: 50, short_description: settings.text,
    is_shown: true, first_day: null, last_day: null, clicks: 0,
  });

  const defaults = await prisma.homeSlider.create({ data: { id: 2, text: "" } });
  assert.deepEqual(defaults, { id: 2, is_on: true, version: 1, text: "", movement: "slide", seconds: 6, arrows: false, shade: "medium" });
  await prisma.slider.delete({ where: { id: row.id } });
});

test("a save stores the settings and every value, and answers like the full list", async () => {
  await prisma.homeSlider.update({ where: { id: 1 }, data: { is_on: true } });
  const before = await all();
  const settings = { movement: "fade", seconds: 15, arrows: true, shade: "strong", text: `  ${prefix} text  ` };
  const data = await saved(
    [
      newSlide("a", {
        title: [[{ t: "Dining ", c: "gold", b: true }, { t: "room", i: true, a: "javascript:x" }]],
        button_text: "  See the models ", button_link: " /all-assets ", button_color: "white", place: "middle",
        focus_x: 0, focus_y: 100, first_day: dayFromNow(0), last_day: dayFromNow(0),
        image: "sneaky.png", name: "sneaky", position: 99, short_description: "sneaky", clicks: 7,
      }),
      newSlide("b"),
    ],
    { settings, files: [pictureFor("a"), ["logo-a", "a-logo.webp", "image/webp"], pictureFor("b")] },
  );

  assert.equal(data.version, before.version + 1);
  assert.equal(data.is_on, true);
  assert.deepEqual(data.settings, { ...settings, text: `${prefix} text` });
  const [a, b] = data.slides;
  assert.ok(a.image.startsWith(`${prefix}-a-`) && onDisk(a.image));
  assert.ok(a.logo.startsWith(`${prefix}-a-logo-`) && onDisk(a.logo));
  assert.deepEqual(a, {
    id: a.id, name: "Dining room", image: a.image, logo: a.logo,
    title: [[{ t: "Dining ", c: "gold" }, { t: "room", i: true }]],
    button_text: "See the models", button_link: "/all-assets", button_color: "white", place: "middle",
    focus_x: 0, focus_y: 100, short_description: `${prefix} text`,
    is_shown: true, first_day: dayFromNow(0), last_day: dayFromNow(0), clicks: 0,
  });
  assert.deepEqual([b.name, b.title, b.logo], ["", [], ""]);
  assert.deepEqual(data, await all());

  const row = await prisma.slider.findUnique({ where: { id: a.id } });
  assert.deepEqual([row.position, row.short_description], [0, ""]);

  const { is_shown, first_day, last_day, clicks, ...published } = a;
  const visitors = await home();
  assert.deepEqual(visitors.settings, data.settings);
  assert.deepEqual(visitors.slides[0], published);
});

test("the order of the list is the order on the website", async () => {
  const [a, b] = await current();
  const data = await saved([b, newSlide("c", { title: line("Third") }), a], { files: [pictureFor("c")] });
  const order = [b.id, mine(data.slides)[1].id, a.id];
  const ids = (slides) => mine(slides).map((s) => s.id);
  assert.deepEqual(ids(data.slides), order);
  assert.deepEqual(ids((await home()).slides), order);
  assert.deepEqual(ids(await plainList()), order);
});

test("only slides that are on go out, and with the slider off only the first of them", async () => {
  const kinds = [
    ["ended", { last_day: dayFromNow(-1) }],
    ["waiting", { first_day: dayFromNow(1) }],
    ["hidden", { is_shown: false }],
    ["first", { first_day: dayFromNow(-1), last_day: dayFromNow(0) }],
    ["second", {}],
  ];
  const data = await saved(
    kinds.map(([key, fields]) => newSlide(key, { title: line(key), ...fields })),
    { files: kinds.map(([key]) => pictureFor(key)), as: canDelete },
  );
  assert.deepEqual(names(data.slides), ["ended", "waiting", "hidden", "first", "second"]);
  assert.deepEqual(names((await home()).slides), ["first", "second"]);

  assert.equal((await send("PUT", "/on", { is_on: false })).status, 200);
  const off = await home();
  assert.deepEqual(off.slides.map((s) => s.name), ["first"]);
  // the plain list, for the website that is live now
  const list = await plainList();
  assert.deepEqual(list, off.slides);
  assert.deepEqual(
    [list[0].image, list[0].logo, list[0].short_description],
    [data.slides[3].image, "", data.settings.text],
  );
  const panel = await all();
  assert.deepEqual([panel.is_on, panel.version, names(panel.slides).length], [false, data.version, 5]);

  for (const is_on of [undefined, "true", 1]) assert.equal((await send("PUT", "/on", { is_on })).status, 400);
  assert.equal((await send("PUT", "/on", { is_on: true })).status, 200);
  assert.deepEqual(names((await home()).slides), ["first", "second"]);
});

test("an old version is refused with 409, and of two saves at once only one wins", async (t) => {
  t.mock.method(console, "error", () => {});
  const slides = await current();
  const { version } = await all();
  const before = await stored();

  const late = await save([...slides, newSlide("late")], { version: version - 1, settings: { seconds: 3 }, files: [pictureFor("late")] });
  assert.deepEqual([late.status, late.message], [409, STALE]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("late"), []);

  const bodies = [await saveForm(slides, { version, settings: { seconds: 4 } }), await saveForm(slides, { version, settings: { seconds: 5 } })];
  const both = await Promise.all(bodies.map((body) => send("PUT", "", body)));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await all()).version, version + 1);

  // a save that has to wait for another one to commit must find the newer version, not overwrite it
  const body = await saveForm(slides, { version: version + 1, settings: { seconds: 8 } });
  let waiting;
  await prisma.$transaction(async (tx) => {
    await tx.homeSlider.update({ where: { id: 1 }, data: { version: { increment: 1 } } });
    waiting = send("PUT", "", body);
    await sleep(300);
  });
  const res = await waiting;
  assert.deepEqual([res.status, res.message], [409, STALE]);
  assert.notEqual((await all()).settings.seconds, 8);
});

test("without the delete right a save that drops a slide changes nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  const [first, ...rest] = await current();
  const before = await stored();

  const res = await save([...rest, newSlide("extra")], { as: noDelete, settings: { seconds: 9, text: "changed" }, files: [pictureFor("extra")] });
  assert.equal(res.status, 403);
  assert.deepEqual([res.code, res.message], [403, "You do not have access to this."]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("extra"), []);

  // the same admin may save when every stored slide is listed
  assert.equal((await save([first, ...rest], { as: noDelete })).status, 200);
});

test("with the delete right an unlisted slide goes, and its pictures with it", async () => {
  const slides = await current();
  const added = await saved([...slides, newSlide("gone")], { files: [pictureFor("gone"), ["logo-gone", "gone-logo.png"]] });
  const gone = mine(added.slides).at(-1);
  assert.ok(onDisk(gone.image) && onDisk(gone.logo));

  const data = await saved(slides, { as: canDelete });
  assert.equal(data.slides.find((s) => s.id === gone.id), undefined);
  assert.deepEqual([onDisk(gone.image), onDisk(gone.logo)], [false, false]);
  for (const slide of mine(data.slides)) assert.ok(onDisk(slide.image), slide.image);
});

test("a replaced picture and a removed logo are deleted after the save", async () => {
  const [one, ...rest] = await current();
  const added = await saved([one, ...rest], { files: [["logo-" + one.key, "logo-one.png"]] });
  const old = added.slides[0];
  assert.ok(onDisk(old.image) && onDisk(old.logo));

  const data = await saved([{ ...one, remove_logo: true }, ...rest], {
    files: [pictureFor(one.key, "new.jpg", "image/jpeg"), ["stray", "stray.png"], ["image-nobody", "nobody.png"]],
  });
  const now = data.slides[0];
  assert.equal(now.id, old.id);
  assert.notEqual(now.image, old.image);
  assert.equal(now.logo, "");
  assert.ok(onDisk(now.image));
  assert.deepEqual([onDisk(old.image), onDisk(old.logo)], [false, false]);
  assert.deepEqual([...onDiskFor("stray"), ...onDiskFor("nobody")], []);

  // a new logo wins over remove_logo, and a picture that is not replaced stays
  const again = await saved([{ ...one, remove_logo: true }, ...rest], { files: [["logo-" + one.key, "logo-two.png"]] });
  assert.ok(again.slides[0].logo.startsWith(`${prefix}-logo-two-`));
  assert.equal(again.slides[0].image, now.image);
});

test("a refused save leaves no file and no change", async (t) => {
  t.mock.method(console, "error", () => {});
  const slides = await current();
  const [one, ...rest] = slides;
  const before = await stored();
  const LINK = "Start with / for your own page, or https:// for another website";
  const unreadable = "The request could not be read.";
  const kept = ["refused.png", "refused-logo.png"];
  const files = [["image-bad", kept[0]], ["logo-bad", kept[1]]];

  // one changed slide, plus a new one whose uploads must not stay
  const refused = async (change, message, options = {}) => {
    const res = await save([{ ...one, ...change }, ...rest, newSlide("bad")], { settings: { seconds: 12 }, files, ...options });
    assert.equal(res.status, 400, `${JSON.stringify(change)} ${res.message}`);
    if (message) assert.equal(res.message, message, JSON.stringify(change));
  };

  for (const button_link of ["javascript:alert(1)", "//evil.com", "/\\evil.com", "\\\\evil.com", "http://example.com"]) {
    await refused({ button_text: "Go", button_link }, LINK);
  }
  await refused({ title: [[{ t: "x".repeat(121) }]] }, "The title is too long (at most 120 characters).");
  await refused({ title: "<p>x</p>" }, "The value for title is not allowed.");
  await refused({ button_text: "Go", button_link: "" }, "Add the page this button opens");
  await refused({ button_text: "", button_link: "/x" }, "Add a text for the button, or remove the link");
  await refused({ button_text: "x".repeat(41), button_link: "/x" });
  await refused({ first_day: "2027-01-02", last_day: "2027-01-01" }, "The last day is before the first day");
  for (const change of [
    { first_day: "2027-02-30" }, { last_day: "tomorrow" }, { button_color: "red" }, { place: "top" },
    { focus_x: 101 }, { focus_y: -1 }, { focus_x: 1.5 }, { is_shown: "true" }, { button_link: null },
  ]) {
    await refused(change);
  }
  await refused({ id: NOBODY }, "One of the slides no longer exists.");
  await refused({ id: String(one.id) });
  await refused({ key: "Not Allowed" }, unreadable);
  await refused({ key: "bad" }, unreadable); // the same key twice
  for (const settings of [
    { movement: "zoom" }, { seconds: 2 }, { seconds: 16 }, { seconds: "6" }, { arrows: 1 }, { shade: "m" }, { text: "x".repeat(501) },
  ]) {
    await refused({}, undefined, { settings });
  }
  await refused({}, undefined, { version: "1" });

  const { version, settings } = await all();
  const send400 = async (data, sentFiles, message) => {
    const res = await send("PUT", "", form(data, sentFiles));
    assert.equal(res.status, 400, `${res.status} ${res.message}`);
    if (message) assert.equal(res.message, message);
  };
  const full = (list) => ({ version, settings, slides: [...list, ...owners] });
  await send400(full([...slides, newSlide("bad")]), [], "Add a picture to every new slide.");
  await send400(full([...slides, newSlide("bad")]), [["logo-bad", kept[1]]], "Add a picture to every new slide.");
  for (const bad of [["image-bad", "refused.svg", "image/svg+xml"], ["image-bad", "refused.txt", "text/plain"], ["image-bad", "refused.html"]]) {
    await send400(full([...slides, newSlide("bad")]), [bad], "This file type is not supported.");
  }
  await send400(full(slides), [[`logo-${one.key}`, "refused.html"]], "This file type is not supported.");
  await send400(full([...slides, { ...one, key: "bad" }]), files, "A slide is listed twice.");
  const many = Array.from({ length: 31 - owners.length }, (_, i) => newSlide(`n${i}`));
  await send400(full(many), files, "The slider takes at most 30 photos.");
  for (const data of [undefined, "{", "null", "[]"]) await send400(data, files, unreadable);
  await send400({ version, slides: owners }, files, unreadable);
  await send400({ version, settings }, files, unreadable);
  await send400({ version, settings, slides: [null] }, files, unreadable);
  assert.equal((await send("PUT", "", { data: "{}" })).status, 400, "a body that is not a form");

  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("refused"), []);
});

test("a slide click is counted only for a slide that exists, and shows in the panel", async () => {
  const [one, two] = await current();
  const click = async (body) => {
    const res = await fetch(`${origin}/api/site-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": `${prefix}-click` },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 204);
  };
  const rows = () => prisma.dayCount.findMany({ where: { kind: "slide", name: { in: [...made, NOBODY, 0, -1].map(String) } } });

  for (const id of [undefined, NOBODY, 0, -1, 1.5, String(one.id), [one.id], 1e20]) await click({ type: "slide", id });
  assert.deepEqual(await rows(), []);
  await click({ type: "slide", id: one.id });
  await click({ type: "slide", id: one.id });
  assert.deepEqual((await rows()).map((r) => [r.name, r.count]), [[String(one.id), 2]]);
  assert.deepEqual([(await find(one.id)).clicks, (await find(two.id)).clicks], [2, 0]);
  assert.equal("clicks" in (await home()).slides[0], false);
});

test("every save and switch purges the sliders tag, a refused one does not", async (t) => {
  t.mock.method(console, "error", () => {});
  await sleep(200); // purges are not awaited: let the earlier ones land
  purged.length = 0;
  const slides = await current();
  const writes = [
    () => save(slides),
    () => send("PUT", "/on", { is_on: false }),
    () => send("PUT", "/on", { is_on: true }),
  ];
  for (const [i, write] of writes.entries()) {
    assert.equal((await write()).status, 200);
    for (let tries = 0; tries < 200 && purged.length <= i; tries++) await sleep(10);
    assert.equal(purged.length, i + 1, `write ${i}`);
  }
  assert.deepEqual(purged, writes.map(() => ["sliders"]));

  await save(slides, { version: 1_000_000 });
  await send("PUT", "/on", { is_on: "no" });
  await sleep(200);
  assert.equal(purged.length, writes.length);
});
