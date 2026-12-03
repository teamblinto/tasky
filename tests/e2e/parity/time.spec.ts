// Behaviour parity, Phase 11 (implementation-plan §4 Phase 11, §5.5): the
// same scripts against the prototype and the new app on a fresh seed (the
// owner, week of Mon Nov 30), asserting DOM text. They move around with
// in-app clicks only: a page load re-seeds the prototype's localStorage.
//
// The timer has no Pause button in either app (B1.4.4): a timer pauses only
// when Stop's Log time fails to save (over 24h) and is closed. That needs a
// day-long timer, which a script can't make the same way in both apps (the
// new app's timer runs on the server clock), so the timer script is start →
// Stop (logs the time) → the entry is there, then Log time by hand.
import { expect, test, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seedPrototype, signInApp } from "./harness";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];
/** Website Development: the owner's task, with two entries (the owner's and Amina's). */
const DEV = "p8w4n1zr6t";

async function open(app: App, browser: Browser, testInfo: TestInfo, path: string) {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (app === "prototype") await seedPrototype(context, PROTOTYPE_URL, "owner", prototypeStorage("seed"));
  else {
    // These scripts log and delete time and save Timesheet preferences.
    await loadAppFixture("seed", { mutates: true });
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

const detail = (page: Page) => page.locator(".zt-task-detail");
const toast = (page: Page) => page.locator(".zt-undo-toast");
const logTime = (page: Page) => page.getByRole("dialog", { name: "Log time" });
/** "Time entries (n)": the Log time dialog's entry count. */
async function entryCount(page: Page): Promise<number> {
  const head = logTime(page).getByRole("button", { name: /^Time entries/ });
  return Number(/\((\d+)\)/.exec((await head.textContent()) || "")?.[1]);
}
/** A Timesheet row (`.zt-row` holds the name, the day cells and the total). */
const tsRow = (page: Page, name: string) => page.locator("main .zt-row", { hasText: name });
/** The grid header: "Task / Location", the shown days, "Total"; each day's second line is its total. */
const headCell = (page: Page, i: number) => page.locator("main .zt-week-head > span").nth(i).locator(":scope > span").nth(1);
const weekTotal = (page: Page) => page.locator("main .zt-week-head > span").last().locator(":scope > span").nth(1);
/** "1h 41m" → 101 ("—" and "0h" are 0). */
function mins(text: string | null): number {
  let m = 0;
  for (const [, n, unit] of (text || "").matchAll(/(\d+)\s*([hms])/g)) m += Number(n) * (unit === "h" ? 60 : unit === "m" ? 1 : 1 / 60);
  return m;
}
const minsOf = async (l: Locator) => mins(await l.textContent());

for (const app of APPS) {
  test.describe(`${app}`, () => {
    test("start the timer from task detail, stop it (it logs the time), then log time by hand", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}`);
      const panel = detail(page);
      // How many entries the task has.
      await panel.getByRole("button", { name: "Time log", exact: true }).click();
      await expect(logTime(page)).toBeVisible();
      const n = await entryCount(page);
      expect(n).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await expect(logTime(page)).toBeHidden();

      // Start: the detail's button becomes Stop, and the header pill shows the running timer.
      await panel.getByRole("button", { name: "Start timer" }).click();
      const pill = page.getByRole("button", { name: "Open task Website Development (timer running)" });
      await expect(pill).toBeVisible();
      await expect(panel.getByRole("button", { name: "Stop timer and log time" })).toBeVisible();
      await expect(panel.getByRole("timer")).toBeVisible();

      // Stop logs the time straight away and clears the timer (TM:1715-1781).
      await panel.getByRole("button", { name: "Stop timer and log time" }).click();
      await expect(pill).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Stop timer and log time" })).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Start timer" })).toBeVisible();
      await expect(logTime(page)).toBeHidden();

      // The entry is in Log time; then one by hand.
      await panel.getByRole("button", { name: /^Time log/ }).click();
      await expect(logTime(page)).toBeVisible();
      expect(await entryCount(page)).toBe(n + 1);
      await logTime(page).getByRole("textbox", { name: "Time spent" }).fill("45m");
      await logTime(page).getByRole("button", { name: "Save", exact: true }).click();
      // The dialog stays, with its entries list open.
      await expect(logTime(page).getByRole("button", { name: /^Time entries/ })).toContainText(`(${n + 2})`);
      await expect(logTime(page).getByRole("region", { name: "Saved time entries" })).toBeVisible();
      await expect(logTime(page).getByRole("textbox", { name: "Time spent" })).toHaveValue("");
      await context.close();
    });

    test("edit a Timesheet cell: the day, row and week totals follow", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/timesheet");
      const row = tsRow(page, "Send monthly invoices");
      await expect(row).toHaveCount(1);
      // Hide weekends is on: the columns are Mon–Fri, so Tuesday is header cell 2.
      const tue = headCell(page, 2);
      await expect(tue).toContainText(/\d/);
      const before = { day: await minsOf(tue), row: await minsOf(row.locator(".zt-tstotal")), week: await minsOf(weekTotal(page)) };

      await row.getByRole("button", { name: /^Log time on Tue / }).click();
      const input = row.getByPlaceholder("1h 30m");
      await input.fill("1h 30m");
      await expect(row.getByText("1 hour 30 minutes")).toBeVisible();
      await input.press("Enter");
      await expect(input).toHaveCount(0);

      // The cell shows the logged time (break share added: at least 1h 30m).
      const cell = row.getByRole("button", { name: /^[\dhms ]+ logged on Tue / });
      await expect(cell).toBeVisible();
      const added = await minsOf(cell);
      expect(added).toBeGreaterThanOrEqual(90);
      await expect.poll(() => minsOf(tue)).toBe(before.day + added);
      await expect.poll(() => minsOf(row.locator(".zt-tstotal"))).toBe(before.row + added);
      await expect.poll(() => minsOf(weekTotal(page))).toBe(before.week + added);
      await context.close();
    });

    test("add a Timesheet row with Add task, then remove it", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/timesheet");
      const row = tsRow(page, "Plan the website launch");
      await expect(row).toHaveCount(0);
      await page.locator("main").getByRole("button", { name: "Add task", exact: true }).click();
      const picker = page.getByRole("menu", { name: "Choose a task" });
      await expect(picker).toBeVisible();
      await picker.getByRole("textbox", { name: "Search tasks" }).fill("website launch");
      await picker.getByRole("menuitem", { name: /Plan the website launch/ }).click();
      await expect(picker).toBeHidden();
      await expect(row).toHaveCount(1);
      await expect(row.locator(".zt-tstotal")).toHaveText("—");
      // A row with no time this week can go again (shows on hover).
      await row.hover();
      await row.getByRole("button", { name: "Remove Plan the website launch from timesheet" }).click();
      await expect(row).toHaveCount(0);
      await context.close();
    });

    test("delete a time entry, then undo it from the toast", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/timesheet");
      await page.locator("main").getByRole("button", { name: "Time entries", exact: true }).click();
      const entry = page.locator("main .zt-timesheet-entry", { hasText: "Send monthly invoices" });
      await expect(entry).toHaveCount(1);
      await expect(entry).toContainText("Checked logged hours per client");
      await entry.getByRole("button", { name: "Delete entry" }).click();
      await expect(toast(page)).toContainText("Time entry deleted");
      await expect(entry).toHaveCount(0);
      await toast(page).getByRole("button", { name: "Undo" }).click();
      await expect(toast(page)).toHaveCount(0);
      await expect(entry).toHaveCount(1);
      await expect(entry).toContainText("Checked logged hours per client");
      await context.close();
    });
  });
}
