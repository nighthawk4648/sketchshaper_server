import { Router } from "express";
import adminController from "../../modules/admin/admin.controller.mjs";
import { requireAdminOrigin, verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { requireFullAccess } from "../../middlewares/auth/adminAccess.mjs";
import { rateLimiter, visitor } from "../../utils/rateLimit.mjs";

const adminRouter = Router();

const TEN_MIN = 10 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const email = (req) => String(req.body?.email || "").trim().toLowerCase();
const linkLimit = rateLimiter({ windowMs: TEN_MIN, max: 30, key: (req) => `admin-link:${visitor(req)}` });

// Public: signing in and out, and the links sent by email
// Slows down password guessing: per visitor address and per admin email
adminRouter.post(
  "/login",
  requireAdminOrigin,
  rateLimiter({ windowMs: TEN_MIN, max: 20, key: (req) => `admin-login:${visitor(req)}` }),
  rateLimiter({ windowMs: TEN_MIN, max: 8, key: (req) => `admin-login:${email(req)}` }),
  adminController.loginAdmin,
);
adminRouter.post("/logout", requireAdminOrigin, adminController.logoutAdmin);
adminRouter.post(
  "/forgot-password",
  requireAdminOrigin,
  rateLimiter({ windowMs: HOUR, max: 10, key: (req) => `admin-forgot:${visitor(req)}` }),
  rateLimiter({ windowMs: HOUR, max: 3, key: (req) => `admin-forgot:${email(req)}` }),
  adminController.forgotPassword,
);
adminRouter.post("/link", requireAdminOrigin, linkLimit, adminController.readLink);
adminRouter.post("/set-password", requireAdminOrigin, linkLimit, adminController.setPassword);

// Every signed-in admin
adminRouter.use(verifyAdminAuth);
adminRouter.get("/me", adminController.me);
adminRouter.post(
  "/change-password",
  rateLimiter({ windowMs: TEN_MIN, max: 10, key: (req) => `admin-change:${req.admin.id}` }),
  adminController.changePassword,
);

// Accounts and history: full access only
adminRouter.use(requireFullAccess);
// Fixed words go before /:id
adminRouter.get("/history", adminController.getHistory);
adminRouter.post(
  "/:id/invite",
  rateLimiter({ windowMs: HOUR, max: 20, key: (req) => `admin-invite:${visitor(req)}` }),
  adminController.inviteAdmin,
);
adminRouter.post("/:id/sign-out", adminController.signOutAdmin);

adminRouter
  .route("/:id")
  .get(adminController.getAdmin)
  .put(adminController.updateAdmin)
  .delete(adminController.deleteAdmin);

adminRouter
  .route("/")
  .post(adminController.createAdmin)
  .get(adminController.getAdmins);

export default adminRouter;
