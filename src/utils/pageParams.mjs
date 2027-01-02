const MAX_LIMIT = 10000; // the admin's "View All"
const MAX_SKIP = 2147483647; // (page - 1) * limit has to stay a 32-bit number

// ?page and ?limit as numbers a query can take: nonsense means the first page and 10 a page
export function pageParams({ page, limit } = {}) {
  const asked = parseInt(limit);
  const take = asked > 0 ? Math.min(asked, MAX_LIMIT) : 10;
  return { page: Math.min(Math.max(parseInt(page) || 1, 1), Math.floor(MAX_SKIP / take) + 1), limit: take };
}
