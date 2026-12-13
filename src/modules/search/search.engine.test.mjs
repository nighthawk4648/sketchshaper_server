import test from "node:test";
import assert from "node:assert/strict";

// Integration test against the local Meilisearch, in indexes with a unique test prefix that are deleted at the end
const HOST = "http://127.0.0.1:7700";
const up = await fetch(`${HOST}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
const skip = up ? false : `Meilisearch is not running at ${HOST}`;
const t = (name, fn) => test(name, { skip }, fn);

let mods = {};
if (up) {
  process.env.SEARCH_INDEX_PREFIX = `test_${Date.now()}_${process.pid}_`;
  const [client, documents, indexer, service, query, polyhaven, db, vectors] = await Promise.all([
    import("./search.client.mjs"),
    import("./search.documents.mjs"),
    import("./search.indexer.mjs"),
    import("./search.service.mjs"),
    import("./search.query.mjs"),
    import("./polyhaven.mjs"),
    import("../../db/prisma.mjs"),
    import("./image.vectors.mjs"),
  ]);
  mods = { ...client, ...documents, ...indexer, ...service, ...query, ...polyhaven, withVectors: vectors.withVectors, prisma: db.prisma };
}

const categories = [
  { id: 1, name: "Furniture", slug: "furniture", sub_categories: [
    { id: 10, name: "Sofas", slug: "sofas" },
    { id: 11, name: "Chairs", slug: "chairs" },
    { id: 12, name: "Beds", slug: "beds" },
    { id: 13, name: "Tables", slug: "tables" },
  ] },
  { id: 2, name: "Textures", slug: "textures", sub_categories: [{ id: 20, name: "Wood", slug: "wood" }, { id: 21, name: "Metal", slug: "metal" }] },
];
const sub = (id) => {
  const category = categories[0];
  return { ...category.sub_categories.find((s) => s.id === id), category: { id: category.id, name: category.name, slug: category.slug } };
};
const MB = 1024 * 1024;
const row = (id, name, subId, extra = {}) => ({
  id, name, slug: name.toLowerCase().replace(/\s+/g, "-"), cover: `${id}.jpg`, cover_alt: null, resolution: "2K", size: "1 MB",
  access_type: "free", download_count: 0, keywords: "", short_description: "", sub_category: sub(subId), file: { file_size: BigInt(MB) }, ...extra,
});
const rows = [
  row(1, "Grey Sofa", 10, { keywords: "living room seating", short_description: "Modern upholstered three seater" }),
  row(2, "Oak Dining Chair", 11, { short_description: "Solid oak frame", download_count: 7 }),
  row(3, "Metal Dining Chair", 11, { short_description: "Black steel frame" }),
  row(4, "King Size Bed", 12, { access_type: "paid", short_description: "Scandinavian oak bed, shown with a bedside lamp" }),
  row(5, "Wooden Coffee Table", 13, { download_count: 40 }),
  row(6, "Low Poly Armchair", 11, { resolution: "lowpoly" }),
  row(7, "High Poly Armchair", 11, { resolution: "highpoly", access_type: "paid", file: { file_size: BigInt(50 * MB) } }),
  row(8, "Velvet Sofa", 10, { access_type: "paid", short_description: "Mid-century velvet sofa" }),
  row(9, "Glass Vase", 13, { short_description: "Clear glass" }),
  row(10, "Table Lamp", 13),
];
const listed = () => mods.listTextures({
  oak_veneer_01: { name: "Oak Veneer 01", category: "Wood/Veneer/Oak Veneer", download_count: 9, description: "A sofa texture", tags: ["sofa", "couch"] },
  metal_plate: { name: "Metal Plate", category: "Metal/Plate/Dark", download_count: 5 },
  plywood: { name: "Plywood", category: "Wood/Plywood/Birch", download_count: 1 },
});

const names = (data) => data.result.map((item) => item.name);
const params = (query) => {
  const parsed = mods.parseCatalogQuery({ limit: "48", ...query });
  assert.equal(parsed.error, undefined);
  return parsed.value;
};
const search = (query) => mods.catalogSearch(params(query));
const suggestFor = async (q) => ({ result: (await mods.suggest(q)).asset });

test.before(async () => {
  if (!up) return;
  const catalog = mods.withVectors([...rows.map(mods.toAssetDocument), ...mods.textureDocuments(listed(), categories)], new Map());
  assert.equal(catalog.length, 13);
  await mods.writeIndexes({ catalog, groups: mods.groupDocuments(categories) });
});

test.after(async () => {
  if (!up) return;
  await mods.client.deleteIndexIfExists(mods.INDEX.catalog);
  await mods.client.deleteIndexIfExists(mods.INDEX.groups);
  await mods.prisma.$disconnect();
});

t("a typo still finds the item", async () => {
  assert.ok(names(await search({ q: "chiar" })).includes("Oak Dining Chair"));
});

t("synonyms: couch finds a sofa whose text never says couch", async () => {
  const found = await search({ q: "couch" });
  assert.ok(names(found).includes("Grey Sofa"));
  assert.equal(JSON.stringify(mods.toAssetDocument(rows[0])).includes("couch"), false);
  assert.equal(found.fallback, false);
});

t("plurals: beds finds the bed", async () => {
  assert.ok(names(await search({ q: "beds" })).includes("King Size Bed"));
});

t("stop words are ignored", async () => {
  for (const q of ["sofa sketchup 3d model", "free sofa", "sofa free download"]) {
    const found = await search({ q });
    assert.deepEqual([...names(found)].sort(), ["Grey Sofa", "Velvet Sofa"], q);
    assert.equal(found.close_results, false, q);
  }
});

t("word order does not matter", async () => {
  assert.deepEqual(names(await search({ q: "chair oak" })), ["Oak Dining Chair"]);
});

t("all words are required first: wooden chair does not return the metal chair", async () => {
  const found = await search({ q: "wooden chair" });
  assert.ok(names(found).includes("Oak Dining Chair"));
  assert.equal(names(found).includes("Metal Dining Chair"), false);
  assert.equal(found.close_results, false);
});

t("close results: with no item having every word, items matching some come back", async () => {
  const found = await search({ q: "wooden spaceship" });
  assert.equal(found.close_results, true);
  assert.equal(found.sort, "best");
  assert.ok(names(found).includes("Oak Dining Chair"));
  assert.ok(names(found).includes("Wooden Coffee Table"));
  assert.equal(names(found).includes("Metal Dining Chair"), false);
});

t("names and tags come first: a description is searched only when they find nothing", async () => {
  // the bed's description mentions a lamp, but only the lamp's name counts while there is a name match
  assert.deepEqual(names(await search({ q: "lamp" })), ["Table Lamp"]);
  assert.deepEqual(names(await search({ q: "lamp", sort: "newest" })), ["Table Lamp"]);
  assert.deepEqual(names(await suggestFor("lamp")), ["Table Lamp"]);
  // "frame" is only in descriptions, so every field is searched
  assert.deepEqual([...names(await search({ q: "frame" }))].sort(), ["Metal Dining Chair", "Oak Dining Chair"]);
  assert.deepEqual([...names(await suggestFor("frame"))].sort(), ["Metal Dining Chair", "Oak Dining Chair"]);
  // facets follow the pass that was used
  assert.deepEqual((await search({ q: "lamp" })).facets.access, { free: 1 });
});

t("the pass depends on the words alone, not on the filters", async () => {
  // "lamp" has a name match (Table Lamp), so the bed's description is never searched, even inside the bed's sub-category
  assert.equal((await search({ q: "lamp", subcategory: "12" })).pagination.total, 0);
  const paid = await search({ q: "lamp", access: "paid" });
  assert.equal(paid.pagination.total, 0);
  assert.equal(paid.facets.access.free, 1); // the lamp, counted without the access filter
  // no strong match anywhere, so every field is searched inside the filter
  assert.deepEqual([...names(await search({ q: "frame", subcategory: "11" }))].sort(), ["Metal Dining Chair", "Oak Dining Chair"]);
  const close = await search({ q: "wooden spaceship", subcategory: "11" });
  assert.equal(close.close_results, true);
  assert.deepEqual(names(close), ["Oak Dining Chair"]);
});

t("filters: material, style, access, category and subcategory", async () => {
  assert.deepEqual(names(await search({ material: "glass" })), ["Glass Vase"]);
  assert.deepEqual([...names(await search({ material: "glass,leather" }))], ["Glass Vase"]);
  assert.deepEqual(names(await search({ style: "mid-century" })), ["Velvet Sofa"]);
  assert.deepEqual(names(await search({ access: "paid" })), ["Velvet Sofa", "High Poly Armchair", "King Size Bed"]);
  const furniture = await search({ category: "1" });
  assert.equal(furniture.pagination.total, 10);
  const textures = await search({ category: "2" });
  assert.equal(textures.pagination.total, 3);
  assert.deepEqual(names(await search({ subcategory: "10" })), ["Velvet Sofa", "Grey Sofa"]);
  assert.deepEqual(names(await search({ subcategory: "20", material: "wood" })), ["Oak Veneer 01", "Plywood"]);
});

t("disjunctive facets: the other values of an active facet still have counts", async () => {
  const found = await search({ material: "wood" });
  assert.ok(found.facets.material.wood >= 1);
  assert.equal(found.facets.material.metal, 2, "metal chair and metal plate");
  assert.deepEqual(Object.keys(found.facets), ["material", "style", "access"]);
  assert.ok(found.facets.access.free >= 1); // not filtered, so counted over the wood items
  assert.equal(found.facets.access.paid, 1);
  const paid = await search({ access: "paid" });
  assert.equal(paid.facets.access.free, 10); // counted without the access filter
  assert.equal(paid.facets.access.paid, 3);
});

t("pagination: limit 2, page 2", async () => {
  const second = await search({ limit: "2", page: "2" });
  assert.deepEqual(second.pagination, { total: 13, totalPage: 7, currentPage: 2, limit: 2 });
  assert.deepEqual(names(second), ["Velvet Sofa", "High Poly Armchair"]); // newest: ids 10, 9 | 8, 7
});

t("each sort lists own items before Poly Haven", async () => {
  const check = async (sort, firstOwn, texturesInOrder) => {
    const found = await search({ sort });
    assert.equal(found.sort, sort);
    const sources = found.result.map((item) => item.source);
    assert.deepEqual(sources, [...Array(10).fill("own"), ...Array(3).fill("polyhaven")], sort);
    assert.equal(found.result[0].name, firstOwn, sort);
    assert.deepEqual(names(found).slice(10), texturesInOrder, sort);
    return names(found);
  };
  const phOrder = ["Oak Veneer 01", "Metal Plate", "Plywood"]; // the list order: by downloads
  const newest = await check("newest", "Table Lamp", phOrder);
  assert.equal(newest[9], "Grey Sofa");
  const oldest = await check("oldest", "Grey Sofa", phOrder);
  assert.equal(oldest[9], "Table Lamp");
  const lowpoly = await check("lowpoly", "Low Poly Armchair", phOrder);
  assert.equal(lowpoly[9], "High Poly Armchair");
  const highpoly = await check("highpoly", "High Poly Armchair", phOrder);
  assert.equal(highpoly[9], "Low Poly Armchair");
  const popular = await check("popular", "Wooden Coffee Table", phOrder);
  assert.deepEqual(popular.slice(1, 3), ["Oak Dining Chair", "Table Lamp"]); // then newest among 0 downloads
});

t("Poly Haven textures match by name only, never by Poly Haven's description or tags", async () => {
  for (const q of ["sofa", "couch"]) {
    assert.equal((await search({ q })).result.some((item) => item.source === "polyhaven"), false, q);
  }
  const found = await search({ q: "oak veneer" });
  assert.deepEqual(names(found), ["Oak Veneer 01"]);
  assert.deepEqual(Object.keys(found.result[0]).sort(), ["access_type", "id", "name", "size", "source", "sub_category", "texture_slug", "thumbnail"]);
});

t("suggest: couch gives the Sofas sub-category and card-shaped items", async () => {
  const found = await mods.suggest("couch");
  assert.equal(found.fallback, false);
  assert.deepEqual(found.subCategory, [{ id: 10, name: "Sofas", slug: "sofas", category: { id: 1, name: "Furniture", slug: "furniture" } }]);
  assert.deepEqual(found.category, []);
  assert.deepEqual(found.asset.map((item) => item.name).sort(), ["Grey Sofa", "Velvet Sofa"]);
  assert.deepEqual(Object.keys(found.asset[0]).sort(), ["access_type", "cover", "cover_alt", "file_bytes", "id", "name", "resolution", "size", "slug", "source", "sub_category"]);
  const furniture = await mods.suggest("furniture");
  assert.deepEqual(furniture.category, [{ id: 1, name: "Furniture", slug: "furniture" }]);
  assert.deepEqual(await mods.suggest("a"), { asset: [], category: [], subCategory: [], fallback: false });
});
