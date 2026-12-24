import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import assetService from "./asset.service.mjs";
import fs from "fs";
import path from "path";
import { pipeline } from "stream";
import { prisma } from "../../db/prisma.mjs";
import { assertProDownload, downloader } from "../pro/pro.service.mjs";
import { recordDownload } from "../activity/downloads.mjs";
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { notifyGoogleAsset, buildCanonicalAssetUrl } from "../../utils/googleIndexer.mjs";
import { notifyIndexNow } from "../../utils/indexNow.mjs";
import { getLinkedParentTags } from "../../utils/linkedAssets.mjs";
import { TAG, assetTags } from "../../utils/cacheTags.mjs";
import { syncAssets } from "../search/search.indexer.mjs";

const ACCESS_TYPES = ["free", "paid"];
// Empty or missing means "leave as is" (create defaults to free); anything else must be a known type
const badAccessType = (value) => value !== undefined && value !== "" && !ACCESS_TYPES.includes(value);

class AssetController {
  /**
   * Initialize upload session
   * POST /api/assets/initialize
   */
  initializeUpload = catchError(async (req, res, next) => {
    const result = await assetService.initializeUpload(req.body);
    const resDoc = responseHandler(201, result.message, {
      uploadSessionId: result.uploadSessionId,
      fileId: result.assetId,
    });
    res.status(201).json(resDoc);
  });

  /**
   * Initialize upload session with asset ID in URL
   * POST /api/assets/:id/initialize
   */
  initializeUploadWithId = catchError(async (req, res, next) => {
    const { id } = req.params;
    const result = await assetService.initializeUpload({
      ...req.body,
      assetId: id,
    });
    const resDoc = responseHandler(201, result.message, {
      uploadSessionId: result.uploadSessionId,
      fileId: result.assetId,
    });
    res.status(201).json(resDoc);
  });

  /**
   * Upload a chunk
   * POST /api/assets/upload-chunk
   */
  uploadChunk = catchError(async (req, res, next) => {
    const { uploadSessionId, chunkIndex } = req.body;

    if (!req.file) {
      return res.status(400).json({
        status: "error",
        code: 400,
        message: "No chunk file provided",
      });
    }

    const result = await assetService.uploadChunk({
      uploadSessionId,
      chunkIndex,
      chunkData: req.file.buffer,
    });

    const resDoc = responseHandler(200, result.message, result);
    res.status(200).json(resDoc);
  });

  /**
   * Complete upload (merge chunks)
   * POST /api/assets/complete
   */
  completeUpload = catchError(async (req, res, next) => {
    const result = await assetService.completeUpload(req.body);
    syncAssets([result.file.asset_id]); // the file size changed
    const resDoc = responseHandler(200, result.message, result.file);
    res.status(200).json(resDoc);
  });

  /**
   * Get upload status
   * GET /api/assets/status/:uploadSessionId
   */
  getUploadStatus = catchError(async (req, res, next) => {
    const { uploadSessionId } = req.params;
    const result = await assetService.getUploadStatus(uploadSessionId);
    const resDoc = responseHandler(
      200,
      "Upload status retrieved successfully",
      result,
    );
    res.status(200).json(resDoc);
  });

  /**
   * Cancel upload
   * DELETE /api/assets/cancel/:uploadSessionId
   */
  cancelUpload = catchError(async (req, res, next) => {
    const { uploadSessionId } = req.params;
    const result = await assetService.cancelUpload(uploadSessionId);
    const resDoc = responseHandler(200, result.message);
    res.status(200).json(resDoc);
  });

  /**
   * Update preview image
   * PUT /api/assets/:id/preview
   */
  updatePreviewImage = catchError(async (req, res, next) => {
    const asset = await assetService.updatePreviewImage(req.params.id, {
      ...req.body,
      files: req.files,
    });
    revalidateFrontend(
      assetTags({
        id: req.params.id,
        subCategoryIds: [asset.sub_category_id].filter(Boolean),
        linked: await getLinkedParentTags(req.params.id),
      }),
    );
    syncAssets([req.params.id]);
    const resDoc = responseHandler(
      200,
      "Preview image updated successfully",
      asset,
    );
    res.status(200).json(resDoc);
  });

