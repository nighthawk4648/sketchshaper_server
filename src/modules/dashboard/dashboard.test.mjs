import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { startFakePolar } from "../polar/fakePolar.mjs";

// The fake Polar and the settings must exist before the app code reads its config
const fake = await startFakePolar();
Object.assign(process.env, { POLAR_API_URL: fake.url, POLAR_ACCESS_TOKEN: "test-token" });
const { prisma } = await import("../../db/prisma.mjs");
const { config } = await import("../../config/config.mjs");
const { default: dashboardRouter } = await import("../../routes/api/dashboard.route.mjs");
const { default: globalErrorHandler } = await import("../../middlewares/errors/globalErrorHandler.mjs");
const { createSession, ADMIN_COOKIE, SITE_COOKIE } = await import("../../utils/session.mjs");
const { resetPolarData } = await import("../payments/polarData.mjs");
const { resetChecks } = await import("./checks.mjs");
const { searchReader } = await import("./google/searchConsole.mjs");
const { errorsReport, makeReport, messagesReport, overviewReport, paidReport } = await import("./reports.mjs");
const { recordError } = await import("./record.mjs");
const { isoWeek } = await import("./range.mjs");

// Uses the local dev database: throwaway rows, removed at the end. Far-back rows have the reports to themselves.
const tag = `zz${String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[d])}`;
const mail = (n) => `${tag}-${n}@example.test`;
const fakeReq = { ip: "1.1.1.1", get: () => "test" };
config.polar_offer = {}; // the local settings may have a sale on

const adminCookie = async (name, access) => {
  const user = await prisma.user.create({ data: { email: mail(name), password: "x", ...access } });
  const { token } = await createSession({ kind: "admin", adminId: user.id, ttlMs: 10 * 60_000 }, fakeReq);
  return `${ADMIN_COOKIE}=${token}`;
};
const full = await adminCookie("full", { full_access: true });
const limited = await adminCookie("limited", { areas: "dashboard" });
const reader = await adminCookie("reader", { areas: "dashboard,messages" });
const outsider = await adminCookie("outsider", { areas: "catalog,members,messages" });

const NAME = `Person ${tag}`;
const SENDER = `Sender ${tag}`;
const TEXT = `${tag} please make a secret reception chair`;
const member = await prisma.siteUser.create({ data: { email: mail("member"), name: NAME, source: "youtube" } });
const soon = new Date(Date.now() + 3600_000); // the newest, whatever else is in the table
const message = await prisma.contactMessage.create({ data: { name: SENDER, email: mail("sender"), message: `${TEXT} ${"long ".repeat(60)}`, created_at: soon } });
await prisma.memberStep.create({ data: { site_user_id: member.id, step: "prices" } });
await recordError({ place: "server", title: "A download failed", detail: `${tag} for ${mail("member")}`, path: `/${tag}/x`, ref: "ABC123" });
const broken = await prisma.siteError.findFirst({ where: { path: `/${tag}/x` } });
await prisma.siteError.update({ where: { id: broken.id }, data: { last_at: soon } });

// What this file changes that was there before is put back
const noteNames = ["goal", ...["make", "promote", "paid"].map((part) => `job:${isoWeek(new Date())}:${part}`)];
const notesBefore = await prisma.dashboardNote.findMany({ where: { name: { in: noteNames } } });
await prisma.dashboardNote.deleteMany({ where: { name: { in: noteNames } } });

