import * as client from "../polar/polar.client.mjs";

// Orders, subscriptions and checkouts as Polar has them, kept in memory so the admin pages stay quick
const KEEP_MS = 5 * 60 * 1000;
const RETRY_MS = 30 * 1000;

let saved = null; // the last good read
let reading = null; // shared by requests that arrive while it runs
let failedAt = 0;

export function resetPolarData() {
  saved = reading = null;
  failedAt = 0;
}

// Every page of a list, one after another; `enough` can end it early
async function readAll(list, enough) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const answer = await list(page);
    items.push(...answer.items);
    if (!answer.items.length || page >= answer.pagination.max_page || enough?.(answer.items)) {
      // A row that arrives between two pages pushes the last one onto the next page, so it comes twice
      return [...new Map(items.map((item) => [item.id, item])).values()];
    }
  }
}

async function read() {
  const yearAgo = new Date();
  yearAgo.setUTCFullYear(yearAgo.getUTCFullYear() - 1);
  const tooOld = (checkout) => Date.parse(checkout?.created_at) < yearAgo.getTime();
  const [orders, subscriptions, checkouts, products] = await Promise.all([
    readAll(client.listOrders),
    readAll(client.listSubscriptions),
    readAll(client.listCheckouts, (items) => tooOld(items.at(-1))),
    readAll(client.listAllProducts),
  ]);
  // A checkout's product comes without its metadata (the plan and period), so it is looked up by id
  const metadata = new Map();
  for (const p of [...products, ...orders.map((o) => o.product), ...subscriptions.map((s) => s.product)]) {
    if (p?.id && p.metadata) metadata.set(p.id, p.metadata);
  }
  return {
    orders,
    subscriptions,
    checkouts: checkouts
      .filter((c) => !tooOld(c))
      .map((c) => ({ ...c, product: { ...c.product, metadata: metadata.get(c.product_id) || {} } })),
    at: new Date(),
  };
}

export async function polarData() {
  if (saved && Date.now() - saved.at < KEEP_MS) return { ...saved, stale: false };
  try {
    // Just after a failure Polar is left alone, so pages do not each wait for a timeout
    if (Date.now() - failedAt < RETRY_MS) throw new client.PolarApiError();
    reading ??= read()
      .then((data) => (saved = data))
      .catch((error) => {
        failedAt = Date.now();
        if (error instanceof client.PolarApiError) throw error;
        console.error("Polar read failed:", error.message);
        throw new client.PolarApiError();
      })
      .finally(() => (reading = null));
    return { ...(await reading), stale: false };
  } catch (error) {
    if (saved) return { ...saved, stale: true };
    throw error;
  }
}
