import http from "http";

// A stand-in for Polar's API, used only by tests. Its products carry the plan and period in their metadata,
// like the real ones. There is no sponsor-yearly product, and an archived duplicate of pro-monthly comes first.
export async function startFakePolar() {
  const calls = { checkouts: [], sessions: [], products: 0, auth: [], lists: [] };
  const state = { fail: false };
  const product = (plan, period, over = {}) => ({
    id: `prod-${plan}-${period}`,
    is_archived: false,
    metadata: { plan, period },
    ...over,
  });
  const products = [
    product("pro", "monthly", { id: "prod-pro-monthly-old", is_archived: true }),
    product("early_access", "monthly"),
    product("early_access", "yearly"),
    product("pro", "monthly"),
    product("pro", "yearly"),
    product("sponsor", "monthly"),
    { id: "prod-untagged", is_archived: false, metadata: {} },
  ];
  // What the admin's pages read; a test fills these, newest first
  const data = { orders: [], subscriptions: [], checkouts: [], products };

  const json = (res, status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readJson = (req) =>
    new Promise((resolve) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => resolve(data ? JSON.parse(data) : {}));
    });

  const server = http.createServer(async (req, res) => {
    calls.auth.push(req.headers.authorization);
    if (state.fail) return json(res, 500, { error: "boom" });
    const { pathname, searchParams } = new URL(req.url, "http://fake");
    const list = Object.hasOwn(data, pathname.slice(1, -1)) && data[pathname.slice(1, -1)];
    if (req.method === "GET" && list) {
      calls.lists.push(req.url);
      if (pathname === "/products/") calls.products += 1;
      const limit = Number(searchParams.get("limit")) || 10;
      const page = Number(searchParams.get("page")) || 1;
      return json(res, 200, {
        items: list.slice((page - 1) * limit, page * limit),
        pagination: { total_count: list.length, max_page: Math.ceil(list.length / limit) },
      });
    }
    if (req.method === "POST" && req.url === "/checkouts/") {
      const body = await readJson(req);
      calls.checkouts.push(body);
      return json(res, 201, { id: "co-1", url: `https://polar.test/checkout/${body.products[0]}` });
    }
    if (req.method === "POST" && req.url === "/customer-sessions/") {
      const body = await readJson(req);
      calls.sessions.push(body);
      return json(res, 201, { customer_portal_url: `https://polar.test/portal/${body.external_customer_id}` });
    }
    json(res, 404, { error: "not found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, state, data, close: () => server.close() };
}
