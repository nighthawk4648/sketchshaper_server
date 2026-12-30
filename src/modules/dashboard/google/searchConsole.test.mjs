import test from "node:test";
import assert from "node:assert/strict";
import { searchReader, withLimit } from "./searchConsole.mjs";

console.error = () => {};
let time = 1_000_000;
const clock = () => time;

test("those who ask during a read share it, and the answer is kept for 6 hours", async () => {
  const { remember } = searchReader({}, { clock });
  let reads = 0;
  const load = async () => (reads += 1);
  assert.deepEqual(await Promise.all([remember("a", load), remember("a", load)]), [1, 1]);
  time += 6 * 60 * 60_000 - 1;
  assert.equal(await remember("a", load), 1);
  assert.equal(await remember("b", load), 2); // another question
  time += 1;
  assert.equal(await remember("a", load), 3);
});

test("a failed read gives the last good answer, and nothing is asked again for a minute", async () => {
  const { remember } = searchReader({}, { clock });
  let reads = 0;
  let broken = false;
  const load = async () => {
    reads += 1;
    if (broken) throw new Error("no");
    return "good";
  };
  assert.equal(await remember("a", load), "good");
  broken = true;
  time += 7 * 60 * 60_000;
  assert.equal(await remember("a", load), "good");
  assert.equal(await remember("a", load), "good");
  assert.equal(reads, 2);
  time += 60_000;
  await remember("a", load);
  assert.equal(reads, 3);
  assert.equal(await remember("never", load), null);
  assert.equal(await remember("never", load), null);
  assert.equal(reads, 4);
});

test("every call has a hard time limit around all of it", async () => {
  const silent = () => new Promise(() => {});
  const { query, sitemaps } = searchReader({ query: silent, sitemaps: silent }, { limit: 30 });
  await assert.rejects(query({}), /did not answer in time/);
  await assert.rejects(sitemaps(), /did not answer in time/);
  assert.equal(await withLimit(async () => 5, 1000), 5);
});

test("tests never reach Google", async () => {
  await assert.rejects(searchReader().query({}), /Tests do not call Google/);
});
