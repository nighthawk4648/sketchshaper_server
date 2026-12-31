import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import popupRouter from "../../routes/api/popup.route.mjs";
import siteEventsRouter from "../../routes/api/site-events.route.mjs";
import { requireAdminForWrites } from "../../middlewares/auth/requireAdminForWrites.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { keepRows } from "../../utils/keepRows.mjs";

// Uses the local dev database and uploads/ folder. The pop-up is one real row, remembered and put back at the end;
// this is the only test file that writes to it. It works in a round of its own, so its counts never mix with real ones.
const uploads = path.resolve("uploads");
const stamp = Date.now();
const prefix = `popup-test-${stamp}`;
const ROUND = 1_000_000_000 + (stamp % 1_000_000);
const SEEDED = "/assets/promo/new-year.webp";
const STALE = "Someone else changed this meanwhile. Reload the page to see the newest version.";

const VALUES = {
  alt: "",
  small_line: "New year offer",
  title: [[{ t: "50% off", c: "gold" }, { t: " every plan" }]],
  text: [[{ t: "Get every PRO model for " }, { t: "$5", s: true }, { t: " " }, { t: "$2.50", b: true }]],
  button_text: "See the plans",
  button_link: "/pricing",
  layout: "top",
  size: "medium",
  place: "middle",
  colors: "green",
  own_bg: "#15201a",
  own_text: "#eef3e6",
  own_button: "#4fdb86",
  audience: "free",
  often: "once",
  days: 3,
  pages: "all",
  delay: 4,
  first_day: null,
  last_day: null,
};

const putBack = await keepRows(
  "popup",
  () => prisma.popup.findUnique({ where: { id: 1 } }),
  (row) => prisma.popup.update({ where: { id: 1 }, data: row }),
);
const roundNames = [-1, 0, 1, 2].flatMap((n) => ["shown", "clicked", "closed"].map((what) => `${ROUND + n}:${what}`));

