import test from "node:test";
import assert from "node:assert/strict";
import { cleanText, tagText, polyScore, byteSize, toAssetDocument, textureDocuments, groupDocuments, toItem, ITEM_FIELDS } from "./search.documents.mjs";
import { toSynonymMap, SYNONYM_GROUPS } from "./search.config.mjs";
import { listTextures } from "./polyhaven.mjs";

const row = (extra = {}) => ({
  id: 7,
  name: "Oak Dining Chair",
  slug: "oak-dining-chair",
  cover: "chair.jpg",
  cover_alt: "A chair",
  resolution: "2K",
  size: "12 MB",
  access_type: "free",
  download_count: 5,
  keywords: "<b>seat</b>&nbsp;dining",
  short_description: "<p>Chair &amp; table</p>",
  sub_category: { id: 3, name: "Chairs", slug: "chairs", category: { id: 2, name: "Furniture", slug: "furniture" } },
  file: { file_size: 3145728n },
  ...extra,
});

test("cleanText strips tags, decodes entities and collapses whitespace", () => {
  assert.equal(cleanText("<p>Tom &amp; Jerry&nbsp;say &quot;hi&quot; &#39;x&#39; &lt;3 &gt;</p>\n  ok"), `Tom & Jerry say "hi" 'x' <3 > ok`);
  assert.equal(cleanText("<p>a</p><p>b</p>"), "a b");
  assert.equal(cleanText(null), "");
  assert.equal(cleanText(undefined), "");
});

test("tagText finds materials and styles", () => {
  assert.deepEqual(tagText("Oak dining chair with black metal legs").material, ["wood", "metal"]);
  assert.deepEqual(tagText("Mid-century modern armchair").style, ["modern", "mid-century"]);
  assert.deepEqual(tagText("upholstered in bouclé").material, ["fabric"]);
});

test("tagText ignores scene words and look-alikes", () => {
  assert.deepEqual(tagText("Grey sofa on a light wooden floor").material, []);
  assert.deepEqual(tagText("Armchair on a white background").material, []);
  assert.deepEqual(tagText("Pineapple lamp").material, []);
  assert.deepEqual(tagText("Ironing board").material, []);
});

test("polyScore and byteSize give the website's answers", () => {
  assert.equal(polyScore({ name: "Low-Poly tree" }), 1);
  assert.equal(polyScore({ name: "High poly car" }), 10);
  assert.equal(polyScore({ resolution: "4K", name: "x" }), 6);
  assert.equal(polyScore({ resolution: "8k", name: "x" }), 8);
  assert.equal(polyScore({ name: "plain" }), 5);
  assert.equal(byteSize({ file: { file_size: 100n } }), 100);
  assert.equal(byteSize({ size: "2 MB" }), 2 * 1024 * 1024);
  assert.equal(byteSize({ size: "1.5 gb" }), 1.5 * 1024 ** 3);
  assert.equal(byteSize({ size: "10 KB" }), 10240);
  assert.equal(byteSize({ size: "" }), 0);
  assert.equal(byteSize({ size: "abc" }), 0);
});

test("toAssetDocument has the full shape", () => {
  assert.deepEqual(toAssetDocument(row()), {
    uid: "asset-7",
    source: "own",
    own_rank: 0,
    id: 7,
    name: "Oak Dining Chair",
    slug: "oak-dining-chair",
    cover: "chair.jpg",
    cover_alt: "A chair",
    thumbnail: null,
    texture_slug: null,
    size: "12 MB",
    resolution: "2K",
    access: "free",
    category_id: 2,
    category_name: "Furniture",
    category_slug: "furniture",
    sub_category_id: 3,
    sub_category_name: "Chairs",
    sub_category_slug: "chairs",
    keywords: "seat dining",
    description: "Chair & table",
    material: ["wood"],
    style: [],
    seq: 7,
    ph_order: 0,
    poly_score: 4,
    file_bytes: 3145728,
    downloads: 5,
  });
});

test("toAssetDocument falls back to the formatted file size, or an empty one", () => {
  assert.equal(toAssetDocument(row({ size: "  " })).size, "3 MB");
  assert.equal(toAssetDocument(row({ size: null })).size, "3 MB");
  assert.equal(toAssetDocument(row({ size: "", file: null })).size, "");
  assert.equal(toAssetDocument(row({ size: "", file: { file_size: 0n } })).size, "");
});

test("toAssetDocument: only 'paid' is paid", () => {
  assert.equal(toAssetDocument(row({ access_type: "paid" })).access, "paid");
  assert.equal(toAssetDocument(row({ access_type: "Paid" })).access, "free");
});

