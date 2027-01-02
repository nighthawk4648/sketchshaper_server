// Makes `%`, `_` and `\` match themselves in a LIKE search (Prisma's `contains` does not escape them)
export const escapeLike = (text) => String(text).replace(/[\\%_]/g, "\\$&");

// What was typed in a search box: trimmed, at most 100 characters, taken literally; "" when there is nothing
export const searchTerm = (value) => (typeof value === "string" ? escapeLike(value.trim().slice(0, 100)) : "");
