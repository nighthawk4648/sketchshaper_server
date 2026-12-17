import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (date) => date.toISOString().slice(0, 10);

// Last `days` UTC days ending at `today`, oldest first, zeros for days without a row.
// Starts no earlier than the first row (days before tracking began are left out), unless clipToFirst is false.
export function fillDownloadDays(rows, today, days = 30, { clipToFirst = true } = {}) {
  if (!rows.length && clipToFirst) return [];
  const counts = new Map(rows.map((r) => [dayKey(r.day), r.count]));
  const end = Date.parse(dayKey(today));
  const windowStart = end - (days - 1) * DAY_MS;
  const start = clipToFirst ? Math.max(windowStart, Math.min(...rows.map((r) => r.day.getTime()))) : windowStart;
  const result = [];
  for (let t = start; t <= end; t += DAY_MS) {
    const day = dayKey(new Date(t));
    result.push({ day, count: counts.get(day) ?? 0 });
  }
  return result;
}

// Rows created per UTC day since `since`. Table names come from this fixed list, never from input.
const COUNT_TABLES = ["SiteUser", "PhotoSearch"];
export async function countsByDay(table, since) {
  if (!COUNT_TABLES.includes(table)) throw new Error(`Cannot count days for ${table}`);
  const rows = await prisma.$queryRaw`SELECT DATE(created_at) AS day, COUNT(*) AS count FROM ${Prisma.raw(table)} WHERE created_at >= ${since} GROUP BY DATE(created_at)`;
  return rows.map((r) => ({ day: new Date(`${dayKey(new Date(r.day))}T00:00:00Z`), count: Number(r.count) }));
}
