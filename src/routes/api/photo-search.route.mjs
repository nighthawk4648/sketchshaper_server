import { Router } from "express";
import photoSearchController from "../../modules/photoSearch/photoSearch.controller.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";

const photoSearchRouter = Router();
photoSearchRouter.use(verifyAdminAuth);

photoSearchRouter.get("/", photoSearchController.list);
photoSearchRouter.get("/stats", photoSearchController.stats);
photoSearchRouter.get("/:id/thumb", photoSearchController.thumb);

export default photoSearchRouter;
