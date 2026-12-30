import { Router } from "express";
import dashboardController from "../../modules/dashboard/dashboard.controller.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { deleteRule, requireArea } from "../../middlewares/auth/adminAccess.mjs";

const dashboardRouter = Router();
dashboardRouter.use(verifyAdminAuth, requireArea("dashboard"), deleteRule);

dashboardRouter.get("/summary", dashboardController.summary);
dashboardRouter.get("/overview", dashboardController.overview);
dashboardRouter.get("/make", dashboardController.make);
dashboardRouter.get("/promote", dashboardController.promote);
dashboardRouter.get("/paid", dashboardController.paid);
dashboardRouter.get("/visitors", dashboardController.visitors);
dashboardRouter.get("/now", dashboardController.now);
dashboardRouter.get("/google", dashboardController.google);
dashboardRouter.get("/messages", dashboardController.messages);
dashboardRouter.get("/errors", dashboardController.errors);
dashboardRouter.get("/checks", dashboardController.checks);
dashboardRouter.put("/goal", dashboardController.goal);
dashboardRouter.put("/jobs/:part", dashboardController.job);
dashboardRouter.put("/errors/:id", dashboardController.solve);

export default dashboardRouter;
