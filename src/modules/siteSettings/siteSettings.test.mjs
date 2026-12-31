import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import express from "express";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import generalRouter from "../../routes/api/general.route.mjs";
import { adminWrites } from "../../middlewares/auth/requireAdminForWrites.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { setSupportEmail, verifyEmail, welcomeEmail } from "../../utils/emailTemplates.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { keepRows } from "../../utils/keepRows.mjs";
import { loadSupportEmail } from "./siteSettings.service.mjs";

// Uses the local dev database and uploads/ folder. The settings are one real row, remembered and put back at the end;
// this is the only test file that writes to it.
const uploads = path.resolve("uploads");
const prefix = `site-test-${Date.now()}`;
const EMAIL = "support@sketchshaper.com";
const NUMBER = "+44 7700 900000";
const STALE = "Someone else changed this meanwhile. Reload the page to see the newest version.";
const LINK = "Start with / for your own page, or https:// for another website";

const BAR = {
  strong: "Sale:", text: "half price", link_text: "See plans", link: "/pricing", colors: "green",
  own_bg: "#162c1f", own_text: "#eef3e6", own_strong: "#e8c96a", who: "free", pro_text: "Thank you",
  can_close: false, show_days: false, first_day: null, last_day: null,
};
const CONTACT = { whatsapp_on: false, whatsapp: "", email: EMAIL };
const TEXTS = { footer: "Footer words", google: "Words for Google" };

const putBack = await keepRows(
  "site-settings",
  () => prisma.siteSettings.findUnique({ where: { id: 1 } }),
  (row) => prisma.siteSettings.update({ where: { id: 1 }, data: row }),
);

const purged = []; // the tags the website was asked to renew
const app = express();
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.post("/revalidate", (req, res) => (purged.push(req.body.tags), res.end()));
app.use("/api/general", adminWrites(), generalRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
process.env.FRONTEND_REVALIDATE_URL = `${origin}/revalidate`;
process.env.REVALIDATION_SECRET = "test";

const made = new Set(); // the pictures this run's saves made
test.after(async () => {
  server.close();
  await putBack();
  await prisma.siteSettings.deleteMany({ where: { id: 2 } });
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  for (const f of fs.readdirSync(uploads)) if (f.startsWith(prefix) || made.has(f)) fs.rmSync(path.join(uploads, f));
  setSupportEmail(EMAIL);
  await prisma.$disconnect();
});

// A known start that no save here can remove a real file from
await prisma.siteSettings.update({ where: { id: 1 }, data: { share_image: "", bar_on: true, bar_round: 5 } });

const signIn = async (name, access) => {
  const user = await prisma.user.create({ data: { email: `${prefix}-${name}@example.test`, password: "x", ...access } });
  const { token } = await createSession({ kind: "admin", adminId: user.id, ttlMs: 10 * 60_000 }, { ip: "127.0.0.1", get: () => "test" });
  return `${ADMIN_COOKIE}=${token}`;
};
const cookie = await signIn("settings", { areas: "settings" });
const contentOnly = await signIn("content", { areas: "content" });

// `body` is sent as JSON unless it is a form; `as` = "" means not signed in
async function send(method, route, body, as = cookie) {
  const json = body !== undefined && !(body instanceof FormData);
  const res = await fetch(`${origin}/api/general${route}`, {
    method,
    headers: { ...(as && { Cookie: as }), ...(json && { "Content-Type": "application/json" }) },
    body: json ? JSON.stringify(body) : body,
  });
  return { ...(await res.json()), status: res.status };
}
const edit = async () => (await send("GET", "/site/edit")).data;
const shown = async () => {
  const res = await send("GET", "/site", undefined, "");
  assert.equal(res.status, 200);
  return res.data;
};
const switchBar = async (is_on) => {
  const res = await send("PUT", "/site/bar", { is_on });
  assert.deepEqual([res.status, res.data], [200, { is_on }]);
};

function form(data, files = []) {
  const body = new FormData();
  if (data !== undefined) body.append("data", typeof data === "string" ? data : JSON.stringify(data));
  for (const [field, name, content = "x", type = "image/png"] of files) {
    body.append(field, new Blob([content], { type }), `${prefix}-${name}`);
  }
  return body;
}
const saveForm = async ({ bar, contact, texts, ...rest } = {}, files = [], version) =>
  form(
    {
      version: version ?? (await edit()).version,
      bar: { ...BAR, ...bar },
      contact: { ...CONTACT, ...contact },
      texts: { ...TEXTS, ...texts },
      ...rest,
    },
    files,
  );
const put = async (body) => {
  const res = await send("PUT", "/site", body);
  if (res.data?.share.image) made.add(res.data.share.image);
  return res;
};
const save = async (fields, files, version) => put(await saveForm(fields, files, version));
const saved = async (fields, files) => {
  const res = await save(fields, files);
  assert.equal(res.status, 200, res.message);
  return res.data;
};
const stored = () => prisma.siteSettings.findUnique({ where: { id: 1 } });
const onDisk = (name) => fs.existsSync(path.join(uploads, name));
const onDiskFor = (name) => fs.readdirSync(uploads).filter((f) => f.startsWith(`${prefix}-${name}`));
const shareFiles = () => fs.readdirSync(uploads).filter((f) => f.startsWith("share-picture-"));
const dayFromNow = (days) => new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
const png = (width = 500, height = 900, alpha = 0.5) =>
  sharp({ create: { width, height, channels: 4, background: { r: 200, g: 30, b: 30, alpha } } }).png().toBuffer();
const picture = async (name, ...size) => ["share_image", name, await png(...size)];

test("the edit view, saving and the switch need an admin with the settings area", async () => {
  const before = await stored();
  for (const [method, route, body] of [
    ["GET", "/site/edit"],
    ["PUT", "/site", form({}, [["share_image", "kept-out.png"]])],
    ["PUT", "/site/bar", { is_on: false }],
  ]) {
    assert.equal((await send(method, route, body, "")).status, 401, `${method} ${route}`);
    assert.equal((await send(method, route, body, contentOnly)).status, 403, `${method} ${route}`);
  }
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("kept-out"), []);
});

