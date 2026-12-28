import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import bcrypt from "bcrypt";
import { prisma } from "../../db/prisma.mjs";
import adminRouter from "../../routes/api/admin.route.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { config } from "../../config/config.mjs";
import { devOutbox } from "../../utils/mailer.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";
import { AREAS } from "./access.mjs";
import adminService from "./admin.service.mjs";

// Uses the local dev database: only throwaway admins are changed or deleted, and all are removed at the end
const stamp = Date.now();
const prefix = `admin-test-${stamp}`;
const mail = (n) => `${prefix}-${n}@example.test`;
const PASSWORD = "a long enough password";
const NEW_PASSWORD = "another long password";
const BAD_LINK = "This link is invalid or has expired.";
const NO_ACCESS = "You do not have access to this.";
const hash = await bcrypt.hash(PASSWORD, 10);
const makeAdmin = (n, data = {}) =>
  prisma.user.create({ data: { email: mail(n), password: hash, full_access: true, ...data } });
const row = (id) => prisma.user.findUnique({ where: { id } });
const cookieFor = async (adminId) =>
  `${ADMIN_COOKIE}=${(await createSession({ kind: "admin", adminId, ttlMs: 60_000 }, { ip: "1.1.1.1", get: () => "t" })).token}`;

const app = express();
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.use("/api/admins", adminRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/admins`;
console.error = () => {}; // expected errors (401s etc.) would only add noise
console.log = () => {}; // so would the mails

const boss = await makeAdmin("boss", { name: `${prefix} Boss` });
const bossCookie = await cookieFor(boss.id);

test.after(async () => {
  server.close();
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  await prisma.adminLog.deleteMany({ where: { admin_name: { startsWith: prefix } } });
  await prisma.$disconnect();
});

// Every request has its own address unless one is given, so only the limits under test are met
let visitors = 0;
const call = (method, path = "", body, cookie = bossCookie, headers = {}) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie, "cf-connecting-ip": `v${(visitors += 1)}`, ...headers },
    body: body && JSON.stringify(body),
  });
const post = (path, body) => call("POST", path, body, "");
const login = (email, password) => post("/login", { email, password });
const refused = async (res, status, message) => assert.deepEqual([res.status, (await res.json()).message], [status, message]);
const dataOf = async (res, status = 200) => {
  const body = await res.json();
  assert.equal(res.status, status, body.message);
  return body.data;
};
const cookieFrom = (res) => res.headers.getSetCookie().find((c) => c.startsWith(`${ADMIN_COOKIE}=`))?.split(";")[0] ?? "";
const signedIn = async (cookie) => (await call("GET", "/me", undefined, cookie)).status === 200;

const mails = (to) => devOutbox.filter((m) => m.to === to);
const tokenIn = (m) => /\/set-password#([A-Za-z0-9_-]+)/.exec(m.text)?.[1];
// Waits for mails that are sent after the answer
async function mailTo(to, count = 1) {
  for (let i = 0; i < 200 && mails(to).length < count; i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(mails(to).length >= count, `no mail to ${to}`);
  return mails(to).at(-1);
}

// The invite for a new account, made through the API
async function invite(n, access = { fullAccess: false, areas: [], canDelete: false }) {
  const made = await dataOf(await call("POST", "", { name: `${prefix} ${n}`, email: mail(n), ...access }), 201);
  return { ...made, token: tokenIn(mails(made.email).at(-1)) };
}

test("a new account gets an invite link instead of a password; no answer carries a password or hash", async () => {
  // assert.ok, so a failure never prints the list of real addresses
  const clean = async (res, status) => {
    assert.equal(res.status, status);
    const text = await res.text();
    assert.ok(!/"password"|\$2/.test(text), "a password or hash was answered");
    return JSON.parse(text).data;
  };
  const made = await clean(
    await call("POST", "", { name: `  ${prefix} Nadia  `, email: `  ${mail("Made").toUpperCase()} `, fullAccess: false, areas: ["content", "nope", "catalog"], canDelete: true }),
    201,
  );
  const account = { id: made.id, name: `${prefix} Nadia`, email: mail("made"), fullAccess: false, areas: ["catalog", "content"], canDelete: true };
  assert.deepEqual(made, { ...account, mailSent: true });
  assert.equal((await row(made.id)).password, null);
  const sent = mails(mail("made")).at(-1);
  assert.equal(sent.subject, "You're invited to the Sketch shaper admin panel");
  assert.match(sent.text, new RegExp(`${prefix} Boss invited you`));
  assert.ok(sent.text.includes(`${config.admin_url}/set-password#${tokenIn(sent)}`));

  const stored = await prisma.adminToken.findFirst({ where: { admin_id: made.id } });
  assert.notEqual(stored.token_hash, tokenIn(sent), "only the hash is stored");
  const days = (stored.expires_at - Date.now()) / 86400_000;
  assert.ok(days > 2.9 && days <= 3, "the invite works for 3 days");

  const listed = (await clean(await call("GET"), 200)).find((a) => a.id === made.id);
  assert.deepEqual(listed, { ...account, lastSeenAt: null, invitedAt: stored.created_at.toISOString() });
  await clean(await call("GET", `/${made.id}`), 200);
  await clean(await call("PUT", `/${made.id}`, { name: "x", email: mail("made") }), 200);
  await clean(await login(boss.email, PASSWORD), 200);
  await clean(await call("GET", "/me"), 200);
});

