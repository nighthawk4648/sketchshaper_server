import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import indexRouter from "./index.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { AREAS, adminView, cleanAreas } from "../../modules/admin/access.mjs";
import { ADMIN_COOKIE, createSession } from "../../utils/session.mjs";

// Walks every route of the real router. All handlers are replaced by a stand-in first and every id is one no row has,
// so nothing real is read, changed or deleted: only the checks in front of the handlers run.
// Uses the local dev database for throwaway admins, removed at the end with what they left in the history.
const prefix = `access-test-${Date.now()}`;
console.error = () => {};

// The addresses routers are mounted at; a new router has to be added here and classified below
const MOUNTS = [
  "/health", "/admins", "/sliders", "/categories", "/sub-categories", "/assets", "/pages", "/general", "/social",
  "/innovative", "/supportedBy", "/blogs", "/gallery", "/auth", "/google", "/patreon", "/polar", "/team", "/members",
  "/photo-searches", "/site-stats", "/text-images", "/payments", "/extension-downloads", "/extension", "/contact", "/dashboard", "/site-events",
  "/popup",
];

// The areas table of the plan: writes and the admin-only reads
const AREA_OF = {
  "/assets": ["catalog"],
  "/categories": ["catalog"],
  "/sub-categories": ["catalog"],
  "/blogs": ["content"],
  "/sliders": ["content"],
  "/popup": ["content"],
  "/gallery": ["content"],
  "/supportedBy": ["content"],
  "/pages": ["content"],
  "/social": ["content"],
  "/innovative": ["content"],
  "/general/about-us": ["content"],
  "/general/site": ["settings"],
  "/members": ["members"],
  "/payments": ["members"],
  "/dashboard": ["dashboard"],
  "/contact": ["messages"],
  "/photo-searches/:id/thumb": ["photos", "members"], // listed before the router's rule, which it would also match
  "/photo-searches": ["photos"],
  "/extension-downloads": ["settings"],
  "/text-images": ["catalog", "content"],
};

// Reads only an admin may do; every other GET is public
const ADMIN_READS = [/^\/assets\/stats$/, /^\/(gallery|sliders)\/all$/, /^\/(popup|social|supportedBy)\/edit$/, /^\/general\/site\/edit$/, /^\/(admins|contact|dashboard|members|payments|photo-searches)(\/|$)/];

// Writes anyone, or a signed-in site member, may do
const PUBLIC_WRITES = new Set([
  "POST /search/image",
  "POST /admins/login",
  "POST /admins/logout",
  "POST /admins/forgot-password",
  "POST /admins/link",
  "POST /admins/set-password",
  ...["register", "login", "logout", "profile", "marketing", "change-password", "verify-email", "resend-verification", "forgot-password", "reset-password"].map((p) => `POST /auth/${p}`),
  "POST /polar/checkout",
  "POST /polar/portal",
  "POST /polar/webhook",
  "POST /team",
  "DELETE /team/:id",
  "POST /team/:id/resend",
  "POST /extension-downloads/increment",
  "POST /extension/start",
  "POST /extension/approve",
  "POST /extension/logout",
  "POST /contact",
  "POST /site-events",
]);

function routesOf(router, base = "") {
  const found = [];
  for (const layer of router.stack) {
    if (layer.route) {
      const path = (base + layer.route.path).replace(/(.)\/$/, "$1");
      for (const method of Object.keys(layer.route.methods)) {
        assert.notEqual(method, "_all", `${path} answers every method`);
        found.push({ method: method.toUpperCase(), path, route: layer.route });
      }
    } else if (layer.handle.stack) {
      const mount = layer.slash ? "" : MOUNTS.find((m) => layer.match(m));
      assert.ok(mount !== undefined, "a router is mounted at an address this test does not know");
      found.push(...routesOf(layer.handle, base + mount));
    }
  }
  return found;
}

const routes = routesOf(indexRouter);

// The last handler of each route answers instead of the real one; the checks before it stay
for (const { method, route } of routes) {
  const own = route.stack.filter((layer) => layer.method === method.toLowerCase());
  own.at(-1).handle = (req, res) => res.json({ reached: true });
}

// What one route asks for, or null when it is public
function ruleFor({ method, path }) {
  const name = `${method} ${path}`;
  if (method === "GET" ? !ADMIN_READS.some((read) => read.test(path)) : PUBLIC_WRITES.has(name)) return null;
  if (path === "/admins/me" || name === "POST /admins/change-password") return {};
  if (path === "/admins" || path.startsWith("/admins/")) return { full: true };
  const key = Object.keys(AREA_OF).find((p) => path === p || path.startsWith(`${p}/`));
  assert.ok(key, `${name} is not classified: give it an area, or add it to the public writes`);
  const removes =
    (method === "DELETE" && path !== "/assets/cancel/:uploadSessionId") || ["POST /gallery/delete", "POST /photo-searches/delete"].includes(name);
  return { areas: AREA_OF[key], removes };
}

// The status each account should get
function expected(rule, account) {
  if (!account) return 401;
  if (rule.full && !account.full_access) return 403;
  if (account.full_access) return 200;
  if (rule.areas && !rule.areas.some((area) => account.areas.split(",").includes(area))) return 403;
  return rule.removes && !account.can_delete ? 403 : 200;
}