test("the columns have the contract's defaults", async () => {
  const { id, ...defaults } = await prisma.siteSettings.create({ data: { id: 2 } });
  assert.deepEqual(defaults, {
    version: 1, bar_on: true, bar_round: 1, bar_strong: "", bar_text: "", bar_link_text: "", bar_link: "",
    bar_colors: "green", own_bg: "#162c1f", own_text: "#eef3e6", own_strong: "#e8c96a", bar_who: "free", bar_pro_text: "",
    can_close: false, show_days: false, first_day: null, last_day: null, whatsapp_on: false, whatsapp: "", email: "",
    share_image: "", footer_text: "", google_text: "",
  });
});

test("the edit view has everything; visitors get no first day and of the number only the digits", async () => {
  const typed = "+44 (7700) 900-000";
  const bar = { ...BAR, first_day: dayFromNow(-1), last_day: dayFromNow(1) };
  const contact = { ...CONTACT, whatsapp_on: true, whatsapp: typed };
  const data = await saved({ bar, contact });
  assert.deepEqual(data, {
    version: (await stored()).version,
    bar: { is_on: true, ...bar },
    contact,
    share: { image: "" },
    texts: TEXTS,
  });
  assert.deepEqual(data, await edit());

  const { first_day, ...publicBar } = bar;
  const site = await shown();
  assert.deepEqual(site, {
    bar: { round: (await stored()).bar_round, ...publicBar },
    whatsapp: "447700900000",
    email: EMAIL,
    share_image: "",
    footer_text: TEXTS.footer,
    google_text: TEXTS.google,
  });
  assert.doesNotMatch(JSON.stringify(site), /first_day|\+44|\(7700\)|900-000/);

  await saved({ contact: { whatsapp_on: false, whatsapp: typed } });
  assert.equal((await shown()).whatsapp, "");
  assert.equal((await edit()).contact.whatsapp, typed, "kept while it is off");
});

