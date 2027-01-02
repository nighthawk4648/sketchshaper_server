import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import bcrypt from "bcrypt";
import { prisma } from "../../db/prisma.mjs";
import authRouter from "../../routes/api/auth.route.mjs";
import authService from "./auth.service.mjs";
import { resendOptOuts } from "./optOutResend.mjs";
import { signInWithGoogle } from "../google/google.service.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { requireAdminForWrites } from "../../middlewares/auth/requireAdminForWrites.mjs";
import { isTrustedSiteOrigin } from "../../middlewares/auth/trustedOrigin.mjs";
import { config } from "../../config/config.mjs";
import { devOutbox } from "../../utils/mailer.mjs";
import { rateLimiter } from "../../utils/rateLimit.mjs";
import { createSession } from "../../utils/session.mjs";

// Runs against the local dev database; every user created here is removed at the end
const stamp = Date.now();
const mail = (n) => `auth-test-${stamp}-${n}@example.test`;
const PASSWORD = "a long enough password";
const fakeReq = { ip: "1.1.1.1", get: () => "test" };

const app = express();
app.use(express.json());
app.use("/api/auth", authRouter);
app.post("/api/admin-thing", requireAdminForWrites, (req, res) => res.json({ ok: true }));
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;
console.error = () => {}; // expected errors (401s etc.) would only add noise

test.after(async () => {
  server.close();
  await prisma.siteUser.deleteMany({ where: { email: { startsWith: `auth-test-${stamp}-` } } });
  await prisma.$disconnect();
});

// These two answer before their work is done; `post` waits for that work, so a test can read the mail
const working = [];
for (const name of ["forgotPassword", "resendVerification"]) {
  const real = authService[name].bind(authService);
  authService[name] = (email) => {
    const work = real(email);
    working.push(work.catch(() => {}));
    return work;
  };
}
const post = async (path, body, headers = {}) => {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  await Promise.all(working.splice(0));
  return res;
};
const cookieOf = (res) => res.headers.getSetCookie().find((c) => c.startsWith("ss_site="));
const tokenFromLastMail = (to) => {
  const m = [...devOutbox].reverse().find((x) => x.to === to && x.text.includes("token="));
  return m?.text.match(/token=([\w-]+)/)?.[1];
};
const mailsTo = (to) => devOutbox.filter((x) => x.to === to);
const welcomesTo = (to) => mailsTo(to).filter((x) => x.subject === "Welcome to Sketch shaper");
// A Google account with an address of its own, connected by whoever is signed in to `userId`
const googleOf = (n) => ({ googleId: `auth-test-${stamp}-${n}`, email: mail(`google-${n}`), name: "G", emailVerified: true });
const attachGoogle = (profile, userId) => signInWithGoogle({ profile, currentUserId: userId });
const opens = async (profile) => (await signInWithGoogle({ profile })).id;

test("register stores a hashed password, sends a confirmation mail and signs nobody in", async () => {
  const email = mail("a");
  const res = await post("/auth/register", { email, password: PASSWORD, name: "Ada" });
  assert.equal(res.status, 200);
  assert.equal(cookieOf(res), undefined);
  const user = await prisma.siteUser.findUnique({ where: { email } });
  assert.ok(user.password.startsWith("$2"), "bcrypt hash");
  assert.notEqual(user.password, PASSWORD);
  assert.equal(user.email_verified_at, null);
  assert.equal(mailsTo(email)[0].subject, "Confirm your email address");
});

test("bad input is rejected: email, short password, over-long password", async () => {
  assert.equal((await post("/auth/register", { email: "nope", password: PASSWORD })).status, 400);
  assert.equal((await post("/auth/register", { email: mail("x"), password: "short" })).status, 400);
  assert.equal((await post("/auth/register", { email: mail("x"), password: "é".repeat(40) })).status, 400);
  assert.equal(await prisma.siteUser.count({ where: { email: mail("x") } }), 0);
});

