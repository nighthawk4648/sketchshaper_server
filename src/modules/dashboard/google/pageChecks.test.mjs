import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../../db/prisma.mjs";
import { checkPages, readSitemap, stopPageChecks } from "./pageChecks.mjs";

// Uses the local dev database: throwaway rows, removed at the end. Google and the website are never asked.
const tag = `zz${String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[d])}`;
const scope = { path: { startsWith: `/${tag}/` } };
const site = (...names) => async () => new Map(names.map((n) => [`/${tag}/${n}`, `https://site.test/${tag}/${n}`]));
const answer = (state) => ({ indexStatusResult: { coverageState: state } });
const rows = async () =>
  (await prisma.pageCheck.findMany({ where: scope, orderBy: { path: "asc" } })).map((r) => [r.path.split("/").at(-1), r.state]);
const seeded = (name, days) => ({ path: `/${tag}/${name}`, state: "old", checked_at: new Date(Date.now() - days * 86_400_000) });
console.error = () => {};

test.after(async () => {
  await prisma.pageCheck.deleteMany({ where: scope });
  await prisma.$disconnect();
});

const run = (options) => checkPages({ pause: 0, scope, ...options });

test("the sitemap is taken only when it was read whole and lists pages", async () => {
  const get = (body, ok = true) => async () => ({ ok, text: async () => body });
  const xml = `<urlset><url><loc>https://site.test</loc></url><url><loc> https://site.test/a?b=1&amp;c=2 </loc>
    <image:image><image:loc>https://img.test/x.jpg</image:loc></image:image></url></urlset>`;
  assert.deepEqual([...(await readSitemap({ get: get(xml) }))], [["/", "https://site.test"], ["/a", "https://site.test/a?b=1&c=2"]]);
  for (const bad of [get(xml, false), get(xml.slice(0, 80)), get("<urlset></urlset>"), get("<html></html>")]) {
    assert.equal(await readSitemap({ get: bad }), null);
  }
});

test("new pages first, then the ones checked longest ago; gone ones are removed", async () => {
  await prisma.pageCheck.createMany({ data: [seeded("recent", 1), seeded("older", 9), seeded("gone", 5)] });
  const asked = [];
  const inspect = async (address) => (asked.push(address.split("/").at(-1)), answer("Submitted and indexed"));
  assert.deepEqual(await run({ sitemap: site("recent", "older", "new"), inspect, limit: 2 }), { checked: 2 });
  assert.deepEqual(asked, ["new", "older"]);
  assert.deepEqual(await rows(), [["new", "Submitted and indexed"], ["older", "Submitted and indexed"], ["recent", "old"]]);

  // a sitemap that could not be read removes nothing
  assert.deepEqual(await run({ sitemap: async () => null, inspect }), { checked: 0 });
  assert.equal((await rows()).length, 3);
});

test("one page that fails is skipped; a quota or permission answer stops the run", async () => {
  await prisma.pageCheck.deleteMany({ where: scope });
  let calls = 0;
  const inspect = async () => {
    calls += 1;
    if (calls === 1) throw new Error("socket hang up");
    if (calls === 3) throw Object.assign(new Error("no more"), { status: 429 });
    return answer("x".repeat(100));
  };
  assert.deepEqual(await run({ sitemap: site("a", "b", "c", "d"), inspect }), { checked: 1 });
  assert.equal(calls, 3);
  assert.deepEqual(await rows(), [["b", "x".repeat(80)]]);

  const refused = async () => {
    throw new Error("User does not have sufficient permission for site");
  };
  assert.deepEqual(await run({ sitemap: site("a", "b"), inspect: refused }), { checked: 0 });
});

// Last: stopping lasts until the server is started again
test("nothing more is asked once the server stops", async () => {
  let calls = 0;
  const inspect = async () => {
    calls += 1;
    stopPageChecks();
    return answer("late");
  };
  assert.deepEqual(await run({ sitemap: site("e", "f"), inspect }), { checked: 0 });
  assert.deepEqual(await run({ sitemap: site("e", "f"), inspect }), { checked: 0 });
  assert.equal(calls, 1);
  assert.ok((await rows()).every(([, state]) => state !== "late"));
});