test("bad or missing details are refused, and an address can have one account only", async () => {
  const count = () => prisma.user.count({ where: { email: { startsWith: prefix } } });
  const before = await count();
  for (const email of ["nope", mail("x").replace("@example", "@exámple"), undefined]) {
    await refused(await call("POST", "", { name: "x", email }), 400, "Please enter a valid email address.");
    await refused(await call("PUT", `/${boss.id}`, { name: "x", email }), 400, "Please enter a valid email address.");
  }
  for (const name of ["  ", undefined, 5]) await refused(await call("POST", "", { name, email: mail("x") }), 400, "Please enter a name.");
  await refused(await call("POST", "", { name: "n".repeat(101), email: mail("x") }), 400, "The name can be at most 100 characters.");
  await refused(await call("POST", "", { name: "x", email: boss.email }), 409, "This email already has an account.");
  const other = await makeAdmin("other");
  await refused(await call("PUT", `/${other.id}`, { name: "x", email: boss.email }), 409, "This email already has an account.");
  assert.equal(await count(), before + 1);
  assert.equal((await row(other.id)).email, other.email);

  for (const path of ["/abc", "/999999999", "/9999999999999999"]) {
    for (const [method, sub, body] of [["GET", ""], ["PUT", "", { name: "x", email: mail("x") }], ["DELETE", ""], ["POST", "/invite"], ["POST", "/sign-out"]]) {
      await refused(await call(method, `${path}${sub}`, body), 404, "Admin not found.");
    }
  }
});

test("the invite stays when the mail fails, and can be sent again until a password is chosen", async (t) => {
  // Under test a mail only goes into this list, so failing here is the mail failing
  devOutbox.push = () => {
    throw new Error("mail is down");
  };
  t.after(() => delete devOutbox.push);
  const made = await dataOf(await call("POST", "", { name: "x", email: mail("nomail") }), 201);
  assert.equal(made.mailSent, false);
  assert.ok(await row(made.id));
  assert.deepEqual(await dataOf(await call("POST", `/${made.id}/invite`)), { mailSent: false });

  delete devOutbox.push;
  assert.deepEqual(await dataOf(await call("POST", `/${made.id}/invite`)), { mailSent: true });
  const first = tokenIn(mails(made.email).at(-1));
  await dataOf(await call("POST", `/${made.id}/invite`));
  const second = tokenIn(mails(made.email).at(-1));
  await refused(await post("/link", { token: first }), 400, BAD_LINK);
  await dataOf(await post("/link", { token: second }));

  await refused(await call("POST", `/${boss.id}/invite`), 409, "This person has already chosen a password.");
});