  createAsset = catchError(async (req, res, next) => {
    // 1. Validate Asset Name
    if (!req.body.name || !req.body.name.trim()) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "Asset name is required",
      });
    }

    // Validate Asset Slug format (cannot be purely digits)
    if (req.body.slug && /^\d+$/.test(req.body.slug.trim())) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message:
          "Asset slug cannot be purely numbers. Please include letters or words.",
      });
    }

    if (badAccessType(req.body.access_type)) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "access_type must be either free or paid",
      });
    }

    // 2. Validate Sub-Category ID
    const subCategoryId = parseInt(req.body.sub_category_id);
    if (
      !req.body.sub_category_id ||
      isNaN(subCategoryId) ||
      subCategoryId <= 0
    ) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "Valid sub-category is required",
      });
    }

    const subCategory = await prisma.subCategory.findUnique({
      where: { id: subCategoryId },
      include: { category: true },
    });
    if (!subCategory) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "Selected sub-category does not exist",
      });
    }

    // 3. Validate Primary Cover Image
    const hasCover =
      Array.isArray(req.files) &&
      req.files.some((f) => f.fieldname === "cover");
    if (!hasCover) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "Primary cover image is required",
      });
    }

    const asset = await assetService.createAsset({
      ...req.body,
      cover_alt: req.body.cover_alt?.trim()
        ? req.body.cover_alt.trim().slice(0, 125)
        : null,
      files: req.files,
    });
    const parentCatId = subCategory.category_id;
    revalidateFrontend(
      assetTags({
        id: asset.id,
        subCategoryIds: [subCategoryId],
        categoryIds: [parentCatId].filter(Boolean),
        countChanged: true,
      }),
    );
    syncAssets([asset.id]);
    notifyGoogleAsset(
      {
        ...asset,
        sub_category: subCategory,
      },
      "URL_UPDATED"
    );
    notifyIndexNow([
      buildCanonicalAssetUrl({ ...asset, sub_category: subCategory }),
    ]);
    const resDoc = responseHandler(201, "Asset created successfully", asset);
    res.status(201).json(resDoc);
  });

  updateAsset = catchError(async (req, res, next) => {
    const { id } = req.params;

    // Validate that ID is numeric
    if (!/^\d+$/.test(id)) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    const parsedAssetId = parseInt(id);
    const existingAsset = await prisma.asset.findUnique({
      where: { id: parsedAssetId },
      include: {
        sub_category: {
          include: { category: true },
        },
      },
    });
    if (!existingAsset) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    const {
      name,
      slug,
      resolution,
      size,
      download_link,
      short_description,
      sub_category_id,
      access_type,
      meta_title,
      meta_description,
      keywords,
      delete_file,
      cover_alt,
      newImageAlts,
      existingImageAlts,
      used_asset_ids,
    } = req.body;

    if (name !== undefined && (!name || !name.trim())) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "Asset name cannot be empty",
      });
    }

    if (badAccessType(access_type)) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "access_type must be either free or paid",
      });
    }

    if (
      slug !== undefined &&
      slug !== null &&
      slug !== "" &&
      /^\d+$/.test(String(slug).trim())
    ) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message:
          "Asset slug cannot be purely numbers. Please include letters or words.",
      });
    }

    let newSubCategory = null;
    if (sub_category_id !== undefined) {
      const parsedSubId = parseInt(sub_category_id);
      if (isNaN(parsedSubId) || parsedSubId <= 0) {
        return res.status(400).json({
          statusCode: 400,
          status: "error",
          message: "Valid sub-category is required",
        });
      }
      newSubCategory = await prisma.subCategory.findUnique({
        where: { id: parsedSubId },
        include: { category: true },
      });
      if (!newSubCategory) {
        return res.status(400).json({
          statusCode: 400,
          status: "error",
          message: "Selected sub-category does not exist",
        });
      }
    }

    // Parse removedImageIds sent from FormData (handles removedImageIds[0], removedImageIds[], or arrays)
    const removedImageIds = [];
    if (Array.isArray(req.body.removedImageIds)) {
      req.body.removedImageIds.forEach((val) => {
        const parsed = parseInt(val);
        if (!isNaN(parsed) && !removedImageIds.includes(parsed)) {
          removedImageIds.push(parsed);
        }
      });
    } else if (req.body.removedImageIds) {
      const parsed = parseInt(req.body.removedImageIds);
      if (!isNaN(parsed)) removedImageIds.push(parsed);
    }
    Object.keys(req.body).forEach((key) => {
      if (
        key.startsWith("removedImageIds[") ||
        key.startsWith("removedImageIds")
      ) {
        const parsed = parseInt(req.body[key]);
        if (!isNaN(parsed) && !removedImageIds.includes(parsed)) {
          removedImageIds.push(parsed);
        }
      }
    });

    const asset = await assetService.updateAsset(id, {
      name,
      slug,
      fallbackName: existingAsset.name,
      resolution,
      size,
      download_link,
      short_description,
      sub_category_id,
      access_type,
      meta_title,
      meta_description,
      keywords,
      delete_file,
      cover_alt:
        cover_alt !== undefined
          ? cover_alt?.trim()
            ? cover_alt.trim().slice(0, 125)
            : null
          : undefined,
      newImageAlts,
      existingImageAlts,
      removedImageIds,
      used_asset_ids,
      files: req.files,
    });

    const oldSubId = existingAsset.sub_category_id;
    const oldCatId = existingAsset.sub_category?.category_id;
    const newSubId =
      sub_category_id !== undefined ? parseInt(sub_category_id) : oldSubId;
    const newCatId = newSubCategory ? newSubCategory.category_id : oldCatId;

    // Nav counts only change when the asset moved to another sub-category
    revalidateFrontend(
      assetTags({
        id,
        subCategoryIds: [oldSubId, newSubId].filter(Boolean),
        categoryIds: [oldCatId, newCatId].filter(Boolean),
        countChanged: oldSubId !== newSubId,
        linked: await getLinkedParentTags(id),
      }),
    );
    syncAssets([id]);

    notifyGoogleAsset(
      {
        ...asset,
        sub_category: newSubCategory || existingAsset.sub_category,
      },
      "URL_UPDATED"
    );
    notifyIndexNow([
      buildCanonicalAssetUrl({
        ...asset,
        sub_category: newSubCategory || existingAsset.sub_category,
      }),
    ]);

    const resDoc = responseHandler(200, "Asset updated successfully", asset);
    res.status(200).json(resDoc);
  });

  updateAssetAccessType = catchError(async (req, res, next) => {
    const { id } = req.params;
    const { access_type } = req.body;

    if (!/^\d+$/.test(id)) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    if (!ACCESS_TYPES.includes(access_type)) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "access_type must be either free or paid",
      });
    }

    const asset = await assetService.updateAssetAccessType(id, access_type);
    revalidateFrontend(
      assetTags({
        id,
        subCategoryIds: [asset.sub_category_id].filter(Boolean),
        categoryIds: [asset.sub_category?.category_id].filter(Boolean),
        linked: await getLinkedParentTags(id),
      }),
    );
    syncAssets([id]);
    const resDoc = responseHandler(
      200,
      `Asset marked as ${access_type} successfully`,
      asset,
    );
    res.status(200).json(resDoc);
  });

  bulkUpdateAssetAccessType = catchError(async (req, res, next) => {
    const { ids, access_type } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "ids array is required",
      });
    }

    if (!ACCESS_TYPES.includes(access_type)) {
      return res.status(400).json({
        statusCode: 400,
        status: "error",
        message: "access_type must be either free or paid",
      });
    }

    const result = await assetService.bulkUpdateAssetAccessType(
      ids,
      access_type,
    );
    revalidateFrontend([
      TAG.assets,
      TAG.categories,
      TAG.subCategories,
      ...(await getLinkedParentTags(ids)),
    ]);
    syncAssets(ids);
    const resDoc = responseHandler(
      200,
      `Updated ${result.count} assets to ${access_type}`,
      result,
    );
    res.status(200).json(resDoc);
  });

  getAssets = catchError(async (req, res, next) => {
    const assets = await assetService.getAssets();
    const resDoc = responseHandler(
      200,
      "Assets retrieved successfully",
      assets,
    );
    res.status(200).json(resDoc);
  });

  getSitemapAssets = catchError(async (req, res, next) => {
    const assets = await assetService.getSitemapAssets();
    res.status(200).json(responseHandler(200, "Sitemap assets retrieved successfully", assets));
  });

  getLibraryAssets = catchError(async (req, res, next) => {
    const assets = await assetService.getLibraryAssets();
    res.status(200).json(responseHandler(200, "Library assets retrieved successfully", assets));
  });

  searchLite = catchError(async (req, res, next) => {
    const assets = await assetService.searchLite(req.query);
    const resDoc = responseHandler(200, "Assets retrieved successfully", assets);
    res.status(200).json(resDoc);
  });

  getAssetsByPagination = catchError(async (req, res, next) => {
    const { page, limit, order, search, access_type, sub_category_id, sort_by, missing_file } =
      req.query;
    const assets = await assetService.getAssetsByPagination({
      page: parseInt(page) || 1,
      limit: parseInt(limit) || 10,
      order,
      search,
      access_type,
      sub_category_id,
      sort_by,
      missing_file: missing_file === "1",
    });
    const resDoc = responseHandler(
      200,
      "Assets retrieved successfully",
      assets,
    );
    res.status(200).json(resDoc);
  });

  getStats = catchError(async (req, res, next) => {
    const stats = await assetService.getStats();
    res.status(200).json(responseHandler(200, "Asset stats", stats));
  });

  getAsset = catchError(async (req, res, next) => {
    const { id } = req.params;

    // Validate that ID is numeric
    if (!/^\d+$/.test(id)) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    const asset = await assetService.getAsset(id);

    if (!asset) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    const resDoc = responseHandler(200, "Asset retrieved successfully", asset);
    res.status(200).json(resDoc);
  });

  deleteAsset = catchError(async (req, res, next) => {
    const { id } = req.params;

    // Validate that ID is numeric
    if (!/^\d+$/.test(id)) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    const parsedAssetId = parseInt(id);
    const existingAsset = await prisma.asset.findUnique({
      where: { id: parsedAssetId },
      include: {
        sub_category: {
          include: { category: true },
        },
      },
    });

    if (!existingAsset) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    // Must run BEFORE the delete: the cascade removes the link rows
    const linkedTags = await getLinkedParentTags(parsedAssetId);

    await assetService.deleteAsset(id);

    revalidateFrontend(
      assetTags({
        id,
        subCategoryIds: [existingAsset.sub_category_id].filter(Boolean),
        categoryIds: [existingAsset.sub_category?.category_id].filter(Boolean),
        countChanged: true,
        linked: linkedTags,
      }),
    );
    syncAssets([id]); // runs after the delete, so the document is removed

    notifyGoogleAsset(existingAsset, "URL_DELETED");
    notifyIndexNow([buildCanonicalAssetUrl(existingAsset)]);

    const resDoc = responseHandler(200, "Asset deleted successfully");
    res.status(200).json(resDoc);
  });

  /**
   * Get content type based on file extension
   */
  getContentType(fileType) {
    const contentTypes = {
      ".skp": "application/octet-stream",
      ".zip": "application/zip",
      ".png": "image/png",
      ".jpeg": "image/jpeg",
      ".jpg": "image/jpeg",
    };
    return contentTypes[fileType] || "application/octet-stream";
  }

  /**
   * Download asset file with streaming support and resume capability
   * Conditional Patreon gating for paid assets
   * GET /api/assets/:id/download
   */
  downloadAsset = catchError(async (req, res, next) => {
    const { id } = req.params;

    // Validate that ID is numeric
    if (!/^\d+$/.test(id)) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "Asset not found",
      });
    }

    const fileInfo = await assetService.downloadAsset(id);

    // PRO models need a signed-in visitor with PRO access. Anything not plainly free counts as PRO, so a bad value locks.
    const who = fileInfo.accessType !== "free" ? await assertProDownload(req) : null;

    // Construct full file path
    const fullPath = path.join(process.cwd(), "uploads", fileInfo.filePath);

    // Check if file exists
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({
        statusCode: 404,
        status: "error",
        message: "File not found on server",
      });
    }

    const fileSize = fs.statSync(fullPath).size;

    // Resume support. Express parses Range: -1 = past the end of the file; -2 = malformed, so the whole file is sent
    const ranges = req.headers.range ? req.range(fileSize, { combine: true }) : undefined;
    if (ranges === -1) {
      res.setHeader("Content-Range", `bytes */${fileSize}`);
      return res.status(416).end();
    }
    const part = Array.isArray(ranges) && ranges.type === "bytes" && ranges.length === 1 ? ranges[0] : null;
    const start = part ? part.start : 0;
    const end = part ? part.end : fileSize - 1;

    // One download = one count: not HEAD checks, not the later pieces of a resumed download
    if (req.method === "GET" && start === 0) {
      await assetService.countDownload(fileInfo.assetId).catch((err) => console.error("Download count failed:", err.message));
      // Not awaited: the file never waits to learn who took it
      Promise.resolve(who || downloader(req))
        .then((by) => by && recordDownload({ ...by, assetId: fileInfo.assetId }))
        .catch((err) => console.error("Download log failed:", err.message));
    }

    res.attachment(fileInfo.fileName); // Content-Disposition that is valid for names in any language
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Disposition, Content-Length, Content-Type, Content-Range",
    );
    res.writeHead(part ? 206 : 200, {
      "Accept-Ranges": "bytes",
      "Content-Length": fileSize ? end - start + 1 : 0,
      "Content-Type": this.getContentType(fileInfo.fileType),
      ...(part && { "Content-Range": `bytes ${start}-${end}/${fileSize}` }),
    });

    // pipeline (unlike pipe) closes the file when a visitor cancels, and ends the response if the file fails
    pipeline(fs.createReadStream(fullPath, fileSize ? { start, end } : {}), res, (err) => {
      if (err && err.code !== "ERR_STREAM_PREMATURE_CLOSE") console.error("Download stream failed:", err.message);
    });
  });
}

export default new AssetController();
