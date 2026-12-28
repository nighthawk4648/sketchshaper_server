import { visitor } from "../../utils/rateLimit.mjs";

// shortcut: counts live in this process's memory, a restart forgets them; move to the database or Redis if the API ever runs on several.
export function messageLimit({ windowMs, max }) {
  const senders = new Map(); // visitor → { saved, arriving, resetAt }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of senders) if (entry.resetAt <= now && !entry.arriving) senders.delete(key);
  }, windowMs);
  timer.unref();

  return (req, res, next) => {
    const key = visitor(req);
    const now = Date.now();
    let entry = senders.get(key);
    if (!entry) senders.set(key, (entry = { saved: 0, arriving: 0, resetAt: 0 }));
    if (entry.resetAt <= now) Object.assign(entry, { saved: 0, resetAt: now + windowMs });

    // Messages still on their way count too, so many sent at the same moment cannot all get through
    if (entry.saved + entry.arriving >= max) {
      const minutes = Math.ceil((entry.resetAt - now) / 60_000);
      res.set("Retry-After", String(Math.ceil((entry.resetAt - now) / 1000)));
      return res.status(429).json({
        status: "error",
        code: 429,
        message: `You have sent ${max} messages. You can send another one in ${minutes} ${minutes === 1 ? "minute" : "minutes"}, or contact us on WhatsApp.`,
      });
    }

    entry.arriving += 1;
    res.on("close", () => {
      entry.arriving -= 1;
      // Hanging up after the whole message has arrived does not stop it from being saved, so that counts as sent
      if (res.statusCode === 201 || (req.complete && !res.headersSent)) {
        entry.saved += 1;
        entry.resetAt = Date.now() + windowMs;
      }
    });
    next();
  };
}
