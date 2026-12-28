import catchError from '../../middlewares/errors/catchError.mjs';
import responseHandler from '../../utils/responseHandler.mjs';
import adminService, { requireEmail } from './admin.service.mjs';
import { AuthError } from '../auth/auth.service.mjs';
import { areaNames } from './access.mjs';
import { browserName, listHistory, record } from './adminLog.mjs';
import {
	ADMIN_COOKIE,
	ADMIN_SESSION_MS,
	clearSessionCookie,
	createSession,
	deleteSession,
	readCookie,
	setSessionCookie,
} from '../../utils/session.mjs';

const ok = (res, message, data) => res.status(200).json(responseHandler(200, message, data));

// Anything that cannot be an id is "not found"
const idOf = (req) => {
	const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : 0;
	if (id < 1 || id > 2147483647) throw new AuthError('Admin not found.', 404);
	return id;
};

const nameOf = (admin) => admin.name || admin.email;

// History is not waited for
const recordAccount = (req, action, id, item) => record({ admin: req.admin, action, item, itemId: id, place: 'Accounts' });
const recordPassword = (admin) => record({ admin, action: 'changed', item: 'Password', place: 'Own account' });

// Starts a session, notes the sign-in and answers with the account
async function signIn(req, res, admin) {
	const { token, expiresAt } = await createSession({ kind: 'admin', adminId: admin.id, ttlMs: ADMIN_SESSION_MS }, req);
	setSessionCookie(res, ADMIN_COOKIE, token, expiresAt);
	record({ admin, action: 'signed_in', place: browserName(req.get('user-agent')) });
	ok(res, 'Admin logged in successfully', { ...admin, expiresAt });
}

class AdminController {
	createAdmin = catchError(async (req, res, next) => {
		const invite = await adminService.createAdmin(req.admin.id, req.body);
		recordAccount(req, 'added', invite.admin.id, `Account of ${nameOf(invite.admin)}`);
		const mailSent = await adminService.sendInvite(invite, nameOf(req.admin));
		res.status(201).json(responseHandler(201, 'Admin created successfully', { ...invite.admin, mailSent }));
	});

	inviteAdmin = catchError(async (req, res, next) => {
		const invite = await adminService.reinvite(req.admin.id, idOf(req));
		const mailSent = await adminService.sendInvite(invite, nameOf(req.admin));
		ok(res, mailSent ? 'Invite sent' : 'The invite could not be sent', { mailSent });
	});

	loginAdmin = catchError(async (req, res, next) => {
		const { email, password } = req.body;
		await signIn(req, res, await adminService.loginAdmin({ email, password }));
	});

	// Ends this browser's session on the server, not just in the browser
	logoutAdmin = catchError(async (req, res, next) => {
		await deleteSession(readCookie(req, ADMIN_COOKIE));
		clearSessionCookie(res, ADMIN_COOKIE);
		res.status(200).json(responseHandler(200, 'Logged out'));
	});

	me = catchError(async (req, res, next) => ok(res, 'Signed in', { ...req.admin, expiresAt: req.adminSession.expiresAt }));

	forgotPassword = catchError(async (req, res, next) => {
		const email = requireEmail(req.body.email);
		// Answered first, so the time tells nothing about whether there is an account
		ok(res, 'If that address has an account, we have sent a link to it.');
		adminService.forgotPassword(email).catch((error) => console.error('[admin-forgot]', error.message));
	});

	readLink = catchError(async (req, res, next) => ok(res, 'Link is valid', await adminService.readLink(req.body.token)));

	setPassword = catchError(async (req, res, next) => {
		const { type, admin } = await adminService.setPassword({ token: req.body.token, password: req.body.password });
		if (type === 'reset') recordPassword(admin);
		await signIn(req, res, admin);
	});

	changePassword = catchError(async (req, res, next) => {
		await adminService.changePassword({
			adminId: req.admin.id,
			keepSessionId: req.adminSession.id,
			currentPassword: req.body.currentPassword,
			newPassword: req.body.newPassword,
		});
		recordPassword(req.admin);
		ok(res, 'Password changed');
	});

	updateAdmin = catchError(async (req, res, next) => {
		const id = idOf(req);
		const { before, admin, token } = await adminService.updateAdmin(req.admin.id, id, req.body);
		const access = ({ fullAccess, areas, canDelete }) => `${fullAccess} ${areas} ${canDelete}`;
		let item = `Account of ${nameOf(admin)}`;
		if (access(before) !== access(admin)) {
			item = admin.fullAccess ? `Full access for ${nameOf(admin)}` : `Access of ${nameOf(admin)}: ${areaNames(admin.areas)}`;
		}
		recordAccount(req, 'changed', id, item);
		const mailSent = token ? await adminService.sendInvite({ admin, token }, nameOf(req.admin)) : undefined;
		ok(res, 'Admin updated successfully', { ...admin, mailSent });
	});

	getAdmins = catchError(async (req, res, next) => ok(res, 'Admins retrieved successfully', await adminService.getAdmins()));

	getAdmin = catchError(async (req, res, next) => ok(res, 'Admin retrieved successfully', await adminService.getAdmin(idOf(req))));

	deleteAdmin = catchError(async (req, res, next) => {
		const id = idOf(req);
		const admin = await adminService.deleteAdmin(id, req.admin.id);
		recordAccount(req, 'deleted', id, `Account of ${nameOf(admin)}`);
		ok(res, 'Admin deleted successfully');
	});

	signOutAdmin = catchError(async (req, res, next) => {
		const id = idOf(req);
		const admin = await adminService.signOutAdmin(req.admin.id, id);
		recordAccount(req, 'changed', id, `Signed out ${nameOf(admin)} everywhere`);
		ok(res, 'Signed out everywhere');
	});

	getHistory = catchError(async (req, res, next) => ok(res, 'History retrieved successfully', await listHistory(req.query)));
}

export default new AdminController();
