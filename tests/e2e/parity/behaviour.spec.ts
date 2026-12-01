// Behaviour parity (implementation-plan §5.5): the same script runs against
// the prototype and the new app and asserts URL, DOM text and focus, not
// pixels. Phase 2: `?`, the Escape order, G + key sequences, and keyboard
// handling in a menu and a sortable list. Phase 3: create, rename, move and
// reorder spaces and projects; share a project with a guest, who then sees
// only that project.
import { expect, test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage, type Fixture } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seed, seedPrototype, signInApp } from "./harness";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];

type OpenOptions = {
  persona?: "owner" | "guest";
  /** Scripts that change data start from a fresh copy. */
  fresh?: boolean;
  /** The prototype's data to start from (its localStorage); the new app keeps what its database has. */
  storage?: Record<string, string>;
};

async function open(app: App, browser: import("@playwright/test").Browser, testInfo: TestInfo, path: string, fixture: Fixture = "empty", opts: OpenOptions = {}) {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const persona = opts.persona ?? "owner";
  const context: BrowserContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (app === "prototype") await seedPrototype(context, PROTOTYPE_URL, persona, opts.storage ?? prototypeStorage(fixture));
  else {
    if (!opts.storage) await loadAppFixture(fixture, { force: !!opts.fresh });
    await signInApp(context, APP_URL, persona);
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
      // The sidebar's first sortable list: the Client sites folder's projects (seed).
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard", "seed", { fresh: true });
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

    test("create a space, a project in it, then rename the project", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard", "seed", { fresh: true });
      await shell(page);
      const aside = page.locator(".zt-aside");
      await page.getByRole("button", { name: "New space" }).click();
      const spaceDialog = page.getByRole("dialog", { name: "Create space" });
      await expect(spaceDialog.locator("input")).toBeFocused();
      await spaceDialog.locator("input").fill("Clients");
      await page.keyboard.press("Enter");
      await expect(spaceDialog).toBeHidden();
      await expect(aside.getByRole("button", { name: "Clients", exact: true })).toHaveAttribute("aria-expanded", "true");

      await page.getByRole("button", { name: "New project or folder in Clients" }).click();
      await page.locator(".zt-popover").getByRole("menuitem", { name: "New project" }).click();
      const projectDialog = page.getByRole("dialog", { name: "Create project" });
      await expect(projectDialog.locator('button[aria-haspopup="listbox"]')).toContainText("Clients");
      // A taken name is refused while typing.
      await projectDialog.locator("input").fill("website");
      await expect(projectDialog.getByText("A project with this name already exists.")).toBeVisible();
      await projectDialog.locator("input").fill("Acme");
      await projectDialog.getByRole("button", { name: "Create project" }).click();
      await expect(projectDialog).toBeHidden();
      // The new project's page opens.
      await expect.poll(() => path(page)).toMatch(/^\/noor-studio\/projects\/[a-z0-9]{10}$/);
      await expect(page).toHaveTitle("Acme · Noor Studio");

      const row = (name: string) => aside.locator(".zt-pjrow", { hasText: name });
      await row("Acme").getByRole("button", { name: "Project options" }).click();
      await page.locator(".zt-popover").getByRole("menuitem", { name: "Rename" }).click();
      const input = aside.locator("[data-ren]");
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("Acme");
      await input.fill("Acme Corp");
      await input.press("Enter");
      await expect(row("Acme Corp")).toBeVisible();
      await expect(page).toHaveTitle("Acme Corp · Noor Studio");
      // (Escape in the rename box differs on purpose: parity/differences.md #16.)
      await context.close();
    });

    test("move a project into a folder, then reorder it there", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard", "seed", { fresh: true });
      await shell(page);
      const aside = page.locator(".zt-aside");
      await aside.locator(".zt-pjrow", { hasText: "Hiring" }).getByRole("button", { name: "Project options" }).click();
      await page.locator(".zt-popover").getByRole("menuitem", { name: "Move to…" }).click();
      await expect(page.locator(".zt-popover").getByText("Move project to")).toBeVisible();
      // The search field takes focus; typing filters spaces and folders.
      await page.keyboard.type("client");
      await expect(page.locator(".zt-popover").getByRole("menuitemradio")).toHaveText(["Client sites"]);
      await page.keyboard.press("Enter");
      await expect(page.locator(".zt-popover")).toBeHidden();
      const folder = page.locator("#zt-folder-f5c2j8wn3b").locator("xpath=..");
      const order = () => folder.locator("[data-sort-id] .zt-project").allTextContents();
      await expect.poll(order).toEqual(["Website", "Online Store", "Hiring"]);
      // Keyboard reorder on the moved project's handle.
      await folder.locator('[data-sort-handle][aria-label="Drag to reorder Hiring"]').focus();
      await page.keyboard.press("ArrowUp");
      await expect.poll(order).toEqual(["Website", "Hiring", "Online Store"]);
      await context.close();
    });

    test("share a project with a guest, who then sees only the projects shared with them", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard", "seed", { fresh: true });
      await shell(page);
      await page.locator(".zt-aside .zt-pjrow", { hasText: "Campaign" }).getByRole("button", { name: "Project options" }).click();
      await page.locator(".zt-popover").getByRole("menuitem", { name: "Share" }).click();
      const dialog = page.getByRole("dialog", { name: "Share Campaign" });
      await expect(dialog).toBeVisible();
      const guest = dialog.getByRole("checkbox", { name: /Ibrahim Hassan/ });
      await expect(guest).toHaveAttribute("aria-checked", "false");
      await expect(guest).toContainText("Guest · ibrahim@example.com");
      // The owner sharing isn't listed; another manager is ticked and, for the owner, can be changed.
      await expect(dialog.getByRole("checkbox", { name: /Omar Farooq/ })).toHaveCount(0);
      await expect(dialog.getByRole("checkbox", { name: /Amina Rahman/ })).toHaveAttribute("aria-checked", "true");
      await expect(dialog.getByRole("checkbox", { name: /Amina Rahman/ })).toBeEnabled();
      await guest.click();
      await expect(guest).toHaveAttribute("aria-checked", "true");
      const saved = app === "app" ? page.waitForResponse((r) => r.url().includes("/m/access.set")) : null;
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(dialog).toBeHidden();
      // The prototype keeps its data in localStorage: carry it over to the guest.
      let storage: Record<string, string> | undefined;
      if (app === "prototype") {
        await page.clock.fastForward(2000);
        storage = { [seed.storage.dataKey]: (await page.evaluate((key) => localStorage.getItem(key), seed.storage.dataKey))! };
      } else {
        expect((await saved!).ok()).toBe(true);
      }
      await context.close();

      const as = await open(app, browser, testInfo, "/noor-studio/dashboard", "seed", { persona: "guest", storage: storage ?? {} });
      await shell(as.page);
      const projects = as.page.locator(".zt-aside .zt-pjrow .zt-project");
      await expect.poll(() => projects.allTextContents()).toEqual(["Website", "Campaign"]);
      await expect(as.page.getByRole("button", { name: "Spaces" })).toBeHidden();
      await expect(as.page.locator(".zt-aside .zt-pjrow", { hasText: "Online Store" })).toHaveCount(0);
      await as.context.close();
    });
  });
}
