import { prisma } from "../../db/prisma.mjs";
import isArrayElementExist from "../../utils/isArrayElementExist.mjs";
import { sanitizeSlug } from "../../utils/slugHelper.mjs";
import { removeUploads, oldFiles, assetFiles } from "../../utils/uploadFiles.mjs";
import { plainFields } from "../../utils/plainFields.mjs";

const FIELDS = ["name", "slug", "short_description", "meta_title", "meta_description", "keywords"];

class SubCategoryService {
  async createSubCategory(payload) {
    const fields = plainFields(payload, FIELDS);
    const slug = sanitizeSlug(fields.slug, fields.name);

    const images = {};
    if (isArrayElementExist(payload.files)) {
      payload.files.forEach((file) => {
        images[file.fieldname] = file.filename;
      });
    }

    const subCategory = await prisma.subCategory.create({
      data: {
        ...fields,
        slug,
        category_id: parseInt(payload.category_id),
        ...images,
      },
    });

    return subCategory;
  }

  async updateSubCategory(id, payload) {
    const fields = plainFields(payload, FIELDS);
    if (fields.slug !== undefined) {
      fields.slug = sanitizeSlug(fields.slug, fields.name);
    }

    const images = {};
    if (isArrayElementExist(payload.files)) {
      payload.files.forEach((file) => {
        images[file.fieldname] = file.filename;
      });
    }

    const categoryId =
      payload.category_id !== undefined &&
      payload.category_id !== null &&
      payload.category_id !== ""
        ? parseInt(payload.category_id)
        : undefined;

    const before = await prisma.subCategory.findUnique({ where: { id: parseInt(id) } });
    const subCategory = await prisma.subCategory.update({
      where: {
        id: parseInt(id),
      },
      data: {
        ...fields,
        ...(categoryId !== undefined &&
          !isNaN(categoryId) && { category_id: categoryId }),
        ...images,
      },
    });
    await removeUploads(oldFiles("subCategory", before, subCategory));
    return subCategory;
  }

  async getSubCategorys() {
    // const subCategorys = await SubCategory.find().populate('category');
    const subCategorys = await prisma.subCategory.findMany({
      include: {
        category: true,
      },
    });
    return subCategorys;
  }

  async getSubCategorysByPagination({ page = 1, limit = 10, order = "desc" }) {
    // const subCategorysPromise = SubCategory.find()
    //   .sort({ createdAt: order === 'asc' ? 1 : -1 })
    //   .skip((page - 1) * limit)
    //   .limit(limit)
    //   .populate('category');

    const subCategorysPromise = prisma.subCategory.findMany({
      skip: (page - 1) * limit,
      take: limit,
      orderBy: {
        id: order === "asc" ? "asc" : "desc",
      },
      include: {
        category: true,
      },
    });

    // const countPromise = SubCategory.countDocuments();
    const countPromise = prisma.subCategory.count();

    const [subCategorys, total] = await Promise.all([
      subCategorysPromise,
      countPromise,
    ]);

    const totalPage = Math.ceil(total / limit);
    const currentPage = page;

    return {
      result: subCategorys,
      pagination: {
        total,
        totalPage,
        currentPage,
      },
    };
  }

  async getSubCategory(id) {
    // const subCategory = await SubCategory.findById(id).populate(['category', 'assets']);
    const subCategory = await prisma.subCategory.findUnique({
      where: {
        id: parseInt(id),
      },
      // Without the models: the website and admin read only the sub-category's own fields
      include: {
        category: true,
      },
    });
    return subCategory;
  }

  async deleteSubCategory(id) {
    const subCategoryId = parseInt(id);
    // The delete cascades to its assets, so collect their files first
    const before = await prisma.subCategory.findUnique({ where: { id: subCategoryId } });
    const files = [
      ...oldFiles("subCategory", before),
      ...(await assetFiles({ sub_category_id: subCategoryId })),
    ];
    await prisma.subCategory.delete({
      where: {
        id: subCategoryId,
      },
    });
    await removeUploads(files);
  }
}

export default new SubCategoryService();
