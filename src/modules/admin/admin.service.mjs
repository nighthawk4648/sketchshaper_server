import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { prisma } from '../../db/prisma.mjs';
import { AuthError, DUMMY_HASH } from '../auth/auth.service.mjs';
import { isValidEmail, normalizeEmail, passwordProblem } from '../auth/auth.validation.mjs';
import { sendMail } from '../../utils/mailer.mjs';
import { sendQuietly } from '../../utils/sendQuietly.mjs';
import * as templates from '../../utils/emailTemplates.mjs';
import { adminView, cleanAreas } from './access.mjs';

const TOKEN_TTL_MS = { invite: 3 * 24 * 60 * 60 * 1000, reset: 60 * 60 * 1000 };
const BAD_LINK = 'This link is invalid or has expired.';
const NAME_MAX = 100;
// The newest invite of an account, for invitedAt
const WITH_INVITE = { tokens: { where: { type: 'invite' }, orderBy: { created_at: 'desc' }, take: 1, select: { created_at: true } } };

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const text = (value) => (typeof value === 'string' ? value : '');

export const requireEmail = (value) => {
	const email = normalizeEmail(value);
	if (!isValidEmail(email)) throw new AuthError('Please enter a valid email address.');
	return email;
};

const requireName = (value) => {
	const name = text(value).trim();
	if (!name) throw new AuthError('Please enter a name.');
	if ([...name].length > NAME_MAX) throw new AuthError(`The name can be at most ${NAME_MAX} characters.`);
	return name;
};

const taken = (error) => {
	if (error.code === 'P2002') throw new AuthError('This email already has an account.', 409);
	throw error;
};

// One row of the Accounts list; invitedAt only while no password was chosen
const listed = ({ tokens, ...user }) => ({
	...adminView(user),
	lastSeenAt: user.last_seen_at,
	invitedAt: user.password ? null : (tokens[0]?.created_at ?? user.created_at),
});

// Asking again removes the older links of that type; only the hash is stored
async function issueToken(db, adminId, type) {
	const token = crypto.randomBytes(32).toString('base64url');
	await db.adminToken.deleteMany({ where: { admin_id: adminId, type } });
	await db.adminToken.create({
		data: { token_hash: hashToken(token), type, admin_id: adminId, expires_at: new Date(Date.now() + TOKEN_TTL_MS[type]) },
	});
	return token;
}

async function findToken(token) {
	const row = text(token)
		? await prisma.adminToken.findUnique({ where: { token_hash: hashToken(token) }, include: { admin: true } })
		: null;
	if (!row || row.expires_at <= new Date()) throw new AuthError(BAD_LINK);
	return row;
}

// Changes to accounts take turns: the table is locked, and whoever is acting must still have full access.
// Nobody can lower or delete their own account, so one full account always remains.
const changeAccounts = (actingId, work) =>
	prisma.$transaction(async (tx) => {
		const rows = await tx.$queryRaw`SELECT id, full_access FROM User FOR UPDATE`;
		if (!rows.some((row) => row.id === actingId && row.full_access)) {
			throw new AuthError('You do not have access to this.', 403);
		}
		return work(tx);
	});

async function findTarget(tx, id) {
	const admin = await tx.user.findUnique({ where: { id } });
	if (!admin) throw new AuthError('Admin not found.', 404);
	return admin;
}

class AdminService {
	// Returns the account and its invite token; the person chooses the password
	async createAdmin(actingId, payload) {
		const data = {
			name: requireName(payload.name),
			email: requireEmail(payload.email),
			full_access: payload.fullAccess === true,
			areas: cleanAreas(payload.areas).join(','),
			can_delete: payload.canDelete === true,
		};
		return changeAccounts(actingId, async (tx) => {
			const user = await tx.user.create({ data });
			return { admin: adminView(user), token: await issueToken(tx, user.id, 'invite') };
		}).catch(taken);
	}

	// A new invite link, only while no password was chosen
	async reinvite(actingId, id) {
		return changeAccounts(actingId, async (tx) => {
			const user = await findTarget(tx, id);
			if (user.password) throw new AuthError('This person has already chosen a password.', 409);
			return { admin: adminView(user), token: await issueToken(tx, user.id, 'invite') };
		});
	}

	// Never throws: the account stays, and the link can be sent again
	async sendInvite({ admin, token }, invitedBy) {
		try {
			await sendMail({ to: admin.email, ...templates.adminInvite({ invitedBy, token }) });
			return true;
		} catch (error) {
			console.error(`[admin-invite] ${admin.email}:`, error.message);
			return false;
		}
	}

	async loginAdmin(payload) {
		const email = normalizeEmail(payload.email);
		const admin = await prisma.user.findUnique({ where: { email } });

		// An unknown or invited email is compared too, so it takes as long as a wrong password
		const validPassword = await bcrypt.compare(text(payload.password), admin?.password || DUMMY_HASH);
		// Letter for letter: the database alone treats look-alike letters as equal
		if (!validPassword || !admin?.password || admin.email.toLowerCase() !== email) {
			throw new AuthError('Invalid email or password', 401);
		}

		// The controller turns this into an admin session cookie
		return adminView(admin);
	}

