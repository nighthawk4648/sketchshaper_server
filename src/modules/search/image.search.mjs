// Pure helpers for photo search
import { IMAGE_SEARCH } from "./search.config.mjs";
import labels from "./imageLabels.json" with { type: "json" }; // made by `npm run search:labels`

// With a userProvided embedder Meilisearch scores a vector hit as (1 + cosine) / 2
export const toMeiliScore = (cosine) => (1 + cosine) / 2;
export const toCosine = (score) => 2 * score - 1;

export const matchLabel = (cosine) => (cosine >= IMAGE_SEARCH.closeScore ? "close" : "related");

// Group vote (image-search-test/quality.js): the sub-category with the biggest score sum in the first hits goes first
export function leaderFirst(hits, top = IMAGE_SEARCH.voteTop) {
  if (!hits.length) return hits;
  const sums = new Map();
  for (const { cosine, doc } of hits.slice(0, top)) sums.set(doc.sub_category_id, (sums.get(doc.sub_category_id) ?? 0) + cosine);
  const leader = [...sums].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
  return [...hits.filter((h) => h.doc.sub_category_id === leader), ...hits.filter((h) => h.doc.sub_category_id !== leader)];
}

// B: what the picture shows, by comparing it with the word list (unit vectors, so cosine = dot product).
// "missing" / "off" only when the best word beats the best word of another kind by labelMargin, otherwise "go" (search as usual)
export function labelVerdict(vector, list = labels) {
  const scored = list.map((label) => ({ label, s: label.vector.reduce((sum, x, i) => sum + x * vector[i], 0) }));
  const best = (items) => items.reduce((a, b) => (b.s > a.s ? b : a));
  const top = best(scored);
  const margin = top.s - best(scored.filter((x) => x.label.kind !== top.label.kind)).s;
  const { name, kind, plural } = top.label;
  const sure = margin >= IMAGE_SEARCH.labelMargin;
  return { name, kind, plural, margin, verdict: sure && kind !== "have" ? kind : "go" };
}

// The file type from its first bytes, or null
export function imageKind(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString("latin1") === "\x89PNG") return "png";
  if (buffer.length >= 12 && buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}
