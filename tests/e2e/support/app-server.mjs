// The app runner for the E2E tests.
//
//   node tests/e2e/support/app-server.mjs test   test build (.next-test) on APP_PORT (3020),
//                                     DB migrated and seeded from fixtures/seed.json
//   node tests/e2e/support/app-server.mjs prod   production build (.next) on PROD_PORT (3300)
//
// Needs the build first: `pnpm build:test` (test) and `pnpm build` (prod).
// It never builds by itself: Playwright starts its web servers in parallel,
// and two `next build`s at once can run a small machine out of memory.
// Migrations and seeding here are harness setup; the app itself never
// migrates at boot.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { generateVAPIDKeys } from "web-push";
import { RUNNER_TOKEN } from "./runner-token.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const mode = process.argv[2];
if (mode !== "test" && mode !== "prod") {
  console.error("usage: node tests/e2e/support/app-server.mjs test|prod");
  process.exit(2);
}
const test = mode === "test";
const env = {
  ...process.env,
  NEXT_TELEMETRY_DISABLED: "1",
  TASKY_TEST_BUILD: test ? "1" : "",
  PORT: test ? process.env.APP_PORT || "3020" : process.env.PROD_PORT || "3300",
  // Both servers share the E2E database; only the test build runs jobs. Otherwise the production
  // build's daily jobs purge the frozen seed, and a repeat it makes is announced on its own bus,
  // which the test build's browsers never hear (tests/e2e/live/jobs.spec.ts).
  TASKY_JOBS: test ? "" : "off",
};
env.DATABASE_URL = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
// Auth for local E2E: throwaway values, not secrets. The test build serves
// http://127.0.0.1 (browser flows); the production build is given an https
// base URL, as in production, so its cookies are __Secure- and Secure (SEC-7).
Object.assign(env, {
  BETTER_AUTH_SECRET: "e2e-only-secret-0123456789abcdef0123456789abcdef",
  BETTER_AUTH_URL: test ? `http://127.0.0.1:${env.PORT}` : "https://tasky.e2e.test",
  GOOGLE_CLIENT_ID: "e2e-client-id",
  GOOGLE_CLIENT_SECRET: "e2e-client-secret",
});
// The AI runner is on for the test build only: the hash of the fixed token
// tests/e2e/support/runner.ts plays the runner with. The token is public, so its
// hash must never be configured anywhere else.
env.RUNNER_TOKEN_HASH = test ? createHash("sha256").update(RUNNER_TOKEN).digest("hex") : "";
// Push notifications: a new pair each run (tests/e2e/live/pwa.spec.ts).
const vapid = generateVAPIDKeys();
Object.assign(env, { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey });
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
// The production build gets a stand-in for Google's token endpoint, preloaded
// from the test tree (never part of the app).
const preload = test ? [] : ["--import", "./tests/e2e/support/fake-google.mjs"];
const child = spawn(process.execPath, [...preload, "dist/server.js"], { cwd: root, stdio: "inherit", env: { ...env, NODE_ENV: "production" } });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code) => process.exit(code ?? 0));
