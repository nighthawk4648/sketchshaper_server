// Keeps the Meilisearch index current: a full rebuild with no downtime, plus small syncs of single assets.
import { prisma } from "../../db/prisma.mjs";
import { client, INDEX } from "./search.client.mjs";
import { CATALOG_SETTINGS, GROUPS_SETTINGS } from "./search.config.mjs";
import { toAssetDocument, textureDocuments, groupDocuments } from "./search.documents.mjs";
import { refreshTextureList, cachedTextureList } from "./polyhaven.mjs";
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { TAG } from "../../utils/cacheTags.mjs";
import { withVectors, loadVectors, fillVectors, fillNeeded } from "./image.vectors.mjs";
import { embedderHealthy } from "./image.embedder.mjs";

const WAIT = { timeout: 120_000 };
const PRIMARY_KEY = "uid";
const log = (error) => console.error(`[search] rebuild failed: ${error.message}`);

// Waits for a Meilisearch task and throws when it failed
async function wait(enqueued) {
  const task = await enqueued.waitTask(WAIT);
  if (task.status !== "succeeded") throw Object.assign(new Error(task.error?.message ?? `task ${task.status}`), { code: task.error?.code });
  return task;
}

export function loadAssetRows(ids) {
  return prisma.asset.findMany({
    ...(ids && { where: { id: { in: ids } } }),
    select: {
      id: true, name: true, slug: true, cover: true, cover_alt: true, resolution: true, size: true,
      access_type: true, download_count: true, keywords: true, short_description: true,
      sub_category: { select: { id: true, name: true, slug: true, category: { select: { id: true, name: true, slug: true } } } },
      file: { select: { file_size: true } },
    },
  });
}

export function loadCategories() {
  return prisma.category.findMany({
    select: { id: true, name: true, slug: true, sub_categories: { select: { id: true, name: true, slug: true } } },
  });
}

export async function buildAllDocuments({ fetchTextures }) {
  const [rows, categories, vectors] = await Promise.all([loadAssetRows(), loadCategories(), loadVectors()]);
  const list = fetchTextures ? await refreshTextureList() : cachedTextureList();
  return {
    catalog: withVectors([...rows.map(toAssetDocument), ...(list ? textureDocuments(list, categories) : [])], vectors),
    groups: groupDocuments(categories),
    texturesOk: Boolean(list),
  };
}

// Fills "<index>_next" and swaps it in, so searches never see a half-built index
export async function writeIndexes({ catalog, groups }) {
  const targets = [
    [INDEX.catalog, CATALOG_SETTINGS, catalog],
    [INDEX.groups, GROUPS_SETTINGS, groups],
  ];
  for (const [live] of targets) await client.deleteIndexIfExists(`${live}_next`);
  for (const [live, settings, docs] of targets) {
    await wait(client.createIndex(`${live}_next`, { primaryKey: PRIMARY_KEY }));
    await wait(client.index(`${live}_next`).updateSettings(settings));
    await wait(client.index(`${live}_next`).addDocuments(docs));
  }
  for (const [live] of targets) {
    // The swap needs both indexes; an "already exists" failure is fine
    await client.createIndex(live, { primaryKey: PRIMARY_KEY }).waitTask(WAIT);
  }
  await wait(client.swapIndexes(targets.map(([live]) => ({ indexes: [live, `${live}_next`] }))));
  for (const [live] of targets) await client.deleteIndexIfExists(`${live}_next`);
}

// A Poly Haven outage must never empty the textures: keep the ones already in the live index
async function liveTextureDocuments() {
  try {
    const { results } = await client.index(INDEX.catalog).getDocuments({ filter: 'source = "polyhaven"', limit: 10000 });
    return results;
  } catch (error) {
    // An index made by a sync before any rebuild has no settings, and no textures either
    if (["index_not_found", "invalid_document_filter"].includes(error.cause?.code)) return [];
    throw error;
  }
}

const dirty = new Set(); // asset ids synced while a rebuild ran: the rebuild may have missed them
let running = null;
let again = false;
let needsRebuild = false;

async function rebuildOnce() {
  const started = Date.now();
  const { catalog, groups, texturesOk } = await buildAllDocuments({ fetchTextures: true });
  if (!texturesOk) catalog.push(...withVectors(await liveTextureDocuments(), await loadVectors())); // the live documents come back without their vectors
  await writeIndexes({ catalog, groups });
  const ids = [...dirty];
  dirty.clear();
  if (ids.length) await syncNow(ids);
  const textures = catalog.filter((doc) => doc.source === "polyhaven").length;
  revalidateFrontend([TAG.catalog]); // after the swap, so the website never caches the old results again
  console.log(`[search] rebuilt: ${catalog.length} items (${textures} textures) in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return { items: catalog.length, textures };
}

// One rebuild at a time. A call during a run asks for one more run afterwards.
export function rebuildAll() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      let result;
      do {
        again = false;
        result = await rebuildOnce();
      } while (again);
      needsRebuild = false;
      fillVectors();
      return result;
    } catch (error) {
      needsRebuild = true;
      throw error;
    } finally {
      running = null;
    }
  })();
  return running;
}

async function syncNow(ids) {
  const rows = await loadAssetRows(ids);
  const found = new Set(rows.map((row) => row.id));
  const index = client.index(INDEX.catalog);
  const tasks = [];
  // addDocuments replaces whole documents; ids with no row were deleted
  if (rows.length) tasks.push(index.addDocuments(withVectors(rows.map(toAssetDocument), await loadVectors()), { primaryKey: PRIMARY_KEY }));
  const gone = ids.filter((id) => !found.has(id));
  if (gone.length) tasks.push(index.deleteDocuments(gone.map((id) => `asset-${id}`)));
  for (const task of tasks) await wait(task);
  revalidateFrontend([TAG.catalog]); // only now is the change searchable
}

// Never rejects: on failure the next 60 s check does a full rebuild
export async function syncAssets(ids) {
  const list = [...new Set(Array.from(ids ?? [], (id) => parseInt(id)).filter((id) => !Number.isNaN(id)))];
  if (!list.length) return;
  if (running) list.forEach((id) => dirty.add(id));
  try {
    await syncNow(list);
  } catch (error) {
    console.error(`[search] sync failed: ${error.message}`);
    needsRebuild = true;
  }
  fillVectors({ ids: list });
}

let soon = null;
// For category changes, which rename or move many items and are rare
export function rebuildSoon() {
  clearTimeout(soon);
  soon = setTimeout(() => rebuildAll().catch(log), 5000);
  soon.unref();
}

export function startSearchIndexing() {
  const run = () => rebuildAll().catch(log);
  setTimeout(run, 2000).unref();
  setInterval(run, 24 * 60 * 60 * 1000).unref();
  setInterval(async () => {
    if (needsRebuild && !running && (await client.isHealthy())) run();
    if (fillNeeded() && (await embedderHealthy())) fillVectors();
  }, 60_000).unref();
}
