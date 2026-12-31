import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../db/prisma.mjs";
import { plainFields } from "./plainFields.mjs";
import categoryService from "../modules/category/category.service.mjs";
import subCategoryService from "../modules/sub-category/sub.category.service.mjs";
import pageService from "../modules/page/page.service.mjs";

// Uses the local dev database: throwaway rows, removed at the end
const name = `plain-test-${Date.now()}`;
const made = { category: [], page: [] };
test.after(async () => {
  for (const id of made.category) await prisma.category.deleteMany({ where: { id } });
  for (const id of made.page) await prisma.page.deleteMany({ where: { id } });
  await prisma.$disconnect();
});

test("only named fields with plain values pass", () => {
  const body = { name: "a", slug: null, order: 0, keywords: "", areas: { create: {} }, list: ["x"], other: "b" };
  assert.deepEqual(plainFields(body, ["name", "slug", "order", "keywords", "areas", "list", "missing", "toString"]), {
    name: "a", slug: null, order: 0, keywords: "",
  });
});

test("saving a category or sub-category never writes to other tables", async () => {
  const nested = { create: { name: `${name}-nested`, short_description: "x" } };
  const category = await categoryService.createCategory({ name, short_description: "x", sub_categories: nested });
  made.category.push(category.id);
  assert.equal(await prisma.subCategory.count({ where: { category_id: category.id } }), 0);

  const asset = { name, cover: "", resolution: "", size: "" };
  const sub = await subCategoryService.createSubCategory({
    name, short_description: "x", category_id: String(category.id), assets: { create: asset },
  });
  await prisma.asset.create({ data: { ...asset, sub_category_id: sub.id } });

  await subCategoryService.updateSubCategory(sub.id, { name: `${name}-b`, assets: { deleteMany: {} } });
  await categoryService.updateCategory(category.id, { name: `${name}-b`, sub_categories: { deleteMany: {} } });
  assert.equal((await prisma.category.findUnique({ where: { id: category.id } })).name, `${name}-b`);
  assert.equal((await prisma.subCategory.findUnique({ where: { id: sub.id } })).name, `${name}-b`);
  assert.equal(await prisma.asset.count({ where: { sub_category_id: sub.id } }), 1);
});

test("a file name sent as text is ignored", async () => {
  const files = [{ fieldname: "cover", filename: `${name}.png` }];
  const page = await pageService.createPage({ title: name, short_description: "x", content: "x", files });
  made.page.push(page.id);
  const after = await pageService.updatePage(page.id, { content: "y", cover: "other.png" });
  assert.deepEqual([after.content, after.cover], ["y", `${name}.png`]);
});
