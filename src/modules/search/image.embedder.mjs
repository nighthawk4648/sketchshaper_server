// Client of the image embedder process. Errors carry a code: embedder_busy, embedder_down or unreadable.
import { config } from "../../config/config.mjs";
import { DIMENSIONS } from "../../imageEmbedder/model.mjs";

const fail = (code) => Object.assign(new Error(code), { code }); // never the image or the server's text

export async function embedImage(buffer) {
  let res;
  try {
    res = await fetch(`${config.image_embedder_url}/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: buffer,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw fail("embedder_down");
  }
  if (res.status === 503) throw fail("embedder_busy");
  if ([400, 413, 422].includes(res.status)) throw fail("unreadable"); // 413: too big to embed; skip it, the server is fine
  if (!res.ok) throw fail("embedder_down");
  try {
    const { model, vector } = await res.json();
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) throw new Error("bad vector"); // one bad vector would fail a whole index task
    return { model, vector };
  } catch {
    throw fail("embedder_down");
  }
}

export const embedderHealthy = () =>
  fetch(`${config.image_embedder_url}/health`, { signal: AbortSignal.timeout(2000) }).then((res) => res.ok, () => false);