test("no bar while it is off, waiting or ended; the switch is not a save", async () => {
  await saved();
  const { version } = await edit();
  await switchBar(false);
  assert.equal((await shown()).bar, null);
  assert.equal((await edit()).bar.is_on, false);
  assert.equal((await edit()).version, version);
  for (const is_on of [undefined, "true", 1]) assert.equal((await send("PUT", "/site/bar", { is_on })).status, 400);

  // a save leaves the switch as it is
  assert.equal((await saved({ bar: { is_on: true } })).bar.is_on, false);
  await switchBar(true);

  await saved({ bar: { first_day: dayFromNow(1) } });
  assert.equal((await shown()).bar, null, "waiting");
  await saved({ bar: { last_day: dayFromNow(-1) } });
  assert.equal((await shown()).bar, null, "ended");
  await saved({ bar: { first_day: dayFromNow(0), last_day: dayFromNow(0) } });
  assert.equal((await shown()).bar.last_day, dayFromNow(0));
});

test("a save stores every value and nothing else", async () => {
  const before = await saved();
  const bar = {
    strong: "New:", text: "a text", link_text: "Go", link: "https://example.com/x", colors: "own", own_bg: "#000000",
    own_text: "#ffffff", own_strong: "#123abc", who: "all", pro_text: "Hello", can_close: true, show_days: true,
    first_day: "2027-01-01", last_day: "2099-12-31",
  };
  const contact = { whatsapp_on: true, whatsapp: NUMBER, email: "hello@mail.example.test" };
  const texts = { footer: "Other words", google: "Other words for Google" };
  const data = await saved({
    bar: { ...bar, strong: "  New:  ", round: 99, is_on: false },
    contact: { ...contact, telephone: "x" },
    texts,
    image: "sneaky.jpg", share: { image: "sneaky.jpg" }, id: 9, bar_round: 99,
  });
  assert.deepEqual(data, { version: before.version + 1, bar: { is_on: true, ...bar }, contact, share: { image: "" }, texts });
  assert.ok((await stored()).bar_round < 99);
});

test("the round grows only when the words of the bar change", async () => {
  await saved();
  let bar = {};
  const after = async (change = {}, others = {}) => {
    bar = { ...bar, ...change };
    await saved({ bar, ...others });
    return (await stored()).bar_round;
  };
  const start = await after();
  const same = await after(
    {
      link: "/other", colors: "gold", own_bg: "#000000", who: "all", pro_text: "Hi", can_close: true,
      show_days: true, first_day: "2027-01-01", last_day: "2099-01-01",
    },
    { contact: { email: "other@example.test" }, texts: { footer: "New footer", google: "New words" } },
  );
  assert.equal(same, start);
  assert.equal(await after({ strong: "Now:" }), start + 1);
  assert.equal(await after(), start + 1);
  assert.equal(await after({ text: "new words" }), start + 2);
  assert.equal(await after({ link_text: "Look" }), start + 3);
  assert.equal(await after({ strong: "a", text: "b", link_text: "c" }), start + 4, "one save, one round");
  await saved({ bar: { ...bar, last_day: null, first_day: null, show_days: false } });
  assert.equal((await shown()).bar.round, start + 4);
});

test("each message of the contract, in its order, also while the bar is off", async (t) => {
  t.mock.method(console, "error", () => {});
  await saved();
  await switchBar(false);
  // Everything wrong at first; each step puts one thing right and meets the next message
  const bar = { strong: "", text: "  ", link_text: "x", link: "", first_day: "2027-01-02", last_day: "2027-01-01" };
  const contact = { whatsapp_on: true, whatsapp: "x", email: "x" };
  const texts = { footer: " ", google: "" };
  for (const [change, message] of [
    [() => {}, "Write a text for the bar"],
    [() => (bar.strong = "x"), "Add the page this link opens"],
    [() => Object.assign(bar, { link_text: "", link: "nowhere" }), "Add a text for the link"],
    [() => (bar.link_text = "x"), LINK],
    [() => (bar.link = "/x"), "The last day is before the first day"],
    [() => Object.assign(bar, { show_days: true, first_day: null, last_day: null }), "Add a last day to count down to"],
    [() => (bar.last_day = "2099-01-01"), "Start with + and the country code"],
    [() => (contact.whatsapp = NUMBER), "This is not an email address"],
    [() => (contact.email = EMAIL), "Write the footer text"],
    [() => (texts.footer = "x"), "Write the text for Google"],
  ]) {
    change();
    const res = await save({ bar, contact, texts });
    assert.deepEqual([res.status, res.message], [400, message]);
  }
  await saved({ bar, contact, texts: { footer: "x", google: "x" } });

  // one of the two texts of the bar is enough, and so is no link at all
  await saved({ bar: { strong: "", text: "x", link_text: "", link: "" } });
  await saved({ bar: { strong: "x", text: "" } });
  for (const link of ["javascript:alert(1)", "//evil.com", "/\\evil.com", "https://localhost"]) {
    assert.equal((await save({ bar: { link } })).message, LINK, link);
  }
  await switchBar(true);
});