test("login works before confirming, sets an HttpOnly cookie, and /me shows unconfirmed", async () => {
  const email = mail("a");
  const res = await post("/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200);
  const cookie = cookieOf(res);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  const me = await (await fetch(`${base}/auth/me`, { headers: { Cookie: cookie.split(";")[0] } })).json();
  assert.equal(me.data.user.email, email);
  assert.equal(me.data.user.emailVerified, false);
  assert.equal(me.data.user.password, undefined);
});

test("wrong password and unknown email give the same answer", async () => {
  const a = await post("/auth/login", { email: mail("a"), password: "wrong password" });
  const b = await post("/auth/login", { email: mail("nobody"), password: PASSWORD });
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.equal((await a.json()).message, (await b.json()).message);
  assert.equal(cookieOf(a), undefined);
});

test("/me with no cookie is a clean 'nobody'", async () => {
  const res = await fetch(`${base}/auth/me`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).data.user, null);
});

test("the confirmation link works once, signs in, and an older link stops working", async () => {
  const email = mail("a");
  const first = tokenFromLastMail(email);
  await post("/auth/register", { email, password: PASSWORD }); // unconfirmed: sends a fresh link
  const second = tokenFromLastMail(email);
  assert.notEqual(first, second);
  assert.equal((await post("/auth/verify-email", { token: first, password: PASSWORD })).status, 400);

  const res = await post("/auth/verify-email", { token: second, password: PASSWORD });
  assert.equal(res.status, 200);
  assert.ok(cookieOf(res));
  assert.equal((await res.json()).data.user.emailVerified, true);
  assert.equal((await post("/auth/verify-email", { token: second, password: PASSWORD })).status, 400);
  assert.equal((await post("/auth/verify-email", { token: "garbage", password: PASSWORD })).status, 400);
  assert.equal((await post("/auth/verify-email", {})).status, 400);
});

test("the confirmation link needs the password of the sign-up, and a wrong one does not use it up", async () => {
  const email = mail("needs-password");
  const ip = { "cf-connecting-ip": "10.9.9.11" };
  await post("/auth/register", { email, password: PASSWORD }, ip); // perhaps a stranger, with someone else's address
  const token = tokenFromLastMail(email);
  for (const password of [undefined, "", "not the password", { length: 99 }]) {
    const res = await post("/auth/verify-email", { token, password }, ip);
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /not the password/);
    assert.equal(cookieOf(res), undefined);
  }
  assert.equal((await prisma.siteUser.findUnique({ where: { email } })).email_verified_at, null);
  assert.equal((await post("/auth/verify-email", { token, password: PASSWORD }, ip)).status, 200);
});

test("an expired link is refused", async () => {
  const email = mail("b");
  await post("/auth/register", { email, password: PASSWORD });
  const token = tokenFromLastMail(email);
  await prisma.emailToken.updateMany({ where: { site_user: { email } }, data: { expires_at: new Date(Date.now() - 1000) } });
  assert.equal((await post("/auth/verify-email", { token, password: PASSWORD })).status, 400);
});

test("the confirmation link lives 10 minutes", async () => {
  const email = mail("ttl");
  const IP7 = { "cf-connecting-ip": "10.9.9.7" };
  await post("/auth/register", { email, password: PASSWORD }, IP7);
  const row = await prisma.emailToken.findFirst({ where: { site_user: { email }, type: "verify" } });
  const left = row.expires_at.getTime() - Date.now();
  assert.ok(left > 9 * 60_000 && left <= 10 * 60_000, `expires in ${left} ms`);

  // still inside the 10 minutes: accepted
  await prisma.emailToken.update({ where: { id: row.id }, data: { expires_at: new Date(Date.now() + 60_000) } });
  assert.equal((await post("/auth/verify-email", { token: tokenFromLastMail(email), password: PASSWORD }, IP7)).status, 200);

  // 10 minutes have passed: refused
  const late = mail("ttl-late");
  await post("/auth/register", { email: late, password: PASSWORD }, IP7);
  await prisma.emailToken.updateMany({ where: { site_user: { email: late } }, data: { expires_at: new Date(Date.now() - 1000) } });
  assert.equal((await post("/auth/verify-email", { token: tokenFromLastMail(late), password: PASSWORD }, IP7)).status, 400);
});

