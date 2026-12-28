import { Router } from "express";
import photoSearchController from "../../modules/photoSearch/photoSearch.controller.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { deleteRule, requireArea } from "../../middlewares/auth/adminAccess.mjs";

const photoSearchRouter = Router();
// The member page shows these pictures too, so it comes before the rule below
photoSearchRouter.get("/:id/thumb", verifyAdminAuth, requireArea("photos", "members"), photoSearchController.thumb);

photoSearchRouter.use(verifyAdminAuth, requireArea("photos"), deleteRule);

photoSearchRouter.get("/", photoSearchController.list);
photoSearchRouter.get("/stats", photoSearchController.stats);

export default photoSearchRouter;
