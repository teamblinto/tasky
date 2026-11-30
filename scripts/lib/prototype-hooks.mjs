// Node module hooks for scripts that load the prototype's JS (read-only
// spec). Inside the prototype, `@/x` means its src/x (jsconfig.json paths),
// and imports leave out the `.js` extension. Nothing in the prototype is
// edited; this only tells Node where its files are.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

let prototypeSrc = "";

export function initialize(data) {
  prototypeSrc = data.prototypeSrc;
}

function withExtension(file) {
  for (const candidate of [file, `${file}.js`, `${file}.jsx`, path.join(file, "index.js")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : "";
  const inPrototype = parent.startsWith(prototypeSrc + path.sep);
  if (inPrototype && (specifier.startsWith("@/") || specifier.startsWith("./") || specifier.startsWith("../"))) {
    const base = specifier.startsWith("@/")
      ? path.join(prototypeSrc, specifier.slice(2))
      : path.resolve(path.dirname(parent), specifier);
    const file = withExtension(base);
    if (file) return nextResolve(pathToFileURL(file).href, context);
  }
  return nextResolve(specifier, context);
}
