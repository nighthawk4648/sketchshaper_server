import test from "node:test";
import assert from "node:assert/strict";
import {
  cachedTextureList,
  listTextures,
  refreshTextureList,
  slugify,
  textureSizeText,
  textureSlug,
  textureThumbnail,
  textureUrls,
} from "./polyhaven.mjs";

const raw = (name, category, download_count = 0, extra = {}) => ({ name, category, download_count, ...extra });
const catalog = {
  plywood: raw("Plywood", "Wood/Plywood/Birch", 50, { type: 1 }),
  oak_veneer_01: raw("Oak Veneer 01", "Wood/Veneer/Oak Veneer", 90),
  oak_veneer_02: raw("Oak Veneer 02", "Wood/Veneer/Oak Veneer", 20),
  rock_wall: raw("Rock Wall", "Stone/Rock/Rough", 20),
  pine_bark: raw("Pine Bark", "Wood/Bark/Pine", 999),
  forest_floor_01: raw("Forest Floor", "Ground & Terrain/Forest Floor/Leaves", 999),
  book_pattern: raw("Book Pattern", "Paper & Card/Book/Cover", 999),
  new_stuff: raw("New Stuff", "Mystery/Thing/Odd", 1),
  broken: { category: "Wood/Veneer" },
  no_category: { name: "No category" },
  empty: null,
};
const list = listTextures(catalog);
const ids = (items) => items.map((t) => t.id);

test("slug lowercases and trims separators", () => {
  assert.equal(textureSlug("oak_veneer_01"), "oak-veneer-01");
  assert.equal(textureSlug("__Rock  Wall!!"), "rock-wall");
});

test("slugify is the website's: unnamed for bad input, dashes for the rest", () => {
  assert.equal(slugify("Fabric & Leather"), "fabric-leather");
  assert.equal(slugify(" Textures "), "textures");
  assert.equal(slugify(null), "unnamed");
  assert.equal(slugify(), "unnamed");
});

test("listTextures drops excluded groups and ids, and malformed entries", () => {
  assert.deepEqual(ids(list), ["oak_veneer_01", "plywood", "oak_veneer_02", "rock_wall", "new_stuff"]);
  assert.deepEqual(listTextures(null), []);
});

test("listTextures sorts by downloads, ties by id, and adds slug and sub", () => {
  assert.deepEqual(ids(list).slice(2, 4), ["oak_veneer_02", "rock_wall"]); // both 20 downloads
  assert.deepEqual(ids(listTextures(Object.fromEntries(Object.entries(catalog).reverse()))), ids(list));
  const [first] = list;
  assert.equal(first.slug, "oak-veneer-01");
  assert.equal(first.sub, "wood");
});

test("listTextures sorts by downloads, no texture is pinned first", () => {
  const sorted = listTextures({
    popular: raw("Popular", "Stone/Rock/Rough", 500),
    plywood: raw("Plywood", "Wood/Plywood/Birch", 1),
    oak_veneer_01: raw("Oak Veneer 01", "Wood/Veneer/Oak Veneer", 2),
  });
  assert.deepEqual(ids(sorted), ["popular", "oak_veneer_01", "plywood"]);
});

test("every category rule maps to its sub-category, first match wins", () => {
  const cases = {
    "Stone/Slabs & Tiles/Marble": "marble",
    "Stone/Slabs & Tiles/Granite": "tiles",
    "Stone/Slabs & Tiles/Marble Tiles": "tiles", // third level must be exactly Marble
    "Stone/Rock/Rough": "stones",
    "Brick & Block/Brick/Red": "brick",
    "Concrete/Floor/Worn": "concrete",
    "Paper & Card/Paper/Plain": "concrete",
    "Wood/Veneer/Oak": "wood",
    "Textiles & Leather/Leather/Brown": "fabric-leather",
    "Ceramic/Tiles/White": "tiles",
    "Metal/Plate/Dark": "metal",
    "Ground & Terrain/Grass/Leafy": "ground",
    "Asphalt & Bitumen/Road/Clean": "asphalt",
    "Plastic & Rubber/Rubber/Athletic Track Surfaces": "asphalt",
    "Plastic & Rubber/Rubber/Mat": "tiles",
    "Plastic & Rubber/Vinyl & Linoleum/Floor": "tiles",
    "Organic/Cork/Board": "tiles",
    "Plastic & Rubber/Plastic/Smooth": "new-textures",
    "Mystery/Thing/Odd": "new-textures",
  };
  const result = listTextures(Object.fromEntries(Object.entries(cases).map(([c], i) => [`t${i}`, raw(`T${i}`, c)])));
  for (const [category, sub] of Object.entries(cases)) {
    assert.equal(result.find((t) => t.category === category).sub, sub, category);
  }
});

