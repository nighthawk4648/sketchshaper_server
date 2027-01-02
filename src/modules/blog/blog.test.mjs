import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { prisma } from "../../db/prisma.mjs";
import blogsRouter from "../../routes/api/blog.route.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";

// Uses the local dev database: throwaway posts, removed at the end
const stamp = Date.now();
const app = express();
app.use("/api/blogs", blogsRouter);
app.use(globalErrorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}/api/blogs`;
const realError = console.error;
const ids = [];

test.after(async () => {
  server.close();
  console.error = realError;
  await prisma.blog.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

const fields = {
  title: `Blog Test ${stamp}`, name: "t", short_description: "t",
  paragraph_one: "", paragraph_two: "", paragraph_three: "", back_link: "",
};
async function send(method, path, changes) {
  const body = new FormData();
  for (const [key, value] of Object.entries({ ...fields, ...changes })) if (value !== undefined) body.append(key, value);
  const res = await fetch(base + path, { method, body });
  const { data } = await res.json();
  if (method === "POST" && data?.id) ids.push(data.id);
  return { status: res.status, data };
}

test("a new post takes the typed address, or one made from the title", async () => {
  const typed = await send("POST", "", { slug: `My Address! ${stamp}` });
  assert.equal(typed.status, 201);
  assert.equal(typed.data.slug, `my-address-${stamp}`);
  assert.equal((await send("POST", "", { slug: "" })).data.slug, `blog-test-${stamp}`);
});

test("a new title keeps the address, a new address changes it, no address leaves it alone", async () => {
  const [id] = ids;
  const kept = await send("PUT", `/${id}`, { title: "Renamed", slug: `my-address-${stamp}` });
  assert.equal(kept.data.title, "Renamed");
  assert.equal(kept.data.slug, `my-address-${stamp}`);
  assert.equal((await send("PUT", `/${id}`, { slug: `other-${stamp}` })).data.slug, `other-${stamp}`);
  assert.equal((await send("PUT", `/${id}`, { slug: undefined })).data.slug, `other-${stamp}`);
});

test("an address in use is refused", async () => {
  console.error = () => {};
  const res = await send("PUT", `/${ids[0]}`, { slug: `blog-test-${stamp}` });
  console.error = realError;
  assert.equal(res.status, 409);
});

test("an address with an id no post can have is not found, never a server error", async () => {
  console.error = () => {};
  for (const id of ["abc", "9999999999999999999", "2147483648"]) {
    assert.equal((await send("PUT", `/${id}`)).status, 404, `PUT ${id}`);
    for (const method of ["GET", "DELETE"]) {
      assert.equal((await fetch(`${base}/${id}`, { method })).status, 404, `${method} ${id}`);
    }
  }
  console.error = realError;
});
