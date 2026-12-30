// Once a day: Google's URL inspection is asked about pages of the website's sitemap, one after another
import { setTimeout as sleep } from "timers/promises";
import { prisma } from "../../../db/prisma.mjs";
import { config } from "../../../config/config.mjs";
import { getCredentials, getSiteUrl } from "../../../utils/googleIndexer.mjs";
import { cut } from "../../admin/adminLog.mjs";
import { DAY } from "../range.mjs";
import { INSPECT_LIMIT, googleCalls, withLimit } from "./searchConsole.mjs";

const PAGES_A_DAY = 250;
let stopping = false;

export const stopPageChecks = () => (stopping = true);

// The sitemap's pages as path -> address; null unless it was read whole and lists some
export async function readSitemap({ url = `${getSiteUrl()}/sitemap.xml`, get = fetch } = {}) {
  const res = await get(url, { signal: AbortSignal.timeout(60_000) });
  const xml = res.ok ? await res.text() : "";
  if (!xml.includes("</urlset>")) return null;
  const pages = new Map();
  for (const [, loc] of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const address = loc.replace(/&amp;/g, "&");
    pages.set(cut(new URL(address).pathname, 191), address);
  }
  return pages.size ? pages : null;
}

// Google saying no: asking on would only be refused again
const refused = (error) =>
  [401, 403, 429].includes(Number(error.response?.status ?? error.status ?? error.code)) || /quota|permission/i.test(error.message);

// The pages checked longest ago, new ones first. `scope` narrows the rows, so a test touches only its own.
export async function checkPages({ sitemap = readSitemap, inspect = googleCalls.inspect, limit = PAGES_A_DAY, pause = 1000, scope = {} } = {}) {
  const pages = await sitemap();
  if (!pages?.size) return { checked: 0 };
  await prisma.pageCheck.deleteMany({ where: { AND: [scope, { path: { notIn: [...pages.keys()] } }] } });
  const known = (await prisma.pageCheck.findMany({ where: scope, orderBy: { checked_at: "asc" }, select: { path: true } })).map((r) => r.path);
  const seen = new Set(known);
  const due = [...[...pages.keys()].filter((path) => !seen.has(path)), ...known].slice(0, limit);

  let checked = 0;
  for (const path of due) {
    if (stopping) break;
    try {
      const result = await withLimit(() => inspect(pages.get(path)), INSPECT_LIMIT);
      const data = { state: cut(result?.indexStatusResult?.coverageState || "Unknown", 80), checked_at: new Date() };
      if (stopping) break;
      await prisma.pageCheck.upsert({ where: { path }, update: data, create: { path, ...data } });
      checked += 1;
    } catch (error) {
      console.error("[page-check]", error.message);
      if (refused(error)) break;
    }
    await sleep(pause);
  }
  return { checked };
}

export function startPageChecks() {
  if (!config.google_page_checks || process.env.NODE_TEST_CONTEXT || !getCredentials()) return;
  const run = async () => {
    // Once a day however often the server restarts
    const { _max } = await prisma.pageCheck.aggregate({ _max: { checked_at: true } });
    if (Date.now() - (_max.checked_at ?? 0) > DAY / 2) await checkPages();
  };
  const safely = () => run().catch((error) => console.error("[page-check]", error.message));
  setTimeout(safely, 60_000).unref();
  setInterval(safely, DAY).unref();
}
