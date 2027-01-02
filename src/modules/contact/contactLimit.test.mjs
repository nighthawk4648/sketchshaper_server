import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import net from "net";
import path from "path";
import express from "express";
import { Writable } from "stream";
import { setTimeout as sleep } from "timers/promises";
import { prisma } from "../../db/prisma.mjs";
import contactRouter from "../../routes/api/contact.route.mjs";
import globalErrorHandler from "../../middlewares/errors/globalErrorHandler.mjs";
import { PRIVATE_CONTACT_DIR } from "../../middlewares/uploads/contactUpload.mjs";
import { messageLimit } from "./contactLimit.mjs";

// Uses the local dev database for the real contact form; its rows and files are removed at the end
const email = `contact-limit-${Date.now()}@example.test`;
const servers = [];
const listen = (app) => {
  const server = app.listen(0);
  servers.push(server);
  return server.address().port;
};
console.error = () => {};

test.after(async () => {
  for (const server of servers) server.close();
  for (const row of await prisma.contactMessage.findMany({ where: { email } })) {
    if (row.attachment_file) fs.rmSync(path.join(PRIVATE_CONTACT_DIR, row.attachment_file), { force: true });
  }
  await prisma.contactMessage.deleteMany({ where: { email } });
  await prisma.$disconnect();
});

// A form that answers what the test asks for, behind a limit of its own
function limited(options) {
  const app = express();
  app.post("/", messageLimit(options), async (req, res) => {
    await sleep(Number(req.query.ms || 0));
    res.status(Number(req.query.status || 201)).end();
  });
  const port = listen(app);
  return (ip, query = "", signal) =>
    fetch(`http://127.0.0.1:${port}/${query}`, { method: "POST", headers: { "cf-connecting-ip": ip }, signal });
}
const statuses = async (...requests) => {
  const codes = [];
  for (const request of requests) codes.push((await request()).status);
  return codes;
};
const HALF_HOUR = 30 * 60 * 1000;

test("the third message is refused with the minutes to wait; another address is free", async () => {
  const send = limited({ windowMs: HALF_HOUR, max: 2 });
  assert.deepEqual(await statuses(() => send("10.1.0.1"), () => send("10.1.0.1")), [201, 201]);
  const third = await send("10.1.0.1");
  assert.equal(third.status, 429);
  const retry = Number(third.headers.get("retry-after"));
  assert.ok(retry > 1790 && retry <= 1800, `retry after ${retry}`);
  assert.deepEqual(await third.json(), {
    status: "error",
    code: 429,
    message: "You have sent 2 messages. You can send another one in 30 minutes, or contact us on WhatsApp.",
  });
  assert.equal((await send("10.1.0.2")).status, 201);

  const short = limited({ windowMs: 30_000, max: 2 });
  await statuses(() => short("10.1.0.3"), () => short("10.1.0.3"));
  assert.match((await (await short("10.1.0.3")).json()).message, /in 1 minute, or/);
});

test("IPv6 addresses of one home share the limit", async () => {
  const send = limited({ windowMs: HALF_HOUR, max: 2 });
  const home = (tail) => () => send(`2001:db8:1:2:${tail}`);
  assert.deepEqual(await statuses(home("aaaa:0:0:1"), home("bbbb:0:0:2"), home("cccc:0:0:3")), [201, 201, 429]);
  assert.equal((await send("2001:db8:1:3:aaaa:0:0:1")).status, 201);

  const shortened = (tail) => () => send(`2001:db8::${tail}`);
  assert.deepEqual(await statuses(shortened("a:b:c:1"), shortened("d:e:f:2"), shortened("3")), [201, 201, 429]);
  assert.deepEqual(await statuses(() => send("::1"), () => send("::1"), () => send("::ffff:10.1.0.9")), [201, 201, 201]);
});

test("a refused form costs nothing", async () => {
  const send = limited({ windowMs: HALF_HOUR, max: 2 });
  const bad = () => send("10.2.0.1", "?status=400");
  const good = () => send("10.2.0.1");
  assert.deepEqual(await statuses(bad, bad, bad, good, good, good), [400, 400, 400, 201, 201, 429]);
});

test("three messages at the same moment let exactly two through", async () => {
  const send = limited({ windowMs: HALF_HOUR, max: 2 });
  const results = await Promise.all([1, 2, 3].map(() => send("10.3.0.1", "?ms=100")));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 429]);
});

test("hanging up before the answer does not give the place back", async () => {
  const send = limited({ windowMs: HALF_HOUR, max: 2 });
  for (let i = 0; i < 2; i++) await assert.rejects(send("10.3.0.2", "?ms=300", AbortSignal.timeout(100)));
  await sleep(300);
  assert.equal((await send("10.3.0.2")).status, 429);
});

test("free again after the wait, which every saved message starts anew", async () => {
  const send = limited({ windowMs: 600, max: 2 });
  const one = () => send("10.4.0.1");
  assert.deepEqual(await statuses(one), [201]);
  await sleep(400);
  assert.deepEqual(await statuses(one), [201]);
  await sleep(400); // past the first message's wait, not the second's
  assert.deepEqual(await statuses(one), [429]);
  await sleep(400);
  assert.deepEqual(await statuses(one), [201]);
});

