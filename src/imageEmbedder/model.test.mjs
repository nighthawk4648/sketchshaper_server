import test from "node:test";
import assert from "node:assert/strict";
import { flattenOnWhite, normalize } from "./model.mjs";

test("a fully transparent pixel becomes white, half alpha mixes with white", () => {
  const rgb = flattenOnWhite(new Uint8ClampedArray([10, 20, 30, 0, 0, 0, 0, 128, 0, 0, 0, 255]), 3, 1);
  assert.deepEqual([...rgb.slice(0, 3)], [255, 255, 255]);
  assert.deepEqual([...rgb.slice(3, 6)], [127, 127, 127]); // 255 * (1 - 128/255), rounded by the clamped array
  assert.deepEqual([...rgb.slice(6, 9)], [0, 0, 0]); // opaque stays as it is
});

test("normalize scales a vector to length 1", () => {
  const v = normalize([3, 4, 12]);
  assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-12);
  assert.ok(Math.abs(v[0] - 3 / 13) < 1e-12);
});
