// Shared setup for parity captures: the same seed, a frozen clock, reduced
// motion and a CSS kill-switch in both apps (implementation-plan §5.1).
import { readFileSync } from "node:fs";
import type { BrowserContextOptions, BrowserContext, Page } from "@playwright/test";
import type { Capture, Persona } from "../../../parity/captures";
import { SEARCH_ACTIONS } from "./search-actions";
import { INTEGRATION_ACTIONS } from "./integrationActions";

type Seed = {
  frozenNow: string;
  personas: Record<"owner" | "manager" | "member" | "guest", string>;
  storage: { dataKey: string; sessionKey: string };
  data: unknown;
};

export const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as Seed;

/** Carets and the logo's breathing animation never differ between captures. */
export const KILL_SWITCH_CSS = `
*, *::before, *::after { caret-color: transparent !important; }
.zt-loading-logo { animation: none !important; }
`;

/**
 * Demo-only UI the new app deliberately doesn't have (architecture.md §3.7):
 * the floating "Demo" button and the drawer's "Demo controls" item. Hidden
 * in prototype captures only (parity/differences.md #2). The demo account
 * switcher is masked instead (#1).
 */
export const PROTOTYPE_ONLY_CSS = `.demo-controls, .zt-demo-entry { display: none !important; }`;

/**
 * The prototype reads its data and sign-in from localStorage (DemoStore.js:379,
 * demoSession.js:3). `entries` replaces the data (a fixture); default: the seed.
 */
export async function seedPrototype(context: BrowserContext, prototypeOrigin: string, persona: Persona, entries?: Record<string, string>): Promise<void> {
  const uid = persona === "signed-out" ? null : seed.personas[persona];
  await context.addInitScript(
    ({ origin, sessionKey, entries, uid }) => {
      if (location.origin !== origin) return;
      for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
      if (uid) localStorage.setItem(sessionKey, uid);
      else localStorage.removeItem(sessionKey);
    },
    { origin: prototypeOrigin, sessionKey: seed.storage.sessionKey, entries: entries ?? { [seed.storage.dataKey]: JSON.stringify(seed.data) }, uid },
  );
}

/** The new app: a real session for the persona through the test-only sign-in. */
export async function signInApp(context: BrowserContext, appOrigin: string, persona: Persona): Promise<void> {
  if (persona === "signed-out") return;
  const res = await context.request.post(`${appOrigin}/api/test-auth/sign-in`, { data: { as: persona } });
  if (!res.ok()) throw new Error(`test sign-in as ${persona} failed: ${res.status()}`);
}

// ---- Phase 3: the hierarchy's menus and dialogs -------------------------

