// Validation of the catalog query string and building of the Meilisearch queries. Pure.
import { MATERIALS, STYLES, SORTS, STOP_WORDS } from "./search.config.mjs";
import { ITEM_FIELDS } from "./search.documents.mjs";
import { INDEX } from "./search.client.mjs";

const ACCESS = ["all", "free", "paid"];
const SORT_NAMES = ["best", "newest", "oldest", "lowpoly", "highpoly", "popular"];
export const FACETS = ["material", "style", "access"];

const ONE_OF = { material: MATERIALS, style: STYLES };

// Comma-separated values, each a key of the rules
function parseList(name, raw) {
  const values = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
  const unknown = values.find((v) => !Object.hasOwn(ONE_OF[name], v));
  return unknown === undefined ? { value: values } : { error: `unknown ${name}: ${unknown}` };
}

// Returns { value } or { error }. An empty value counts as absent.
export function parseCatalogQuery(query = {}) {
  const raw = {};
  for (const [name, value] of Object.entries(query)) {
    if (Array.isArray(value)) return { error: `${name} must be given once` };
    raw[name] = typeof value === "string" ? value : "";
  }

  const q = (raw.q ?? "").replace(/\s+/g, " ").trim().slice(0, 100).trim();
  const number = (name, pattern, fallback, check = () => true) => {
    if (!raw[name]) return { value: fallback };
    return pattern.test(raw[name]) && check(Number(raw[name])) ? { value: Number(raw[name]) } : { error: `invalid ${name}` };
  };

  const category = number("category", /^[1-9]\d{0,9}$/, null);
  const subcategory = number("subcategory", /^[1-9]\d{0,9}$/, null);
  const page = number("page", /^[1-9]\d{0,4}$/, 1);
  const limit = number("limit", /^\d{1,2}$/, 21, (n) => n >= 1 && n <= 48);
  const access = !raw.access ? { value: "all" } : ACCESS.includes(raw.access) ? { value: raw.access } : { error: "invalid access" };
  const material = parseList("material", raw.material ?? "");
  const style = parseList("style", raw.style ?? "");
  const sort = !raw.sort ? { value: q ? "best" : "newest" } : SORT_NAMES.includes(raw.sort) ? { value: raw.sort } : { error: "invalid sort" };

  const failed = [category, subcategory, access, material, style, sort, page, limit].find((r) => r.error);
  if (failed) return { error: failed.error };
  return {
    value: {
      q,
      category: category.value,
      subcategory: subcategory.value,
      access: access.value,
      material: material.value,
      style: style.value,
      sort: sort.value === "best" && !q ? "newest" : sort.value,
      page: page.value,
      limit: limit.value,
    },
  };
}

// Meilisearch keeps a stop word that ends the query (it could be a half-typed word), so "sofa free" finds nothing. Drop those here.
export function engineQuery(q) {
  const words = q.split(" ").filter(Boolean);
  while (words.length && STOP_WORDS.includes(words.at(-1).toLowerCase())) words.pop();
  return words.join(" ");
}

// The facets that have a filter chosen
export const activeFacets = (params) => FACETS.filter((f) => (f === "access" ? params.access !== "all" : params[f].length > 0));

// Filter strings, leaving out one facet's own filter (null leaves out none)
function filtersFor(params, skip) {
  const filter = [];
  if (params.category) filter.push(`category_id = ${params.category}`);
  if (params.subcategory) filter.push(`sub_category_id = ${params.subcategory}`);
  if (params.access !== "all" && skip !== "access") filter.push(`access = ${JSON.stringify(params.access)}`);
  for (const f of ["material", "style"]) {
    if (params[f].length && skip !== f) filter.push(`${f} IN [${params[f].map((v) => JSON.stringify(v)).join(", ")}]`);
  }
  return filter;
}

// The multiSearch queries: the main one, then one per active facet so the other values of that facet still get counts
export function buildCatalogQueries(params, { matchingStrategy, searchOn }) {
  const active = activeFacets(params);
  const inactive = FACETS.filter((f) => !active.includes(f));
  const main = {
    indexUid: INDEX.catalog,
    q: engineQuery(params.q),
    filter: filtersFor(params, null),
    ...(params.sort !== "best" && { sort: SORTS[params.sort] }),
    page: params.page,
    hitsPerPage: params.limit,
    attributesToRetrieve: ITEM_FIELDS,
    matchingStrategy,
    ...(searchOn && { attributesToSearchOn: searchOn }),
    ...(inactive.length && { facets: inactive }),
  };
  const extras = active.map((facet) => ({
    indexUid: INDEX.catalog,
    q: engineQuery(params.q),
    filter: filtersFor(params, facet),
    matchingStrategy,
    ...(searchOn && { attributesToSearchOn: searchOn }),
    limit: 0,
    facets: [facet],
  }));
  return [main, ...extras];
}
