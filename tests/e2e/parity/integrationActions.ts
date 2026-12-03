// Phase 15 capture actions (parity/captures.ts integrationStates): Settings →
// Imports / Exports and Tasky API. Registered in harness.ts ACTIONS. They
// run identically in both apps. A new token's value and its row's dates are
// pinned to fixed text before the capture: the token is random in both apps,
// and the new app dates it on the server (real time) while the prototype uses
// the frozen browser clock.
import type { Page } from "@playwright/test";

const body = (page: Page) => page.locator(".zt-settings-body");
const away = (page: Page) => page.mouse.move(1, 1);
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name }).waitFor();

async function openSources(page: Page) {
  await body(page).getByRole("button", { name: "Import", exact: true }).click();
  await body(page).getByText("Select source of import").waitFor();
}

async function openExport(page: Page) {
  await body(page).getByRole("button", { name: "Export", exact: true }).click();
  await dialog(page, "Export workspace data");
}

async function createToken(page: Page) {
  await body(page).getByRole("button", { name: "Create token" }).click();
  await dialog(page, "Create API token");
  await page.getByRole("dialog", { name: "Create API token" }).getByRole("textbox").fill("Reporting sync");
  await page.getByRole("dialog", { name: "Create API token" }).getByRole("button", { name: "Create token" }).click();
  await dialog(page, "Copy your API token");
}

/** The same token text and dates in both apps (see the header). */
async function pinTokenText(page: Page) {
  await page.evaluate(() => {
    const token = document.querySelector<HTMLInputElement>("[data-zt-token]");
    if (token) token.value = `tsk_${"0".repeat(32)}`;
    for (const code of document.querySelectorAll(".zt-settings-body code")) code.textContent = "tsk_••••••••0000";
    for (const span of document.querySelectorAll<HTMLElement>(".zt-settings-body span[data-tip]")) {
      if (span.textContent?.startsWith("Created ")) span.textContent = "Created 11/30/2026";
    }
  });
}

export const INTEGRATION_ACTIONS = {
  "imports-sources": async (page: Page) => {
    await openSources(page);
    await away(page);
  },
  "imports-clickup": async (page: Page) => {
    await openSources(page);
    await body(page).getByRole("button", { name: /ClickUp/ }).click();
    await dialog(page, "Connect your ClickUp workspace");
    await away(page);
  },
  "imports-spreadsheet": async (page: Page) => {
    await openSources(page);
    await body(page).getByRole("button", { name: /Spreadsheet/ }).click();
    await dialog(page, "Import from a spreadsheet");
    await away(page);
  },
  "imports-toast": async (page: Page) => {
    await openSources(page);
    await body(page).getByRole("button", { name: /ClickUp/ }).click();
    await page.getByRole("dialog", { name: "Connect your ClickUp workspace" }).getByRole("button", { name: "Connect ClickUp" }).click();
    await page.locator(".zt-undo-toast", { hasText: "Connecting to ClickUp is available in the full version." }).waitFor();
    await away(page);
  },
  "imports-export": async (page: Page) => {
    await openExport(page);
    await away(page);
  },
  "imports-export-location": async (page: Page) => {
    await openExport(page);
    await page.getByRole("dialog", { name: "Export workspace data" }).getByRole("button", { name: /^Location/ }).click();
    await page.getByRole("menu", { name: "Choose locations" }).waitFor();
    await page.getByRole("menuitemcheckbox").first().click();
    await away(page);
  },
  "api-create": async (page: Page) => {
    await body(page).getByRole("button", { name: "Create token" }).click();
    await dialog(page, "Create API token");
    await away(page);
  },
  "api-token-shown": async (page: Page) => {
    await createToken(page);
    await pinTokenText(page);
    await away(page);
  },
  "api-token-list": async (page: Page) => {
    await createToken(page);
    await page.getByRole("dialog", { name: "Copy your API token" }).getByRole("button", { name: "Done" }).click();
    await body(page).getByRole("button", { name: "Revoke" }).waitFor();
    await pinTokenText(page);
    await away(page);
  },
  "api-revoke": async (page: Page) => {
    await createToken(page);
    await page.getByRole("dialog", { name: "Copy your API token" }).getByRole("button", { name: "Done" }).click();
    await body(page).getByRole("button", { name: "Revoke" }).click();
    await dialog(page, "Revoke token?");
    await pinTokenText(page);
    await away(page);
  },
};