test("textureThumbnail sets the size and keeps the other params", () => {
  const texture = { thumbnail_url: "https://cdn.polyhaven.com/asset_img/thumbs/a.png?width=256&height=256&format=webp&v=abc" };
  const url = new URL(textureThumbnail(texture, 1024));
  assert.equal(url.searchParams.get("width"), "1024");
  assert.equal(url.searchParams.get("height"), "1024");
  assert.equal(url.searchParams.get("format"), "webp");
  assert.equal(url.searchParams.get("v"), "abc");
});

test("textureThumbnail rejects other hosts and missing urls", () => {
  assert.equal(textureThumbnail({ thumbnail_url: "https://evil.example/a.png" }, 1024), "");
  assert.equal(textureThumbnail({}, 1024), "");
});

test("textureSizeText uses cm below 10 m and metres from 10 m up", () => {
  assert.equal(textureSizeText([1830.0000429153442, 1830.0000429153442]), "183 × 183 cm");
  assert.equal(textureSizeText([1234, 500]), "123.4 × 50 cm");
  assert.equal(textureSizeText([30000, 30000]), "30 × 30 m");
  assert.equal(textureSizeText([9999, 9999]), "999.9 × 999.9 cm");
  assert.equal(textureSizeText(undefined), "");
});

// refreshTextureList keeps module state, so these run in order. fetch and console.error are stubbed
const realFetch = globalThis.fetch;
const realError = console.error;
let respond;
let logged = [];
test.before(() => {
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "https://api.polyhaven.com/assets?t=textures");
    assert.equal(options.headers["User-Agent"], "SketchShaper/1.0");
    return respond();
  };
  console.error = (line) => logged.push(line);
});
test.after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

test("refreshTextureList returns null and logs one line when there never was a good list", async () => {
  respond = () => new Response("no", { status: 503 });
  assert.equal(await refreshTextureList(), null);
  assert.equal(cachedTextureList(), null);
  assert.deepEqual(logged, ["[search] Poly Haven list failed: status 503"]);
});

test("refreshTextureList stores and returns the list", async () => {
  respond = () => new Response(JSON.stringify(catalog));
  const fresh = await refreshTextureList();
  assert.deepEqual(ids(fresh), ids(list));
  assert.equal(cachedTextureList(), fresh);
});

test("refreshTextureList keeps the last good list when the fetch fails, errors, or is empty", async () => {
  const good = cachedTextureList();
  for (const failing of [
    () => new Response("no", { status: 500 }),
    () => { throw new Error("network down"); },
    () => new Response("{}"),
  ]) {
    respond = failing;
    assert.equal(await refreshTextureList(), good);
    assert.equal(cachedTextureList(), good);
  }
  assert.equal(logged.length, 4);
});

test("textureUrls builds the website's texture addresses and skips sub-categories the site lacks", () => {
  const list = listTextures({
    oak_veneer_01: raw("Oak Veneer 01", "Wood/Veneer/Oak Veneer", 5),
    red_brick: raw("Red Brick", "Brick & Block/Brick", 3),
  });
  const categories = [
    { name: "SketchUp 3D models", slug: "sketchup-3d-models", sub_categories: [{ name: "Wood", slug: "wood-models" }] },
    { name: "Textures", slug: null, sub_categories: [{ name: "Wood", slug: null }] },
  ];
  assert.deepEqual(textureUrls(categories, list, "https://example.com"), ["https://example.com/textures/wood/oak-veneer-01-texture"]);
  assert.deepEqual(textureUrls([], list, "https://example.com"), []);
  assert.deepEqual(textureUrls(categories, null, "https://example.com"), []);
});
