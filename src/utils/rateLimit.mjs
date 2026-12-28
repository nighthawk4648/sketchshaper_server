// shortcut: counts live in this process's memory, fine for one pm2 instance, move to the database or Redis if the API ever runs on several.
export function rateLimiter({ windowMs, max, key }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }, windowMs);
  timer.unref();

  return (req, res, next) => {
    let k = key(req);
    if (k.length > 300) k = "too long"; // a typed address can be a megabyte long, and keys stay in memory
    const now = Date.now();
    const entry = hits.get(k);
    if (!entry || entry.resetAt <= now) {
      hits.set(k, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({
        status: "error",
        code: 429,
        message: "Too many attempts. Please wait a few minutes and try again.",
      });
    }
    next();
  };
}

// Behind Cloudflare the real visitor address is in CF-Connecting-IP
export const clientIp = (req) =>
  req.get("cf-connecting-ip") ||
  req.get("x-forwarded-for")?.split(",")[0].trim() ||
  req.ip ||
  "unknown";

// Who a limit counts: one home gets a whole IPv6 block, so its first four groups are one visitor ("::" stands for groups of zeros)
export const visitor = (req) => {
  const ip = clientIp(req);
  return ip.includes(":") ? ip.split("::")[0].split(":").slice(0, 4).join(":") || ip : ip;
};
