// Behaviour parity (implementation-plan §5.5): the same script runs against
// the prototype and the new app and asserts URL, DOM text and focus, not
// pixels. Phase 2: `?`, the Escape order, G + key sequences, and keyboard
// handling in a menu and a sortable list. Phase 3: create, rename, move and
// reorder spaces and projects; share a project with a guest, who then sees
// only that project. Phase 5: create a task with `c` and with the button,
// then edit and complete it; drag reorder in the Priority List and drag a
// task into it; apply and clear filters; drag a board card between
// statuses; set a due date through the picker; edit a status list.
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
  // ("Your workspace" also matches LoadingScreen's "Loading your workspace…".)
  await page.getByText("Loading your workspace…").waitFor({ state: "hidden" });
  await page.getByText("Your workspace").first().waitFor();
  await page.waitForTimeout(500);
};
const shortcuts = (page: Page) => page.locator('[aria-labelledby="zt-shortcuts-title"]');
const path = (page: Page) => new URL(page.url()).pathname;
const activeLabel = (page: Page) => page.evaluate(() => (document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent || "").trim());

const WEBSITE = "r4x8b3nf6a";
/** A list row (or board card) by task name. */
const taskRow = (page: Page, name: string) => page.locator("main [data-task-id]", { hasText: name });
/** A field popover's option (status, priority, assignee…). */
const pickOption = (page: Page, list: string, name: string) => page.getByRole("listbox", { name: list }).getByRole("option", { name, exact: true }).click();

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

    test("create a task with c, then edit and complete it", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/projects/${WEBSITE}`, "seed", { fresh: true });
      await shell(page);
      await page.locator("body").press("c");
      const dialog = page.getByRole("dialog", { name: "Create task" });
      await expect(dialog).toBeVisible();
      // On a project page the project is filled in; the name field has focus (and no "c" in it).
      await expect(dialog.locator('button[aria-haspopup="menu"]')).toHaveText("Noor Studio / Website");
      await expect(dialog.getByRole("textbox", { name: "Task name" })).toBeFocused();
      await expect(dialog.getByRole("textbox", { name: "Task name" })).toHaveValue("");
      await page.keyboard.type("Write the FAQ");
      await page.keyboard.press("Enter");
      await expect(dialog).toBeHidden();
      const row = taskRow(page, "Write the FAQ");
      await expect(row).toHaveCount(1);
      await expect(row.getByRole("button", { name: "Status: To Do" })).toBeVisible();
      // Edit: priority, through the row's field popover.
      await row.getByRole("button", { name: /^Priority: / }).click();
      await pickOption(page, "Priority", "Urgent");
      await expect(row.getByRole("button", { name: "Priority: Urgent" })).toBeVisible();
      // Complete it: it leaves the list (completed tasks are hidden), and shows with them.
      await row.getByRole("button", { name: "Status: To Do" }).click();
      await pickOption(page, "Status", "Complete");
      await expect(row).toHaveCount(0);
      await page.getByRole("button", { name: "Show completed tasks" }).click();
      await expect(row.getByRole("button", { name: "Status: Complete" })).toBeVisible();
      await context.close();
    });

    test("create a task with the button: both errors, then the project menu", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/my-tasks", "seed", { fresh: true });
      await shell(page);
      await page.getByRole("main").getByRole("button", { name: "Create task" }).click();
      const dialog = page.getByRole("dialog", { name: "Create task" });
      await expect(dialog.locator('button[aria-haspopup="menu"]')).toHaveText("Choose project");
      // Create is only dimmed: clicking it shows what is missing.
      await expect(dialog.getByRole("button", { name: "Create task" })).toHaveAttribute("aria-disabled", "true");
      // (force: Playwright waits for aria-disabled to clear; a person can click it.)
      await dialog.getByRole("button", { name: "Create task" }).click({ force: true });
      await expect(dialog.getByRole("alert")).toHaveText(["Choose a project", "Add a task name"]);
      await dialog.locator('button[aria-haspopup="menu"]').click();
      const menu = page.getByRole("menu", { name: "Choose project" });
      await expect(menu.getByRole("searchbox", { name: "Search projects" })).toBeFocused();
      await page.keyboard.type("store");
      await expect(menu.getByRole("menuitemradio")).toHaveText(["Online Store"]);
      await page.keyboard.press("Enter");
      await expect(menu).toBeHidden();
      await expect(dialog.locator('button[aria-haspopup="menu"]')).toHaveText("Noor Studio / Online Store");
      await dialog.getByRole("textbox", { name: "Task name" }).fill("Price the bundles");
      await expect(dialog.getByRole("alert")).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Create task" })).toHaveAttribute("aria-disabled", "false");
      await dialog.getByRole("button", { name: "Create task" }).click();
      await expect(dialog).toBeHidden();
      // Assigned to me: it shows in My Tasks, under To Do.
      await expect(taskRow(page, "Price the bundles").getByRole("button", { name: "Status: To Do" })).toBeVisible();
      // Escape closes a fresh dialog without asking.
      await page.locator("body").press("c");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await context.close();
    });

    test("Priority List: drag reorder, and drag a task in from My Tasks", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard", "seed", { fresh: true });
      await shell(page);
      const prio = page.locator(".zt-prow");
      const order = () => prio.locator("[data-sort-handle]").evaluateAll((els) => els.map((el) => (el.getAttribute("aria-label") || "").replace("Drag to reorder ", "")));
      const before = await order();
      expect(before.length).toBeGreaterThan(1);
      // Drag the first row's handle below the second row.
      const handle = prio.first().locator("[data-sort-handle]");
      const from = (await handle.boundingBox())!;
      const to = (await prio.nth(1).boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 8, { steps: 4 });
      await page.mouse.move(from.x + from.width / 2, to.y + to.height * 0.8, { steps: 12 });
      await page.mouse.up();
      await expect.poll(order).toEqual([before[1], before[0], ...before.slice(2)]);
      // A My Tasks row not in the list yet, dropped after the last row.
      const mine = page.locator(".zt-mrow");
      const names = await mine.locator("button.zt-name").allTextContents();
      const name = names.map((n) => n.trim()).find((n) => n && !before.includes(n));
      expect(name, "a My Tasks row outside the Priority List").toBeTruthy();
      const grip = mine.filter({ hasText: name! }).first().locator('[draggable="true"]');
      const last = prio.last();
      const box = (await last.boundingBox())!;
      await grip.dragTo(last, { targetPosition: { x: 40, y: box.height - 6 } });
      await expect.poll(order).toEqual([before[1], before[0], ...before.slice(2), name]);
      await context.close();
    });

    test("filters: apply a priority and clear it", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/my-tasks", "seed", { fresh: true });
      await shell(page);
      const prios = () => page.locator('main [data-task-id][role="button"] button[aria-label^="Priority: "]').evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
      await page.locator('main [data-task-id][role="button"]').first().waitFor();
      const all = await prios();
      expect(new Set(all).size).toBeGreaterThan(1);
      await page.getByRole("button", { name: "Filter tasks" }).click();
      const panel = page.getByRole("dialog", { name: "Filter tasks" });
      // The chip's label (its checkbox is visually hidden).
      await panel.getByRole("group", { name: "Priority" }).getByText("High", { exact: true }).click();
      await expect(panel.getByRole("checkbox", { name: "High" })).toBeChecked();
      await expect.poll(prios).toEqual(all.filter((p) => p === "Priority: High"));
      await panel.getByRole("button", { name: "Reset" }).click();
      await expect.poll(prios).toEqual(all);
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      await context.close();
    });

    test("board: drag a card to another status", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/projects/${WEBSITE}`, "seed", { fresh: true });
      await shell(page);
      await page.getByRole("button", { name: "Board view" }).click();
      const column = (status: string) => page.locator(`section.zt-bcol[aria-label^="${status}, "]`);
      const card = column("To Do").locator(".zt-bcard").first();
      const id = await card.getAttribute("data-task-id");
      const todo = await column("To Do").getAttribute("aria-label");
      await card.dragTo(column("In Review"));
      await expect(column("In Review").locator(`[data-task-id="${id}"]`)).toHaveCount(1);
      await expect(column("To Do").locator(`[data-task-id="${id}"]`)).toHaveCount(0);
      expect(await column("To Do").getAttribute("aria-label")).not.toBe(todo);
      await context.close();
    });

    test("set a due date and time through the picker", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/projects/${WEBSITE}`, "seed", { fresh: true });
      await shell(page);
      const row = page.locator('main [data-task-id][role="button"]').first();
      const id = await row.getAttribute("data-task-id");
      const same = page.locator(`main [data-task-id="${id}"]`);
      await row.getByRole("button", { name: "Due date" }).click();
      const picker = page.getByRole("dialog", { name: "Task dates" });
      await expect(picker.getByRole("button", { name: "Edit due date" })).toHaveAttribute("aria-pressed", "true");
      await picker.getByRole("button", { name: "Next month" }).click();
      await expect(picker.getByText("December 2026")).toBeVisible();
      await picker.getByRole("button", { name: "Thu, Dec 10, 2026" }).click();
      await expect(picker.getByRole("button", { name: "Edit due date" })).toContainText("Dec 10");
      await picker.getByRole("button", { name: "Add time" }).click();
      await picker.getByRole("listbox", { name: "Pick a time" }).getByRole("option", { name: "9:30 am" }).click();
      await expect(picker.getByText("9:30 am")).toBeVisible();
      // Start after Due moves Due along.
      await picker.getByRole("button", { name: "Edit start date" }).click();
      await picker.getByRole("button", { name: "Tue, Dec 15, 2026" }).click();
      await expect(picker.getByRole("button", { name: "Edit due date" })).toContainText("Dec 15");
      await picker.getByRole("button", { name: "Done" }).click();
      await expect(picker).toBeHidden();
      await expect(same.getByRole("button", { name: "Due date" })).toContainText("Dec 15");
      await context.close();
    });

    test("edit a project's status list", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/projects/${WEBSITE}`, "seed", { fresh: true });
      await shell(page);
      await page.locator(".zt-aside .zt-pjrow", { hasText: "Website" }).first().getByRole("button", { name: "Project options" }).click();
      await page.locator(".zt-popover").getByRole("menuitem", { name: "Edit task statuses" }).click();
      const dialog = page.getByRole("dialog", { name: "Edit task statuses" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Add status to Active" }).click();
      await expect(dialog.getByRole("textbox", { name: "New status name in Active" })).toBeFocused();
      await page.keyboard.type("QA");
      await page.keyboard.press("Enter");
      const active = dialog.getByRole("group", { name: "Active" });
      const names = () => active.getByRole("textbox", { name: "Status name" }).evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
      await expect.poll(names).toEqual(["In Progress", "In Review", "Blocked", "QA"]);
      // Rename In Review; Save is off while a name is blank.
      await active.getByRole("textbox", { name: "Status name" }).nth(1).fill("");
      await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
      await active.getByRole("textbox", { name: "Status name" }).nth(1).fill("Review");
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole("button", { name: "Board view" }).click();
      await expect(page.locator("section.zt-bcol").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")!.split(",")[0]))).resolves.toEqual([
        "To Do",
        "In Progress",
        "Review",
        "Blocked",
        "QA",
      ]);
      await context.close();
    });
  });
}