test("an invited person can't sign in yet: same answer and work as a wrong password", async (t) => {
  const person = await invite("waiting");
  const compare = t.mock.method(bcrypt, "compare");
  const tries = [
    [person.email, PASSWORD],
    [person.email, "not-a-real-password"], // the text behind the stand-in hash
    [mail("nobody"), "not-a-real-password"],
    [boss.email, "wrong password"],
    [boss.email.replace("@example", "@exámple"), PASSWORD],
    [undefined, undefined],
  ];
  for (const [email, password] of tries) {
    const res = await login(email, password);
    assert.equal(res.headers.getSetCookie().length, 0);
    await refused(res, 401, "Invalid email or password");
  }
  assert.equal(compare.mock.callCount(), tries.length);
});

test("login answers the account and when it ends, 24 hours later", async () => {
  const data = await dataOf(await login(boss.email, PASSWORD));
  const { expiresAt, ...admin } = data;
  assert.deepEqual(admin, { id: boss.id, name: boss.name, email: boss.email, fullAccess: true, areas: AREAS, canDelete: true });
  const hours = (new Date(expiresAt) - Date.now()) / 3600_000;
  assert.ok(hours > 23.9 && hours <= 24);
  const res = await login(boss.email, PASSWORD);
  const me = await dataOf(await call("GET", "/me", undefined, cookieFrom(res)));
  assert.deepEqual(me, (await res.json()).data);
});

test("invite: the link says who it is for, a short password keeps it, and it works once", async () => {
  const person = await invite("joins", { fullAccess: false, areas: ["messages"], canDelete: false });
  assert.deepEqual(await dataOf(await post("/link", { token: person.token })), { type: "invite", name: person.name, email: person.email });

  await refused(await post("/set-password", { token: person.token, password: "short" }), 400, "Password must be at least 8 characters.");
  await dataOf(await post("/link", { token: person.token }));

  const res = await post("/set-password", { token: person.token, password: NEW_PASSWORD });
  const data = await dataOf(res);
  assert.deepEqual(data, { id: person.id, name: person.name, email: person.email, fullAccess: false, areas: ["messages"], canDelete: false, expiresAt: data.expiresAt });
  assert.ok(await signedIn(cookieFrom(res)));
  await dataOf(await login(person.email, NEW_PASSWORD));
  assert.equal((await dataOf(await call("GET", `/${person.id}`))).invitedAt, null);
  assert.deepEqual(mails(person.email).map((m) => m.subject), ["You're invited to the Sketch shaper admin panel"], "no 'password changed' for an invite");

  await refused(await post("/set-password", { token: person.token, password: NEW_PASSWORD }), 400, BAD_LINK);
  await refused(await post("/link", { token: person.token }), 400, BAD_LINK);
  for (const token of [undefined, "", "made-up", 5]) await refused(await post("/link", { token }), 400, BAD_LINK);
});

test("two requests with one link at the same moment: one wins", async () => {
  const person = await invite("race");
  const answers = await Promise.all(["first password 1", "second password 2"].map((password) => post("/set-password", { token: person.token, password })));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 400]);
  const winner = answers[0].status === 200 ? "first password 1" : "second password 2";
  assert.ok(await bcrypt.compare(winner, (await row(person.id)).password));
  assert.equal(await prisma.session.count({ where: { admin_id: person.id } }), 1);
});

test("an expired link is refused", async () => {
  const person = await invite("late");
  await prisma.adminToken.updateMany({ where: { admin_id: person.id }, data: { expires_at: new Date(Date.now() - 1000) } });
  await refused(await post("/link", { token: person.token }), 400, BAD_LINK);
  await refused(await post("/set-password", { token: person.token, password: NEW_PASSWORD }), 400, BAD_LINK);
  assert.equal((await row(person.id)).password, null);
});

