import test from "node:test";
import assert from "node:assert/strict";
import { URL_ERROR, address, cleanPieces, pastedCode, svgCode } from "./socialFields.mjs";

const bad = (run, message) => assert.throws(run, (e) => e.status === 400 && (message === undefined || e.message === message), String(run));
const WRONG = "The value for pieces is not allowed.";
const NOTHING = "Nothing in this code can be shown";

const BAD_LINKS = [
  "", "/own-page", "//example.com", "javascript:alert(1)", "data:text/html,x", "http://example.com", "HTTPS://example.com",
  "https://localhost/x", "https://exa\tmple.com", "https://example.com/a\nb", "https://example.com/\u0085", 5, null, undefined,
];

test("an address is an https link with a dot in its host", () => {
  assert.equal(address("  https://www.example.com/a?b=1#c "), "https://www.example.com/a?b=1#c");
  const longest = `https://example.com/${"x".repeat(480)}`;
  assert.equal(address(longest), longest);
  for (const link of [...BAD_LINKS, `${longest}x`]) bad(() => address(link), URL_ERROR);
});

test("SVG code is empty or starts with <svg, and fits the column", () => {
  assert.equal(svgCode(""), "");
  assert.equal(svgCode("  <svg viewBox='0 0 1 1'></svg>\n"), "<svg viewBox='0 0 1 1'></svg>");
  for (const svg of ["<p></p>", "x<svg>", "<?xml?><svg>"]) bad(() => svgCode(svg), "Paste the SVG code first");
  assert.equal(svgCode(`<svg${"x".repeat(19996)}`).length, 20000);
  bad(() => svgCode(`<svg${"x".repeat(19997)}`), "The SVG code is too long (at most 20000 characters).");
  bad(() => svgCode(`<svg${"😀".repeat(19000)}`), "The SVG code is too long."); // within the characters, not the bytes
  bad(() => svgCode(null));
});

test("pasted code is needed, and fits the column", () => {
  assert.equal(pastedCode(" <a>x</a> "), "<a>x</a>");
  for (const code of ["", " \n\t "]) bad(() => pastedCode(code), "Paste the code first");
  bad(() => pastedCode("x".repeat(20001)), "The code is too long (at most 20000 characters).");
  bad(() => pastedCode("😀".repeat(17000)), "The code is too long.");
  bad(() => pastedCode(undefined));
});

test("pieces are rebuilt from the known keys", () => {
  const sent = [
    { t: "Rated ", b: true, i: false, html: "<b>", onclick: "x" },
    { t: "" },
    { img: "https://example.com/a.png", alt: "Badge", a: "https://example.com", width: 9, src: "x" },
    { img: "data:image/svg+xml,<svg></svg>", alt: "" },
    { img: "data:image/png;base64,AAAA" },
    { svg: "<svg></svg>", i: true, alt: "not a picture" },
    { br: true, b: false },
  ];
  assert.deepEqual(cleanPieces(sent), [
    { t: "Rated ", b: true },
    { img: "https://example.com/a.png", alt: "Badge", a: "https://example.com" },
    { img: "data:image/svg+xml,<svg></svg>", alt: "" },
    { img: "data:image/png;base64,AAAA" },
    { svg: "<svg></svg>", i: true },
    { br: true },
  ]);
});

test("a piece of an unknown shape is refused", () => {
  bad(() => cleanPieces(undefined), WRONG);
  bad(() => cleanPieces("<p>x</p>"), WRONG);
  bad(() => cleanPieces({ t: "x" }), WRONG);
  const pieces = [
    null, "x", [], {}, { html: "<b>" }, { t: 5 }, { t: "x", br: true }, { t: "x", img: "https://example.com/a.png" }, { br: false },
    { br: 1 }, { svg: "<p>" }, { svg: null }, { t: "x", b: "yes" }, { t: "x", i: 1 }, { t: "x".repeat(501) },
    { img: "https://example.com/a.png", alt: 5 }, { img: "https://example.com/a.png", alt: "x".repeat(201) },
  ];
  for (const piece of pieces) bad(() => cleanPieces([{ t: "ok" }, piece]), WRONG);
});

test("a link or picture address in a piece cannot be anything else", () => {
  for (const link of BAD_LINKS.filter((l) => l !== undefined)) bad(() => cleanPieces([{ t: "x", a: link }]), URL_ERROR);
  const images = [
    ...BAD_LINKS, "data:text/html,<script>", "data:image/bmp;base64,AA", "data:image/png", " data:image/png;base64,AA",
    "data:image/png;base64,A\tA", `https://example.com/${"x".repeat(981)}`, `data:image/png;base64,${"A".repeat(20000)}`,
  ];
  for (const img of images.filter((l) => l !== undefined)) bad(() => cleanPieces([{ img }]), WRONG);
  assert.equal(cleanPieces([{ img: `https://example.com/${"x".repeat(980)}` }]).length, 1);
});

test("limits: 40 pieces and 60,000 bytes", () => {
  const many = (n, t = "x") => Array.from({ length: n }, () => ({ t }));
  assert.equal(cleanPieces(many(40)).length, 40);
  bad(() => cleanPieces(many(41)), "The code is too long.");
  assert.equal(cleanPieces(many(39, "界".repeat(500))).length, 39);
  bad(() => cleanPieces(many(40, "界".repeat(500))), "The code is too long.");
});

test("something has to be visible", () => {
  for (const pieces of [[], [{ br: true }], [{ t: "" }], [{ t: "  \n " }, { br: true }]]) bad(() => cleanPieces(pieces), NOTHING);
});
