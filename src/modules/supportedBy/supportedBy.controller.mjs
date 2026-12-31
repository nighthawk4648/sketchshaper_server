import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import supportedByService from "./supportedBy.service.mjs";
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { TAG } from "../../utils/cacheTags.mjs";

class SupportedByController {
  getSite = catchError(async (req, res, next) => {
    const supportedBy = await supportedByService.getSite();
    res.status(200).json(responseHandler(200, "supportedBy retrieved successfully", supportedBy));
  });

  // The old shape the live website reads
  getSupportedBy = catchError(async (req, res, next) => {
    const supportedBy = await supportedByService.getList();
    res.status(200).json(responseHandler(200, "supportedBy retrieved successfully", supportedBy));
  });

  getEdit = catchError(async (req, res, next) => {
    const supportedBy = await supportedByService.getEdit();
    res.status(200).json(responseHandler(200, "supportedBy retrieved successfully", supportedBy));
  });

  saveSupportedBy = catchError(async (req, res, next) => {
    await supportedByService.save(req.body, req.files, req.admin.canDelete);
    revalidateFrontend([TAG.supportedBy]);
    const supportedBy = await supportedByService.getEdit();
    res.status(200).json(responseHandler(200, "supportedBy saved successfully", supportedBy));
  });

  switchSupportedBy = catchError(async (req, res, next) => {
    await supportedByService.setOn(req.body?.is_on);
    revalidateFrontend([TAG.supportedBy]);
    res.status(200).json(responseHandler(200, "supportedBy switched successfully", { is_on: req.body.is_on }));
  });
}

export default new SupportedByController();
