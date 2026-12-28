import test from "node:test";
import assert from "node:assert/strict";
import { rateLimiter, visitor } from "./rateLimit.mjs";

test("a visitor is one address, or the whole IPv6 block of one home", () => {
  const cases = {
    "203.0.113.5": "203.0.113.5",
    "2001:db8:1:2:a:b:c:d": "2001:db8:1:2",
    "2001:db8::a:b:c:d": "2001:db8",
    "::1": "::1",
    "::ffff:203.0.113.5": "::ffff:203.0.113.5",
  };
  for (const [ip, expected] of Object.entries(cases)) {
    assert.equal(visitor({ get: (name) => (name === "cf-connecting-ip" ? ip : undefined) }), expected);
  }
});

test("very long keys share one place instead of filling the memory", () => {
  const limit = rateLimiter({ windowMs: 60_000, max: 2, key: (req) => req.key });
  const send = (key) => {
    let status = 200;
    const res = { set: () => res, status: (code) => ((status = code), res), json: () => res };
    limit({ key }, res, () => {});
    return status;
  };
  assert.deepEqual([1, 2, 3].map((n) => send(`login:${n}${"x".repeat(1000)}`)), [200, 200, 429]);
  assert.equal(send("login:someone@example.test"), 200);
});
