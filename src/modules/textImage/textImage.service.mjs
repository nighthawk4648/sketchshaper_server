import crypto from "crypto";
import fs from "fs";
import path from "path";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import { sanitizeFileName } from "../../middlewares/uploads/upload.mjs";
import { escapeLike } from "../../utils/likeEscape.mjs";
import { AuthError } from "../auth/auth.service.mjs";

const MAX_WIDTH = 1600;
const KEEP_DAYS = 2;
const DAY = 24 * 60 * 60 * 1000;
const FORMATS = ["jpeg", "png", "webp"];

export const BAD_PICTURE = "Only JPG, PNG and WebP pictures are allowed.";

// Tests point dir at a temporary folder
export const textImages = { dir: path.join(process.cwd(), "uploads", "text") };

// Every column that can hold admin-written text with these pictures. Keep in sync with prisma/schema.prisma.
export const TEXT_COLUMNS = {
  blog: ["short_description", "paragraph_one", "paragraph_two", "paragraph_three"],
  page: ["content", "short_description"],
  asset: ["short_description"],
  category: ["short_description"],
  subCategory: ["short_description"],
  aboutUs: ["short_description", "content"],
  setting: ["site_description", "site_footer", "site_address"],
  slider: ["short_description"],
  innovativeFurnitures: ["short_description"],
  supportedBy: ["short_description"],
};

export async function saveTextImage(file) {
  if (!file) throw new AuthError(BAD_PICTURE, 400);

  let picture;
  try {
    const image = sharp(file.buffer, { limitInputPixels: 50_000_000 });
    // The content decides, not the file name or mimetype
    if (!FORMATS.includes((await image.metadata()).format)) throw new AuthError(BAD_PICTURE, 400);
    picture = await image
      .rotate() // keeps phone photos upright; the re-encode drops location data
      .resize({ width: MAX_WIDTH, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new AuthError(BAD_PICTURE, 400);
  }

  // Random tail: the same name in the same millisecond must not overwrite
  const name = `${path.parse(sanitizeFileName(file.originalname)).name}-${crypto.randomBytes(4).toString("hex")}.webp`;
  await fs.promises.mkdir(textImages.dir, { recursive: true });
  await fs.promises.writeFile(path.join(textImages.dir, name), picture.data, { flag: "wx" });
  return { file: `text/${name}`, width: picture.info.width, height: picture.info.height };
}

// File name only: the host in the text differs between local and live
const isUsed = async (name) => {
  const counts = await Promise.all(
    Object.entries(TEXT_COLUMNS).map(([model, cols]) =>
      prisma[model].count({ where: { OR: cols.map((c) => ({ [c]: { contains: escapeLike(name) } })) } }),
    ),
  );
  return counts.some((n) => n > 0);
};

// Deletes text pictures no text uses; never throws
export async function removeUnusedTextImages(now = Date.now()) {
  try {
    const entries = await fs.promises.readdir(textImages.dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      try {
        const file = path.join(textImages.dir, entry.name);
        // A new picture may be in a text that is not saved yet
        if (now - (await fs.promises.stat(file)).mtimeMs < KEEP_DAYS * DAY) continue;
        if (await isUsed(entry.name)) continue;
        await fs.promises.unlink(file);
      } catch (error) {
        console.error("[text-image-cleanup]", entry.name, error.message);
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("[text-image-cleanup]", error.message);
  }
}

export function startTextImageCleanup() {
  setTimeout(removeUnusedTextImages, 5000).unref();
  setInterval(removeUnusedTextImages, DAY).unref();
}
