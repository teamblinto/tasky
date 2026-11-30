import path from "node:path";
import { defineConfig } from "vitest/config";

// The prototype (read-only spec) is the git submodule at vendor/tasky-app,
// pinned to 07e43a7. PROTOTYPE_DIR points elsewhere, e.g. ../tasky-app.
const prototype = path.resolve(process.env.PROTOTYPE_DIR || "vendor/tasky-app");

export default defineConfig({
  resolve: {
    alias: [
      // The prototype's own `@/…` imports resolve inside the prototype.
      { find: /^@\/(demo|lib|model|components|hooks)\//, replacement: `${prototype}/src/$1/` },
      { find: /^@prototype\//, replacement: `${prototype}/src/` },
      { find: /^@\//, replacement: `${path.resolve(".")}/` },
    ],
  },
  test: {
    include: ["tests/unit/**/*.test.ts", "lint/**/*.test.ts", "tests/db/**/*.test.ts"],
    environment: "node",
    // TZ is fixed so date helpers behave the same on every machine.
    env: { TZ: "UTC", PROTOTYPE_DIR: prototype },
    fileParallelism: false,
  },
});