	// Called after the answer went out, so its time tells nothing
	async forgotPassword(email) {
		const admin = await prisma.user.findUnique({ where: { email } });
		// Letter for letter. An invited person gets one too, so a link that ran out is no dead end.
		if (admin?.email.toLowerCase() !== email) return;
		// Locked and read again: the address may be changing right now, and the old one must not get a link
		const token = await prisma.$transaction(async (tx) => {
			const [now] = await tx.$queryRaw`SELECT email FROM User WHERE id = ${admin.id} FOR UPDATE`;
			return now?.email.toLowerCase() === email ? issueToken(tx, admin.id, 'reset') : null;
		});
		if (token) await sendQuietly(admin.email, templates.adminResetPassword(token));
	}

	async readLink(token) {
		const row = await findToken(token);
		return { type: row.type, name: row.admin.name, email: row.admin.email };
	}

	async setPassword({ token, password }) {
		// Checked first, so a password that is too short doesn't use up the link
		const problem = passwordProblem(password);
		if (problem) throw new AuthError(problem);
		const row = await findToken(token);
		const hashed = await bcrypt.hash(password, 10);
		// Single use, even if two requests race: only one can delete the row
		const { count } = await prisma.adminToken.deleteMany({ where: { id: row.id } });
		if (count !== 1) throw new AuthError(BAD_LINK);
		const admin = await prisma.user.update({ where: { id: row.admin_id }, data: { password: hashed } });
		await prisma.adminToken.deleteMany({ where: { admin_id: admin.id } });
		await prisma.session.deleteMany({ where: { admin_id: admin.id } });
		if (row.type === 'reset') await sendQuietly(admin.email, templates.adminPasswordChanged());
		return { type: row.type, admin: adminView(admin) };
	}

	async changePassword({ adminId, keepSessionId, currentPassword, newPassword }) {
		const admin = await prisma.user.findUnique({ where: { id: adminId } });
		const same = await bcrypt.compare(text(currentPassword), admin?.password || DUMMY_HASH);
		if (!same || !admin?.password) throw new AuthError('Your current password is not right.');
		const problem = passwordProblem(newPassword);
		if (problem) throw new AuthError(problem);
		await prisma.user.update({ where: { id: adminId }, data: { password: await bcrypt.hash(newPassword, 10) } });
		// Sign out anyone else who had the old password; this browser stays signed in
		await prisma.session.deleteMany({ where: { admin_id: adminId, NOT: { id: keepSessionId } } });
		await prisma.adminToken.deleteMany({ where: { admin_id: adminId } });
		await sendQuietly(admin.email, templates.adminPasswordChanged());
	}

	// Returns the account as it was and as it is now, and a new invite token when an invited person's email changed
	async updateAdmin(actingId, id, payload) {
		const name = requireName(payload.name);
		const email = requireEmail(payload.email);
		return changeAccounts(actingId, async (tx) => {
			const target = await findTarget(tx, id);
			const before = adminView(target);
			// Access that is not sent stays as it is
			const data = { name, email };
			if (payload.fullAccess !== undefined) data.full_access = payload.fullAccess === true;
			if (payload.areas !== undefined) data.areas = cleanAreas(payload.areas).join(',');
			if (payload.canDelete !== undefined) data.can_delete = payload.canDelete === true;

			if (id === actingId) {
				const lowered =
					(data.full_access !== undefined && data.full_access !== before.fullAccess) ||
					(data.areas !== undefined && data.areas !== before.areas.join(',')) ||
					(data.can_delete !== undefined && data.can_delete !== before.canDelete);
				if (lowered) throw new AuthError('You cannot change your own access.');
				delete data.full_access;
				delete data.areas;
				delete data.can_delete;
			}
			// Links sent to the old address stop working, and whoever used one is signed out
			const moved = email !== target.email.toLowerCase();
			if (moved) await tx.adminToken.deleteMany({ where: { admin_id: id } });
			if (moved && id !== actingId) await tx.session.deleteMany({ where: { admin_id: id } });
			const admin = adminView(await tx.user.update({ where: { id }, data }));
			return { before, admin, token: moved && !target.password ? await issueToken(tx, id, 'invite') : null };
		}).catch(taken);
	}

	async getAdmins() {
		const admins = await prisma.user.findMany({ include: WITH_INVITE, orderBy: { id: 'asc' } });
		return admins.map(listed);
	}

	async getAdmin(id) {
		const admin = await prisma.user.findUnique({ where: { id }, include: WITH_INVITE });
		if (!admin) throw new AuthError('Admin not found.', 404);
		return listed(admin);
	}

	async deleteAdmin(id, byId) {
		if (id === byId) throw new AuthError('You cannot delete your own account.');
		return changeAccounts(byId, async (tx) => {
			const target = await findTarget(tx, id);
			await tx.user.delete({ where: { id } });
			return adminView(target);
		});
	}

	// Ends every session of that account
	async signOutAdmin(actingId, id) {
		return changeAccounts(actingId, async (tx) => {
			const target = await findTarget(tx, id);
			await tx.session.deleteMany({ where: { admin_id: id } });
			return adminView(target);
		});
	}
}

export default new AdminService();
