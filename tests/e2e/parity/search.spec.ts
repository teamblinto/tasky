// Behaviour parity for Phase 14 (implementation-plan §4 Phase 14, §5.5): the
// same scripts against the prototype and the new app, asserting DOM state,
// not pixels. `/` focuses the header search, typing shows results, the arrow
// keys move the highlight (wrapping, tracked by aria-activedescendant),
// Enter opens the highlighted item, Escape closes the results and keeps the
// query, and Mod+K opens them again. Nothing here changes data.
import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seedPrototype, signInApp } from "./harness";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];

async function open(app: App, browser: Browser, testInfo: TestInfo, path: string) {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (app === "prototype") await seedPrototype(context, PROTOTYPE_URL, "owner", prototypeStorage("seed"));
  else {
    await loadAppFixture("seed");
    await signInApp(context, APP_URL, "owner");
  }
  const page = await context.newPage();
  await freezeClock(page);
  await page.goto((app === "prototype" ? PROTOTYPE_URL : APP_URL) + path);
  await page.evaluate((css) => document.head.append(Object.assign(document.createElement("style"), { textContent: css })), PROTOTYPE_ONLY_CSS);
  await page.getByText("Loading your workspace…").waitFor({ state: "hidden" });
  await page.getByText("Your workspace").first().waitFor();
  await page.waitForTimeout(500);
  return { page, context };
}

const input = (page: Page) => page.locator('input[aria-label="Search"]');
const results = (page: Page) => page.getByRole("listbox", { name: "Search results" });
const options = (page: Page) => results(page).getByRole("option");
/** The highlighted row: the one aria-activedescendant names, and the only one selected. */
async function expectActive(page: Page, index: number) {
  await expect(input(page)).toHaveAttribute("aria-activedescendant", `search-result-${index}`);
  await expect(options(page).nth(index)).toHaveAttribute("aria-selected", "true");
  await expect(results(page).locator('[role="option"][aria-selected="true"]')).toHaveCount(1);
}
/** A row's title (its first line). */
const titleOf = (page: Page, index: number) => options(page).nth(index).locator("span.truncate").first().innerText();

for (const app of APPS) {
  test.describe(`${app}`, () => {
    test("/, type, arrows, Enter opens the highlighted task", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio");
      await page.keyboard.press("/");
      await expect(input(page)).toBeFocused();
      await expect(results(page)).toHaveCount(0);
      await page.keyboard.type("launch");
      await expect(results(page)).toBeVisible();
      await expect(input(page)).toHaveAttribute("aria-expanded", "true");
      // Groups with their counts: two tasks, two notes (the owner's checklist and Website's plan).
      await expect(results(page)).toContainText("Tasks");
      await expect(results(page)).toContainText("Notes");
      const count = await options(page).count();
      expect(count).toBe(4);
      await expectActive(page, 0);
      await page.keyboard.press("ArrowDown");
      await expectActive(page, 1);
      // Up from the first row wraps to the last.
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("ArrowUp");
      await expectActive(page, count - 1);
      await page.keyboard.press("ArrowDown");
      await expectActive(page, 0);
      await page.keyboard.press("ArrowDown");
      await expectActive(page, 1);
      // Row 1 is the second task: Enter opens it, clears the field and closes the results.
      const title = await titleOf(page, 1);
      await page.keyboard.press("Enter");
      await expect(results(page)).toHaveCount(0);
      await expect(input(page)).toHaveValue("");
      await expect(input(page)).not.toBeFocused();
      await expect(page.locator(".zt-task-detail").getByRole("textbox", { name: "Task name" })).toHaveValue(title);
      await context.close();
    });

    test("Enter on a project note's row opens it on the project's Notes tab", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio");
      await page.keyboard.press("/");
      await page.keyboard.type("redirects");
      // A task ("Map redirects from the old site"), then Website's "Launch plan", matched in its text.
      await expect(options(page)).toHaveCount(2);
      await expect(options(page).nth(1)).toContainText("Launch plan");
      await expect(options(page).nth(1)).toContainText("Website · …");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await expect(page.locator('[role="dialog"][aria-label="Edit note"]')).toBeVisible();
      await expect(page).toHaveURL(/\/projects\/r4x8b3nf6a\/notes\/n4w8k2pt6c$/);
      await context.close();
    });

    test("no results, Escape keeps the query, Mod+K opens the results again", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio");
      await page.keyboard.press("/");
      await page.keyboard.type("zzqx");
      await expect(results(page)).toContainText("No results for “zzqx”");
      await expect(results(page)).toContainText("Try a different word, or check the spelling.");
      await expect(input(page)).not.toHaveAttribute("aria-activedescendant", /.+/);
      await page.keyboard.press("Escape");
      await expect(results(page)).toHaveCount(0);
      await expect(input(page)).toHaveValue("zzqx");
      await expect(input(page)).not.toBeFocused();
      await page.keyboard.press("ControlOrMeta+k");
      await expect(input(page)).toBeFocused();
      await expect(results(page)).toBeVisible();
      // A click outside the results and the field closes them.
      await page.locator(".zt-header-day").click();
      await expect(results(page)).toHaveCount(0);
      await context.close();
    });
  });
}