test("the number is checked only while WhatsApp is on", async (t) => {
  t.mock.method(console, "error", () => {});
  await saved({ contact: { whatsapp_on: false, whatsapp: "not a number" } });
  assert.equal((await shown()).whatsapp, "");

  for (const whatsapp of [
    "", "07700 900000", "44 7700 900000", "++44 7700 900000", "+44.7700.900000", "+44 7700 900000x",
    "+44 7700 9", "+44 7700 900000 0000", // 7 and 16 digits
  ]) {
    const res = await save({ contact: { whatsapp_on: true, whatsapp } });
    assert.deepEqual([res.status, res.message], [400, "Start with + and the country code"], whatsapp);
  }
  for (const [whatsapp, digits] of [
    [NUMBER, "447700900000"],
    ["+44 7700 90", "44770090"], // 8 digits
    ["+44 7700 900000 000", "447700900000000"], // 15
  ]) {
    await saved({ contact: { whatsapp_on: true, whatsapp } });
    assert.equal((await shown()).whatsapp, digits);
  }
});

test("an email address is one address with a dot in its host", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const email of [
    "", "a", "a@b", "a@@b.co", "a@b.co@d.co", "a b@c.de", "<a@b.co>", "a@b.co,d@e.co", "a@b.co;d@e.co",
    "a(b)@c.de", "a@b.co?bcc=d%40e.co", "a%b@c.de", 'a"b@c.de', "a'b@c.de", "@c.de", "a@.de", "a@de.",
  ]) {
    const res = await save({ contact: { email } });
    assert.deepEqual([res.status, res.message], [400, "This is not an email address"], email);
  }
  const data = await saved({ contact: { email: "  a.b+c@mail.example.test " } });
  assert.equal(data.contact.email, "a.b+c@mail.example.test");
});

test("lengths and other values are checked", async (t) => {
  t.mock.method(console, "error", () => {});
  const link = `/${"x".repeat(499)}`;
  const email = `${"a".repeat(182)}@ex.test`; // 190
  await saved({
    bar: { strong: "x".repeat(40), text: "x".repeat(90), link_text: "x".repeat(30), link, pro_text: "x".repeat(60) },
    contact: { whatsapp: "x".repeat(30), email: `a${email}` },
    texts: { footer: "x".repeat(300), google: "x".repeat(300) },
  });
  const before = await stored();
  const refused = async (fields) => assert.equal((await save(fields)).status, 400, JSON.stringify(fields));
  for (const bar of [
    { strong: "x".repeat(41) }, { text: "x".repeat(91) }, { link_text: "x".repeat(31) }, { link: `${link}x` },
    { pro_text: "x".repeat(61) }, { colors: "red" }, { own_bg: "#FFFFFF" }, { own_text: "white" }, { own_strong: "" },
    { who: "pro" }, { can_close: "true" }, { show_days: 1 }, { first_day: "2027-02-30" }, { last_day: "" }, { text: 5 },
  ]) {
    await refused({ bar });
  }
  for (const contact of [{ whatsapp_on: "true" }, { whatsapp: "x".repeat(31) }, { email: `aa${email}` }]) {
    await refused({ contact });
  }
  await refused({ texts: { footer: "x".repeat(301) } });
  await refused({ texts: { google: "x".repeat(301) } });
  await refused({ version: "1" });
  for (const data of [undefined, "{", "null", "[]", { version: before.version }, { version: before.version, bar: BAR, contact: CONTACT }]) {
    const res = await send("PUT", "/site", form(data));
    assert.deepEqual([res.status, res.message], [400, "The request could not be read."], JSON.stringify(data));
  }
  assert.deepEqual(await stored(), before);
});

