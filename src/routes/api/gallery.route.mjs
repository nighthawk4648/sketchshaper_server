import { Router } from "express";
import upload from "../../middlewares/uploads/upload.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { requireArea, requireDeleteRight } from "../../middlewares/auth/adminAccess.mjs";

import galleryController from "../../modules/gallery/gallery.controller.mjs";

const galleryRouter = Router();

galleryRouter.get("/pages", galleryController.getGalleryByPagination);
// Fixed words go before /:id
galleryRouter.get("/all", verifyAdminAuth, requireArea("content"), galleryController.getAllGalleries);
galleryRouter.put("/order", galleryController.orderGalleries);
galleryRouter.put("/shown", galleryController.showGalleries);
galleryRouter.post("/delete", requireDeleteRight, galleryController.deleteGalleries);

galleryRouter
  .route("/:id")
  .get(galleryController.getGallery)
  .put(upload.any(), galleryController.updateGallery)
  .delete(galleryController.deleteGallery);

  galleryRouter
  .route("/")
  .post(upload.any(), galleryController.createGallery)
  .get(galleryController.getGalleries);

export default galleryRouter;