// Behaviour parity, Phase 12 (implementation-plan §5.5): the same script runs
// against the prototype and the new app on a fresh seed and asserts DOM text:
// complete the active sprint (its unfinished tasks move to the next planned
// one), start that one, create a new sprint and add backlog tasks to it.
// `open` and `shell` as in behaviour.spec.ts.
import { expect, test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seedPrototype, signInApp } from "./harness";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];

async function open(app: App, browser: import("@playwright/test").Browser, testInfo: TestInfo, path: string) {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (app === "prototype") await seedPrototype(context, PROTOTYPE_URL, "owner", prototypeStorage("seed"));
  else {
    await loadAppFixture("seed", { force: true });
    await signInApp(context, APP_URL, "owner");
  }
  const page = await context.newPage();
  await freezeClock(page);
  await page.goto((app === "prototype" ? PROTOTYPE_URL : APP_URL) + path);
  await page.evaluate((css) => document.head.append(Object.assign(document.createElement("style"), { textContent: css })), PROTOTYPE_ONLY_CSS);
  return { page, context };
}

const shell = async (page: Page) => {
  await page.getByText("Loading your workspace…").waitFor({ state: "hidden" });
  await page.getByText("Your workspace").first().waitFor();
  await page.waitForTimeout(500);
};
const menuItem = async (page: Page, sprint: string, item: string) => {
  await page.getByRole("button", { name: `More actions for ${sprint}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const showTeam = (page: Page) => page.getByRole("group", { name: "Show" }).getByRole("button", { name: "Team" }).click();
/** "N of M done" in the shown sprint's header. */
const doneLine = (page: Page, sprint: string) => page.getByRole("region", { name: sprint }).getByText(/ of \d+ done$/);

for (const app of APPS) {
  test.describe(`${app}`, () => {
    test("complete the active sprint into the next, start it, create a sprint and add backlog tasks", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/sprints");
      await shell(page);
      await showTeam(page);
      await expect(page.getByRole("region", { name: "Sprint 2" })).toBeVisible();
      const before = await doneLine(page, "Sprint 2").textContent();
      const [, finished, total] = /(\d+) of (\d+) done/.exec(before || "")!.map(Number);
      expect(total).toBeGreaterThan(finished);
      // What Sprint 3 has planned already.
      await page.getByRole("button", { name: /^Sprint 2/ }).click();
      await page.getByRole("option", { name: /^Sprint 3/ }).click();
      const [, done3, total3] = /(\d+) of (\d+) done/.exec((await doneLine(page, "Sprint 3").textContent()) || "")!.map(Number);
      await page.getByRole("button", { name: /^Sprint 3/ }).click();
      await page.getByRole("option", { name: /^Sprint 2/ }).click();

      // Complete Sprint 2: its unfinished tasks go to Sprint 3, the next planned one.
      await menuItem(page, "Sprint 2", "Complete sprint");
      const complete = page.getByRole("dialog", { name: "Complete Sprint 2" });
      await expect(complete.getByRole("radiogroup", { name: "Move unfinished tasks to" })).toContainText("Sprint 3");
      await complete.getByRole("button", { name: "Complete sprint" }).click();
      await expect(complete).toBeHidden();
      // The page shows Sprint 3 now (no active sprint: the next planned one), with them in it.
      await expect(page.getByRole("region", { name: "Sprint 3" })).toBeVisible();
      await expect(doneLine(page, "Sprint 3")).toHaveText(`${done3} of ${total3 + total - finished} done`);
      // Sprint 2 is under Previous, with what was finished.
      await page.getByRole("button", { name: /^Sprint 3/ }).click();
      await page.getByRole("option", { name: /^Sprint 2/ }).click();
      // Its record counts what it had when completed.
      await expect(doneLine(page, "Sprint 2")).toHaveText(`${finished} of ${total} done`);
      await page.getByRole("button", { name: /^Sprint 2/ }).click();
      await page.getByRole("option", { name: /^Sprint 3/ }).click();

      // Start it.
      await page.getByRole("button", { name: "Start sprint" }).click();
      await expect(page.getByRole("button", { name: "Start sprint" })).toBeHidden();
      await expect(page.getByRole("region", { name: "Out of sprint" })).toBeVisible();

      // A new sprint, after Sprint 3; it is shown once created.
      await page.getByRole("button", { name: "New sprint" }).click();
      const dialog = page.getByRole("dialog", { name: "New sprint" });
      await dialog.getByRole("textbox", { name: "Name" }).fill("Launch sprint");
      await dialog.getByRole("button", { name: "Create sprint" }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole("region", { name: "Launch sprint" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Start sprint" })).toBeDisabled();

      // Add two backlog tasks to it.
      await menuItem(page, "Launch sprint", "Add tasks");
      const add = page.getByRole("dialog", { name: "Add tasks to Launch sprint" });
      const boxes = add.getByRole("checkbox", { name: /^Select “/ });
      await boxes.nth(0).check();
      await boxes.nth(1).check();
      await add.getByRole("button", { name: "Add 2 tasks" }).click();
      await expect(add).toBeHidden();
      await expect(doneLine(page, "Launch sprint")).toHaveText("0 of 2 done");
      await context.close();
    });
  });
}
