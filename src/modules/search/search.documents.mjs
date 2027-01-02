// Pure functions that turn database rows and Poly Haven textures into search documents. No I/O.
import { MATERIALS, STYLES } from "./search.config.mjs";
import { slugify, textureThumbnail, textureSizeText } from "./polyhaven.mjs";

// Copied from chunkUploadHelper.formatBytes: importing that file creates upload folders
function formatBytes(bytes) {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

const ENTITIES = { nbsp: " ", amp: "&", quot: '"', "#39": "'", lt: "<", gt: ">" };

export function cleanText(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(nbsp|amp|quot|#39|lt|gt);/g, (_, name) => ENTITIES[name])
    .replace(/\s+/g, " ")
    .trim();
}

// Phrases about the scene, so a background or floor does not tag the item
const SCENE_PHRASES = [
  /\b(?:on|against|over|atop|in front of)\s+(?:an?|the)\s+[a-z\s-]{0,30}?\b(?:background|backdrop|surface|floor|flooring|wall|rug|carpet)s?\b/g,
  /\b(?:white|black|grey|gray)\s+(?:background|backdrop)\b/g,
];

export function tagText(text) {
  const lower = SCENE_PHRASES.reduce((t, re) => t.replace(re, " "), String(text ?? "").toLowerCase());
  const tags = (rules) => Object.keys(rules).filter((key) => rules[key].test(lower));
  return { material: tags(MATERIALS), style: tags(STYLES) };
}

// For the low poly and high poly sorts: the file size in bytes, and a score guessed from the name and resolution
export function byteSize(asset) {
  if (asset?.file?.file_size) return Number(asset.file.file_size) || 0;
  const s = String(asset?.size || "").trim().toLowerCase();
  const match = s.match(/([\d.]+)\s*(gb|mb|kb|b)?/);
  if (!match) return 0;
  const val = parseFloat(match[1]);
  const unit = match[2] || "mb";
  if (unit === "gb") return val * 1024 * 1024 * 1024;
  if (unit === "mb") return val * 1024 * 1024;
  if (unit === "kb") return val * 1024;
  return val;
}

export function polyScore(asset) {
  const text = `${asset?.resolution || ""} ${asset?.name || ""}`.toLowerCase();
  if (text.includes("lowpoly") || text.includes("low poly") || text.includes("low-poly")) return 1;
  if (text.includes("highpoly") || text.includes("high poly") || text.includes("high-poly")) return 10;
  if (text.includes("1k")) return 2;
  if (text.includes("2k")) return 4;
  if (text.includes("4k")) return 6;
  if (text.includes("8k")) return 8;
  return 5;
}

// Same rule as assetService.normalizeAssetSize
function assetSize(asset) {
  if (typeof asset.size === "string" && asset.size.trim() !== "") return asset.size;
  const bytes = Number(asset.file?.file_size || 0);
  return bytes > 0 ? formatBytes(bytes) : "";
}

export function toAssetDocument(asset) {
  const sub = asset.sub_category;
  const category = sub.category;
  const keywords = cleanText(asset.keywords);
  const description = cleanText(asset.short_description);
  return {
    uid: `asset-${asset.id}`,
    source: "own",
    own_rank: 0,
    id: asset.id,
    name: asset.name,
    slug: asset.slug,
    cover: asset.cover,
    cover_alt: asset.cover_alt,
    thumbnail: null,
    texture_slug: null,
    size: assetSize(asset),
    resolution: asset.resolution,
    access: asset.access_type === "paid" ? "paid" : "free", // anything else counts as free, like the website's filter
    category_id: category.id,
    category_name: category.name,
    category_slug: category.slug,
    sub_category_id: sub.id,
    sub_category_name: sub.name,
    sub_category_slug: sub.slug,
    keywords,
    description,
    ...tagText([asset.name, asset.cover_alt, keywords, description].map(cleanText).join(" ")),
    seq: asset.id,
    ph_order: 0,
    poly_score: polyScore(asset),
    file_bytes: byteSize(asset),
    downloads: asset.download_count,
  };
}

// Same matching as the website's texturesForSub: the Textures category, then its sub-category by slugified name
export function textureDocuments(list, categories) {
  const category = (categories ?? []).find((c) => slugify(c.name) === "textures");
  if (!category) return [];
  const docs = [];
  (list ?? []).forEach((texture, index) => {
    const sub = category.sub_categories.find((s) => slugify(s.name) === texture.sub);
    if (!sub) return;
    docs.push({
      uid: `ph-${texture.slug}`,
      source: "polyhaven",
      own_rank: 1,
      id: `ph-${texture.id}`,
      name: texture.name,
      slug: null,
      cover: null,
      cover_alt: null,
      thumbnail: textureThumbnail(texture, 384),
      texture_slug: texture.slug,
      size: textureSizeText(texture.dimensions),
      resolution: null,
      access: "free",
      category_id: category.id,
      category_name: category.name,
      category_slug: category.slug,
      sub_category_id: sub.id,
      sub_category_name: sub.name,
      sub_category_slug: sub.slug,
      keywords: "",
      description: "",
      ...tagText(texture.name), // name only
      seq: 0,
      ph_order: index,
      poly_score: polyScore({ name: texture.name }),
      file_bytes: 0,
      downloads: 0,
    });
  });
  return docs;
}

export function groupDocuments(categories) {
  const docs = [];
  for (const category of categories) {
    const owner = { category_id: category.id, category_name: category.name, category_slug: category.slug };
    docs.push({ uid: `category-${category.id}`, kind: "category", id: category.id, name: category.name, slug: category.slug, ...owner });
    for (const sub of category.sub_categories ?? []) {
      docs.push({ uid: `subcategory-${sub.id}`, kind: "subcategory", id: sub.id, name: sub.name, slug: sub.slug, ...owner });
    }
  }
  return docs;
}

// The document fields toItem needs
export const ITEM_FIELDS = [
  "id", "source", "name", "slug", "cover", "cover_alt", "access", "size", "resolution", "file_bytes", "texture_slug", "thumbnail",
  "category_id", "category_name", "category_slug", "sub_category_id", "sub_category_name", "sub_category_slug",
];

// The card object the API returns
export function toItem(doc) {
  const sub_category = {
    id: doc.sub_category_id,
    name: doc.sub_category_name,
    slug: doc.sub_category_slug,
    category: { id: doc.category_id, name: doc.category_name, slug: doc.category_slug },
  };
  if (doc.source === "polyhaven") {
    return { id: doc.id, source: "polyhaven", name: doc.name, texture_slug: doc.texture_slug, thumbnail: doc.thumbnail, access_type: "free", size: doc.size, sub_category };
  }
  // file_bytes: the website's size label uses the real file size when the typed size is a placeholder ("-", "free size")
  return { id: doc.id, source: "own", name: doc.name, slug: doc.slug, cover: doc.cover, cover_alt: doc.cover_alt, access_type: doc.access, size: doc.size, resolution: doc.resolution, file_bytes: doc.file_bytes, sub_category };
}
