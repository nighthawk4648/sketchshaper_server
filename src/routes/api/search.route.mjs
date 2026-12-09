import express, { Router } from "express";
import searchController from "../../modules/search/search.controller.mjs";
import { requireTrustedOrigin } from "../../middlewares/auth/trustedOrigin.mjs";
import { IMAGE_SEARCH } from "../../modules/search/search.config.mjs";

// No per-IP rate limit: the website server makes these calls for every visitor from one address, so a limit would throttle all visitors together. Input is capped instead (photo search: the embedder queue is the limit).
const searchRouter = Router();

searchRouter.get("/catalog", searchController.catalog);
searchRouter.get("/search/suggest", searchController.suggest);
searchRouter.post(
  "/search/image",
  requireTrustedOrigin,
  express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: IMAGE_SEARCH.maxBytes }),
  searchController.image,
);

export default searchRouter;
