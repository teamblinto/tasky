// Phase 14 capture actions: a query typed into the header search, run the
// same way in both apps (phones unfold the field from its icon first).
import type { Page } from "@playwright/test";

async function search(page: Page, query: string) {
  const toggle = page.locator(".zt-search-toggle");
  if (await toggle.isVisible()) await toggle.click();
  const input = page.locator('input[aria-label="Search"]');
  await input.click();
  await page.keyboard.type(query);
  await page.locator("#global-search-results").waitFor();
  // The popover is placed under the field after it mounts.
  await page.waitForTimeout(500);
}

export const SEARCH_ACTIONS = {
  // Tasks and notes (every role can open Website).
  "search-results": (page: Page) => search(page, "launch"),
  "search-empty": (page: Page) => search(page, "zzqx"),
  // Matches a task's name and, past character 30, Website's "Launch plan" text: "Website · …".
  "search-note": (page: Page) => search(page, "redirects"),
} as const;
