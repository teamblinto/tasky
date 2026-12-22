import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The tests check what is sent against the real schemas in ../lib/runner.ts.
  // Its `zod` is this package's, not the root's.
  resolve: { alias: [{ find: /^zod$/, replacement: path.join(import.meta.dirname, "node_modules/zod/index.js") }] },
  // Otherwise the root's PostCSS config is picked up.
  css: { postcss: {} },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
