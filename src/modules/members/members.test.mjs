import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import membersRouter from "../../routes/api/members.route.mjs";
import siteStatsRouter from "../../routes/api/site-stats.route.mjs";
import { NUMBERS_SINCE, membersByEmail, newPaidWhere } from "./members.service.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { createSession, ADMIN_COOKIE } from "../../utils/session.mjs";
import { accessOf, isPro, proStatus } from "../pro/pro.service.mjs";
import { countsByDay } from "../asset/downloadDays.mjs";

// Uses the local dev database: throwaway accounts tagged with this run's stamp, removed at the end
const stamp = Date.now();
const mail = (n) => `mb-test-${stamp}-${n}@example.test`;
const TIER = `Tier ${stamp}`;
const fakeReq = { ip: "1.1.1.1", get: () => "test" };
const DAY = 86400_000;

const admin = await prisma.user.create({ data: { email: mail("admin"), password: "x", full_access: true } });
const { token: adminToken } = await createSession({ kind: "admin", adminId: admin.id, ttlMs: 60_000 }, fakeReq);
const adminCookie = `${ADMIN_COOKIE}=${adminToken}`;

const plain = await prisma.siteUser.create({ data: { email: mail("plain"), password: "hash", email_verified_at: new Date() } });
const googler = await prisma.siteUser.create({ data: { email: mail("google"), google_id: `g-${stamp}` } });
const patron = await prisma.siteUser.create({
  data: {
    email: mail("patron"),
    name: "Pat Ron",
    patreon_link: {
      create: {
        patreon_id: `mb-${stamp}`,
        access_token_enc: "unused",
        refresh_token_enc: "unused",
        token_expires_at: new Date(Date.now() + DAY),
        is_active_patron: true,
        pledge_amount_cents: 700,
        membership_tier: TIER,
        last_verified_at: new Date(), // fresh, so no Patreon call is made
      },
    },
  },
});

