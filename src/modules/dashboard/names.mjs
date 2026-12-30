// One name for each address and for each place people come from, used by every part of the dashboard
import { prisma } from "../../db/prisma.mjs";

// The first match wins, so AI comes before Google: gemini.google.com is not a search
const SOURCES = [
  ["ChatGPT and other AI", /^(chatgpt|chat\.openai|openai|perplexity|claude|gemini|copilot|chat\.deepseek|deepseek|grok|chat\.mistral)(\.(com|ai|google\.com|microsoft\.com))?$/],
  ["YouTube", /^(([a-z0-9-]+\.)*youtube(\.com)?|youtu\.be|yt|com\.google\.android\.youtube)$/],
  ["Google", /^(com\.google\.android\.googlequicksearchbox|([a-z0-9-]+\.)*google(\.com?)?(\.[a-z]{2})?)$/],
  ["Bing", /^([a-z0-9-]+\.)*bing(\.com)?$/],
  ["Facebook", /^([a-z0-9-]+\.)*(facebook(\.com)?|fb|fb\.com|fb\.me|messenger\.com)$/],
  ["Instagram", /^([a-z0-9-]+\.)*(instagram(\.com)?|ig)$/],
  ["Pinterest", /^(([a-z0-9-]+\.)*pinterest(\.com?)?(\.[a-z]{2})?|pin\.it)$/],
];

// `source` is what cleanSource saved: a hostname or a utm word
export function sourceName(source) {
  if (!source || source === "direct") return "Direct";
  const host = source.replace(/^www\./, "");
  return SOURCES.find(([, pattern]) => pattern.test(host))?.[0] ?? "Other websites";
}

const FIXED = {
  "/": "Home",
  "/all-assets": "All models",
  "/search-by-photo": "Photo search",
  "/pricing": "Pricing",
  "/contact": "Contact",
  "/blog": "Blog",
  "/gallery": "Gallery",
  "/extension": "SketchUp extension",
  "/rbzconverter": "RBZ converter",
  "/about-us": "About us",
  "/license": "License",
  "/privacy": "Privacy",
  "/terms-and-conditions": "Terms and conditions",
  "/login": "Sign in",
  "/signup": "Sign up",
  "/account": "Account",
  "/forgot-password": "Forgot password",
  "/reset-password": "Reset password",
  "/verify-email": "Verify email",
};

// What an address points to, by the id it ends in (the website's paths.js and buildAssetPath.js)
function pointsTo(path) {
  const parts = path.split("/").slice(1);
  const id = Number(/-(\d{1,9})$/.exec(parts.at(-1))?.[1]);
  if (!id) return null;
  if (parts[0] === "blog" || parts[0] === "pages") return parts.length === 2 ? [parts[0], id] : null;
  return parts.length <= 3 ? [["category", "sub", "asset"][parts.length - 1], id] : null;
}

const TABLES = { category: ["category", "name"], sub: ["subCategory", "name"], asset: ["asset", "name"], blog: ["blog", "title"], pages: ["page", "title"] };

// path -> name; an address that is nothing known stays itself
export async function pageNames(paths) {
  const wanted = paths.map((path) => {
    const plain = path.replace(/(.)\/+$/, "$1");
    return { path, plain, to: pointsTo(plain) };
  });
  const found = new Map();
  await Promise.all(
    Object.entries(TABLES).map(async ([type, [model, field]]) => {
      const ids = wanted.filter((w) => w.to?.[0] === type).map((w) => w.to[1]);
      if (!ids.length) return;
      const rows = await prisma[model].findMany({ where: { id: { in: ids } }, select: { id: true, [field]: true } });
      for (const row of rows) found.set(`${type}:${row.id}`, row[field].trim());
    }),
  );
  return new Map(wanted.map(({ path, plain, to }) => [path, (to && found.get(to.join(":"))) || FIXED[plain] || path]));
}
