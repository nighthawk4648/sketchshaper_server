import { prisma } from "../../db/prisma.mjs";
import { pageParams } from "../../utils/pageParams.mjs";

const KEEP_DAYS = 365;
const DAY = 24 * 60 * 60 * 1000;
const ACTIONS = ["added", "changed", "deleted", "signed_in"];

// Cut by characters, the way the database counts them
export const cut = (value, max) => [...String(value ?? "")].slice(0, max).join("");

// iOS and Android come first: their strings also say "Mac OS X" and "Linux"
const BROWSERS = [[/Edg/, "Edge"], [/OPR\//, "Opera"], [/SamsungBrowser/, "Samsung Internet"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]];
const SYSTEMS = [[/Windows/, "Windows"], [/iPhone|iPad/, "iOS"], [/Android/, "Android"], [/Mac OS X/, "Mac"], [/Linux/, "Linux"]];

export const browserOf = (userAgent) => BROWSERS.find(([mark]) => mark.test(userAgent))?.[1];

// "Chrome on Windows", shown for a sign-in
export function browserName(userAgent = "") {
  const browser = browserOf(userAgent);
  const system = SYSTEMS.find(([mark]) => mark.test(userAgent))?.[1];
  return browser && system ? `${browser} on ${system}` : "Unknown browser";
}

// Never throws: history must not break what was done
export async function record({ admin, action, item = "", itemId = null, place }) {
  try {
    await prisma.adminLog.create({
      data: {
        admin_id: admin.id,
        admin_name: cut(admin.name || admin.email, 254),
        action,
        item: cut(item, 255),
        item_id: Number.isInteger(itemId) && itemId > 0 && itemId <= 2147483647 ? itemId : null,
        place: cut(place, 100),
      },
    });
  } catch (error) {
    console.error("[admin-log]", error.message);
  }
}

// Newest first
export async function listHistory({ page = 1, limit = 20, action = "", admin = "" } = {}) {
  const where = {
    ...(ACTIONS.includes(action) && { action }),
    // Anything that is not an id matches nobody, rather than showing everyone's history
    ...(admin && { admin_id: /^\d{1,9}$/.test(admin) ? Number(admin) : 0 }),
  };
  const take = Math.min(Math.max(parseInt(limit) || 20, 1), 100);
  const { page: safePage } = pageParams({ page, limit: take });
  const [rows, total] = await Promise.all([
    prisma.adminLog.findMany({
      where,
      include: { admin: { select: { id: true, name: true } } },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
      skip: (safePage - 1) * take,
      take,
    }),
    prisma.adminLog.count({ where }),
  ]);
  const result = rows.map((row) => ({
    id: row.id,
    at: row.created_at,
    admin: row.admin,
    name: row.admin_name,
    action: row.action,
    item: row.item,
    itemId: row.item_id,
    where: row.place,
  }));
  return { result, pagination: { total, totalPages: Math.ceil(total / take) || 1, currentPage: safePage, limit: take } };
}

// Rows created before this are deleted
export const logBefore = (now = new Date()) => new Date(now.getTime() - KEEP_DAYS * DAY);

// `where` narrows it, so a test can purge only its own rows
export const purgeAdminLog = (where) => prisma.adminLog.deleteMany({ where: { ...where, created_at: { lt: logBefore() } } });

const purge = () => purgeAdminLog().catch((error) => console.error("[admin-log-purge]", error.message));

export function startAdminLogPurge() {
  setTimeout(purge, 5000).unref();
  setInterval(purge, DAY).unref();
}