test("forgot password answers the same for everyone; unknown and look-alike addresses get nothing", async () => {
  const real = await makeAdmin("forgets");
  const lookAlike = real.email.replace("@example", "@exámple");
  const answers = [];
  for (const email of [mail("nobody"), `  ${real.email.toUpperCase()} `]) {
    const res = await post("/forgot-password", { email });
    answers.push([res.status, await res.text()]);
  }
  assert.equal(new Set(answers.map(String)).size, 1, "the answer tells nothing");
  assert.equal(answers[0][0], 200);
  for (const email of [lookAlike, "nope", undefined]) {
    await refused(await post("/forgot-password", { email }), 400, "Please enter a valid email address.");
  }

  const sent = await mailTo(real.email);
  assert.equal(sent.subject, "Reset your admin password");
  const stored = await prisma.adminToken.findFirst({ where: { admin_id: real.id } });
  const minutes = (stored.expires_at - Date.now()) / 60_000;
  assert.ok(minutes > 59 && minutes <= 60, "the link works for 1 hour");

  // Asked directly, so there is something to wait for
  await adminService.forgotPassword(mail("nobody"));
  await adminService.forgotPassword(lookAlike); // the database finds the real account for this one
  assert.equal(mails(mail("nobody")).length, 0);
  assert.equal(mails(lookAlike).length, 0);
  assert.equal(mails(real.email).length, 1);
});

test("an invited person whose link ran out can ask for a new one", async () => {
  const person = await invite("ran-out");
  await prisma.adminToken.updateMany({ where: { admin_id: person.id }, data: { expires_at: new Date(Date.now() - 1000) } });
  await refused(await post("/link", { token: person.token }), 400, BAD_LINK);
  await post("/forgot-password", { email: person.email });
  const token = tokenIn(await mailTo(person.email, 2));
  assert.equal((await dataOf(await post("/set-password", { token, password: PASSWORD }))).id, person.id);
  await dataOf(await login(person.email, PASSWORD));
});

test("a reset signs out everywhere, signs in, and tells by mail; asking again drops the older link", async () => {
  const person = await makeAdmin("resets");
  const old = [await cookieFor(person.id), await cookieFor(person.id)];
  await post("/forgot-password", { email: person.email });
  const first = tokenIn(await mailTo(person.email));
  await post("/forgot-password", { email: person.email });
  const second = tokenIn(await mailTo(person.email, 2));
  await refused(await post("/link", { token: first }), 400, BAD_LINK);
  assert.equal((await dataOf(await post("/link", { token: second }))).type, "reset");

  const res = await post("/set-password", { token: second, password: NEW_PASSWORD });
  await dataOf(res);
  for (const cookie of old) assert.equal(await signedIn(cookie), false);
  assert.ok(await signedIn(cookieFrom(res)));
  assert.equal(mails(person.email).at(-1).subject, "Your admin password was changed");
  await refused(await login(person.email, PASSWORD), 401, "Invalid email or password");
  await dataOf(await login(person.email, NEW_PASSWORD));
});

test("changing the password keeps this session only and drops open links", async () => {
  const person = await makeAdmin("changes", { full_access: false });
  const [here, elsewhere] = [await cookieFor(person.id), await cookieFor(person.id)];
  await adminService.forgotPassword(person.email);
  const link = tokenIn(await mailTo(person.email));
  const change = (currentPassword, newPassword, cookie = here) => call("POST", "/change-password", { currentPassword, newPassword }, cookie);

  await refused(await change("wrong", NEW_PASSWORD), 400, "Your current password is not right.");
  await refused(await change(undefined, NEW_PASSWORD), 400, "Your current password is not right.");
  await refused(await change(PASSWORD, "short"), 400, "Password must be at least 8 characters.");
  assert.ok(await signedIn(elsewhere));
  await dataOf(await change(PASSWORD, NEW_PASSWORD));
  assert.ok(await signedIn(here));
  assert.equal(await signedIn(elsewhere), false);
  await refused(await post("/link", { token: link }), 400, BAD_LINK);
  assert.equal(mails(person.email).at(-1).subject, "Your admin password was changed");
  await dataOf(await login(person.email, NEW_PASSWORD));
  assert.equal((await change(PASSWORD, NEW_PASSWORD, "")).status, 401);
});