const app = express();
app.use(express.json());
app.use("/api/members", membersRouter);
app.use("/api/site-stats", siteStatsRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/members`;

test.after(async () => {
  server.close();
  const ours = { site_user: { email: { startsWith: `mb-test-${stamp}-` } } };
  await prisma.manualPayment.deleteMany({ where: ours }); // payments protect their account, so they go first
  await prisma.polarSubscription.deleteMany({ where: ours }); // so do Polar subscriptions
  await prisma.siteUser.deleteMany({ where: { email: { startsWith: `mb-test-${stamp}-` } } });
  await prisma.user.delete({ where: { id: admin.id } });
  await prisma.adminLog.deleteMany({ where: { admin_name: mail("admin") } });
  await prisma.$disconnect();
});

const call = async (path, { method = "GET", body, cookie = adminCookie } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie && { Cookie: cookie }), ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const list = async (query) => (await call(`?search=${encodeURIComponent(`mb-test-${stamp}`)}&${query}`)).body.data;
const emailsOf = (data) => data.result.map((m) => m.email).sort();
const setAccess = (id, body) => call(`/${id}/access`, { method: "PATCH", body });

test("only an admin session gets in: no cookie, or a visitor's session, is refused", async () => {
  assert.equal((await call("", { cookie: null })).status, 401);
  const { token } = await createSession({ kind: "website", siteUserId: plain.id, ttlMs: 60_000 }, fakeReq);
  assert.equal((await call("", { cookie: `${ADMIN_COOKIE}=${token}` })).status, 401);
  const write = await call(`/${plain.id}/access`, { method: "PATCH", body: { access: "pro" }, cookie: `${ADMIN_COOKIE}=${token}` });
  assert.equal(write.status, 401);
  assert.equal(await isPro(plain.id), false, "the refused change did nothing");
});

test("the list shows every kind of account, how they sign in and where PRO comes from, and no secrets", async () => {
  const data = await list("filter=all");
  assert.deepEqual(emailsOf(data), [mail("google"), mail("patron"), mail("plain")]);
  const byEmail = Object.fromEntries(data.result.map((m) => [m.email, m]));
  assert.deepEqual(byEmail[mail("plain")].signInMethods, ["email"]);
  assert.deepEqual(byEmail[mail("google")].signInMethods, ["google"]);
  assert.deepEqual(byEmail[mail("patron")].signInMethods, ["patreon"]);
  assert.equal(byEmail[mail("patron")].proSource, "patreon");
  assert.equal(byEmail[mail("patron")].patreon.tier, TIER);
  assert.equal(byEmail[mail("plain")].isPro, false);
  const raw = JSON.stringify(data);
  assert.doesNotMatch(raw, /password|token_enc|"hash"/);
});

test("the page size can be large (View All) but not unlimited, and a page holds only its share", async () => {
  assert.equal((await list("limit=5000")).pagination.limit, 5000);
  assert.equal((await list("limit=999999")).pagination.limit, 10000);
  const second = await list("limit=2&page=2");
  assert.equal(second.result.length, 1);
  assert.equal(second.pagination.totalPages, 2);
});

test("filters: pro, free, patreon", async () => {
  assert.deepEqual(emailsOf(await list("filter=pro")), [mail("patron")]);
  assert.deepEqual(emailsOf(await list("filter=free")), [mail("google"), mail("plain")]);
  assert.deepEqual(emailsOf(await list("filter=patreon")), [mail("patron")]);
});

test("the list shows who agreed to emails, and the emails filter keeps only them", async () => {
  assert.deepEqual(emailsOf(await list("filter=emails")), []);
  const when = new Date();
  await prisma.siteUser.update({ where: { id: plain.id }, data: { marketing_opt_in: true, marketing_opt_in_at: when } });
  const data = await list("filter=emails");
  assert.deepEqual(emailsOf(data), [mail("plain")]);
  assert.equal(data.result[0].marketingOptIn, true);
  assert.equal(new Date(data.result[0].marketingOptInAt).getTime(), when.getTime());
  const detail = (await call(`/${googler.id}`)).body.data;
  assert.equal(detail.marketingOptIn, false);
  assert.equal(detail.marketingOptInAt, null);
  await prisma.siteUser.update({ where: { id: plain.id }, data: { marketing_opt_in: false, marketing_opt_in_at: null } });
});

test("manual PRO makes an email or Google account PRO, shows on the website, and ends on its end date", async () => {
  const set = await setAccess(googler.id, { access: "pro", tier: " Sponsor ", note: "  Paid via WhatsApp  " });
  assert.equal(set.status, 200);
  assert.equal(set.body.data.proSource, "manual");
  assert.equal(set.body.data.accessTier, "Sponsor");
  assert.equal(set.body.data.accessNote, "Paid via WhatsApp");
  assert.equal(await isPro(googler.id, { refresh: true }), true);
  assert.equal((await proStatus(googler.id)).isPro, true);
  assert.deepEqual(emailsOf(await list("filter=manual")), [mail("google")]);

  const until = new Date(Date.now() + 30 * DAY).toISOString();
  const dated = await setAccess(googler.id, { access: "pro", until });
  assert.equal(dated.body.data.accessUntil, until);
  assert.equal((await proStatus(googler.id)).proUntil.toISOString(), until);

  // An end date that has passed: back to free, and the admin sees it expired
  await prisma.siteUser.update({ where: { id: googler.id }, data: { access_until: new Date(Date.now() - 1000) } });
  assert.equal(await isPro(googler.id), false);
  const member = (await call(`/${googler.id}`)).body.data;
  assert.equal(member.manualExpired, true);
  assert.equal(member.isPro, false);

  const back = await setAccess(googler.id, { access: "normal", tier: "Sponsor" });
  assert.equal(back.body.data.accessTier, null, "the tier only belongs to manual PRO");
  assert.equal(await isPro(googler.id), false);
});

test("blocked beats an active Patreon pledge, survives a Patreon re-check, and normal gives it back", async () => {
  await setAccess(patron.id, { access: "blocked" });
  assert.equal(await isPro(patron.id, { refresh: true }), false);
  const status = await proStatus(patron.id);
  assert.equal(status.isPro, false);
  assert.equal(status.proSource, "blocked");
  assert.equal(status.membershipTier, null);
  assert.deepEqual(emailsOf(await list("filter=blocked")), [mail("patron")]);
  assert.deepEqual(emailsOf(await list("filter=pro")), []);

  // Patreon still says active (as a re-check would): still blocked
  await prisma.patreonLink.update({ where: { patreon_id: `mb-${stamp}` }, data: { is_active_patron: true } });
  assert.equal(await isPro(patron.id), false);

  await setAccess(patron.id, { access: "normal" });
  assert.equal(await isPro(patron.id), true);
});

test("Early Access members are ad-free but not PRO: downloads, website status and the admin filters agree", async () => {
  // By hand
  await setAccess(plain.id, { access: "pro", tier: "Early Access" });
  assert.equal(await isPro(plain.id, { refresh: true }), false, "no PRO model downloads");
  const manual = await proStatus(plain.id);
  assert.equal(manual.isPro, false);
  assert.equal(manual.adFree, true);

  // From Patreon (fresh status, so no Patreon call)
  await prisma.patreonLink.update({ where: { patreon_id: `mb-${stamp}` }, data: { membership_tier: "early access" } });
  assert.equal(await isPro(patron.id, { refresh: true }), false);
  const viaPatreon = await proStatus(patron.id);
  assert.equal(viaPatreon.adFree, true);
  assert.equal(viaPatreon.membershipTier, "early access");

  assert.deepEqual(emailsOf(await list("filter=adfree")), [mail("patron"), mail("plain")]);
  assert.deepEqual(emailsOf(await list("filter=pro")), []);
  assert.deepEqual(emailsOf(await list("filter=free")), [mail("google")]);
  const member = (await call(`/${plain.id}`)).body.data;
  assert.equal(member.adFree, true);
  assert.equal(member.isPro, false);

  // Moving up a tier gives PRO back
  await setAccess(plain.id, { access: "pro", tier: "Sketch shaper-Pro" });
  assert.equal(await isPro(plain.id), true);
  await prisma.patreonLink.update({ where: { patreon_id: `mb-${stamp}` }, data: { membership_tier: TIER } });
  assert.equal(await isPro(patron.id), true);
  await setAccess(plain.id, { access: "normal" });
});

test("bad input is refused with a clear message", async () => {
  assert.equal((await setAccess(plain.id, { access: "admin" })).status, 400);
  assert.equal((await setAccess(plain.id, { access: "pro", until: "not a date" })).status, 400);
  assert.equal((await setAccess(plain.id, { access: "pro", until: new Date(Date.now() - DAY).toISOString() })).status, 400);
  assert.equal((await setAccess(plain.id, { access: "pro", note: "x".repeat(256) })).status, 400);
  assert.equal((await setAccess(plain.id, { access: "pro", tier: "x".repeat(101) })).status, 400);
  assert.equal((await setAccess(999999999, { access: "pro" })).status, 404);
  assert.equal((await call("/999999999")).status, 404);
  assert.equal(await isPro(plain.id), false, "nothing changed");
});

test("dashboard numbers come from the database and use the real tier names", async () => {
  const stats = (await call("/stats")).body.data;
  const tier = stats.patreon.tiers.find((t) => t.name === TIER);
  assert.equal(tier.count, 1);
  assert.equal(tier.pledgeCents, 700);
  assert.ok(stats.accounts.total >= 3);
  assert.ok(stats.patreon.activePatrons >= 1);
  assert.equal(stats.accounts.free, stats.accounts.total - stats.accounts.pro - stats.accounts.adFree);
});

test("the PRO rule itself", () => {
  const now = new Date();
  const later = new Date(now.getTime() + DAY);
  const earlier = new Date(now.getTime() - DAY);
  const active = { is_active_patron: true };
  const pro = (proSource) => ({ isPro: true, adFree: true, proSource });
  const adFreeOnly = (proSource) => ({ isPro: false, adFree: true, proSource });
  const nothing = (proSource) => ({ isPro: false, adFree: false, proSource });
  assert.deepEqual(accessOf({ access: "normal" }, null, now), nothing(null));
  assert.deepEqual(accessOf({ access: "normal" }, active, now), pro("patreon"));
  assert.deepEqual(accessOf({ access: "pro" }, null, now), pro("manual"));
  assert.deepEqual(accessOf({ access: "pro", access_until: later }, null, now), pro("manual"));
  assert.deepEqual(accessOf({ access: "pro", access_until: earlier }, null, now), nothing(null));
  assert.deepEqual(accessOf({ access: "pro", access_until: earlier }, active, now), pro("patreon"));
  assert.deepEqual(accessOf({ access: "blocked" }, active, now), nothing("blocked"));
});

test("Early Access only removes ads: by hand or from Patreon, whatever the spelling; other tiers stay PRO", () => {
  const now = new Date();
  const early = { is_active_patron: true, membership_tier: " early ACCESS " };
  assert.deepEqual(accessOf({ access: "pro", access_tier: "Early Access" }, null, now), { isPro: false, adFree: true, proSource: "manual" });
  assert.deepEqual(accessOf({ access: "normal" }, early, now), { isPro: false, adFree: true, proSource: "patreon" });
  for (const tier of ["Sketch shaper-Pro", "Sponsor", null]) {
    assert.equal(accessOf({ access: "pro", access_tier: tier }, null, now).isPro, true, `manual ${tier}`);
    assert.equal(accessOf({ access: "normal" }, { is_active_patron: true, membership_tier: tier }, now).isPro, true, `patron ${tier}`);
  }
  // Early Access set by hand does not hide a PRO pledge on Patreon
  const proPledge = { is_active_patron: true, membership_tier: "Sponsor" };
  assert.deepEqual(accessOf({ access: "pro", access_tier: "Early Access" }, proPledge, now), { isPro: true, adFree: true, proSource: "patreon" });
  assert.deepEqual(accessOf({ access: "blocked", access_tier: "Early Access" }, early, now), { isPro: false, adFree: false, proSource: "blocked" });
});

// ----- Payments made outside Patreon -----

const pay = (id, body) => call(`/${id}/payments`, { method: "POST", body });
const today = new Date().toISOString().slice(0, 10);

test("payments: recorded in any currency, newest first, totals per currency never mixed", async () => {
  const a = await pay(plain.id, { amount: "10", currency: "usd", paidOn: "2026-09-17", note: " WhatsApp " });
  assert.equal(a.status, 200);
  await pay(plain.id, { amount: "10.50", currency: "USD", paidOn: "2026-10-17" });
  const c = await pay(plain.id, { amount: "1,250", currency: "BDT", paidOn: today });
  const { payments, totals } = c.body.data;
  assert.deepEqual(payments.map((p) => [p.paidOn, p.amountMinor, p.currency]), [
    [today, 125000, "BDT"],
    ["2026-10-17", 1050, "USD"],
    ["2026-09-17", 1000, "USD"],
  ]);
  assert.equal(payments[2].note, "WhatsApp");
  assert.equal(payments[2].addedBy, mail("admin"), "who entered it");
  assert.deepEqual(totals, [
    { currency: "BDT", amountMinor: 125000 },
    { currency: "USD", amountMinor: 2050 },
  ]);
  assert.deepEqual((await call(`/${plain.id}/payments`)).body.data.totals, totals, "the same when read back");
});

test("payments: a payment changes nothing about PRO access", async () => {
  assert.equal(await isPro(plain.id), false);
  assert.equal((await call(`/${plain.id}`)).body.data.access, "normal");
});

test("payments: wrong input is refused with a message the admin can act on", async () => {
  const refused = async (body, pattern) => {
    const res = await pay(plain.id, { amount: "10", currency: "USD", paidOn: today, ...body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.body.message, pattern);
  };
  await refused({ currency: "XYZ" }, /valid currency/);
  await refused({ currency: "" }, /valid currency/);
  await refused({ amount: "10.555" }, /at most 2 decimals/);
  await refused({ amount: "500.5", currency: "JPY" }, /no decimals/);
  await refused({ amount: "0" }, /more than 0/);
  await refused({ amount: "ten" }, /as a number/);
  await refused({ paidOn: "2026-02-30" }, /date/);
  await refused({ paidOn: "" }, /date/);
  await refused({ paidOn: "2999-01-01" }, /future/);
  await refused({ note: "x".repeat(256) }, /at most 255/);
  assert.equal((await pay(999999999, { amount: "10", currency: "USD", paidOn: today })).status, 404);
});

test("payments: delete removes only that member's payment, and only admins can touch payments", async () => {
  const before = (await call(`/${plain.id}/payments`)).body.data.payments;
  const target = before.find((p) => p.currency === "BDT");

  // Someone else's id in the URL does not reach this payment
  assert.equal((await call(`/${googler.id}/payments/${target.id}`, { method: "DELETE" })).status, 404);
  // Visitors and signed-out callers are refused
  const { token } = await createSession({ kind: "website", siteUserId: plain.id, ttlMs: 60_000 }, fakeReq);
  const visitor = `${ADMIN_COOKIE}=${token}`;
  assert.equal((await call(`/${plain.id}/payments`, { cookie: visitor })).status, 401);
  assert.equal((await call(`/${plain.id}/payments`, { method: "POST", cookie: null, body: { amount: "1", currency: "USD", paidOn: today } })).status, 401);
  assert.equal((await call(`/${plain.id}/payments/${target.id}`, { method: "DELETE", cookie: visitor })).status, 401);

  const res = await call(`/${plain.id}/payments/${target.id}`, { method: "DELETE" });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.payments.length, before.length - 1);
  assert.deepEqual(res.body.data.totals, [{ currency: "USD", amountMinor: 2050 }]);
  assert.equal((await call(`/${plain.id}/payments/${target.id}`, { method: "DELETE" })).status, 404, "already gone");
});

test("payments: an account with payments cannot be deleted, so money records never vanish by accident", async () => {
  assert.ok((await prisma.manualPayment.count({ where: { site_user_id: plain.id } })) > 0);
  await assert.rejects(prisma.siteUser.delete({ where: { id: plain.id } }));
  assert.ok(await prisma.siteUser.findUnique({ where: { id: plain.id } }), "account still there");
});

// ----- People page filters: access tabs, source and emails pickers -----
// These accounts are made on first use so the tests above keep seeing only their own three.

let extras;
const extraMembers = async () => {
  extras ??= (async () => {
    const link = (n, extra) => ({
      create: {
        patreon_id: `mb-${stamp}-${n}`,
        access_token_enc: "unused",
        refresh_token_enc: "unused",
        token_expires_at: new Date(Date.now() + DAY),
        last_verified_at: new Date(),
        ...extra,
      },
    });
    const make = (n, data) => prisma.siteUser.create({ data: { email: mail(n), ...data } });
    return {
      manualPatron: await make("manual-patron", { access: "pro", patreon_link: link("mp", { is_active_patron: true, membership_tier: TIER }) }),
      lapsed: await make("lapsed", { patreon_link: link("lapsed", { is_active_patron: false, membership_tier: TIER }) }),
      adFreeHand: await make("adfree-hand", { access: "pro", access_tier: "Early Access" }),
      blockedOne: await make("blocked", { access: "blocked" }),
    };
  })();
  return extras;
};

test("access tabs: free leaves out blocked, blocked lists only blocked", async () => {
  const { blockedOne, lapsed } = await extraMembers();
  const free = emailsOf(await list("access=free"));
  assert.ok(!free.includes(blockedOne.email));
  assert.ok(free.includes(lapsed.email));
  assert.deepEqual(emailsOf(await list("access=blocked")), [blockedOne.email]);
});

test("source on PRO follows where access comes from", async () => {
  const { manualPatron } = await extraMembers();
  const manual = emailsOf(await list("access=pro&source=manual"));
  assert.ok(manual.includes(manualPatron.email));
  assert.ok(!manual.includes(patron.email));
  const fromPatreon = emailsOf(await list("access=pro&source=patreon"));
  assert.ok(fromPatreon.includes(patron.email));
  assert.ok(!fromPatreon.includes(manualPatron.email), "PRO by hand counts once, under by hand");
  assert.deepEqual(emailsOf(await list("access=pro&source=polar")), []);
});

test("source on Free means has the connection, so lapsed patrons are found", async () => {
  const { lapsed } = await extraMembers();
  assert.ok(emailsOf(await list("access=free&source=patreon")).includes(lapsed.email));
});

test("source on Ad-free: set by hand", async () => {
  const { adFreeHand } = await extraMembers();
  assert.deepEqual(emailsOf(await list("access=adfree&source=manual")), [adFreeHand.email]);
  assert.deepEqual(emailsOf(await list("access=adfree&source=patreon")), []);
});

test("emails picker combines with the tab", async () => {
  await prisma.siteUser.update({ where: { id: plain.id }, data: { marketing_opt_in: true } });
  assert.deepEqual(emailsOf(await list("access=free&emails=yes")), [mail("plain")]);
  assert.ok(!emailsOf(await list("access=free&emails=no")).includes(mail("plain")));
  await prisma.siteUser.update({ where: { id: plain.id }, data: { marketing_opt_in: false } });
});

test("search treats % and _ as plain characters", async () => {
  // Called directly: `list` adds the stamp search itself
  const found = async (search) => emailsOf((await call(`?limit=100&search=${encodeURIComponent(search)}`)).body.data).filter((e) => e.startsWith(`mb-test-${stamp}-`));
  assert.deepEqual(await found("%"), []);
  assert.deepEqual(await found("mb_test"), []);
});

// ----- Studio teams -----

let teams;
const teamMembers = () =>
  (teams ??= (async () => {
    const make = (n, data) => prisma.siteUser.create({ data: { email: mail(`team-${n}`), email_verified_at: new Date(), ...data } });
    const studio = (n, extra) => make(n, { name: "Stu Owner", access: "pro", access_tier: "Studio", ...extra });
    const list = (owner, people) => prisma.teamMember.createMany({ data: people.map((p) => ({ owner_id: owner.id, email: p.email })) });
    const set = {
      owner: await studio("owner"),
      mate: await make("mate"),
      waiting: await make("waiting", { email_verified_at: null }),
      blocked: await make("blocked", { access: "blocked" }),
      early: await make("early", { access: "pro", access_tier: "Early Access" }),
      endedOwner: await studio("ended-owner", { access_until: new Date(Date.now() - 1000) }),
      endedMate: await make("ended-mate"),
    };
    await list(set.owner, [set.mate, set.waiting, set.blocked, set.early]);
    await list(set.endedOwner, [set.endedMate]);
    return set;
  })());

test("list and detail say who owns a team and who has PRO through one", async () => {
  const t = await teamMembers();
  const listed = Object.fromEntries((await list("limit=100")).result.map((m) => [m.email, m]));
  const listedEmails = [t.mate, t.waiting, t.blocked, t.early].map((u) => u.email);
  const inTeam = { role: "member", ownerId: t.owner.id, ownerName: "Stu Owner", ownerEmail: t.owner.email };
  const expected = [
    [t.owner, "manual", true, { role: "owner", members: listedEmails }],
    [t.mate, "team", true, inTeam],
    [t.early, "team", true, inTeam],
    [t.waiting, null, false, null],
    [t.blocked, "blocked", false, null],
    [t.endedOwner, null, false, null],
    [t.endedMate, null, false, null],
  ];
  const byEmail = await membersByEmail(expected.map(([u]) => u.email));
  for (const [user, source, has, team] of expected) {
    const detail = (await call(`/${user.id}`)).body.data;
    for (const m of [listed[user.email], detail, byEmail.get(user.email)]) {
      assert.deepEqual([m.proSource, m.isPro, m.adFree, m.team], [source, has, has, team], user.email);
    }
  }
  const saved = (await setAccess(t.mate.id, { access: "normal", note: "teammate" })).body.data;
  assert.deepEqual([saved.proSource, saved.isPro, saved.team], ["team", true, inTeam]);
});

test("a teammate is in PRO, not in Free or Ad-free, and not counted as paid", async () => {
  const t = await teamMembers();
  const tab = async (access) => emailsOf(await list(`access=${access}&limit=100`));
  const [pro, free, adFree] = [await tab("pro"), await tab("free"), await tab("adfree")];
  for (const u of [t.mate, t.early]) assert.deepEqual([pro, free, adFree].map((l) => l.includes(u.email)), [true, false, false], u.email);
  for (const u of [t.waiting, t.endedMate]) assert.deepEqual([pro, free, adFree].map((l) => l.includes(u.email)), [false, true, false], u.email);
  assert.ok(!pro.includes(t.blocked.email) && !free.includes(t.blocked.email));
  assert.ok(emailsOf(await list("filter=pro&limit=100")).includes(t.mate.email));
  assert.ok(!emailsOf(await list("filter=free&limit=100")).includes(t.mate.email));
  assert.equal(await prisma.siteUser.count({ where: { AND: [newPaidWhere(), { id: { in: [t.mate.id, t.early.id] } }] } }), 0);
});

test("source Studio team: access from a team on PRO, listed in a team on other tabs", async () => {
  const t = await teamMembers();
  const source = async (access, name) => emailsOf(await list(`access=${access}&source=${name}&limit=100`));
  const emails = (...users) => users.map((u) => u.email).sort();
  assert.deepEqual(await source("pro", "team"), emails(t.mate, t.early));
  assert.deepEqual(await source("all", "team"), emails(t.mate, t.waiting, t.blocked, t.early));
  assert.deepEqual(await source("free", "team"), emails(t.waiting));
  for (const other of ["manual", "patreon", "polar"]) assert.ok(!(await source("pro", other)).includes(t.mate.email), other);
});

test("people numbers add up and match the lists", async () => {
  await extraMembers();
  await teamMembers();
  const { people } = (await call("/stats")).body.data;
  assert.equal(people.pro + people.adFree + people.free + people.blocked, people.total);
  assert.ok(people.proBySource.team >= 2, "this run's teammates");
  // The whole table, not just this run's accounts, so the stamp search is not used. Other test files add accounts
  // at the same time, so compare only when the numbers did not change while the lists were read.
  const total = async (query) => (await call(`?${query}`)).body.data.pagination.total;
  const sources = ["manual", "patreon", "polar", "team"];
  let snapshot;
  for (let tries = 0; tries < 60; tries++) {
    if (tries) await new Promise((resolve) => setTimeout(resolve, 100));
    const before = (await call("/stats")).body.data.people;
    const lists = { free: await total("access=free") };
    for (const source of sources) lists[source] = await total(`access=pro&source=${source}`);
    const after = (await call("/stats")).body.data.people;
    if (JSON.stringify(before) === JSON.stringify(after)) {
      snapshot = { people: after, lists };
      break;
    }
  }
  assert.ok(snapshot, "the members table kept changing");
  // Checked here: the counts are separate queries, so a changing table can leave one answer out of step
  const { manual, patreon, polar, team } = snapshot.people.proBySource;
  assert.equal(manual + patreon + polar + team, snapshot.people.pro);
  for (const source of sources) assert.equal(snapshot.people.proBySource[source], snapshot.lists[source], source);
  assert.equal(snapshot.people.free, snapshot.lists.free);
  assert.equal(people.signupsByDay.length, 30);
  assert.ok(people.signupsByDay.every((d) => typeof d.count === "number"));
  assert.equal(people.signupsByDay.at(-1).day, new Date().toISOString().slice(0, 10));
  assert.ok(people.addedThisWeek >= 5, "this run's accounts");
});

test("daily sign-up counts come back as plain numbers", async () => {
  const rows = await countsByDay("SiteUser", new Date(Date.now() - 2 * DAY));
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.day instanceof Date && typeof r.count === "number"));
  await assert.rejects(countsByDay("User; DROP TABLE x", new Date()));
});

test("site stats are public and give only three whole numbers", async () => {
  const res = await fetch(`${base.replace("/members", "/site-stats")}`); // no cookie
  assert.equal(res.status, 200);
  const { data } = await res.json();
  assert.deepEqual(Object.keys(data).sort(), ["modelDownloads", "newMembers", "newPaidMembers"]);
  assert.ok(Object.values(data).every((n) => Number.isInteger(n) && n >= 0));
});

// Other test files add accounts at the same time, so before/after totals would be unreliable:
// the paid filter (the one the endpoint counts with) is checked on this run's own accounts only.
test("new paid members: first Polar payment since the start day, once each, kept after cancelling", async () => {
  const before = new Date(NUMBERS_SINCE.getTime() - DAY);
  const sub = (n, status, created_at = NUMBERS_SINCE) => ({
    polar_subscription_id: `mb-${stamp}-${n}`, polar_customer_id: "unused", plan: "pro", period: "monthly", status, last_event_at: created_at, created_at,
  });
  const make = (n, subs, data) => prisma.siteUser.create({ data: { email: mail(`paid-${n}`), polar_subscriptions: { create: subs }, ...data } });
  await make("new", [sub("p1", "active")]);
  await make("twice", [sub("p2", "canceled"), sub("p3", "active")]);
  await make("cancelled", [sub("p4", "canceled")]);
  await make("old", [sub("p5", "active", before)]);
  await make("returning", [sub("p6", "canceled", before), sub("p7", "active")]);
  await make("unfinished", [sub("p8", "incomplete")]);
  await make("trial", [sub("p9", "trialing")]);
  await make("hand", [], { access: "pro" });
  const paid = await prisma.siteUser.findMany({
    where: { AND: [newPaidWhere(), { email: { startsWith: `mb-test-${stamp}-paid-` } }] },
    select: { email: true },
  });
  assert.deepEqual(paid.map((u) => u.email).sort(), [mail("paid-cancelled"), mail("paid-new"), mail("paid-twice")]);
});
