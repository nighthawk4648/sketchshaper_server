import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import subcategoryService from "./sub.category.service.mjs";
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { TAG, categoryTags } from "../../utils/cacheTags.mjs";
import { prisma } from "../../db/prisma.mjs";
import { rebuildSoon } from "../search/search.indexer.mjs";
import { pageParams } from "../../utils/pageParams.mjs";

class SubCategoryController {
  createSubCategory = catchError(async (req, res, next) => {
    const category = await subcategoryService.createSubCategory({
      ...req.body,
      files: req.files,
    });
    const parentCatId = req.body.category_id
      ? parseInt(req.body.category_id)
      : null;
    revalidateFrontend([TAG.nav, parentCatId && TAG.category(parentCatId)]);
    rebuildSoon();
    const resDoc = responseHandler(
      201,
      "SubCategory created successfully",
      category,
    );
    res.status(201).json(resDoc);
  });

  updateSubCategory = catchError(async (req, res, next) => {
    const subCatId = parseInt(req.params.id);
    const existingSub = !isNaN(subCatId)
      ? await prisma.subCategory.findUnique({ where: { id: subCatId } })
      : null;
    const oldCatId = existingSub?.category_id;
    const newCatId = req.body.category_id
      ? parseInt(req.body.category_id)
      : oldCatId;

    const category = await subcategoryService.updateSubCategory(req.params.id, {
      ...req.body,
      files: req.files,
    });

    revalidateFrontend(
      categoryTags({
        categoryIds: [oldCatId, newCatId].filter(Boolean),
        subCategoryId: req.params.id,
      }),
    );
    rebuildSoon();

    const resDoc = responseHandler(
      200,
      "SubCategory updated successfully",
      category,
    );
    res.status(200).json(resDoc);
  });

  getSubCategorys = catchError(async (req, res, next) => {
    const categorys = await subcategoryService.getSubCategorys();
    const resDoc = responseHandler(200, "SubCategorys retrieved successfully", categorys);
    res.status(200).json(resDoc);
  });

  getSubCategorysByPagination = catchError(async (req, res, next) => {
    const { order, search } = req.query;
    const categorys = await subcategoryService.getSubCategorysByPagination({ ...pageParams(req.query), order, search });
    const resDoc = responseHandler(200, "SubCategorys retrieved successfully", categorys);
    res.status(200).json(resDoc);
  });


  getSubCategory = catchError(async (req, res, next) => {
    const { id } = req.params;
    if (!id || !/^\d+$/.test(id)) {
      return res.status(404).json({
        status: "error",
        code: 404,
        message: "SubCategory not found",
      });
    }

    const category = await subcategoryService.getSubCategory(id);
    if (!category) {
      return res.status(404).json({
        status: "error",
        code: 404,
        message: "SubCategory not found",
      });
    }

    const resDoc = responseHandler(200, "SubCategory retrieved successfully", category);
    res.status(200).json(resDoc);
  });

  deleteSubCategory = catchError(async (req, res, next) => {
    const subCatId = parseInt(req.params.id);
    const existingSub = !isNaN(subCatId)
      ? await prisma.subCategory.findUnique({ where: { id: subCatId } })
      : null;
    const catId = existingSub?.category_id;

    await subcategoryService.deleteSubCategory(req.params.id);

    revalidateFrontend(
      categoryTags({
        categoryIds: [catId].filter(Boolean),
        subCategoryId: req.params.id,
      }),
    );
    rebuildSoon();

    const resDoc = responseHandler(200, "SubCategory deleted successfully");
    res.status(200).json(resDoc);
  });
}

export default new SubCategoryController();