import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../db/prisma.mjs";
import { downloadsBefore, purgeDownloads, recordDownload } from "./downloads.mjs";

// Uses the local dev database: throwaway rows, removed at the end
const stamp = Date.now();
const category = await prisma.category.create({ data: { name: `log-test-${stamp}`, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: `log-test-${stamp}`, short_description: "t", category_id: category.id } });
const asset = await prisma.asset.create({ data: { name: "logged", cover: "x.jpg", resolution: "x", size: "x", sub_category_id: sub.id } });
const member = await prisma.siteUser.create({ data: { email: `log-test-${stamp}@example.test` } });

test.after(async () => {
  await prisma.category.delete({ where: { id: category.id } }); // cascades to the model and its rows
  await prisma.siteUser.delete({ where: { id: member.id } });
  await prisma.$disconnect();
});

const DAY = 86400_000;
const mine = { site_user_id: member.id };
const count = () => prisma.assetDownload.count({ where: mine });
const record = (source = "website") => recordDownload({ siteUserId: member.id, assetId: asset.id, source });
const age = (ms) => prisma.assetDownload.updateMany({ where: mine, data: { created_at: new Date(Date.now() - ms) } });
const clear = () => prisma.assetDownload.deleteMany({ where: mine });

test("one row per member, model and source in 10 minutes, even for requests at the same moment", async () => {
  await Promise.all([record(), record(), record()]);
  assert.equal(await count(), 1);
  await age(9 * 60_000);
  await record();
  assert.equal(await count(), 1);
  await record("extension");
  assert.equal(await count(), 2);
  await age(11 * 60_000);
  await record();
  assert.equal(await count(), 3);
});

test("a record that cannot be written is only logged", async (t) => {
  const real = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args[0]);
  t.after(() => (console.error = real));
  await recordDownload({ siteUserId: member.id, assetId: 999999999, source: "website" });
  assert.deepEqual(logged, ["[download-log]"]);
});

test("the purge removes rows older than 30 days", async () => {
  assert.equal(downloadsBefore(new Date("2026-12-31T00:00:00Z")).toISOString(), "2026-12-01T00:00:00.000Z");
  await clear();
  for (const days of [29, 31]) {
    await prisma.assetDownload.create({ data: { ...mine, asset_id: asset.id, source: "website", created_at: new Date(Date.now() - days * DAY) } });
  }
  await purgeDownloads(mine); // limited to this run's rows
  const left = await prisma.assetDownload.findMany({ where: mine });
  assert.equal(left.length, 1);
  assert.ok(Date.now() - left[0].created_at.getTime() < 30 * DAY);
});

test("rows go with the account", async () => {
  const gone = await prisma.siteUser.create({ data: { email: `log-test-${stamp}-gone@example.test` } });
  await recordDownload({ siteUserId: gone.id, assetId: asset.id, source: "website" });
  await prisma.siteUser.delete({ where: { id: gone.id } });
  assert.equal(await prisma.assetDownload.count({ where: { site_user_id: gone.id } }), 0);
});
