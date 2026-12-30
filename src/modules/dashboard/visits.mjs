// Our own visitor count: what the website says about each page a visitor sees.
// No address, account or full browser string is kept.
import { prisma } from "../../db/prisma.mjs";
import { ADMIN_COOKIE, readCookie } from "../../utils/session.mjs";
import { browserOf } from "../admin/adminLog.mjs";
import { cleanPage, cleanSource } from "./record.mjs";

const VISIT_GAP = 30 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{22}$/; // made in the browser
const ACTIONS = ["read_end", "search", "wall", "outbound", "download"];
// "Cubot" is a phone maker
const ROBOTS = /(?<!cu)bot|crawl|spider|slurp|headless|lighthouse|preview|monitor|curl|wget|python|http.?client|okhttp|go-http|axios|node-fetch|undici|^node$|java\/|libwww|postman/i;

const isId = (value) => typeof value === "string" && ID.test(value);

// Robots and the owner's own browser are not visitors
function counted(req) {
  const agent = req.get("user-agent");
  return Boolean(agent) && !ROBOTS.test(agent) && readCookie(req, ADMIN_COOKIE) === null;
}

export function deviceOf(agent) {
  if (/iPad/.test(agent) || (/Android/.test(agent) && !/Mobile/.test(agent))) return "tablet";
  return /iPhone|iPod|Android|Mobile/.test(agent) ? "phone" : "computer";
}

// Set by Cloudflare; XX is unknown and T1 is Tor
const countryOf = (req) => {
  const code = req.get("cf-ipcountry")?.toUpperCase();
  return /^[A-Z]{2}$/.test(code) && code !== "XX" ? code : null;
};

// Events of one visitor are handled one after another, so two tabs opened together make one visit
const queues = new Map();
function inTurn(key, job) {
  const run = (queues.get(key) ?? Promise.resolve()).then(job);
  const settled = run.catch(() => {}).then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  queues.set(key, settled);
  return run;
}

// Page views being saved: a report that comes right behind one waits for it
const saving = new Map();

async function addView({ visitor, key, path, ...about }) {
  // The same page view sent twice counts once
  if (await prisma.pageView.findUnique({ where: { key }, select: { id: true } })) return;
  const now = new Date();
  const pages = { create: { key, path, at: now } };
  const open = await prisma.visit.findFirst({
    where: { visitor, last_at: { gt: new Date(now - VISIT_GAP) } },
    orderBy: { last_at: "desc" },
    select: { id: true },
  });
  if (open) {
    await prisma.visit.update({ where: { id: open.id }, data: { last_at: now, views: { increment: 1 }, pages } });
    return;
  }
  const earlier = await prisma.visit.findFirst({ where: { visitor }, select: { id: true } });
  await prisma.visit.create({
    data: { visitor, ...about, started_at: now, last_at: now, is_new: !earlier, first_path: path, views: 1, pages },
  });
}

export async function view(req, { visitor, view: key, path, source }) {
  const page = cleanPage(path);
  if (!counted(req) || !isId(visitor) || !isId(key) || !page) return;
  const agent = req.get("user-agent");
  const about = { source: cleanSource(source), country: countryOf(req), device: deviceOf(agent), browser: browserOf(agent) ?? "Other" };
  const saved = inTurn(visitor, () => addView({ visitor, key, path: page, ...about }));
  saving.set(key, saved);
  try {
    await saved;
  } finally {
    if (saving.get(key) === saved) saving.delete(key);
  }
}

// `seconds` is all the time that page has been on screen so far
export async function stay(req, { view: key, seconds }) {
  if (!counted(req) || !isId(key) || typeof seconds !== "number" || !(seconds >= 0)) return;
  await saving.get(key)?.catch(() => {});
  const total = Math.min(Math.floor(seconds), 3600);
  await prisma.$transaction(async (tx) => {
    // Locked, so two reports of one page add the difference once
    const [page] = await tx.$queryRaw`SELECT visit_id, seconds FROM PageView WHERE \`key\` = ${key} FOR UPDATE`;
    if (!page) return;
    const more = Math.max(total - page.seconds, 0);
    await tx.$executeRaw`UPDATE PageView SET seconds = seconds + ${more} WHERE \`key\` = ${key}`;
    // An old tab opened again must not bring a finished visit back to life: the next page starts a new one
    const open = new Date(Date.now() - VISIT_GAP);
    await tx.$executeRaw`UPDATE Visit SET seconds = seconds + ${more}, last_at = IF(last_at > ${open}, UTC_TIMESTAMP(3), last_at) WHERE id = ${page.visit_id}`;
  });
}

export async function action(req, { view: key, name }) {
  if (!counted(req) || !isId(key) || !ACTIONS.includes(name)) return;
  await saving.get(key)?.catch(() => {});
  await prisma.$executeRaw`INSERT INTO VisitAction (visit_id, action, count) SELECT visit_id, ${name}, 1 FROM PageView WHERE \`key\` = ${key}
    ON DUPLICATE KEY UPDATE count = count + 1`;
}
