import { setTimeout as sleep } from "timers/promises";

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

// Lets running saves and uploads finish before the server leaves; until then pages still load, but new saves are refused
export function cleanStop({ maxMs = 10_000, afterMs = 3_000 } = {}) {
  let running = 0;
  let lastEnd = 0;
  let stopping = false;

  const countWrites = (req, res, next) => {
    if (READS.has(req.method)) return next();
    if (stopping) {
      return res.status(503).json({ status: "error", code: 503, message: "The server is restarting. Please try again in a moment." });
    }
    running += 1;
    res.on("close", () => {
      running -= 1;
      lastEnd = Date.now();
    });
    next();
  };

  // afterMs: what goes on after the connection ends, like the website refresh, a mail, or a save whose browser has gone.
  // Downloads are not waited for: browsers resume them
  const stop = async () => {
    stopping = true;
    const deadline = Date.now() + maxMs;
    while ((running || Date.now() - lastEnd < afterMs) && Date.now() < deadline) await sleep(50);
  };

  return { countWrites, stop };
}
