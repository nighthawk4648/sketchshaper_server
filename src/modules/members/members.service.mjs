import { prisma } from "../../db/prisma.mjs";
import { AuthError } from "../auth/auth.service.mjs";
import {
  AD_FREE_TIERS,
  POLAR_LIVE_STATUSES,
  POLAR_PRO_PLANS,
  accessOf,
  liveTeamRows,
  polarSummary,
  setTeams,
  teamRole,
} from "../pro/pro.service.mjs";
import { isCurrency, toMinorUnits } from "../../utils/money.mjs";
import { countsByDay, fillDownloadDays } from "../asset/downloadDays.mjs";
import { escapeLike } from "../../utils/likeEscape.mjs";

const ACCESS = ["normal", "pro", "blocked"];
const DAY_MS = 86400_000;
const NOTE_MAX = 255;
const TIER_MAX = 100;

// The access rule (see accessOf) written as database filters. MySQL compares tier names ignoring case.
const manualActive = (now) => ({ access: "pro", OR: [{ access_until: null }, { access_until: { gt: now } }] });
const notAdFreeTier = (field) => ({ OR: [{ [field]: null }, { [field]: { notIn: AD_FREE_TIERS } }] });
// A Polar subscription that counts today, optionally only for these plans
const polarLive = (plans) => ({
  polar_subscriptions: { some: { status: { in: POLAR_LIVE_STATUSES }, ...(plans && { plan: { in: plans } }) } },
});
// Emails listed in a team whose owner has Studio today. Owners are few, so these are read before the filters are built.
const teamEmails = async () => [...new Set((await liveTeamRows()).map((r) => r.email))];
const inTeam = (team) => ({ email: { in: team } });
const teamAccess = (team) => ({ ...inTeam(team), email_verified_at: { not: null } });
const manualPro = (now) => ({ AND: [manualActive(now), notAdFreeTier("access_tier")] });
const patronPro = () => ({ patreon_link: { is: { is_active_patron: true, ...notAdFreeTier("membership_tier") } } });
const proWhere = (now, team) => ({
  access: { not: "blocked" },
  OR: [manualPro(now), patronPro(), polarLive(POLAR_PRO_PLANS), teamAccess(team)],
});
// Access in any tier, PRO or ad-free only: paid for, set by hand, or from a team
const payingWhere = (now, team) => ({
  access: { not: "blocked" },
  OR: [manualActive(now), { patreon_link: { is: { is_active_patron: true } } }, polarLive(), teamAccess(team)],
});
// The homepage starts from totals the owner gave for 2022 up to this day (START_NUMBERS in the website); only newer ones are added
export const NUMBERS_SINCE = new Date("2026-12-19T00:00:00Z");
// First paid on Polar since then, even if they cancelled later. Patreon is closed to new buyers, so a patron here is not new.
const UNPAID_STATUSES = ["incomplete", "incomplete_expired", "trialing"];
export const newPaidWhere = () => ({
  polar_subscriptions: {
    some: { created_at: { gte: NUMBERS_SINCE }, status: { notIn: UNPAID_STATUSES } },
    none: { created_at: { lt: NUMBERS_SINCE } },
  },
});
const adFreeWhere = (now, team) => ({ AND: [payingWhere(now, team), { NOT: proWhere(now, team) }] });

const FILTERS = {
  all: () => ({}),
  pro: proWhere,
  adfree: adFreeWhere,
  free: (now, team) => ({ NOT: payingWhere(now, team) }),
  patreon: () => ({ patreon_link: { isNot: null } }),
  polar: () => ({ polar_subscriptions: { some: {} } }),
  manual: () => ({ access: "pro" }),
  team: (now, team) => inTeam(team),
  blocked: () => ({ access: "blocked" }),
  emails: () => ({ marketing_opt_in: true }),
};

// The members page: tab (access), Source picker and Emails picker. Blocked is its own tab, so Free leaves it out.
export const accessWhere = (access, now, team) => {
  switch (access) {
    case "pro":
      return proWhere(now, team);
    case "adfree":
      return adFreeWhere(now, team);
    case "free":
      return { AND: [{ NOT: payingWhere(now, team) }, { access: { not: "blocked" } }] };
    case "blocked":
      return { access: "blocked" };
    default:
      return {};
  }
};

