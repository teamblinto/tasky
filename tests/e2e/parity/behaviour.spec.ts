// Behaviour parity (implementation-plan §5.5): the same script runs against
// the prototype and the new app and asserts URL, DOM text and focus, not
// pixels. Phase 2: `?`, the Escape order, G + key sequences, and keyboard
// handling in a menu and a sortable list.
import { expect, test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage, type Fixture } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seedPrototype, signInApp } from "./harness";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];

async function open(app: App, browser: import("@playwright/test").Browser, testInfo: TestInfo, path: string, fixture: Fixture = "empty") {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (app === "prototype") await seedPrototype(context, PROTOTYPE_URL, "owner", prototypeStorage(fixture));
  else {
    await loadAppFixture(fixture);
    await signInApp(context, APP_URL, "owner");
  }
  const page = await context.newPage();
  await freezeClock(page);
  await page.goto((app === "prototype" ? PROTOTYPE_URL : APP_URL) + path);
  await page.evaluate((css) => document.head.append(Object.assign(document.createElement("style"), { textContent: css })), PROTOTYPE_ONLY_CSS);
  return { page, context };
}

/** The shell is painted and its document listeners (attached in effects) are live. */
const shell = async (page: Page) => {
  await page.getByText("Your workspace").first().waitFor();
  await page.waitForTimeout(500);
};
const shortcuts = (page: Page) => page.locator('[aria-labelledby="zt-shortcuts-title"]');
const path = (page: Page) => new URL(page.url()).pathname;
const activeLabel = (page: Page) => page.evaluate(() => (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || "").trim());

for (const app of APPS) {
  test.describe(`${app}`, () => {
    test("? opens and closes the Keyboard shortcuts dialog", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard");
      await shell(page);
      await page.keyboard.press("Shift+Slash");
      await expect(shortcuts(page)).toBeVisible();
      await expect(page.locator("#zt-shortcuts-title")).toHaveText("Keyboard shortcuts");
      await page.keyboard.press("Shift+Slash");
      await expect(shortcuts(page)).toBeHidden();
      await context.close();
    });

    test("Escape closes one layer at a time", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard");
      await shell(page);
      // The profile menu: Escape closes it and puts focus back on the avatar.
      const avatar = page.getByRole("button", { name: "Your profile menu" });
      await avatar.click();
      await expect(avatar).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Escape");
      await expect(avatar).toHaveAttribute("aria-expanded", "false");
      expect(await activeLabel(page)).toBe("Your profile menu");
      // The shortcuts dialog over the page.
      await page.locator("body").press("Shift+Slash");
      await expect(shortcuts(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(shortcuts(page)).toBeHidden();
      // "/" focuses the search; Escape leaves it.
      await page.locator("body").press("/");
      expect(await activeLabel(page)).toBe("Search");
      await page.keyboard.press("Escape");
      expect(await activeLabel(page)).not.toBe("Search");
      // Nothing left open: Escape changes nothing.
      const before = page.url();
      await page.keyboard.press("Escape");
      expect(page.url()).toBe(before);
      await context.close();
    });

    test("G then a letter opens a page; the sequence lapses after a second", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard");
      await shell(page);
      const steps: [string, string, string][] = [
        ["i", "/noor-studio/inbox", "Inbox"],
        ["m", "/noor-studio/my-tasks", "My Tasks"],
        ["r", "/noor-studio/managed", "Managed by Me"],
        ["t", "/noor-studio/timesheet", "Timesheet"],
        ["w", "/noor-studio/workload", "Workload"],
        ["d", "/noor-studio/dashboard", "Dashboard"],
      ];
      for (const [key, url, title] of steps) {
        await page.locator("body").press("g");
        await page.locator("body").press(key);
        await expect.poll(() => path(page), `g ${key}`).toBe(url);
        await expect(page).toHaveTitle(`${title} · Noor Studio`);
      }
      // Back returns to the previous page (pushState history).
      await page.goBack();
      await expect.poll(() => path(page)).toBe("/noor-studio/workload");
      // G, then more than a second: the letter does nothing.
      await page.locator("body").press("g");
      await page.clock.fastForward(1100);
      await page.locator("body").press("i");
      await page.waitForTimeout(300);
      expect(path(page)).toBe("/noor-studio/workload");
      await context.close();
    });

    test("menu keys: focus moves into the menu, arrows / Home / End move, Escape closes", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard");
      await shell(page);
      await page.getByRole("button", { name: "Your profile menu" }).click();
      const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
      await expect.poll(focused).toBe("Settings");
      await page.keyboard.press("ArrowDown");
      expect(await focused()).toBe("Keyboard shortcuts");
      await page.keyboard.press("End");
      expect(await focused()).toBe("Log out");
      await page.keyboard.press("ArrowDown");
      expect(await focused()).toBe("Settings");
      await page.keyboard.press("Home");
      expect(await focused()).toBe("Settings");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Your profile menu" })).toHaveAttribute("aria-expanded", "false");
      await context.close();
    });

    test("sortable: ArrowDown / ArrowUp on a drag handle move the row", async ({ browser }, testInfo) => {
      // Prototype: the first space's projects in the sidebar (seed). New app:
      // the primitives harness page with the same row markup (Phase 3 moves
      // this to the real sidebar).
      const { page, context } = await open(app, browser, testInfo, app === "prototype" ? "/noor-studio/dashboard" : "/__parity/primitives", "seed");
      const list = page.locator("[data-sort-id]").first().locator("xpath=..");
      await list.waitFor();
      const order = () => list.locator(":scope > [data-sort-id]").evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.sortId));
      const before = await order();
      expect(before.length).toBeGreaterThan(1);
      await list.locator("[data-sort-handle]").first().focus();
      await page.keyboard.press("ArrowDown");
      await expect.poll(order).toEqual([before[1], before[0], ...before.slice(2)]);
      // The moved row's handle keeps focus, so ArrowUp moves it back.
      await page.keyboard.press("ArrowUp");
      await expect.poll(order).toEqual(before);
      // At the top, ArrowUp does nothing.
      await list.locator("[data-sort-handle]").first().focus();
      await page.keyboard.press("ArrowUp");
      await page.waitForTimeout(200);
      expect(await order()).toEqual(before);
      await context.close();
    });
  });
}
