import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import hexAllowlist from "./lint/rules/hex-allowlist.mjs";

// SEC-27: no demo code in the app. The prototype's demo layer (mock sign-in,
// DemoStore, sample data) must not be imported, and browser storage is
// allowed in one file only: the per-viewer UI keys (Phase 2). Data never
// lives in the browser.
const STORAGE_ALLOWED = ["lib/viewerStorage.ts"];
const storageMessage = "SEC-27: browser storage only in lib/viewerStorage.ts (per-viewer UI keys). Data lives in Postgres.";
const demoMessage = "SEC-27: no demo code. The prototype's demo/ layer and modules are the spec, not a dependency.";

// Tests, scripts and the AI runner: never in the app bundle.
const TOOLING = ["tests/**", "scripts/**", "lint/**/*.test.ts", "runner/**"];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    plugins: { tasky: { rules: { "hex-allowlist": hexAllowlist } } },
    rules: {
      "tasky/hex-allowlist": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["**/demo", "**/demo/**", "demo/**"], message: demoMessage },
            { group: ["@prototype/**", "**/vendor/tasky-app/**", "**/tasky-app/**"], message: demoMessage },
          ],
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "localStorage", message: storageMessage },
        { name: "sessionStorage", message: storageMessage },
      ],
      "no-restricted-syntax": [
        "error",
        { selector: "MemberExpression[property.name=/^(localStorage|sessionStorage)$/]", message: storageMessage },
        { selector: "MemberExpression[property.value=/^(localStorage|sessionStorage)$/]", message: storageMessage },
      ],
    },
  },
  {
    files: STORAGE_ALLOWED,
    rules: { "no-restricted-globals": "off", "no-restricted-syntax": "off" },
  },
  {
    files: TOOLING,
    rules: { "no-restricted-imports": "off", "no-restricted-globals": "off", "no-restricted-syntax": "off" },
  },
  globalIgnores([
    ".next/**",
    ".next-test/**",
    "out/**",
    "build/**",
    "dist/**",
    "next-env.d.ts",
    "db/migrations/**",
    "playwright-report/**",
    "test-results/**",
    // Code that must fail these rules; linted by lint/lint-rules.test.ts.
    "lint/fixtures/**",
  ]),
]);

export default eslintConfig;
