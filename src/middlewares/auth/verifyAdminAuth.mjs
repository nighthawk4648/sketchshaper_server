import { config } from '../../config/config.mjs';
import { prisma } from '../../db/prisma.mjs';
import { adminView } from '../../modules/admin/access.mjs';
import { ADMIN_COOKIE, findSession, readCookie } from '../../utils/session.mjs';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ADMIN_ORIGINS = ['https://admin.sketchshaper.com'];
const SEEN_EVERY_MS = 5 * 60 * 1000;

// Browsers send Origin on writes; refusing unknown ones stops other sites acting with the admin's cookie
export const isTrustedAdminOrigin = (origin, mode = config.mode) =>
	!origin || mode === 'dev' || ADMIN_ORIGINS.includes(origin);

const refuseOrigin = (res) =>
	res.status(403).json({ status: 'error', code: 403, message: 'Request origin not allowed.' });

// For the public admin routes; signed-in writes are checked by verifyAdminAuth
export const requireAdminOrigin = (req, res, next) =>
	isTrustedAdminOrigin(req.get('origin')) ? next() : refuseOrigin(res);

// "Last used" on the Accounts page: written at most every 5 minutes and never waited for
function markSeen({ id, last_seen_at }) {
	if (last_seen_at && Date.now() - last_seen_at.getTime() < SEEN_EVERY_MS) return;
	prisma.user
		.updateMany({ where: { id }, data: { last_seen_at: new Date() } })
		.catch((error) => console.error('[last-seen]', error.message));
}

/**
 * Admin access comes only from an admin session cookie. Bearer tokens (including
 * Patreon tokens) are ignored here, so a site login can never act as an admin.
 */
export const verifyAdminAuth = async (req, res, next) => {
	try {
		if (!SAFE_METHODS.has(req.method) && !isTrustedAdminOrigin(req.get('origin'))) {
			return refuseOrigin(res);
		}

		const session = await findSession(readCookie(req, ADMIN_COOKIE), 'admin');
		if (!session?.admin) {
			return res.status(401).json({
				status: 'error',
				code: 401,
				message: 'Please log in as admin.',
			});
		}

		req.admin = adminView(session.admin);
		req.adminSession = { id: session.id, expiresAt: session.expires_at };
		markSeen(session.admin);
		next();
	} catch (error) {
		next(error);
	}
};