/** Below 1024px (ui/hooks/useIsMobile) the sidebar is a drawer: open it first. */
async function sidebar(page: Page) {
  if ((page.viewportSize()?.width ?? 1440) < 1024) await ACTIONS["mobile-drawer"](page);
}
const popover = (page: Page) => page.locator(".zt-popover").first().waitFor();
/** Opens a ⋯ / + button in the sidebar (`row`: text of the row that holds it). */
async function rowButton(page: Page, label: string, row?: string) {
  await sidebar(page);
  const scope = row ? page.locator(".zt-aside .zt-nav", { hasText: row }) : page.locator(".zt-aside");
  await scope.locator(`button[aria-label^="${label}"]`).first().click();
  await popover(page);
}
async function menuItem(page: Page, name: string) {
  await page.locator(".zt-popover").getByRole("menuitem", { name }).click();
}
async function dialog(page: Page) {
  await page.locator('[role="dialog"][aria-modal="true"]').first().waitFor();
}
const PLACE_ACTIONS = {
  "space-menu": (page: Page) => rowButton(page, "Space options", "Noor Studio"),
  "space-add-menu": (page: Page) => rowButton(page, "New project or folder in Noor Studio"),
  "folder-menu": (page: Page) => rowButton(page, "Folder options", "Client sites"),
  "project-menu": (page: Page) => rowButton(page, "Project options", "Website"),
  "project-copied": async (page: Page) => {
    await rowButton(page, "Project options", "Website");
    await menuItem(page, "Copy link");
    await page.locator(".zt-popover").getByText("Link copied").waitFor();
  },
  "project-move": async (page: Page) => {
    await rowButton(page, "Project options", "Website");
    await menuItem(page, "Move to…");
    await page.locator(".zt-popover").getByText("Move project to").waitFor();
  },
  "folder-move": async (page: Page) => {
    await rowButton(page, "Folder options", "Client sites");
    await menuItem(page, "Move to…");
    await page.locator(".zt-popover").getByText("Move folder to").waitFor();
  },
  "space-delete": async (page: Page) => {
    await rowButton(page, "Space options", "Noor Studio");
    await menuItem(page, "Delete space");
    await page.locator(".zt-popover").getByText("Delete Noor Studio?").waitFor();
  },
  "folder-delete": async (page: Page) => {
    await rowButton(page, "Folder options", "Client sites");
    await menuItem(page, "Delete folder");
    await page.locator(".zt-popover").getByText("Delete Client sites?").waitFor();
  },
  "project-delete": async (page: Page) => {
    await rowButton(page, "Project options", "Website");
    await menuItem(page, "Delete project");
    await page.locator(".zt-popover").getByText("Delete Website?").waitFor();
  },
  "space-dialog": async (page: Page) => {
    await sidebar(page);
    await page.getByRole("button", { name: "New space" }).click();
    await dialog(page);
  },
  "space-dialog-empty": async (page: Page) => {
    await PLACE_ACTIONS["space-dialog"](page);
    // Enter in the name field (the button is aria-disabled while it's empty).
    await page.locator('[role="dialog"] input').press("Enter");
    await page.getByText("Add a space name").waitFor();
  },
  "space-dialog-taken": async (page: Page) => {
    await PLACE_ACTIONS["space-dialog"](page);
    await page.locator('[role="dialog"] input').fill("internal");
    await page.getByText("A space with this name already exists.").waitFor();
  },
  "folder-dialog": async (page: Page) => {
    await rowButton(page, "New project or folder in Noor Studio");
    await menuItem(page, "New folder");
    await dialog(page);
  },
  "project-dialog": async (page: Page) => {
    await rowButton(page, "New project or folder in Noor Studio");
    await menuItem(page, "New project");
    await dialog(page);
  },
  "share-project": async (page: Page) => {
    await rowButton(page, "Project options", "Website");
    await menuItem(page, "Share");
    await page.locator('[aria-labelledby="project-share-title"]').waitFor();
  },
  "share-folder": async (page: Page) => {
    await rowButton(page, "Folder options", "Client sites");
    await menuItem(page, "Share");
    await page.locator('[aria-labelledby="project-share-title"]').waitFor();
  },
  "share-space": async (page: Page) => {
    await rowButton(page, "Space options", "Noor Studio");
    await menuItem(page, "Share");
    await page.locator('[aria-labelledby="project-share-title"]').waitFor();
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

// ---- Phase 5: the task screens ----------------------------------------------

/** The keyboard layer and the views' handlers attach in effects after first paint. */
const settle = (page: Page) => page.waitForTimeout(500);
async function groupBy(page: Page, label: string) {
  await page.locator("button[data-zt-group-btn]").click();
  await page.getByRole("menu", { name: "Group tasks" }).getByRole("menuitemradio", { name: label }).click();
  await page.getByRole("menu", { name: "Group tasks" }).waitFor({ state: "detached" });
  await expectGrouped(page, label);
  await away(page);
}
/** The pointer leaves the button it clicked, so no hover tooltip shows (it would after 350 ms). */
const away = (page: Page) => page.mouse.move(1, 1);
const expectGrouped = (page: Page, label: string) => page.locator(`button[data-zt-group-btn][aria-label="Group and sort: ${label}"]`).waitFor();
const TASK_ACTIONS = {
  "board-view": async (page: Page) => {
    await page.getByRole("button", { name: "Board view" }).click();
    await page.locator('button[aria-label="Board view"][aria-pressed="true"]').waitFor();
    await away(page);
  },
  "filter-panel": async (page: Page) => {
    await page.getByRole("button", { name: "Filter tasks" }).click();
    await page.getByRole("dialog", { name: "Filter tasks" }).waitFor();
    await away(page);
  },
  "group-due": (page: Page) => groupBy(page, "Due date"),
  "group-priority": (page: Page) => groupBy(page, "Priority"),
  "group-assignee": (page: Page) => groupBy(page, "Assignee"),
  "group-manager": (page: Page) => groupBy(page, "Manager"),
  "group-dept": (page: Page) => groupBy(page, "Department"),
  "group-project": (page: Page) => groupBy(page, "Project"),
  "date-picker": async (page: Page) => {
    // The first list row's due-date cell.
    await page.locator('main [data-task-id] button[aria-label="Due date"]').first().click();
    await page.getByRole("dialog", { name: "Task dates" }).waitFor();
    await away(page);
  },
  "create-dialog": async (page: Page) => {
    await settle(page);
    await page.locator("body").press("c");
    await page.getByRole("dialog", { name: "Create task" }).waitFor();
  },
  "status-editor-space": async (page: Page) => {
    await rowButton(page, "Space options", "Noor Studio");
    await menuItem(page, "Edit task statuses");
    await page.getByRole("dialog", { name: "Edit task statuses" }).waitFor();
  },
  "status-editor-project": async (page: Page) => {
    await rowButton(page, "Project options", "Website");
    await menuItem(page, "Edit task statuses");
    await page.getByRole("dialog", { name: "Edit task statuses" }).waitFor();
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

// ---- Phase 6: task detail ---------------------------------------------------

const detail = (page: Page) => page.locator(".zt-task-detail");
/**
 * Phones show Details or Activity: the comment parts need the Activity tab.
 * The panel renders after its route opens (and its detail loads): wait for
 * it first, or the tab isn't there yet and the switch is skipped (the four
 * detail-comment-menu phone captures timed out on that since Phase 6).
 */
async function activityTab(page: Page) {
  await detail(page).locator(".zt-task-activity-head").waitFor({ state: "attached" });
  const tab = detail(page).getByRole("tab", { name: /^Activity/ });
  if (!(await tab.isVisible())) return;
  await tab.click();
  await detail(page).locator('[role="tab"][aria-selected="true"]', { hasText: "Activity" }).waitFor();
}
async function composer(page: Page) {
  await settle(page);
  await activityTab(page);
  await detail(page).locator('[data-rte="dt-comment"]').click();
}
const DETAIL_ACTIONS = {
  "detail-from-dashboard": async (page: Page) => {
    await page.locator("[data-nav-row]").first().click();
    await detail(page).waitFor();
    await away(page);
  },
  "detail-task-menu": async (page: Page) => {
    await detail(page).getByRole("button", { name: "Task options", exact: true }).click();
    await page.getByRole("menu", { name: "Task options" }).waitFor();
    await away(page);
  },
  "detail-subtask-menu": async (page: Page) => {
    await detail(page).getByRole("button", { name: "Subtask options", exact: true }).first().click();
    await page.getByRole("menu", { name: "Task options" }).waitFor();
    await away(page);
  },
  "detail-link-menu": async (page: Page) => {
    await detail(page).getByRole("button", { name: "Link options", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Copy link" }).waitFor();
    await away(page);
  },
  "detail-comment-menu": async (page: Page) => {
    await activityTab(page);
    await detail(page).getByRole("button", { name: "Comment options", exact: true }).first().click();
    await page.getByRole("menu", { name: "Comment options" }).waitFor();
    await away(page);
  },
  "detail-convert": async (page: Page) => {
    await detail(page).getByRole("button", { name: "Task options", exact: true }).click();
    await page.getByRole("menuitem", { name: "Convert to subtask" }).click();
    await page.locator('[aria-labelledby="task-convert-title"]').waitFor();
  },
  "detail-format-toolbar": async (page: Page) => {
    await settle(page);
    await activityTab(page);
    await detail(page).getByRole("button", { name: "Text formats" }).click();
    await page.locator(".zt-fbar").waitFor();
    await away(page);
  },
  "detail-slash-menu": async (page: Page) => {
    await composer(page);
    await page.keyboard.type("/");
    await page.locator(".zt-slash").waitFor();
  },
  "detail-mention": async (page: Page) => {
    await composer(page);
    await page.keyboard.type("@");
    await page.getByRole("listbox", { name: "Mention a workspace member" }).waitFor();
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

// ---- Phase 7: files ------------------------------------------------------------

/** Every image in the panel and the viewer has loaded (from data URLs in the prototype, /api/files here). */
const imagesLoaded = (page: Page) =>
  page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>(".zt-task-detail img, [data-zt-lightbox] img")].every((i) => i.complete && i.naturalWidth > 0));
const FILE_ACTIONS = {
  "files-details": async (page: Page) => {
    const card = detail(page).getByText("Homepage mockup.png");
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await away(page);
  },
  "files-activity": async (page: Page) => {
    await settle(page);
    await activityTab(page);
    await detail(page).locator("[data-lightbox]").first().waitFor();
    await imagesLoaded(page);
    await away(page);
  },
  "files-lightbox": async (page: Page) => {
    await FILE_ACTIONS["files-activity"](page);
    await detail(page).locator("[data-lightbox]").first().click();
    await page.locator("[data-zt-lightbox] img").waitFor();
    await imagesLoaded(page);
    await away(page);
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

// ---- Phase 8: notes ------------------------------------------------------------
const noteEditor = (page: Page) => page.locator('[role="dialog"][aria-label="Edit note"]');
/** The new app's editor shows the stored text read-only until its document syncs; the prototype has no such state. */
async function noteSynced(page: Page) {
  const ed = page.locator('[data-rte="note-editor"]');
  await ed.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-rte="note-editor"]');
    return !!el && (!el.hasAttribute("data-collab-state") || el.getAttribute("data-collab-state") === "synced");
  });
}
async function openComposer(page: Page) {
  await page.getByRole("button", { name: "Take a note…" }).click();
  await page.locator('[data-rte="note-composer"]').waitFor();
}
/** The first note card's tools (they show on hover). */
async function cardButton(page: Page, label: string) {
  const card = page.locator(".zt-kcard").first();
  await card.hover();
  await card.getByRole("button", { name: label, exact: true }).click();
}
const NOTE_ACTIONS = {
  "note-open": async (page: Page) => {
    await page.locator(".zt-kcard").first().click();
    await noteEditor(page).waitFor();
    await noteSynced(page);
    await settle(page);
    await away(page);
  },
  "note-composer": async (page: Page) => {
    await openComposer(page);
    await page.keyboard.type("Draft note");
    await away(page);
  },
  "note-format-toolbar": async (page: Page) => {
    await NOTE_ACTIONS["note-open"](page);
    await noteEditor(page).getByRole("button", { name: "Format note" }).click();
    await page.locator(".zt-fbar").waitFor();
    await away(page);
  },
  "note-slash-menu": async (page: Page) => {
    await openComposer(page);
    await page.keyboard.type("/");
    await page.locator(".zt-slash").waitFor();
  },
  "note-link-card": async (page: Page) => {
    await openComposer(page);
    await page.locator('[data-rte="note-composer"]').evaluate((el) => {
      const dt = new DataTransfer();
      dt.setData("text/html", '<p>See <a href="https://example.com/brief">the brief</a></p>');
      dt.setData("text/plain", "See the brief");
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.locator('[data-rte="note-composer"] a').hover();
    await page.locator(".zt-lcard.on").waitFor();
  },
  "note-menu": async (page: Page) => {
    await cardButton(page, "Note options");
    await page.getByRole("menu", { name: "Note options" }).waitFor();
    await away(page);
  },
  "note-color": async (page: Page) => {
    await cardButton(page, "Change note color");
    await page.getByRole("dialog", { name: "Note color" }).waitFor();
    await away(page);
  },
  "note-project-menu": async (page: Page) => {
    await cardButton(page, "Project");
    await page.getByRole("menu", { name: "Add to project" }).waitFor();
    await away(page);
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

// ---- Phase 13: Trash and the Undo toast ---------------------------------------
/** The toast is up (the pointer moved off, so its 6 s run; the capture comes first). */
const toastShown = async (page: Page, text: string) => {
  await page.locator(".zt-undo-toast", { hasText: text }).waitFor();
  await away(page);
};
const TRASH_ACTIONS = {
  "trash-delete-forever": async (page: Page) => {
    await page.locator(".zt-trash-row").first().getByRole("button", { name: "Delete forever" }).click();
    await page.getByRole("dialog", { name: "Delete forever" }).waitFor();
    await away(page);
  },
  "trash-delete-all": async (page: Page) => {
    await page.locator(".zt-settings-body").getByRole("button", { name: "Delete all" }).click();
    await page.getByRole("dialog", { name: "Delete all trash items" }).waitFor();
    await away(page);
  },
  "toast-task": async (page: Page) => {
    await detail(page).getByRole("button", { name: "Task options", exact: true }).click();
    await page.getByRole("menu", { name: "Task options" }).getByRole("menuitem", { name: "Delete" }).click();
    await toastShown(page, "Task deleted");
  },
  "toast-subtask": async (page: Page) => {
    await detail(page).getByRole("button", { name: "Subtask options", exact: true }).first().click();
    await page.getByRole("menu", { name: "Task options" }).getByRole("menuitem", { name: "Delete" }).click();
    await toastShown(page, "Subtask deleted");
  },
  "toast-comment": async (page: Page) => {
    await activityTab(page);
    await detail(page).getByRole("button", { name: "Comment options", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Delete comment" }).click();
    await toastShown(page, "Comment deleted");
  },
  "toast-link": async (page: Page) => {
    await detail(page).getByRole("button", { name: "Link options", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await toastShown(page, "Link deleted");
  },
  "toast-note": async (page: Page) => {
    await cardButton(page, "Note options");
    await page.getByRole("menuitem", { name: "Delete note" }).click();
    await toastShown(page, "Note deleted");
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

/** Settings → Team and roles → Teams. */
async function settingsTeamsTab(page: Page) {
  await page.locator(".zt-settings-body").getByRole("tab", { name: /^Teams/ }).click();
  await page.locator(".zt-settings-body").getByRole("tab", { name: /^Teams/, selected: true }).waitFor();
}

/** Phase 12: the Sprints page (the seed's active Sprint 2 is shown). */
const sprintMenuItem = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "More actions for Sprint 2" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const SPRINT_ACTIONS = {
  "sprints-team": async (page: Page) => {
    await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "Team" }).click();
    await away(page);
  },
  "sprints-overview": async (page: Page) => {
    await page.getByRole("group", { name: "Show" }).getByRole("button", { name: "Sprint overview" }).click();
    await page.getByRole("region", { name: "Sprint outcome" }).waitFor();
    await away(page);
  },
  "sprints-picker": async (page: Page) => {
    await page.getByRole("button", { name: /^Sprint 2/ }).click();
    await page.getByRole("listbox", { name: "Sprint" }).waitFor();
    await away(page);
  },
  "sprints-previous": async (page: Page) => {
    await page.getByRole("button", { name: /^Sprint 2/ }).click();
    await page.getByRole("option", { name: /^Sprint 1/ }).click();
    await page.getByRole("region", { name: "Sprint 1" }).waitFor();
    await away(page);
  },
  "sprints-menu": async (page: Page) => {
    await page.getByRole("button", { name: "More actions for Sprint 2" }).click();
    await page.getByRole("menu").waitFor();
    await away(page);
  },
  "sprints-new": async (page: Page) => {
    await page.getByRole("button", { name: "New sprint" }).click();
    await page.getByRole("dialog", { name: "New sprint" }).waitFor();
    await away(page);
  },
  "sprints-edit": async (page: Page) => {
    await sprintMenuItem(page, "Edit sprint");
    await page.getByRole("dialog", { name: "Edit Sprint 2" }).waitFor();
    await away(page);
  },
  "sprints-complete": async (page: Page) => {
    await sprintMenuItem(page, "Complete sprint");
    await page.getByRole("dialog", { name: "Complete Sprint 2" }).waitFor();
    await away(page);
  },
  "sprints-delete": async (page: Page) => {
    await sprintMenuItem(page, "Delete sprint");
    await page.getByRole("dialog", { name: "Delete Sprint 2" }).waitFor();
    await away(page);
  },
  "sprints-add": async (page: Page) => {
    await sprintMenuItem(page, "Add tasks");
    await page.getByRole("dialog", { name: "Add tasks to Sprint 2" }).waitFor();
    await away(page);
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

// ---- Phase 11: Timesheet, Workload, Team ----------------------------------------
const main = (page: Page) => page.locator("main");
/** Previous / Next week `times` times: "This week" then shows (it does off the current week). */
async function weekNav(page: Page, label: "Previous week" | "Next week", times = 1) {
  for (let i = 0; i < times; i++) await main(page).getByRole("button", { name: label, exact: true }).click();
  await main(page).getByRole("button", { name: "This week", exact: true }).waitFor();
  await away(page);
}
/** A toolbar switch ("Hide weekends", "Hide completed") flipped to `on`. */
async function flip(page: Page, name: string, on: boolean) {
  await main(page).getByRole("switch", { name, exact: true }).click();
  await main(page).locator(`[role="switch"][aria-checked="${on}"]`, { hasText: name }).waitFor();
  await away(page);
}
/** The week range button (no label of its own: its text is the range) opens WorkWeekPopover. */
async function weekPicker(page: Page) {
  await main(page).locator('.zt-week-controls [aria-haspopup="dialog"]').click();
  await page.getByRole("dialog", { name: "Pick a week" }).waitFor();
  await away(page);
}
async function teamTab(page: Page, name: string) {
  const tabs = page.getByRole("tablist", { name: "Team views" });
  await tabs.getByRole("tab", { name, exact: true }).click();
  await tabs.getByRole("tab", { name, exact: true, selected: true }).waitFor();
  await away(page);
}
/** A TimeReport segmented control (`role=group`), and the option it shows picked. */
async function segment(page: Page, group: string, option: string) {
  const g = main(page).getByRole("group", { name: group, exact: true });
  await g.getByRole("button", { name: option, exact: true }).click();
  await g.locator('button[aria-pressed="true"]', { hasText: new RegExp(`^\\s*${option}\\s*$`) }).waitFor();
  await away(page);
}
async function report(page: Page) {
  await teamTab(page, "Report");
  await main(page).getByText("Total logged").waitFor();
}
const TIME_ACTIONS = {
  "week-prev": (page: Page) => weekNav(page, "Previous week"),
  "week-next": (page: Page) => weekNav(page, "Next week"),
  // Weeks with nothing logged (seed time ends on Dec 1).
  "week-far": async (page: Page) => {
    await weekNav(page, "Next week", 4);
    await main(page).getByText("No time logged this week").waitFor();
  },
  "week-picker": weekPicker,
  // On by default (B2 §0.7): turned off, the days off show.
  "week-weekends": (page: Page) => flip(page, "Hide weekends", false),
  "ts-entries": async (page: Page) => {
    await main(page).getByRole("button", { name: "Time entries", exact: true }).click();
    await main(page).locator('button[aria-pressed="true"]', { hasText: "Time entries" }).waitFor();
    await away(page);
  },
  // The first day cell ("2h 15m logged on Mon Nov 30" / "Log time on Tue Dec 1"; not its "Open time log for …" clock).
  "ts-cell-edit": async (page: Page) => {
    await main(page).getByRole("button", { name: /^(Log time|[\dhms ]+ logged) on / }).first().click();
    await main(page).getByPlaceholder("1h 30m").waitFor();
    await away(page);
  },
  "ts-add-task": async (page: Page) => {
    await main(page).getByRole("button", { name: "Add task", exact: true }).click();
    await page.getByRole("menu", { name: "Choose a task" }).waitFor();
    await away(page);
  },
  // Off by default (completed tasks show).
  "wl-hide-completed": (page: Page) => flip(page, "Hide completed", true),
  "team-workload": (page: Page) => teamTab(page, "Workload"),
  "team-workload-prev": async (page: Page) => {
    await teamTab(page, "Workload");
    await weekNav(page, "Previous week");
  },
  "team-timesheet": (page: Page) => teamTab(page, "Timesheet"),
  "team-timesheet-weekends": async (page: Page) => {
    await teamTab(page, "Timesheet");
    await flip(page, "Hide weekends", false);
  },
  "team-compare": (page: Page) => teamTab(page, "Logged vs Estimate"),
  "team-week-picker": async (page: Page) => {
    await teamTab(page, "Workload");
    await weekPicker(page);
  },
  "team-report": report,
  "report-month": async (page: Page) => {
    await report(page);
    await segment(page, "Period", "Month");
  },
  "report-project": async (page: Page) => {
    await report(page);
    await segment(page, "Group by", "Project");
  },
  "report-billable": async (page: Page) => {
    await report(page);
    await segment(page, "Billable", "Billable");
  },
  // The first person row with tasks ("Show Omar Farooq tasks").
  "report-expand": async (page: Page) => {
    await report(page);
    await main(page).getByRole("button", { name: /^Show .+ tasks$/ }).first().click();
    await main(page).getByRole("button", { name: /^Hide .+ tasks$/ }).first().waitFor();
    await away(page);
  },
} satisfies Record<string, (page: Page) => Promise<void>>;

/** Interactions run identically in both apps before a capture. */
export const ACTIONS: Record<NonNullable<Capture["action"]>, (page: Page) => Promise<void>> = {
  ...PLACE_ACTIONS,
  ...TASK_ACTIONS,
  ...DETAIL_ACTIONS,
  ...FILE_ACTIONS,
  ...NOTE_ACTIONS,
  // Phase 10: the Inbox.
  "inbox-open": async (page) => {
    await page.locator('[data-nav-row^="inbox-"]').first().click();
    await page.getByRole("button", { name: "Back to Inbox" }).waitFor();
    await settle(page);
    await away(page);
  },
  "inbox-tab-unread": async (page) => {
    await page.getByRole("tablist", { name: "Inbox view" }).getByRole("tab", { name: /Unread/ }).click();
    await settle(page);
  },
  "inbox-tab-cleared": async (page) => {
    await page.getByRole("tablist", { name: "Inbox view" }).getByRole("tab", { name: /Cleared/ }).click();
    await settle(page);
  },
  ...SPRINT_ACTIONS,
  ...TRASH_ACTIONS,
  ...TIME_ACTIONS,
  ...SEARCH_ACTIONS,
  ...INTEGRATION_ACTIONS,
  // Phase 9: a Profile field edited, so the save bar shows.
  "settings-edit-name": async (page) => {
    const name = page.locator(".zt-settings-body").getByRole("textbox", { name: "Name" });
    await name.click();
    await name.press("End");
    await page.keyboard.type(" B");
    await page.locator(".zt-settings-savebar").waitFor();
  },
  // Phase 9 D: the workspace tabs' sub-tab, menus and pickers.
  "settings-teams-tab": async (page) => {
    await settingsTeamsTab(page);
    await away(page);
  },
  "settings-member-menu": async (page) => {
    // The first person after the owner's row.
    await page.locator(".zt-settings-body .zt-member-row").getByRole("button", { name: /^Options for / }).first().click();
    await page.getByRole("menu", { name: "Member options" }).waitFor();
    await away(page);
  },
  "settings-dept-menu": async (page) => {
    await page.locator(".zt-settings-body").getByRole("button", { name: "Options for Development" }).click();
    await page.getByRole("menu", { name: "Department options" }).waitFor();
    await away(page);
  },
  "settings-dept-color": async (page) => {
    await page.locator(".zt-settings-body").getByRole("button", { name: "Change color" }).first().click();
    await page.getByRole("dialog", { name: "Department color" }).waitFor();
    await away(page);
  },
  "settings-dept-rename": async (page) => {
    const name = page.locator(".zt-settings-body").getByRole("textbox", { name: "Department name" }).first();
    await name.click();
    await name.press("End");
    await page.keyboard.type(" Ops");
    await page.locator(".zt-settings-savebar").waitFor();
    await away(page);
  },
  "settings-team-menu": async (page) => {
    await settingsTeamsTab(page);
    await page.locator(".zt-settings-body").getByRole("button", { name: "Options for Studio Team" }).click();
    await page.getByRole("menu", { name: "Team options" }).waitFor();
    await away(page);
  },
  "settings-team-pick": async (page) => {
    await settingsTeamsTab(page);
    await page.locator(".zt-settings-body").getByRole("button", { name: "Add people to Studio Team" }).click();
    await page.getByRole("dialog", { name: "Add people" }).waitFor();
    await away(page);
  },
  shortcuts: async (page) => {
    // The keyboard layer attaches in an effect after first paint.
    await page.waitForTimeout(500);
    // "?" as typed on a US layout (press("?") sends no Shift).
    await page.keyboard.press("Shift+Slash");
    await page.locator('[aria-labelledby="zt-shortcuts-title"]').waitFor();
  },
  "workspace-switcher": async (page) => {
    await page.locator('button[aria-label^="Workspace:"]').click();
    await page.locator(".zt-ws-menu").waitFor();
  },
  "mobile-drawer": async (page) => {
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.locator('#workspace-navigation[data-mobile-open="true"]').waitFor();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  },
};

/** Same clock in both apps: the seed's frozen "now". */
export async function freezeClock(page: Page): Promise<void> {
  await page.clock.install({ time: new Date(seed.frozenNow) });
}

/**
 * Context options for a capture. A server-HTML-only capture runs with
 * JavaScript off, so the page stays as the server sent it. (Aborting script
 * requests with page.route instead also intercepts every other request.)
 */
export function captureContextOptions(capture: Capture, viewport?: { width: number; height: number }): BrowserContextOptions {
  return { ...(viewport ? { viewport } : {}), javaScriptEnabled: !capture.serverHtmlOnly };
}

/** Loads a capture's page, runs its action and waits until it is ready to screenshot. */
export async function openCapture(page: Page, url: string, capture: Capture, extraCss = ""): Promise<void> {
  await freezeClock(page);
  await page.goto(url, { waitUntil: "load" });
  // Not addStyleTag: it waits on a load event that needs page JavaScript.
  await page.evaluate((css) => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
  }, KILL_SWITCH_CSS + extraCss);
  // "Your workspace" also matches LoadingScreen's "Loading your workspace…":
  // wait for that to go too (except when it is what's captured). The text is
  // then only required in the page: on phones the sidebar's copy sits in the
  // closed drawer.
  if (capture.serverHtmlOnly) {
    if (capture.waitForText) await page.getByText(capture.waitForText).first().waitFor();
  } else {
    await page.getByText("Loading your workspace…").waitFor({ state: "hidden" });
    if (capture.waitForText) await page.getByText(capture.waitForText).first().waitFor({ state: "attached" });
  }
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.getByText("Loading page…").waitFor({ state: "detached" }).catch(() => undefined);
  // A task's panel renders after its route opens (and its detail loads): wait for it.
  if (!capture.action && capture.regions?.includes(".zt-task-detail")) await page.locator(".zt-task-detail .zt-task-activity-head").waitFor({ state: "attached" });
  if (capture.action) await ACTIONS[capture.action](page);
}

export const pixelsEnabled = () => !!process.env.CI || process.env.PARITY_PIXELS === "1";
