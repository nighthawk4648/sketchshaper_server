import fs from "fs";
import path from "path";

const folder = path.resolve("node_modules/.cache/test-rows");

// For tests that change real rows of the dev database. The rows are also kept in a file, so that a run that was
// killed is made good by the next one. Returns the function that puts them back.
export async function keepRows(name, read, restore) {
  const file = path.join(folder, `${name}.json`);
  if (fs.existsSync(file)) {
    // The rows may have been edited since: an old copy is for a person to judge
    if (Date.now() - fs.statSync(file).mtimeMs > 3_600_000) throw new Error(`Old rows of a killed test run: look at ${file}, then delete it.`);
    await restore(JSON.parse(fs.readFileSync(file, "utf8")));
  }
  const rows = await read();
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(rows));
  return async () => {
    await restore(rows);
    fs.rmSync(file);
  };
}
