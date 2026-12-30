import { Router } from "express";
import { siteEvent } from "../../modules/dashboard/siteEvents.mjs";
import { requireTrustedOrigin } from "../../middlewares/auth/trustedOrigin.mjs";
import { rateLimiter, visitor } from "../../utils/rateLimit.mjs";

const siteEventsRouter = Router();

const limit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 300, key: (req) => `site-events:${visitor(req)}` });
siteEventsRouter.post("/", requireTrustedOrigin, limit, siteEvent);

export default siteEventsRouter;