test("a slow message that runs past the end of the wait still counts", async () => {
  const send = limited({ windowMs: 1000, max: 2 });
  const one = () => send("10.4.0.2");
  assert.deepEqual(await statuses(one), [201]);
  await sleep(850);
  const slow = send("10.4.0.2", "?ms=500");
  await sleep(250); // the wait is over, the slow one is still on its way
  assert.deepEqual(await statuses(one, one), [201, 429]);
  assert.equal((await slow).status, 201);
});

// ---- the real contact form ----
const app = express();
app.use("/api/contact", contactRouter);
app.use(globalErrorHandler);
const port = listen(app);
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAZ1Wl3QAAAABJRU5ErkJggg==", "base64");
const TEN_MB = 10 * 1024 * 1024;
const post = (ip, attachment, extra, fileName = "big.png") => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ name: "Tester", email, message: "Hello there", ...extra })) form.append(k, v);
  if (attachment) form.append("attachment", new Blob([attachment], { type: "image/png" }), fileName);
  return fetch(`http://127.0.0.1:${port}/api/contact`, { method: "POST", headers: { "cf-connecting-ip": ip }, body: form });
};
const sized = (bytes) => Buffer.concat([png, Buffer.alloc(bytes - png.length)]);

test("a picture of exactly 10 MB is saved; one byte more is refused and leaves no file", async () => {
  assert.equal((await post("10.5.0.1", sized(TEN_MB))).status, 201);
  const row = await prisma.contactMessage.findFirst({ where: { email, attachment_size: TEN_MB } });
  assert.ok(fs.existsSync(path.join(PRIVATE_CONTACT_DIR, row.attachment_file)));

  const before = fs.readdirSync(PRIVATE_CONTACT_DIR);
  const over = await post("10.5.0.2", sized(TEN_MB + 1));
  assert.equal(over.status, 413);
  assert.equal((await over.json()).message, "Attached file is too large. Maximum allowed size is 10 MB.");
  assert.deepEqual(fs.readdirSync(PRIVATE_CONTACT_DIR), before);
});

test("the file name arrives intact in any language", async () => {
  assert.equal((await post("10.5.0.6", png, {}, "ঘরের ছবি.png")).status, 201);
  assert.ok(await prisma.contactMessage.findFirst({ where: { email, attachment_name: "ঘরের ছবি.png" } }));
});

test("a very long address is refused at once instead of keeping the server busy", async () => {
  const began = Date.now();
  const res = await post("10.5.0.3", null, { email: `a@${".".repeat(60_000)} @` });
  assert.deepEqual([res.status, (await res.json()).message], [400, "Please provide a valid email address."]);
  assert.ok(Date.now() - began < 1000, `took ${Date.now() - began} ms`);
});

test("a field named like the last place of a huge list is refused at once", async () => {
  const began = Date.now();
  assert.equal((await post("10.5.0.5", null, { "website[4294967294]": "x" })).status, 400);
  assert.ok(Date.now() - began < 1000, `took ${Date.now() - began} ms`);
});

test("a full disk is our error, and the answer names no folder", async (t) => {
  t.mock.method(fs, "createWriteStream", (file) => {
    const stream = new Writable();
    const err = Object.assign(new Error(`ENOSPC: no space left on device, open '${file}'`), { code: "ENOSPC", syscall: "open" });
    process.nextTick(() => stream.destroy(err));
    return stream;
  });
  const res = await post("10.5.0.4", png);
  assert.equal(res.status, 500);
  const { ref, ...body } = await res.json();
  assert.deepEqual(body, { status: "error", code: 500, message: "Something went wrong on our server." });
  assert.ok(ref);
});

// Starts sending a message with a file and stops in the middle
const halfSent = (ip) =>
  new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(
        `POST /api/contact HTTP/1.1\r\nHost: localhost\r\ncf-connecting-ip: ${ip}\r\n` +
          "Content-Type: multipart/form-data; boundary=cut\r\nContent-Length: 100000\r\n\r\n" +
          '--cut\r\nContent-Disposition: form-data; name="attachment"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n',
      );
      socket.write(png, () => resolve(socket));
    });
  });

test("a message broken off half way costs nothing", async () => {
  const before = fs.readdirSync(PRIVATE_CONTACT_DIR);
  const sockets = [await halfSent("10.6.0.1"), await halfSent("10.6.0.1")];
  await sleep(300);
  assert.equal((await post("10.6.0.1")).status, 429, "both places are taken while they arrive");

  for (const socket of sockets) socket.destroy();
  await sleep(300);
  assert.deepEqual(fs.readdirSync(PRIVATE_CONTACT_DIR), before);
  assert.deepEqual(await statuses(() => post("10.6.0.1"), () => post("10.6.0.1"), () => post("10.6.0.1")), [201, 201, 429]);
});
