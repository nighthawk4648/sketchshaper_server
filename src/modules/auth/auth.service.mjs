import bcrypt from "bcrypt";
import crypto from "crypto";
import { prisma } from "../../db/prisma.mjs";
import { sendQuietly } from "../../utils/sendQuietly.mjs";
import { syncMarketing } from "../../utils/brevoContacts.mjs";
import * as templates from "../../utils/emailTemplates.mjs";
import { deleteSiteUserSessions } from "../../utils/session.mjs";
import { passwordProblem } from "./auth.validation.mjs";
import { confirmEmail } from "./confirmEmail.mjs";
import { findByEmail } from "./findByEmail.mjs";

const VERIFY_TTL_MS = 10 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
// Compared against when the email is unknown, so a miss takes as long as a hit
export const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

// The stored fields for an answer: opt-in date is when they agreed (empty when not); asked_at is when they answered either way
const optInFields = (optIn) => ({
  marketing_opt_in: optIn,
  marketing_opt_in_at: optIn ? new Date() : null,
  marketing_asked_at: new Date(),
});

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

export class AuthError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// One live token per user and type: asking again cancels the older link
async function issueToken(siteUserId, type, ttlMs) {
  const token = crypto.randomBytes(32).toString("base64url");
  await prisma.emailToken.deleteMany({ where: { site_user_id: siteUserId, type } });
  await prisma.emailToken.create({
    data: {
      token_hash: hashToken(token),
      type,
      site_user_id: siteUserId,
      expires_at: new Date(Date.now() + ttlMs),
    },
  });
  return token;
}

// The stored row of a link that still works, or throws when it is unknown, used or expired
async function liveToken(token, type) {
  const row =
    typeof token === "string" && token
      ? await prisma.emailToken.findUnique({ where: { token_hash: hashToken(token) } })
      : null;
  if (!row || row.type !== type || row.used_at || row.expires_at <= new Date()) {
    throw new AuthError("This link is invalid or has expired.", 400);
  }
  return row;
}

// Marks the token used and returns its owner
async function consumeToken(token, type) {
  const row = await liveToken(token, type);
  // Single use, even if two requests race: only one update can flip used_at from null
  const claimed = await prisma.emailToken.updateMany({
    where: { id: row.id, used_at: null },
    data: { used_at: new Date() },
  });
  if (claimed.count !== 1) throw new AuthError("This link is invalid or has expired.", 400);
  return row.site_user_id;
}

export const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  emailVerified: Boolean(u.email_verified_at),
  hasPassword: Boolean(u.password),
  marketingOptIn: Boolean(u.marketing_opt_in),
  marketingAsked: Boolean(u.marketing_asked_at),
});

class AuthService {
  async register({ email, password, name, marketingOptIn = false, source = null, firstPage = null }) {
    const existing = await findByEmail(email);
    if (existing) {
      // Same answer as a new sign-up; the real owner is told by email
      if (existing.email_verified_at) {
        await sendQuietly(existing.email, templates.alreadyRegistered());
      } else {
        // Nobody has proven they own this address yet, so the newest sign-up replaces whatever an
        // earlier one left behind (password, sessions, Google sign-in). Otherwise someone could sign up
        // with a stranger's email first and keep access after the real owner signs up and confirms.
        await prisma.siteUser.update({
          where: { id: existing.id },
          data: { password: await bcrypt.hash(password, 10), name, google_id: null, ...optInFields(marketingOptIn) },
        });
        await deleteSiteUserSessions(existing.id);
        const token = await issueToken(existing.id, "verify", VERIFY_TTL_MS);
        await sendQuietly(existing.email, templates.verifyEmail(token));
      }
      return;
    }
    const user = await prisma.siteUser.create({
      data: { email, name, password: await bcrypt.hash(password, 10), source, first_page: firstPage, ...optInFields(marketingOptIn) },
    });
    const token = await issueToken(user.id, "verify", VERIFY_TTL_MS);
    await sendQuietly(user.email, templates.verifyEmail(token));
  }

