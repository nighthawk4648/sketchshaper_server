import { prisma } from "../../db/prisma.mjs";
import { removeUploads, oldFiles } from "../../utils/uploadFiles.mjs";
import {
  LINKED_ASSET_SELECT,
  parseLinkedIds,
  filterExistingAssetIds,
} from "../../utils/linkedAssets.mjs";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"];
const IMAGE_NAME = /\.(jpe?g|jfif|png|webp|avif|gif)$/i;
const ORDER = [{ position: "asc" }, { id: "desc" }];
const INCLUDE = {
  assets: {
    orderBy: { position: "asc" },
    select: { asset: { select: LINKED_ASSET_SELECT } },
  },
};

const toItem = (row) => row && { ...row, assets: row.assets.map((r) => r.asset) };

const fail = (status, message) => Object.assign(new Error(message), { status });

// Ids are MySQL INT columns, so nothing else can exist
const isId = (n) => Number.isInteger(n) && n > 0 && n <= 2147483647;

// The ids of a bulk action, without repeats (the first one counts)
const parseIds = (ids) => {
  if (!Array.isArray(ids) || !ids.length || !ids.every(isId)) {
    throw fail(400, "ids must be a list of picture ids.");
  }
  return [...new Set(ids)];
};

// Cut by characters, the way the database counts them
const cut = (value, max) => [...String(value ?? "").trim()].slice(0, max).join("");

// Only these body keys ever reach the database
const toData = ({ title, made_by, alt, is_shown }) => ({
  ...(title !== undefined && { title: cut(title, 191) }),
  ...(made_by !== undefined && { made_by: cut(made_by, 191) }),
  ...(alt !== undefined && { alt: cut(alt, 125) }),
  // a multipart form sends "true" / "false"
  ...(["true", "false"].includes(String(is_shown)) && { is_shown: String(is_shown) === "true" }),
});

// Linked models, saved in the same write as the picture; undefined leaves them as they are
const toLinks = async (rawIds) => {
  const ids = parseLinkedIds(rawIds);
  return ids && (await filterExistingAssetIds(ids)).map((asset_id, position) => ({ asset_id, position }));
};

const pickImage = (files) => {
  const image = files.find((f) => f.fieldname === "image");
  // the name too: a file is served by its extension
  if (image && !(IMAGE_TYPES.includes(image.mimetype) && IMAGE_NAME.test(image.filename))) {
    throw fail(400, "This file type is not supported.");
  }
  return image;
};

class GalleryService {
  async createGallery(body = {}, files = []) {
    try {
      const image = pickImage(files);
      if (!image) throw fail(400, "Choose a picture.");

      const links = await toLinks(body.asset_ids);
      // One before the lowest, so a new picture comes first
      const { _min } = await prisma.gallery.aggregate({ _min: { position: true } });
      const gallery = await prisma.gallery.create({
        data: {
          ...toData(body),
          image: image.filename,
          position: (_min.position ?? 0) - 1,
          ...(links && { assets: { create: links } }),
        },
      });
      return await this.findItem(gallery.id);
    } finally {
      // Removes what no row uses: a refused file, or one sent in another field
      await removeUploads(files.map((f) => f.filename));
    }
  }

  async updateGallery(id, body = {}, files = []) {
    try {
      const before = await this.findItem(id);
      if (!before) return null;

      const image = pickImage(files);
      const links = await toLinks(body.asset_ids);
      const gallery = await prisma.gallery.update({
        where: { id: before.id },
        data: {
          ...toData(body),
          ...(image && { image: image.filename }),
          ...(links && { assets: { deleteMany: {}, create: links } }),
        },
      });
      await removeUploads(oldFiles("gallery", before, gallery));
      return await this.findItem(gallery.id);
    } finally {
      await removeUploads(files.map((f) => f.filename));
    }
  }

  async findItems(query) {
    const rows = await prisma.gallery.findMany({ ...query, orderBy: ORDER, include: INCLUDE });
    return rows.map(toItem);
  }

  // Hidden ones too; null when there is no such picture
  async findItem(id) {
    if (!/^\d+$/.test(id) || !isId(Number(id))) return null;
    return toItem(await prisma.gallery.findUnique({ where: { id: Number(id) }, include: INCLUDE }));
  }

  async getGalleries() {
    return this.findItems({ where: { is_shown: true } });
  }

  async getAllGalleries() {
    return this.findItems();
  }

  async getGalleryByPagination({ page, limit }) {
    const currentPage = isId(page) ? page : 1;
    const take = isId(limit) ? limit : 10;
    const where = { is_shown: true };

    const [galleries, total] = await Promise.all([
      this.findItems({ where, take, skip: (currentPage - 1) * take }),
      prisma.gallery.count({ where }),
    ]);

    return {
      result: galleries,
      pagination: {
        total,
        totalPage: Math.ceil(total / take),
        currentPage,
      },
    };
  }

  async getGallery(id) {
    const gallery = await this.findItem(id);
    return gallery?.is_shown ? gallery : null;
  }

  // position = place in the list; pictures not listed keep theirs
  async orderGalleries(ids) {
    await prisma.$transaction(
      parseIds(ids).map((id, position) =>
        prisma.gallery.updateMany({ where: { id }, data: { position } }),
      ),
    );
  }

  async showGalleries(ids, isShown) {
    const where = { id: { in: parseIds(ids) } };
    if (typeof isShown !== "boolean") throw fail(400, "is_shown must be true or false.");
    await prisma.gallery.updateMany({ where, data: { is_shown: isShown } });
  }

  async deleteGalleries(ids) {
    const where = { id: { in: parseIds(ids) } };
    const rows = await prisma.gallery.findMany({ where, select: { image: true } });
    const { count } = await prisma.gallery.deleteMany({ where });
    await removeUploads(rows.map((r) => r.image));
    return { count };
  }

  async deleteGallery(id) {
    const before = await this.findItem(id);
    if (!before) return null;
    const { count } = await prisma.gallery.deleteMany({ where: { id: before.id } });
    if (!count) return null; // deleted by another request meanwhile
    await removeUploads(oldFiles("gallery", before));
    return before;
  }
}

export default new GalleryService();
