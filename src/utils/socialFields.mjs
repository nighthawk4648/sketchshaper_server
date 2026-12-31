// Checks for what the admin writes into the footer's links and badges. A wrong value is a 400 with a plain sentence.
import { isLink, isObject, refuse, shortText } from "./promoFields.mjs";

export const URL_ERROR = "Paste the whole link, starting with https://";
const WRONG_PIECES = "The value for pieces is not allowed.";
const DATA_IMAGE = /^data:image\/(png|jpeg|webp|gif|avif|svg\+xml)[;,]/;

const check = (ok) => ok || refuse(WRONG_PIECES);
const fits = (value, max) => typeof value === "string" && [...value].length <= max;
// Browsers drop some control characters, which changes where an address goes
const hasControl = (value) => /\p{Cc}/u.test(value);
// Strictly https: isLink alone also takes own pages
const isAddress = (value, max) => isLink(value, max) && value.startsWith("https://") && !hasControl(value);

export const address = (value) => {
  const url = typeof value === "string" ? value.trim() : "";
  return isAddress(url) ? url : refuse(URL_ERROR);
};

// For a TEXT column, which holds bytes: the characters alone could be too many for it
const longText = (value, name) => {
  const text = shortText(20000)(value, name);
  return Buffer.byteLength(text) <= 65535 ? text : refuse(`The ${name} is too long.`);
};

export const svgCode = (value) => {
  const svg = longText(value, "SVG code");
  return !svg || svg.startsWith("<svg") ? svg : refuse("Paste the SVG code first");
};

export const pastedCode = (value) => longText(value, "code") || refuse("Paste the code first");

// What a piece can be; each one is exactly one of these
const KINDS = {
  t: (t) => fits(t, 500),
  img: (img) => isAddress(img, 1000) || (fits(img, 20000) && DATA_IMAGE.test(img) && !hasControl(img)),
  svg: (svg) => typeof svg === "string" && svg.startsWith("<svg"),
  br: (br) => br === true,
};

// Built anew from the known keys, so nothing else is stored
const cleanPiece = (piece) => {
  check(isObject(piece));
  const kinds = Object.keys(KINDS).filter((key) => piece[key] !== undefined);
  check(kinds.length === 1 && KINDS[kinds[0]](piece[kinds[0]]));
  const clean = { [kinds[0]]: piece[kinds[0]] };
  if (clean.img && piece.alt !== undefined) clean.alt = check(fits(piece.alt, 200)) && piece.alt;
  for (const key of ["b", "i"]) {
    if (piece[key] !== undefined && piece[key] !== false) clean[key] = check(piece[key] === true);
  }
  if (piece.a !== undefined) clean.a = isAddress(piece.a) ? piece.a : refuse(URL_ERROR);
  return clean;
};

// What is kept of pasted code: a flat list, never HTML
export function cleanPieces(value) {
  check(Array.isArray(value));
  const pieces = value.map(cleanPiece).filter((piece) => piece.t !== "");
  if (pieces.length > 40 || Buffer.byteLength(JSON.stringify(pieces)) > 60000) refuse("The code is too long.");
  if (!pieces.some(({ t, img, svg }) => t?.trim() || img || svg)) refuse("Nothing in this code can be shown");
  return pieces;
}
