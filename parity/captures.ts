// The single list of parity captures (implementation-plan §5.3): route ×
// role × viewport × state. Each phase owns the rows for its routes.
// tests/e2e/parity/visual.spec.ts runs every row against both apps.

export type Persona = "owner" | "manager" | "member" | "guest" | "signed-out";

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  laptop: { width: 1024, height: 768 },
  phone: { width: 390, height: 844 },
} as const;

export type ViewportName = keyof typeof VIEWPORTS;

export type Capture = {
  id: string;
  phase: number;
  /** Path on each app. Usually the same; a parity fixture page may differ. */
  route: { prototype: string; app: string };
  roles: Persona[];
  viewports: ViewportName[];
  /** The state shown, e.g. "default", "menu-open", "empty". */
  state: string;
  /**
   * Render the server HTML only (page scripts blocked). For states the
   * prototype shows only before its client code runs, like LoadingScreen.
   */
  serverHtmlOnly?: boolean;
  /** Text that must be visible before the capture (both apps). */
  waitForText?: string;
  /** Data in both apps (tests/e2e/parity/fixtures.ts). Omitted: whatever is loaded. */
  fixture?: "seed" | "empty" | "empty-2ws" | "files";
  /**
   * Compare only these elements (one screenshot each) instead of the page.
   * The shell rows use it: the content area is a later phase's page.
   */
  regions?: string[];
  /** An interaction run in both apps before the capture (tests/e2e/parity/harness.ts ACTIONS). */
  action?: CaptureAction;
  /** The action changes data: the new app's fixture is loaded again before and after (the prototype's is fresh each time). */
  mutates?: boolean;
};

export type CaptureAction =
  // Phase 11: the time views (the week controls are the same on each page).
  | "week-prev"
  | "week-next"
  | "week-far"
  | "week-picker"
  | "week-weekends"
  | "ts-entries"
  | "ts-cell-edit"
  | "ts-add-task"
  | "wl-hide-completed"
  | "team-workload"
  | "team-workload-prev"
  | "team-timesheet"
  | "team-timesheet-weekends"
  | "team-compare"
  | "team-week-picker"
  | "team-report"
  | "report-month"
  | "report-project"
  | "report-billable"
  | "report-expand"
  // Phase 12: sprints.
  | "sprints-team"
  | "sprints-overview"
  | "sprints-picker"
  | "sprints-previous"
  | "sprints-menu"
  | "sprints-new"
  | "sprints-edit"
  | "sprints-complete"
  | "sprints-delete"
  | "sprints-add"
  // Phase 9: Settings.
  | "settings-edit-name"
  | "settings-teams-tab"
  | "settings-member-menu"
  | "settings-dept-menu"
  | "settings-dept-color"
  | "settings-dept-rename"
  | "settings-team-menu"
  | "settings-team-pick"
  | "shortcuts"
  | "workspace-switcher"
  | "mobile-drawer"
  // Phase 3: SpaceMenu states (phones open the drawer first).
  | "space-menu"
  | "space-add-menu"
  | "folder-menu"
  | "project-menu"
  | "project-copied"
  | "project-move"
  | "folder-move"
  | "space-delete"
  | "folder-delete"
  | "project-delete"
  // SpaceDialog states.
  | "space-dialog"
  | "space-dialog-empty"
  | "space-dialog-taken"
  | "folder-dialog"
  | "project-dialog"
  // ProjectShareDialog for each kind of place.
  | "share-project"
  | "share-folder"
  | "share-space"
  // Phase 5: the task screens' views, panels and dialogs.
  | "board-view"
  | "filter-panel"
  | "group-due"
  | "group-priority"
  | "group-assignee"
  | "group-manager"
  | "group-dept"
  | "group-project"
  | "date-picker"
  | "create-dialog"
  | "status-editor-space"
  | "status-editor-project"
  // Phase 6: task detail, its menus, the convert dialog and the comment editor's popups.
  | "detail-from-dashboard"
  | "detail-task-menu"
  | "detail-subtask-menu"
  | "detail-link-menu"
  | "detail-comment-menu"
  | "detail-convert"
  | "detail-format-toolbar"
  | "detail-slash-menu"
  | "detail-mention"
  // Phase 7: files.
  | "files-details"
  | "files-activity"
  | "files-lightbox"
  // Phase 8: notes.
  | "note-open"
  | "note-composer"
  | "note-format-toolbar"
  | "note-slash-menu"
  | "note-link-card"
  | "note-menu"
  | "note-color"
  | "note-project-menu"
  // Phase 10: the Inbox.
  | "inbox-open"
  | "inbox-tab-unread"
  | "inbox-tab-cleared"
  // Phase 13: Trash and the Undo toast.
  | "trash-delete-forever"
  | "trash-delete-all"
  | "toast-task"
  | "toast-subtask"
  | "toast-comment"
  | "toast-link"
  | "toast-note"
  // Phase 14: the header search.
  | "search-results"
  | "search-empty"
  | "search-note"
  // Phase 15: Settings → Imports / Exports and Tasky API.
  | "imports-sources"
  | "imports-clickup"
  | "imports-spreadsheet"
  | "imports-toast"
  | "imports-export"
  | "imports-export-location"
  | "api-create"
  | "api-token-shown"
  | "api-token-list"
  | "api-revoke";

