// Fingerprints of the catalog's pictures: stored in the database, filled by the embedder, sent to Meilisearch as _vectors.image
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "../../db/prisma.mjs";
import { EMBED_MODEL } from "../../imageEmbedder/model.mjs";
import { cachedTextureList, textureThumbnail } from "./polyhaven.mjs";
import { embedImage } from "./image.embedder.mjs";
import { syncAssets, rebuildSoon } from "./search.indexer.mjs";

const UPLOADS = fileURLToPath(new URL("../../../uploads", import.meta.url));

// Float32, little-endian
export function toBytes(vector) {
  const bytes = Buffer.alloc(vector.length * 4);
  vector.forEach((x, i) => bytes.writeFloatLE(x, i * 4));
  return bytes;
}

export function fromBytes(buffer) {
  const bytes = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4));
}

// Meilisearch rejects a document without _vectors.image, so a missing fingerprint is an explicit null
export function withVectors(docs, vectors) {
  for (const doc of docs) doc._vectors = { image: vectors.get(doc.uid) ?? null };
  return docs;
}

// uid to vector, only for fingerprints made by the current model
export async function loadVectors() {
  const rows = await prisma.imageVector.findMany({ where: { model: EMBED_MODEL }, select: { uid: true, vector: true } });
  return new Map(rows.map((row) => [row.uid, fromBytes(row.vector)]));
}

// --- Filler ---

let running = null;
let queued = null; // what the next run covers: { ids: Set } or { ids: null } for everything
let needsFill = false;
export const fillNeeded = () => needsFill;

async function readCover(cover) {
  if (path.basename(cover) !== cover || cover.includes("..")) throw new Error("cover is not a plain file name");
  return readFile(path.join(UPLOADS, cover));
}

async function fetchThumbnail(url) {
  const res = await fetch(url, { headers: { "User-Agent": "SketchShaper/1.0" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function fillOnce(ids) {
  if (!ids) needsFill = false;
  const assets = await prisma.asset.findMany({ ...(ids && { where: { id: { in: ids } } }), select: { id: true, cover: true } });
  const list = ids ? null : cachedTextureList(); // null on a Poly Haven outage
  const ownItems = assets.map((a) => ({ uid: `asset-${a.id}`, source: a.cover, bytes: () => readCover(a.cover) }));
  const textureItems = (list ?? []).flatMap((t) => {
    const url = textureThumbnail(t, 256);
    return url ? [{ uid: `ph-${t.slug}`, source: url, bytes: () => fetchThumbnail(url) }] : [];
  });
  const rows = new Map((await prisma.imageVector.findMany({ select: { uid: true, source: true, model: true } })).map((row) => [row.uid, row]));

  // Returns the uids it made, or stops (needsFill) when the embedder is unavailable
  const embedEach = async (items) => {
    const made = [];
    for (const item of items) {
      const row = rows.get(item.uid);
      if (row?.source === item.source && row.model === EMBED_MODEL) continue;
      try {
        const { model, vector } = await embedImage(await item.bytes());
        const data = { source: item.source, model, vector: toBytes(vector) };
        await prisma.imageVector.upsert({ where: { uid: item.uid }, create: { uid: item.uid, ...data }, update: data });
        made.push(item.uid);
      } catch (error) {
        if (error.code === "embedder_down" || error.code === "embedder_busy") {
          needsFill = true;
          console.error(`[image-search] embedder unavailable (${error.code}), will retry`);
          break;
        }
        console.error(`[image-search] skipped ${item.uid}: ${error.message}`);
      }
    }
    return made;
  };

  // Own covers first and searchable right away; the first run's ~800 textures take minutes
  const ownMade = await embedEach(ownItems);
  // The sync asks for another fill of these ids, which finds nothing to do
  if (ownMade.length) await syncAssets(ownMade.map((uid) => Number(uid.slice(6))));
  const texturesMade = needsFill ? [] : await embedEach(textureItems);
  if (texturesMade.length) rebuildSoon();

  if (!ids) {
    const live = new Set([...assets.map((a) => `asset-${a.id}`), ...(list ?? []).map((t) => `ph-${t.slug}`)]);
    const stale = [...rows.keys()].filter((uid) => !live.has(uid) && (uid.startsWith("asset-") || (list && uid.startsWith("ph-"))));
    if (stale.length) await prisma.imageVector.deleteMany({ where: { uid: { in: stale } } });
  }
}

// One run at a time. A call during a run asks for one more run afterwards (ids are merged). Never rejects.
export function fillVectors({ ids } = {}) {
  if (running) {
    queued = queued?.ids === null || !ids ? { ids: null } : { ids: new Set([...(queued?.ids ?? []), ...ids]) };
    return running;
  }
  running = (async () => {
    try {
      let job = { ids: ids ?? null };
      while (job) {
        queued = null;
        await fillOnce(job.ids && [...job.ids]);
        job = queued;
      }
    } catch (error) {
      console.error(`[image-search] fill failed: ${error.message}`);
    } finally {
      running = null;
    }
  })();
  return running;
}
