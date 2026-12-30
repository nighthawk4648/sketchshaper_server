import { prisma } from "../../db/prisma.mjs";
import { recordStep } from "../dashboard/record.mjs";

const KEEP_DAYS = 30;
const SAME_DOWNLOAD_MS = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

// Rows created before this are deleted
export const downloadsBefore = (now = new Date()) => new Date(now.getTime() - KEEP_DAYS * DAY);

// Downloads being saved right now: requests at the same moment would all pass the lookup below
const saving = new Set();

// Called beside the download: never throws, so a file is never held back by it
export async function recordDownload({ siteUserId, assetId, source }) {
  const key = `${siteUserId}:${assetId}:${source}`;
  if (saving.has(key)) return;
  saving.add(key);
  try {
    const seen = await prisma.assetDownload.findFirst({
      where: { site_user_id: siteUserId, asset_id: assetId, source, created_at: { gt: new Date(Date.now() - SAME_DOWNLOAD_MS) } },
      select: { id: true },
    });
    if (!seen) {
      await prisma.assetDownload.create({ data: { site_user_id: siteUserId, asset_id: assetId, source } });
      await recordStep(siteUserId, "downloaded", assetId);
    }
  } catch (error) {
    console.error("[download-log]", error.message);
  } finally {
    saving.delete(key);
  }
}

// `where` narrows it, so a test can purge only its own rows
export const purgeDownloads = (where) => prisma.assetDownload.deleteMany({ where: { ...where, created_at: { lt: downloadsBefore() } } });

const purge = () => purgeDownloads().catch((error) => console.error("[download-purge]", error.message));

export function startDownloadPurge() {
  setTimeout(purge, 5000).unref();
  setInterval(purge, DAY).unref();
}
