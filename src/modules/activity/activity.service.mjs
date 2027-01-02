import { prisma } from "../../db/prisma.mjs";
import { config } from "../../config/config.mjs";
import { findMember } from "../members/members.service.mjs";
import { loadForAccess, membershipOf } from "../pro/pro.service.mjs";
import { searchUsage } from "../search/image.quota.mjs";
import { polarData } from "../payments/polarData.mjs";
import { checkoutFacts, offerIds, orderPayment, rowsOfMember, unpaidCheckouts } from "../payments/summary.mjs";

const DAY = 24 * 60 * 60 * 1000;
const MAX_ITEMS = 1000;
const MAX_DEVICES = 5;

// The first match wins: Edge and Opera also say "Chrome", an iPhone says "Mac OS X", Android says "Linux"
const BROWSERS = [
  ["Edge", /Edg(A|iOS|e)?\//],
  ["Opera", /OPR\/|OPiOS\/|Opera/],
  ["Firefox", /Firefox\/|FxiOS\//],
  ["Chrome", /Chrome\/|CriOS\//],
  ["Safari", /Safari\//],
];
const SYSTEMS = [
  ["iPhone", /iPhone/],
  ["iPad", /iPad/],
  ["Android", /Android/],
  ["Windows", /Windows/],
  ["Mac", /Macintosh|Mac OS X/],
  ["Linux", /Linux/],
];
const firstMatch = (list, text) => list.find(([, pattern]) => pattern.test(text))?.[0];

export function deviceName(userAgent) {
  const browser = firstMatch(BROWSERS, userAgent || "");
  const system = firstMatch(SYSTEMS, userAgent || "");
  return browser && system ? `${browser} on ${system}` : "Unknown device";
}

// The admin says where its week starts (its own clock); without a sensible answer, 7 UTC days ending today
export function weekStart(from, now = new Date()) {
  const asked = Date.parse(from);
  if (asked <= now.getTime() && asked >= now.getTime() - 8 * DAY) return new Date(asked);
  return new Date(Date.parse(now.toISOString().slice(0, 10)) - 6 * DAY);
}

// paid_on is a date without a time. The week starts at midnight on the admin's clock, so the nearest UTC midnight is that date
export const firstDay = (start) => new Date(new Date(start.getTime() + DAY / 2).toISOString().slice(0, 10));

// "The week before" only means something when the member and the saved downloads both go back that far
export const hasWeekBefore = (joined, oldestDownload, start) => joined <= start && Boolean(oldestDownload) && oldestDownload <= start;

const downloadItem = ({ created_at, source, asset }) => ({
  type: "download",
  at: created_at,
  source,
  asset: { id: asset.id, name: asset.name, cover: asset.cover, isPro: asset.access_type !== "free", subCategory: asset.sub_category.name },
});

// Unpaid checkouts and payments from Polar; a paid checkout is the payment
function polarItems(data, memberId) {
  const own = rowsOfMember(data, memberId);
  const ids = offerIds(config.polar_offer);
  return [
    ...unpaidCheckouts(own.checkouts).map((c) => ({ type: "checkout", ...checkoutFacts(c, ids) })),
    ...own.orders.map(orderPayment).map(({ at, id, plan, period, kind, paid, currency }) => ({ type: "payment", at, id, plan, period, kind, paid, currency })),
  ];
}

export async function memberActivity(id, { from } = {}, now = new Date()) {
  const user = await findMember(id);
  const start = weekStart(from, now);
  const beforeStart = new Date(start.getTime() - 7 * DAY);
  const mine = { site_user_id: user.id };
  const since = { ...mine, created_at: { gte: start } };
  const before = { ...mine, created_at: { gte: beforeStart, lt: start } };
  const latest = { orderBy: { created_at: "desc" } };
  const live = { ...mine, expires_at: { gt: now } };
  const kept = { thumb: { not: null } }; // a search whose photo an admin deleted is not activity any more

  const [downloads, searches, manual, downloadsBefore, searchesBefore, oldest] = await Promise.all([
    prisma.assetDownload.findMany({
      where: since,
      ...latest,
      take: MAX_ITEMS,
      include: { asset: { select: { id: true, name: true, cover: true, access_type: true, sub_category: { select: { name: true } } } } },
    }),
    prisma.photoSearch.findMany({
      where: { ...since, ...kept },
      ...latest,
      take: MAX_ITEMS,
      select: { id: true, created_at: true, guess: true, results: true, outcome: true },
    }),
    prisma.manualPayment.findMany({ where: { ...mine, paid_on: { gte: firstDay(start) } } }),
    prisma.assetDownload.count({ where: before }),
    prisma.photoSearch.count({ where: { ...before, ...kept } }),
    prisma.assetDownload.findFirst({ orderBy: { created_at: "asc" }, select: { created_at: true } }), // anyone's: since when they are saved
  ]);
  const [lastDownload, lastSearch, lastSignIn, sessions, extensions, account, polar] = await Promise.all([
    prisma.assetDownload.findFirst({ where: mine, ...latest }),
    prisma.photoSearch.findFirst({ where: { ...mine, ...kept }, ...latest, select: { created_at: true } }),
    prisma.session.findFirst({ where: { ...mine, kind: { in: ["website", "extension"] } }, ...latest }),
    prisma.session.findMany({ where: { ...live, kind: "website" }, ...latest, select: { user_agent: true } }),
    prisma.session.count({ where: { ...live, kind: "extension" } }),
    loadForAccess(user.id),
    polarData().catch(() => null),
  ]);

  const items = [
    ...downloads.map(downloadItem),
    ...searches.map(({ created_at, ...search }) => ({ type: "search", at: created_at, ...search })),
    ...manual.map((p) => ({ type: "manual", at: p.paid_on, id: p.id, paid: p.amount_minor, currency: p.currency })),
    ...(user.created_at >= start ? [{ type: "joined", at: user.created_at }] : []),
    ...(polar ? polarItems(polar, user.id).filter((item) => Date.parse(item.at) >= start.getTime()) : []),
  ];
  const lastSeen = [
    lastDownload && { at: lastDownload.created_at, source: lastDownload.source },
    lastSearch && { at: lastSearch.created_at, source: "website" },
    lastSignIn && { at: lastSignIn.created_at, source: lastSignIn.kind },
  ].filter(Boolean);

  return {
    from: start,
    items: items.sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, MAX_ITEMS),
    polarMissing: !polar,
    weekBefore: hasWeekBefore(user.created_at, oldest?.created_at, beforeStart) ? { downloads: downloadsBefore, searches: searchesBefore } : null,
    quota: await searchUsage(user.id, membershipOf(account, account.patreon_link).plan, now),
    devices: [...new Set(sessions.map((s) => deviceName(s.user_agent)))].slice(0, MAX_DEVICES), // never the raw text or the address
    extensionConnected: extensions > 0,
    lastActive: lastSeen.sort((a, b) => b.at - a.at)[0] || null,
  };
}
