import test from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import express from "express";
import { startFakePolar } from "../polar/fakePolar.mjs";

// The fake Polar and the settings must exist before the app code reads its config
const fake = await startFakePolar();
const SECRET = "test-webhook-secret-value";
Object.assign(process.env, {
  MODE: "prod", // so the trusted-Origin rule is the real one
  POLAR_API_URL: fake.url,
  POLAR_ACCESS_TOKEN: "test-token",
  POLAR_WEBHOOK_SECRET: SECRET,
  FRONTEND_URL: "http://site.test",
});
const { prisma } = await import("../../db/prisma.mjs");
const { default: teamRouter } = await import("../../routes/api/team.route.mjs");
const { default: polarRouter } = await import("../../routes/api/polar.route.mjs");
const { default: authRouter } = await import("../../routes/api/auth.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { keepWebhookBody } = await import("../polar/polar.webhook.mjs");
const { assertProDownload, isPro } = await import("../pro/pro.service.mjs");
const { createSession, SITE_COOKIE } = await import("../../utils/session.mjs");
const { devOutbox } = await import("../../utils/mailer.mjs");

const DAY = 24 * 60 * 60 * 1000;
const stamp = Date.now();
let counter = 0;
let requests = 0;
const app = express();
app.use(express.json({ verify: keepWebhookBody }));
app.use("/api/team", teamRouter);
app.use("/api/polar", polarRouter);
app.use("/api/auth", authRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api`;
console.error = () => {};
console.log = () => {}; // the mailer prints every mail it keeps

test.after(async () => {
  server.close();
  fake.close();
  const users = await prisma.siteUser.findMany({ where: { email: { startsWith: `team-test-${stamp}-` } }, select: { id: true } });
  await prisma.polarSubscription.deleteMany({ where: { site_user_id: { in: users.map((u) => u.id) } } });
  await prisma.siteUser.deleteMany({ where: { email: { startsWith: `team-test-${stamp}-` } } }); // their team rows go too
  await prisma.$disconnect();
});

const newEmail = () => `team-test-${stamp}-${++counter}@example.test`;

// A member with a signed-in session
async function member(data = {}) {
  const user = await prisma.siteUser.create({ data: { email: newEmail(), email_verified_at: new Date(), ...data } });
  const { token } = await createSession({ kind: "website", siteUserId: user.id, ttlMs: 60_000 }, { ip: "1.1.1.1", get: () => "t" });
  return { user, token, cookie: `${SITE_COOKIE}=${token}` };
}
const me = async (who) => (await (await fetch(`${base}/auth/me`, { headers: { Cookie: who.cookie } })).json()).data.user;

// A subscription event, signed the way Polar signs it
let minute = 0;
async function polarEvent(userId, { plan = "sponsor", status = "active", id = `team-sub-${stamp}-${userId}-${plan}` } = {}) {
  const body = JSON.stringify({
    type: "subscription.updated",
    timestamp: new Date(Date.parse("2026-12-01T00:00:00Z") + ++minute * 60_000).toISOString(),
    data: {
      id, status, recurring_interval: "month", current_period_end: "2027-01-01T00:00:00Z", cancel_at_period_end: false,
      customer_id: `cus-${id}`, customer: { id: `cus-${id}`, external_id: String(userId) },
      product: { id: `prod-${plan}`, metadata: { plan, period: "monthly" } },
    },
  });
  const msg = `msg-${Math.random()}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = `v1,${crypto.createHmac("sha256", SECRET).update(`${msg}.${ts}.${body}`).digest("base64")}`;
  const res = await fetch(`${base}/polar/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "webhook-id": msg, "webhook-timestamp": ts, "webhook-signature": signature },
    body,
  });
  assert.equal(res.status, 200);
}
async function studio(data) {
  const owner = await member(data);
  await polarEvent(owner.user.id);
  return owner;
}

// A team call. Each one comes from its own address, so the per-address limit stays out of the way.
async function call(method, path, who, { body, origin = "https://www.sketchshaper.com" } = {}) {
  const res = await fetch(`${base}/team${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "cf-connecting-ip": `team-test-${++requests}`,
      ...(who && { Cookie: who.cookie }),
      ...(origin && { Origin: origin }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  return { ...(await res.json()), status: res.status };
}
const add = (owner, email) => call("POST", "", owner, { body: { email } });
const list = async (owner) => (await call("GET", "", owner)).data;
const addedDaysAgo = (id, days) => prisma.teamMember.update({ where: { id }, data: { added_at: new Date(Date.now() - days * DAY) } });
const mailTo = (email) => devOutbox.filter((m) => m.to === email);
const access = async (who) => {
  const s = await me(who);
  return [s.isPro, s.adFree, s.proSource, s.plan, s.membershipTier];
};
const TEAM_ACCESS = [true, true, "team", "sponsor", "Studio"];
const NO_ACCESS = [false, false, null, null, null];
const download = (who) => assertProDownload({ headers: { cookie: who.cookie } });

test("a listed confirmed email has Studio access, on the website and for downloads", async () => {
  const owner = await studio({ name: "Olivia Owner" });
  const mate = await member();
  assert.deepEqual(await access(mate), NO_ACCESS);
  const res = await add(owner, mate.user.email);
  assert.equal(res.status, 200);
  assert.equal(res.data.seats, 5);
  const [row] = res.data.members;
  assert.deepEqual(Object.keys(row).sort(), ["addedAt", "changeableAt", "email", "id", "status"]);
  assert.deepEqual([row.email, row.status], [mate.user.email, "active"]);
  assert.equal(Date.parse(row.changeableAt) - Date.parse(row.addedAt), 12 * DAY);

  assert.deepEqual(await access(mate), TEAM_ACCESS);
  assert.equal(await isPro(mate.user.id), true);
  await assert.doesNotReject(download(mate));
  const [mail] = mailTo(mate.user.email);
  assert.equal(mail.subject, "You've been added to a Sketch shaper Studio team");
  assert.match(mail.text, /Olivia Owner added you/);
  assert.match(mail.text, /\/login\?team=1/);
});

test("an unconfirmed email is waiting and has nothing until it is confirmed", async () => {
  const owner = await studio();
  const mate = await member({ email_verified_at: null });
  const stranger = newEmail();
  await add(owner, mate.user.email);
  await add(owner, stranger);
  assert.deepEqual((await list(owner)).members.map((m) => [m.email, m.status]), [[mate.user.email, "waiting"], [stranger, "waiting"]]);
  assert.match(mailTo(stranger)[0].text, /\/signup\?team=1/);
  assert.deepEqual(await access(mate), NO_ACCESS);
  assert.equal(await isPro(mate.user.id), false);
  await assert.rejects(download(mate), { status: 403 });

  await prisma.siteUser.update({ where: { id: mate.user.id }, data: { email_verified_at: new Date() } });
  assert.deepEqual(await access(mate), TEAM_ACCESS);
});

test("the team follows the owner's plan: past due or ended removes it, coming back restores it", async () => {
  const owner = await studio();
  const mate = await member();
  await add(owner, mate.user.email);
  for (const status of ["past_due", "canceled"]) {
    await polarEvent(owner.user.id, { status });
    assert.deepEqual(await access(mate), NO_ACCESS, status);
    assert.equal(await isPro(mate.user.id), false, status);
    assert.equal((await me(mate)).team, null);
    assert.equal((await call("GET", "", owner)).status, 403);
    await polarEvent(owner.user.id);
    assert.deepEqual(await access(mate), TEAM_ACCESS, `restored after ${status}`);
  }
});

test("a blocked teammate or a blocked owner gives nothing", async () => {
  const owner = await studio();
  const mate = await member();
  const blocked = await member({ access: "blocked" });
  await add(owner, mate.user.email);
  await add(owner, blocked.user.email);
  assert.deepEqual(await access(blocked), [false, false, "blocked", null, null]);
  assert.equal((await me(blocked)).team, null);
  assert.equal(await isPro(blocked.user.id), false);

  await prisma.siteUser.update({ where: { id: owner.user.id }, data: { access: "blocked" } });
  assert.deepEqual(await access(mate), NO_ACCESS);
  assert.equal((await me(owner)).team, null);
  assert.equal((await call("GET", "", owner)).status, 403);
});

test("a teammate cannot manage a team or pass access on", async () => {
  const owner = await studio();
  const mate = await member();
  const friend = await member();
  await add(owner, mate.user.email);
  const refused = await add(mate, friend.user.email);
  assert.deepEqual([refused.status, refused.message], [403, "Only the owner of a Studio plan can manage a team."]);
  assert.equal((await call("GET", "", mate)).status, 403);
  // even a row in their name gives the friend nothing
  await prisma.teamMember.create({ data: { owner_id: mate.user.id, email: friend.user.email } });
  assert.deepEqual(await access(friend), NO_ACCESS);
});

test("a teammate's own PRO keeps its own source", async () => {
  const owner = await studio({ name: "Boss" });
  const mate = await member();
  await polarEvent(mate.user.id, { plan: "pro" });
  await add(owner, mate.user.email);
  const s = await me(mate);
  assert.deepEqual([s.isPro, s.proSource, s.plan, s.team], [true, "polar", "sponsor", { role: "member", ownerName: "Boss" }]);
});

test("the website is told who owns a team, who is in one and who is neither", async () => {
  const owner = await studio({ name: "Boss" });
  const mate = await member();
  const nobody = await member();
  await add(owner, mate.user.email);
  assert.deepEqual((await me(owner)).team, { role: "owner" });
  assert.deepEqual((await me(mate)).team, { role: "member", ownerName: "Boss" });
  assert.equal((await me(nobody)).team, null);

  // Listed by another owner too: their own Studio plan still comes first
  const other = await studio();
  await add(other, owner.user.email);
  assert.deepEqual((await me(owner)).team, { role: "owner" });
});

test("a hand-set Sponsor or Studio tier makes an owner", async () => {
  for (const access_tier of ["Sponsor", "Studio"]) {
    const owner = await member({ access: "pro", access_tier });
    const mate = await member();
    assert.equal((await add(owner, mate.user.email)).status, 200, access_tier);
    assert.deepEqual(await access(mate), TEAM_ACCESS, access_tier);
    assert.deepEqual((await me(owner)).team, { role: "owner" });
  }
});

test("adding refuses a bad, own or repeated email and a fifth teammate", async () => {
  const owner = await studio();
  const refusal = async (email) => {
    const res = await add(owner, email);
    return [res.status, res.message];
  };
  assert.deepEqual(await refusal("not-an-email"), [400, "Please enter a valid email address."]);
  assert.deepEqual(await refusal(undefined), [400, "Please enter a valid email address."]);
  assert.deepEqual(await refusal(` ${owner.user.email.toUpperCase()} `), [400, "You're already in the team."]);
  const first = newEmail();
  assert.equal((await add(owner, first)).status, 200);
  assert.deepEqual(await refusal(first.toUpperCase()), [409, "This email is already in your team."]);
  for (let i = 0; i < 3; i += 1) assert.equal((await add(owner, newEmail())).status, 200);
  assert.deepEqual(await refusal(newEmail()), [409, "All 5 places in your team are used."]);
  assert.equal((await list(owner)).members.length, 4);
});

test("two adds at the same moment for the last place: only one gets it", async () => {
  const owner = await studio();
  for (let i = 0; i < 3; i += 1) await add(owner, newEmail());
  const results = await Promise.all([add(owner, newEmail()), add(owner, newEmail())]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(await prisma.teamMember.count({ where: { owner_id: owner.user.id } }), 4);
});

test("someone who joined can be removed only after 12 days and is told; a wrong email any time", async () => {
  const owner = await studio();
  const mate = await member();
  const stranger = newEmail();
  await add(owner, mate.user.email);
  const [joined, waiting] = (await add(owner, stranger)).data.members;

  await addedDaysAgo(joined.id, 11);
  const early = await call("DELETE", `/${joined.id}`, owner);
  const from = new Date(Date.now() + DAY).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  assert.deepEqual([early.status, early.message], [409, `You can change this email from ${from}.`]);
  assert.deepEqual(await access(mate), TEAM_ACCESS);

  await addedDaysAgo(joined.id, 12);
  const gone = await call("DELETE", `/${joined.id}`, owner);
  assert.equal(gone.status, 200);
  assert.deepEqual(gone.data.members.map((m) => m.email), [stranger]);
  assert.deepEqual(await access(mate), NO_ACCESS);
  assert.equal(mailTo(mate.user.email).at(-1).subject, "You're no longer in a Sketch shaper Studio team");

  assert.equal(waiting.changeableAt, null);
  assert.equal((await call("DELETE", `/${waiting.id}`, owner)).status, 200);
  assert.equal(mailTo(stranger).length, 1, "never joined: only the invitation");
});

test("another owner's row cannot be seen, removed or resent", async () => {
  const owner = await studio();
  const other = await studio();
  const email = newEmail();
  const [row] = (await add(owner, email)).data.members;
  await addedDaysAgo(row.id, 30);
  assert.equal((await call("DELETE", `/${row.id}`, other)).status, 404);
  assert.equal((await call("POST", `/${row.id}/resend`, other)).status, 404);
  assert.equal((await call("DELETE", "/abc", owner)).status, 404);
  assert.deepEqual((await list(other)).members, []);
  assert.equal((await list(owner)).members.length, 1);
});

test("the invitation can be sent again twice a day, only while waiting", async () => {
  const owner = await studio();
  const other = await studio();
  const email = newEmail();
  const mate = await member();
  await add(owner, email);
  const [waiting, joined] = (await add(owner, mate.user.email)).data.members;
  const resend = async (id, who = owner) => (await call("POST", `/${id}/resend`, who)).status;

  assert.equal(await resend(joined.id), 409);
  // Refused callers must not use up the owner's two sends
  for (let i = 0; i < 3; i += 1) assert.equal(await resend(waiting.id, other), 404);
  assert.equal(await resend(waiting.id), 200);
  assert.equal(await resend(waiting.id), 200);
  assert.equal(await resend(waiting.id), 429);
  assert.equal(mailTo(email).length, 3);
});

test("an account that only looks like the invited one has not joined", async () => {
  const owner = await studio();
  const email = newEmail();
  await member({ email: email.replace("@example", "@exámple") });
  const [row] = (await add(owner, email)).data.members;
  assert.equal(row.status, "waiting");
  assert.equal((await call("POST", `/${row.id}/resend`, owner)).status, 200);
  assert.equal((await call("DELETE", `/${row.id}`, owner)).status, 200);
  assert.equal(mailTo(email).length, 2, "two invitations, no goodbye");
});

test("signed out callers and untrusted origins are refused, and nothing changes", async () => {
  const owner = await studio();
  const [row] = (await add(owner, newEmail())).data.members;
  await addedDaysAgo(row.id, 30);
  const writes = [["POST", "", { email: newEmail() }], ["DELETE", `/${row.id}`], ["POST", `/${row.id}/resend`]];
  for (const [method, path, body] of writes) {
    assert.equal((await call(method, path, null, { body })).status, 401, `${method} ${path}`);
    assert.equal((await call(method, path, owner, { body, origin: "https://evil.test" })).status, 403, `${method} ${path}`);
  }
  assert.equal((await call("GET", "", null)).status, 401);
  assert.deepEqual((await list(owner)).members.map((m) => m.id), [row.id]);
});
