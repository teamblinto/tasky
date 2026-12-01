// The new-app runner for the parity harness and E2E tests.
//
//   node parity/app-server.mjs test   test build (.next-test) on APP_PORT (3100),
//                                     DB migrated and seeded from fixtures/seed.json
//   node parity/app-server.mjs prod   production build (.next) on PROD_PORT (3300)
//
// Needs the build first: `pnpm build:test` (test) and `pnpm build` (prod).
// It never builds by itself: Playwright starts its web servers in parallel,
// and two `next build`s at once can run a small machine out of memory.
// Migrations and seeding here are harness setup; the app itself never
// migrates at boot.
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const mode = process.argv[2];
if (mode !== "test" && mode !== "prod") {
  console.error("usage: node parity/app-server.mjs test|prod");
  process.exit(2);
}
const test = mode === "test";
const env = {
  ...process.env,
  NEXT_TELEMETRY_DISABLED: "1",
  TASKY_TEST_BUILD: test ? "1" : "",
  PORT: test ? process.env.APP_PORT || "3100" : process.env.PROD_PORT || "3300",
};
if (test) env.DATABASE_URL = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
// shell on Windows: pnpm is a .cmd shim there.
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit", env, shell: process.platform === "win32" });

const distDir = test ? ".next-test" : ".next";
if (!existsSync(path.join(root, distDir, "BUILD_ID")) || !existsSync(path.join(root, "dist/server.js"))) {
  console.error(`No ${mode} build: run \`pnpm ${test ? "build:test" : "build"}\` first (builds run one at a time).`);
  process.exit(1);
}
if (test) {
  if (!env.DATABASE_URL) throw new Error("set E2E_DATABASE_URL (or DATABASE_URL) for the test app");
  run("pnpm", ["exec", "drizzle-kit", "migrate"]);
  run("pnpm", ["exec", "tsx", "scripts/db-seed.ts", "fixtures/seed.json", "--reset"]);
}
const child = spawn(process.execPath, ["dist/server.js"], { cwd: root, stdio: "inherit", env: { ...env, NODE_ENV: "production" } });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
