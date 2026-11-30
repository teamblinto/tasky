// Loads modules from the prototype (vendor/tasky-app, read-only) in a Node
// script, with its `@/` imports resolved. PROTOTYPE_DIR overrides the path.
import { register } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PROTOTYPE_DIR = path.resolve(process.env.PROTOTYPE_DIR || path.join(import.meta.dirname, "../../vendor/tasky-app"));
export const PROTOTYPE_SRC = path.join(PROTOTYPE_DIR, "src");

let registered = false;

export async function importPrototype<T = Record<string, unknown>>(relative: string): Promise<T> {
  if (!registered) {
    register("./prototype-hooks.mjs", import.meta.url, { data: { prototypeSrc: PROTOTYPE_SRC } });
    registered = true;
  }
  return (await import(pathToFileURL(path.join(PROTOTYPE_SRC, relative)).href)) as T;
}
