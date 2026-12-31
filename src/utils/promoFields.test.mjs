import test from "node:test";
import assert from "node:assert/strict";
import {
  LINK_ERROR, bodyText, buttonLink, checkButton, checkDays, cleanFields, day, dayState, flag, hexColour, isLink, oneOf,
  plainText, readData, shortText, titleText, toDay, whole,
} from "./promoFields.mjs";

const bad = (run, message) => assert.throws(run, (e) => e.status === 400 && (message === undefined || e.message === message), String(run));

test("rich text keeps the known keys and drops empty runs and paragraphs", () => {
  const doc = [
    [{ t: "50% off", c: "gold", b: true, i: true, s: true, a: "/pricing", html: "<b>", onclick: "x" }, { t: "" }],
    [],
    [{ t: "" }],
    [{ t: " every plan ", c: "#a0b1c2", b: false }],
  ];
  assert.deepEqual(bodyText(doc, "text"), [
    [{ t: "50% off", b: true, i: true, s: true, c: "gold", a: "/pricing" }],
    [{ t: " every plan ", c: "#a0b1c2" }],
  ]);
  for (const empty of [[], [[]], [[{ t: "" }]]]) assert.deepEqual(bodyText(empty, "text"), []);
});

test("a title has one paragraph, no bold and no link", () => {
  assert.deepEqual(titleText([[{ t: "Sale", b: true, a: "javascript:x", i: true, c: "green" }], []], "title"), [[{ t: "Sale", i: true, c: "green" }]]);
  bad(() => titleText([[{ t: "a" }], [{ t: "b" }]], "title"), "The title is too long (at most 120 characters).");
});

test("a wrong shape is refused", () => {
  const docs = [
    undefined, null, "<p>x</p>", {}, [{ t: "x" }], [null], [[null]], [["x"]], [[[]]], [[{}]], [[{ t: 5 }]],
    [[{ t: "x", b: "yes" }]], [[{ t: "x", c: "red" }]], [[{ t: "x", c: "#ABCDEF" }]], [[{ t: "x", c: "#fff" }]], [[{ t: "x", c: ["gold"] }]],
  ];
  for (const doc of docs) bad(() => bodyText(doc, "text"), "The value for text is not allowed.");
  for (const a of ["javascript:alert(1)", "", 5, null]) bad(() => bodyText([[{ t: "x", a }]], "text"), LINK_ERROR);
});

test("limits: characters, paragraphs and runs", () => {
  const line = (n, t = "x") => Array.from({ length: n }, () => ({ t }));
  assert.equal(plainText(titleText([[{ t: "😀".repeat(120) }]], "title")).length, 240, "counted by characters");
  bad(() => titleText([[{ t: "x".repeat(121) }]], "title"));
  assert.equal(bodyText([[{ t: "x".repeat(300) }], [{ t: "y".repeat(300) }]], "text").length, 2);
  bad(() => bodyText([[{ t: "x".repeat(300) }], [{ t: "y".repeat(301) }]], "text"), "The text is too long (at most 600 characters and 6 paragraphs).");
  assert.equal(bodyText(Array(6).fill(line(1)), "text").length, 6);
  bad(() => bodyText(Array(7).fill(line(1)), "text"));
  assert.equal(bodyText([line(60)], "text")[0].length, 60);
  bad(() => bodyText([line(31), line(30)], "text"));
  // within every limit, but too many bytes for the column
  bad(() => bodyText([Array.from({ length: 60 }, () => ({ t: "x", a: `/${"界".repeat(499)}` }))], "text"));
  const link = `/${"é".repeat(499)}`;
  assert.equal(bodyText([[{ t: "x", a: link }]], "text")[0][0].a, link);
});

test("plain text joins the runs", () => {
  assert.equal(plainText([[{ t: " 50% off" }, { t: " every plan " }]]), "50% off every plan");
  assert.equal(plainText([[{ t: "a" }], [{ t: "b" }]]), "a\nb");
  assert.equal(plainText([]), "");
});

