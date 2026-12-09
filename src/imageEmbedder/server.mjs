// The image embedder: a small local HTTP server, one fingerprint at a time. Run with `npm run embedder`.
import "dotenv/config";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { EMBED_MODEL } from "./model.mjs";

const send = (res, status, body) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

// Resolves with the body, or null as soon as it is over maxBytes (the rest is not read)
const readBody = (req, maxBytes) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.pause();
        resolve(null);
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

export function createEmbedderServer({ embed, maxWaiting = 8, maxBytes = 5 * 1024 * 1024 }) {
  let tail = Promise.resolve();
  let waiting = 0; // jobs queued behind the one running
  const enqueue = (job) => {
    waiting++;
    const result = tail.then(() => {
      waiting--;
      return job();
    });
    tail = result.catch(() => {});
    return result;
  };

  async function embedRoute(req, res) {
    const body = await readBody(req, maxBytes);
    if (!body) {
      res.once("finish", () => req.destroy());
      return send(res, 413, { error: "too large" });
    }
    if (!body.length) return send(res, 400, { error: "empty body" });
    if (waiting >= maxWaiting) return send(res, 503, { error: "busy" });
    try {
      send(res, 200, { model: EMBED_MODEL, vector: await enqueue(() => embed(body)) });
    } catch (error) {
      if (error.code === "unreadable") return send(res, 422, { error: "unreadable image" });
      console.error(`[embedder] failed: ${error.message}`); // never the body
      send(res, 500, { error: "embedding failed" });
    }
  }

  return http.createServer(async (req, res) => {
    try {
      const path = req.url.split("?")[0];
      if (req.method === "GET" && path === "/health") return send(res, 200, { ok: true, model: EMBED_MODEL });
      if (req.method === "POST" && path === "/embed") return await embedRoute(req, res);
      send(res, 404, { error: "not found" });
    } catch {
      if (!res.headersSent) send(res, 500, { error: "embedding failed" });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadModel, embedBytes } = await import("./embed.mjs"); // loaded here so tests of this file never load the model
  await loadModel();
  const port = Number(process.env.IMAGE_EMBEDDER_PORT) || 5055;
  // Covers come from our own disk and may be big; visitors' photos are capped at 5 MB by the API route
  createEmbedderServer({ embed: embedBytes, maxBytes: 20 * 1024 * 1024 }).listen(port, "127.0.0.1", () => console.log(`[embedder] ready on 127.0.0.1:${port} (${EMBED_MODEL})`));
}
