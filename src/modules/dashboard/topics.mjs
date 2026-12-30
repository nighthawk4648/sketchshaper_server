// What people look for, put into topics. The first match wins, so things come before what they are made of. Pure.
export const TOPICS = [
  ["V-Ray materials", /\bv[- ]?ray|vrmat/],
  ["Office chairs", /office chair|desk chair/],
  ["Chairs", /chair|stool|\bbench/],
  ["Sofas", /sofa|couch|sectional|settee/],
  ["Lights", /lamp|chandelier|pendant|sconce|lighting|\blights\b|(?:ceiling|wall|floor|table) light/],
  ["Plants and trees", /plant|\btrees?\b(?! ?forge)|flower|shrub|cactus|monstera|ficus|alocasia|olive/],
  ["Vases", /\bvases?\b/],
  ["Tiles", /\btiles?\b|terrazzo/],
  ["Kitchens", /kitchen/],
  ["Bathrooms", /bathroom|bathtub|toilet|shower|\bsinks?\b|wash ?basin/],
  ["Storage and wardrobes", /storage|wardrobe|closet|cabinet|cupboard|shelf|shelves|shelving|bookcase|dresser|drawer|sideboard|tv (?:unit|stand)/],
  ["Desks", /\bdesks?\b|workstation/],
  ["Tables", /\btables?\b|nightstand/],
  ["Beds", /\bbeds?\b/],
  ["Doors", /\bdoors?\b/],
  ["Windows", /\bwindows?\b(?! (?:7|8|10|11)\b)/],
  ["Stairs", /\bstairs?\b|staircase/],
  ["Curtains", /curtain|\bdrapes?\b|\bblinds?\b/],
  ["Electronics", /electronic|television|\btv\b|computer|laptop|monitor|keyboard|fridge|refrigerator|microwave|washing machine|\bfans?\b/],
  ["Cars", /\bcars?\b|vehicle|truck/],
  ["People", /\bpeople\b|\bpersons?\b|\bhumans?\b|\bm[ae]n\b|\bwom[ae]n\b/],
  ["Marble", /marble/],
  ["Wood", /wood|\boak\b|walnut|timber|parquet|plank/],
  ["Brick", /brick/],
  ["Concrete", /concrete|cement/],
  ["Fabric", /fabric|leather|velvet|linen|cloth texture|upholster/],
  ["Houses", /\bhouses?\b|\bvillas?\b|floor plan|\bbuildings?\b/],
  ["Decoration", /decor|\brugs?\b|carpet|mirror|painting|picture frame|sculpture|statue|clock|cushion|pillow/],
];

// Someone looking for Sketch shaper itself
export const isBrand = (word) => /sketchshap|sketshap/.test(word.toLowerCase().replace(/\s/g, ""));

// `rows` are [{word, count}], `assets` [{name, sub}]. A word without a topic stays itself, unless `onlyTopics`.
// `made` counts the assets whose name or sub-category is about the same thing.
export function groupWords(rows, assets, { onlyTopics = false } = {}) {
  const counts = new Map(); // name -> {count, topic pattern}
  for (const { word, count } of rows) {
    const text = word.toLowerCase();
    const topic = TOPICS.find(([, pattern]) => pattern.test(text));
    if (!topic && onlyTopics) continue;
    const name = topic?.[0] ?? text;
    const row = counts.get(name) || { count: 0, pattern: topic?.[1] };
    row.count += count;
    counts.set(name, row);
  }
  const texts = assets.map((a) => [a.name.toLowerCase(), a.sub.toLowerCase()]);
  return [...counts]
    .map(([name, { count, pattern }]) => {
      const about = (text) => (pattern ? pattern.test(text) : text.includes(name));
      return { name, count, made: texts.filter((pair) => pair.some(about)).length };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
