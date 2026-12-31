import { prisma } from "../../db/prisma.mjs";
import { removeUploads, oldFiles, pickPicture } from "../../utils/uploadFiles.mjs";
import { NO_ACCESS } from "../../middlewares/auth/adminAccess.mjs";
import { STALE, cleanFields, fail, flag, isObject, oneOf, readData, refuse, shortText, whole } from "../../utils/promoFields.mjs";
import { address, cleanPieces, pastedCode, svgCode } from "../../utils/socialFields.mjs";

const ONE = { id: 1 }; // the one SocialLook row
const MAX_ITEMS = 40;
const MAX_ID = 2147483647;
const ORDER = [{ order: "asc" }, { id: "asc" }];
const UNREADABLE = "The request could not be read.";

const LOOK = {
  shape: oneOf("circle", "rounded", "none"),
  size: oneOf("small", "medium", "large"),
  colors: oneOf("site", "brand"),
  contact: flag,
};

const BASE = { name: (value, name) => shortText(80)(value, name) || refuse("Add a name"), is_shown: flag };
const BADGE = { height: oneOf("small", "medium", "large"), back: oneOf("none", "light", "dark") };

// What each type uses; pieces and the picture are apart
const TYPES = {
  network: { ...BASE, url: address },
  icon: { ...BASE, url: address, svg: svgCode },
  badge: { ...BASE, ...BADGE, url: address },
  code: { ...BASE, ...BADGE, code: pastedCode, closed: flag, box_width: whole(20, 600), box_height: whole(20, 600) },
};

// What a type does not use, as it is stored
const UNUSED = {
  url: "", svg: null, code: null, pieces: null, closed: false, box_width: 240, box_height: 56, height: "medium", back: "none",
};

const lookOf = ({ shape, size, colors, contact }) => ({ shape, size, colors, contact });

// "" and [] where the column is null
const itemOf = (row) => ({
  id: row.id,
  type: row.type,
  name: row.name,
  url: row.url,
  icon: row.icon,
  is_shown: row.is_shown,
  svg: row.svg ?? "",
  code: row.code ?? "",
  pieces: JSON.parse(row.pieces ?? "[]"),
  closed: row.closed,
  box_width: row.box_width,
  box_height: row.box_height,
  height: row.height,
  back: row.back,
});

// What visitors get of each type, besides id, type and name
const PUBLIC = {
  network: ["url"],
  icon: ["url", "icon", "svg"],
  badge: ["url", "icon", "height", "back"],
  code: ["height", "back", "closed", "pieces"],
};

const publicItem = (row) => {
  const item = itemOf(row);
  // the pasted code goes out only for a closed box
  const keys = ["id", "type", "name", ...PUBLIC[row.type], ...(row.closed ? ["code", "box_width", "box_height"] : [])];
  return Object.fromEntries(keys.map((key) => [key, item[key]]));
};

// The items of a save, each checked, with the files that came for it
function readItems(list, files) {
  if (!Array.isArray(list)) refuse(UNREADABLE);
  if (list.length > MAX_ITEMS) refuse(`The footer takes at most ${MAX_ITEMS} links and badges.`);
  const keys = new Set();
  const ids = new Set();
  return list.map((item) => {
    if (!isObject(item)) refuse(UNREADABLE);
    const { id, key } = item;
    if (typeof key !== "string" || !/^[a-z0-9-]{1,40}$/.test(key) || keys.has(key)) refuse(UNREADABLE);
    keys.add(key);
    if (id !== null) {
      whole(1, MAX_ID)(id, "id");
      if (ids.has(id)) refuse("A link is listed twice.");
      ids.add(id);
    }

    const type = oneOf(...Object.keys(TYPES))(item.type, "type");
    const values = cleanFields(TYPES[type], item);
    if (type === "code") values.pieces = JSON.stringify(values.closed ? [] : cleanPieces(item.pieces));
    const data = { ...UNUSED, type, ...values, svg: values.svg || null };

    const image = pickPicture(files, `image-${key}`, true)?.filename;
    const pictured = type === "badge" || (type === "icon" && !data.svg);
    return { id, data, image, pictured };
  });
}

class SocialService {
  async read() {
    const [look, rows] = await Promise.all([
      prisma.socialLook.findUnique({ where: ONE }),
      prisma.social.findMany({ orderBy: ORDER }),
    ]);
    return { look, rows };
  }

  // What visitors get: the look and the shown items
  async getSite() {
    const { look, rows } = await this.read();
    return { look: lookOf(look), items: rows.filter((row) => row.is_shown).map(publicItem) };
  }

  // The plain list the live website reads
  async getList() {
    const rows = await prisma.social.findMany({ where: { is_shown: true, url: { not: "" } }, orderBy: ORDER });
    return rows.map(({ id, name, url, icon }) => ({ id, name, url, icon }));
  }

  // Every item, for the panel
  async getEdit() {
    const { look, rows } = await this.read();
    return { version: look.version, look: lookOf(look), items: rows.map(itemOf) };
  }

  // Everything at once: the look, the items and their order. Stored items that are not listed are deleted.
  async save(body, files = [], canDelete = false) {
    try {
      const sent = readData(body);
      const version = whole(1, MAX_ID)(sent.version, "version");
      if (!isObject(sent.look)) refuse(UNREADABLE);
      const look = cleanFields(LOOK, sent.look);
      const items = readItems(sent.items, files);

      const replaced = await prisma.$transaction(async (tx) => {
        // First: of two saves at once, the second waits here and then finds a newer version
        const { count } = await tx.socialLook.updateMany({
          where: { ...ONE, version },
          data: { ...look, version: { increment: 1 } },
        });
        if (count !== 1) throw fail(409, STALE);

        const stored = new Map((await tx.social.findMany()).map((row) => [row.id, row]));
        if (items.some(({ id }) => id !== null && !stored.has(id))) refuse("One of the links no longer exists.");
        const kept = new Set(items.map(({ id }) => id));
        const gone = [...stored.values()].filter((row) => !kept.has(row.id));
        if (gone.length && !canDelete) throw fail(403, NO_ACCESS); // thrown in here, so nothing is changed
        if (gone.length) await tx.social.deleteMany({ where: { id: { in: gone.map((row) => row.id) } } });

        const unused = gone.flatMap((row) => oldFiles("social", row));
        for (const [order, { id, data, image, pictured }] of items.entries()) {
          // the new file, else the picture the item already has
          const icon = pictured ? (image ?? stored.get(id)?.icon) : "";
          if (pictured && !icon) refuse("Add a picture");
          if (id === null) {
            await tx.social.create({ data: { ...data, icon, order } });
          } else {
            const after = await tx.social.update({ where: { id }, data: { ...data, icon, order } });
            unused.push(...oldFiles("social", stored.get(id), after));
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
}

export default new SocialService();
