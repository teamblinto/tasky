import { defineConfig, devices } from "@playwright/test";

// Three servers: the prototype (parity reference), the new app's test build
// (seeded through the DB) and the new app's production build (guards).
// Pixel comparisons run when CI or PARITY_PIXELS=1 is set (implementation-
// plan §5.2: one pinned Chromium on Linux in CI).
const PROTOTYPE_URL = `http://127.0.0.1:${process.env.PROTOTYPE_PORT || 3200}`;
// 3020: the same digits as the prototype's 3200, so pages that print the
// host (the create-workspace link field) render text of the same width.
const APP_URL = `http://127.0.0.1:${process.env.APP_PORT || 3020}`;
const PROD_URL = `http://127.0.0.1:${process.env.PROD_PORT || 3300}`;
// The test app runs on E2E_DATABASE_URL (parity/app-server.mjs); the workers'
// fixture resets (db/client.ts reads DATABASE_URL) must reach the same
// database, or every reset after the first test lands in another one.
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./test-results",
  // Live prototype captures are written here at run time; never committed.
  snapshotPathTemplate: "./.parity/live/{testFilePath}/{arg}{ext}",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  expect: {
    // implementation-plan §5.2.
    toHaveScreenshot: { maxDiffPixelRatio: 0.001, threshold: 0.1, animations: "disabled", caret: "hide" },
  },
  use: {
    ...devices["Desktop Chrome"],
    browserName: "chromium",
    reducedMotion: "reduce",
    timezoneId: "UTC",
    locale: "en-US",
    deviceScaleFactor: 1,
  },
  projects: [
    { name: "parity", testMatch: /parity\/.*\.spec\.ts/, metadata: { PROTOTYPE_URL, APP_URL } },
    { name: "guards", testMatch: /guards\/.*\.spec\.ts/, metadata: { APP_URL, PROD_URL } },
    // Spike scripts kept as regression tests (S7), against the test build.
    { name: "spikes", testMatch: /spikes\/.*\.spec\.ts/, metadata: { APP_URL } },
    // New app only (implementation-plan §5.5): live updates across two browsers.
    { name: "live", testMatch: /live\/.*\.spec\.ts/, metadata: { APP_URL } },
  ],
  webServer: [
    {
      command: "node parity/prototype.mjs serve",
      url: `${PROTOTYPE_URL}/login`,
      timeout: 15 * 60_000,
      reuseExistingServer: !process.env.CI,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "node parity/app-server.mjs test",
      url: `${APP_URL}/readyz`,
      timeout: 10 * 60_000,
      reuseExistingServer: !process.env.CI,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "node parity/app-server.mjs prod",
      url: `${PROD_URL}/healthz`,
      timeout: 10 * 60_000,
      reuseExistingServer: !process.env.CI,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
