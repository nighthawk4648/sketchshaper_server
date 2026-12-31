import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import siteSettingsService from "./siteSettings.service.mjs";
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { TAG } from "../../utils/cacheTags.mjs";

class SiteSettingsController {
  getSite = catchError(async (req, res, next) => {
    const site = await siteSettingsService.getSite();
    res.status(200).json(responseHandler(200, "Site settings retrieved successfully", site));
  });

  getEdit = catchError(async (req, res, next) => {
    const settings = await siteSettingsService.getEdit();
    res.status(200).json(responseHandler(200, "Application settings retrieved successfully", settings));
  });

  saveSettings = catchError(async (req, res, next) => {
    await siteSettingsService.save(req.body, req.files);
    revalidateFrontend([TAG.general]);
    const settings = await siteSettingsService.getEdit();
    res.status(200).json(responseHandler(200, "Application settings saved successfully", settings));
  });

  switchBar = catchError(async (req, res, next) => {
    await siteSettingsService.setBar(req.body?.is_on);
    revalidateFrontend([TAG.general]);
    res.status(200).json(responseHandler(200, "Announcement bar switched successfully", { is_on: req.body.is_on }));
  });
}

export default new SiteSettingsController();
