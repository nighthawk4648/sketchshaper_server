// Pure helpers for photo search
import { IMAGE_SEARCH } from "./search.config.mjs";

// With a userProvided embedder Meilisearch scores a vector hit as (1 + cosine) / 2
export const toMeiliScore = (cosine) => (1 + cosine) / 2;
export const toCosine = (score) => 2 * score - 1;

export const matchLabel = (cosine) => (cosine >= IMAGE_SEARCH.closeScore ? "close" : "related");

// The file type from its first bytes, or null
export function imageKind(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "jpeg";
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString("latin1") === "\x89PNG") return "png";
  if (buffer.length >= 12 && buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}
