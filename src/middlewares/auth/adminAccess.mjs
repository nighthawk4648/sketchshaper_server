// What a signed-in admin may do. All of these come after verifyAdminAuth.
export const NO_ACCESS = "You do not have access to this.";
const refuse = (res) => res.status(403).json({ status: "error", code: 403, message: NO_ACCESS });

// Any one of the areas is enough
export const requireArea = (...areas) => (req, res, next) =>
  areas.some((area) => req.admin?.areas.includes(area)) ? next() : refuse(res);

export const requireFullAccess = (req, res, next) => (req.admin?.fullAccess ? next() : refuse(res));

export const requireDeleteRight = (req, res, next) => (req.admin?.canDelete ? next() : refuse(res));

// Cancelling an unfinished upload deletes nothing
const CANCEL_UPLOAD = /^\/cancel\/[^/]+\/?$/i;

// Every other DELETE needs the delete right
export const deleteRule = (req, res, next) =>
  req.method === "DELETE" && !CANCEL_UPLOAD.test(req.path) ? requireDeleteRight(req, res, next) : next();
