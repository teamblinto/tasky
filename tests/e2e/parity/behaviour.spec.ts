// Behaviour parity (implementation-plan §5.5): the same script runs against
// the prototype and the new app and asserts URL, DOM text and focus, not
// pixels. Phase 2: `?`, the Escape order, G + key sequences, and keyboard
// handling in a menu and a sortable list. Phase 3: create, rename, move and
// reorder spaces and projects; share a project with a guest, who then sees
// only that project. Phase 5: create a task with `c` and with the button,
// then edit and complete it; drag reorder in the Priority List and drag a
// task into it; apply and clear filters; drag a board card between
// statuses; set a due date through the picker; edit a status list. Phase 6:
// task detail (open from a row, edit each field, subtasks), comments
// (write, reply, like, edit, delete), the #comment- link, the unsaved
// prompt for a dirty task name, and the rich-text editor's rules. Phase 7:
// attach, open and remove a task's file; a comment's image and the viewer.
// Phase 8: notes (n and the composer, edit, pin, recolour, Copy link and
// Stop sharing, close-empty). Phase 9: Settings drafts and the leave guard;
// a workspace tab saved and discarded, a department renamed, a team created
// and people added to it. Phase 10: the Inbox (mark read, clear, reply).
import { expect, test, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { loadAppFixture, prototypeStorage, type Fixture } from "./fixtures";
import { freezeClock, PROTOTYPE_ONLY_CSS, seed, seedPrototype, signInApp } from "./harness";

type App = "prototype" | "app";
const APPS: App[] = ["prototype", "app"];

type OpenOptions = {
  persona?: "owner" | "manager" | "member" | "guest";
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
/** A 1×1 PNG. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
/** Website Development: a description, three subtasks, two comments (the second a reply). */
const DEV = "p8w4n1zr6t";
const detailPanel = (page: Page) => page.locator(".zt-task-detail");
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

    // ---- Phase 6: task detail and comments --------------------------------

    test("task detail opens from a row, and each field edits", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/projects/${WEBSITE}`, "seed", { fresh: true });
      await shell(page);
      // Enter on a focused row opens it, over the project page.
      await taskRow(page, "Website Development").first().focus();
      await page.keyboard.press("Enter");
      const panel = detailPanel(page);
      await expect(panel).toBeVisible();
      expect(path(page)).toBe(`/noor-studio/tasks/${DEV}`);
      await expect(panel.getByRole("button", { name: "Back to Website" })).toBeVisible();
      // Name: typed, saved on blur.
      const name = panel.getByRole("textbox", { name: "Task name" });
      await name.fill("Website Development v2");
      await name.blur();
      await expect(panel.getByRole("navigation", { name: /Task breadcrumb/ })).toHaveAttribute("aria-label", /Website Development v2$/);
      // Status: the picker, then the next-status arrow.
      await panel.locator("button.zt-stat").first().click();
      await pickOption(page, "Status", "To Do");
      await expect(panel.locator("button.zt-stat").first()).toHaveAttribute("aria-label", "Status: To Do");
      await panel.getByRole("button", { name: "Move to In Progress" }).click();
      await expect(panel.locator("button.zt-stat").first()).toHaveAttribute("aria-label", "Status: In Progress");
      // Priority, assignee, manager, department through the field popovers.
      await panel.getByRole("button", { name: "Priority", exact: true }).click();
      await pickOption(page, "Priority", "Urgent");
      await expect(panel.getByRole("button", { name: "Priority", exact: true })).toContainText("Urgent");
      await panel.getByRole("button", { name: "Assignee", exact: true }).click();
      await page.getByRole("listbox").getByRole("option", { name: "Yusuf Khan" }).click();
      await expect(panel.getByRole("button", { name: "Assignee", exact: true })).toContainText("Yusuf Khan");
      await panel.getByRole("button", { name: "Manager", exact: true }).click();
      await page.getByRole("listbox").getByRole("option", { name: "Omar Farooq" }).click();
      await expect(panel.getByRole("button", { name: "Manager", exact: true })).toContainText("Omar Farooq");
      await panel.getByRole("button", { name: "Change department" }).click();
      await page.getByRole("listbox", { name: "Department" }).getByRole("option", { name: "No department" }).click();
      await expect(panel.getByRole("button", { name: "Change department" })).toHaveText("Empty");
      // Due date through the picker.
      await panel.getByRole("button", { name: "Due date", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Task dates" });
      await picker.getByRole("button", { name: "Thu, Dec 10, 2026" }).click();
      await picker.getByRole("button", { name: "Done" }).click();
      await expect(panel.getByRole("button", { name: "Due date", exact: true })).toContainText("Dec 10");
      // Estimate: the editor's own Save.
      await panel.getByRole("button", { name: "Estimate time" }).click();
      const est = page.getByRole("dialog", { name: "Time estimate" });
      await est.getByRole("textbox", { name: "Total estimate" }).fill("90m");
      await est.getByRole("button", { name: "Save", exact: true }).click();
      await expect(est).toBeHidden();
      await expect(panel.getByRole("button", { name: "Estimate time" })).not.toHaveText("8h");
      // Blocked: the reason field shows, and keeps what's typed.
      await panel.locator("button.zt-stat").first().click();
      await pickOption(page, "Status", "Blocked");
      const reason = panel.getByRole("textbox", { name: "Blocked reason" });
      await expect(reason).toBeVisible();
      await reason.click();
      await page.keyboard.type("Waiting for the client");
      await panel.getByRole("textbox", { name: "Task name" }).click();
      await expect(reason).toContainText("Waiting for the client");
      // Description.
      const desc = panel.getByRole("textbox", { name: "Description" });
      await desc.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" More.");
      await panel.getByRole("textbox", { name: "Task name" }).click();
      await expect(desc).toContainText("More.");
      // A link: validation, then added.
      await panel.getByRole("button", { name: "Add link" }).click();
      await page.keyboard.type("not a link");
      await expect(panel.getByText("This does not look like a link yet.")).toBeVisible();
      await panel.getByRole("textbox", { name: "Link URL" }).fill("example.com/spec");
      await page.keyboard.press("Enter");
      await expect(panel.locator(".zt-lkcard")).toHaveCount(1);
      await expect(panel.locator(".zt-lkcard a")).toHaveAttribute("href", "https://example.com/spec");
      // Escape closes the task (the URL goes back to the project).
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      expect(path(page)).toBe(`/noor-studio/projects/${WEBSITE}`);
      await context.close();
    });

    test("add a subtask, then complete it", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}`, "seed", { fresh: true });
      await shell(page);
      const panel = detailPanel(page);
      await expect(panel.getByText("2 open")).toBeVisible();
      await panel.getByRole("button", { name: "Add subtask" }).click();
      await expect(panel.getByRole("textbox", { name: "Subtask name" })).toBeFocused();
      await page.keyboard.type("Check the forms on phones");
      await page.keyboard.press("Enter");
      const sub = panel.locator(".zt-subtask-card", { hasText: "Check the forms on phones" });
      await expect(sub).toHaveCount(1);
      await expect(panel.getByText("3 open")).toBeVisible();
      await sub.getByRole("button", { name: "Status: To Do" }).click();
      await pickOption(page, "Status", "Complete");
      await expect(sub.getByRole("button", { name: "Status: Complete" })).toBeVisible();
      await expect(panel.getByText("2 open")).toBeVisible();
      // The parent's Activity says so.
      await expect(panel.locator(".zt-activity-line", { hasText: "completed subtask “Check the forms on phones”" })).toBeVisible();
      // Opening the subtask shows it in the same panel.
      await sub.getByText("Check the forms on phones").click();
      await expect(panel.getByRole("textbox", { name: "Task name" })).toHaveValue("Check the forms on phones");
      await context.close();
    });

    test("comment, reply, like, edit and delete", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}`, "seed", { fresh: true });
      await shell(page);
      const panel = detailPanel(page);
      const comments = panel.locator(".zt-comment");
      await expect(comments).toHaveCount(2);
      // Write: Enter sends.
      await panel.locator('[data-rte="dt-comment"]').click();
      await page.keyboard.type("Looks ready to ship");
      await page.keyboard.press("Enter");
      await expect(comments).toHaveCount(3);
      const mine = comments.nth(2);
      await expect(mine).toContainText("Looks ready to ship");
      await expect(mine.locator("time")).toHaveText("Just now");
      // Like, and unlike.
      await mine.getByRole("button", { name: /^Like/ }).click();
      await expect(mine.getByRole("button", { name: /^Unlike/ })).toHaveText("1");
      await mine.getByRole("button", { name: /^Unlike/ }).click();
      await expect(mine.getByRole("button", { name: /^Like/ })).toHaveText("Like");
      // Reply to Amina's comment from its menu.
      await comments.nth(0).getByRole("button", { name: "Comment options" }).click();
      await page.getByRole("menuitem", { name: "Reply to this comment" }).click();
      await expect(panel.getByText("Replying to Amina Rahman")).toBeVisible();
      await expect(panel.locator('[data-rte="dt-comment"]')).toBeFocused();
      await page.keyboard.type("On it");
      await page.keyboard.press("Enter");
      await expect(comments).toHaveCount(4);
      await expect(comments.nth(3).getByRole("button", { name: "Go to Amina Rahman's comment" })).toBeVisible();
      await expect(panel.getByText("Replying to Amina Rahman")).toBeHidden();
      // Edit my comment.
      await mine.getByRole("button", { name: "Comment options" }).click();
      await page.getByRole("menuitem", { name: "Edit comment" }).click();
      const edit = mine.getByRole("textbox", { name: "Edit comment" });
      await expect(edit).toBeFocused();
      await page.keyboard.type(" today");
      await mine.getByRole("button", { name: "Save" }).click();
      await expect(mine).toContainText("Looks ready to ship today");
      await expect(mine.locator("time")).toHaveText("Just now · Edited");
      // Delete it: no confirmation.
      await mine.getByRole("button", { name: "Comment options" }).click();
      await page.getByRole("menuitem", { name: "Delete comment" }).click();
      await expect(comments).toHaveCount(3);
      await expect(panel.getByText("Looks ready to ship today")).toHaveCount(0);
      await context.close();
    });

    // Phase 7: files. The prototype keeps them as data URLs in the browser;
    // the new app uploads them to the bucket. Undo of a remove is Phase 13.
    test("attach a file to a task, open it, remove it", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}`, "seed", { fresh: true });
      await shell(page);
      const panel = detailPanel(page);
      const heading = panel.getByText(/^Attachments/);
      await expect(heading).toHaveText("Attachments");
      const chooser = page.waitForEvent("filechooser");
      await panel.locator("button.zt-val", { hasText: "Attach file" }).click();
      await (await chooser).setFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Release notes\n") });
      const card = panel.getByRole("link", { name: /notes\.txt/ });
      await expect(card).toBeVisible();
      await expect(card).toContainText("14 B");
      await expect(heading).toHaveText("Attachments 1");
      // Open: it downloads under its name.
      const download = page.waitForEvent("download");
      await card.click();
      expect((await download).suggestedFilename()).toBe("notes.txt");
      // Remove: gone at once (the Undo toast is Phase 13).
      await panel.getByRole("button", { name: "Remove notes.txt" }).click();
      await expect(card).toHaveCount(0);
      await expect(heading).toHaveText("Attachments");
      await context.close();
    });

    test("attach an image to a comment, send it, open it in the viewer", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}`, "seed", { fresh: true });
      await shell(page);
      const panel = detailPanel(page);
      const comments = panel.locator(".zt-comment");
      await expect(comments).toHaveCount(2);
      const chooser = page.waitForEvent("filechooser");
      await panel.locator('button[aria-label="Attach file"]').click();
      await (await chooser).setFiles({ name: "pixel.png", mimeType: "image/png", buffer: PIXEL });
      const pending = panel.getByRole("list", { name: "Attached files" });
      await expect(pending.getByRole("listitem")).toHaveCount(1);
      await expect(pending).toContainText("pixel.png");
      // A comment may be files only.
      await panel.getByRole("button", { name: "Comment", exact: true }).click();
      await expect(comments).toHaveCount(3);
      await expect(pending).toHaveCount(0);
      const thumb = comments.nth(2).getByRole("button", { name: "View pixel.png" });
      await expect(thumb).toBeVisible();
      // Open: the image viewer, closed with Escape.
      await thumb.click();
      const viewer = page.getByRole("dialog", { name: "pixel.png" });
      await expect(viewer).toBeVisible();
      await expect(viewer.getByRole("link", { name: "Download" })).toHaveAttribute("download", "pixel.png");
      await page.keyboard.press("Escape");
      await expect(viewer).toBeHidden();
      await context.close();
    });

    test("a #comment- link flashes the comment", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}#comment-task-${DEV}-1`, "seed");
      await shell(page);
      await expect(page.locator(`#comment-task-${DEV}-1`)).toHaveClass(/zt-comment-flash/);
      await expect(page.locator(`#comment-task-${DEV}-1`)).toContainText("I will review the mobile layout");
      await context.close();
    });

    test("the unsaved prompt on Back and on a sidebar click while the task name is dirty", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/my-tasks", "seed", { fresh: true });
      await shell(page);
      await taskRow(page, "Website Development").first().click();
      const panel = detailPanel(page);
      await expect(panel).toBeVisible();
      const prompt = page.locator("[data-unsaved-dialog]");
      // Back while the typed name is still a draft (no blur): asked; Stay keeps the task.
      const name = panel.getByRole("textbox", { name: "Task name" });
      await name.click();
      await name.press("End");
      await page.keyboard.type(" (draft)");
      await page.goBack();
      await expect(prompt).toBeVisible();
      await prompt.getByRole("button", { name: "Close warning and stay on this page" }).click();
      await expect(prompt).toBeHidden();
      await expect(name).toHaveValue("Website Development (draft)");
      // A blank name can't be saved on blur: a sidebar click asks too.
      await name.fill("");
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Dashboard" }).click();
      await expect(panel.getByRole("alert")).toHaveText("Task name cannot be empty.");
      await expect(prompt).toBeVisible();
      await context.close();
    });

    // Phase 9 (B3 §1): a tab's draft, Discard, Save ("Saved", then gone), and it stays saved after a reload.
    test("Settings: edit a field, discard it, edit again and save", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/settings/profile", "seed", { fresh: true, persona: "member" });
      await shell(page);
      const body = page.locator(".zt-settings-body");
      const title = body.getByRole("textbox", { name: "Job title" });
      const bar = page.locator(".zt-settings-savebar");
      await expect(title).toHaveValue("Developer");
      await expect(bar).toHaveCount(0);
      await title.fill("Lead developer");
      await expect(bar).toContainText("You have unsaved changes");
      // Typing back the saved value cleans the page.
      await title.fill("Developer");
      await expect(bar).toHaveCount(0);
      await title.fill("Lead developer");
      await bar.getByRole("button", { name: "Discard" }).click();
      await expect(title).toHaveValue("Developer");
      await expect(bar).toHaveCount(0);
      await title.fill("Lead developer");
      await bar.getByRole("button", { name: "Save changes" }).click();
      await expect(bar).toContainText("Saved");
      await expect(bar).toHaveCount(0, { timeout: 3000 });
      // Away and back in the app: the saved value stays (the new app also keeps it over a reload;
      // the prototype's test seed re-writes its storage on every load, so a reload there starts over).
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Dashboard" }).click();
      await expect.poll(() => path(page)).toBe("/noor-studio/dashboard");
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(title).toHaveValue("Lead developer");
      if (app === "app") {
        await page.waitForTimeout(500);
        await page.reload();
        await shell(page);
        await expect(page.locator(".zt-settings-body").getByRole("textbox", { name: "Job title" })).toHaveValue("Lead developer");
      }
      await context.close();
    });

    // Phase 9 (B3 §15): another tab or page with a draft asks first; Discard drops every tab's draft.
    test("Settings: leaving a tab with unsaved changes asks; Stay keeps them, Discard drops them", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/settings/profile", "seed", { persona: "guest" });
      await shell(page);
      const prompt = page.locator("[data-unsaved-dialog]");
      const nav = page.getByRole("navigation", { name: "Settings sections" });
      const name = page.locator(".zt-settings-body").getByRole("textbox", { name: "Name" });
      await name.fill("Ibrahim H.");
      await nav.getByRole("button", { name: "Notifications" }).click();
      await expect(prompt).toBeVisible();
      await prompt.getByRole("button", { name: "Close warning and stay on this page" }).click();
      await expect(prompt).toBeHidden();
      await expect(name).toHaveValue("Ibrahim H.");
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Dashboard" }).click();
      await expect(prompt).toBeVisible();
      await prompt.getByRole("button", { name: "Discard" }).click();
      await expect(prompt).toBeHidden();
      await expect.poll(() => path(page)).toBe("/noor-studio/dashboard");
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(page.locator(".zt-settings-body").getByRole("textbox", { name: "Name" })).toHaveValue("Ibrahim Hassan");
      await context.close();
    });

    // Phase 9 D: a workspace tab's draft (Work schedule): Discard, then Save, and it stays saved.
    test("Settings: Work schedule edits, discards, then saves", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/settings/work-schedule", "seed", { fresh: true });
      await shell(page);
      const body = page.locator(".zt-settings-body");
      const saturday = body.getByRole("button", { name: "Saturday", exact: true });
      const bar = page.locator(".zt-settings-savebar");
      await expect(saturday).toHaveAttribute("aria-pressed", "false");
      await saturday.click();
      await expect(saturday).toHaveAttribute("aria-pressed", "true");
      await expect(bar).toContainText("You have unsaved changes");
      await bar.getByRole("button", { name: "Discard" }).click();
      await expect(saturday).toHaveAttribute("aria-pressed", "false");
      await expect(bar).toHaveCount(0);
      await saturday.click();
      await bar.getByRole("button", { name: "Save changes" }).click();
      await expect(bar).toContainText("Saved");
      await expect(bar).toHaveCount(0, { timeout: 3000 });
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Dashboard" }).click();
      await expect.poll(() => path(page)).toBe("/noor-studio/dashboard");
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Work schedule" }).click();
      await expect(page.locator(".zt-settings-body").getByRole("button", { name: "Saturday", exact: true })).toHaveAttribute("aria-pressed", "true");
      await context.close();
    });

    // Phase 9 D: rename a department and save; the old name is gone.
    test("Settings: rename a department", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/settings/departments", "seed", { fresh: true });
      await shell(page);
      const names = page.locator(".zt-settings-body").getByRole("textbox", { name: "Department name", exact: true });
      const bar = page.locator(".zt-settings-savebar");
      await expect(names).toHaveCount(4);
      const design = names.nth(2);
      await expect(design).toHaveValue("Design");
      await design.fill("Product design");
      await design.press("Enter");
      await expect(bar).toContainText("You have unsaved changes");
      await bar.getByRole("button", { name: "Save changes" }).click();
      await expect(bar).toHaveCount(0, { timeout: 3000 });
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Profile" }).click();
      await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Departments" }).click();
      const after = page.locator(".zt-settings-body").getByRole("textbox", { name: "Department name", exact: true });
      await expect(after.nth(2)).toHaveValue("Product design");
      expect(await after.evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).not.toContain("Design");
      await context.close();
    });

    // Phase 9 D: Team and roles → Teams: create a team, add someone through the picker, save.
    test("Settings: create a team and add people to it", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/settings/team", "seed", { fresh: true });
      await shell(page);
      const body = page.locator(".zt-settings-body");
      const bar = page.locator(".zt-settings-savebar");
      await body.getByRole("tab", { name: /^Teams/ }).click();
      await body.getByRole("textbox", { name: "New team name" }).fill("QA");
      await body.getByRole("button", { name: "Create team" }).click();
      // A new team opens, empty.
      await expect(body.getByText("No one in this team yet.")).toBeVisible();
      await body.getByRole("button", { name: "Add people to QA", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Add people" });
      await picker.getByRole("option", { name: /Yusuf Khan/ }).click();
      await expect(picker.getByRole("option", { name: /Yusuf Khan/ })).toHaveAttribute("aria-selected", "true");
      await picker.getByRole("option", { name: /Maryam Ali/ }).click();
      await page.keyboard.press("Escape");
      await expect(picker).toBeHidden();
      await expect(body.getByText("No one in this team yet.")).toHaveCount(0);
      await expect(body.getByRole("button", { name: "Remove Yusuf Khan from team" })).toBeVisible();
      await expect(body.getByRole("button", { name: "Remove Maryam Ali from team" })).toBeVisible();
      await bar.getByRole("button", { name: "Save changes" }).click();
      await expect(bar).toHaveCount(0, { timeout: 3000 });
      await expect(body.getByText("QA", { exact: true })).toBeVisible();
      await context.close();
    });

    test("rich text in a comment: block shortcuts, slash filter, link validation, checklist, Markdown paste", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, `/noor-studio/tasks/${DEV}`, "seed");
      await shell(page);
      const editor = detailPanel(page).locator('[data-rte="dt-comment"]');
      await editor.click();
      const html = () => editor.evaluate((el) => el.innerHTML);
      // Block shortcuts on Space at the start of a line.
      await page.keyboard.type("# Title");
      await expect.poll(html).toMatch(/<h1[^>]*>Title<\/h1>/);
      await page.keyboard.press("Enter");
      await page.keyboard.type("- item");
      await expect.poll(html).toMatch(/<ul[^>]*><li[^>]*>(<p>)?item/);
      // Checklist, then its tick.
      // Enter on an empty item leaves the list.
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("[] check");
      await expect(editor.locator("ul.zt-check li")).toHaveCount(1);
      const box = await editor.locator("ul.zt-check li").boundingBox();
      await page.mouse.click(box!.x + 8, box!.y + box!.height / 2);
      await expect(editor.locator("ul.zt-check li")).toHaveAttribute("data-done", /.*/);
      // Slash menu: typing filters it.
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/head");
      const slash = page.locator(".zt-slash");
      await expect(slash).toBeVisible();
      await expect.poll(() => slash.locator('[role="option"]').allTextContents()).toEqual(expect.arrayContaining([expect.stringContaining("Heading 1")]));
      expect((await slash.locator('[role="option"]').allTextContents()).every((t) => /Heading/.test(t))).toBe(true);
      await page.keyboard.press("Escape");
      // Link popup: a bad address is refused.
      await page.keyboard.type(" word");
      await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.press("Shift+ArrowLeft");
      await page.locator(".zt-fbar").getByRole("button", { name: /^Link/ }).click();
      const linkBox = page.getByRole("textbox", { name: "Link address" });
      await expect(linkBox).toBeFocused();
      await page.keyboard.type("javascript:alert(1)");
      await page.keyboard.press("Enter");
      // The address field refuses it (a native validity message) and no link is made.
      await expect.poll(() => linkBox.evaluate((el) => (el as HTMLInputElement).validationMessage)).toBe("Use an http, https or mailto link.");
      await expect(editor.locator("a")).toHaveCount(0);
      await page.keyboard.press("Escape");
      // Markdown paste (the toolbar may still cover the field: focus it directly).
      await editor.focus();
      await page.keyboard.press("Control+End");
      await editor.evaluate((el) => {
        const data = new DataTransfer();
        data.setData("text/plain", "**bold** and `code`");
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      await expect(editor.locator("strong", { hasText: "bold" })).toHaveCount(1);
      await expect(editor.locator("code", { hasText: "code" })).toHaveCount(1);
      await context.close();
    });

    // ---- Phase 8: notes -------------------------------------------------------
    test("notes: n opens the composer; a note is created, edited, pinned and recoloured", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/dashboard", "seed", { fresh: true });
      await shell(page);
      // n: the Notes page with its composer, the text field focused.
      await page.locator("body").press("n");
      await expect(page).toHaveURL(/\/noor-studio\/notes$/);
      const composer = page.locator('[data-rte="note-composer"]');
      await expect(composer).toBeFocused();
      await page.keyboard.type("Groceries for the offsite");
      await page.getByRole("textbox", { name: "Title" }).fill("Offsite");
      await page.locator(".zt-note-composer").getByRole("button", { name: "Close", exact: true }).click();
      await expect(composer).toHaveCount(0);
      const card = page.locator(".zt-kcard", { hasText: "Offsite" });
      await expect(card).toHaveCount(1);
      await expect(card).toContainText("Groceries for the offsite");
      // Newest first.
      await expect(page.locator(".zt-kcard").first()).toContainText("Offsite");
      // Edit: the title (saved on blur) and the text.
      await card.click();
      const dialog = page.getByRole("dialog", { name: "Edit note" });
      await expect(dialog).toBeVisible();
      const editor = dialog.locator('[data-rte="note-editor"]');
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-rte="note-editor"]');
        return !!el && (!el.hasAttribute("data-collab-state") || el.getAttribute("data-collab-state") === "synced");
      });
      const title = dialog.getByRole("textbox", { name: "Title" });
      await title.fill("Offsite plan");
      await editor.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(" and snacks");
      await expect(dialog.getByText(/^Edited /)).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      const edited = page.locator(".zt-kcard", { hasText: "Offsite plan" });
      await expect(edited).toContainText("and snacks");
      // Pin: a Pinned section with it, then Others.
      await edited.hover();
      await edited.getByRole("button", { name: "Pin note" }).click();
      await expect(page.getByText("Pinned", { exact: true })).toBeVisible();
      await expect(page.getByText("Others", { exact: true })).toBeVisible();
      await expect(page.locator(".zt-kcard").first()).toContainText("Offsite plan");
      await expect(edited.getByRole("button", { name: "Unpin note" })).toHaveCount(1);
      // Recolour.
      await edited.hover();
      await edited.getByRole("button", { name: "Change note color" }).click();
      const colors = page.getByRole("dialog", { name: "Note color" });
      await colors.getByRole("button", { name: "Mint" }).click();
      await expect(colors).toHaveCount(0);
      await expect(edited).toHaveCSS("background-color", "rgb(226, 246, 211)");
      await context.close();
    });

    test("notes: Copy link shares a personal note, Stop sharing undoes it; closing an emptied note deletes it", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/notes", "seed", { fresh: true });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await shell(page);
      const card = page.locator(".zt-kcard", { hasText: "Ideas for our next sprint" });
      const id = (await card.getAttribute("id"))!.replace("zt-note-", "");
      await card.hover();
      await card.getByRole("button", { name: "Note options" }).click();
      const menu = page.getByRole("menu", { name: "Note options" });
      await menu.getByRole("menuitem", { name: "Copy link" }).click();
      await expect(menu.getByRole("menuitem", { name: "Link copied" })).toBeVisible();
      const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
      expect(link.pathname).toBe(`/noor-studio/notes/${id}`);
      expect(link.searchParams.get("owner")).toBe("demo-omar");
      await expect(menu).toHaveCount(0);
      await expect(card.getByRole("img", { name: "Shared: anyone in the workspace with the link can view" })).toHaveCount(1);
      // Stop sharing.
      await card.hover();
      await card.getByRole("button", { name: "Note options" }).click();
      await page.getByRole("menu", { name: "Note options" }).getByRole("menuitem", { name: "Stop sharing" }).click();
      await expect(card.getByRole("img", { name: "Shared: anyone in the workspace with the link can view" })).toHaveCount(0);
      // Emptied and closed: gone.
      await card.click();
      const dialog = page.getByRole("dialog", { name: "Edit note" });
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-rte="note-editor"]');
        return !!el && (!el.hasAttribute("data-collab-state") || el.getAttribute("data-collab-state") === "synced");
      });
      await dialog.getByRole("textbox", { name: "Title" }).fill("");
      await dialog.locator('[data-rte="note-editor"]').click();
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Delete");
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator(`#zt-note-${id}`)).toHaveCount(0);
      await expect(page.locator(".zt-kcard")).toHaveCount(1);
      await context.close();
    });

    // Phase 10: the Inbox. The owner's newest notification is Amina's comment on Website Development.
    const inboxBadge = (page: Page) => page.locator(".zt-aside .zt-nav", { hasText: "Inbox" }).locator("span.zt-label:not(.grow)");
    // By its text: the prototype's rows are keyed by list index (its notes carry no id), which shifts between tabs.
    const inboxRow = (page: Page) => page.locator('[data-nav-row^="inbox-"]', { hasText: "Please check the navigation on smaller screens." });
    const inboxTab = (page: Page, name: RegExp) => page.getByRole("tablist", { name: "Inbox view" }).getByRole("tab", { name });

    test("inbox: mark read and unread from the row and the conversation; the badge follows", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/inbox", "seed", { fresh: true });
      await shell(page);
      const before = Number(await inboxBadge(page).textContent());
      const row = inboxRow(page);
      await row.hover();
      await row.getByRole("button", { name: "Mark as read" }).click();
      await expect(inboxBadge(page)).toHaveText(String(before - 1));
      await expect(row.getByRole("button", { name: "Mark as unread" })).toHaveCount(1);
      await inboxTab(page, /Unread/).click();
      await expect(inboxRow(page)).toHaveCount(0);
      await inboxTab(page, /All/).click();
      // Opening a note reads it; Mark as unread goes back to the list, unread again.
      await row.hover();
      await row.getByRole("button", { name: "Mark as unread" }).click();
      await expect(inboxBadge(page)).toHaveText(String(before));
      await row.click();
      await expect(page).toHaveURL(/\/noor-studio\/inbox\/v2k7q4mh9b$/);
      await expect(inboxBadge(page)).toHaveText(String(before - 1));
      await page.getByRole("button", { name: "Mark as unread" }).click();
      await expect(page).toHaveURL(/\/noor-studio\/inbox$/);
      await expect(inboxBadge(page)).toHaveText(String(before));
      await context.close();
    });

    test("inbox: clear moves a note to Cleared, Unclear brings it back", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/inbox", "seed", { fresh: true });
      await shell(page);
      const before = Number(await inboxBadge(page).textContent());
      const row = inboxRow(page);
      await row.hover();
      await row.getByRole("button", { name: "Clear", exact: true }).click();
      await expect(row).toHaveCount(0);
      // A cleared note isn't counted.
      await expect(inboxBadge(page)).toHaveText(String(before - 1));
      await inboxTab(page, /Cleared/).click();
      await expect(row).toHaveCount(1);
      await row.hover();
      await row.getByRole("button", { name: "Unclear" }).click();
      await expect(row).toHaveCount(0);
      await inboxTab(page, /All/).click();
      await expect(row).toHaveCount(1);
      await expect(inboxBadge(page)).toHaveText(String(before));
      await context.close();
    });

    test("inbox: reply from the conversation; the message shows in the thread and on the task", async ({ browser }, testInfo) => {
      const { page, context } = await open(app, browser, testInfo, "/noor-studio/inbox", "seed", { fresh: true });
      await shell(page);
      await inboxRow(page).click();
      const composer = page.locator('[data-rte="ib-reply"]');
      await composer.click();
      await page.keyboard.type("Checked on a phone, looks good");
      await page.keyboard.press("Enter");
      await expect(page.locator(".zt-inbox-composer")).not.toContainText("Checked on a phone");
      await expect(page.getByText("Checked on a phone, looks good")).toBeVisible();
      // The same comment on the task (opened in the app: a reload re-seeds the prototype's storage).
      await page.getByText("Open task", { exact: true }).click();
      await expect.poll(() => path(page)).toBe(`/noor-studio/tasks/${DEV}`);
      await expect(detailPanel(page).getByText("Checked on a phone, looks good")).toBeVisible();
      await context.close();
    });
  });
}
