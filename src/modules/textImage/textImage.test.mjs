import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import express from "express";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import textImageRouter from "../../routes/api/text-image.route.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { createSession, ADMIN_COOKIE } from "../../utils/session.mjs";
import { removeUnusedTextImages, textImages, TEXT_COLUMNS } from "./textImage.service.mjs";

// Uses the local dev database and a temporary folder, never uploads/text: rows and files are removed at the end
const stamp = Date.now();
const realDir = textImages.dir;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "text-image-"));
textImages.dir = path.join(dir, "text"); // not there yet: the upload creates it

const fakeReq = { ip: "1.1.1.1", get: () => "test" };
const admin = await prisma.user.create({ data: { email: `ti-test-${stamp}@example.test`, password: "x", full_access: true } });
const { token } = await createSession({ kind: "admin", adminId: admin.id, ttlMs: 60_000 }, fakeReq);
const cookie = `${ADMIN_COOKIE}=${token}`;

const app = express();
app.use("/api/text-images", textImageRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const url = `http://127.0.0.1:${server.address().port}/api/text-images`;
const realError = console.error;

test.after(async () => {
  server.close();
  console.error = realError;
  fs.rmSync(dir, { recursive: true, force: true });
  await prisma.user.delete({ where: { id: admin.id } });
  await prisma.$disconnect();
});

const picture = (width, height, format = "png") =>
  sharp({ create: { width, height, channels: 3, background: "#c33" } }).toFormat(format).toBuffer();
const written = () => (fs.existsSync(textImages.dir) ? fs.readdirSync(textImages.dir) : []);

async function send(bytes, name = "a.png", headers = { Cookie: cookie }) {
  const body = new FormData();
  if (bytes) body.append("image", new Blob([bytes]), name);
  const res = await fetch(url, { method: "POST", headers, body });
  return { status: res.status, body: await res.json() };
}

async function refused(bytes, name, status = 400, message = "Only JPG, PNG and WebP pictures are allowed.") {
  const before = written().length;
  console.error = () => {}; // the error handler logs every refusal
  const res = await send(bytes, name);
  console.error = realError;
  assert.equal(res.status, status);
  assert.deepEqual(res.body, { status: "error", code: status, message });
  assert.equal(written().length, before, "nothing written");
}

test("pictures go to uploads/text by default", () => {
  assert.equal(realDir, path.resolve("uploads", "text"));
});

test("an upload needs an admin session", async () => {
  assert.equal((await send(await picture(10, 10), "a.png", {})).status, 401);
  assert.deepEqual(written(), []);
});

test("a wide PNG is stored as a 1600px webp", async () => {
  const { status, body } = await send(await picture(3000, 1500), "My Sofa.PNG");
  assert.equal(status, 201);
  assert.equal(body.status, "success");
  assert.match(body.data.file, /^text\/my-sofa-\d+-[0-9a-f]{8}\.webp$/);
  assert.deepEqual([body.data.width, body.data.height], [1600, 800]);
  const meta = await sharp(path.join(textImages.dir, path.basename(body.data.file))).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["webp", 1600, 800]);
});

test("a small JPEG is not enlarged, is turned upright and loses its EXIF", async () => {
  const jpeg = await sharp(await picture(80, 40, "jpeg")).withMetadata({ orientation: 6 }).toBuffer();
  const { status, body } = await send(jpeg, "a.jpg");
  assert.equal(status, 201);
  assert.deepEqual([body.data.width, body.data.height], [40, 80]);
  const meta = await sharp(path.join(textImages.dir, path.basename(body.data.file))).metadata();
  assert.deepEqual([meta.width, meta.height, meta.exif], [40, 80, undefined]);
});

test("the same name twice gives two files", async () => {
  const bytes = await picture(10, 10, "webp");
  const [a, b] = await Promise.all([send(bytes, "same.webp"), send(bytes, "same.webp")]);
  assert.deepEqual([a.status, b.status], [201, 201]);
  assert.notEqual(a.body.data.file, b.body.data.file);
  for (const res of [a, b]) assert.ok(written().includes(path.basename(res.body.data.file)));
});

