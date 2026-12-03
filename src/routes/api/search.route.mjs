import { Router } from "express";
import searchController from "../../modules/search/search.controller.mjs";

// No per-IP rate limit: the website server makes these calls for every visitor from one address, so a limit would throttle all visitors together. Input is capped instead.
const searchRouter = Router();

searchRouter.get("/catalog", searchController.catalog);
searchRouter.get("/search/suggest", searchController.suggest);

export default searchRouter;
