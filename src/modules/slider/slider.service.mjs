import { prisma } from "../../db/prisma.mjs";
import { removeUploads, oldFiles, pickPicture } from "../../utils/uploadFiles.mjs";
import { NO_ACCESS } from "../../middlewares/auth/adminAccess.mjs";
import {
  STALE, buttonLink, checkButton, checkDays, cleanFields, day, dayState, fail, flag, isObject, oneOf, plainText,
  readData, refuse, shortText, titleText, toDay, whole,
} from "../../utils/promoFields.mjs";

const HOME = { id: 1 }; // the one HomeSlider row
const MAX_SLIDES = 30;
const MAX_ID = 2147483647;
const ORDER = [{ position: "asc" }, { id: "asc" }];
const UNREADABLE = "The request could not be read.";

const SETTINGS = {
  movement: oneOf("slide", "fade"),
  seconds: whole(3, 15),
  arrows: flag,
  shade: oneOf("light", "medium", "strong"),
  text: shortText(500),
};

const SLIDE = {
  title: titleText,
  button_text: shortText(40),
  button_link: buttonLink,
  button_color: oneOf("green", "white", "gold"),
  place: oneOf("low", "middle"),
  focus_x: whole(0, 100),
  focus_y: whole(0, 100),
  is_shown: flag,
  first_day: day,
  last_day: day,
};

const settingsOf = ({ movement, seconds, arrows, shade, text }) => ({ movement, seconds, arrows, shade, text });

// A slide the server before this one saved has only a name
const titleOf = ({ title, name }) => (title === null ? (name ? [[{ t: name }]] : []) : JSON.parse(title));

const publicSlide = (row, text) => ({
  id: row.id,
  name: row.name,
  image: row.image,
  logo: row.logo,
  title: titleOf(row),
  button_text: row.button_text,
  button_link: row.button_link,
  button_color: row.button_color,
  place: row.place,
  focus_x: row.focus_x,
  focus_y: row.focus_y,
  short_description: text, // the shared text, where the live website looks for it
});

// The slides of a save, each checked, with the files that came for it
function readSlides(list, files) {
  if (!Array.isArray(list)) refuse(UNREADABLE);
  if (list.length > MAX_SLIDES) refuse(`The slider takes at most ${MAX_SLIDES} photos.`);
  const keys = new Set();
  const ids = new Set();
  return list.map((slide) => {
    if (!isObject(slide)) refuse(UNREADABLE);
    const { id, key, remove_logo } = slide;
    if (typeof key !== "string" || !/^[a-z0-9-]{1,40}$/.test(key) || keys.has(key)) refuse(UNREADABLE);
    keys.add(key);
    if (id !== null) {
      whole(1, MAX_ID)(id, "id");
      if (ids.has(id)) refuse("A slide is listed twice.");
      ids.add(id);
    }

    const values = cleanFields(SLIDE, slide);
    checkButton(values);
    checkDays(values);
    const image = pickPicture(files, `image-${key}`)?.filename;
    const logo = pickPicture(files, `logo-${key}`)?.filename ?? (remove_logo === true ? "" : undefined);
    if (id === null && !image) refuse("Add a picture to every new slide.");

    const data = { ...values, title: JSON.stringify(values.title), name: plainText(values.title) };
    if (image) data.image = image;
    if (logo !== undefined) data.logo = logo;
    return { id, data };
  });
}

class SliderService {
  async read() {
    const [home, rows] = await Promise.all([
      prisma.homeSlider.findUnique({ where: HOME }),
      prisma.slider.findMany({ orderBy: ORDER }),
    ]);
    return { home, rows };
  }

  // What visitors get: the slides that are on today, or only the first of them while the slider is off
  async getHome() {
    const { home, rows } = await this.read();
    const live = rows.filter((row) => row.is_shown && dayState(row) === "on");
    const slides = (home.is_on ? live : live.slice(0, 1)).map((row) => publicSlide(row, home.text));
    return { settings: settingsOf(home), slides };
  }

  // Every slide, for the panel
  async getAll() {
    const { home, rows } = await this.read();
    const counts = await prisma.dayCount.groupBy({
      by: ["name"],
      where: { kind: "slide", name: { in: rows.map((row) => String(row.id)) } },
      _sum: { count: true },
    });
    const clicks = new Map(counts.map((c) => [c.name, c._sum.count]));
    return {
      version: home.version,
      is_on: home.is_on,
      settings: settingsOf(home),
      slides: rows.map((row) => ({
        ...publicSlide(row, home.text),
        is_shown: row.is_shown,
        first_day: toDay(row.first_day),
        last_day: toDay(row.last_day),
        clicks: clicks.get(String(row.id)) ?? 0,
      })),
    };
  }

  // Everything at once: settings, slides and their order. Stored slides that are not listed are deleted.
  async save(body, files = [], canDelete = false) {
    try {
      const sent = readData(body);
      const version = whole(1, MAX_ID)(sent.version, "version");
      if (!isObject(sent.settings)) refuse(UNREADABLE);
      const settings = cleanFields(SETTINGS, sent.settings);
      const slides = readSlides(sent.slides, files);

      const replaced = await prisma.$transaction(async (tx) => {
        // First: of two saves at once, the second waits here and then finds a newer version
        const { count } = await tx.homeSlider.updateMany({
          where: { ...HOME, version },
          data: { ...settings, version: { increment: 1 } },
        });
        if (count !== 1) throw fail(409, STALE);

        const stored = new Map((await tx.slider.findMany()).map((row) => [row.id, row]));
        if (slides.some(({ id }) => id !== null && !stored.has(id))) refuse("One of the slides no longer exists.");
        const kept = new Set(slides.map(({ id }) => id));
        const gone = [...stored.values()].filter((row) => !kept.has(row.id));
        if (gone.length && !canDelete) throw fail(403, NO_ACCESS); // thrown in here, so nothing is changed
        if (gone.length) await tx.slider.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });

        const unused = gone.flatMap((row) => oldFiles("slider", row));
        for (const [position, { id, data }] of slides.entries()) {
          if (id === null) {
            await tx.slider.create({ data: { logo: "", ...data, position, short_description: "" } });
          } else {
            const after = await tx.slider.update({ where: { id }, data: { ...data, position } });
            unused.push(...oldFiles("slider", stored.get(id), after));
          }
        }
        return unused;
      });
      await removeUploads(replaced);
    } finally {
      // Removes what no row uses: files of a refused save, or sent under a name nothing asked for
      await removeUploads(files.map((file) => file.filename));
    }
  }

  async setOn(isOn) {
    await prisma.homeSlider.update({ where: HOME, data: { is_on: flag(isOn, "switch") } });
  }
}

export default new SliderService();