const accounts = [
  { name: "full", full_access: true, areas: "", can_delete: false },
  { name: "nothing", full_access: false, areas: "", can_delete: true },
  ...AREAS.flatMap((area) => [
    { name: area, full_access: false, areas: area, can_delete: false },
    { name: `${area} with delete`, full_access: false, areas: area, can_delete: true },
  ]),
];

for (const [i, account] of accounts.entries()) {
  const { name, ...access } = account;
  const user = await prisma.user.create({ data: { email: `${prefix}-${i}@example.test`, password: "x", ...access } });
  const { token } = await createSession({ kind: "admin", adminId: user.id, ttlMs: 10 * 60_000 }, { ip: "1.1.1.1", get: () => "t" });
  account.cookie = `${ADMIN_COOKIE}=${token}`;
}
const byName = (name) => accounts.find((account) => account.name === name);

const app = express();
app.use(express.json());
app.use((req, res, next) => ((req.body ??= {}), next()));
app.use("/api", indexRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;

test.after(async () => {
  server.close();
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } });
  await prisma.adminLog.deleteMany({ where: { admin_name: { startsWith: prefix } } });
  await prisma.$disconnect();
});

let visitor = 0; // each request from its own address, so no rate limit answers instead of the check
async function status(method, path, account) {
  visitor += 1;
  const res = await fetch(`${origin}/api${path}`, {
    method,
    headers: { "cf-connecting-ip": `test-${visitor}`, ...(account && { Cookie: account.cookie }) },
  });
  await res.arrayBuffer();
  return res.status;
}

const fill = (path) => path.replace(/:\w+/g, "999999999");
const adminRoutes = routes.map((route) => ({ ...route, rule: ruleFor(route) })).filter((route) => route.rule);

test("the walk finds the whole router", () => {
  const names = new Set(routes.map((r) => `${r.method} ${r.path}`));
  for (const name of ["DELETE /assets/:id", "POST /gallery/delete", "PUT /members/:id/test", "GET /contact/:id/attachment", "POST /admins/:id/invite"]) {
    assert.ok(names.has(name), name);
  }
  for (const name of PUBLIC_WRITES) assert.ok(names.has(name), `${name} is on the allow-list but is not a route`);
  assert.ok(adminRoutes.length > 60, `only ${adminRoutes.length} admin routes`);
});

test("every admin route: 401 without a login, 403 without the area or the delete right, else let through", async () => {
  const wrong = [];
  for (const { method, path, rule } of adminRoutes) {
    for (const account of [null, ...accounts]) {
      const got = await status(method, fill(path), account);
      const want = expected(rule, account);
      if (got !== want) wrong.push(`${method} ${path} as ${account?.name ?? "nobody"}: ${got}, expected ${want}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("another spelling of an address does not get around a check", async () => {
  const wrong = [];
  for (const { method, path, rule } of adminRoutes) {
    const filled = fill(path);
    const area = rule.areas?.[0];
    const who = [null, byName("nothing"), ...(area ? [byName(area)] : [])];
    // Express treats these two as the same address, so the same rule applies
    for (const variant of [filled.toUpperCase(), `${filled}/`]) {
      for (const account of who) {
        const got = await status(method, variant, account);
        const want = expected(rule, account);
        if (got !== want) wrong.push(`${method} ${variant} as ${account?.name ?? "nobody"}: ${got}, expected ${want}`);
      }
    }
    // Doubled slashes may reach nothing, but never a handler that should be closed
    for (const variant of [filled.replace(/\/(?=[^/]*$)/, "//"), `/${filled}`]) {
      for (const account of who) {
        const got = await status(method, variant, account);
        if (got === 200 && expected(rule, account) !== 200) wrong.push(`${method} ${variant} as ${account?.name ?? "nobody"} got through`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test("public writes need no admin login", () => {
  for (const route of routes.filter((r) => r.method !== "GET" && PUBLIC_WRITES.has(`${r.method} ${r.path}`))) {
    assert.equal(ruleFor(route), null);
  }
});

test("a refused admin is told why", async () => {
  const res = await fetch(`${origin}/api/members`, { headers: { Cookie: byName("catalog").cookie } });
  assert.deepEqual(await res.json(), { status: "error", code: 403, message: "You do not have access to this." });
});

test("adminView gives full access everything and drops unknown keys", () => {
  const row = { id: 1, email: "a@example.test", name: null };
  assert.deepEqual(adminView({ ...row, full_access: true, areas: "", can_delete: false, password: "hash" }), {
    id: 1, name: null, email: "a@example.test", fullAccess: true, areas: AREAS, canDelete: true,
  });
  assert.deepEqual(adminView({ ...row, full_access: false, areas: "settings,nope,catalog", can_delete: false }), {
    id: 1, name: null, email: "a@example.test", fullAccess: false, areas: ["catalog", "settings"], canDelete: false,
  });
  assert.deepEqual(cleanAreas(["photos", "content", "photos", "x"]), ["content", "photos"]);
  assert.deepEqual(cleanAreas("content"), []);
});