const ALL_ROLES: Persona[] = ["owner", "manager", "member", "guest"];
const STAFF: Persona[] = ["owner", "manager"];
const ALL_VIEWPORTS: ViewportName[] = ["desktop", "laptop", "phone"];
/** The shell: the sidebar (desktop and laptop) and the header. Phones have no visible sidebar. */
const SHELL_REGIONS = [".zt-aside:not([inert])", ".zt-header"];
const MANAGERS: Persona[] = ["owner", "manager"];
/** Seed ids (fixtures/seed.json): the Noor Studio space and its Website project. */
const NOOR = "s3n7c1vk8p";
const WEBSITE = "r4x8b3nf6a";
/** Phase 6 seed tasks (task detail states). */
const DETAIL = ".zt-task-detail";
const DEV = "p8w4n1zr6t"; // Website Development: description, subtasks, comments, history
const BLOCKED = "fllnd7l6ln"; // Map redirects from the old site: Blocked, with a reason
const LINKED = "z7c3h6tq4w"; // Review homepage design: a link
const DONE_SUB = "r5pzzcslw2"; // Build the contact form: a done subtask with a description
const REPEAT = "j2p7m4xb9s"; // Operations: a weekly repeat (not shared with the guest)

/** Phase 3 menu and dialog states: the popover or dialog, and the sidebar under it. */
function placeStates(): Capture[] {
  const menu = (state: CaptureAction, roles: Persona[]): Capture => ({
    id: "space-menu",
    phase: 3,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "Your workspace",
    action: state,
    regions: [".zt-popover", ".zt-aside:not([inert])"],
  });
  const dialog = (id: string, state: CaptureAction, roles: Persona[], region: string): Capture => ({
    id,
    phase: 3,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "Your workspace",
    action: state,
    regions: [region],
  });
  return [
    // Members and guests have no space ⋯ or + (their sidebar rows show that);
    // folders and projects have a ⋯ for everyone who sees them.
    ...(["space-menu", "space-add-menu", "project-move", "folder-move", "space-delete", "folder-delete", "project-delete"] as const).map((s) => menu(s, MANAGERS)),
    menu("folder-menu", ["owner", "manager", "member"]),
    menu("project-menu", ALL_ROLES),
    menu("project-copied", ALL_ROLES),
    // (The Space picker's list can't be opened in either app: its click
    // reaches the dialog's own handler, which closes it again, TMB:11710-11720.)
    ...(["space-dialog", "space-dialog-empty", "space-dialog-taken", "folder-dialog", "project-dialog"] as const).map((s) =>
      dialog("space-dialog", s, MANAGERS, '[role="dialog"][aria-modal="true"]'),
    ),
    ...(["share-project", "share-folder", "share-space"] as const).map((s) => dialog("share-dialog", s, MANAGERS, '[aria-labelledby="project-share-title"]')),
  ];
}

/**
 * Phase 5: the task screens on the seed. They compare the content area (and
 * the panel or dialog when one is open): the sidebar and header are Phase
 * 2-3 rows, and the sidebar's Inbox badge is Phase 10's.
 */
