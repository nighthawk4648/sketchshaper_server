import test from "node:test";
import assert from "node:assert/strict";
import { toMeiliScore, toCosine, matchLabel, imageKind } from "./image.search.mjs";

test("the Meilisearch score is (1 + cosine) / 2 and converts back", () => {
  assert.equal(toMeiliScore(0.6), 0.8);
  assert.equal(toMeiliScore(-1), 0);
  assert.ok(Math.abs(toCosine(toMeiliScore(0.734)) - 0.734) < 1e-12);
});

test("matchLabel: close from 0.70, related below", () => {
  assert.equal(matchLabel(0.6999), "related");
  assert.equal(matchLabel(0.7), "close");
  assert.equal(matchLabel(0.95), "close");
  assert.equal(matchLabel(0.6), "related");
});

test("imageKind reads the first bytes, not the name or type", () => {
  assert.equal(imageKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "jpeg");
  assert.equal(imageKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), "png");
  assert.equal(imageKind(Buffer.concat([Buffer.from("RIFF"), Buffer.from([1, 2, 3, 4]), Buffer.from("WEBPVP8 ")])), "webp");
  assert.equal(imageKind(Buffer.from("GIF89a-not-allowed")), null);
  assert.equal(imageKind(Buffer.from("RIFF....WAVEfmt ")), null);
  assert.equal(imageKind(Buffer.from("hello world, definitely not an image")), null);
  assert.equal(imageKind(Buffer.alloc(0)), null);
});
