// Makes `%`, `_` and `\` match themselves in a LIKE search (Prisma's `contains` does not escape them)
export const escapeLike = (text) => String(text).replace(/[\\%_]/g, "\\$&");
