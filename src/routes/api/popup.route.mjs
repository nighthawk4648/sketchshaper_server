import { Router } from "express";
import upload from "../../middlewares/uploads/upload.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { requireArea } from "../../middlewares/auth/adminAccess.mjs";
import popupController from "../../modules/popup/popup.controller.mjs";

const popupRouter = Router();

popupRouter.get("/edit", verifyAdminAuth, requireArea("content"), popupController.getEdit);
popupRouter.put("/on", popupController.switchPopup);
popupRouter.post("/again", popupController.showAgain);

popupRouter
  .route("/")
  .get(popupController.getPopup)
  .put(upload.any(), popupController.savePopup);

export default popupRouter;
