// Is each part of the site answering? Asked at most once a minute, 3 seconds at most each.
import { prisma } from "../../db/prisma.mjs";
import { config } from "../../config/config.mjs";
import { client as searchClient } from "../search/search.client.mjs";
import { listOrders } from "../polar/polar.client.mjs";

const SLOW_MS = 1500;
const TIMEOUT_MS = 3000;
const KEEP_MS = 60 * 1000;

// Tests never call another company's server
const outside = async (url, options) => {
  if (process.env.NODE_TEST_CONTEXT) throw new Error("No outside calls under tests");
  return fetch(url, options);
};

// Throws unless the address answers with a success status; the body is not read
async function answers(get, url, headers) {
  const res = await get(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`answered ${res.status}`);
}

// One probe per part: it throws when the part is down, and gives "off" when it is not set up
export function siteProbes({
  get = outside,
  local = fetch,
  ping = () => prisma.$queryRaw`SELECT 1`,
  search = () => searchClient.health(),
  polar = () => listOrders(1),
  settings = config,
} = {}) {
  return {
    Website: () => answers(get, settings.frontend_url || "https://www.sketchshaper.com"),
    Server: () => {}, // it is answering
    Database: ping,
    Search: search,
    "Photo search": () => answers(local, `${settings.image_embedder_url}/health`),
    Polar: () => (settings.polar_access_token ? polar() : "off"),
    Email: () =>
      settings.brevo_api_key
        ? answers(get, "https://api.brevo.com/v3/account", { "api-key": settings.brevo_api_key, accept: "application/json" })
        : "off",
  };
}

export async function runCheck(name, probe, timeout = TIMEOUT_MS) {
  const started = Date.now();
  let timer;
  try {
    const late = new Promise((resolve, reject) => (timer = setTimeout(reject, timeout, new Error("timed out"))));
    if ((await Promise.race([Promise.resolve().then(probe), late])) === "off") return { name, state: "off", ms: null };
    const ms = Date.now() - started;
    return { name, state: ms > SLOW_MS ? "slow" : "ok", ms };
  } catch {
    return { name, state: "down", ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

let kept = null; // shared by requests that arrive while the checks run

export const resetChecks = () => (kept = null);

export function runChecks(probes = siteProbes(), now = Date.now()) {
  if (!kept || now - kept.at >= KEEP_MS) {
    kept = { at: now, answer: Promise.all(Object.entries(probes).map(([name, probe]) => runCheck(name, probe))) };
  }
  return kept.answer;
}
