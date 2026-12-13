import test from "node:test";
import assert from "node:assert/strict";
import { parseCatalogQuery, buildCatalogQueries, engineQuery } from "./search.query.mjs";
import { SORTS, STRONG_FIELDS } from "./search.config.mjs";
import { ITEM_FIELDS } from "./search.documents.mjs";

const ok = (query) => {
  const parsed = parseCatalogQuery(query);
  assert.equal(parsed.error, undefined);
  return parsed.value;
};
const bad = (query) => {
  const parsed = parseCatalogQuery(query);
  assert.equal(parsed.value, undefined);
  return parsed.error;
};

test("defaults", () => {
  assert.deepEqual(ok({}), { q: "", category: null, subcategory: null, access: "all", material: [], style: [], sort: "newest", page: 1, limit: 21 });
});

test("q is trimmed, collapsed and cut to 100 characters", () => {
  assert.equal(ok({ q: "  grey   sofa \n" }).q, "grey sofa");
  assert.equal(ok({ q: "a".repeat(150) }).q.length, 100);
});

test("sort defaults to best with q and newest without, and best without q becomes newest", () => {
  assert.equal(ok({ q: "sofa" }).sort, "best");
  assert.equal(ok({}).sort, "newest");
  assert.equal(ok({ sort: "best" }).sort, "newest");
  assert.equal(ok({ q: "sofa", sort: "best" }).sort, "best");
  for (const sort of ["newest", "oldest", "lowpoly", "highpoly", "popular"]) assert.equal(ok({ sort }).sort, sort);
  assert.equal(bad({ sort: "cheapest" }), "invalid sort");
});

test("category and subcategory are positive whole numbers of up to 10 digits", () => {
  assert.deepEqual([ok({ category: "5", subcategory: "12" }).category, ok({ category: "5", subcategory: "12" }).subcategory], [5, 12]);
  for (const value of ["0", "-1", "abc", "1.5", "01", "12345678901", "5 OR 1=1"]) {
    assert.equal(bad({ category: value }), "invalid category", value);
    assert.equal(bad({ subcategory: value }), "invalid subcategory", value);
  }
});

test("access is all, free or paid", () => {
  assert.equal(ok({ access: "paid" }).access, "paid");
  assert.equal(bad({ access: "pro" }), "invalid access");
});

test("material and style are comma lists of known values, trimmed and deduplicated", () => {
  assert.deepEqual(ok({ material: " wood, metal ,,wood" }).material, ["wood", "metal"]);
  assert.deepEqual(ok({ style: "mid-century,modern" }).style, ["mid-century", "modern"]);
  assert.equal(bad({ material: "wood,x" }), "unknown material: x");
  assert.equal(bad({ style: "gothic" }), "unknown style: gothic");
  assert.equal(bad({ material: "constructor" }), "unknown material: constructor");
});

test("page is 1 to 99999 and limit is 1 to 48", () => {
  assert.equal(ok({ page: "99999" }).page, 99999);
  for (const page of ["0", "100000", "-1", "x"]) assert.equal(bad({ page }), "invalid page", page);
  assert.equal(ok({ limit: "48" }).limit, 48);
  assert.equal(ok({ limit: "1" }).limit, 1);
  for (const limit of ["0", "49", "-1", "x", "100"]) assert.equal(bad({ limit }), "invalid limit", limit);
});

test("a parameter given more than once is an error", () => {
  for (const name of ["q", "sort", "page", "material"]) assert.match(bad({ [name]: ["a", "b"] }), /must be given once/);
});

const params = (extra = {}) => ({ ...ok({ q: "sofa" }), ...extra });
const main = (queries) => queries[0];

test("the main query has the filters, sort, paging and the facets that have no filter", () => {
  const queries = buildCatalogQueries(params({ sort: "newest", page: 2, limit: 10 }), { matchingStrategy: "all" });
  assert.equal(queries.length, 1);
  assert.deepEqual(main(queries), {
    indexUid: "catalog",
    q: "sofa",
    filter: [],
    sort: SORTS.newest,
    page: 2,
    hitsPerPage: 10,
    attributesToRetrieve: ITEM_FIELDS,
    matchingStrategy: "all",
    facets: ["material", "style", "access"],
  });
});

test("best leaves the sort out", () => {
  assert.equal("sort" in main(buildCatalogQueries(params(), { matchingStrategy: "last" })), false);
  assert.equal(main(buildCatalogQueries(params(), { matchingStrategy: "last" })).matchingStrategy, "last");
});

test("filters are ANDed, and values inside material or style are ORed", () => {
  const p = params({ category: 2, subcategory: 3, access: "free", material: ["wood", "metal"], style: ["modern"] });
  assert.deepEqual(main(buildCatalogQueries(p, { matchingStrategy: "all" })).filter, [
    "category_id = 2",
    "sub_category_id = 3",
    'access = "free"',
    'material IN ["wood", "metal"]',
    'style IN ["modern"]',
  ]);
});

test("each active facet gets an extra count query without its own filter", () => {
  const p = params({ category: 2, access: "paid", material: ["wood"] });
  const queries = buildCatalogQueries(p, { matchingStrategy: "all" });
  assert.equal(queries.length, 3);
  assert.deepEqual(main(queries).facets, ["style"]);
  const [, byMaterial, byAccess] = queries;
  assert.deepEqual(byMaterial, { indexUid: "catalog", q: "sofa", filter: ["category_id = 2", 'access = "paid"'], matchingStrategy: "all", limit: 0, facets: ["material"] });
  assert.deepEqual(byAccess.filter, ["category_id = 2", 'material IN ["wood"]']);
  assert.deepEqual(byAccess.facets, ["access"]);
});

test("stop words that end the query are dropped, because the engine would keep them", () => {
  assert.equal(engineQuery("sofa sketchup 3d model"), "sofa");
  assert.equal(engineQuery("free the sofa"), "free the sofa"); // earlier ones the engine drops itself
  assert.equal(engineQuery("sketchup"), "");
  assert.equal(main(buildCatalogQueries(params({ q: "sofa free download" }), { matchingStrategy: "all" })).q, "sofa");
});

test("searchOn limits the main and the extra queries to those fields, and is absent without it", () => {
  const p = params({ material: ["wood"], access: "free" });
  for (const query of buildCatalogQueries(p, { matchingStrategy: "all", searchOn: STRONG_FIELDS })) {
    assert.deepEqual(query.attributesToSearchOn, STRONG_FIELDS);
  }
  assert.equal(buildCatalogQueries(p, { matchingStrategy: "all", searchOn: STRONG_FIELDS }).length, 3);
  for (const query of buildCatalogQueries(p, { matchingStrategy: "all" })) {
    assert.equal("attributesToSearchOn" in query, false);
  }
});
