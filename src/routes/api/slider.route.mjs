import { Router } from "express";
import upload from "../../middlewares/uploads/upload.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { requireArea } from "../../middlewares/auth/adminAccess.mjs";
import sliderController from "../../modules/slider/slider.controller.mjs";

const sliderRouter = Router();

sliderRouter.get("/home", sliderController.getHome);
sliderRouter.get("/all", verifyAdminAuth, requireArea("content"), sliderController.getAllSliders);
sliderRouter.put("/on", sliderController.switchSlider);

sliderRouter
  .route("/")
  .get(sliderController.getSliders)
  .put(upload.any(), sliderController.saveSliders);

export default sliderRouter;
