import { defineConfig, devices } from "@playwright/test";

// Two servers: the app's test build (seeded through the DB) and its
// production build (guards).
const APP_URL = `http://127.0.0.1:${process.env.APP_PORT || 3020}`;
const PROD_URL = `http://127.0.0.1:${process.env.PROD_PORT || 3300}`;
// The test app runs on E2E_DATABASE_URL (tests/e2e/support/app-server.mjs); the
// workers' fixture resets (db/client.ts reads DATABASE_URL) must reach the same
// database, or every reset after the first test lands in another one.
if (process.env.E2E_DATABASE_URL) process.env.DATABASE_URL = process.env.E2E_DATABASE_URL;

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    ...devices["Desktop Chrome"],
    browserName: "chromium",
    reducedMotion: "reduce",
    timezoneId: "UTC",
    locale: "en-US",
    deviceScaleFactor: 1,
    // Requests go straight to the network, so page.route sees them; pwa.spec.ts allows the worker.
    serviceWorkers: "block",
  },
  projects: [
    { name: "guards", testMatch: /guards\/.*\.spec\.ts/, metadata: { APP_URL, PROD_URL } },
    // Spike scripts kept as regression tests (S7), against the test build.
    { name: "spikes", testMatch: /spikes\/.*\.spec\.ts/, metadata: { APP_URL } },
    // Live updates across two browsers.
    { name: "live", testMatch: /live\/.*\.spec\.ts/, metadata: { APP_URL } },
  ],
  webServer: [
    {
      command: "node tests/e2e/support/app-server.mjs test",
      url: `${APP_URL}/readyz`,
      timeout: 10 * 60_000,
      reuseExistingServer: !process.env.CI,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: "node tests/e2e/support/app-server.mjs prod",
      url: `${PROD_URL}/healthz`,
      timeout: 10 * 60_000,
      reuseExistingServer: !process.env.CI,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