// On PRO and Ad-free, Source is where the access comes from (same precedence as accessOf); on other tabs it is
// whether the member has that connection at all, which still finds lapsed patrons and ended Polar plans.
export const sourceWhere = (access, source, now, team) => {
  if (!["patreon", "polar", "manual", "team"].includes(source)) return {};
  if (access === "pro") {
    if (source === "manual") return manualPro(now);
    if (source === "patreon") return { AND: [{ NOT: manualPro(now) }, patronPro()] };
    const rest = [{ NOT: manualPro(now) }, { NOT: patronPro() }];
    if (source === "polar") return { AND: [...rest, polarLive(POLAR_PRO_PLANS)] };
    return { AND: [...rest, { NOT: polarLive(POLAR_PRO_PLANS) }, teamAccess(team)] };
  }
  if (source === "team") return inTeam(team);
  if (access === "adfree") {
    const activePatron = { patreon_link: { is: { is_active_patron: true } } };
    if (source === "manual") return manualActive(now);
    return { AND: [{ NOT: manualActive(now) }, source === "patreon" ? activePatron : { NOT: activePatron }] };
  }
  return FILTERS[source](now, team);
};

export const emailsWhere = (emails) => (emails === "yes" ? { marketing_opt_in: true } : emails === "no" ? { marketing_opt_in: false } : {});

// Everything memberShape reads; team_members is the list the account keeps as a Studio owner
const MEMBER_DATA = {
  patreon_link: true,
  polar_subscriptions: true,
  team_members: { orderBy: [{ added_at: "asc" }, { id: "asc" }] },
};

// What the admin panel sees about one account. Never includes passwords or Patreon tokens.
function memberShape(user, now) {
  const link = user.patreon_link;
  const { isPro, adFree, proSource } = accessOf(user, link, now);
  const role = teamRole(user);
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: Boolean(user.email_verified_at),
    createdAt: user.created_at,
    marketingOptIn: user.marketing_opt_in,
    marketingOptInAt: user.marketing_opt_in_at,
    signInMethods: [user.password && "email", user.google_id && "google", link && "patreon"].filter(Boolean),
    access: user.access,
    accessTier: user.access_tier,
    accessUntil: user.access_until,
    accessNote: user.access_note,
    manualExpired: user.access === "pro" && Boolean(user.access_until) && user.access_until <= now,
    isPro,
    adFree,
    proSource,
    team:
      role === "owner"
        ? { role, members: user.team_members.map((m) => m.email) }
        : role && { role, ...user.team },
    polar: polarSummary(user.polar_subscriptions),
    patreon: link
      ? {
          patreonId: link.patreon_id,
          isActivePatron: link.is_active_patron,
          tier: link.membership_tier,
          pledgeCents: link.pledge_amount_cents,
          lastVerifiedAt: link.last_verified_at,
          linkedAt: link.created_at,
        }
      : null,
  };
}

const memberShapes = async (users, now = new Date()) => (await setTeams(users)).map((u) => memberShape(u, now));
const oneShape = async (user) => (await memberShapes([user]))[0];

export async function listMembers({ page = 1, limit = 20, search = "", filter = "all", access, source, emails } = {}) {
  const now = new Date();
  const q = escapeLike(String(search || "").trim());
  const searchWhere = q ? [{ OR: [{ name: { contains: q } }, { email: { contains: q } }] }] : [];
  const team = await teamEmails();
  // `access` switches to the people-page filters; without it the old single `filter` works as before
  const where = {
    AND: [
      ...(access
        ? [accessWhere(access, now, team), sourceWhere(access, source, now, team), emailsWhere(emails)]
        : [(FILTERS[filter] || FILTERS.all)(now, team)]),
      ...searchWhere,
    ],
  };

  const take = Math.min(Math.max(parseInt(limit) || 20, 1), 10000); // 10000 = the admin's "View All"
  const safePage = Math.max(parseInt(page) || 1, 1);
  const [users, total] = await Promise.all([
    prisma.siteUser.findMany({
      where,
      include: MEMBER_DATA,
      orderBy: { created_at: "desc" },
      skip: (safePage - 1) * take,
      take,
    }),
    prisma.siteUser.count({ where }),
  ]);
  return {
    result: await memberShapes(users, now),
    pagination: { total, totalPages: Math.ceil(total / take) || 1, currentPage: safePage, limit: take },
  };
}