test("a changed email drops the open links and logins; an invited person gets a new one at the new address", async () => {
  const person = await invite("moves");
  const same = await dataOf(await call("PUT", `/${person.id}`, { name: person.name, email: person.email }));
  assert.ok(!("mailSent" in same));
  await dataOf(await post("/link", { token: person.token }));
  const moved = await dataOf(await call("PUT", `/${person.id}`, { name: person.name, email: mail("moved") }));
  assert.equal(moved.mailSent, true);
  await refused(await post("/link", { token: person.token }), 400, BAD_LINK);
  const link = await dataOf(await post("/link", { token: tokenIn(mails(mail("moved")).at(-1)) }));
  assert.deepEqual([link.type, link.email], ["invite", mail("moved")]);

  const settled = await makeAdmin("settled");
  await adminService.forgotPassword(settled.email);
  const reset = tokenIn(await mailTo(settled.email));
  const cookie = await cookieFor(settled.id);
  const answer = await dataOf(await call("PUT", `/${settled.id}`, { name: "x", email: mail("settled-moved") }));
  assert.ok(!("mailSent" in answer));
  await refused(await post("/link", { token: reset }), 400, BAD_LINK);
  assert.equal(mails(mail("settled-moved")).length, 0);
  assert.equal((await call("GET", "/me", undefined, cookie)).status, 401);
});

test("nobody can change their own access or delete themselves; name and email they may", async () => {
  const me = await makeAdmin("self");
  const cookie = await cookieFor(me.id);
  // Names keep the prefix, so the cleanup finds what this account left in the history
  const put = (body) => call("PUT", `/${me.id}`, { name: `${prefix} Me`, email: me.email, ...body }, cookie);
  for (const body of [{ fullAccess: false }, { areas: [] }, { areas: ["catalog"] }, { canDelete: false }]) {
    await refused(await put(body), 400, "You cannot change your own access.");
  }
  // The same access as it has, as the form sends it back
  await dataOf(await put({ fullAccess: true, areas: AREAS, canDelete: true }));
  const changed = await dataOf(await call("PUT", `/${me.id}`, { name: `${prefix} New name`, email: mail("self-moved") }, cookie));
  assert.deepEqual([changed.name, changed.email, changed.fullAccess], [`${prefix} New name`, mail("self-moved"), true]);
  const saved = await row(me.id);
  assert.deepEqual([saved.full_access, saved.areas, saved.can_delete], [true, "", false]);
  await refused(await call("DELETE", `/${me.id}`, undefined, cookie), 400, "You cannot delete your own account.");
  assert.ok(await row(me.id));
});

test("another account's access can be changed, and applies to its next request", async () => {
  const person = await makeAdmin("demoted");
  const cookie = await cookieFor(person.id);
  assert.equal((await call("GET", "", undefined, cookie)).status, 200);
  const data = await dataOf(await call("PUT", `/${person.id}`, { name: "x", email: person.email, fullAccess: false, areas: ["photos"], canDelete: false }));
  assert.deepEqual([data.fullAccess, data.areas, data.canDelete], [false, ["photos"], false]);
  await refused(await call("GET", "", undefined, cookie), 403, NO_ACCESS);
  // What is not sent stays
  const kept = await dataOf(await call("PUT", `/${person.id}`, { name: "y", email: person.email }));
  assert.deepEqual([kept.fullAccess, kept.areas], [false, ["photos"]]);
});

test("sign-out ends every session of that account, delete ends the account", async () => {
  const person = await makeAdmin("gone");
  const cookies = [await cookieFor(person.id), await cookieFor(person.id)];
  await dataOf(await call("POST", `/${person.id}/sign-out`));
  for (const cookie of cookies) assert.equal(await signedIn(cookie), false);
  assert.ok(await signedIn(bossCookie));

  const cookie = await cookieFor(person.id);
  await dataOf(await call("DELETE", `/${person.id}`));
  assert.equal(await signedIn(cookie), false);
  assert.equal(await row(person.id), null);
});