  async login({ email, password }) {
    const user = await findByEmail(email);
    const ok = await bcrypt.compare(
      typeof password === "string" ? password : "",
      user?.password || DUMMY_HASH,
    );
    if (!user || !user.password || !ok) {
      throw new AuthError("Invalid email or password.", 401);
    }
    return user;
  }

  updateName(siteUserId, name) {
    return prisma.siteUser.update({ where: { id: siteUserId }, data: { name } });
  }

  async changePassword({ siteUserId, keepSessionId, currentPassword, newPassword }) {
    const user = await prisma.siteUser.findUnique({ where: { id: siteUserId } });
    if (!user?.password) {
      throw new AuthError("This account has no password yet. Use the email link to set one.", 400);
    }
    const same = await bcrypt.compare(typeof currentPassword === "string" ? currentPassword : "", user.password);
    if (!same) throw new AuthError("Your current password is wrong.", 400);
    const problem = passwordProblem(newPassword);
    if (problem) throw new AuthError(problem, 400);
    const saved = await prisma.siteUser.update({
      where: { id: user.id },
      data: { password: await bcrypt.hash(newPassword, 10) },
    });
    // Sign out anyone else who had the old password; this browser stays signed in
    await prisma.session.deleteMany({ where: { site_user_id: user.id, NOT: { id: keepSessionId } } });
    return saved;
  }

  // The link proves the mailbox, the password proves they are the one who signed up. Without it, the owner of an
  // address a stranger signed up with would confirm the stranger's account. A wrong password does not use the link up.
  async verifyEmail({ token, password }) {
    const { site_user_id } = await liveToken(token, "verify");
    const { password: hash } = await prisma.siteUser.findUnique({ where: { id: site_user_id } });
    if (!(await bcrypt.compare(typeof password === "string" ? password : "", hash || DUMMY_HASH))) {
      throw new AuthError("That is not the password this account was made with.", 400);
    }
    const userId = await consumeToken(token, "verify");
    const user = await confirmEmail(userId);
    // Only now is the address proven, so only now does it join the mailing list
    if (user.marketing_opt_in) syncMarketing({ email: user.email, name: user.name, optIn: true });
    return user;
  }

  async setMarketing(siteUserId, optIn) {
    const user = await prisma.siteUser.update({ where: { id: siteUserId }, data: optInFields(optIn) });
    // An unconfirmed address is added by verifyEmail instead
    if (user.email_verified_at) syncMarketing({ email: user.email, name: user.name, optIn });
    return user;
  }

  async resendVerification(email) {
    const user = await findByEmail(email);
    if (user && !user.email_verified_at) {
      const token = await issueToken(user.id, "verify", VERIFY_TTL_MS);
      await sendQuietly(user.email, templates.verifyEmail(token));
    }
  }

  async forgotPassword(email) {
    const user = await findByEmail(email);
    if (user) {
      const token = await issueToken(user.id, "reset", RESET_TTL_MS);
      await sendQuietly(user.email, templates.resetPassword(token));
    }
  }

  async resetPassword({ token, password }) {
    const userId = await consumeToken(token, "reset");
    const before = await prisma.siteUser.findUnique({ where: { id: userId } });
    // A Google account attached before anyone proved they own this mailbox cannot be trusted either
    await prisma.siteUser.update({
      where: { id: userId },
      data: { password: await bcrypt.hash(password, 10), ...(!before.email_verified_at && { google_id: null }) },
    });
    // Opening the link proves they own the mailbox
    const user = await confirmEmail(userId);
    // The reset link confirmed the address just now (like verifyEmail), so an opted-in member joins the list
    if (!before.email_verified_at && user.marketing_opt_in) syncMarketing({ email: user.email, name: user.name, optIn: true });
    await deleteSiteUserSessions(userId);
    await sendQuietly(user.email, templates.passwordChanged());
    return user;
  }
}

export default new AuthService();
