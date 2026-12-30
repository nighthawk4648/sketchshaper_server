// The titles, notes and one job for each part of the dashboard. Pure: numbers in, words out.
// A number that is not known comes in as null. A job is {part, title, why} or null.

const n = (value) => value.toLocaleString("en-US");
const people = (count) => `${n(count)} ${count === 1 ? "person" : "people"}`;

// Inside a sentence a kind goes lowercase, but V-Ray keeps its capitals
export const low = (name) => name.trim().toLowerCase().replace(/\bv[- ]?ray\b/g, "V-Ray");

// 1 growing, -1 falling, 0 steady (5% either way)
function trend({ now, before }) {
  if (!before) return now > 0 ? 1 : 0;
  const change = (now - before) / before;
  return change >= 0.05 ? 1 : change <= -0.05 ? -1 : 0;
}

// `visitors` and `google` are {now, before} totals of the period, or null
export function overviewTitle({ visitors, google, days }) {
  if (visitors) {
    const daily = visitors.now / days;
    const level = daily < 333 ? "Low" : daily < 1667 ? "Fair" : "High";
    const way = trend(visitors);
    if (way > 0) return level === "Low" ? "Low, but growing" : `${level} and growing`;
    return `${level} and ${way < 0 ? "falling" : "steady"}`;
  }
  if (google) return `Google visits are ${{ 1: "growing", "-1": "falling", 0: "steady" }[trend(google)]}`;
  return "Paying members";
}

const change = (now, before, days) =>
  before ? `${n(Math.abs(Math.round(((now - before) / before) * 100)))}% ${now >= before ? "more" : "fewer"} than the ${days} days before` : "";

// The Visitors and Google Search tabs: the count and how it moved. The totals are null when nothing is known.
export const visitorsAdvice = (totals, previous, days) =>
  totals
    ? { title: `${n(totals.visitors)} ${totals.visitors === 1 ? "visitor" : "visitors"}`, note: change(totals.visitors, previous?.visitors, days) }
    : { title: "Visitors", note: "" };

export const googleAdvice = (totals, previous, days) =>
  totals
    ? { title: `${n(totals.clicks)} ${totals.clicks === 1 ? "click" : "clicks"} from Google`, note: change(totals.clicks, previous?.clicks, days) }
    : { title: "Google Search", note: "" };

export const payingNote = (paying, goal) => (paying === null ? "" : `${n(paying)} of ${n(goal)} paying ${goal === 1 ? "member" : "members"}`);

// `kinds` of one group ("models" or "textures"), the most downloads per asset first
export function makeAdvice(kinds, group) {
  if (!kinds.length) return { title: "Nothing to compare yet", note: "", job: null };
  const [best] = kinds;
  if (!best.each) return { title: "No downloads yet", note: "", job: null };
  const both = (rows) => rows.map((k) => low(k.name)).join(" and ");
  const each = Math.round(best.each);
  return {
    title: `Make ${both(kinds.slice(0, 2).filter((k) => k.each))}`,
    note: kinds.length >= 4 ? `Slow down on ${both(kinds.slice(-2))}` : "",
    job: {
      part: "make",
      title: `Make 3 ${low(best.name)} ${group}`,
      why: `${n(each)} ${each === 1 ? "download" : "downloads"} each, you made ${n(best.items)}`,
    },
  };
}

const PAGES = { plugins: "plugin", home: "home", models: "3D model", textures: "texture", blog: "blog" };

// `doors` [{kind, pages, visits}], `weeks` [{day, plugins, home, models, textures}], `tops` [{kind, name, visits}]: the best page of each kind
export function promoteAdvice({ doors, weeks, tops }) {
  const each = (d) => d.visits / d.pages;
  const [best] = doors.filter((d) => d.pages && d.visits).sort((a, b) => each(b) - each(a));
  if (!best) return { title: "Nothing from Google yet", note: "", job: null };
  const first = weeks[0]?.[best.kind];
  const last = weeks.at(-1)?.[best.kind];
  const top = tops.find((t) => t.kind === best.kind);
  const show = best.kind === "plugins" || best.kind === "blog";
  return {
    title: `Start with the ${PAGES[best.kind] ?? best.kind} pages`,
    note: first === undefined ? "" : `From ${n(first)} to ${n(last)} Google visits a week`,
    job: top
      ? {
          part: "promote",
          title: show ? `Show 4 models on the ${top.name} page` : `Post ${top.name} where you share your work`,
          why: `${n(top.visits)} ${top.visits === 1 ? "visit" : "visits"} from Google`,
        }
      : null,
  };
}

function paidTitle(joined, opened, paid) {
  if (opened < joined * 0.1) return "Few people open the payment page";
  if (paid < opened * 0.3) return "People open the payment page and leave";
  return paid ? `${people(paid)} paid` : "Nobody paid yet";
}

const openedNote = (opened, paid) => (opened ? [`${n(opened)} opened it`, paid ? `${n(paid)} paid` : "none paid"] : ["Nobody opened it"]);

// `sale` is {opened, paid} since it began, or null when none is running; `steps` come from memberSteps
export function paidAdvice({ joined, opened, paid, sale, steps }) {
  if (opened === null) return { title: "Payment numbers are missing", note: "Polar did not answer", job: null };
  const [first, rest] = sale ? openedNote(sale.opened, sale.paid) : openedNote(opened, paid);
  const note = [sale ? `${first} since the sale began` : first, rest].filter(Boolean).join(", ");
  const stopped = (name) => steps.find((s) => s.step === name)?.stopped || 0;
  const [left, saw] = [stopped("opened"), stopped("prices")];
  const job = left
    ? { part: "paid", title: `Write to ${people(left)} who left`, why: "They opened the payment page" }
    : saw
      ? { part: "paid", title: `Write to ${people(saw)} who saw the prices`, why: "They did not choose a plan" }
      : null;
  return { title: paidTitle(joined, opened, paid), note, job };
}

export function messagesAdvice(count, oldestDays) {
  if (!count) return { title: "No new messages", note: "" };
  return {
    title: `${n(count)} new ${count === 1 ? "message" : "messages"}`,
    note: oldestDays ? `The oldest has waited ${n(oldestDays)} ${oldestDays === 1 ? "day" : "days"}` : "The oldest came today",
  };
}

export const errorsAdvice = (fresh, solved) => ({
  title: fresh ? `${n(fresh)} new ${fresh === 1 ? "error" : "errors"}` : "No new errors",
  note: solved ? `${n(solved)} solved in these days` : "",
});
