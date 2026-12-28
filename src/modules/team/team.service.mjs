import { prisma } from "../../db/prisma.mjs";
import { sendQuietly } from "../../utils/sendQuietly.mjs";
import * as templates from "../../utils/emailTemplates.mjs";
import { AuthError } from "../auth/auth.service.mjs";
import { isValidEmail, normalizeEmail } from "../auth/auth.validation.mjs";
import { findByEmail } from "../auth/findByEmail.mjs";
import { loadForAccess, ownsStudio } from "../pro/pro.service.mjs";

export const TEAM_SEATS = 5; // the buyer included
export const LOCK_DAYS = 12; // someone who joined keeps their place this long, so places cannot be passed around

const changeableAt = (row) => new Date(row.added_at.getTime() + LOCK_DAYS * 24 * 60 * 60 * 1000);
const confirmedAccount = async (email) => {
  const user = await findByEmail(email);
  return user?.email_verified_at ? user : null;
};

// The signed-in account, only when its own plan is Studio
export async function studioOwner(siteUserId) {
  const user = await loadForAccess(siteUserId);
  if (!user || !ownsStudio(user)) throw new AuthError("Only the owner of a Studio plan can manage a team.", 403);
  return user;
}

export async function listTeam(owner) {
  const rows = await prisma.teamMember.findMany({ where: { owner_id: owner.id }, orderBy: [{ added_at: "asc" }, { id: "asc" }] });
  const confirmed = await prisma.siteUser.findMany({
    where: { email: { in: rows.map((r) => r.email) }, email_verified_at: { not: null } },
    select: { email: true },
  });
  const active = new Set(confirmed.map((u) => u.email.toLowerCase()));
  return {
    seats: TEAM_SEATS,
    members: rows.map((r) => ({
      id: r.id,
      email: r.email,
      status: active.has(r.email) ? "active" : "waiting",
      addedAt: r.added_at,
      changeableAt: active.has(r.email) ? changeableAt(r) : null, // null = any time: nobody has joined with it
    })),
  };
}

export async function sendInvite(owner, email) {
  const account = await findByEmail(email);
  await sendQuietly(email, templates.teamAdded({ ownerName: owner.name, hasAccount: Boolean(account) }));
}

export async function addMember(owner, rawEmail) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new AuthError("Please enter a valid email address.");
  if (email === normalizeEmail(owner.email)) throw new AuthError("You're already in the team.");

  await prisma.$transaction(async (tx) => {
    // Locks the owner's row, so parallel adds count one after the other and cannot overfill the team
    await tx.$queryRaw`SELECT id FROM SiteUser WHERE id = ${owner.id} FOR UPDATE`;
    const listed = await tx.teamMember.findUnique({ where: { owner_id_email: { owner_id: owner.id, email } } });
    if (listed) throw new AuthError("This email is already in your team.", 409);
    if ((await tx.teamMember.count({ where: { owner_id: owner.id } })) >= TEAM_SEATS - 1) {
      throw new AuthError(`All ${TEAM_SEATS} places in your team are used.`, 409);
    }
    await tx.teamMember.create({ data: { owner_id: owner.id, email } });
  });

  const team = await listTeam(owner);
  await sendInvite(owner, email);
  return team;
}

// Another owner's row is "not found", so ids tell nothing
async function ownRow(owner, rawId) {
  const row = await prisma.teamMember.findFirst({ where: { id: parseInt(rawId) || 0, owner_id: owner.id } });
  if (!row) throw new AuthError("That team member was not found.", 404);
  return row;
}

export async function removeMember(owner, rawId) {
  const row = await ownRow(owner, rawId);
  const joined = await confirmedAccount(row.email);
  const from = changeableAt(row);
  if (joined && from > new Date()) {
    const date = from.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    throw new AuthError(`You can change this email from ${date}.`, 409);
  }
  // deleteMany: of two removals at once, only one sends the email
  const { count } = await prisma.teamMember.deleteMany({ where: { id: row.id } });
  const team = await listTeam(owner);
  if (count && joined) await sendQuietly(row.email, templates.teamRemoved());
  return team;
}

export async function waitingMember(owner, rawId) {
  const row = await ownRow(owner, rawId);
  if (await confirmedAccount(row.email)) throw new AuthError("This person has already joined your team.", 409);
  return row;
}
