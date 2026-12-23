import { Router } from "express";
import teamController from "../../modules/team/team.controller.mjs";
import { requireTrustedOrigin } from "../../middlewares/auth/trustedOrigin.mjs";
import { clientIp, rateLimiter } from "../../utils/rateLimit.mjs";

const teamRouter = Router();

const limit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 20, key: (req) => `team:${req.method}:${clientIp(req)}` });
const resendLimit = rateLimiter({ windowMs: 24 * 60 * 60 * 1000, max: 2, key: (req) => `team-resend:${req.teamMember.id}` });

teamRouter.get("/", teamController.list);

// Browser calls from the website: a trusted Origin is needed, as for the other cookie-signed writes
teamRouter.post("/", limit, requireTrustedOrigin, teamController.add);
teamRouter.delete("/:id", limit, requireTrustedOrigin, teamController.remove);
teamRouter.post("/:id/resend", limit, requireTrustedOrigin, teamController.findWaiting, resendLimit, teamController.resend);

export default teamRouter;
