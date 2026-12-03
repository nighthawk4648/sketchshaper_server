import { Meilisearch } from "meilisearch";
import { config } from "../../config/config.mjs";

export const client = new Meilisearch({ host: config.meili_host, apiKey: config.meili_api_key, timeout: 5000 });

// Only tests set the prefix
const prefix = process.env.SEARCH_INDEX_PREFIX || "";
export const INDEX = { catalog: `${prefix}catalog`, groups: `${prefix}catalog_groups` };
