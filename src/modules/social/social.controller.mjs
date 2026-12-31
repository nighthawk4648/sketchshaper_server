import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import socialService from "./social.service.mjs";
import { revalidateFrontend } from "../../utils/revalidate.mjs";
import { TAG } from "../../utils/cacheTags.mjs";

class SocialController {
  getSite = catchError(async (req, res, next) => {
    const social = await socialService.getSite();
    res.status(200).json(responseHandler(200, "Social links retrieved successfully", social));
  });

  // The plain list the live website reads
  getSocials = catchError(async (req, res, next) => {
    const socials = await socialService.getList();
    res.status(200).json(responseHandler(200, "Socials retrieved successfully", socials));
  });

  getEdit = catchError(async (req, res, next) => {
    const social = await socialService.getEdit();
    res.status(200).json(responseHandler(200, "Social links retrieved successfully", social));
  });

  saveSocials = catchError(async (req, res, next) => {
    await socialService.save(req.body, req.files, req.admin.canDelete);
    revalidateFrontend([TAG.social]);
    const social = await socialService.getEdit();
    res.status(200).json(responseHandler(200, "Social links saved successfully", social));
  });
}

export default new SocialController();
