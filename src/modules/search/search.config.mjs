// Search data only: tag rules, synonyms, stop words and the Meilisearch settings. Edit here, then run `npm run search:reindex`.

// Tested against lowercased text. Keys are the filter values.
export const MATERIALS = {
  wood: /\b(?:wood\w*|oak|walnut|teak|pine|birch|beech|mahogany|timber|plywood|bamboo)\b/,
  fabric: /\b(?:fabric\w*|upholster\w*|velvet|linen|cotton|wool\w*|textile\w*|chenille|tweed)\b|\bboucl[eé]/,
  leather: /\bleather\w*/,
  metal: /\b(?:metal\w*|steel|iron|brass|alumin\w*|chrome|copper)\b/,
  glass: /\bglass\w*/,
  rattan: /\b(?:rattan|wicker|cane)\b/,
  marble: /\bmarble\w*/,
  stone: /\b(?:stone|granite|travertine|terrazzo)\b/,
  ceramic: /\b(?:ceramic\w*|porcelain|terracotta)\b/,
  concrete: /\bconcrete\b/,
  plastic: /\b(?:plastic\w*|acrylic|resin)\b/,
};

export const STYLES = {
  modern: /\bmodern\b/,
  contemporary: /\bcontemporary\b/,
  minimalist: /\bminimal\w*/,
  scandinavian: /\b(?:scandinavian|nordic|scandi)\b/,
  industrial: /\bindustrial\b/,
  "mid-century": /\bmid[\s-]?century\b/,
  classic: /\b(?:classic\w*|traditional)\b/,
  vintage: /\b(?:vintage|retro)\b/,
  rustic: /\b(?:rustic|farmhouse)\b/,
  boho: /\b(?:boho|bohemian)\b/,
  luxury: /\bluxur\w*/,
  japandi: /\b(?:japandi|japanese)\b/,
};

// Words in one group find each other
export const SYNONYM_GROUPS = [
  ["sofa", "sofas", "couch", "couches", "settee"],
  ["bed", "beds"],
  ["chair", "chairs"],
  ["armchair", "armchairs", "arm chair"],
  ["table", "tables"],
  ["desk", "desks"],
  ["lamp", "lamps", "lights", "lighting"], // not "light": it is also a colour ("Light Brown Oak")
  ["chandelier", "chandeliers"],
  ["tv", "tvs", "television", "televisions"],
  ["fridge", "fridges", "refrigerator", "refrigerators"],
  ["wardrobe", "wardrobes", "closet", "closets", "armoire"],
  ["cabinet", "cabinets", "cupboard", "cupboards"],
  ["rug", "rugs", "carpet", "carpets"],
  ["curtain", "curtains", "drape", "drapes"],
  ["plant", "plants", "houseplant", "houseplants"],
  ["bookshelf", "bookshelves", "bookcase", "bookcases"],
  ["shelf", "shelves", "shelving"],
  ["nightstand", "nightstands", "night stand", "bedside table"],
  ["stool", "stools"],
  ["ottoman", "ottomans", "pouf", "pouffe", "footstool"],
  ["bench", "benches"],
  ["storage", "storages"],
  ["decor", "decoration", "decorations", "decorative"],
  ["texture", "textures"],
  ["plugin", "plugins", "extension", "extensions"],
  ["grey", "gray"],
  ["wood", "wooden", "timber"],
  ["metal", "metallic"],
  ["tile", "tiles"],
  ["stone", "stones"],
  ["brick", "bricks"],
  ["lowpoly", "low poly", "low-poly"],
  ["vase", "vases"],
  ["mirror", "mirrors"],
  ["sectional", "corner sofa"],
  ["recliner", "recliners", "reclining chair"],
];

// Meilisearch format: every member maps to the others of its group. Groups that share a word are merged.
export function toSynonymMap(groups) {
  const merged = [];
  for (const group of groups) {
    const words = new Set(group.map((word) => word.toLowerCase()));
    const sets = [words];
    for (let i = merged.length - 1; i >= 0; i--) {
      if ([...merged[i]].some((word) => words.has(word))) sets.push(...merged.splice(i, 1));
    }
    merged.push(new Set(sets.flatMap((set) => [...set])));
  }
  const map = {};
  for (const set of merged) for (const word of set) map[word] = [...set].filter((other) => other !== word);
  return map;
}

export const STOP_WORDS = ["sketchup", "skp", "3d", "model", "models", "free", "download", "the", "a", "an", "and", "or", "for", "with", "of", "in", "on", "to", "by"];

const synonyms = toSynonymMap(SYNONYM_GROUPS);

// Descriptions are long marketing text, so they are searched only when these fields find nothing
export const STRONG_FIELDS = ["name", "sub_category_name", "category_name", "material", "style", "keywords", "cover_alt"];

export const CATALOG_SETTINGS = {
  searchableAttributes: ["name", "sub_category_name", "category_name", "material", "style", "keywords", "cover_alt", "description"],
  filterableAttributes: ["source", "access", "category_id", "sub_category_id", "material", "style"],
  sortableAttributes: ["own_rank", "seq", "ph_order", "poly_score", "file_bytes", "downloads"],
  // "sort" first so a visitor's explicit sort wins; without a sort param it does nothing, so the order is best match
  rankingRules: ["sort", "words", "typo", "proximity", "attributeRank", "wordPosition", "exactness", "own_rank:asc", "downloads:desc", "seq:desc", "ph_order:asc"],
  stopWords: STOP_WORDS,
  synonyms,
  pagination: { maxTotalHits: 10000 }, // the default 1000 would cut the catalog
  faceting: { maxValuesPerFacet: 100, sortFacetValuesBy: { "*": "count" } },
  embedders: { image: { source: "userProvided", dimensions: 768 } }, // photo search: we send the vectors ourselves
};

export const GROUPS_SETTINGS = {
  searchableAttributes: ["name", "category_name"],
  filterableAttributes: ["kind"],
  stopWords: STOP_WORDS,
  synonyms,
};

// "best" has no array: it is the relevance order
export const SORTS = {
  newest: ["own_rank:asc", "seq:desc", "ph_order:asc"],
  oldest: ["own_rank:asc", "seq:asc", "ph_order:asc"],
  lowpoly: ["own_rank:asc", "poly_score:asc", "file_bytes:asc", "seq:desc", "ph_order:asc"],
  highpoly: ["own_rank:asc", "poly_score:desc", "file_bytes:desc", "seq:desc", "ph_order:asc"],
  popular: ["own_rank:asc", "downloads:desc", "seq:desc", "ph_order:asc"],
};

// Cosine similarity of fingerprints, measured in image-search-test/cutoff.html; below minScore = "No close match"
export const IMAGE_SEARCH = { minScore: 0.60, closeScore: 0.70, limit: 20, voteTop: 10, labelMargin: 0.02, maxBytes: 5 * 1024 * 1024 };

// Photo searches an account may make in a rolling window, by plan; null = no limit. No plan, or an unknown one, is free.
const DAY = 24 * 60 * 60 * 1000;
export const IMAGE_SEARCH_LIMITS = { free: { max: 10, windowMs: 7 * DAY }, early_access: { max: 10, windowMs: DAY }, pro: { max: 30, windowMs: DAY }, sponsor: null };
