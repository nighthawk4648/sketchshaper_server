// The named fields of a request body, plain values only: an object would reach the database as a write to other tables.
// File columns are never named here; their value comes from the uploaded file alone.
export const plainFields = (body, names) =>
  Object.fromEntries(
    names
      .filter((name) => Object.hasOwn(body, name) && (body[name] === null || typeof body[name] !== "object"))
      .map((name) => [name, body[name]]),
  );