const categories = [
  { id: 1, name: "Chairs", slug: "chairs", sub_categories: [{ id: 10, name: "Armchairs", slug: "armchairs" }] },
  { id: 4, name: "Textures", slug: "textures", sub_categories: [{ id: 40, name: "Wood", slug: "wood-floors" }, { id: 41, name: "Metal", slug: null }] },
];
const textures = listTextures({
  oak_veneer_01: {
    name: "Oak Veneer 01",
    category: "Wood/Veneer/Oak Veneer",
    download_count: 9,
    description: "A sofa texture",
    tags: ["sofa", "couch"],
    dimensions: [1830, 1830],
    thumbnail_url: "https://cdn.polyhaven.com/asset_img/thumbs/a.png?width=256",
  },
  rock_wall: { name: "Rock Wall", category: "Stone/Rock/Rough", download_count: 1 }, // no Stones sub-category here
  metal_plate: { name: "Metal Plate", category: "Metal/Plate/Dark", download_count: 5 },
});

test("textureDocuments uses the name only and never Poly Haven's description or tags", () => {
  const docs = textureDocuments(textures, categories);
  assert.equal(docs.length, 2);
  const oak = docs.find((d) => d.uid === "ph-oak-veneer-01");
  assert.deepEqual(oak, {
    uid: "ph-oak-veneer-01",
    source: "polyhaven",
    own_rank: 1,
    id: "ph-oak_veneer_01",
    name: "Oak Veneer 01",
    slug: null,
    cover: null,
    cover_alt: null,
    thumbnail: "https://cdn.polyhaven.com/asset_img/thumbs/a.png?width=384&height=384",
    texture_slug: "oak-veneer-01",
    size: "183 × 183 cm",
    resolution: null,
    access: "free",
    category_id: 4,
    category_name: "Textures",
    category_slug: "textures",
    sub_category_id: 40,
    sub_category_name: "Wood",
    sub_category_slug: "wood-floors",
    keywords: "",
    description: "",
    material: ["wood"],
    style: [],
    seq: 0,
    ph_order: 0,
    poly_score: 5,
    file_bytes: 0,
    downloads: 0,
  });
  assert.equal(JSON.stringify(docs).includes("sofa"), false);
  assert.equal(docs.find((d) => d.uid === "ph-metal-plate").ph_order, 1); // its place in the full list
});

test("textureDocuments skips textures with no sub-category, and gives nothing without a Textures category", () => {
  assert.equal(textureDocuments(textures, categories).some((d) => d.texture_slug === "rock-wall"), false);
  assert.deepEqual(textureDocuments(textures, [categories[0]]), []);
  assert.deepEqual(textureDocuments(null, categories), []);
});

test("groupDocuments makes a document per category and sub-category", () => {
  const docs = groupDocuments(categories);
  assert.equal(docs.length, 5);
  assert.deepEqual(docs[0], { uid: "category-1", kind: "category", id: 1, name: "Chairs", slug: "chairs", category_id: 1, category_name: "Chairs", category_slug: "chairs" });
  assert.deepEqual(docs[1], { uid: "subcategory-10", kind: "subcategory", id: 10, name: "Armchairs", slug: "armchairs", category_id: 1, category_name: "Chairs", category_slug: "chairs" });
});

test("toItem gives the card shape for own and Poly Haven items", () => {
  const sub_category = { id: 3, name: "Chairs", slug: "chairs", category: { id: 2, name: "Furniture", slug: "furniture" } };
  assert.deepEqual(toItem(toAssetDocument(row())), {
    id: 7,
    source: "own",
    name: "Oak Dining Chair",
    slug: "oak-dining-chair",
    cover: "chair.jpg",
    cover_alt: "A chair",
    access_type: "free",
    size: "12 MB",
    resolution: "2K",
    file_bytes: 3145728,
    sub_category,
  });
  const [oak] = textureDocuments(textures, categories);
  assert.deepEqual(toItem(oak), {
    id: "ph-oak_veneer_01",
    source: "polyhaven",
    name: "Oak Veneer 01",
    texture_slug: "oak-veneer-01",
    thumbnail: oak.thumbnail,
    access_type: "free",
    size: "183 × 183 cm",
    sub_category: { id: 40, name: "Wood", slug: "wood-floors", category: { id: 4, name: "Textures", slug: "textures" } },
  });
  for (const field of Object.keys(toItem(toAssetDocument(row())))) {
    assert.ok(field === "access_type" || field === "sub_category" || ITEM_FIELDS.includes(field), field);
  }
});

test("toSynonymMap is symmetric and merges groups that share a word", () => {
  const map = toSynonymMap(SYNONYM_GROUPS);
  assert.deepEqual(map.couch.sort(), ["couches", "settee", "sofa", "sofas"]);
  assert.deepEqual(map.lamp.sort(), ["lamps", "lighting", "lights"]); // not "light", a colour word
  assert.equal(map.light, undefined);
  for (const [word, others] of Object.entries(map)) {
    for (const other of others) assert.ok(map[other].includes(word), `${other} -> ${word}`);
  }
  const merged = toSynonymMap([["a", "b"], ["c", "d"], ["b", "c"]]);
  assert.deepEqual(merged.a.sort(), ["b", "c", "d"]);
  assert.deepEqual(merged.d.sort(), ["a", "b", "c"]);
});
