// Constants and pure helpers of the image embedder. Imports nothing heavy, so the API process can use it.
export const EMBED_MODEL = "siglip2-base-patch16-224-fp32"; // stored with each fingerprint; a different value means "redo"
export const DIMENSIONS = 768;

// RGBA to RGB, transparent parts become white, like the white background covers are shown on
export function flattenOnWhite(data, width, height) {
  const rgb = new Uint8ClampedArray(width * height * 3);
  for (let p = 0, q = 0; p < data.length; p += 4, q += 3) {
    const a = data[p + 3] / 255;
    rgb[q] = data[p] * a + 255 * (1 - a);
    rgb[q + 1] = data[p + 1] * a + 255 * (1 - a);
    rgb[q + 2] = data[p + 2] * a + 255 * (1 - a);
  }
  return rgb;
}

// Scale to length 1
export function normalize(vector) {
  const length = Math.hypot(...vector);
  return vector.map((x) => x / length);
}
