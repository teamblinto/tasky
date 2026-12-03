// Behaviour parity for Phase 13 (implementation-plan §4 Phase 13, §5.5): the
// same scripts against the prototype and the new app, asserting DOM text,
// not pixels. Delete a task, then undo it with the toast's button and with
// Mod+Z; delete a note and restore it from Settings → Trash; delete a
// comment, then undo. They move around with in-app clicks only: a page load
// re-seeds the prototype's localStorage (harness.ts seedPrototype).
import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seedPrototype, signInApp } from "./harness";
import { daysLeftLabel } from "../../../lib/trash";
import { FROZEN_NOW } from "../../../scripts/lib/freeze";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];
const WEBSITE = "r4x8b3nf6a";
/** Website Development: three subtasks and two comments (the first Amina's). */
const DEV = "p8w4n1zr6t";

async function open(app: App, browser: Browser, testInfo: TestInfo, path: string, persona: "owner" | "manager" = "owner") {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (app === "prototype") await seedPrototype(context, PROTOTYPE_URL, persona, prototypeStorage("seed"));
  else {
    // These scripts delete seed data: a fresh copy, and the next user loads it again.
    await loadAppFixture("seed", { mutates: true });
    await signInApp(context, APP_URL, persona);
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

const toast = (page: Page) => page.locator(".zt-undo-toast");
const detail = (page: Page) => page.locator(".zt-task-detail");
const taskRow = (page: Page, name: string) => page.locator("main [data-task-id]", { hasText: name });
/** Notes and Settings are header buttons, beside Create task. */
const headerButton = (page: Page, name: string) => page.getByRole("banner").getByRole("button", { name, exact: true });

/** Opens the row's task, then deletes it from the detail's Task options menu (no confirmation). */
async function deleteTask(page: Page, name: string) {
  await taskRow(page, name).first().click();
  await detail(page).getByRole("button", { name: "Task options", exact: true }).click();
  await page.getByRole("menu", { name: "Task options" }).getByRole("menuitem", { name: "Delete", exact: true }).click();
}

for (const app of APPS) {
  test.describe(`${app}`, () => {
    test("delete a task, then undo it with the button and with Mod+Z", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/projects/${WEBSITE}`);
      const row = taskRow(page, "Website Development");
      await expect(row).toHaveCount(1);
      // The toast's button.
      await deleteTask(page, "Website Development");
      await expect(toast(page)).toContainText("Task deleted");
      await expect(row).toHaveCount(0);
      await toast(page).getByRole("button", { name: "Undo" }).click();
      await expect(toast(page)).toHaveCount(0);
      await expect(row).toHaveCount(1);
      // Ctrl/⌘+Z outside a text field.
      await deleteTask(page, "Website Development");
      await expect(toast(page)).toContainText("Task deleted");
      await expect(row).toHaveCount(0);
      await page.mouse.click(1, 1);
      await page.keyboard.press("ControlOrMeta+z");
      await expect(toast(page)).toHaveCount(0);
      await expect(row).toHaveCount(1);
      // The toast hides by itself after 6 s; Dismiss closes it at once.
      await deleteTask(page, "Website Development");
      await expect(toast(page)).toBeVisible();
      await toast(page).getByRole("button", { name: "Dismiss" }).click();
      await expect(toast(page)).toHaveCount(0);
      await expect(row).toHaveCount(0);
      await context.close();
    });

    test("delete a note and restore it from Trash", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/notes");
      const card = page.locator(".zt-kcard", { hasText: "Ideas for our next sprint" });
      await expect(card).toHaveCount(1);
      await card.hover();
      await card.getByRole("button", { name: "Note options", exact: true }).click();
      const deletedAt = Date.now();
      await page.getByRole("menuitem", { name: "Delete note" }).click();
      await expect(toast(page)).toContainText("Note deleted");
      await expect(card).toHaveCount(0);
      // Settings → Trash: the note, and the seed's deleted task.
      await headerButton(page, "Settings").click();
      await page.locator(".zt-settings-nav").getByRole("button", { name: "Trash", exact: true }).click();
      const rows = page.locator(".zt-trash-row");
      await expect(page.locator(".zt-settings-body")).toContainText("2 deleted items");
      const noteRow = rows.filter({ hasText: "Ideas for our next sprint" });
      // The new app stamps the deletion with the server's real clock; the page counts from the frozen
      // one (differences.md 97: the server's clock is not frozen). On Nov 30, 2026 both read 30.
      const left = app === "prototype" ? "30 days left" : daysLeftLabel(deletedAt, FROZEN_NOW);
      await expect(noteRow).toContainText(`Note · Today · Deleted by Omar Farooq · ${left}`);
      await expect(rows.filter({ hasText: "Archived draft brief" })).toContainText("Task ·");
      await noteRow.getByRole("button", { name: "Restore" }).click();
      await expect(noteRow).toHaveCount(0);
      await expect(page.locator(".zt-settings-body")).toContainText("1 deleted item");
      // Back on the Notes page.
      await headerButton(page, "Notes").click();
      await expect(card).toHaveCount(1);
      await context.close();
    });

    test("delete a comment, then undo", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}`, "manager");
      const comments = detail(page).locator(".zt-comment");
      await expect(comments).toHaveCount(2);
      // Amina's own comment (the manager's).
      const first = comments.nth(0);
      await expect(first).toContainText("Amina Rahman");
      await first.getByRole("button", { name: "Comment options" }).click();
      await page.getByRole("menuitem", { name: "Delete comment" }).click();
      await expect(comments).toHaveCount(1);
      await expect(toast(page)).toContainText("Comment deleted");
      await toast(page).getByRole("button", { name: "Undo" }).click();
      await expect(toast(page)).toHaveCount(0);
      await expect(comments).toHaveCount(2);
      await expect(comments.nth(0)).toContainText("Amina Rahman");
      await context.close();
    });
  });
}
