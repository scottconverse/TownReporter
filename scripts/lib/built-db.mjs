/*
  Read the built server's database client from a walk script.

  The bundler gives every export of `.output/server/_chunks/db.mjs` a
  one-letter alias, and the letters move when db.ts gains an export. Two
  walks asked for `s`; that letter became `getPglite`, whose query() returns
  `{ rows }` and not an array, so they died in setup. The function keeps its
  own name in the build, so find it by that name.
*/
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The one export whose function name is `name`; throws when it is absent. */
export function exportByFunctionName(mod, name) {
  const found = Object.values(mod).find((value) => typeof value === "function" && value.name === name);
  if (!found) throw new Error(`the built server has no exported function named ${name}`);
  return found;
}

export async function builtSql(root = process.cwd()) {
  const mod = await import(pathToFileURL(join(root, ".output/server/_chunks/db.mjs")).href);
  return exportByFunctionName(mod, "getSql")();
}
