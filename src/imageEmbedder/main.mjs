// Starts the image embedder process (`npm run embedder`, pm2 app "image-embedder").
// A separate file: pm2 loads scripts through its own wrapper, so a "was I run directly?" check never passes.
import "dotenv/config";
import { EMBED_MODEL } from "./model.mjs";
import { loadModel, embedBytes } from "./embed.mjs";
import { createEmbedderServer } from "./server.mjs";

await loadModel();
const port = Number(process.env.IMAGE_EMBEDDER_PORT) || 5055;
// Covers come from our own disk and may be big; visitors' photos are capped at 5 MB by the API route
createEmbedderServer({ embed: embedBytes, maxBytes: 20 * 1024 * 1024 }).listen(port, "127.0.0.1", () =>
  console.log(`[embedder] ready on 127.0.0.1:${port} (${EMBED_MODEL})`),
);
