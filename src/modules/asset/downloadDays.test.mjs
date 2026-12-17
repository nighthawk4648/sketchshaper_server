import test from "node:test";
import assert from "node:assert/strict";
import { fillDownloadDays } from "./downloadDays.mjs";

const today = new Date("2026-12-17T15:30:00Z");
const row = (day, count) => ({ day: new Date(`${day}T00:00:00Z`), count });

test("no rows gives an empty list", () => {
  assert.deepEqual(fillDownloadDays([], today), []);
});

test("starts at the first row and fills the gap days with zeros", () => {
  assert.deepEqual(fillDownloadDays([row("2026-12-14", 5), row("2026-12-16", 2)], today), [
    { day: "2026-12-14", count: 5 },
    { day: "2026-12-15", count: 0 },
    { day: "2026-12-16", count: 2 },
    { day: "2026-12-17", count: 0 },
  ]);
});

test("rows older than 30 days: the window starts 29 days before today", () => {
  const out = fillDownloadDays([row("2026-10-01", 9), row("2026-11-20", 4)], today);
  assert.equal(out.length, 30);
  assert.equal(out[0].day, "2026-11-18");
  assert.equal(out.at(-1).day, "2026-12-17");
  assert.equal(out.find((d) => d.day === "2026-11-20").count, 4);
});

test("days are YYYY-MM-DD strings in order, also across a year end", () => {
  const out = fillDownloadDays([row("2026-12-29", 1)], new Date("2027-01-02T00:00:00Z"));
  assert.deepEqual(out.map((d) => d.day), ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});

test("clipToFirst false fills every day, even before the first row", () => {
  const out = fillDownloadDays([row("2026-12-10", 2)], today, 30, { clipToFirst: false });
  assert.equal(out.length, 30);
  assert.equal(out[0].day, "2026-11-18");
  assert.equal(out.find((d) => d.day === "2026-12-10").count, 2);
  assert.equal(out.filter((d) => d.count === 0).length, 29);
});

test("no rows and clipToFirst false gives 30 zero days", () => {
  const out = fillDownloadDays([], today, 30, { clipToFirst: false });
  assert.equal(out.length, 30);
  assert.ok(out.every((d) => d.count === 0));
  assert.equal(out.at(-1).day, "2026-12-17");
});