test("an account change needs the person doing it to still have full access", async () => {
  const limited = await makeAdmin("limited", { full_access: false, areas: AREAS.join(","), can_delete: true });
  const target = await makeAdmin("target");
  const no = { status: 403, message: NO_ACCESS };
  for (const actingId of [limited.id, 999999999]) {
    await assert.rejects(adminService.createAdmin(actingId, { name: "x", email: mail("never") }), no);
    await assert.rejects(adminService.updateAdmin(actingId, target.id, { name: "x", email: target.email, fullAccess: false }), no);
    await assert.rejects(adminService.deleteAdmin(target.id, actingId), no);
    await assert.rejects(adminService.reinvite(actingId, target.id), no);
    await assert.rejects(adminService.signOutAdmin(actingId, target.id), no);
  }
  assert.ok((await row(target.id)).full_access);
});

test("two full admins demoting or deleting each other at the same moment leave one full", async () => {
  const demote = (by, who) => adminService.updateAdmin(by.id, who.id, { name: "x", email: who.email, fullAccess: false });
  const remove = (by, who) => adminService.deleteAdmin(who.id, by.id);
  for (const [i, [first, second]] of [[demote, demote], [remove, remove], [demote, remove]].entries()) {
    const [a, b] = [await makeAdmin(`pair-${i}-a`), await makeAdmin(`pair-${i}-b`)];
    const results = await Promise.allSettled([first(a, b), second(b, a)]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(results.find((r) => r.status === "rejected").reason.message, NO_ACCESS);
    assert.equal(await prisma.user.count({ where: { id: { in: [a.id, b.id] }, full_access: true } }), 1);
  }
});

test("last seen is written at most every 5 minutes", async () => {
  const person = await makeAdmin("seen");
  const cookie = await cookieFor(person.id);
  const after = async (lastSeen) => {
    await prisma.user.update({ where: { id: person.id }, data: { last_seen_at: lastSeen } });
    assert.ok(await signedIn(cookie));
    await new Promise((r) => setTimeout(r, 200)); // not awaited by the request
    return (await row(person.id)).last_seen_at;
  };
  assert.ok(Date.now() - (await after(null)) < 5000);
  const recent = new Date(Date.now() - 60_000);
  assert.deepEqual(await after(recent), recent);
  const old = new Date(Date.now() - 6 * 60_000);
  assert.ok(Date.now() - (await after(old)) < 5000);
});

test("the public routes refuse another site in production", async (t) => {
  const mode = config.mode;
  config.mode = "prod";
  t.after(() => (config.mode = mode));
  for (const path of ["/login", "/logout", "/forgot-password", "/link", "/set-password"]) {
    const res = await call("POST", path, { email: mail("nobody") }, "", { Origin: "https://evil.example" });
    await refused(res, 403, "Request origin not allowed.");
  }
  const res = await call("POST", "/link", { token: "x" }, "", { Origin: "https://admin.sketchshaper.com" });
  await refused(res, 400, BAD_LINK);
});

test("the limits: links by email and address, password changes, invites", async () => {
  const from = (ip) => ({ "cf-connecting-ip": ip });
  const statuses = async (count, send) => {
    const codes = [];
    for (let i = 0; i < count; i++) codes.push((await send(i)).status);
    return codes;
  };
  const last = (codes, max) => {
    assert.ok(codes.slice(0, max).every((c) => c !== 429), `the first ${max} are answered`);
    assert.deepEqual(codes.slice(max), [429]);
  };
  last(await statuses(4, () => post("/forgot-password", { email: mail("often") })), 3);
  last(await statuses(11, (i) => call("POST", "/forgot-password", { email: mail(`many-${i}`) }, "", from("one-forgetful"))), 10);
  last(await statuses(31, (i) => call("POST", i % 2 ? "/set-password" : "/link", { token: "x" }, "", from("one-guesser"))), 30);
  const person = await makeAdmin("hurried");
  const cookie = await cookieFor(person.id);
  last(await statuses(11, () => call("POST", "/change-password", { currentPassword: "wrong" }, cookie)), 10);
  last(await statuses(21, () => call("POST", "/999999999/invite", undefined, bossCookie, from("one-inviter"))), 20);
});
