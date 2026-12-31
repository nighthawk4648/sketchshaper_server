// Checks for what the admin writes into the homepage slider and the pop-up. A wrong value is a 400 with a plain sentence.
// Each check takes (value, name) and returns what may be stored.

export const STALE = "Someone else changed this meanwhile. Reload the page to see the newest version.";
export const LINK_ERROR = "Start with / for your own page, or https:// for another website";

export const fail = (status, message) => Object.assign(new Error(message), { status });
export const refuse = (message) => {
  throw fail(400, message);
};
const wrong = (name) => refuse(`The value for ${name} is not allowed.`);

export const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
// Counted by characters, the way the database counts them
const length = (text) => [...text].length;

export const oneOf = (...list) => (value, name) => (list.includes(value) ? value : wrong(name));

export const whole = (min, max) => (value, name) =>
  Number.isInteger(value) && value >= min && value <= max ? value : wrong(name);

export const flag = (value, name) => (typeof value === "boolean" ? value : wrong(name));

export const hexColour = (value, name) => (typeof value === "string" && /^#[0-9a-f]{6}$/.test(value) ? value : wrong(name));

export const shortText = (max) => (value, name) => {
  if (typeof value !== "string") wrong(name);
  const text = value.trim();
  if (length(text) > max) refuse(`The ${name} is too long (at most ${max} characters).`);
  return text;
};

// An own page, or an https address. Control characters are refused: browsers drop some, which turns /<tab>/host into //host.
export function isLink(value, max = 500) {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return false;
  if (/^\/(?![/\\])[^\s\\]*$/.test(value)) return true;
  return value.startsWith("https://") && URL.canParse(value) && new URL(value).hostname.includes(".");
}

// A button's page: empty, or a link
export const buttonLink = (value, name) => {
  if (typeof value !== "string") wrong(name);
  const link = value.trim();
  if (link && !isLink(link)) refuse(LINK_ERROR);
  return link;
};

// Rich text is paragraphs of runs, never HTML. A title is one line without bold or links.
const richText = ({ paragraphs, characters, title }) => (value, name) => {
  if (!Array.isArray(value) || !value.every(Array.isArray)) wrong(name);
  const cleanRun = (run) => {
    if (!isObject(run) || typeof run.t !== "string") wrong(name);
    const clean = { t: run.t };
    for (const key of title ? ["i", "s"] : ["b", "i", "s"]) {
      if (run[key] !== undefined && run[key] !== false) clean[key] = run[key] === true || wrong(name);
    }
    if (run.c !== undefined) {
      clean.c = typeof run.c === "string" && /^(gold|green|#[0-9a-f]{6})$/.test(run.c) ? run.c : wrong(name);
    }
    if (!title && run.a !== undefined) clean.a = isLink(run.a) ? run.a : refuse(LINK_ERROR);
    return clean;
  };
  const doc = value.map((line) => line.map(cleanRun).filter((run) => run.t)).filter((line) => line.length);
  const runs = doc.flat();
  const tooLong =
    doc.length > paragraphs ||
    runs.length > 60 ||
    length(runs.map((run) => run.t).join("")) > characters ||
    Buffer.byteLength(JSON.stringify(doc)) > 65535; // the TEXT column
  if (tooLong) refuse(`The ${name} is too long (at most ${characters} characters${paragraphs > 1 ? ` and ${paragraphs} paragraphs` : ""}).`);
  return doc;
};

export const titleText = richText({ paragraphs: 1, characters: 120, title: true });
export const bodyText = richText({ paragraphs: 6, characters: 600 });

export const plainText = (doc) => doc.map((line) => line.map((run) => run.t).join("")).join("\n").trim();

export const toDay = (date) => (date ? date.toISOString().slice(0, 10) : null);

// "YYYY-MM-DD" or null, as the database takes it: midnight UTC
export const day = (value, name) => {
  if (value === null) return null;
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) wrong(name);
  const date = new Date(`${value}T00:00:00Z`);
  // the second test catches days like 30 February, which roll over
  return !Number.isNaN(date.getTime()) && toDay(date) === value ? date : wrong(name);
};

// Both ends included, UTC days
export function dayState({ first_day, last_day }, now = new Date()) {
  const today = new Date(toDay(now));
  if (last_day && last_day < today) return "ended";
  return first_day && first_day > today ? "waiting" : "on";
}

export function checkDays({ first_day, last_day }) {
  if (first_day && last_day && last_day < first_day) refuse("The last day is before the first day");
}

export function checkButton({ button_text, button_link }) {
  if (button_text && !button_link) refuse("Add the page this button opens");
  if (!button_text && button_link) refuse("Add a text for the button, or remove the link");
}

// Only the fields of `shape`, each checked; anything else that was sent is left behind
export const cleanFields = (shape, body) =>
  Object.fromEntries(Object.entries(shape).map(([key, check]) => [key, check(body[key], key.replaceAll("_", " "))]));

// The `data` field of a multipart save
export function readData(body) {
  let data = null;
  try {
    data = JSON.parse(body?.data);
  } catch {
    // refused below
  }
  return isObject(data) ? data : refuse("The request could not be read.");
}
