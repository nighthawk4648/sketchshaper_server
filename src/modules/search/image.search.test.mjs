import test from "node:test";
import assert from "node:assert/strict";
import { toMeiliScore, toCosine, matchLabel, imageKind, leaderFirst, labelVerdict } from "./image.search.mjs";
import labels from "./imageLabels.json" with { type: "json" };

test("leaderFirst: the sub-category with the biggest score sum in the top hits goes first, order kept", () => {
  const hit = (id, sub, cosine) => ({ cosine, doc: { id, sub_category_id: sub } });
  // chairs win on sum (0.71 + 0.70 > 0.75) though a sofa is the single best
  const hits = [hit(1, "sofa", 0.75), hit(2, "chair", 0.71), hit(3, "chair", 0.70), hit(4, "sofa", 0.62), hit(5, "chair", 0.61)];
  assert.deepEqual(leaderFirst(hits).map((h) => h.doc.id), [2, 3, 5, 1, 4]);
  // only the first `top` hits vote
  assert.deepEqual(leaderFirst(hits, 1).map((h) => h.doc.id), [1, 4, 2, 3, 5]);
  assert.deepEqual(leaderFirst([]), []);
});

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

test("labelVerdict: missing or off only when the best word beats the best word of another kind by the margin", () => {
  const query = [1, 0];
  const labels = (missingScore, haveScore, topKind = "missing") => [
    { name: "mirror", kind: topKind, plural: "mirrors", vector: [missingScore, 0] },
    { name: "sofa", kind: "have", vector: [haveScore, 0] },
  ];
  const sure = labelVerdict(query, labels(0.8, 0.7));
  assert.deepEqual([sure.name, sure.kind, sure.plural, sure.verdict], ["mirror", "missing", "mirrors", "missing"]);
  assert.ok(Math.abs(sure.margin - 0.1) < 1e-9);
  assert.equal(labelVerdict(query, labels(0.8, 0.79)).verdict, "go"); // margin 0.01 is under 0.02
  assert.equal(labelVerdict(query, labels(0.8, 0.7, "off")).verdict, "off");
  const have = labelVerdict(query, labels(0.7, 0.8));
  assert.deepEqual([have.name, have.kind, have.verdict], ["sofa", "have", "go"]);
});

test("the word list: bathtubs, windows and doors are in the catalog, televisions are not", () => {
  const kindOf = (name) => labels.find((label) => label.name === name)?.kind;
  assert.deepEqual(["bathtub", "window", "door", "television"].map(kindOf), ["have", "have", "have", "missing"]);
});
