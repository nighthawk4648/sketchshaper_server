import test from "node:test";
import assert from "node:assert/strict";
import {
  errorsAdvice,
  googleAdvice,
  low,
  makeAdvice,
  messagesAdvice,
  overviewTitle,
  paidAdvice,
  payingNote,
  promoteAdvice,
  visitorsAdvice,
} from "./advice.mjs";

test("overview: the level by visitors a day, and which way it goes", () => {
  const title = (now, before) => overviewTitle({ visitors: { now, before }, days: 10 });
  assert.equal(title(3000, 2000), "Low, but growing");
  assert.equal(title(3000, 3000), "Low and steady");
  assert.equal(title(2000, 3000), "Low and falling");
  assert.equal(title(5000, 4000), "Fair and growing");
  assert.equal(title(20000, 30000), "High and falling");
  assert.equal(title(3330, 3330), "Fair and steady"); // 333 a day is no longer low
  assert.equal(title(16670, 16670), "High and steady");
  assert.equal(title(1050, 1000), "Low, but growing"); // 5% counts
  assert.equal(title(950, 1000), "Low and falling");
  assert.equal(title(1049, 1000), "Low and steady");
  assert.equal(title(0, 0), "Low and steady");
  assert.equal(title(5, 0), "Low, but growing");
});

test("overview: without visitors Google decides, without both the paying members", () => {
  const google = (now, before) => overviewTitle({ visitors: null, google: { now, before }, days: 30 });
  assert.equal(google(200, 100), "Google visits are growing");
  assert.equal(google(50, 100), "Google visits are falling");
  assert.equal(google(0, 0), "Google visits are steady");
  assert.equal(overviewTitle({ visitors: null, google: null, days: 30 }), "Paying members");
  assert.equal(payingNote(2, 20), "2 of 20 paying members");
  assert.equal(payingNote(0, 1), "0 of 1 paying member");
  assert.equal(payingNote(null, 20), "");
});

const kind = (name, each, items = 7) => ({ name, each, items });

test("make: the two best, the two worst and one job", () => {
  assert.deepEqual(makeAdvice([kind("Storage", 16.4), kind("Tables", 12), kind("Chairs", 2), kind("Electronics", 1)], "models"), {
    title: "Make storage and tables",
    note: "Slow down on chairs and electronics",
    job: { part: "make", title: "Make 3 storage models", why: "16 downloads each, you made 7" },
  });
  assert.equal(makeAdvice([kind("Storage", 3), kind("Tables", 2), kind("Chairs", 1)], "models").note, "", "no worst with fewer than 4 kinds");
  assert.equal(makeAdvice([kind("Vray Materials", 1.2, 1200)], "textures").title, "Make V-Ray materials");
  assert.deepEqual(makeAdvice([kind("Vray Materials", 1.2, 1200)], "textures").job, {
    part: "make", title: "Make 3 V-Ray materials textures", why: "1 download each, you made 1,200",
  });
  assert.equal(makeAdvice([kind("Beds", 4), kind("Vases", 0)], "models").title, "Make beds");
  assert.deepEqual(makeAdvice([], "models"), { title: "Nothing to compare yet", note: "", job: null });
  assert.deepEqual(makeAdvice([kind("Beds", 0)], "models"), { title: "No downloads yet", note: "", job: null });
  assert.equal(low(" V-Ray Materials "), "V-Ray materials");
});

const weeks = [{ day: "a", plugins: 0, home: 3, models: 1, textures: 0 }, { day: "b", plugins: 79, home: 5, models: 2, textures: 0 }];
const doors = [{ kind: "plugins", pages: 2, visits: 120 }, { kind: "models", pages: 100, visits: 200 }, { kind: "blog", pages: 0, visits: 0 }];

test("promote: the kind of page with the most visits each, its weeks and its best page", () => {
  assert.deepEqual(promoteAdvice({ doors, weeks, tops: [{ kind: "plugins", name: "Bevel", visits: 108 }] }), {
    title: "Start with the plugin pages",
    note: "From 0 to 79 Google visits a week",
    job: { part: "promote", title: "Show 4 models on the Bevel page", why: "108 visits from Google" },
  });
  const models = promoteAdvice({ doors: [doors[1]], weeks, tops: [{ kind: "models", name: "Fern lounge chair", visits: 1 }] });
  assert.deepEqual(models, {
    title: "Start with the 3D model pages",
    note: "From 1 to 2 Google visits a week",
    job: { part: "promote", title: "Post Fern lounge chair where you share your work", why: "1 visit from Google" },
  });
  const blog = promoteAdvice({ doors: [{ kind: "blog", pages: 1, visits: 4 }], weeks, tops: [{ kind: "blog", name: "Lighting", visits: 4 }] });
  assert.deepEqual([blog.title, blog.note, blog.job.title], ["Start with the blog pages", "", "Show 4 models on the Lighting page"]);
  assert.equal(promoteAdvice({ doors: [doors[0]], weeks, tops: [] }).job, null);
  assert.deepEqual(promoteAdvice({ doors: [], weeks: [], tops: [] }), { title: "Nothing from Google yet", note: "", job: null });
  assert.equal(promoteAdvice({ doors: [doors[2]], weeks, tops: [] }).title, "Nothing from Google yet");
});

