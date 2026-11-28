import test from "node:test";
import assert from "node:assert/strict";
import { config } from "../config/config.mjs";
import { syncMarketing } from "./brevoContacts.mjs";

console.error = () => {}; // the failing-fetch case logs on purpose

// Runs fn with fetch replaced by `reply`, recording every call
async function withFetch(reply, key, listId, fn) {
  const calls = [];
  const realFetch = globalThis.fetch;
  const saved = [config.brevo_api_key, config.brevo_list_id];
  [config.brevo_api_key, config.brevo_list_id] = [key, listId];
  globalThis.fetch = async (url, opts) => (calls.push({ url, opts, body: JSON.parse(opts.body) }), reply());
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = realFetch;
    [config.brevo_api_key, config.brevo_list_id] = saved;
  }
}
const created = () => new Response("{}", { status: 201 });

test("without an API key or a list id nothing is sent", async () => {
  await withFetch(created, "k", null, async (calls) => {
    await syncMarketing({ email: "a@example.test", optIn: true });
    assert.equal(calls.length, 0);
  });
  await withFetch(created, undefined, 7, async (calls) => {
    await syncMarketing({ email: "a@example.test", optIn: false });
    assert.equal(calls.length, 0);
  });
});

test("opting in creates or updates the contact in the list", async () => {
  await withFetch(created, "k", 7, async (calls) => {
    await syncMarketing({ email: "a@example.test", name: "Ada", optIn: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.brevo.com/v3/contacts");
    assert.equal(calls[0].opts.method, "POST");
    assert.equal(calls[0].opts.headers["api-key"], "k");
    assert.deepEqual(calls[0].body, {
      email: "a@example.test",
      attributes: { FIRSTNAME: "Ada" },
      listIds: [7],
      updateEnabled: true,
    });
  });
});

test("opting out removes the contact from the list, and 'not in the list' is fine", async () => {
  await withFetch(() => new Response("{}", { status: 400 }), "k", 7, async (calls) => {
    await syncMarketing({ email: "a@example.test", optIn: false });
    assert.equal(calls[0].url, "https://api.brevo.com/v3/contacts/lists/7/contacts/remove");
    assert.deepEqual(calls[0].body, { emails: ["a@example.test"] });
  });
});

test("a failing or refused call never throws", async () => {
  await withFetch(() => Promise.reject(new Error("network down")), "k", 7, async () => {
    await syncMarketing({ email: "a@example.test", optIn: true });
  });
  await withFetch(() => new Response("{}", { status: 500 }), "k", 7, async () => {
    await syncMarketing({ email: "a@example.test", optIn: false });
  });
});
