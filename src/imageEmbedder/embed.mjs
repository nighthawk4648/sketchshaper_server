// Loads SigLIP2 (image part) and turns a picture into a fingerprint. Imports transformers, so only the embedder process loads this.
import { fileURLToPath } from "node:url";
import { env, pipeline, RawImage } from "@huggingface/transformers";
import sharp from "sharp";
import { DIMENSIONS, flattenOnWhite, normalize } from "./model.mjs";

let extractor; // the loaded model, kept so it loads only once

export async function loadModel() {
  env.cacheDir = fileURLToPath(new URL("../../.cache/models", import.meta.url));
  extractor ??= await pipeline("image-feature-extraction", "onnx-community/siglip2-base-patch16-224-ONNX", {
    dtype: "fp32",
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  });
}

const MAX_PIXELS = 50_000_000; // a small file can unpack to gigabytes; 50 MP still fits any phone photo

export async function embedBytes(buffer) {
  let image;
  try {
    const { width, height } = await sharp(buffer).metadata(); // reads the header only
    if (!(width * height <= MAX_PIXELS)) throw new Error("too many pixels");
    image = await RawImage.fromBlob(new Blob([buffer]));
  } catch {
    throw Object.assign(new Error("unreadable image"), { code: "unreadable" }); // never carry the bytes or the decoder's text
  }
  if (image.channels === 4) image = new RawImage(flattenOnWhite(image.data, image.width, image.height), image.width, image.height, 3);
  else image = image.rgb();
  const out = await extractor(image, { pool: true });
  return normalize(Array.from(out.data.slice(0, DIMENSIONS)));
}
