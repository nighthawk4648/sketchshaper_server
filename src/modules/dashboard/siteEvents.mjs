// The small things the website tells the server. Always answered with nothing; unknown or bad input is ignored.
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import { SITE_COOKIE, findSession, readCookie } from "../../utils/session.mjs";
import { browserName, cut } from "../admin/adminLog.mjs";
import { cleanPath, countDay, hideEmails, lastLine, recordError, recordStep } from "./record.mjs";
import { action, stay, view } from "./visits.mjs";
import { POPUP_COUNTS } from "../popup/popup.service.mjs";

const memberId = async (req) => (await findSession(readCookie(req, SITE_COOKIE), "website"))?.site_user?.id;
const isPath = (value) => typeof value === "string" && value.startsWith("/");

const EVENTS = {
  view,
  stay,
  action,
  async not_found(req, { path }) {
    if (isPath(path)) await countDay("not_found", cleanPath(path));
  },
  async search(req, { text }) {
    if (typeof text !== "string" || text.length > 1000) return;
    const words = text.toLowerCase().replace(/\s+/g, " ").trim();
    const length = [...words].length;
    // An email address or a phone number is about a person, not about what they look for
    if (length < 2 || length > 60 || words.includes("@") || words.replace(/\D/g, "").length >= 7) return;
    await countDay("search", words);
  },
  async wanted_pro(req, { assetId }) {
    const id = await memberId(req);
    if (!id || !/^[1-9]\d{0,8}$/.test(assetId)) return;
    const asset = await prisma.asset.findUnique({ where: { id: Number(assetId) }, select: { id: true } });
    if (asset) await recordStep(id, "wanted_pro", asset.id);
  },
  async prices(req) {
    const id = await memberId(req);
    if (id) await recordStep(id, "prices");
  },
  async popup(req, { what, round }) {
    if (!POPUP_COUNTS.includes(what)) return;
    const current = await prisma.popup.findUnique({ where: { id: 1 }, select: { round: true } });
    // Only the round that is on show now
    if (current?.round === round) await countDay("popup", `${round}:${what}`);
  },
  // A click on a slide's button
  async slide(req, { id }) {
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) return;
    if (await prisma.slider.count({ where: { id } })) await countDay("slide", String(id));
  },
  async error(req, { message, path }) {
    if (typeof message !== "string" || !message.trim() || !isPath(path)) return;
    const detail = `${cut(hideEmails(lastLine(message)), 200)} (${browserName(req.get("user-agent"))})`;
    await recordError({ place: "website", title: "A page stopped working", detail, path });
  },
};

export async function siteEvent(req, res) {
  try {
    const { type, ...body } = req.body || {};
    if (typeof type === "string" && Object.hasOwn(EVENTS, type)) await EVENTS[type](req, body);
  } catch (error) {
    console.error("[site-events]", error.message);
  }
  res.status(204).end();
}

// For server.mjs, before the other body readers. The website sends no Content-Type, so the browser needs no
// permission request (lost when a tab closes) and calls the JSON plain text.
export const readEvent = express.json({ type: ["application/json", "text/plain"], limit: "10kb" });

// For server.mjs: a body that cannot even be read is junk like any other
export const ignoreUnreadable = (err, req, res, next) => res.status(204).end();
