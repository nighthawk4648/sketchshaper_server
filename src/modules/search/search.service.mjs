import { client, INDEX } from "./search.client.mjs";
import { CATALOG_SETTINGS, IMAGE_SEARCH, SORTS, STOP_WORDS, STRONG_FIELDS } from "./search.config.mjs";
import { ITEM_FIELDS, toItem } from "./search.documents.mjs";
import { buildCatalogQueries, activeFacets, engineQuery, FACETS } from "./search.query.mjs";
import { buildAllDocuments } from "./search.indexer.mjs";
import { embedImage } from "./image.embedder.mjs";
import { labelVerdict, leaderFirst, matchLabel, toCosine, toMeiliScore } from "./image.search.mjs";

const hasManyWords = (q) => q.split(" ").filter(Boolean).length >= 2;

// --- Database fallback ---

let lastLogged = 0;
function engineDown(error) {
  if (Date.now() - lastLogged < 60_000) return;
  lastLogged = Date.now();
  console.error(`[search] engine unavailable, answering from the database: ${error.message}`);
}

// Outage-only path: fine while the catalog is a few thousand items. Poly Haven comes from the cached list only.
let memory = null;
function memoryDocs() {
  if (!memory || Date.now() - memory.at > 60_000) {
    const promise = buildAllDocuments({ fetchTextures: false });
    promise.catch(() => { if (memory?.promise === promise) memory = null; });
    memory = { at: Date.now(), promise };
  }
  return memory.promise;
}

const SYNONYMS = CATALOG_SETTINGS.synonyms;
const FULL_FIELDS = [...STRONG_FIELDS, "description"];

// Each word, or one of its synonyms, must appear in the text of the given fields. Returns a test function.
function textMatcher(q, fields) {
  const words = q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP_WORDS.includes(w));
  const options = words.map((w) => [w, ...(SYNONYMS[w] ?? [])]);
  return { words, matches: (doc) => {
    const text = fields.map((field) => [].concat(doc[field] ?? "").join(" ")).join(" ").toLowerCase();
    return options.every((alternatives) => alternatives.some((a) => text.includes(a)));
  } };
}

// Same order rules as SORTS; "best" behaves as "newest"
function compareBy(sort) {
  const rules = SORTS[sort === "best" ? "newest" : sort].map((rule) => rule.split(":"));
  return (a, b) => {
    for (const [attr, dir] of rules) {
      const diff = a[attr] - b[attr];
      if (diff) return dir === "asc" ? diff : -diff;
    }
    return 0;
  };
}

function passesFilters(doc, params, skip) {
  if (params.category && doc.category_id !== params.category) return false;
  if (params.subcategory && doc.sub_category_id !== params.subcategory) return false;
  if (skip !== "access" && params.access !== "all" && doc.access !== params.access) return false;
  return ["material", "style"].every((f) => skip === f || !params[f].length || params[f].some((v) => doc[f].includes(v)));
}

async function fallbackCatalog(params) {
  const { catalog } = await memoryDocs();
  // Names and tags first; descriptions only when nothing matches the words at all, before any filter
  const matchesIn = (fields) => catalog.filter(textMatcher(params.q, fields).matches);
  let found = matchesIn(STRONG_FIELDS);
  if (!found.length) found = matchesIn(FULL_FIELDS);
  const hits = found.filter((doc) => passesFilters(doc, params, null)).sort(compareBy(params.sort));
  const facets = {};
  for (const facet of FACETS) {
    const counts = {};
    for (const doc of found) {
      if (!passesFilters(doc, params, facet)) continue;
      for (const value of facet === "access" ? [doc.access] : doc[facet]) counts[value] = (counts[value] ?? 0) + 1;
    }
    facets[facet] = counts;
  }
  const start = (params.page - 1) * params.limit;
  return {
    result: hits.slice(start, start + params.limit).map(toItem),
    pagination: { total: hits.length, totalPage: Math.ceil(hits.length / params.limit), currentPage: params.page, limit: params.limit },
    facets,
    sort: params.sort === "best" ? "newest" : params.sort,
    close_results: false,
    fallback: true,
  };
}

async function fallbackSuggest(q) {
  const { catalog, groups } = await memoryDocs();
  const { words } = textMatcher(q, FULL_FIELDS);
  let found;
  for (const fields of [STRONG_FIELDS, FULL_FIELDS]) {
    found = catalog.filter(textMatcher(q, fields).matches);
    if (found.length || !words.length) break;
  }
  const named = (kind) => groups.filter((g) => g.kind === kind && words.some((w) => g.name.toLowerCase().includes(w))).slice(0, 5);
  return {
    asset: found.sort(compareBy("newest")).slice(0, 20).map(toItem),
    category: named("category").map(({ id, name, slug }) => ({ id, name, slug })),
    subCategory: named("subcategory").map(subCategoryItem),
    fallback: true,
  };
}

const subCategoryItem = (g) => ({ id: g.id, name: g.name, slug: g.slug, category: { id: g.category_id, name: g.category_name, slug: g.category_slug } });

// --- Meilisearch ---

