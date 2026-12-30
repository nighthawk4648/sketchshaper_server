import test from "node:test";
import assert from "node:assert/strict";
import { TOPICS, groupWords, isBrand } from "./topics.mjs";

const topicOf = (text) => TOPICS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;

test("a word goes to the first topic that fits", () => {
  const cases = {
    "vray sofa material": "V-Ray materials", "v-ray materials free": "V-Ray materials", "office chair": "Office chairs",
    "wooden chair": "Chairs", "table lamp": "Lights", "light oak": "Wood", "sofa bed": "Sofas", "bedside table": "Tables",
    "bedroom": null, "kitchen cabinet": "Kitchens", "bathroom tiles": "Tiles", "bookshelf": "Storage and wardrobes",
    "house plant": "Plants and trees", "street tree": "Plants and trees", "treeforge": null, "street": null,
    "windows 10": null, "window frame": "Windows", "warehouse": null, "modern house": "Houses", "tv stand": "Storage and wardrobes",
    "tv": "Electronics", "car": "Cars", "carpet": "Decoration", "human figure": "People",
  };
  for (const [text, topic] of Object.entries(cases)) assert.equal(topicOf(text), topic, text);
  assert.equal(TOPICS.length, 28);
});

const assets = [
  { name: "Arden sofa", sub: "Sofa" }, { name: "Corner couch", sub: "Living" }, { name: "Oak Bookshelf", sub: "Storages" },
  { name: "Gazebo", sub: "Outdoor" },
];

test("words are counted by topic, with what has been made of it", () => {
  const rows = [{ word: "Sofa", count: 3 }, { word: "couch", count: 2 }, { word: "gazebo", count: 4 }, { word: "piano", count: 1 }];
  assert.deepEqual(groupWords(rows, assets), [
    { name: "Sofas", count: 5, made: 2 },
    { name: "gazebo", count: 4, made: 1 },
    { name: "piano", count: 1, made: 0 },
  ]);
  assert.deepEqual(groupWords(rows, assets, { onlyTopics: true }), [{ name: "Sofas", count: 5, made: 2 }]);
  assert.deepEqual(groupWords([], assets), []);
  assert.deepEqual(groupWords([{ word: "wardrobe", count: 1 }], assets), [{ name: "Storage and wardrobes", count: 1, made: 1 }]);
});

test("the brand is known however it is typed", () => {
  for (const word of ["sketchshaper", "Sketch Shaper plugins", "sketshap", "sketch shap"]) assert.ok(isBrand(word), word);
  for (const word of ["sketchup shapes", "sketch shade", "shaper bender"]) assert.ok(!isBrand(word), word);
});
