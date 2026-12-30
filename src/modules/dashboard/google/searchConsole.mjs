// Reading Google Search Console: the calls, each with a hard time limit, and a memory of the answers
import { google } from "googleapis";
import { config } from "../../../config/config.mjs";
import { searchAuth } from "./auth.mjs";

export const ROWS = 25_000; // the most one query may return
export const INSPECT_LIMIT = 30_000; // one page inspection takes about 7 seconds
const LIMIT = 10_000;

// The limit is around the whole call, sign-in included: a request timeout alone does not cover that
export function withLimit(run, ms) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(reject, ms, new Error("Google did not answer in time"))));
  return Promise.race([Promise.resolve().then(run), late]).finally(() => clearTimeout(timer));
}

function api() {
  if (process.env.NODE_TEST_CONTEXT) throw new Error("Tests do not call Google");
  return google.searchconsole({ version: "v1", auth: searchAuth() });
}
const site = () => config.google_search_site;

export const googleCalls = {
  query: async (requestBody) =>
    (await api().searchanalytics.query({ siteUrl: site(), requestBody }, { timeout: LIMIT })).data.rows ?? [],
  sitemaps: async () => (await api().sitemaps.list({ siteUrl: site() }, { timeout: LIMIT })).data.sitemap ?? [],
  inspect: async (inspectionUrl) =>
    (await api().urlInspection.index.inspect({ requestBody: { inspectionUrl, siteUrl: site() } }, { timeout: INSPECT_LIMIT })).data
      .inspectionResult,
};

// `remember` keeps an answer for 6 hours. Those who ask during a read share it; a failed read gives the last good
// answer (null when there is none) and nothing is asked again for a minute. Tests pass their own `calls`.
export function searchReader(calls = googleCalls, { ttl = 6 * 60 * 60_000, coolOff = 60_000, limit = LIMIT, clock = Date.now } = {}) {
  const kept = new Map();
  function remember(key, load) {
    if (!kept.has(key)) kept.set(key, {});
    const entry = kept.get(key);
    if (entry.value !== undefined && clock() - entry.at < ttl) return Promise.resolve(entry.value);
    if (entry.running) return entry.running;
    if (clock() - entry.failedAt < coolOff) return Promise.resolve(entry.value ?? null);
    entry.running = Promise.resolve()
      .then(load)
      .then((value) => {
        Object.assign(entry, { value, at: clock() });
        return value;
      })
      .catch((error) => {
        entry.failedAt = clock();
        console.error("[google]", error.message);
        return entry.value ?? null;
      })
      .finally(() => (entry.running = undefined));
    return entry.running;
  }
  return {
    remember,
    query: (body) => withLimit(() => calls.query(body), limit),
    sitemaps: () => withLimit(() => calls.sitemaps(), limit),
  };
}

export const search = searchReader();
