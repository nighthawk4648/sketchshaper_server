import { prisma } from "../../db/prisma.mjs";
import { IMAGE_SEARCH_LIMITS } from "./search.config.mjs";

const WEEK = IMAGE_SEARCH_LIMITS.free.windowMs; // the longest window: older rows are never counted

// { max, windowMs }, or null when the plan has no limit
export const limitFor = (plan) => (Object.hasOwn(IMAGE_SEARCH_LIMITS, plan) ? IMAGE_SEARCH_LIMITS[plan] : IMAGE_SEARCH_LIMITS.free);

const usedSince = (siteUserId, windowMs, now) =>
  prisma.imageSearchUse.count({ where: { site_user_id: siteUserId, created_at: { gt: new Date(now.getTime() - windowMs) } } });

export async function hasSearchLeft(siteUserId, plan, now = new Date()) {
  const limit = limitFor(plan);
  return !limit || (await usedSince(siteUserId, limit.windowMs, now)) < limit.max;
}

// The same count, for the admin's member page: { used, max, windowMs }, or null when there is no limit
export async function searchUsage(siteUserId, plan, now = new Date()) {
  const limit = limitFor(plan);
  return limit && { used: await usedSince(siteUserId, limit.windowMs, now), ...limit };
}

// One successful search; also drops this user's rows that no window needs any more
export async function recordSearch(siteUserId, now = new Date()) {
  await prisma.imageSearchUse.create({ data: { site_user_id: siteUserId, created_at: now } });
  await prisma.imageSearchUse.deleteMany({ where: { site_user_id: siteUserId, created_at: { lt: new Date(now.getTime() - WEEK) } } });
}
