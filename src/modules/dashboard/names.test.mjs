import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../db/prisma.mjs";
import { pageNames, sourceName } from "./names.mjs";

// Uses the local dev database: throwaway rows, removed at the end
const tag = `zz${String(Date.now()).replace(/\d/g, (d) => "abcdefghij"[d])}`;
const category = await prisma.category.create({ data: { name: `${tag} models`, short_description: "t" } });
const sub = await prisma.subCategory.create({ data: { name: `${tag} chairs `, short_description: "t", category_id: category.id } });
const asset = await prisma.asset.create({ data: { name: `${tag} lounge chair`, cover: "x.jpg", resolution: "x", size: "x", sub_category_id: sub.id } });
const text = { short_description: "t", cover: "x.jpg", content: "t" };
const page = await prisma.page.create({ data: { slug: tag, title: `${tag} help`, ...text } });
const blog = await prisma.blog.create({
  data: {
    title: `${tag} news`, name: "n", short_description: "t", paragraph_one: "t", paragraph_two: "t", paragraph_three: "t",
    image: "x.jpg", bgImage: "x.jpg", back_link: "x",
  },
});

test.after(async () => {
  await prisma.category.delete({ where: { id: category.id } });
  await prisma.page.delete({ where: { id: page.id } });
  await prisma.blog.delete({ where: { id: blog.id } });
  await prisma.$disconnect();
});

test("one name for each place people come from", () => {
  const names = {
    Direct: [null, "direct"],
    Google: ["google.com", "www.google.co.uk", "google.com.bd", "news.google.com", "google", "com.google.android.googlequicksearchbox"],
    Bing: ["bing.com", "cn.bing.com"],
    YouTube: ["youtube", "m.youtube.com", "youtu.be"],
    "ChatGPT and other AI": ["chatgpt.com", "chat.openai.com", "gemini.google.com", "perplexity.ai", "claude.ai", "copilot.microsoft.com"],
    Facebook: ["facebook.com", "l.facebook.com", "lm.facebook.com", "fb"],
    Instagram: ["instagram.com", "l.instagram.com", "ig"],
    Pinterest: ["pinterest.com", "in.pinterest.com", "pinterest.co.uk", "pin.it"],
    "Other websites": ["example.com", "notgoogle.com", "mygoogle.example.com", "newsletter"],
  };
  for (const [name, sources] of Object.entries(names)) {
    for (const source of sources) assert.equal(sourceName(source), name, `${source}`);
  }
});

test("pages are named by what their address points to", async () => {
  const expected = {
    "/": "Home",
    "/pricing": "Pricing",
    "/all-assets/": "All models",
    "/search-by-photo": "Photo search",
    [`/models-${category.id}`]: `${tag} models`,
    [`/models-${category.id}/chairs-${sub.id}`]: `${tag} chairs`,
    [`/models/chairs/lounge-chair-${asset.id}`]: `${tag} lounge chair`,
    [`/blog/news-${blog.id}`]: `${tag} news`,
    [`/pages/help-${page.id}`]: `${tag} help`,
    "/textures/wood/oak-texture": "/textures/wood/oak-texture",
    "/models/chairs/gone-999999999": "/models/chairs/gone-999999999",
    "/a/b/c/d-1": "/a/b/c/d-1",
  };
  assert.deepEqual(Object.fromEntries(await pageNames(Object.keys(expected))), expected);
  assert.equal((await pageNames([])).size, 0);
});
