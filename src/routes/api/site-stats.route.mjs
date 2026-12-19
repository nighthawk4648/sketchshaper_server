import { Router } from "express";
import membersController from "../../modules/members/members.controller.mjs";

const siteStatsRouter = Router();

siteStatsRouter.get("/", membersController.publicStats);

export default siteStatsRouter;