test("links: own pages and https addresses", () => {
  for (const good of ["/", "/pricing", "/all-assets?sort=new#top", "https://example.com", "https://www.example.com/a?b=1", `/${"a".repeat(499)}`]) {
    assert.ok(isLink(good), good);
    assert.equal(buttonLink(` ${good} `, "button link"), good);
  }
  const refused = [
    "javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "//evil.com", "/\\evil.com", "\\\\evil.com", "/a\\b", "/a b",
    "/\t/evil.com", "/a\u0000b", "http://example.com", "https://localhost", "https://", "https://exa mple.com", "https://example.com/\u0007",
    "example.com", "pricing", " /pricing", `/${"a".repeat(500)}`,
  ];
  for (const value of refused) assert.equal(isLink(value), false, JSON.stringify(value));
  bad(() => buttonLink("//evil.com", "button link"), LINK_ERROR);
  bad(() => buttonLink(null, "button link"));
  assert.equal(buttonLink("  ", "button link"), "");
});

test("days are real dates or null, and give the state", () => {
  assert.equal(day(null, "first day"), null);
  assert.equal(toDay(day("2028-02-29", "first day")), "2028-02-29");
  for (const value of [undefined, "", "2027-02-29", "2027-04-31", "2027-13-01", "2027-1-1", "0000-01-01", "2027-01-01T00:00:00Z", 20270101, ["2027-01-01"]]) {
    bad(() => day(value, "first day"), "The value for first day is not allowed.");
  }

  const now = new Date("2027-01-10T23:59:59Z");
  const state = (first, last) => dayState({ first_day: day(first, "d"), last_day: day(last, "d") }, now);
  assert.equal(state(null, null), "on");
  assert.equal(state("2027-01-10", "2027-01-10"), "on");
  assert.equal(state("2027-01-11", null), "waiting");
  assert.equal(state(null, "2027-01-09"), "ended");
  assert.equal(state("2027-01-01", "2027-01-31"), "on");

  checkDays({ first_day: day("2027-01-01", "d"), last_day: day("2027-01-01", "d") });
  checkDays({ first_day: day("2027-01-02", "d"), last_day: null });
  bad(() => checkDays({ first_day: day("2027-01-02", "d"), last_day: day("2027-01-01", "d") }), "The last day is before the first day");
});

test("button text and link go together", () => {
  checkButton({ button_text: "", button_link: "" });
  checkButton({ button_text: "Go", button_link: "/x" });
  bad(() => checkButton({ button_text: "Go", button_link: "" }), "Add the page this button opens");
  bad(() => checkButton({ button_text: "", button_link: "/x" }), "Add a text for the button, or remove the link");
});

test("fields come from the list alone, each checked", () => {
  const shape = { is_shown: flag, focus_x: whole(0, 100), place: oneOf("low", "middle"), own_bg: hexColour, small_line: shortText(3) };
  const body = { is_shown: false, focus_x: 0, place: "low", own_bg: "#000000", small_line: " ab ", id: 9, image: "sneaky.png" };
  assert.deepEqual(cleanFields(shape, body), { is_shown: false, focus_x: 0, place: "low", own_bg: "#000000", small_line: "ab" });
  const wrong = { is_shown: "true", focus_x: 50.5, place: "high", own_bg: "#ABCDEF", small_line: null };
  for (const [key, value] of Object.entries(wrong)) bad(() => cleanFields(shape, { ...body, [key]: value }), `The value for ${key.replaceAll("_", " ")} is not allowed.`);
  bad(() => cleanFields(shape, { ...body, small_line: "abcd" }), "The small line is too long (at most 3 characters).");
  for (const value of [101, -1, "5", NaN]) bad(() => cleanFields(shape, { ...body, focus_x: value }));
});

test("the data field must be a JSON object", () => {
  assert.deepEqual(readData({ data: '{"a":1}' }), { a: 1 });
  for (const body of [undefined, {}, { data: "{" }, { data: "null" }, { data: "[1]" }, { data: '"x"' }, { data: { a: 1 } }]) {
    bad(() => readData(body), "The request could not be read.");
  }
});
