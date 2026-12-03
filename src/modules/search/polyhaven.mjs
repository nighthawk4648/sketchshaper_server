// Copied from the website's src/utils/polyhaven.js (and its src/utils/slugify.js); keep the lists identical until one owner is chosen.
// Never index Poly Haven's description or tags: their text is copyrighted and their tags are unreliable.

const API = "https://api.polyhaven.com";
const THUMBNAIL_ORIGIN = "https://cdn.polyhaven.com";

export const slugify = (text = "unnamed") => {
  if (!text || typeof text !== "string") return "unnamed";

  return text
    .replace(/\s+/g, "-")
    .replace(/[^\w-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .toLowerCase()
    .replace(/\//g, "-");
};

// Not tileable or not useful for SketchUp materials
const EXCLUDED_GROUPS = new Set([
  "Ground & Terrain/Forest Floor",
  "Ground & Terrain/Regolith",
  "Ground & Terrain/Snow",
  "Wood/Bark",
  "Organic/Food",
  "Plastic & Rubber/Foam",
]);
// These have no standard color (Diffuse) map, so the download would be empty
const EXCLUDED_IDS = new Set([
  "book_pattern",
  "church_bricks_02",
  "fabric_pattern_05",
  "fabric_pattern_07",
  "leather_red_02",
  "leather_red_03",
]);

// First match wins. Keys are slugify(name) of the site's own Textures sub-categories (IDs and slugs differ per environment)
const SUB_RULES = [
  ["Stone/Slabs & Tiles/Marble", "marble"],
  ["Stone/Slabs & Tiles", "tiles"],
  ["Stone", "stones"],
  ["Brick & Block", "brick"],
  ["Concrete", "concrete"],
  ["Paper & Card", "concrete"],
  ["Wood", "wood"],
  ["Textiles & Leather", "fabric-leather"],
  ["Ceramic", "tiles"],
  ["Metal", "metal"],
  ["Ground & Terrain", "ground"],
  ["Asphalt & Bitumen", "asphalt"],
  ["Plastic & Rubber/Rubber/Athletic Track Surfaces", "asphalt"],
  ["Organic", "tiles"],
  ["Plastic & Rubber/Rubber", "tiles"],
  ["Plastic & Rubber/Vinyl & Linoleum", "tiles"],
];
const subFor = (category) =>
  SUB_RULES.find(([prefix]) => category === prefix || category.startsWith(`${prefix}/`))?.[1] ?? "new-textures";

// Only these may be indexed and are in the sitemap; add about 50 at a time. Keyed by sub-category
export const INDEXED = {
  wood: ["plywood", "laminate-floor-02", "wood-table-001", "oak-veneer-01", "wood-floor", "dark-wood", "kitchen-wood", "synthetic-wood", "wood-floor-deck", "laminate-floor-03", "rosewood-veneer1"],
  brick: ["red-brick", "red-brick-03", "brick-4", "brick-wall-001", "castle-brick-02-red", "large-floor-tiles-02", "stone-brick-wall-001", "pavement-02"],
  concrete: ["concrete-floor-worn-001", "beige-wall-001", "painted-plaster-wall", "white-plaster-02", "concrete-floor-02", "grey-plaster", "gravel-embedded-concrete", "concrete-wall-007"],
  marble: ["marble-01", "floor-tiles-06"],
  tiles: ["granite-tile", "stone-tiles-02", "large-grey-tiles", "tiled-floor-001", "floor-tiles-08", "long-white-tiles", "marble-mosaic-tiles", "clay-roof-tiles-02"],
  stones: ["rustic-stone-wall-02"],
  "fabric-leather": ["brown-leather", "leather-white", "velour-velvet", "rough-linen", "crepe-satin", "ribbed-corduroy", "curly-teddy-natural"],
  metal: ["metal-plate", "corrugated-iron"],
  asphalt: ["clean-asphalt"],
  ground: ["leafy-grass", "gravelly-sand"],
};
export const INDEXED_SLUGS = new Set(Object.values(INDEXED).flat());

export const textureSlug = (id) =>
  String(id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const twoLevelGroup = (category) => category.split("/").slice(0, 2).join("/");

// textures = the /assets?t=textures object. Indexed first (so the list page links to the indexed pages),
// then most downloaded, ties by id for a stable order
export function listTextures(textures) {
  const list = [];
  for (const [id, texture] of Object.entries(textures ?? {})) {
    if (typeof texture?.name !== "string" || typeof texture.category !== "string") continue;
    if (EXCLUDED_IDS.has(id) || EXCLUDED_GROUPS.has(twoLevelGroup(texture.category))) continue;
    list.push({ ...texture, id, slug: textureSlug(id), sub: subFor(texture.category) });
  }
  return list.sort(
    (a, b) =>
      INDEXED_SLUGS.has(b.slug) - INDEXED_SLUGS.has(a.slug) ||
      (b.download_count ?? 0) - (a.download_count ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export function textureThumbnail(texture, size) {
  try {
    const url = new URL(texture?.thumbnail_url);
    if (url.origin !== THUMBNAIL_ORIGIN) return "";
    url.searchParams.set("width", size);
    url.searchParams.set("height", size);
    return url.toString();
  } catch {
    return "";
  }
}

// dimensions are millimetres [w, h], often floats like 1830.0000429
export function textureSizeText(dimensions) {
  const [w, h] = dimensions ?? [];
  if (!(w > 0) || !(h > 0)) return "";
  const metres = Math.max(w, h) >= 10000;
  const fmt = (mm) => Math.round((mm / (metres ? 1000 : 10)) * 10) / 10;
  return `${fmt(w)} × ${fmt(h)} ${metres ? "m" : "cm"}`;
}

let lastGood = null;

// Fetches the list and keeps it. Never throws: on failure it returns the last good list, or null.
export async function refreshTextureList() {
  try {
    const response = await fetch(`${API}/assets?t=textures`, {
      headers: { "User-Agent": "SketchShaper/1.0" }, // their terms ask for a name
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const list = listTextures(await response.json());
    if (!list.length) throw new Error("empty list");
    lastGood = list;
    return list;
  } catch (error) {
    console.error(`[search] Poly Haven list failed: ${error.message}`);
    return lastGood;
  }
}

export const cachedTextureList = () => lastGood;
