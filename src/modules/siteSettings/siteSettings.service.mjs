import fs from "fs";
import path from "path";
import sharp from "sharp";
import { prisma } from "../../db/prisma.mjs";
import { sanitizeFileName } from "../../middlewares/uploads/upload.mjs";
import { setSupportEmail } from "../../utils/emailTemplates.mjs";
import { removeUploads, oldFiles, pickPicture } from "../../utils/uploadFiles.mjs";
import {
  LINK_ERROR, STALE, checkDays, cleanFields, day, dayState, fail, flag, hexColour, isLink, isObject, oneOf, readData,
  refuse, shortText, toDay, whole,
} from "../../utils/promoFields.mjs";

const ONE = { id: 1 }; // the one SiteSettings row

// What an admin sets, by card; the bar's switch and the picture are apart
const BAR = {
  strong: shortText(40),
  text: shortText(90),
  link_text: shortText(30),
  link: shortText(500), // whether it is a link is checked later, in its turn
  colors: oneOf("green", "gold", "light", "own"),
  own_bg: hexColour,
  own_text: hexColour,
  own_strong: hexColour,
  who: oneOf("free", "all"),
  pro_text: shortText(60),
  can_close: flag,
  show_days: flag,
  first_day: day,
  last_day: day,
};
const CONTACT = { whatsapp_on: flag, whatsapp: shortText(30), email: shortText(191) };
const TEXTS = { footer: shortText(300), google: shortText(300) };

// The bar's values whose column has another name
const RENAMED = {
  strong: "bar_strong",
  text: "bar_text",
  link_text: "bar_link_text",
  link: "bar_link",
  colors: "bar_colors",
  who: "bar_who",
  pro_text: "bar_pro_text",
};
const column = (key) => RENAMED[key] ?? key;

const barOf = (row) => ({
  ...Object.fromEntries(Object.keys(BAR).map((key) => [key, row[column(key)]])),
  first_day: toDay(row.first_day),
  last_day: toDay(row.last_day),
});

const isPhone = (value) => /^\+[\d ()-]+$/.test(value) && /^\d{8,15}$/.test(value.replace(/\D/g, ""));
// No ? or %: in a mailto link they could add a hidden receiver
const isEmail = (value) => /^[^\s"'<>,;()@?%]+@[^\s"'<>,;()@?%]+\.[^\s"'<>,;()@?%]+$/.test(value);

// In the order of the contract
function check(bar, contact, texts) {
  if (!bar.strong && !bar.text) refuse("Write a text for the bar");
  if (bar.link_text && !bar.link) refuse("Add the page this link opens");
  if (bar.link && !bar.link_text) refuse("Add a text for the link");
  if (bar.link && !isLink(bar.link)) refuse(LINK_ERROR);
  checkDays(bar);
  if (bar.show_days && !bar.last_day) refuse("Add a last day to count down to");
  if (contact.whatsapp_on && !isPhone(contact.whatsapp)) refuse("Start with + and the country code");
  if (!isEmail(contact.email)) refuse("This is not an email address");
  if (!texts.footer) refuse("Write the footer text");
  if (!texts.google) refuse("Write the text for Google");
}

// By content, not by name: sharp also reads SVG, which can draw other files of uploads/ into the picture
export const FORMATS = ["jpeg", "png", "webp", "gif", "heif"]; // heif is what sharp calls AVIF

// Makes the 1200 x 630 JPEG from an upload, small enough for WhatsApp; answers its name in uploads/
async function sharePicture(file) {
  let data;
  try {
    const picture = sharp(file.path, { limitInputPixels: 50_000_000 });
    if (!FORMATS.includes((await picture.metadata()).format)) throw new Error("not a picture");
    data = await picture
      .rotate() // phone photos stand upright
      .resize(1200, 630, { fit: "cover" })
      .flatten({ background: "#070b14" })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    refuse("This file is not a picture");
  }
  const name = sanitizeFileName("share-picture.jpg"); // a new stamp, never the upload's own name
  await fs.promises.writeFile(path.resolve("uploads", name), data, { flag: "wx" });
  return name;
}

// Once at server start; the emails keep their built-in address when this fails
export async function loadSupportEmail() {
  try {
    const row = await prisma.siteSettings.findUnique({ where: ONE, select: { email: true } });
    if (row?.email) setSupportEmail(row.email);
  } catch (error) {
    console.error("[site-settings]", error.message);
  }
}

class SiteSettingsService {
  read() {
    return prisma.siteSettings.findUnique({ where: ONE });
  }

  // For visitors: no bar while it is off, waiting or ended, and of the number only the digits
  async getSite() {
    const row = await this.read();
    const { first_day, ...bar } = barOf(row);
    return {
      bar: row.bar_on && dayState(row) === "on" ? { round: row.bar_round, ...bar } : null,
      whatsapp: row.whatsapp_on ? row.whatsapp.replace(/\D/g, "") : "",
      email: row.email,
      share_image: row.share_image,
      footer_text: row.footer_text,
      google_text: row.google_text,
    };
  }

  async getEdit() {
    const row = await this.read();
    return {
      version: row.version,
      bar: { is_on: row.bar_on, ...barOf(row) },
      contact: { whatsapp_on: row.whatsapp_on, whatsapp: row.whatsapp, email: row.email },
      share: { image: row.share_image },
      texts: { footer: row.footer_text, google: row.google_text },
    };
  }

  // The four cards at once
  async save(body, files = []) {
    let made; // the picture made from the upload
    try {
      const sent = readData(body);
      const version = whole(1, 2147483647)(sent.version, "version");
      if (![sent.bar, sent.contact, sent.texts].every(isObject)) refuse("The request could not be read.");
      const bar = cleanFields(BAR, sent.bar);
      const contact = cleanFields(CONTACT, sent.contact);
      const texts = cleanFields(TEXTS, sent.texts);
      const upload = pickPicture(files, "share_image");

      const before = await this.read();
      if (before.version !== version) throw fail(409, STALE);
      check(bar, contact, texts);

      if (upload) made = await sharePicture(upload);
      const image = made ?? (sent.remove_image === true ? "" : before.share_image);
      // New words: those who closed the bar see it again
      const reworded = ["strong", "text", "link_text"].some((key) => bar[key] !== before[column(key)]);

      // The version again in the write, so that two saves at once cannot both win
      const { count } = await prisma.siteSettings.updateMany({
        where: { ...ONE, version },
        data: {
          ...Object.fromEntries(Object.entries(bar).map(([key, value]) => [column(key), value])),
          ...contact,
          footer_text: texts.footer,
          google_text: texts.google,
          share_image: image,
          version: { increment: 1 },
          ...(reworded && { bar_round: { increment: 1 } }),
        },
      });
      if (count !== 1) throw fail(409, STALE);
      setSupportEmail(contact.email);
      await removeUploads(oldFiles("siteSettings", before, { share_image: image }));
    } finally {
      // Removes what no row uses: the upload as it came, and the picture made from it when the save is refused
      await removeUploads([...files.map((file) => file.filename), made]);
    }
  }

  async setBar(isOn) {
    await prisma.siteSettings.update({ where: ONE, data: { bar_on: flag(isOn, "switch") } });
  }
}

export default new SiteSettingsService();