test("the welcome email is sent once, when the address is first confirmed", async () => {
  const email = mail("welcome");
  const IP8 = { "cf-connecting-ip": "10.9.9.8" };
  await post("/auth/register", { email, password: PASSWORD, name: "Wendy Welcome" }, IP8);
  assert.equal(welcomesTo(email).length, 0, "nothing before confirming");
  const token = tokenFromLastMail(email);
  assert.equal((await post("/auth/verify-email", { token, password: PASSWORD }, IP8)).status, 200);
  assert.equal(welcomesTo(email).length, 1);
  assert.match(welcomesTo(email)[0].text, /Welcome, Wendy!/);

  assert.equal((await post("/auth/verify-email", { token, password: PASSWORD }, IP8)).status, 400, "used link");
  await post("/auth/resend-verification", { email }, IP8);
  await post("/auth/forgot-password", { email }, IP8);
  await post("/auth/reset-password", { token: tokenFromLastMail(email), password: "welcome new password" }, IP8);
  assert.equal(welcomesTo(email).length, 1, "later confirmations and resets send no second welcome");
});

test("two confirmations at the same moment send one welcome", async () => {
  const { confirmEmail } = await import("./confirmEmail.mjs");
  const email = mail("welcome-race");
  const user = await prisma.siteUser.create({ data: { email, name: "Race" } });
  await Promise.all([confirmEmail(user.id), confirmEmail(user.id)]);
  assert.equal(welcomesTo(email).length, 1);
});

test("signing up with a confirmed email looks the same but tells the owner by email", async () => {
  const email = mail("a");
  const before = mailsTo(email).length;
  const res = await post("/auth/register", { email, password: "another password 1" });
  assert.equal(res.status, 200);
  assert.equal(mailsTo(email).length, before + 1);
  assert.equal(mailsTo(email).at(-1).subject, "You already have an account");
  // and the existing password is untouched
  assert.equal((await post("/auth/login", { email, password: PASSWORD })).status, 200);
});

test("password reset: unknown email looks the same, the link works once, old sessions end", async () => {
  const email = mail("a");
  const ghost = mail("ghost");
  const sent = devOutbox.length;
  assert.equal((await post("/auth/forgot-password", { email: ghost })).status, 200);
  assert.equal(devOutbox.length, sent, "no mail for an unknown email");

  const oldCookie = cookieOf(await post("/auth/login", { email, password: PASSWORD })).split(";")[0];
  assert.equal((await post("/auth/forgot-password", { email })).status, 200);
  const token = tokenFromLastMail(email);
  assert.equal(mailsTo(email).at(-1).subject, "Reset your password");

  assert.equal((await post("/auth/reset-password", { token, password: "short" })).status, 400);
  const NEW = "a brand new password";
  assert.equal((await post("/auth/reset-password", { token, password: NEW })).status, 200);
  assert.equal((await post("/auth/reset-password", { token, password: NEW })).status, 400, "single use");
  assert.equal(mailsTo(email).at(-1).subject, "Your password was changed");

  const me = await (await fetch(`${base}/auth/me`, { headers: { Cookie: oldCookie } })).json();
  assert.equal(me.data.user, null, "old session ended");
  assert.equal((await post("/auth/login", { email, password: PASSWORD })).status, 401);
  assert.equal((await post("/auth/login", { email, password: NEW })).status, 200);
});

test("a reset link also confirms the email", async () => {
  const email = mail("b");
  await post("/auth/forgot-password", { email });
  await post("/auth/reset-password", { token: tokenFromLastMail(email), password: PASSWORD });
  assert.ok((await prisma.siteUser.findUnique({ where: { email } })).email_verified_at);
  assert.equal(welcomesTo(email).length, 1, "confirming through a reset sends the welcome");
});

test("the answer never waits for the mail, so its time does not tell who has an account", async (t) => {
  const ip = { "Content-Type": "application/json", "cf-connecting-ip": "10.9.9.31" };
  for (const [name, path] of [["forgotPassword", "forgot-password"], ["resendVerification", "resend-verification"]]) {
    const work = t.mock.method(authService, name, () => new Promise(() => {})); // a mail that never gets sent
    const res = await fetch(`${base}/auth/${path}`, { method: "POST", headers: ip, body: JSON.stringify({ email: mail("a") }), signal: AbortSignal.timeout(3000) });
    assert.equal(res.status, 200, path);
    work.mock.mockImplementation(() => Promise.reject(new Error("mail is down"))); // and a failing one harms nothing
    assert.equal((await fetch(`${base}/auth/${path}`, { method: "POST", headers: ip, body: JSON.stringify({ email: mail("a") }) })).status, 200, path);
  }
});

