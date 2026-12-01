// Spike S7 (implementation-plan §3): a scripted Back/Forward run over 6
// routes keeps the URL, usePathname and the rendered page in agreement, and
// the Navigation API guard vetoes Back. Runs against the test build.
import { expect, test, type Page } from "@playwright/test";

const PAGES = ["dashboard", "inbox", "my-tasks", "notes", "timesheet", "workload"];

async function agree(page: Page, expected: string) {
  const root = page.locator("[data-s7]");
  await expect(root).toHaveAttribute("data-page", expected);
  await expect(root).toHaveAttribute("data-pathname", `/__spike/s7/${expected}`);
  await expect(page).toHaveURL(new RegExp(`/__spike/s7/${expected}$`));
  await expect(page.locator("h1")).toHaveText(expected);
}

test("S7: pushState navigation, then Back/Forward over 6 routes, stays in agreement", async ({ page }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await page.goto(`${APP_URL}/__spike/s7/dashboard`);
  await agree(page, "dashboard");
  for (const p of PAGES.slice(1)) {
    await page.getByRole("button", { name: p, exact: true }).click();
    await agree(page, p);
  }
  expect(await page.evaluate(() => history.length)).toBeGreaterThanOrEqual(6);
  for (let i = PAGES.length - 2; i >= 0; i--) {
    await page.goBack();
    await agree(page, PAGES[i]);
  }
  for (let i = 1; i < PAGES.length; i++) {
    await page.goForward();
    await agree(page, PAGES[i]);
  }
  // Back twice, then a new page: the forward entries are dropped as usual.
  await page.goBack();
  await page.goBack();
  await agree(page, PAGES[3]);
  await page.getByRole("button", { name: "inbox", exact: true }).click();
  await agree(page, "inbox");
  await page.goBack();
  await agree(page, PAGES[3]);
});

test("S7: the guard vetoes Back while there are unsaved changes", async ({ page }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await page.goto(`${APP_URL}/__spike/s7/dashboard`);
  await page.getByRole("button", { name: "inbox", exact: true }).click();
  await agree(page, "inbox");
  await page.getByRole("checkbox").check();
  await page.evaluate(() => history.back());
  await expect(page.locator("[data-s7]")).toHaveAttribute("data-vetoed", "1");
  await agree(page, "inbox");
  await page.getByRole("checkbox").uncheck();
  await page.goBack();
  await agree(page, "dashboard");
});
