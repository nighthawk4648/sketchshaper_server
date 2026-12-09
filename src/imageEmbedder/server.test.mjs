import test from "node:test";
import assert from "node:assert/strict";
import { createEmbedderServer } from "./server.mjs";
import { EMBED_MODEL } from "./model.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let embed = async () => [1, 0];
const server = createEmbedderServer({ embed: (body) => embed(body), maxWaiting: 2, maxBytes: 10 });
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const post = (body) => fetch(`${base}/embed`, { method: "POST", body });
console.error = () => {};

test.after(() => {
  server.close();
  server.closeAllConnections();
});

test("health and an embedding", async () => {
  assert.deepEqual(await (await fetch(`${base}/health`)).json(), { ok: true, model: EMBED_MODEL });
  const res = await post(Buffer.from("image"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { model: EMBED_MODEL, vector: [1, 0] });
});

test("an empty body is 400, a body over maxBytes is 413, an unknown path is 404", async () => {
  assert.equal((await post(Buffer.alloc(0))).status, 400);
  assert.equal((await post(Buffer.alloc(11))).status, 413);
  assert.equal((await post(Buffer.alloc(10))).status, 200);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
  assert.equal((await fetch(`${base}/embed`)).status, 404); // GET is not an embedding
});

test("an unreadable image is 422, any other failure is a generic 500", async () => {
  embed = async () => { throw Object.assign(new Error("bad"), { code: "unreadable" }); };
  assert.equal((await post(Buffer.from("x"))).status, 422);
  embed = async () => { throw new Error("secret detail"); };
  const res = await post(Buffer.from("x"));
  assert.equal(res.status, 500);
  assert.equal((await res.text()).includes("secret detail"), false);
  embed = async () => [1, 0];
});

test("jobs run one at a time and a full queue answers 503 busy", async () => {
  let active = 0;
  let overlap = false;
  embed = async () => {
    overlap ||= ++active > 1;
    await wait(150);
    active--;
    return [1];
  };
  // one running + two waiting fill the queue; the fourth is turned away
  const first = [post("a"), post("b"), post("c")];
  await wait(50);
  const busy = await post("d");
  assert.equal(busy.status, 503);
  assert.deepEqual(await busy.json(), { error: "busy" });
  assert.deepEqual((await Promise.all(first)).map((res) => res.status), [200, 200, 200]);
  assert.equal(overlap, false);
});
