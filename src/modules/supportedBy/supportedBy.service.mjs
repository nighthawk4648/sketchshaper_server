import fs from "fs";
import path from "path";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import { sanitizeFileName } from "../../middlewares/uploads/upload.mjs";
import { removeUploads, oldFiles, pickPicture } from "../../utils/uploadFiles.mjs";
import { NO_ACCESS } from "../../middlewares/auth/adminAccess.mjs";
import {
  LINK_ERROR, STALE, buttonLink, cleanFields, day, dayState, fail, flag, isObject, oneOf, readData, refuse, shortText,
  toDay, whole,
} from "../../utils/promoFields.mjs";
import { address } from "../../utils/socialFields.mjs";
import { FORMATS } from "../siteSettings/siteSettings.service.mjs";

const ONE = { id: 1 }; // the one SupportedSection row
const MAX_LOGOS = 30;
const MAX_ID = 2147483647;
const MAX_SVG = 1024 * 1024; // every homepage visitor loads it
const ORDER = [{ order: "asc" }, { id: "asc" }];
const UNREADABLE = "The request could not be read.";

// What an admin sets; the switch is apart
const SECTION = {
  title: shortText(80),
  text: (value, name) => shortText(190)(value, name).replace(/[\r\n]+/g, " "), // one line
  button_on: flag,
  button_text: shortText(40),
  button_link: buttonLink,
};

const LOOK = {
  layout: oneOf("still", "moving"),
  speed: oneOf("slow", "normal", "fast"),
  card: oneOf("dark", "light", "none"),
  size: oneOf("small", "medium", "large"),
  colour: oneOf("own", "grey"),
  align: oneOf("center", "left"),
  cols: whole(3, 6),
  phone: whole(2, 4),
  ticks: flag,
  glow: flag,
};

const LOGO = {
  name: (value, name) => shortText(80)(value, name) || refuse("Add a name"),
  url: (value) => (typeof value === "string" && !value.trim() ? "" : address(value)),
  is_shown: flag,
  zoom: whole(50, 150),
  back: oneOf("same", "light", "dark", "none"),
  last_day: day,
};

const lookOf = (row) => Object.fromEntries(Object.keys(LOOK).map((key) => [key, row[key]]));

const publicLogo = ({ id, name, url, image, zoom, back }) => ({ id, name, url, image, zoom, back });

// The logos of a save, each checked, with the file that came for it
function readLogos(list, files) {
  if (!Array.isArray(list)) refuse(UNREADABLE);
  if (list.length > MAX_LOGOS) refuse(`The list takes at most ${MAX_LOGOS} logos.`);
  const keys = new Set();
  const ids = new Set();
  return list.map((logo) => {
    if (!isObject(logo)) refuse(UNREADABLE);
    const { id, key } = logo;
    if (typeof key !== "string" || !/^[a-z0-9-]{1,40}$/.test(key) || keys.has(key)) refuse(UNREADABLE);
    keys.add(key);
    if (id !== null) {
      whole(1, MAX_ID)(id, "id");
      if (ids.has(id)) refuse("A logo is listed twice.");
      ids.add(id);
    }

    const data = cleanFields(LOGO, logo);
    const upload = pickPicture(files, `image-${key}`, true);
    if (id === null && !upload) refuse("Add a picture");
    return { id, data, upload };
  });
}

// An SVG is stored as it came, and never given to sharp, which would draw other files of uploads/ into it
async function checkSvg(file) {
  if (file.size > MAX_SVG) refuse("This picture is too large");
  if (!/<svg[\s>]/i.test(await fs.promises.readFile(file.path, "utf8"))) refuse("This file is not a picture");
}

// Makes the WebP from a raster upload. Its name in uploads/ goes into `made` first, so a half-written file is removed too
async function logoPicture(file, made) {
  let data;
  try {
    const picture = sharp(file.path, { limitInputPixels: 50_000_000 });
    if (!FORMATS.includes((await picture.metadata()).format)) throw new Error("not a picture");
    data = await picture
      .rotate() // phone photos stand upright
      .resize(800, 480, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 })
      .toBuffer();
  } catch (error) {
    refuse(/pixel limit/i.test(error.message) ? "This picture is too large" : "This file is not a picture");
  }
  const name = sanitizeFileName(`${path.parse(file.originalname).name}.webp`);
  made.push(name);
  await fs.promises.writeFile(path.resolve("uploads", name), data, { flag: "wx" });
  return name;
}

