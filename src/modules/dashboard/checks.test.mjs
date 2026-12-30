import test from "node:test";
import assert from "node:assert/strict";
import { resetChecks, runCheck, runChecks, siteProbes } from "./checks.mjs";

// No outside call is made: every fetcher is a stand-in
const settings = { frontend_url: "http://site.test", image_embedder_url: "http://embed.test", polar_access_token: "p", brevo_api_key: "secret-key" };
const up = async () => new Response("ok");
const probes = (over) => siteProbes({ get: up, local: up, ping: async () => 1, search: async () => ({}), polar: up, settings, ...over });
const states = async (all) => Object.fromEntries((await Promise.all(Object.entries(all).map(([n, p]) => runCheck(n, p)))).map((c) => [c.name, c.state]));

test("everything answering is ok, and Email only asks for the account", async () => {
  const asked = [];
  const get = async (url, options) => {
    asked.push([url, options.headers?.["api-key"]]);
    return new Response("{}");
  };
  assert.deepEqual(await states(probes({ get })), {
    Website: "ok", Server: "ok", Database: "ok", Search: "ok", "Photo search": "ok", Polar: "ok", Email: "ok",
  });
  assert.deepEqual(asked.sort(), [["http://site.test", undefined], ["https://api.brevo.com/v3/account", "secret-key"]]);
});

test("a part that fails is down, and one without its key is off and not asked", async () => {
  const fail = async () => {
    throw new Error("no");
  };
  const down = await states(probes({ get: async () => new Response("", { status: 500 }), local: fail, ping: fail, search: fail, polar: fail }));
  assert.deepEqual(down, { Website: "down", Server: "ok", Database: "down", Search: "down", "Photo search": "down", Polar: "down", Email: "down" });
  const off = await states(probes({ polar: fail, settings: { ...settings, polar_access_token: "", brevo_api_key: undefined } }));
  assert.deepEqual([off.Polar, off.Email], ["off", "off"]);
});

test("the real fetcher refuses to call anyone under tests", async () => {
  const state = await states(siteProbes({ local: up, ping: up, search: up, polar: async () => ({}), settings }));
  assert.deepEqual([state.Website, state.Email], ["down", "down"]);
});

test("slow and silent parts are told apart, and neither throws", async () => {
  const later = (ms) => () => new Promise((resolve) => setTimeout(resolve, ms));
  const slow = await runCheck("a", later(1600));
  assert.equal(slow.state, "slow");
  assert.ok(slow.ms > 1500);
  const silent = await runCheck("b", () => new Promise(() => {}), 50);
  assert.equal(silent.state, "down");
  assert.ok(silent.ms < 1000);
  assert.deepEqual(await runCheck("c", () => "off"), { name: "c", state: "off", ms: null });
  assert.equal((await runCheck("d", () => JSON.parse("{"))).state, "down");
});

test("the answer is kept for a minute and shared while it runs", async () => {
  resetChecks();
  let asked = 0;
  const one = { Part: async () => (asked += 1) };
  const now = 1_000_000;
  const [first, second] = await Promise.all([runChecks(one, now), runChecks(one, now)]);
  assert.equal(first, second);
  await runChecks(one, now + 59_000);
  assert.equal(asked, 1);
  await runChecks(one, now + 60_000);
  assert.equal(asked, 2);
  resetChecks();
});
