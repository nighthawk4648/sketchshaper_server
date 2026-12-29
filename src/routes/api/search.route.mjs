import express, { Router } from "express";
import searchController from "../../modules/search/search.controller.mjs";
import { requireTrustedOrigin } from "../../middlewares/auth/trustedOrigin.mjs";
import { IMAGE_SEARCH } from "../../modules/search/search.config.mjs";
import { readBearer } from "../../utils/session.mjs";

// No per-IP rate limit. Text search is capped by its input. Photo search needs a signed-in account and is limited per account and plan (imageGate); the embedder queue is the overall limit.
const searchRouter = Router();

searchRouter.get("/catalog", searchController.catalog);
searchRouter.get("/search/suggest", searchController.suggest);
searchRouter.post(
  "/search/image",
  // SketchUp sends its own Origin. A request with a Bearer key never uses the cookie, so another site cannot act as a visitor here.
  (req, res, next) => (readBearer(req) ? next() : requireTrustedOrigin(req, res, next)),
  searchController.imageGate, // before express.raw: a refused request's upload is never read
  express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: IMAGE_SEARCH.maxBytes }),
  searchController.image,
);

export default searchRouter;