test("anything but a real JPG, PNG or WebP is refused", async () => {
  await refused(Buffer.from("just some text"), "a.png");
  await refused(await picture(10, 10, "gif"), "a.gif");
  await refused(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), "a.svg");
  await refused(Buffer.from("%PDF-1.4\n"), "a.pdf");
  await refused((await picture(200, 200)).subarray(0, 60), "cut.png");
  await refused(null);
});

test("over 15 MB is refused", async () => {
  await refused(Buffer.alloc(15 * 1024 * 1024 + 1), "big.png", 413, "The picture is too large. The limit is 15 MB.");
});

const DAY = 86400_000;

// A file in the folder, last changed `days` ago
function aged(name, days = 3) {
  const file = path.join(textImages.dir, name);
  fs.mkdirSync(textImages.dir, { recursive: true });
  fs.writeFileSync(file, "x");
  const time = new Date(Date.now() - days * DAY);
  fs.utimesSync(file, time, time);
  return file;
}

test("clean-up deletes only old pictures that no text uses", async (t) => {
  const name = (kind) => `ti_test-${stamp}-${kind}.webp`;
  const img = (kind) => `<p><img src="https://example.test/api/uploads/text/${name(kind)}"></p>`;
  const [unused, inBlog, inPage, inAsset, fresh] = ["unused", "blog", "page", "asset", "fresh"].map((kind) =>
    aged(name(kind), kind === "fresh" ? 1 : 3),
  );
  const sub = path.join(textImages.dir, "folder");
  fs.mkdirSync(sub, { recursive: true });
  const outside = path.join(dir, "outside.webp");
  fs.writeFileSync(outside, "x");
  fs.utimesSync(outside, new Date(0), new Date(0));

  const rows = {};
  t.after(async () => {
    // Guarded: a where with id undefined would match every row
    if (rows.blog) await prisma.blog.delete({ where: { id: rows.blog } });
    if (rows.page) await prisma.page.delete({ where: { id: rows.page } });
    if (rows.category) await prisma.category.delete({ where: { id: rows.category } }); // cascades to the asset
  });
  const text = { title: "Text image test", short_description: "x" };
  rows.blog = (
    await prisma.blog.create({
      data: { ...text, name: "x", paragraph_one: "x", paragraph_two: img("blog"), paragraph_three: "x", image: "x", bgImage: "x", back_link: "x" },
    })
  ).id;
  rows.page = (await prisma.page.create({ data: { ...text, slug: `ti-test-${stamp}`, cover: "x", content: img("page") } })).id;
  rows.category = (await prisma.category.create({ data: { name: "Text image test", short_description: "x" } })).id;
  const subCategory = await prisma.subCategory.create({ data: { name: "Text image test", short_description: "x", category_id: rows.category } });
  await prisma.asset.create({
    data: { name: "Text image test", cover: "x", resolution: "", size: "", sub_category_id: subCategory.id, short_description: img("asset") },
  });

  await removeUnusedTextImages();

  assert.equal(fs.existsSync(unused), false);
  for (const file of [inBlog, inPage, inAsset, fresh, sub, outside]) assert.ok(fs.existsSync(file), `${path.basename(file)} should stay`);
});

test("clean-up keeps a file when a query fails, and a missing folder is no error", async (t) => {
  const file = aged(`ti_test-${stamp}-query-fails.webp`);
  const logged = [];
  console.error = (...args) => logged.push(args.join(" "));
  const columns = TEXT_COLUMNS.blog;
  t.after(() => (TEXT_COLUMNS.blog = columns));
  TEXT_COLUMNS.blog = ["no_such_column"]; // makes that one query fail
  await removeUnusedTextImages(Date.now());
  assert.ok(fs.existsSync(file));
  assert.ok(logged.some((line) => line.includes("no_such_column")));

  logged.length = 0;
  textImages.dir = path.join(dir, "missing");
  await removeUnusedTextImages();
  assert.deepEqual(logged, []);
  textImages.dir = path.join(dir, "text");
  console.error = realError;
});
