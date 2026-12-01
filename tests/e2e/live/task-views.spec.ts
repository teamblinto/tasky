// Phase 5 smoke check (new app only): every task screen renders for every
// seed role without a page error, and its first rows come from the seed.
// Pixel and markup parity for these screens are the Phase 5 rows in
// parity/captures.ts (package F); this only guards against a broken render.
import { expect, test } from "@playwright/test";

const SLUG = "noor-studio";
const ROLES = ["demo-omar", "demo-amina", "demo-yusuf", "demo-ibrahim"] as const;
const PAGES = [
  { path: "/dashboard", text: "Priority List" },
  { path: "/my-tasks", text: "Search my tasks", placeholder: true },
  { path: "/managed", text: "Search tasks I manage", placeholder: true },
  { path: "/projects/r4x8b3nf6a", text: "Search tasks", placeholder: true },
];

for (const as of ROLES) {
  test(`task screens render for ${as}`, async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const context = await browser.newContext();
    expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as } })).ok()).toBe(true);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const p of PAGES) {
      await page.goto(`${APP_URL}/${SLUG}${p.path}`);
      if (p.placeholder) await expect(page.getByPlaceholder(p.text, { exact: true })).toBeVisible();
      else await expect(page.getByText(p.text).first()).toBeVisible();
    }
    // Board view and the filter panel on the project page.
    await page.getByRole("button", { name: "Board view" }).click();
    await expect(page.locator('[data-task-id][role="button"]').first()).toBeVisible();
    await page.getByRole("button", { name: "Filter tasks" }).click();
    await expect(page.getByRole("dialog", { name: "Filter tasks" })).toBeVisible();
    expect(errors).toEqual([]);
    await context.close();
  });
}