test("resend sends a new link only for unconfirmed accounts", async () => {
  const unconfirmed = mail("c");
  await post("/auth/register", { email: unconfirmed, password: PASSWORD });
  const n = mailsTo(unconfirmed).length;
  assert.equal((await post("/auth/resend-verification", { email: unconfirmed })).status, 200);
  assert.equal(mailsTo(unconfirmed).length, n + 1);

  const confirmed = mail("a");
  const m = mailsTo(confirmed).length;
  assert.equal((await post("/auth/resend-verification", { email: confirmed })).status, 200);
  assert.equal(mailsTo(confirmed).length, m);
});

test("logout ends the session on the server", async () => {
  const cookie = cookieOf(await post("/auth/login", { email: mail("a"), password: "a brand new password" })).split(";")[0];
  assert.equal((await post("/auth/logout", {}, { Cookie: cookie })).status, 200);
  const me = await (await fetch(`${base}/auth/me`, { headers: { Cookie: cookie } })).json();
  assert.equal(me.data.user, null);
});

test("a visitor session can never open admin routes", async () => {
  const siteToken = cookieOf(await post("/auth/login", { email: mail("a"), password: "a brand new password" })).split(";")[0].split("=")[1];
  const res = await fetch(`${base}/admin-thing`, { method: "POST", headers: { Cookie: `ss_admin=${siteToken}; ss_site=${siteToken}` } });
  assert.equal(res.status, 401);
});

test("someone who signs up with a stranger's email first loses everything when the real owner signs up", async () => {
  const email = mail("victim");
  // the attacker goes first: account, a live session, and their own Google account attached
  assert.equal((await post("/auth/register", { email, password: "attackers password" }, { "cf-connecting-ip": "10.9.9.1" })).status, 200);
  const attackerCookie = cookieOf(await post("/auth/login", { email, password: "attackers password" })).split(";")[0];
  const squatted = await prisma.siteUser.findUnique({ where: { email } });
  const theirGoogle = googleOf("squatter");
  await attachGoogle(theirGoogle, squatted.id);

  // the real owner signs up with their own password and confirms
  assert.equal((await post("/auth/register", { email, password: "owners password", name: "Owner" }, { "cf-connecting-ip": "10.9.9.3" })).status, 200);
  assert.equal((await post("/auth/login", { email, password: "attackers password" })).status, 401, "attacker's password is gone");
  const me = await (await fetch(`${base}/auth/me`, { headers: { Cookie: attackerCookie } })).json();
  assert.equal(me.data.user, null, "attacker's session ended");
  assert.notEqual(await opens(theirGoogle), squatted.id, "attacker's Google account no longer opens it");

  const confirmed = await post("/auth/verify-email", { token: tokenFromLastMail(email), password: "owners password" });
  assert.equal((await confirmed.json()).data.user.name, "Owner");
  assert.equal((await post("/auth/login", { email, password: "owners password" })).status, 200);
});

test("a password reset on a never-confirmed account also drops a Google account attached before proof", async () => {
  const email = mail("reset-unconfirmed");
  // its own visitor address, so this file's earlier sign-ups do not use up the hourly limit
  assert.equal((await post("/auth/register", { email, password: PASSWORD }, { "cf-connecting-ip": "10.9.9.2" })).status, 200);
  const user = await prisma.siteUser.findUnique({ where: { email } });
  const theirGoogle = googleOf("reset-unconfirmed");
  await attachGoogle(theirGoogle, user.id);
  await post("/auth/forgot-password", { email }, { "cf-connecting-ip": "10.9.9.2" });
  assert.equal((await post("/auth/reset-password", { token: tokenFromLastMail(email), password: "owner sets this one" })).status, 200);
  assert.notEqual(await opens(theirGoogle), user.id);
});

