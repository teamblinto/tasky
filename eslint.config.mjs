import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    ".next-test/**",
    "out/**",
    "build/**",
    "dist/**",
    "next-env.d.ts",
    // The prototype (read-only spec) and generated output.
    "vendor/**",
    ".parity/**",
    "db/migrations/**",
    "playwright-report/**",
    "test-results/**",
  ]),
]);

export default eslintConfig;
