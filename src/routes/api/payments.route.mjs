import { Router } from "express";
import paymentsController from "../../modules/payments/payments.controller.mjs";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";

const paymentsRouter = Router();
paymentsRouter.use(verifyAdminAuth);

paymentsRouter.get("/", paymentsController.list);

export default paymentsRouter;