class SupportedByService {
  async read() {
    const [section, rows] = await Promise.all([
      prisma.supportedSection.findUnique({ where: ONE }),
      prisma.supportedLogo.findMany({ orderBy: ORDER }),
    ]);
    // shown, and the last day has not passed
    const live = rows.filter((row) => row.is_shown && dayState(row) === "on");
    return { section, rows, live };
  }

  async getSite() {
    const { section, live } = await this.read();
    if (!section.is_on) return { is_on: false };
    return {
      is_on: true,
      title: section.title,
      text: section.text,
      button: section.button_on ? { text: section.button_text, link: section.button_link } : null,
      look: lookOf(section),
      logos: live.map(publicLogo),
    };
  }

  // The old shape, for the website version that is live now: one entry with five pictures
  async getList() {
    const { section, live } = await this.read();
    if (!section.is_on || !live.length) return [];
    const [imageOne = "", imageTwo = "", imageThree = "", imageFour = "", imageFive = ""] = live.map((row) => row.image);
    return [{ id: 1, title: section.title, short_description: section.text, imageOne, imageTwo, imageThree, imageFour, imageFive }];
  }

  // Every logo, for the panel
  async getEdit() {
    const { section, rows } = await this.read();
    const { version, is_on, title, text, button_on, button_text, button_link } = section;
    return {
      version, is_on, title, text, button_on, button_text, button_link,
      look: lookOf(section),
      logos: rows.map((row) => ({ ...publicLogo(row), is_shown: row.is_shown, last_day: toDay(row.last_day) })),
    };
  }

  // Everything but the switch at once. Stored logos that are not listed are deleted.
  async save(body, files = [], canDelete = false) {
    const made = []; // the WebP files made from the uploads
    try {
      const sent = readData(body);
      const version = whole(1, MAX_ID)(sent.version, "version");
      if (!isObject(sent.look)) refuse(UNREADABLE);
      const section = cleanFields(SECTION, sent);
      const look = cleanFields(LOOK, sent.look);
      if (section.button_on && !section.button_text) refuse("Add the text of the button");
      if (section.button_on && !section.button_link) refuse(LINK_ERROR);
      const logos = readLogos(sent.logos, files);

      for (const logo of logos) {
        if (!logo.upload) continue;
        const svg = /\.svg$/i.test(logo.upload.filename);
        if (svg) await checkSvg(logo.upload);
        logo.image = svg ? logo.upload.filename : await logoPicture(logo.upload, made);
      }

      const replaced = await prisma.$transaction(async (tx) => {
        // First: of two saves at once, the second waits here and then finds a newer version
        const { count } = await tx.supportedSection.updateMany({
          where: { ...ONE, version },
          data: { ...section, ...look, version: { increment: 1 } },
        });
        if (count !== 1) throw fail(409, STALE);

        const stored = new Map((await tx.supportedLogo.findMany()).map((row) => [row.id, row]));
        if (logos.some(({ id }) => id !== null && !stored.has(id))) refuse("One of the logos no longer exists.");
        const kept = new Set(logos.map(({ id }) => id));
        const gone = [...stored.values()].filter((row) => !kept.has(row.id));
        if (gone.length && !canDelete) throw fail(403, NO_ACCESS); // thrown in here, so nothing is changed
        if (gone.length) await tx.supportedLogo.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });

        const unused = gone.flatMap((row) => oldFiles("supportedLogo", row));
        for (const [order, { id, data, image }] of logos.entries()) {
          if (id === null) {
            await tx.supportedLogo.create({ data: { ...data, image, order } });
          } else {
            const after = await tx.supportedLogo.update({ where: { id }, data: { ...data, ...(image && { image }), order } });
            unused.push(...oldFiles("supportedLogo", stored.get(id), after));
          }
        }
        return unused;
      });
      await removeUploads(replaced);
    } finally {
      // Removes what no row uses: the uploads as they came, and the pictures made from them when the save is refused
      await removeUploads([...files.map((file) => file.filename), ...made]);
    }
  }

  async setOn(isOn) {
    await prisma.supportedSection.update({ where: ONE, data: { is_on: flag(isOn, "switch") } });
  }
}

export default new SupportedByService();
