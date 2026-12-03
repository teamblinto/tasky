import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // `@/…` is this repo's root (tsconfig.json paths).
  resolve: { alias: [{ find: /^@\//, replacement: path.resolve(".") + "/" }] },
  test: {
    include: ["tests/unit/**/*.test.ts", "lint/**/*.test.ts", "tests/db/**/*.test.ts"],
    environment: "node",
    // TZ is fixed so date helpers behave the same on every machine.
    env: { TZ: "UTC" },
    fileParallelism: false,
  },
});
