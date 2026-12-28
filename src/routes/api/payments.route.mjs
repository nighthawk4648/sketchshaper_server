import { Router } from "express";
import paymentsController from "../../modules/payments/payments.controller.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { deleteRule, requireArea } from "../../middlewares/auth/adminAccess.mjs";

const paymentsRouter = Router();
paymentsRouter.use(verifyAdminAuth, requireArea("members"), deleteRule);

paymentsRouter.get("/", paymentsController.list);

export default paymentsRouter;