test("a confirmed account keeps its Google sign-in through a new sign-up attempt and a password reset", async () => {
  const email = mail("reset-confirmed");
  const ip = { "cf-connecting-ip": "10.9.9.7" };
  const user = await prisma.siteUser.create({ data: { email, password: "$2b$10$x", email_verified_at: new Date() } });
  const ownGoogle = googleOf("reset-confirmed");
  await attachGoogle(ownGoogle, user.id);
  assert.equal((await post("/auth/register", { email, password: PASSWORD }, ip)).status, 200);
  assert.equal(await opens(ownGoogle), user.id);
  await post("/auth/forgot-password", { email }, ip);
  assert.equal((await post("/auth/reset-password", { token: tokenFromLastMail(email), password: "a new password 123" })).status, 200);
  assert.equal(await opens(ownGoogle), user.id);
});

const IP = { "cf-connecting-ip": "10.9.9.4" }; // its own visitor address, so earlier tests do not use up the limits
const loginCookie = async (email, password) => cookieOf(await post("/auth/login", { email, password }, IP)).split(";")[0];
const meOf = async (cookie) => (await (await fetch(`${base}/auth/me`, { headers: { Cookie: cookie } })).json()).data.user;

test("profile saves the name for a signed-in visitor and refuses everyone else", async () => {
  assert.equal((await post("/auth/profile", { name: "Nobody" }, IP)).status, 401);
  const email = mail("profile");
  await prisma.siteUser.create({ data: { email, password: await bcrypt.hash(PASSWORD, 10), name: "Old" } });
  const cookie = await loginCookie(email, PASSWORD);
  const res = await post("/auth/profile", { name: "  New Name  " }, { ...IP, Cookie: cookie });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).data.user.name, "New Name");
  assert.equal((await meOf(cookie)).name, "New Name");
  assert.equal((await prisma.siteUser.findUnique({ where: { email } })).name, "New Name");
});

// Runs fn with Brevo configured and its calls recorded instead of sent; calls to the local test server go through
async function withBrevo(fn, reply = () => new Response("{}", { status: 201 })) {
  const calls = [];
  const realFetch = globalThis.fetch;
  const saved = [config.brevo_api_key, config.brevo_list_id];
  [config.brevo_api_key, config.brevo_list_id] = ["test-key", 7];
  globalThis.fetch = (url, opts) =>
    String(url).startsWith("https://api.brevo.com/")
      ? (calls.push({ url: String(url), body: JSON.parse(opts.body) }), Promise.resolve(reply()))
      : realFetch(url, opts);
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = realFetch;
    [config.brevo_api_key, config.brevo_list_id] = saved;
  }
}