test("a picture becomes a 1200 x 630 JPEG, and only an upload or remove_image changes it", async () => {
  const first = (await saved({}, [await picture("one.png")])).share.image;
  assert.match(first, /^share-picture-\d+\.jpg$/);
  const { format, width, height } = await sharp(path.join(uploads, first)).metadata();
  assert.deepEqual([format, width, height], ["jpeg", 1200, 630]);
  assert.deepEqual(onDiskFor("one"), [], "the upload as it came is gone");
  assert.equal((await shown()).share_image, first);

  // a save without a file keeps it, and a file in another field is not kept
  const same = await saved({ share: { image: "sneaky.jpg" } }, [["logo", "stray.png", await png()]]);
  assert.equal(same.share.image, first);
  assert.deepEqual(onDiskFor("stray"), []);

  const second = (await saved({ remove_image: true }, [await picture("two.png")])).share.image;
  assert.ok(second !== first && onDisk(second), "an upload wins over remove_image");
  assert.equal(onDisk(first), false);

  assert.equal((await saved({ remove_image: true })).share.image, "");
  assert.equal(onDisk(second), false);
});

test("AVIF, WebP and GIF are taken too", async () => {
  for (const type of ["avif", "webp", "gif"]) {
    const content = await sharp(await png(60, 60)).toFormat(type).toBuffer();
    const { image } = (await saved({}, [["share_image", `x.${type}`, content, `image/${type}`]])).share;
    assert.equal((await sharp(path.join(uploads, image)).metadata()).format, "jpeg", type);
  }
});

test("see-through parts turn dark, and a phone photo stands upright", async () => {
  const pixels = async (name) => {
    const data = await sharp(path.join(uploads, name)).raw().toBuffer();
    return (x, y) => [...data.subarray((y * 1200 + x) * 3, (y * 1200 + x) * 3 + 3)];
  };
  const clear = (await saved({}, [await picture("clear.png", 30, 30, 0)])).share.image;
  assert.deepEqual((await pixels(clear))(600, 315), [7, 11, 20]); // #070b14

  // Red on top and blue below as stored, tagged "turn me to the right"
  const blue = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#0000ff" } }).png().toBuffer();
  const photo = await sharp({ create: { width: 100, height: 200, channels: 3, background: "#ff0000" } })
    .composite([{ input: blue, top: 100, left: 0 }])
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const upright = (await saved({}, [["share_image", "phone.jpg", photo, "image/jpeg"]])).share.image;
  const at = await pixels(upright);
  assert.ok(at(100, 315)[2] > 200 && at(1100, 315)[0] > 200, "blue on the left, red on the right");
});

test("a refused save leaves no file and no change", async (t) => {
  t.mock.method(console, "error", () => {});
  await saved({}, [await picture("kept.png")]);
  const before = await stored();
  const files = shareFiles();
  const refused = async (message, upload, fields) => {
    const res = await save(fields, [upload]);
    assert.deepEqual([res.status, res.message], [400, message]);
  };
  await refused("This file is not a picture", ["share_image", "refused.png"]);
  await refused("This file is not a picture", ["share_image", "refused.png", (await png()).subarray(0, 60)]);
  // a drawing under a picture's name could draw other files of uploads/
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40"/></svg>`;
  await refused("This file is not a picture", ["share_image", "refused.png", drawing]);
  for (const [name, type] of [["refused.svg", "image/svg+xml"], ["refused.txt", "text/plain"], ["refused.html", "image/png"]]) {
    await refused("This file type is not supported.", ["share_image", name, "<svg/>", type]);
  }
  await refused("Write the footer text", await picture("refused.png"), { texts: { footer: "" } });
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("refused"), []);
  assert.deepEqual(shareFiles(), files);
  assert.ok(onDisk(before.share_image));
});

