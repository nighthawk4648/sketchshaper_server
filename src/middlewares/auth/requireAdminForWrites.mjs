import { verifyAdminAuth } from "./verifyAdminAuth.mjs";
import { deleteRule, requireArea } from "./adminAccess.mjs";

const READ_ONLY_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const forWrites = (middleware) => (req, res, next) =>
  READ_ONLY_METHODS.has(req.method) ? next() : middleware(req, res, next);

// Anyone may read public data; only a signed-in admin may create, change or delete it.
export const requireAdminForWrites = forWrites(verifyAdminAuth);

// For the routers in routes/api/index.mjs: writes need a sign-in and the area, deleting also the delete right.
// Without an area, the routes themselves say which one.
export const adminWrites = (area) => [
  requireAdminForWrites,
  ...(area ? [forWrites(requireArea(area))] : []),
  forWrites(deleteRule),
];