const app = express();
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.use("/api/popup", requireAdminForWrites, popupRouter);
app.use("/api/site-events", siteEventsRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;

test.after(async () => {
  server.close();
  await putBack();
  await prisma.popup.deleteMany({ where: { id: 2 } });
  await prisma.dayCount.deleteMany({ where: { kind: "popup", name: { in: roundNames } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  for (const f of fs.readdirSync(uploads)) if (f.startsWith(prefix)) fs.rmSync(path.join(uploads, f));
  await prisma.$disconnect();
});

// A known start that no save here can remove a real file from
await prisma.popup.update({
  where: { id: 1 },
  data: { ...VALUES, title: JSON.stringify(VALUES.title), text: JSON.stringify(VALUES.text), image: SEEDED, is_on: true, round: ROUND },
});

const signIn = async (name, access) => {
  const user = await prisma.user.create({ data: { email: `${prefix}-${name}@example.test`, password: "x", ...access } });
  const { token } = await createSession({ kind: "admin", adminId: user.id, ttlMs: 10 * 60_000 }, { ip: "127.0.0.1", get: () => "test" });
  return `${ADMIN_COOKIE}=${token}`;
};
const cookie = await signIn("full", { full_access: true });
const catalogOnly = await signIn("catalog", { areas: "catalog" });

// `body` is sent as JSON unless it is a form; `as` = "" means not signed in
async function send(method, route, body, as = cookie) {
  const json = body !== undefined && !(body instanceof FormData);
  const res = await fetch(`${origin}/api/popup${route}`, {
    method,
    headers: { ...(as && { Cookie: as }), ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(body) : body,
  });
  return { ...(await res.json()), status: res.status };
}
const edit = async () => (await send("GET", "/edit")).data;
const shown = async () => {
  const res = await send("GET", "", undefined, "");
  assert.equal(res.status, 200);
  assert.ok("data" in res, "null means no pop-up, so the key is always there");
  return res.data;
};

function form(data, files = []) {
  const body = new FormData();
  if (data !== undefined) body.append("data", typeof data === "string" ? data : JSON.stringify(data));
  for (const [field, name, type = "image/png"] of files) body.append(field, new Blob(["x"], { type }), `${prefix}-${name}`);
  return body;
}
const picture = (name, type) => ["image", name, type];
const saveForm = async (fields = {}, files = [], version) =>
  form({ version: version ?? (await edit()).version, ...VALUES, ...fields }, files);
const save = async (fields, files, version) => send("PUT", "", await saveForm(fields, files, version));
const saved = async (fields, files) => {
  const res = await save(fields, files);
  assert.equal(res.status, 200, res.message);
  return res.data;
};
const stored = () => prisma.popup.findUnique({ where: { id: 1 } });
const onDisk = (name) => fs.existsSync(path.join(uploads, name));
const onDiskFor = (name) => fs.readdirSync(uploads).filter((f) => f.startsWith(`${prefix}-${name}`));
const dayFromNow = (days) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);

test("saves, switches, showing again and the edit view need an admin with the content area", async () => {
  const before = await stored();
  for (const [method, route, body] of [
    ["GET", "/edit"],
    ["PUT", "", form({}, [picture("anon.png")])],
    ["PUT", "/on", { is_on: false }],
    ["POST", "/again"],
  ]) {
    assert.equal((await send(method, route, body, "")).status, 401, `${method} ${route}`);
  }
  assert.equal((await send("GET", "/edit", undefined, catalogOnly)).status, 403);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("anon"), []);
});

test("the columns have the contract's defaults", async () => {
  const { id, title, text, ...defaults } = await prisma.popup.create({ data: { id: 2, title: "[]", text: "[]" } });
  assert.deepEqual(defaults, {
    is_on: true, round: 1, version: 1, image: "", alt: "", small_line: "", button_text: "", button_link: "",
    layout: "top", size: "medium", place: "middle", colors: "green", own_bg: "#15201a", own_text: "#eef3e6",
    own_button: "#4fdb86", audience: "free", often: "once", days: 3, pages: "all", delay: 4, first_day: null, last_day: null,
  });
});

test("the edit view has everything; visitors get the round and the values without the days", async () => {
  const data = await edit();
  assert.deepEqual(data, {
    version: (await prisma.popup.findUnique({ where: { id: 1 } })).version,
    is_on: true,
    round: ROUND,
    content: { image: SEEDED, ...VALUES },
    results: { shown: 0, clicked: 0, closed: 0 },
  });
  const { first_day, last_day, ...values } = data.content;
  assert.deepEqual(await shown(), { round: ROUND, ...values });
});

test("visitors get nothing while it is off, waiting or ended", async () => {
  assert.equal((await send("PUT", "/on", { is_on: false })).status, 200);
  assert.equal(await shown(), null);
  assert.equal((await edit()).is_on, false);
  for (const is_on of [undefined, "true", 1]) assert.equal((await send("PUT", "/on", { is_on })).status, 400);
  const { version } = await edit();
  assert.equal((await send("PUT", "/on", { is_on: true })).status, 200);
  assert.equal((await edit()).version, version, "a switch is not a save");

  await saved({ first_day: dayFromNow(1) });
  assert.equal(await shown(), null, "waiting");
  await saved({ first_day: null, last_day: dayFromNow(-1) });
  assert.equal(await shown(), null, "ended");
  const data = await saved({ first_day: dayFromNow(0), last_day: dayFromNow(0) });
  assert.deepEqual([data.content.first_day, data.content.last_day], [dayFromNow(0), dayFromNow(0)]);
  assert.equal((await shown()).round, ROUND);
});

test("a save stores every value and nothing else", async () => {
  const before = await edit();
  const values = {
    alt: "Half price", small_line: "Today", title: [[{ t: "New", i: true }]], text: [[{ t: "Read " }, { t: "this", a: "https://example.com/x" }]],
    button_text: "Go", button_link: "https://example.com", layout: "side", size: "large", place: "corner", colors: "own",
    own_bg: "#000000", own_text: "#ffffff", own_button: "#123abc", audience: "all", often: "days", days: 60, pages: "models",
    delay: 0, first_day: "2027-01-01", last_day: "2099-12-31",
  };
  const data = await saved({
    ...values,
    alt: "  Half price  ",
    title: [[{ t: "New", i: true, b: true, a: "/x" }]],
    round: 7, is_on: false, id: 9, image: "sneaky.png", results: { shown: 100 },
  });
  assert.deepEqual(data, { ...before, version: before.version + 1, content: { image: SEEDED, ...values } });
  assert.deepEqual(data, await edit());
});

test("only an upload or remove_image changes the picture, and the old file is deleted", async () => {
  const first = (await saved({}, [picture("one.png")])).content.image;
  assert.ok(first.startsWith(`${prefix}-one-`) && onDisk(first));
  assert.equal((await shown()).image, first);

  // text never sets it, and a file in another field is not kept
  const same = await saved({ image: "sneaky.png" }, [["logo", "stray.png"]]);
  assert.equal(same.content.image, first);
  assert.deepEqual(onDiskFor("stray"), []);

  const second = (await saved({ remove_image: true }, [picture("two.webp", "image/webp")])).content.image;
  assert.ok(second.startsWith(`${prefix}-two-`) && onDisk(second), "an upload wins over remove_image");
  assert.equal(onDisk(first), false);

  assert.equal((await saved({ remove_image: true })).content.image, "");
  assert.equal(onDisk(second), false);

  // the website's own picture is replaced like any other, without touching a file
  await prisma.popup.update({ where: { id: 1 }, data: { image: SEEDED } });
  const third = (await saved({}, [picture("three.gif", "image/gif")])).content.image;
  assert.ok(onDisk(third));
});

test("an old version is refused with 409, and of two saves at once only one wins", async (t) => {
  t.mock.method(console, "error", () => {});
  const { version } = await edit();
  const before = await stored();

  const late = await save({ alt: "late" }, [picture("late.png")], version - 1);
  assert.deepEqual([late.status, late.message], [409, STALE]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("late"), []);

  const bodies = [await saveForm({ alt: "a" }, [], version), await saveForm({ alt: "b" }, [], version)];
  const both = await Promise.all(bodies.map((body) => send("PUT", "", body)));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await edit()).version, version + 1);

  // a save that has to wait for another one to commit must find the newer version, not overwrite it
  const body = await saveForm({ alt: "waited" }, [picture("waited.png")], version + 1);
  let waiting;
  await prisma.$transaction(async (tx) => {
    await tx.popup.update({ where: { id: 1 }, data: { version: { increment: 1 } } });
    waiting = send("PUT", "", body);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  const res = await waiting;
  assert.deepEqual([res.status, res.message], [409, STALE]);
  assert.notEqual((await edit()).content.alt, "waited");
  assert.deepEqual(onDiskFor("waited"), []);
});

test("a refused save leaves no file and no change", async (t) => {
  t.mock.method(console, "error", () => {});
  const before = await stored();
  const LINK = "Start with / for your own page, or https:// for another website";
  const refused = async (fields, message, files = [picture("refused.png")]) => {
    const res = await save(fields, files);
    assert.equal(res.status, 400, `${JSON.stringify(fields)} ${res.message}`);
    if (message) assert.equal(res.message, message, JSON.stringify(fields));
  };

  for (const link of ["javascript:alert(1)", "//evil.com", "/\\evil.com", "\\\\evil.com", "https://localhost"]) {
    await refused({ button_link: link }, LINK);
    await refused({ text: [[{ t: "x", a: link }]] }, LINK);
    await refused({ layout: "only", button_link: link }, LINK);
  }
  await refused({ title: [] }, "The pop-up needs a title");
  await refused({ title: [[{ t: "   " }]], layout: "side" }, "The pop-up needs a title");
  await refused({ button_link: "" }, "Add the page this button opens");
  await refused({ button_text: " " }, "Add a text for the button, or remove the link");
  await refused({ layout: "only", remove_image: true }, "Add a picture first", []);
  await refused({ first_day: "2027-01-02", last_day: "2027-01-01" }, "The last day is before the first day");
  await refused({ title: [[{ t: "x".repeat(121) }]] });
  await refused({ title: [[{ t: "a" }], [{ t: "b" }]] });
  await refused({ text: [[{ t: "x".repeat(601) }]] });
  for (const fields of [
    { alt: "x".repeat(192) }, { small_line: "x".repeat(81) }, { button_text: "x".repeat(41) }, { layout: "left" },
    { size: "m" }, { place: "top" }, { colors: "red" }, { own_bg: "#FFFFFF" }, { own_text: "white" }, { own_button: "" },
    { audience: "pro" }, { often: "always" }, { days: 1 }, { days: 61 }, { pages: "none" }, { delay: -1 }, { delay: 61 },
    { delay: "4" }, { first_day: "2027-13-01" }, { last_day: "" },
  ]) {
    await refused(fields);
  }
  await refused({ version: "1" });
  for (const file of [picture("refused.svg", "image/svg+xml"), picture("refused.txt", "text/plain"), picture("refused.html")]) {
    await refused({}, "This file type is not supported.", [file]);
  }
  for (const data of [undefined, "{", "null", "[]"]) {
    const res = await send("PUT", "", form(data, [picture("refused.png")]));
    assert.deepEqual([res.status, res.message], [400, "The request could not be read."], String(data));
  }
  assert.equal((await send("PUT", "", { data: "{}" })).status, 400, "a body that is not a form");

  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("refused"), []);
});

test("with only a picture, the title and the button text are not needed", async () => {
  const data = await saved({ layout: "only", title: [], text: [], button_text: "", button_link: "" });
  assert.equal(data.content.layout, "only");
  assert.equal((await saved({ layout: "only", button_text: "", button_link: "/pricing" })).content.button_link, "/pricing");
  assert.equal((await saved({ layout: "only", button_text: "Kept", button_link: "" })).content.button_text, "Kept");
});

test("counts are kept for the round on show, and showing again starts them at 0", async () => {
  const count = async (body) => {
    const res = await fetch(`${origin}/api/site-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": `${prefix}-count` },
      body: JSON.stringify({ type: "popup", ...body }),
    });
    assert.equal(res.status, 204);
  };

  for (const body of [
    { what: "shown", round: ROUND - 1 }, { what: "shown", round: ROUND + 1 }, { what: "shown", round: String(ROUND) },
    { what: "shown" }, { what: "opened", round: ROUND }, { what: ["shown"], round: ROUND }, { round: ROUND },
  ]) {
    await count(body);
  }
  assert.equal(await prisma.dayCount.count({ where: { kind: "popup", name: { in: roundNames } } }), 0);

  for (const what of ["shown", "shown", "clicked", "closed"]) await count({ what, round: ROUND });
  assert.deepEqual((await edit()).results, { shown: 2, clicked: 1, closed: 1 });

  const before = await edit();
  const res = await send("POST", "/again");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { ...before, round: ROUND + 1, results: { shown: 0, clicked: 0, closed: 0 } });
  assert.equal((await shown()).round, ROUND + 1);

  await count({ what: "shown", round: ROUND });
  await count({ what: "closed", round: ROUND + 1 });
  assert.deepEqual((await edit()).results, { shown: 0, clicked: 0, closed: 1 });
});
