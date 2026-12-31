import { Router } from "express";
import upload from "../../middlewares/uploads/upload.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { requireArea } from "../../middlewares/auth/adminAccess.mjs";
import socialController from "../../modules/social/social.controller.mjs";

const socialRouter = Router();

socialRouter.get("/site", socialController.getSite);
socialRouter.get("/edit", verifyAdminAuth, requireArea("content"), socialController.getEdit);

socialRouter
  .route("/")
  .get(socialController.getSocials)
  .put(upload.any(), socialController.saveSocials);

export default socialRouter;
