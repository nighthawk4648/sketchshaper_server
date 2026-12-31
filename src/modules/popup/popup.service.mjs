import { prisma } from "../../db/prisma.mjs";
import { removeUploads, oldFiles, pickPicture } from "../../utils/uploadFiles.mjs";
import {
  STALE, bodyText, buttonLink, checkButton, checkDays, cleanFields, day, dayState, fail, flag, hexColour, oneOf,
  plainText, readData, refuse, shortText, titleText, toDay, whole,
} from "../../utils/promoFields.mjs";

const ONE = { id: 1 }; // the one Popup row
export const POPUP_COUNTS = ["shown", "clicked", "closed"];

// Everything an admin sets; the picture is apart, because its value never comes from the request
const VALUES = {
  alt: shortText(191),
  small_line: shortText(80),
  title: titleText,
  text: bodyText,
  button_text: shortText(40),
  button_link: buttonLink,
  layout: oneOf("top", "side", "only"),
  size: oneOf("small", "medium", "large"),
  place: oneOf("middle", "corner"),
  colors: oneOf("green", "light", "gold", "own"),
  own_bg: hexColour,
  own_text: hexColour,
  own_button: hexColour,
  audience: oneOf("free", "all"),
  often: oneOf("once", "days", "day", "visit"),
  days: whole(2, 60),
  pages: oneOf("all", "home", "models"),
  delay: whole(0, 60),
  first_day: day,
  last_day: day,
};

const contentOf = (row) => ({
  image: row.image,
  ...Object.fromEntries(Object.keys(VALUES).map((key) => [key, row[key]])),
  title: JSON.parse(row.title),
  text: JSON.parse(row.text),
  first_day: toDay(row.first_day),
  last_day: toDay(row.last_day),
});

class PopupService {
  read() {
    return prisma.popup.findUnique({ where: ONE });
  }

  // For visitors: null while it is off, waiting or ended
  async getPopup() {
    const row = await this.read();
    if (!row?.is_on || dayState(row) !== "on") return null;
    const { first_day, last_day, ...content } = contentOf(row);
    return { round: row.round, ...content };
  }

  async getEdit() {
    const row = await this.read();
    const names = POPUP_COUNTS.map((what) => `${row.round}:${what}`);
    const sums = await prisma.dayCount.groupBy({
      by: ["name"],
      where: { kind: "popup", name: { in: names } },
      _sum: { count: true },
    });
    const count = new Map(sums.map((s) => [s.name, s._sum.count]));
    const results = Object.fromEntries(POPUP_COUNTS.map((what, i) => [what, count.get(names[i]) ?? 0]));
    return { version: row.version, is_on: row.is_on, round: row.round, content: contentOf(row), results };
  }

  async save(body, files = []) {
    try {
      const sent = readData(body);
      const version = whole(1, 2147483647)(sent.version, "version");
      const values = cleanFields(VALUES, sent);
      const upload = pickPicture(files, "image")?.filename;

      const before = await this.read();
      if (before.version !== version) throw fail(409, STALE);
      const image = upload ?? (sent.remove_image === true ? "" : before.image);
      if (values.layout === "only") {
        if (!image) refuse("Add a picture first");
      } else {
        if (!plainText(values.title)) refuse("The pop-up needs a title");
        checkButton(values);
      }
      checkDays(values);

      // The version again in the write, so that two saves at once cannot both win
      const { count } = await prisma.popup.updateMany({
        where: { ...ONE, version },
        data: {
          ...values,
          title: JSON.stringify(values.title),
          text: JSON.stringify(values.text),
          image,
          version: { increment: 1 },
        },
      });
      if (count !== 1) throw fail(409, STALE);
      // A picture of the website itself ("/...") lies outside uploads/, so this never touches it
      await removeUploads(oldFiles("popup", before, { image }));
    } finally {
      // Removes what no row uses: files of a refused save, or sent in another field
      await removeUploads(files.map((file) => file.filename));
    }
  }

  async setOn(isOn) {
    await prisma.popup.update({ where: ONE, data: { is_on: flag(isOn, "switch") } });
  }

  // A new round: everyone sees it again and the results start at 0
  async showAgain() {
    await prisma.popup.update({ where: ONE, data: { round: { increment: 1 } } });
  }
}

export default new PopupService();
