import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { setTimeout as sleep } from "timers/promises";
import { cleanStop } from "./cleanStop.mjs";

// A server whose /slow answers after ?ms
async function start(t, options) {
  const { countWrites, stop } = cleanStop({ afterMs: 0, ...options });
  const app = express();
  app.use(countWrites);
  app.all("/slow", async (req, res) => {
    await sleep(Number(req.query.ms));
    res.send("done");
  });
  const server = app.listen(0);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = (ms) => `http://127.0.0.1:${server.address().port}/slow?ms=${ms}`;
  return { url, stop };
}
const timed = async (work) => {
  const began = Date.now();
  await work();
  return Date.now() - began;
};

test("a save that is running when the signal comes finishes; new ones are refused, pages still load", async (t) => {
  const { url, stop } = await start(t);
  const save = fetch(url(300), { method: "POST" }).then((res) => res.text());
  await sleep(50);
  const took = await timed(async () => {
    const stopped = stop();
    const late = await fetch(url(0), { method: "POST" });
    assert.equal(late.status, 503);
    assert.deepEqual(await late.json(), {
      status: "error",
      code: 503,
      message: "The server is restarting. Please try again in a moment.",
    });
    assert.equal(await (await fetch(url(0))).text(), "done");
    await stopped;
  });
  assert.ok(took >= 200, `waited ${took} ms for the save`);
  assert.equal(await save, "done");
});

test("what goes on after a hang-up or an answer gets its time", async (t) => {
  const { url, stop } = await start(t, { afterMs: 400 });
  await assert.rejects(fetch(url(200), { method: "POST", signal: AbortSignal.timeout(50) }));
  await sleep(20);
  const took = await timed(stop);
  assert.ok(took >= 300 && took < 1000, `took ${took} ms`);
});

test("a running download does not hold the restart", async (t) => {
  const { url, stop } = await start(t, { afterMs: 3_000 });
  fetch(url(2000)).catch(() => {});
  await sleep(50);
  assert.ok((await timed(stop)) < 500);
});

test("the wait ends after its maximum", async (t) => {
  const { url, stop } = await start(t, { maxMs: 200 });
  fetch(url(2000), { method: "POST" }).catch(() => {});
  await sleep(50);
  const took = await timed(stop);
  assert.ok(took >= 200 && took < 1000, `took ${took} ms`);
});
