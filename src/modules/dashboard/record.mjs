// What the server writes down for the dashboard. Every function catches its own errors: recording must never
// break or slow what a visitor is doing.
import crypto from "crypto";
import { prisma } from "../../db/prisma.mjs";
import { cut } from "../admin/adminLog.mjs";
import { DAY } from "./range.mjs";

const KEEP_DAYS = 400;
const NAME_LIMIT = 500; // different names per kind and day, so junk cannot fill the database
const ERROR_LIMIT = 100; // new errors per place and day, for the same reason

// Adds to today's count. Raw SQL so two at once both count.
export async function countDay(kind, name, by = 1) {
  try {
    const key = cut(name, 191);
    if (await prisma.$executeRaw`UPDATE DayCount SET count = count + ${by} WHERE kind = ${kind} AND name = ${key} AND day = UTC_DATE()`) return;
    // Only a new name needs the names counted
    const [{ names }] = await prisma.$queryRaw`SELECT COUNT(*) AS names FROM DayCount WHERE kind = ${kind} AND day = UTC_DATE()`;
    const saved = Number(names) >= NAME_LIMIT ? "other" : key;
    await prisma.$executeRaw`INSERT INTO DayCount (kind, name, day, count) VALUES (${kind}, ${saved}, UTC_DATE(), ${by})
      ON DUPLICATE KEY UPDATE count = count + ${by}`;
  } catch (error) {
    console.error("[day-count]", error.message);
  }
}

// `assetId` is kept as the last one
export async function recordStep(siteUserId, step, assetId = null) {
  try {
    await prisma.$executeRaw`INSERT INTO MemberStep (site_user_id, step, count, asset_id, first_at, last_at)
      VALUES (${siteUserId}, ${step}, 1, ${assetId}, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE count = count + 1, asset_id = COALESCE(${assetId}, asset_id), last_at = UTC_TIMESTAMP(3)`;
  } catch (error) {
    console.error("[member-step]", error.message);
  }
}

export const lastLine = (value) =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1) || "";

const EMAIL = /[^\s@"<>()[\]{},;:=/\\]+@[^\s@"'<>()[\]{},;:/\\]+\.[^\s@"'<>()[\]{},;:/\\]+/g;
// Hide first, cut after: a cut address no longer looks like one
export const hideEmails = (text) => text.slice(0, 2000).replace(/%40/gi, "@").replace(EMAIL, "[email]");

// An address without its query and hash. The extension's poll address holds a sign-in secret.
export const cleanPath = (path) => cut(hideEmails(String(path).split(/[?#]/)[0].replace(/(\/extension\/poll\/)[^/]+/i, "$1...")), 191);

const fingerprintOf = (...parts) => crypto.createHash("sha1").update(parts.join("\n").replace(/\d+/g, "#")).digest("hex");
const MANY = { title: "Many different errors", text: "More new errors in one day than are listed one by one", where: "" };

// One row per kind of failure: numbers do not make two of them different
export async function recordError({ place, title, detail = "", path = "", ref = null }) {
  try {
    const text = cut(hideEmails(lastLine(detail)), 300);
    const where = cleanPath(path);
    let row = { title, text, where, fingerprint: fingerprintOf(place, title, text, where) };
    if (!(await prisma.siteError.count({ where: { fingerprint: row.fingerprint } }))) {
      const [{ fresh }] = await prisma.$queryRaw`SELECT COUNT(*) AS fresh FROM SiteError WHERE place = ${place} AND first_at >= UTC_DATE()`;
      if (Number(fresh) >= ERROR_LIMIT) row = { ...MANY, fingerprint: fingerprintOf(place, MANY.title) };
    }
    const { fingerprint } = row;
    await prisma.$executeRaw`INSERT INTO SiteError (fingerprint, place, title, detail, path, ref, first_at, last_at)
      VALUES (${fingerprint}, ${place}, ${row.title}, ${row.text}, ${row.where}, ${ref}, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
      ON DUPLICATE KEY UPDATE ref = ${ref}, last_at = UTC_TIMESTAMP(3), solved_at = NULL`;
    await prisma.$executeRaw`INSERT INTO SiteErrorDay (error_id, day, count)
      SELECT id, UTC_DATE(), 1 FROM SiteError WHERE fingerprint = ${fingerprint}
      ON DUPLICATE KEY UPDATE count = count + 1`;
  } catch (error) {
    console.error("[error-log]", error.message);
  }
}

const TITLES = [
  ["Payment page did not load", /^\/polar\/checkout$/i],
  ["Photo search did not answer", /^\/search\/image$/i],
  ["Search did not answer", /^\/(search|catalog)(\/|$)/i],
  ["A download failed", /^\/assets\/[^/]+\/download$/i],
  ["Signing in or up failed", /^\/(auth|google)(\/|$)/i],
];
const ADMIN_PLACES = /^\/(admins|assets|categories|sub-categories|blogs|sliders|popup|gallery|supportedBy|pages|social|innovative|general|members|payments|dashboard|text-images|extension-downloads|contact|photo-searches)(\/|$)/i;
// Writes under those addresses that no admin makes while saving
const NOT_SAVING = /^\/(extension-downloads\/increment|admins\/(login|logout|forgot-password|link|set-password))$/i;

// Plain words for what broke, by address
export function errorTitle(method, path) {
  const address = String(path).split(/[?#]/)[0].replace(/^\/api(?=\/)/i, "").replace(/\/+$/, "");
  const found = TITLES.find(([, pattern]) => pattern.test(address));
  if (found) return found[0];
  if (method === "POST" && address.toLowerCase() === "/contact") return "A message was not sent";
  const writes = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
  return writes && ADMIN_PLACES.test(address) && !NOT_SAVING.test(address) ? "Saving in the admin panel failed" : "The server could not answer";
}

// server.mjs puts this on the app, for the error handler and the photo search: tests of other parts write nothing
export function recordServerError(err, req, ref = null) {
  const path = String(req.originalUrl ?? "");
  return recordError({ place: "server", title: errorTitle(req.method, path), detail: err?.message, path, ref });
}

// A lowercase hostname or utm word saying where someone came from, or null
export function cleanSource(value) {
  if (typeof value !== "string") return null;
  const word = value.trim().toLowerCase();
  return /^[a-z0-9._-]{1,100}$/.test(word) ? word : null;
}

// The page someone arrived on, cleaned like any address
export const cleanPage = (value) => (typeof value === "string" && value.startsWith("/") ? cleanPath(value) : null);

// Rows from before this are deleted
export const keptFrom = (now = new Date()) => new Date(now.getTime() - KEEP_DAYS * DAY);

// `counts`, `errors` and `visits` narrow it, so a test can purge only its own rows
export function purgeDashboard({ counts, errors, visits } = {}) {
  const old = keptFrom();
  return Promise.all([
    prisma.dayCount.deleteMany({ where: { ...counts, day: { lt: old } } }),
    prisma.siteErrorDay.deleteMany({ where: { ...(errors && { error: errors }), day: { lt: old } } }),
    prisma.siteError.deleteMany({ where: { ...errors, last_at: { lt: old } } }),
    prisma.visit.deleteMany({ where: { ...visits, started_at: { lt: old } } }), // its pages and actions go with it
  ]);
}

const purge = () => purgeDashboard().catch((error) => console.error("[dashboard-purge]", error.message));

export function startDashboardPurge() {
  setTimeout(purge, 5000).unref();
  setInterval(purge, DAY).unref();
}