const CONTENT = ".zt-app-content";
function taskStates(): Capture[] {
  const row = (id: string, path: string, state: string, extra: Partial<Capture> = {}): Capture => ({
    id,
    phase: 5,
    route: { prototype: `/noor-studio${path}`, app: `/noor-studio${path}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [CONTENT],
    ...extra,
  });
  const project = `/projects/${WEBSITE}`;
  return [
    row("my-tasks", "/my-tasks", "default"),
    row("managed", "/managed", "default"),
    row("project-tasks", project, "list"),
    row("project-tasks", project, "board", { action: "board-view" }),
    row("dashboard", "/dashboard", "default"),
    row("dashboard", "/dashboard", "empty", { fixture: "empty" }),
    row("filter-panel", "/my-tasks", "open", { action: "filter-panel", regions: [CONTENT, '[role="dialog"][aria-label="Filter tasks"]'] }),
    // Every grouping besides Status (the default rows above): My Tasks has all
    // but Assignee, which Managed by Me has.
    ...(["due", "priority", "manager", "dept", "project"] as const).map((g) => row("grouping", "/my-tasks", `group-${g}`, { action: `group-${g}` })),
    row("grouping", "/managed", "group-assignee", { action: "group-assignee" }),
    row("date-picker", project, "open", { action: "date-picker", regions: [CONTENT, '[role="dialog"][aria-label="Task dates"]'] }),
    row("create-dialog", "/my-tasks", "open", { action: "create-dialog", regions: [CONTENT, '[role="dialog"][aria-label="Create task"]'] }),
    // Members and guests have no "Edit task statuses" (TMB:~11300).
    ...(["status-editor-space", "status-editor-project"] as const).map((a) =>
      row("status-editor", "/dashboard", a.slice("status-editor-".length), { roles: MANAGERS, action: a, regions: ['[role="dialog"][aria-label="Edit task statuses"]'] }),
    ),
  ];
}

export const CAPTURES: Capture[] = [
  {
    // The prototype's "/" renders LoadingScreen ("Loading your workspace…")
    // until its client code redirects; with scripts blocked it stays.
    id: "loading-screen",
    phase: 1,
    route: { prototype: "/", app: "/__parity/loading" },
    roles: ["signed-out"],
    viewports: ["desktop", "laptop", "phone"],
    state: "default",
    serverHtmlOnly: true,
    waitForText: "Loading your workspace…",
  },

  // Phase 2: account pages and the empty-workspace shell.
  { id: "login", phase: 2, route: { prototype: "/login", app: "/login" }, roles: ["signed-out"], viewports: ALL_VIEWPORTS, state: "default", waitForText: "Continue with Google" },
  { id: "no-access", phase: 2, route: { prototype: "/no-access", app: "/no-access" }, roles: ["signed-out"], viewports: ALL_VIEWPORTS, state: "default", waitForText: "You're not part of a workspace yet" },
  { id: "not-found", phase: 2, route: { prototype: "/x", app: "/x" }, roles: ["signed-out"], viewports: ALL_VIEWPORTS, state: "default", waitForText: "Page not found" },
  {
    // Omar is an approved creator in both apps (seed approvedCreators).
    id: "create-workspace",
    phase: 2,
    route: { prototype: "/create-workspace", app: "/create-workspace" },
    roles: ["owner"],
    viewports: ALL_VIEWPORTS,
    state: "default",
    fixture: "seed",
    waitForText: "Create your workspace",
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state: "empty-workspace",
    fixture: "empty",
    regions: SHELL_REGIONS,
    waitForText: "Your workspace",
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ["owner", "guest"],
    viewports: ["desktop", "phone"],
    state: "shortcuts-open",
    fixture: "empty",
    waitForText: "Your workspace",
    action: "shortcuts",
    regions: ['[aria-labelledby="zt-shortcuts-title"]'],
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ["owner"],
    viewports: ["desktop", "laptop"],
    state: "workspace-switcher-open",
    fixture: "empty-2ws",
    waitForText: "Your workspace",
    action: "workspace-switcher",
    regions: [".zt-ws-menu", ".zt-aside"],
  },
  {
    id: "shell",
    phase: 2,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ALL_ROLES,
    viewports: ["phone"],
    state: "mobile-drawer-open",
    fixture: "empty",
    waitForText: "Your workspace",
    action: "mobile-drawer",
    regions: [".zt-aside"],
  },

  // Phase 3: hierarchy and sharing, on the seed. A guest sees the Website
  // project only (under Projects); the space page shows what they can open.
  {
    id: "sidebar",
    phase: 3,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ALL_ROLES,
    viewports: ["desktop", "laptop"],
    state: "favorites-and-spaces",
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [".zt-aside:not([inert])"],
  },
  {
    id: "sidebar",
    phase: 3,
    route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" },
    roles: ALL_ROLES,
    viewports: ["phone"],
    state: "favorites-and-spaces-drawer",
    fixture: "seed",
    waitForText: "Your workspace",
    action: "mobile-drawer",
    regions: [".zt-aside"],
  },
  {
    // The whole page: SpaceView is built in full.
    id: "space-page",
    phase: 3,
    route: { prototype: `/noor-studio/spaces/${NOOR}`, app: `/noor-studio/spaces/${NOOR}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state: "default",
    fixture: "seed",
    waitForText: "Your workspace",
  },
  {
    // The shell around the project page; its task list is the Phase 5
    // `project-tasks` rows, its Notes tab the Phase 8 `project-notes` rows.
    id: "project-page",
    phase: 3,
    route: { prototype: `/noor-studio/projects/${WEBSITE}`, app: `/noor-studio/projects/${WEBSITE}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state: "default",
    fixture: "seed",
    waitForText: "Your workspace",
    regions: SHELL_REGIONS,
  },
  ...placeStates(),
  ...taskStates(),
  ...detailStates(),
  ...fileStates(),
  ...noteStates(),
  ...settingsStates(),
  ...inboxStates(),
  ...sprintStates(),
  ...trashStates(),
  ...timeStates(),
  ...searchStates(),
  ...integrationStates(),
];

/**
 * Phase 11: Timesheet, Workload and Team on the seed (the frozen week of Mon
 * Nov 30: every persona has time logged that Monday). Timesheet and Workload
 * × every role; Team is owner/manager only, members and guests get the
 * dashboard in its place (routes.js:300-306), captured as `team-access`.
 * The seed has two teams (the default one and Studio Team), so /team is the
 * list. Actions that change a saved preference (Timesheet view, the
 * switches, the report's Period / Billable / Group by) are `mutates`.
 */
function timeStates(): Capture[] {
  const STUDIO_TEAM = "a8m3w7zk2c";
  const PICK_WEEK = [CONTENT, '[role="dialog"][aria-label="Pick a week"]'];
  const row = (id: string, path: string, state: string, extra: Partial<Capture> = {}): Capture => ({
    id,
    phase: 11,
    route: { prototype: `/noor-studio${path}`, app: `/noor-studio${path}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [CONTENT],
    ...extra,
  });
  const ts = (state: string, extra: Partial<Capture> = {}) => row("timesheet", "/timesheet", state, { waitForText: "Task / Location", ...extra });
  const wl = (state: string, extra: Partial<Capture> = {}) => row("workload", "/workload", state, { waitForText: "Planned", ...extra });
  const team = (state: string, extra: Partial<Capture> = {}) => row("team", "/team/default", state, { roles: STAFF, waitForText: "Priorities", ...extra });
  return [
    ts("default"),
    ts("entries", { action: "ts-entries", mutates: true }),
    ts("previous-week", { action: "week-prev" }),
    ts("next-week", { action: "week-next" }),
    ts("weekends-shown", { action: "week-weekends", mutates: true }),
    ts("cell-edit", { action: "ts-cell-edit" }),
    ts("add-task", { action: "ts-add-task", regions: [CONTENT, '[role="menu"][aria-label="Choose a task"]'] }),
    ts("empty-week", { action: "week-far" }),
    ts("week-picker", { action: "week-picker", regions: PICK_WEEK }),

    wl("default"),
    wl("previous-week", { action: "week-prev" }),
    wl("next-week", { action: "week-next" }),
    wl("weekends-shown", { action: "week-weekends", mutates: true }),
    wl("hide-completed", { action: "wl-hide-completed", mutates: true }),
    wl("week-picker", { action: "week-picker", regions: PICK_WEEK }),

    row("team-list", "/team", "default", { roles: STAFF, waitForText: "Studio Team" }),
    row("team", `/team/${STUDIO_TEAM}`, "custom-priorities", { roles: STAFF, waitForText: "Priorities" }),
    team("priorities"),
    team("workload", { action: "team-workload" }),
    team("workload-previous-week", { action: "team-workload-prev" }),
    team("timesheet", { action: "team-timesheet" }),
    team("timesheet-weekends-shown", { action: "team-timesheet-weekends", mutates: true }),
    team("compare", { action: "team-compare" }),
    team("week-picker", { action: "team-week-picker", regions: PICK_WEEK }),
    team("report-week", { action: "team-report" }),
    team("report-month", { action: "report-month", mutates: true }),
    team("report-by-project", { action: "report-project", mutates: true }),
    team("report-billable", { action: "report-billable", mutates: true }),
    team("report-expanded", { action: "report-expand" }),
    // Members and guests: the dashboard in its place.
    row("team-access", "/team", "dashboard", { roles: ["member", "guest"] }),
    row("team-access", "/team/default", "dashboard-detail", { roles: ["member", "guest"] }),
  ];
}

/**
 * Phase 12: Sidebar → Sprints on the seed (Sprint 2 active, Sprint 3
 * planned, Sprint 1 completed), every role × viewport: My tasks, Team, the
 * owner's Sprint overview, the picker and ⋯ menu, and each sprint dialog.
 * Members and guests get only "Add tasks" in the menu.
 */
function sprintStates(): Capture[] {
  const row = (state: string, extra: Partial<Capture> = {}): Capture => ({
    id: "sprints",
    phase: 12,
    route: { prototype: "/noor-studio/sprints", app: "/noor-studio/sprints" },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "My tasks",
    regions: [CONTENT],
    ...extra,
  });
  const dialog = (name: string) => [CONTENT, `[role="dialog"][aria-label="${name}"]`];
  return [
    row("default"),
    row("team", { action: "sprints-team" }),
    row("overview", { roles: ["owner"], action: "sprints-overview" }),
    row("picker", { action: "sprints-picker" }),
    // A completed sprint's recorded counts are the owner's (differences.md #70).
    row("previous", { roles: ["owner"], action: "sprints-previous" }),
    row("menu", { action: "sprints-menu" }),
    row("new", { roles: STAFF, action: "sprints-new", regions: dialog("New sprint") }),
    row("edit", { roles: STAFF, action: "sprints-edit", regions: dialog("Edit Sprint 2") }),
    row("complete", { roles: STAFF, action: "sprints-complete", regions: dialog("Complete Sprint 2") }),
    row("delete", { roles: STAFF, action: "sprints-delete", regions: dialog("Delete Sprint 2") }),
    row("add-tasks", { action: "sprints-add", regions: dialog("Add tasks to Sprint 2") }),
  ];
}

/**
 * Phase 10: the Inbox on the seed. Every persona has notifications (each
 * its own ids), so the conversation is opened by clicking the first row;
 * the owner's also by its link. The three empty states are the three tabs
 * on the empty fixture.
 */
function inboxStates(): Capture[] {
  const OWN_NOTE = "v2k7q4mh9b"; // the owner's newest: Amina's comment on Website Development
  const row = (id: string, path: string, state: string, extra: Partial<Capture> = {}): Capture => ({
    id,
    phase: 10,
    route: { prototype: `/noor-studio${path}`, app: `/noor-studio${path}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [CONTENT],
    ...extra,
  });
  return [
    row("inbox", "/inbox", "default"),
    row("inbox", "/inbox", "unread", { action: "inbox-tab-unread" }),
    row("inbox", "/inbox", "cleared", { action: "inbox-tab-cleared" }),
    row("inbox-conversation", "/inbox", "open", { action: "inbox-open" }),
    row("inbox-conversation", `/inbox/${OWN_NOTE}`, "link", { roles: ["owner"] }),
    // The three empty states.
    row("inbox", "/inbox", "empty-all", { fixture: "empty" }),
    row("inbox", "/inbox", "empty-unread", { fixture: "empty", action: "inbox-tab-unread" }),
    row("inbox", "/inbox", "empty-cleared", { fixture: "empty", action: "inbox-tab-cleared" }),
  ];
}

/**
 * Phase 9: Settings on the seed, every in-scope tab × role × viewport. A
 * tab a role can't open falls back to Profile in both apps (B3 §0). They
 * compare the content area (the settings nav and the tab), and the save
 * bar once a field is edited.
 */
function settingsStates(): Capture[] {
  const row = (id: string, tab: string, state = "default", extra: Partial<Capture> = {}): Capture => ({
    id,
    phase: 9,
    route: { prototype: `/noor-studio/settings/${tab}`, app: `/noor-studio/settings/${tab}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "My settings",
    regions: [CONTENT],
    ...extra,
  });
  return [
    row("settings-profile", "profile"),
    row("settings-notifications", "notifications"),
    row("settings-preferences", "preferences"),
    // Only the seed's owner may create workspaces; others are sent to the dashboard (routes.js:308-312).
    row("settings-workspaces", "workspaces", "default", { roles: ["owner"] }),
    // The save bar: a personal field edited (every role has one).
    row("settings-savebar", "profile", "dirty", { action: "settings-edit-name" }),
    // Phase 9 D: the workspace tabs, every role. Members and guests can't open
    // Departments or Sprints: both apps show Profile there (shownTab, B1.3.4).
    row("settings-general", "general"),
    row("settings-tasks", "tasks"),
    row("settings-departments", "departments"),
    row("settings-work-schedule", "work-schedule"),
    row("settings-sprints", "sprints"),
    row("settings-team", "team"),
    row("settings-team-teams", "team", "teams", { action: "settings-teams-tab" }),
    // The open states: only the owner and managers get these controls.
    row("settings-member-menu", "team", "open", { roles: STAFF, action: "settings-member-menu", regions: [CONTENT, '[role="menu"][aria-label="Member options"]'] }),
    row("settings-dept-menu", "departments", "open", { roles: STAFF, action: "settings-dept-menu", regions: [CONTENT, '[role="menu"][aria-label="Department options"]'] }),
    row("settings-dept-color", "departments", "open", { roles: STAFF, action: "settings-dept-color", regions: [CONTENT, '[role="dialog"][aria-label="Department color"]'] }),
    row("settings-team-menu", "team", "open", { roles: STAFF, action: "settings-team-menu", regions: [CONTENT, '[role="menu"][aria-label="Team options"]'] }),
    row("settings-team-pick", "team", "open", { roles: STAFF, action: "settings-team-pick", regions: [CONTENT, '[role="dialog"][aria-label="Add people"]'] }),
    // The save bar on a workspace tab: a department renamed.
    row("settings-savebar-workspace", "departments", "dirty", { roles: STAFF, action: "settings-dept-rename" }),
  ];
}

/**
 * Phase 8: notes on the seed. Each persona has two personal notes ("Launch
 * checklist" tagged Website, "Ideas for our next sprint"); Website has two
 * project notes ("Launch plan", pinned, and "Brand guidelines"). They
 * compare the content area, and the dialog, menu or popup open over it.
 * Notes are opened by clicking (a personal note's id differs per persona);
 * the owner's also by its link. The editing states (slash menu, link card)
 * use the composer, so no capture changes a stored note.
 */
function noteStates(): Capture[] {
  const OWN_NOTE = "xdj0paku4t"; // the owner's "Launch checklist"
  const LAUNCH_PLAN = "n4w8k2pt6c";
  const EDIT = '[role="dialog"][aria-label="Edit note"]';
  const row = (id: string, path: string, state: string, extra: Partial<Capture> = {}): Capture => ({
    id,
    phase: 8,
    route: { prototype: `/noor-studio${path}`, app: `/noor-studio${path}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [CONTENT],
    ...extra,
  });
  const projectNotes = `/projects/${WEBSITE}/notes`;
  return [
    row("notes", "/notes", "default"),
    row("notes", "/notes", "empty", { fixture: "empty" }),
    row("notes", "/notes", "composer", { action: "note-composer" }),
    row("project-notes", projectNotes, "default"),
    // Campaign has no notes (the guest can't open it).
    row("project-notes", "/projects/g7t2k9cm5w/notes", "empty", { roles: ["owner", "manager", "member"] }),
    row("project-notes", projectNotes, "composer", { action: "note-composer" }),
    // The editor: a personal note opened from its card, the owner's by its link, a project note by its link.
    row("note-dialog", "/notes", "personal", { action: "note-open", regions: [EDIT] }),
    row("note-dialog", `/notes/${OWN_NOTE}`, "link", { roles: ["owner"], regions: [EDIT] }),
    row("note-dialog", `${projectNotes}/${LAUNCH_PLAN}`, "project", { regions: [EDIT] }),
    // Someone else's note by link (the seed's aren't shared): "This note isn't shared."; the owner's own opens it.
    row("shared-note", `/notes/${OWN_NOTE}?owner=demo-omar`, "unshared", { roles: ["manager", "member", "guest"], regions: ['[role="dialog"][aria-label="Shared note"]'] }),
    // The editor's popups.
    row("note-editor", "/notes", "format-toolbar", { action: "note-format-toolbar", regions: [EDIT, ".zt-fbar"] }),
    row("note-editor", "/notes", "slash-menu", { action: "note-slash-menu", regions: [".zt-note-composer", ".zt-slash"] }),
    row("note-editor", "/notes", "link-card", { action: "note-link-card", regions: [".zt-note-composer", ".zt-lcard"] }),
    // The card menus.
    row("note-menu", "/notes", "more", { action: "note-menu", regions: [CONTENT, '[role="menu"][aria-label="Note options"]'] }),
    row("note-menu", "/notes", "color", { action: "note-color", regions: [CONTENT, '[role="dialog"][aria-label="Note color"]'] }),
    row("note-menu", "/notes", "project", { action: "note-project-menu", regions: [CONTENT, '[role="menu"][aria-label="Add to project"]'] }),
    row("note-menu", projectNotes, "project-more", { action: "note-menu", regions: [CONTENT, '[role="menu"][aria-label="Note options"]'] }),
  ];
}

/**
 * Phase 7: files, on the "files" fixture (fixtures/files.ts): Website
 * Development with two attachments, and a newest comment holding an image
 * in its text and an image and a PDF attached. Every role can open it.
 */
function fileStates(): Capture[] {
  const comment = `#comment-task-${DEV}-2`;
  const row = (state: string, extra: Partial<Capture> = {}): Capture => ({
    id: "task-detail",
    phase: 7,
    route: { prototype: `/noor-studio/tasks/${DEV}`, app: `/noor-studio/tasks/${DEV}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "files",
    waitForText: "Your workspace",
    regions: [DETAIL],
    ...extra,
  });
  return [
    // The task's Attachments list (Details).
    row("attachments", { action: "files-details" }),
    // The comment: its text with an image, its image thumbnail and its PDF card.
    row("comment-files", { action: "files-activity", regions: [DETAIL, comment] }),
    // The image viewer, opened from the comment's thumbnail.
    row("lightbox", { id: "image-lightbox", action: "files-lightbox", regions: ["[data-zt-lightbox]"] }),
  ];
}

/**
 * Phase 6: task detail on the seed, opened from its link (/tasks/{id}, over
 * My Tasks) or from the Dashboard (a modal). They compare the panel, and the
 * menu, dialog or popup open over it. The guest opens Website tasks only; a
 * task elsewhere is the dashboard for them in both apps.
 */
function detailStates(): Capture[] {
  const row = (state: string, task: string, extra: Partial<Capture> = {}): Capture => ({
    id: "task-detail",
    phase: 6,
    route: { prototype: `/noor-studio/tasks/${task}`, app: `/noor-studio/tasks/${task}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [DETAIL],
    ...extra,
  });
  const popup = (id: string, state: CaptureAction, task: string, region: string, extra: Partial<Capture> = {}) =>
    row(state, task, { id, action: state, regions: [DETAIL, region], ...extra });
  return [
    row("default", DEV),
    row("blocked", BLOCKED),
    row("links", LINKED),
    row("done-subtask", DONE_SUB),
    row("repeat", REPEAT, { roles: ["owner", "manager", "member"] }),
    row("modal", DEV, { route: { prototype: "/noor-studio/dashboard", app: "/noor-studio/dashboard" }, action: "detail-from-dashboard" }),
    popup("task-detail-menu", "detail-task-menu", DEV, '[role="menu"][aria-label="Task options"]'),
    popup("task-detail-menu", "detail-subtask-menu", DEV, '[role="menu"][aria-label="Task options"]'),
    popup("task-detail-menu", "detail-link-menu", LINKED, '[role="menu"]'),
    popup("task-detail-menu", "detail-comment-menu", DEV, '[role="menu"][aria-label="Comment options"]'),
    popup("convert-dialog", "detail-convert", DEV, '[aria-labelledby="task-convert-title"]'),
    popup("comment-editor", "detail-format-toolbar", DEV, ".zt-fbar"),
    popup("comment-editor", "detail-slash-menu", DEV, ".zt-slash"),
    popup("comment-editor", "detail-mention", DEV, '[role="listbox"][aria-label="Mention a workspace member"]'),
  ];
}

/**
 * Phase 13: Settings → Trash on the seed, × 4 roles × 3 viewports. The seed
 * holds the owner's deleted "Archived draft brief": owners and managers see
 * it, members and guests "Trash is empty". Then its two dialogs, and the
 * Undo toast after each kind of delete a role can make (comments: the
 * owner, and the manager on her own). The toast rows delete seed data, so
 * the new app's data is loaded again around each (`mutates`).
 */
function trashStates(): Capture[] {
  const settings = (state: string, extra: Partial<Capture> = {}): Capture => ({
    id: "settings-trash",
    phase: 13,
    route: { prototype: "/noor-studio/settings/trash", app: "/noor-studio/settings/trash" },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "My settings",
    regions: [CONTENT],
    ...extra,
  });
  const toast = (action: CaptureAction, path: string, extra: Partial<Capture> = {}): Capture => ({
    id: "undo-toast",
    phase: 13,
    route: { prototype: `/noor-studio${path}`, app: `/noor-studio${path}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state: action.replace("toast-", ""),
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [".zt-undo-toast"],
    action,
    mutates: true,
    ...extra,
  });
  return [
    settings("default"),
    settings("delete-forever", { roles: STAFF, action: "trash-delete-forever", regions: [CONTENT, '[role="dialog"][aria-label="Delete forever"]'] }),
    settings("delete-all", { roles: STAFF, action: "trash-delete-all", regions: [CONTENT, '[role="dialog"][aria-label="Delete all trash items"]'] }),
    toast("toast-task", `/tasks/${DEV}`),
    toast("toast-subtask", `/tasks/${DEV}`),
    toast("toast-comment", `/tasks/${DEV}`, { roles: STAFF }),
    toast("toast-link", `/tasks/${LINKED}`),
    toast("toast-note", "/notes"),
  ];
}

/**
 * Phase 14: the header search's results popover over the Dashboard, with
 * results (tasks and notes), no results, and a project note's snippet.
 * Every role can open Website, so each sees rows; the header is captured
 * with it (the field, its clear button and the highlighted row).
 */
function searchStates(): Capture[] {
  const row = (action: CaptureAction): Capture => ({
    id: "search",
    phase: 14,
    route: { prototype: "/noor-studio", app: "/noor-studio" },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state: action.replace("search-", ""),
    fixture: "seed",
    waitForText: "Your workspace",
    regions: [".zt-header", "#global-search-results"],
    action,
  });
  return [row("search-results"), row("search-empty"), row("search-note")];
}

/**
 * Phase 15: Settings → Imports / Exports and Tasky API on the seed, every
 * role. Members and guests can't open Imports / Exports, and guests can't
 * open Tasky API: both apps show Profile there (shownTab). The seed has the
 * import and export History and no tokens. Then every dialog, the Location
 * menu, the imports' "available in the full version" toast, and the token
 * shown once, listed and being revoked (these create a token: `mutates`).
 */
function integrationStates(): Capture[] {
  const NOT_GUEST: Persona[] = ["owner", "manager", "member"];
  const row = (tab: "imports" | "api", state: string, extra: Partial<Capture> = {}): Capture => ({
    id: `settings-${tab}`,
    phase: 15,
    route: { prototype: `/noor-studio/settings/${tab}`, app: `/noor-studio/settings/${tab}` },
    roles: ALL_ROLES,
    viewports: ALL_VIEWPORTS,
    state,
    fixture: "seed",
    waitForText: "My settings",
    regions: [CONTENT],
    ...extra,
  });
  const inDialog = (name: string, ...more: string[]) => [CONTENT, `[role="dialog"][aria-label="${name}"]`, ...more];
  return [
    row("imports", "default"),
    row("imports", "sources", { roles: STAFF, action: "imports-sources" }),
    row("imports", "clickup", { roles: STAFF, action: "imports-clickup", regions: inDialog("Connect your ClickUp workspace") }),
    row("imports", "spreadsheet", { roles: STAFF, action: "imports-spreadsheet", regions: inDialog("Import from a spreadsheet") }),
    row("imports", "toast", { roles: STAFF, action: "imports-toast", regions: [".zt-undo-toast"] }),
    row("imports", "export", { roles: STAFF, action: "imports-export", regions: inDialog("Export workspace data") }),
    row("imports", "export-location", { roles: STAFF, action: "imports-export-location", regions: inDialog("Export workspace data", '[role="menu"][aria-label="Choose locations"]') }),
    row("api", "default"),
    row("api", "create", { roles: NOT_GUEST, action: "api-create", regions: inDialog("Create API token") }),
    row("api", "token-shown", { roles: NOT_GUEST, action: "api-token-shown", regions: inDialog("Copy your API token"), mutates: true }),
    row("api", "list", { roles: NOT_GUEST, action: "api-token-list", mutates: true }),
    row("api", "revoke", { roles: NOT_GUEST, action: "api-revoke", regions: inDialog("Revoke token?"), mutates: true }),
  ];
}