test("register stores the marketing choice, also when an unconfirmed account is replaced, and adds nobody to Brevo yet", async () => {
  const IP5 = { "cf-connecting-ip": "10.9.9.5" };
  await withBrevo(async (calls) => {
    const yes = mail("mk-yes");
    const no = mail("mk-no");
    assert.equal((await post("/auth/register", { email: yes, password: PASSWORD, marketingOptIn: true }, IP5)).status, 200);
    assert.equal((await post("/auth/register", { email: no, password: PASSWORD, marketingOptIn: "yes" }, IP5)).status, 200);
    const a = await prisma.siteUser.findUnique({ where: { email: yes } });
    assert.equal(a.marketing_opt_in, true);
    assert.ok(a.marketing_opt_in_at instanceof Date);
    const b = await prisma.siteUser.findUnique({ where: { email: no } });
    assert.equal(b.marketing_opt_in, false);
    assert.equal(b.marketing_opt_in_at, null);

    // A newer sign-up on the same unconfirmed address replaces the old choice
    assert.equal((await post("/auth/register", { email: yes, password: PASSWORD }, IP5)).status, 200);
    const again = await prisma.siteUser.findUnique({ where: { email: yes } });
    assert.equal(again.marketing_opt_in, false);
    assert.equal(again.marketing_opt_in_at, null);
    assert.equal(calls.length, 0, "the email is not proven yet");

    // Confirming adds an opted-in member to the list, and only then
    assert.equal((await post("/auth/register", { email: no, password: PASSWORD, marketingOptIn: true }, IP5)).status, 200);
    assert.equal((await post("/auth/verify-email", { token: tokenFromLastMail(no), password: PASSWORD }, IP5)).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.brevo.com/v3/contacts");
    assert.equal(calls[0].body.email, no);
    assert.deepEqual(calls[0].body.listIds, [7]);

    // Confirming without an opt-in adds nobody
    assert.equal((await post("/auth/verify-email", { token: tokenFromLastMail(yes), password: PASSWORD }, IP5)).status, 200);
    assert.equal(calls.length, 1);
  });
});

test("marketing: refused without a session, turns on and off, shows in /me, and syncs only confirmed emails", async () => {
  assert.equal((await post("/auth/marketing", { optIn: true }, IP)).status, 401);
  const email = mail("mk-switch");
  await prisma.siteUser.create({ data: { email, password: await bcrypt.hash(PASSWORD, 10) } });
  const cookie = await loginCookie(email, PASSWORD);
  await withBrevo(async (calls) => {
    const on = await post("/auth/marketing", { optIn: true }, { ...IP, Cookie: cookie });
    assert.equal(on.status, 200);
    assert.equal((await on.json()).data.user.marketingOptIn, true);
    assert.equal((await meOf(cookie)).marketingOptIn, true);
    assert.ok((await prisma.siteUser.findUnique({ where: { email } })).marketing_opt_in_at instanceof Date);
    assert.equal(calls.length, 0, "unconfirmed email: verifyEmail adds it later");

    await prisma.siteUser.update({ where: { email }, data: { email_verified_at: new Date() } });
    assert.equal((await post("/auth/marketing", { optIn: true }, { ...IP, Cookie: cookie })).status, 200);
    assert.equal(calls.at(-1).url, "https://api.brevo.com/v3/contacts");

    const off = await post("/auth/marketing", { optIn: false }, { ...IP, Cookie: cookie });
    assert.equal((await off.json()).data.user.marketingOptIn, false);
    assert.equal((await meOf(cookie)).marketingOptIn, false);
    const row = await prisma.siteUser.findUnique({ where: { email } });
    assert.equal(row.marketing_opt_in, false);
    assert.equal(row.marketing_opt_in_at, null);
    assert.equal(calls.at(-1).url, "https://api.brevo.com/v3/contacts/lists/7/contacts/remove");
    assert.deepEqual(calls.at(-1).body, { emails: [email] });
  });
});

test("marketingAsked: true after sign-up or any answer, false for a member who was never asked", async () => {
  const IP6 = { "cf-connecting-ip": "10.9.9.6" };
  const signedUp = mail("mk-asked-signup");
  assert.equal((await post("/auth/register", { email: signedUp, password: PASSWORD }, IP6)).status, 200);
  const signedUpCookie = cookieOf(await post("/auth/login", { email: signedUp, password: PASSWORD }, IP6)).split(";")[0];
  assert.equal((await meOf(signedUpCookie)).marketingAsked, true, "the sign-up checkbox counts, ticked or not");

  const never = mail("mk-asked-never");
  await prisma.siteUser.create({ data: { email: never, password: await bcrypt.hash(PASSWORD, 10) } });
  const neverCookie = cookieOf(await post("/auth/login", { email: never, password: PASSWORD }, IP6)).split(";")[0];
  assert.equal((await meOf(neverCookie)).marketingAsked, false);

  await withBrevo(async () => {
    const no = await post("/auth/marketing", { optIn: false }, { ...IP6, Cookie: neverCookie });
    const user = (await no.json()).data.user;
    assert.equal(user.marketingAsked, true);
    assert.equal(user.marketingOptIn, false);
  });
  assert.equal((await meOf(neverCookie)).marketingAsked, true);
});

// Confirmed members who have just said no; `ours` keeps the other test files' accounts out of the run
const optedOut = (n, data) =>
  prisma.siteUser.create({ data: { email: mail(n), email_verified_at: new Date(), marketing_asked_at: new Date(), ...data } });
const ours = (prefix) => ({ email: { startsWith: `auth-test-${stamp}-${prefix}` } });
const removalOf = (n) => ({ url: "https://api.brevo.com/v3/contacts/lists/7/contacts/remove", body: { emails: [mail(n)] } });
const notInList = () => new Response("{}", { status: 400 });

test("recent opt-outs of confirmed members are sent to Brevo again, never opt-ins", async (t) => {
  await optedOut("resend-out");
  await optedOut("resend-in", { marketing_opt_in: true });
  await optedOut("resend-long-ago", { marketing_asked_at: new Date(Date.now() - 8 * 86400_000) });
  await optedOut("resend-never-asked", { marketing_asked_at: null });
  await optedOut("resend-unconfirmed", { email_verified_at: null });
  const errors = t.mock.method(console, "error", () => {});

  await withBrevo(async (calls) => {
    await resendOptOuts(ours("resend-"));
    assert.deepEqual(calls, [removalOf("resend-out")]);
  }, notInList);
  assert.equal(errors.mock.callCount(), 0, "not being in the list is no error");

  await withBrevo(async (calls) => {
    config.brevo_list_id = null; // put back by withBrevo
    await resendOptOuts(ours("resend-"));
    assert.equal(calls.length, 0, "Brevo not configured");
  });

  await withBrevo(async () => {
    await resendOptOuts(ours("resend-"));
  }, () => new Response(`${mail("resend-out")} failed`, { status: 500 }));
  assert.equal(errors.mock.callCount(), 1);
  assert.ok(!String(errors.mock.calls[0].arguments).includes(mail("resend-out")), "the address stays out of the log");

  await withBrevo(async () => {
    await resendOptOuts({ no_such_column: 1 }); // a failing database never throws out of the job
  });
  assert.equal(errors.mock.callCount(), 2);
});

test("someone who agrees while their own opt-out is being sent is put back on the list", async () => {
  const user = await optedOut("samemoment");
  const agreesMeanwhile = async () => {
    await prisma.siteUser.update({ where: { id: user.id }, data: { marketing_opt_in: true } });
    return new Response("{}", { status: 201 });
  };
  await withBrevo(async (calls) => {
    await resendOptOuts(ours("samemoment"));
    assert.deepEqual(calls.map((c) => c.url.split("/v3/")[1]), ["contacts/lists/7/contacts/remove", "contacts"]);
    assert.equal(calls[1].body.email, mail("samemoment"));
  }, agreesMeanwhile);
});

test("someone who agrees again while the opt-outs are being sent is left alone", async () => {
  await optedOut("midrun-first");
  const second = await optedOut("midrun-second");
  const agreesMeanwhile = async () => {
    await prisma.siteUser.update({ where: { id: second.id }, data: { marketing_opt_in: true } });
    return notInList();
  };
  await withBrevo(async (calls) => {
    await resendOptOuts(ours("midrun-"));
    assert.deepEqual(calls, [removalOf("midrun-first")]);
  }, agreesMeanwhile);
});

test("change-password checks the current password and signs out the other sessions", async () => {
  const email = mail("change");
  const NEW = "my second password";
  await prisma.siteUser.create({ data: { email, password: await bcrypt.hash(PASSWORD, 10) } });
  assert.equal((await post("/auth/change-password", { currentPassword: PASSWORD, newPassword: NEW }, IP)).status, 401);

  const here = await loginCookie(email, PASSWORD);
  const other = await loginCookie(email, PASSWORD);
  const change = (body) => post("/auth/change-password", body, { ...IP, Cookie: here });
  assert.equal((await change({ currentPassword: "not my password", newPassword: NEW })).status, 400);
  assert.equal((await change({ currentPassword: PASSWORD, newPassword: "short" })).status, 400);
  assert.equal((await meOf(other)).hasPassword, true);

  const res = await change({ currentPassword: PASSWORD, newPassword: NEW });
  assert.equal(res.status, 200);
  const user = (await res.json()).data.user;
  assert.equal(user.hasPassword, true);
  assert.equal(user.password, undefined);
  assert.equal((await post("/auth/login", { email, password: PASSWORD }, IP)).status, 401);
  assert.equal((await post("/auth/login", { email, password: NEW }, IP)).status, 200);
  assert.equal(await meOf(other), null, "the other session ended");
  assert.equal((await meOf(here)).email, email, "this browser stays signed in");
});

test("change-password on an account without a password points to the email link", async () => {
  const email = mail("nopass");
  const user = await prisma.siteUser.create({ data: { email, google_id: `auth-test-${stamp}-g1` } });
  const { token } = await createSession({ kind: "website", siteUserId: user.id, ttlMs: 60_000 }, fakeReq);
  const cookie = `ss_site=${token}`;
  assert.equal((await meOf(cookie)).hasPassword, false);
  const res = await post("/auth/change-password", { currentPassword: "x", newPassword: PASSWORD }, { ...IP, Cookie: cookie });
  assert.equal(res.status, 400);
  assert.match((await res.json()).message, /no password yet/);
});

test("a look-alike address gets no mail and no sign-in, even with the right password", async () => {
  const IP9 = { "cf-connecting-ip": "10.9.9.9" };
  const email = mail("lookalike");
  await prisma.siteUser.create({ data: { email, password: await bcrypt.hash(PASSWORD, 10) } });
  for (const fake of [email.replace("@example", "@exámple"), email.replace("auth-", "ａuth-")]) {
    // the database itself reads it as the member's address, which is what made this a hole
    assert.ok(await prisma.siteUser.findUnique({ where: { email: fake } }));
    const last = devOutbox.at(-1);
    assert.equal((await post("/auth/forgot-password", { email: fake }, IP9)).status, 400);
    await authService.forgotPassword(fake);
    await authService.resendVerification(fake);
    assert.equal(devOutbox.at(-1), last, "no mail to anyone");
    assert.equal((await post("/auth/login", { email: fake, password: PASSWORD }, IP9)).status, 401);
  }
  assert.equal(await prisma.emailToken.count({ where: { site_user: { email } } }), 0);
  assert.equal((await post("/auth/login", { email, password: PASSWORD }, IP9)).status, 200);
});

test("where someone came from is kept for a new account only, and the answer stays the same", async () => {
  const email = mail("source");
  const IP = { "cf-connecting-ip": "10.9.9.10" };
  const register = async (body) => {
    const res = await post("/auth/register", { password: PASSWORD, ...body }, IP);
    return [res.status, await res.json()];
  };
  const first = await register({ email, source: " YouTube.com ", firstPage: "/blog/a-1?utm=x#top" });
  assert.deepEqual(await register({ email, source: "google.com", firstPage: "/pricing" }), first);
  const saved = await prisma.siteUser.findUnique({ where: { email } });
  assert.deepEqual([saved.source, saved.first_page], ["youtube.com", "/blog/a-1"]);

  const junk = mail("source-junk");
  assert.deepEqual(await register({ email: junk, source: "not a <source>", firstPage: "https://evil.example/" }), first);
  const other = await prisma.siteUser.findUnique({ where: { email: junk } });
  assert.deepEqual([other.source, other.first_page], [null, null]);
});

test("writes from other websites are refused in production", () => {
  assert.equal(isTrustedSiteOrigin("https://www.sketchshaper.com", "prod", "https://www.sketchshaper.com"), true);
  assert.equal(isTrustedSiteOrigin("https://evil.example", "prod", "https://www.sketchshaper.com"), false);
  assert.equal(isTrustedSiteOrigin("https://admin.sketchshaper.com", "prod", "https://www.sketchshaper.com"), false);
  assert.equal(isTrustedSiteOrigin(undefined, "prod"), true);
  assert.equal(isTrustedSiteOrigin("https://evil.example", "dev"), true);
});

test("the rate limiter blocks after the limit and tells the client when to retry", async () => {
  const limited = express();
  limited.get("/x", rateLimiter({ windowMs: 60_000, max: 3, key: () => "k" }), (req, res) => res.send("ok"));
  const s = limited.listen(0);
  const url = `http://127.0.0.1:${s.address().port}/x`;
  const codes = [];
  let last;
  for (let i = 0; i < 5; i++) {
    last = await fetch(url);
    codes.push(last.status);
  }
  s.close();
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  assert.ok(Number(last.headers.get("retry-after")) > 0);
});
