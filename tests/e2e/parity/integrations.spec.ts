// Behaviour parity for Phase 15 (implementation-plan §4 Phase 15, §5.5): the
// same scripts against the prototype and the new app, asserting DOM text,
// not pixels. Create, copy and revoke a token; an export downloads; the
// imports end in the "available in the full version" toast. They move around
// with in-app clicks only: a page load re-seeds the prototype's localStorage
// (harness.ts seedPrototype).
import { readFile } from "node:fs/promises";
import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seedPrototype, signInApp } from "./harness";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];

async function open(app: App, browser: Browser, testInfo: TestInfo, tab: "api" | "imports") {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const origin = app === "prototype" ? PROTOTYPE_URL : APP_URL;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  if (app === "prototype") await seedPrototype(context, PROTOTYPE_URL, "owner", prototypeStorage("seed"));
  else {
    // Tokens and exports are written: a fresh copy, and the next user loads it again.
    await loadAppFixture("seed", { mutates: true });
    // A new session: token.create needs a sign-in within 10 minutes.
    await signInApp(context, APP_URL, "owner");
  }
  const page = await context.newPage();
  await freezeClock(page);
  await page.goto(`${origin}/noor-studio/settings/${tab}`);
  await page.evaluate((css) => document.head.append(Object.assign(document.createElement("style"), { textContent: css })), PROTOTYPE_ONLY_CSS);
  await page.getByText("Loading your workspace…").waitFor({ state: "hidden" });
  await page.getByText("My settings").first().waitFor();
  await page.waitForTimeout(500);
  return { page, context };
}

const body = (page: Page) => page.locator(".zt-settings-body");
const toast = (page: Page) => page.locator(".zt-undo-toast");

for (const app of APPS) {
  test.describe(`${app}`, () => {
    test("create, copy and revoke a token", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "api");
      await expect(body(page)).toContainText("No API tokens yet");
      await expect(body(page)).toContainText("0 of 50 tokens used");

      // Create: a description and an expiry.
      await body(page).getByRole("button", { name: "Create token" }).click();
      const create = page.getByRole("dialog", { name: "Create API token" });
      await expect(create).toContainText("A token acts as you.");
      await create.getByRole("textbox").fill("Reporting sync");
      await create.getByRole("radio", { name: "30 days" }).check();
      await create.getByRole("button", { name: "Create token" }).click();
      await expect(create).toHaveCount(0);

      // Shown once: Copy puts it on the clipboard; a click outside doesn't close it.
      const reveal = page.getByRole("dialog", { name: "Copy your API token" });
      await expect(reveal).toContainText("Copy this token now. You won’t be able to see it again.");
      const input = reveal.getByRole("textbox", { name: "API token" });
      const token = await input.inputValue();
      expect(token).toMatch(/^tsk_[0-9a-f]{32}$/);
      await reveal.getByRole("button", { name: "Copy" }).click();
      await expect(reveal).toContainText("Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
      await page.mouse.click(5, 5);
      await expect(reveal).toBeVisible();
      await reveal.getByRole("button", { name: "Done" }).click();
      await expect(reveal).toHaveCount(0);

      // Listed, masked to its last four characters.
      await expect(body(page)).toContainText("1 of 50 tokens used");
      await expect(body(page)).toContainText("Reporting sync");
      await expect(body(page).locator("code")).toHaveText(`tsk_••••••••${token.slice(-4)}`);
      await expect(body(page)).toContainText("Never used");
      await expect(body(page)).not.toContainText(token);

      // Revoke, after the confirm.
      await body(page).getByRole("button", { name: "Revoke" }).click();
      const confirm = page.getByRole("dialog", { name: "Revoke token?" });
      await expect(confirm).toContainText("“Reporting sync” stops working right away, and anything using it loses access. This can’t be undone.");
      await confirm.getByRole("button", { name: "Revoke" }).click();
      await expect(confirm).toHaveCount(0);
      await expect(body(page)).toContainText("No API tokens yet");
      await expect(body(page)).toContainText("0 of 50 tokens used");
      await context.close();
    });

    test("an export downloads", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "imports");
      const rows = body(page).locator(".zt-row");
      await expect(body(page)).toContainText("History");
      const before = await rows.count();

      await body(page).getByRole("button", { name: "Export", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Export workspace data" });
      const exportBtn = dialog.getByRole("button", { name: "Export", exact: true });
      await expect(exportBtn).toHaveAttribute("aria-disabled", "true");
      await dialog.getByRole("button", { name: /^Location/ }).click();
      await page.getByRole("menuitemcheckbox", { name: "Noor Studio, space" }).click();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu", { name: "Choose locations" })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: /^Location/ })).toContainText("Noor Studio");

      const download = page.waitForEvent("download");
      await exportBtn.click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(/^tasky-export-\d{4}-\d{2}-\d{2}\.csv$/);
      const text = await readFile((await file.path())!, "utf8");
      const lines = text.split("\r\n");
      expect(lines[0]).toBe("Type,Task,Project,Status,Person,Date,Details");
      expect(lines.some((l) => l.startsWith("Task,"))).toBe(true);

      // The History has the new export first.
      await expect(rows).toHaveCount(before + 1);
      await expect(rows.first()).toContainText("Export");
      await expect(rows.first()).toContainText(`Exported ${(lines.length - 1).toLocaleString("en-US")} items`);
      await expect(rows.first().getByRole("button", { name: "Download this export" })).toBeVisible();
      await context.close();
    });

    test("imports end in the 'available in the full version' toast", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "imports");
      await body(page).getByRole("button", { name: "Import", exact: true }).click();
      await expect(body(page)).toContainText("Select source of import");

      await body(page).getByRole("button", { name: /ClickUp/ }).click();
      await page.getByRole("dialog", { name: "Connect your ClickUp workspace" }).getByRole("button", { name: "Connect ClickUp" }).click();
      await expect(toast(page)).toContainText("Connecting to ClickUp is available in the full version.");

      await body(page).getByRole("button", { name: /Spreadsheet/ }).click();
      const sheet = page.getByRole("dialog", { name: "Import from a spreadsheet" });
      await expect(sheet.getByRole("button", { name: "Continue" })).toHaveAttribute("aria-disabled", "true");
      await sheet.locator('input[type="file"]').setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
      await expect(sheet).toContainText("Choose a CSV or Excel file (.csv, .xlsx or .xls).");
      await sheet.locator('input[type="file"]').setInputFiles({ name: "tasks.csv", mimeType: "text/csv", buffer: Buffer.from("Name\nA\n") });
      await expect(sheet).toContainText("tasks.csv");
      await sheet.getByRole("button", { name: "Continue" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(toast(page)).toContainText("Importing spreadsheets is available in the full version.");

      // Nothing was imported: the History is unchanged.
      await body(page).getByRole("button", { name: "Back to imports" }).click();
      await expect(body(page)).toContainText("Imported 318 of 319 items");
      await context.close();
    });
  });
}