// Members by lower-case email, for pages that only know an address (the contact messages)
export async function membersByEmail(emails) {
  if (!emails.length) return new Map();
  const users = await prisma.siteUser.findMany({
    where: { email: { in: [...new Set(emails)] } },
    include: MEMBER_DATA,
  });
  return new Map((await memberShapes(users)).map((m) => [m.email.toLowerCase(), m]));
}

export async function findMember(id) {
  const user = await prisma.siteUser.findUnique({ where: { id: parseInt(id) || 0 }, include: MEMBER_DATA });
  if (!user) throw new AuthError("Member not found", 404);
  return user;
}

export const getMember = async (id) => oneShape(await findMember(id));

export async function setAccess(id, { access, tier = null, until = null, note = null } = {}) {
  if (!ACCESS.includes(access)) throw new AuthError("Access must be normal, pro or blocked.");
  const cleanTier = access === "pro" && typeof tier === "string" ? tier.trim() : "";
  if (cleanTier.length > TIER_MAX) throw new AuthError(`The tier name can be at most ${TIER_MAX} characters.`);
  let accessUntil = null;
  if (access === "pro" && until) {
    accessUntil = new Date(until);
    if (Number.isNaN(accessUntil.getTime())) throw new AuthError("The end date is not a valid date.");
    if (accessUntil <= new Date()) throw new AuthError("The end date must be in the future.");
  }
  const cleanNote = typeof note === "string" ? note.trim() : "";
  if (cleanNote.length > NOTE_MAX) throw new AuthError(`The note can be at most ${NOTE_MAX} characters.`);

  const user = await findMember(id);
  const updated = await prisma.siteUser.update({
    where: { id: user.id },
    data: { access, access_tier: cleanTier || null, access_until: accessUntil, access_note: cleanNote || null },
    include: MEMBER_DATA,
  });
  return oneShape(updated);
}

// "Don't count" and "Count again": the owner's test accounts are left out of the checkout numbers
export async function setTest(id, { isTest } = {}) {
  if (typeof isTest !== "boolean") throw new AuthError("isTest must be true or false.");
  const user = await findMember(id);
  await prisma.siteUser.update({ where: { id: user.id }, data: { is_test: isTest } });
  return { id: user.id, isTest };
}

// ----- Payments made outside Patreon, recorded by an admin -----

const paymentShape = (p) => ({
  id: p.id,
  amountMinor: p.amount_minor,
  currency: p.currency,
  paidOn: p.paid_on.toISOString().slice(0, 10),
  note: p.note,
  addedBy: p.added_by,
  createdAt: p.created_at,
});

