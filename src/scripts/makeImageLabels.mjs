// Run by a developer when the word list changes: `npm run search:labels`. Writes the text fingerprints photo search compares a picture with.
// The list below is the source of truth; the text model never runs on the server, only these vectors ship.
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { env, AutoTokenizer, SiglipTextModel } from "@huggingface/transformers";
import { normalize } from "../imageEmbedder/model.mjs";

env.cacheDir = fileURLToPath(new URL("../../.cache/models", import.meta.url));
env.allowRemoteModels = false; // the files are already in .cache/models

const MODEL_ID = "onnx-community/siglip2-base-patch16-224-ONNX";
const OUT = fileURLToPath(new URL("../modules/search/imageLabels.json", import.meta.url));

const HAVE = [
  "bed", "chair", "armchair", "office chair", "sofa", "table", "desk", "coffee table", "lamp", "pendant light", "wall lamp", "chandelier",
  "cabinet", "dresser", "bookshelf", "nightstand", "potted plant", "vase", "wall clock", "coffee machine", "vending machine", "refrigerator",
  "microwave oven", "tv stand", "wood texture", "stone wall", "brick wall", "concrete wall", "plaster wall", "tiles", "marble", "fabric",
  "leather", "soil", "asphalt", "metal sheet", "living room", "bedroom", "dining room",
];
// name: plural shown in "We don't have <plural> yet"
const MISSING = {
  mirror: "mirrors", cushion: "cushions", rug: "rugs", curtain: "curtains", window: "windows", door: "doors", "framed picture": "framed pictures",
  poster: "posters", whiteboard: "whiteboards", television: "TVs", "computer monitor": "computer monitors", laptop: "laptops",
  keyboard: "keyboards", fireplace: "fireplaces", radiator: "radiators", basket: "baskets", books: "books", towel: "towels",
  blanket: "blankets", stairs: "stairs", bicycle: "bicycles", "ceiling fan": "ceiling fans", bathtub: "bathtubs", toilet: "toilets",
};
const OFF = ["person", "animal", "vehicle", "food", "landscape", "city", "sports", "street sign"];

const labels = [
  ...HAVE.map((name) => ({ name, kind: "have" })),
  ...Object.entries(MISSING).map(([name, plural]) => ({ name, kind: "missing", plural })),
  ...OFF.map((name) => ({ name, kind: "off" })),
];

const tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID);
const model = await SiglipTextModel.from_pretrained(MODEL_ID, { dtype: "fp32" });

for (const label of labels) {
  const inputs = tokenizer([`a photo of a ${label.name}.`], { padding: "max_length", max_length: 64, truncation: true });
  const { pooler_output } = await model(inputs);
  label.vector = normalize(Array.from(pooler_output.data)).map((x) => Math.round(x * 1e5) / 1e5);
}

await writeFile(OUT, JSON.stringify(labels));
console.log(`wrote ${labels.length} labels to ${OUT}`);
