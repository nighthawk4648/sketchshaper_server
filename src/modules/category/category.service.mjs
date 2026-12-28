import { prisma } from "../../db/prisma.mjs";
import isArrayElementExist from "../../utils/isArrayElementExist.mjs";
import { sanitizeSlug } from "../../utils/slugHelper.mjs";
import { removeUploads, oldFiles, assetFiles } from "../../utils/uploadFiles.mjs";
import { plainFields } from "../../utils/plainFields.mjs";

const FIELDS = ["name", "slug", "short_description", "meta_title", "meta_description", "keywords"];

class CategoryService {
  async createCategory(payload) {
    const fields = plainFields(payload, FIELDS);
    const slug = sanitizeSlug(fields.slug, fields.name);

    const images = {};
    if (isArrayElementExist(payload.files)) {
      payload.files.forEach((file) => {
        images[file.fieldname] = file.filename;
      });
    }

    // create the category
    const category = await prisma.category.create({
      data: { ...fields, slug, ...images },
    });
    return category;
  }

  async updateCategory(id, payload) {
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

    const before = await prisma.category.findUnique({ where: { id: parseInt(id) } });
    const category = await prisma.category.update({
      where: {
        id: parseInt(id),
      },
      data: {
        ...fields,
        ...images,
      },
    });
    await removeUploads(oldFiles("category", before, category));
    return category;
  }

  async getCategorys() {
    // const categorys = await Category.find();
    // Sub-categories without their models: no reader uses them (counts come from /categories/nav)
    const categorys = await prisma.category.findMany({
      include: {
        sub_categories: true,
      },
      orderBy: {
        id: "desc",
      },
    });
    return categorys;
  }

  // Slim tree for the website nav/footer/sidebar: asset counts only, no asset rows.
  async getCategoryNav() {
    return prisma.category.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        image: true,
        short_description: true,
        created_at: true,
        updated_at: true,
        sub_categories: {
          select: {
            id: true,
            name: true,
            slug: true,
            image: true,
            category_id: true,
            created_at: true,
            updated_at: true,
            _count: { select: { assets: true } },
          },
        },
      },
      orderBy: { id: "desc" },
    });
  }

  async getCategorysByPagination({ page = 1, limit = 10, order = "desc" }) {
    const sortOrder = order?.toLowerCase() === "asc" ? "asc" : "desc";

    const categorysPromise = prisma.category.findMany({
      take: limit || 10,
      skip: (page - 1) * limit,
      orderBy: [
        {
          id: sortOrder,
        },
      ],
      include: {
        sub_categories: true,
      },
    });

    // const countPromise = Category.countDocuments();
    const countPromise = prisma.category.count();

    const [categorys, total] = await Promise.all([
      categorysPromise,
      countPromise,
    ]);

    const totalPage = Math.ceil(total / limit);
    const currentPage = page;

    return {
      result: categorys,
      pagination: {
        total,
        totalPage,
        currentPage,
      },
    };
  }

  // async getCategory(id) {
  // 	// const category = await Category.findById(id).populate('sub_categories');
  // 	const category = await prisma.category.findUnique({
  // 		where: {
  // 			id: parseInt(id),
  // 		},
  // 		// include: {
  // 		// 	sub_categories: true,
  // 		// },
  // 		include: {
  // 			sub_categories: {
  // 				include: {
  // 					assets: true,
  // 				},
  // 			},
  // 		},
  // 	});

  // 	return category;
  // }

  async getCategory(id) {
    const category = await prisma.category.findUnique({
      where: {
        id: parseInt(id),
      },
      // Without the models: the website and admin read only the category's own fields
      include: {
        sub_categories: true,
      },
    });

    return category;
  }

  async deleteCategory(id) {
    const categoryId = parseInt(id);
    // The delete cascades to sub-categories and their assets, so collect all their files first
    const before = await prisma.category.findUnique({
      where: { id: categoryId },
      include: { sub_categories: { select: { image: true } } },
    });
    const files = [
      ...oldFiles("category", before),
      ...(before?.sub_categories || []).map((s) => s.image),
      ...(await assetFiles({ sub_category: { category_id: categoryId } })),
    ];
    await prisma.category.delete({
      where: {
        id: categoryId,
      },
    });
    await removeUploads(files);
  }
}

export default new CategoryService();