// Totals per currency: different currencies are never added together
export async function listPayments(id) {
  const user = await findMember(id);
  const [payments, sums] = await Promise.all([
    prisma.manualPayment.findMany({ where: { site_user_id: user.id }, orderBy: [{ paid_on: "desc" }, { id: "desc" }] }),
    prisma.manualPayment.groupBy({ by: ["currency"], where: { site_user_id: user.id }, _sum: { amount_minor: true } }),
  ]);
  return {
    payments: payments.map(paymentShape),
    totals: sums
      .map((s) => ({ currency: s.currency, amountMinor: s._sum.amount_minor || 0 }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
  };
}

// paidOn is a calendar date "YYYY-MM-DD"; a day of slack allows for the admin's time zone being ahead of UTC
function parsePaidOn(value) {
  const text = String(value || "");
  const date = new Date(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    throw new AuthError("Choose the date the payment was made.");
  }
  if (date.getTime() > Date.now() + 86400_000) throw new AuthError("The payment date cannot be in the future.");
  if (date.getUTCFullYear() < 2000) throw new AuthError("The payment date is too far in the past.");
  return date;
}

export async function addPayment(id, { amount, currency, paidOn, note } = {}, addedBy = null) {
  const code = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (!isCurrency(code)) throw new AuthError("Choose a valid currency.");
  let amountMinor;
  try {
    amountMinor = toMinorUnits(amount, code);
  } catch (err) {
    throw new AuthError(err.message);
  }
  const paidDate = parsePaidOn(paidOn);
  const cleanNote = typeof note === "string" ? note.trim() : "";
  if (cleanNote.length > NOTE_MAX) throw new AuthError(`The note can be at most ${NOTE_MAX} characters.`);

  const user = await findMember(id);
  await prisma.manualPayment.create({
    data: {
      site_user_id: user.id,
      amount_minor: amountMinor,
      currency: code,
      paid_on: paidDate,
      note: cleanNote || null,
      added_by: addedBy?.slice(0, 254) || null,
    },
  });
  return listPayments(user.id);
}

// Only removes a payment that belongs to this member
export async function deletePayment(id, paymentId) {
  const user = await findMember(id);
  const { count } = await prisma.manualPayment.deleteMany({
    where: { id: parseInt(paymentId) || 0, site_user_id: user.id },
  });
  if (!count) throw new AuthError("Payment not found", 404);
  return listPayments(user.id);
}

// Dashboard numbers, counted in the database. Patreon figures are only as fresh as each account's last check.
export async function memberStats() {
  const now = new Date();
  const activeLink = { is_active_patron: true };
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
  const windowStart = new Date(Date.parse(now.toISOString().slice(0, 10)) - 29 * DAY_MS);
  const team = await teamEmails();
  const proFrom = (source) => prisma.siteUser.count({ where: { AND: [accessWhere("pro", now, team), sourceWhere("pro", source, now, team)] } });
  const [accounts, confirmed, pro, adFree, manual, blocked, google, email, connected, active, pledge, tiers, addedThisWeek, emails, signups, proManual, proPatreon, proPolar, proTeam] = await Promise.all([
    prisma.siteUser.count(),
    prisma.siteUser.count({ where: { email_verified_at: { not: null } } }),
    prisma.siteUser.count({ where: proWhere(now, team) }),
    prisma.siteUser.count({ where: adFreeWhere(now, team) }),
    prisma.siteUser.count({ where: { AND: [manualActive(now), notAdFreeTier("access_tier")] } }),
    prisma.siteUser.count({ where: FILTERS.blocked() }),
    prisma.siteUser.count({ where: { google_id: { not: null } } }),
    prisma.siteUser.count({ where: { password: { not: null } } }),
    prisma.patreonLink.count(),
    prisma.patreonLink.count({ where: activeLink }),
    prisma.patreonLink.aggregate({ where: activeLink, _sum: { pledge_amount_cents: true } }),
    prisma.patreonLink.groupBy({
      by: ["membership_tier"],
      where: activeLink,
      _count: { _all: true },
      _sum: { pledge_amount_cents: true },
    }),
    prisma.siteUser.count({ where: { created_at: { gte: weekAgo } } }),
    prisma.siteUser.count({ where: emailsWhere("yes") }),
    countsByDay("SiteUser", windowStart),
    proFrom("manual"),
    proFrom("patreon"),
    proFrom("polar"),
    proFrom("team"),
  ]);
  return {
    accounts: { total: accounts, confirmed, pro, adFree, free: accounts - pro - adFree, manualPro: manual, blocked },
    signInMethods: { email, google, patreon: connected },
    patreon: {
      connected,
      activePatrons: active,
      estMonthlyCents: pledge._sum.pledge_amount_cents || 0,
      tiers: tiers
        .map((t) => ({ name: t.membership_tier, count: t._count._all, pledgeCents: t._sum.pledge_amount_cents || 0 }))
        .sort((a, b) => b.count - a.count),
    },
    people: {
      total: accounts,
      addedThisWeek,
      signupsByDay: fillDownloadDays(signups, now, 30, { clipToFirst: false }),
      pro,
      adFree,
      free: accounts - pro - adFree - blocked,
      blocked,
      proBySource: { manual: proManual, patreon: proPatreon, polar: proPolar, team: proTeam },
      emails,
    },
  };
}

// The homepage numbers: three plain integers, nothing about any person.
export async function publicStats() {
  const [newMembers, newPaidMembers, downloads] = await Promise.all([
    prisma.siteUser.count({ where: { created_at: { gte: NUMBERS_SINCE } } }),
    prisma.siteUser.count({ where: newPaidWhere() }),
    prisma.asset.aggregate({ _sum: { download_count: true } }),
  ]);
  return { newMembers, newPaidMembers, modelDownloads: downloads._sum.download_count || 0 };
}
