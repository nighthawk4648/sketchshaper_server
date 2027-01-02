import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import chunkUploadHelper from "./chunkUploadHelper.mjs";

// The two upload folders are swapped for throwaway ones, so nothing real is touched
const root = fs.mkdtempSync(path.join(os.tmpdir(), "test-upload-ids-"));
chunkUploadHelper.tempDir = path.join(root, "temp");
chunkUploadHelper.finalDir = path.join(root, "sketchshaper-pro");
fs.mkdirSync(chunkUploadHelper.tempDir, { recursive: true });
fs.mkdirSync(chunkUploadHelper.finalDir, { recursive: true });
fs.writeFileSync(path.join(chunkUploadHelper.finalDir, "model.skp"), "x");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const tree = () => fs.readdirSync(root, { recursive: true }).sort();
const refused = { status: 400, message: "This upload was not found. Please start it again." };

test("an upload id the server did not make is refused before any folder is touched", async () => {
  const before = tree();
  for (const id of ["", "..", "../sketchshaper-pro", "a".repeat(31), "A".repeat(32), undefined]) {
    assert.throws(() => chunkUploadHelper.getSessionDir(id), refused);
    for (const call of [
      () => chunkUploadHelper.saveChunk(id, 0, Buffer.from("x")),
      () => chunkUploadHelper.chunkExists(id, 0),
      () => chunkUploadHelper.getUploadedChunks(id),
      () => chunkUploadHelper.mergeChunks(id, 0, "m.skp"),
      () => chunkUploadHelper.cleanupSession(id),
    ]) {
      await assert.rejects(call, refused);
    }
  }
  assert.deepEqual(tree(), before);
});

test("the server's own id works, and a missing piece is the sender's mistake", async () => {
  const id = chunkUploadHelper.generateSessionId();
  await chunkUploadHelper.saveChunk(id, 0, Buffer.from("x"));
  assert.deepEqual(await chunkUploadHelper.getUploadedChunks(id), [0]);
  await assert.rejects(chunkUploadHelper.mergeChunks(id, 2, "m.skp"), { status: 400, message: "Missing chunk 1" });
  await chunkUploadHelper.cleanupSession(id);
  assert.equal(fs.existsSync(path.join(chunkUploadHelper.tempDir, id)), false);
});

test("a very long file name is cut, and keeps its type", async () => {
  const id = chunkUploadHelper.generateSessionId();
  await chunkUploadHelper.saveChunk(id, 0, Buffer.from("x"));
  const saved = await chunkUploadHelper.mergeChunks(id, 1, `${"long".repeat(60)}.skp`);
  assert.ok(saved.relativePath.length <= 191 && saved.filename.endsWith(".skp"), saved.filename);
});

test("a merge that fails leaves no half file and can be tried again", async (t) => {
  const id = chunkUploadHelper.generateSessionId();
  const models = () => fs.readdirSync(chunkUploadHelper.finalDir);
  const merge = () => chunkUploadHelper.mergeChunks(id, 2, "m.skp");
  const before = models();
  await chunkUploadHelper.saveChunk(id, 0, Buffer.from("one "));
  await assert.rejects(merge, { status: 400, message: "Missing chunk 1" });
  assert.deepEqual(models(), before);

  await chunkUploadHelper.saveChunk(id, 1, Buffer.from("two"));
  const open = fs.createWriteStream;
  const full = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  const disk = t.mock.method(fs, "createWriteStream", (file) =>
    Object.assign(open(file), { _write: (chunk, encoding, done) => done(full), _writev: null }),
  );
  await assert.rejects(merge, full);
  assert.deepEqual(models(), before);

  disk.mock.restore();
  const merged = await merge();
  assert.deepEqual([fs.readFileSync(merged.path, "utf8"), merged.size], ["one two", 7]);
  assert.deepEqual(await chunkUploadHelper.getUploadedChunks(id), []);
});
