import { Router } from "express";
import upload from "../../middlewares/uploads/upload.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { requireArea } from "../../middlewares/auth/adminAccess.mjs";
import supportedByController from "../../modules/supportedBy/supportedBy.controller.mjs";

const supportedByRouter = Router();

supportedByRouter.get("/site", supportedByController.getSite);
supportedByRouter.get("/edit", verifyAdminAuth, requireArea("content"), supportedByController.getEdit);
supportedByRouter.put("/on", supportedByController.switchSupportedBy);

supportedByRouter
  .route("/")
  .get(supportedByController.getSupportedBy)
  .put(upload.any(), supportedByController.saveSupportedBy);

export default supportedByRouter;