const app = express();
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.use("/api/dashboard", dashboardRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/dashboard`;
const realError = console.error;
console.error = () => {};

test.after(async () => {
  console.error = realError;
  server.close();
  fake.close();
  await prisma.dashboardNote.deleteMany({ where: { name: { in: noteNames } } });
  if (notesBefore.length) await prisma.dashboardNote.createMany({ data: notesBefore });
  await prisma.siteError.deleteMany({ where: { OR: [{ path: { contains: tag } }, { detail: { contains: tag } }] } });
  await prisma.dayCount.deleteMany({ where: { OR: [{ name: { contains: tag } }, { day: { lt: new Date("2002-01-01T00:00:00Z") } }] } });
  await prisma.contactMessage.deleteMany({ where: { email: { startsWith: `${tag}-` } } });
  await prisma.siteUser.deleteMany({ where: { email: { startsWith: `${tag}-` } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: `${tag}-` } } });
  await prisma.$disconnect();
});

const call = async (path, { method = "GET", body, cookie = full } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(cookie && { Cookie: cookie }), ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, data: JSON.parse(text).data };
};

// ---- what Polar sends ----
const now = Date.now();
const recent = new Date(now - 60_000).toISOString();
const product = { id: "prod-pro-monthly", name: "PRO", metadata: { plan: "pro", period: "monthly" }, recurring_interval: "month" };
const customer = (id) => ({ external_id: String(id), name: `Polar ${tag}`, email: mail("polar") });
const order = (id, who, over) => ({
  id, created_at: recent, status: "paid", billing_reason: "subscription_create", subscription_id: `sub-${id}`,
  subtotal_amount: 500, discount_amount: 0, net_amount: 407, tax_amount: 93, total_amount: 500, refunded_amount: 0,
  refunded_tax_amount: 0, platform_fee_amount: 83, currency: "usd", discount_id: null, discount: null, customer: customer(who), product, ...over,
});
const subscription = (id, who, over) => ({
  id, status: "active", amount: 500, currency: "usd", recurring_interval: "month", started_at: recent, current_period_end: "2099-02-10T00:00:00Z",
  cancel_at_period_end: false, canceled_at: null, ends_at: null, ended_at: null, customer: customer(who), product, ...over,
});
const checkout = (id, who, over) => ({
  id, created_at: recent, status: "expired", external_customer_id: String(who), customer_name: null, customer_email: mail("polar"),
  product_id: product.id, product: { id: product.id, name: "PRO", recurring_interval: "month" }, discount_id: null, discount: null, ...over,
});
const sell = (data) => {
  Object.assign(fake.data, { orders: [], subscriptions: [], checkouts: [checkout("open", member.id)], ...data });
  resetPolarData();
  fake.state.fail = false;
};

const READS = ["/summary", "/overview", "/make", "/paid", "/messages", "/errors", "/visitors", "/now", "/google", "/promote"];

test("only an admin with the dashboard area gets in", async () => {
  sell();
  const { token } = await createSession({ kind: "website", siteUserId: member.id, ttlMs: 60_000 }, fakeReq);
  for (const path of [...READS, "/checks"]) {
    assert.equal((await call(path, { cookie: null })).status, 401, path);
    assert.equal((await call(path, { cookie: `${SITE_COOKIE}=${token}` })).status, 401, path);
    assert.equal((await call(path, { cookie: outsider })).status, 403, path);
  }
});

test("a dashboard account without members and messages gets no name, email or message text", async () => {
  sell({ orders: [order("o", member.id)], subscriptions: [subscription("sub-o", member.id)] });
  for (const path of READS) {
    for (const days of ["", "?days=90"]) {
      const { status, text } = await call(`${path}${days}`, { cookie: limited });
      assert.equal(status, 200, path);
      for (const secret of [NAME, SENDER, "secret reception", "@example.test", `Polar ${tag}`]) {
        assert.ok(!text.includes(secret), `${path} shows ${secret}`);
      }
    }
  }
  const paid = (await call("/paid", { cookie: limited })).data;
  const [buyer] = paid.steps.find((s) => s.step === "paid").list;
  assert.deepEqual([buyer.id, buyer.name, buyer.email], [member.id, null, null]);
  assert.equal((await call("/messages", { cookie: limited })).data.unread, null);
});

test("names need the members area, message texts the messages area", async () => {
  sell();
  const paid = (await call("/paid")).data;
  const [left] = paid.steps.find((s) => s.step === "opened").list;
  assert.deepEqual([left.id, left.name, left.email, left.count, left.plan, left.period, left.asset], [member.id, NAME, mail("member"), 1, "pro", "monthly", null]);

  const messages = (await call("/messages")).data;
  assert.deepEqual([messages.unread[0].id, messages.unread[0].name], [message.id, SENDER]);
  assert.equal(messages.unread[0].message.length, 140);
  assert.ok(messages.unread.length <= 3);

  const read = await call("/messages", { cookie: reader });
  assert.deepEqual([read.data.unread[0].name, read.data.unread[0].message.startsWith(TEXT)], [null, true]);
  assert.ok(!read.text.includes(SENDER) && !read.text.includes("@"));
});

test("the answers have their shapes, and visitor and Google numbers are not there yet", async () => {
  sell();
  const keys = async (path) => Object.keys((await call(path)).data);
  assert.deepEqual(await keys("/summary"), ["paying", "goal", "monthsToGoal", "newMessages", "oldestDays", "failedPayments", "newErrors"]);
  assert.deepEqual(await keys("/overview"), ["range", "title", "note", "days", "before", "totals", "previous", "jobs", "top"]);
  assert.deepEqual(await keys("/make"), ["title", "note", "job", "groups", "asked", "almost"]);
  assert.deepEqual(await keys("/paid"), ["range", "title", "note", "job", "polarDown", "saleFrom", "days", "received", "steps"]);
  assert.deepEqual(await keys("/messages"), ["range", "title", "note", "unread", "about", "totals", "previous", "days"]);
  assert.deepEqual(await keys("/errors"), ["range", "title", "note", "list", "totals", "previous", "days", "notFound"]);

  const overview = (await call("/overview?days=7")).data;
  assert.deepEqual([overview.title, overview.days.length, overview.before.length], ["Paying members", 7, 7]);
  assert.ok(overview.top.length <= 5);
  assert.equal((await call("/overview?days=12")).data.days.length, 30);
  const make = (await call("/make")).data;
  assert.deepEqual([make.asked.google, make.almost], [null, null]);
  assert.deepEqual(Object.keys(make.groups), ["models", "textures"]);
});

test("summary and paid numbers come from Polar, without test accounts", async (t) => {
  const test = await prisma.siteUser.create({ data: { email: mail("tester"), is_test: true } });
  const other = await prisma.siteUser.create({ data: { email: mail("other") } });
  t.after(() => prisma.siteUser.deleteMany({ where: { id: { in: [test.id, other.id] } } }));
  sell({
    orders: [order("o", other.id), order("t", test.id)],
    subscriptions: [
      subscription("sub-o", other.id, { cancel_at_period_end: true, ends_at: "2099-01-12T00:00:00Z" }),
      subscription("sub-d", other.id, { status: "past_due" }),
      subscription("sub-t", test.id, { status: "past_due" }),
    ],
    checkouts: [checkout("open", member.id), checkout("done", other.id, { status: "succeeded" }), checkout("mine", test.id)],
  });
  const summary = (await call("/summary")).data;
  assert.deepEqual([summary.paying, summary.goal, summary.failedPayments, summary.monthsToGoal], [2, 20, 1, 36]);
  assert.ok(summary.newMessages >= 1 && summary.newErrors >= 1);
  assert.ok(summary.oldestDays >= 0);

  const paid = (await call("/paid?days=7")).data;
  assert.deepEqual([paid.polarDown, paid.saleFrom], [false, null]);
  assert.deepEqual(paid.days.reduce((all, d) => [all[0] + d.paid, all[1] + d.left], [0, 0]), [1, 1]);
  assert.deepEqual(paid.received, { total: 324, rows: [{ at: recent, amount: 324 }], paying: 2, leaving: [{ at: "2099-01-12T00:00:00Z" }] });
  assert.equal(paid.note, "2 opened it, 1 paid");
  assert.deepEqual(paid.job, { part: "paid", title: "Write to 1 person who left", why: "They opened the payment page", done: false });

  const overview = (await call("/overview?days=7")).data;
  assert.deepEqual([overview.totals.opened, overview.totals.paid, overview.totals.received], [2, 1, 324]);
  assert.equal(overview.note, "2 of 20 paying members");
});

test("while a sale runs, the note counts from when it began", async (t) => {
  t.after(() => (config.polar_offer = {}));
  const from = new Date(now - 3600_000).toISOString();
  config.polar_offer = { monthly: "disc-m", yearly: "disc-y", from, until: new Date(now + 86400_000).toISOString() };
  sell({ checkouts: [checkout("open", member.id), checkout("early", member.id, { created_at: new Date(now - 7200_000).toISOString() })] });
  const paid = (await call("/paid")).data;
  assert.deepEqual([paid.saleFrom, paid.note], [from.slice(0, 10), "1 opened it since the sale began, none paid"]);
});

test("Polar down: the rest still answers, payment numbers are null", async () => {
  sell();
  fake.state.fail = true;
  const summary = await call("/summary");
  assert.equal(summary.status, 200);
  assert.deepEqual([summary.data.paying, summary.data.monthsToGoal, summary.data.failedPayments, summary.data.goal], [null, null, null, 20]);

  const paid = await call("/paid");
  assert.equal(paid.status, 200);
  assert.deepEqual(
    [paid.data.polarDown, paid.data.days, paid.data.received, paid.data.saleFrom, paid.data.job, paid.data.title],
    [true, null, null, null, null, "Payment numbers are missing"],
  );
  for (const name of ["opened", "paid"]) {
    assert.deepEqual(paid.data.steps.find((s) => s.step === name), { step: name, people: null, stopped: null, list: null });
  }
  assert.ok(paid.data.steps.find((s) => s.step === "prices").people >= 1);

  const overview = await call("/overview");
  assert.equal(overview.status, 200);
  assert.deepEqual([overview.data.totals.opened, overview.data.totals.received, overview.data.note], [null, null, ""]);
});

test("the goal is a whole number from 1 to 10000", async () => {
  sell();
  const put = (goal, cookie) => call("/goal", { method: "PUT", body: { goal }, cookie });
  for (const goal of [0, -1, 10001, 1.5, "5", null, undefined, [5]]) assert.equal((await put(goal)).status, 400, String(goal));
  assert.deepEqual((await put(35, limited)).data, { goal: 35 });
  assert.deepEqual((await put(1)).data, { goal: 1 });
  assert.equal((await call("/summary")).data.goal, 1);
  assert.deepEqual((await put(10000)).data, { goal: 10000 });
  assert.equal((await call("/summary")).data.goal, 10000);
  assert.equal((await put(5, outsider)).status, 403);
});

test("a job is ticked for this week and unticked again", async () => {
  sell();
  const put = (part, body) => call(`/jobs/${part}`, { method: "PUT", body });
  assert.equal((await put("sell", { done: true })).status, 404);
  for (const done of [undefined, "true", 1, null]) assert.equal((await put("paid", { done })).status, 400, String(done));
  const job = async (path) => {
    const { data } = await call(path);
    return (data.jobs ?? [data.job]).find((j) => j?.part === "paid").done;
  };
  assert.deepEqual((await put("paid", { done: true })).data, { part: "paid", done: true });
  assert.equal((await put("paid", { done: true })).status, 200, "twice is fine");
  assert.deepEqual([await job("/overview"), await job("/paid")], [true, true]);
  assert.deepEqual((await put("paid", { done: false })).data, { part: "paid", done: false });
  assert.equal((await put("paid", { done: false })).status, 200);
  assert.equal(await job("/paid"), false);
});

test("an error is marked solved and open again; an unknown one is not found", async () => {
  const put = (id, body) => call(`/errors/${id}`, { method: "PUT", body });
  for (const id of ["999999999", "abc", "1.5", "-1"]) assert.equal((await put(id, { solved: true })).status, 404, id);
  for (const solved of [undefined, "true", 1]) assert.equal((await put(broken.id, { solved })).status, 400, String(solved));
  const listed = async () => (await call("/errors")).data.list.find((e) => e.id === broken.id);
  const before = await listed();
  assert.deepEqual(
    [before.title, before.detail, before.place, before.path, before.ref, before.count, before.solved],
    ["A download failed", `${tag} for [email]`, "server", `/${tag}/x`, "ABC123", 1, false],
  );
  assert.equal((await put(broken.id, { solved: false })).status, 200, "not solved already");
  assert.deepEqual((await put(broken.id, { solved: true })).data, { id: broken.id, solved: true });
  assert.equal((await put(broken.id, { solved: true })).status, 200);
  assert.equal((await listed()).solved, true);
  await put(broken.id, { solved: false });
  assert.equal((await listed()).solved, false);
});

// Nothing else is this old, so these numbers are exact
const THEN = new Date("2001-06-15T12:00:00Z");
const daysAgo = (n) => new Date(THEN.getTime() - n * 86400_000);
const dayOf = (date) => new Date(`${date.toISOString().slice(0, 10)}T00:00:00Z`);

test("the report readers pick the right period", async () => {
  sell();
  const old = await prisma.siteUser.create({ data: { email: mail("old"), created_at: daysAgo(1) } });
  await prisma.siteUser.create({ data: { email: mail("older"), created_at: daysAgo(10) } });
  await prisma.siteUser.create({ data: { email: mail("oldtest"), created_at: daysAgo(1), is_test: true } });
  await prisma.memberStep.create({ data: { site_user_id: old.id, step: "downloaded", first_at: daysAgo(1), last_at: daysAgo(1) } });
  await prisma.contactMessage.create({ data: { name: "n", email: mail("then"), message: `${tag} an office chair`, service_type: "textures", member_plan: "pro", created_at: daysAgo(2) } });
  await prisma.contactMessage.create({ data: { name: "n", email: mail("oldtest"), message: `${tag} a sofa`, created_at: daysAgo(2) } });
  await prisma.dayCount.createMany({
    data: [
      { kind: "search", name: `${tag} gazebo`, day: dayOf(daysAgo(80)), count: 3 },
      { kind: "search", name: `${tag} gazebo`, day: dayOf(daysAgo(1)), count: 2 },
      { kind: "search", name: `${tag} too old`, day: dayOf(daysAgo(91)), count: 9 },
      { kind: "photo", name: `${tag} piano`, day: dayOf(daysAgo(1)), count: 1 },
      { kind: "not_found", name: `/${tag}/a`, day: dayOf(daysAgo(1)), count: 2 },
      { kind: "not_found", name: `/${tag}/b`, day: dayOf(daysAgo(2)), count: 5 },
      { kind: "not_found", name: "other", day: dayOf(daysAgo(2)), count: 1 },
      { kind: "not_found", name: `/${tag}/a`, day: dayOf(daysAgo(8)), count: 4 },
    ],
  });
  await prisma.siteError.create({
    data: {
      fingerprint: tag.padEnd(40, "x").slice(-40), place: "website", title: "t", detail: tag, path: `/${tag}/old`, first_at: daysAgo(8), last_at: daysAgo(1),
      solved_at: daysAgo(1), days: { create: [{ day: dayOf(daysAgo(1)), count: 3 }, { day: dayOf(daysAgo(8)), count: 2 }] },
    },
  });

  const overview = await overviewReport({ days: 7, now: THEN });
  assert.deepEqual([overview.range.from, overview.range.to], ["2001-06-09", "2001-06-15"]);
  assert.deepEqual([overview.totals.joined, overview.totals.downloaded, overview.previous.joined], [1, 1, 1]);
  assert.equal(overview.days.find((d) => d.day === "2001-06-14").joined, 1);

  const paid = await paidReport({ days: 7, now: THEN, withMembers: true });
  const joined = paid.steps.find((s) => s.step === "joined");
  assert.deepEqual([joined.people, joined.stopped], [1, 0]);
  assert.deepEqual(paid.steps.find((s) => s.step === "downloaded").list.map((p) => p.email), [mail("old")]);

  const messages = await messagesReport({ days: 7, now: THEN });
  assert.deepEqual(messages.totals, { received: 1, fromMembers: 1, paidWork: 1 }, "the test account's message is left out");
  const make = await makeReport({ now: THEN });
  assert.deepEqual(make.asked.search, [{ name: `${tag} gazebo`, count: 5, made: 0 }]);
  assert.deepEqual(make.asked.photo, [{ name: `${tag} piano`, count: 1, made: 0 }]);
  assert.deepEqual(make.asked.messages.map((m) => [m.name, m.count]), [["Office chairs", 1]]);

  const errors = await errorsReport({ days: 7, now: THEN });
  assert.deepEqual([errors.totals, errors.previous], [{ errors: 3, notFound: 8 }, { errors: 2, notFound: 4 }]);
  assert.deepEqual(errors.notFound, [{ path: `/${tag}/b`, count: 5 }, { path: `/${tag}/a`, count: 2 }]);
  assert.equal(errors.days.find((d) => d.day === "2001-06-14").errors, 3);
  assert.equal(errors.note, "1 solved in these days");
});

test("Google adds the overview's title and one job, and a silent Google does not hold it up", async () => {
  sell();
  const row = (keys, clicks, position = 3) => ({ keys: [keys].flat(), clicks, impressions: 50, position });
  const page = `https://www.sketchshaper.com/${tag}-plugins`;
  const query = async ({ startDate, dimensions }) => {
    const asked = dimensions.join("+");
    if (asked === "date") return ["01", "02", "09", "10", "15"].map((d) => row(`2001-06-${d}`, d > "08" ? 10 : 1));
    if (asked === "page") return startDate === "2001-06-09" ? [row(page, 9)] : [];
    if (asked === "query") return [row("office chair model", 1, 12), row("sketch shaper chair", 5, 12)];
    return [row(["office chair model", "https://www.sketchshaper.com/all-assets"], 1, 12)];
  };
  const answering = (slow) => searchReader({ query: (body) => new Promise((done) => setTimeout(done, slow, query(body))) });
  const job = { part: "promote", title: `Show 4 models on the /${tag}-plugins page`, why: "9 visits from Google", done: false };
  const promoted = (overview) => overview.jobs.find((j) => j.part === "promote");

  const overview = await overviewReport({ days: 7, now: THEN, gsc: answering(0) });
  assert.equal(overview.title, "Google visits are growing");
  assert.deepEqual(promoted(overview), job);

  const slow = answering(150);
  const first = await overviewReport({ days: 7, now: THEN, gsc: slow, wait: 20 });
  assert.deepEqual([first.title, promoted(first)], ["Paying members", undefined]);
  await new Promise((done) => setTimeout(done, 600)); // the read went on
  assert.deepEqual(promoted(await overviewReport({ days: 7, now: THEN, gsc: slow, wait: 20 })), job);

  const silent = searchReader({ query: () => new Promise(() => {}) }, { limit: 200 });
  const started = Date.now();
  assert.equal((await overviewReport({ days: 7, now: THEN, gsc: silent, wait: 50 })).title, "Paying members");
  assert.ok(Date.now() - started < 1500);

  const make = await makeReport({ now: THEN, gsc: answering(0) });
  assert.deepEqual(make.asked.google.map((g) => [g.name, g.count]), [["Office chairs", 50]]);
  assert.deepEqual(make.almost, [{ name: "office chair model", path: "/all-assets", place: 12, shown: 50 }]);
});

test("the checks answer within a few seconds and never call another company", async () => {
  sell();
  resetChecks();
  const started = Date.now();
  const { status, data } = await call("/checks");
  assert.equal(status, 200);
  assert.ok(Date.now() - started < 3500);
  assert.deepEqual(data.checks.map((c) => c.name), ["Website", "Server", "Database", "Search", "Photo search", "Polar", "Email"]);
  assert.ok(data.checks.every((c) => ["ok", "slow", "down", "off"].includes(c.state)));
  assert.equal(data.checks.find((c) => c.name === "Database").state, "ok");
  assert.equal(data.checks.find((c) => c.name === "Website").state, "down", "refused under tests");
});
