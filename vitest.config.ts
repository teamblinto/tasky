import path from "node:path";
import { defineConfig, type Plugin } from "vitest/config";

// The prototype (read-only spec) is the git submodule at vendor/tasky-app,
// pinned to 07e43a7. PROTOTYPE_DIR points elsewhere, e.g. ../tasky-app.
const prototype = path.resolve(process.env.PROTOTYPE_DIR || "vendor/tasky-app");
const root = path.resolve(".");

/**
 * `@/…` means the prototype's src/ inside prototype files and this repo's
 * root everywhere else. `@prototype/…` is the prototype's src/ from tests.
 */
function prototypeAlias(): Plugin {
  return {
    name: "tasky-prototype-alias",
    enforce: "pre",
    async resolveId(source, importer, options) {
      let target: string | null = null;
      if (source.startsWith("@prototype/")) target = path.join(prototype, "src", source.slice("@prototype/".length));
      else if (source.startsWith("@/")) {
        // Importers use forward slashes on Windows too: normalise before comparing.
        const inPrototype = !!importer && path.normalize(importer).startsWith(prototype + path.sep);
        target = path.join(inPrototype ? path.join(prototype, "src") : root, source.slice(2));
      }
      if (!target) return null;
      const resolved = await this.resolve(target, importer, { ...options, skipSelf: true });
      return resolved ?? (await this.resolve(target + ".js", importer, { ...options, skipSelf: true }));
    },
  };
}

export default defineConfig({
  plugins: [prototypeAlias()],
  test: {
    include: ["tests/unit/**/*.test.ts", "lint/**/*.test.ts", "tests/db/**/*.test.ts"],
    environment: "node",
    // TZ is fixed so date helpers behave the same on every machine.
    env: { TZ: "UTC", PROTOTYPE_DIR: prototype },
    fileParallelism: false,
  },
});