const steps = (opened = 0, prices = 0) => [{ step: "prices", stopped: prices }, { step: "opened", stopped: opened }];
const paid = (over) => paidAdvice({ joined: 100, opened: 30, paid: 15, sale: null, steps: steps(), ...over });

test("paid: the title says where people stop", () => {
  assert.equal(paid({ opened: 9, paid: 0 }).title, "Few people open the payment page");
  assert.equal(paid({ opened: 10, paid: 2 }).title, "People open the payment page and leave");
  assert.equal(paid({ paid: 9 }).title, "9 people paid");
  assert.equal(paid({ joined: 0, opened: 1, paid: 1 }).title, "1 person paid");
  assert.equal(paid({ joined: 0, opened: 0, paid: 0 }).title, "Nobody paid yet");
});

test("paid: the note counts the sale while it runs, else the period", () => {
  assert.equal(paid({ opened: 3, paid: 2 }).note, "3 opened it, 2 paid");
  assert.equal(paid({ opened: 3, paid: 0 }).note, "3 opened it, none paid");
  assert.equal(paid({ opened: 0, paid: 0 }).note, "Nobody opened it");
  assert.equal(paid({ sale: { opened: 3, paid: 0 } }).note, "3 opened it since the sale began, none paid");
  assert.equal(paid({ sale: { opened: 3, paid: 1 } }).note, "3 opened it since the sale began, 1 paid");
  assert.equal(paid({ sale: { opened: 0, paid: 0 } }).note, "Nobody opened it since the sale began");
});

test("paid: the job is for who left, else who saw the prices, else none", () => {
  assert.deepEqual(paid({ steps: steps(3, 4) }).job, { part: "paid", title: "Write to 3 people who left", why: "They opened the payment page" });
  assert.deepEqual(paid({ steps: steps(0, 4) }).job, { part: "paid", title: "Write to 4 people who saw the prices", why: "They did not choose a plan" });
  assert.equal(paid({ steps: steps(1) }).job.title, "Write to 1 person who left");
  assert.equal(paid({ steps: steps(0, 0) }).job, null);
  assert.equal(paid({ steps: steps(null, null) }).job, null);
  assert.deepEqual(paid({ opened: null, paid: null, steps: steps(3) }), { title: "Payment numbers are missing", note: "Polar did not answer", job: null });
});

test("messages and errors, with one, many and none", () => {
  assert.deepEqual(messagesAdvice(3, 2), { title: "3 new messages", note: "The oldest has waited 2 days" });
  assert.deepEqual(messagesAdvice(1, 1), { title: "1 new message", note: "The oldest has waited 1 day" });
  assert.deepEqual(messagesAdvice(1, 0), { title: "1 new message", note: "The oldest came today" });
  assert.deepEqual(messagesAdvice(0, null), { title: "No new messages", note: "" });
  assert.deepEqual(errorsAdvice(2, 1), { title: "2 new errors", note: "1 solved in these days" });
  assert.deepEqual(errorsAdvice(1, 0), { title: "1 new error", note: "" });
  assert.deepEqual(errorsAdvice(0, 0), { title: "No new errors", note: "" });
});

test("visitors and Google: the count and how it moved, never divided by nothing", () => {
  assert.deepEqual(visitorsAdvice({ visitors: 1234 }, { visitors: 1000 }, 30), { title: "1,234 visitors", note: "23% more than the 30 days before" });
  assert.deepEqual(visitorsAdvice({ visitors: 1 }, { visitors: 2 }, 7), { title: "1 visitor", note: "50% fewer than the 7 days before" });
  assert.equal(visitorsAdvice({ visitors: 5 }, { visitors: 0 }, 7).note, "");
  assert.equal(visitorsAdvice({ visitors: 5 }, null, 7).note, "");
  assert.deepEqual(visitorsAdvice(null, null, 7), { title: "Visitors", note: "" });
  assert.deepEqual(googleAdvice({ clicks: 1 }, { clicks: 1 }, 90), { title: "1 click from Google", note: "0% more than the 90 days before" });
  assert.deepEqual(googleAdvice(null, null, 7), { title: "Google Search", note: "" });
});