export async function catalogSearch(params) {
  const q = engineQuery(params.q);
  const run = async (queryParams, options, probes = []) =>
    (await client.multiSearch({ queries: [...buildCatalogQueries(queryParams, options), ...probes] })).results;
  // Unfiltered probes: which pass applies depends on the words alone, never on the filters or the page's scope
  const probe = (searchOn) => ({ indexUid: INDEX.catalog, q, matchingStrategy: "all", limit: 0, ...(searchOn && { attributesToSearchOn: searchOn }) });
  let results;
  let close = false;
  let applied = params;
  try {
    if (!q) {
      results = await run(params, { matchingStrategy: "all" });
    } else {
      // (a) names and tags; (b) every field; (c) for several words, close results in relevance order
      results = await run(params, { matchingStrategy: "all", searchOn: STRONG_FIELDS }, [probe(STRONG_FIELDS), probe()]);
      const probeAll = results.pop();
      const probeStrong = results.pop();
      if (probeStrong.estimatedTotalHits > 0) {
        // pass (a), even with no hits inside the filters: that is the right answer
      } else if (probeAll.estimatedTotalHits > 0) {
        results = await run(params, { matchingStrategy: "all" });
      } else if (hasManyWords(q)) {
        close = true;
        applied = { ...params, sort: "best" };
        results = await run(applied, { matchingStrategy: "last" });
      }
    }
  } catch (error) {
    engineDown(error);
    return fallbackCatalog(params);
  }

  const [main, ...extras] = results;
  const extraFor = Object.fromEntries(activeFacets(applied).map((facet, i) => [facet, extras[i]]));
  const facets = {};
  for (const facet of FACETS) facets[facet] = (extraFor[facet] ?? main).facetDistribution?.[facet] ?? {};
  return {
    result: main.hits.map(toItem),
    pagination: { total: main.totalHits, totalPage: main.totalPages, currentPage: params.page, limit: params.limit },
    facets,
    sort: applied.sort,
    close_results: close,
    fallback: false,
  };
}

export async function suggest(q) {
  const text = String(q ?? "").trim().slice(0, 100);
  const searchText = engineQuery(text);
  if (text.length < 2 || !searchText) return { asset: [], category: [], subCategory: [], fallback: false };

  const catalogQuery = (matchingStrategy, searchOn) => ({
    indexUid: INDEX.catalog, q: searchText, limit: 20, attributesToRetrieve: ITEM_FIELDS, matchingStrategy,
    ...(searchOn && { attributesToSearchOn: searchOn }),
  });
  const groupQuery = (kind) => ({ indexUid: INDEX.groups, q: searchText, filter: `kind = "${kind}"`, limit: 5 });
  let results;
  try {
    ({ results } = await client.multiSearch({ queries: [catalogQuery("all", STRONG_FIELDS), groupQuery("category"), groupQuery("subcategory")] }));
    // Same ladder as the catalog: every field next, then (for several words) close results
    const retries = [catalogQuery("all"), ...(hasManyWords(searchText) ? [catalogQuery("last")] : [])];
    for (const query of retries) {
      if (results[0].hits.length) break;
      ({ results: [results[0]] } = await client.multiSearch({ queries: [query] }));
    }
  } catch (error) {
    engineDown(error);
    return fallbackSuggest(text);
  }
  return {
    asset: results[0].hits.map(toItem),
    category: results[1].hits.map(({ id, name, slug }) => ({ id, name, slug })),
    subCategory: results[2].hits.map(subCategoryItem),
    fallback: false,
  };
}

// Photo search: the closest catalog items to the picture, by fingerprint. Returns { data } for the visitor and { log } for the admin log.
export async function imageSearch(buffer) {
  const { vector } = await embedImage(buffer);
  const { minScore, limit } = IMAGE_SEARCH;
  let hits; // { cosine, doc }
  let fallback = false;
  try {
    const found = await client.index(INDEX.catalog).search(null, {
      vector, hybrid: { embedder: "image", semanticRatio: 1.0 }, limit, rankingScoreThreshold: toMeiliScore(minScore),
      showRankingScore: true, attributesToRetrieve: ITEM_FIELDS,
    });
    hits = found.hits.map((doc) => ({ cosine: toCosine(doc._rankingScore), doc }));
  } catch (error) {
    engineDown(error);
    fallback = true;
    const { catalog } = await memoryDocs();
    hits = catalog
      .filter((doc) => doc._vectors.image)
      .map((doc) => ({ cosine: doc._vectors.image.reduce((sum, x, i) => sum + x * vector[i], 0), doc }))
      .filter((hit) => hit.cosine >= minScore)
      .sort((a, b) => b.cosine - a.cosine)
      .slice(0, limit);
  }
  console.log(`[image-search] best ${hits.length ? hits[0].cosine.toFixed(3) : "none"}`);
  const guess = labelVerdict(vector);
  const data = { result: [], fallback };
  if (guess.verdict !== "off") data.result = leaderFirst(hits).map(({ cosine, doc }) => ({ ...toItem(doc), match: matchLabel(cosine) }));
  if (guess.verdict === "missing") data.notInCatalog = guess.plural;
  const outcome = !data.result.length ? "no_match" : data.notInCatalog ? "not_in_catalog" : "results";
  const log = {
    guess: guess.name, guess_kind: guess.kind, margin: guess.margin, best_score: hits[0]?.cosine ?? null,
    results: data.result.length, first_sub_category: data.result[0]?.sub_category?.name ?? null, outcome,
  };
  return { data, log };
}