test("an old version is refused with 409, and of two saves at once only one wins", async (t) => {
  t.mock.method(console, "error", () => {});
  await saved();
  const { version } = await edit();
  const before = await stored();
  let files = shareFiles();

  const late = await save({ texts: { footer: "late" } }, [await picture("late.png")], version - 1);
  assert.deepEqual([late.status, late.message], [409, STALE]);
  assert.deepEqual(await stored(), before);
  assert.deepEqual(onDiskFor("late"), []);
  assert.deepEqual(shareFiles(), files);

  const bodies = [
    await saveForm({ texts: { footer: "a" } }, [await picture("a.png")], version),
    await saveForm({ texts: { footer: "b" } }, [await picture("b.png")], version),
  ];
  const both = await Promise.all(bodies.map(put));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await edit()).version, version + 1);
  const winner = (await stored()).share_image;
  // the winner's picture takes the old one's place; nothing of the other is left
  files = [...files.filter((f) => f !== before.share_image), winner].sort();
  assert.deepEqual(shareFiles().sort(), files);
  assert.deepEqual([...onDiskFor("a.png"), ...onDiskFor("a-"), ...onDiskFor("b-")], []);

  // a save that has to wait for another one to commit must find the newer version, not overwrite it
  const body = await saveForm({ texts: { footer: "waited" } }, [await picture("waited.png")], version + 1);
  let waiting;
  await prisma.$transaction(async (tx) => {
    await tx.siteSettings.update({ where: { id: 1 }, data: { version: { increment: 1 } } });
    waiting = put(body);
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  const res = await waiting;
  assert.deepEqual([res.status, res.message], [409, STALE]);
  assert.notEqual((await edit()).texts.footer, "waited");
  assert.deepEqual(onDiskFor("waited"), []);
  assert.deepEqual(shareFiles().sort(), files);
});

test("a save and a switch ask the website to renew its general data", async (t) => {
  t.mock.method(console, "error", () => {});
  const asked = async (count) => {
    for (let i = 0; i < 100 && purged.length < count; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    return purged.splice(0);
  };
  await asked(0);
  await saved();
  assert.deepEqual(await asked(1), [["general"]]);
  await switchBar(true);
  assert.deepEqual(await asked(1), [["general"]]);
  await save({ texts: { footer: "" } });
  await send("PUT", "/site/bar", { is_on: "no" });
  assert.deepEqual(await asked(0), []);
});

test("the old address answers only the description, and can no longer be written", async () => {
  await saved({ contact: { whatsapp_on: true, whatsapp: NUMBER } });
  const res = await send("GET", "/application-settings", undefined, "");
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { site_description: TEXTS.google });

  const post = async (headers) =>
    (await fetch(`${origin}/api/general/application-settings`, { method: "POST", headers })).status;
  assert.equal(await post({}), 401);
  assert.equal(await post({ Cookie: cookie }), 404);
});

test("emails show the saved address, escaped", async (t) => {
  t.mock.method(console, "error", () => {});
  const email = `${prefix}&team@example.test`;
  await saved({ contact: { email } });
  const welcome = welcomeEmail("Alex");
  for (const m of [welcome, verifyEmail("tok")]) {
    assert.ok(m.html.includes(`<a href="mailto:${prefix}&amp;team@example.test"`));
    assert.ok(!m.html.includes(email) && !m.html.includes(EMAIL));
    assert.ok(m.text.endsWith(`\n${email}`) && !m.text.includes(EMAIL));
  }
  assert.match(welcome.text, new RegExp(`write to ${email}\\. We read`));
  assert.ok(welcome.html.includes(`write to ${prefix}&amp;team@example.test.`));

  await save({ contact: { email: "not-saved@example.test" }, texts: { footer: "" } });
  assert.ok(verifyEmail("tok").text.endsWith(`\n${email}`), "a refused save changes nothing");

  // what the server does once at start
  setSupportEmail(EMAIL);
  await loadSupportEmail();
  assert.ok(verifyEmail("tok").text.endsWith(`\n${email}`));

  setSupportEmail(EMAIL);
  assert.ok(verifyEmail("tok").text.endsWith(`\n${EMAIL}`));
});
