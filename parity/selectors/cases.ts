// Selector parity (implementation-plan §5.4): for each view, a new-app
// selector's output on the seed equals the prototype's renderVals() field.
// SELECTOR_CASES read DB rows; SNAPSHOT_CASES read a persona's real scoped
// snapshot (what the client store holds) plus the list UI state, and set the
// same state on the prototype through a patch (page, grouping, filters…).
// Each snapshot case compares one projection of both sides: the data fields
// the views render (handlers and the prototype's unused values left out).
import { selectCompanyName } from "../../lib/selectors/shell.ts";
import { DEFAULT_TASK_UI, LIST_FILTERS, selectDashboard, selectTaskList, taskUiFromPrefs, type TaskUi } from "../../lib/selectors/tasks.ts";
import { selectSprints } from "../../lib/selectors/sprints.ts";
import type { Rows } from "../../db/seed/mapping.ts";
import type { Snapshot } from "../../server/snapshot.ts";
import { TIMESHEET_CASES } from "./timeCases-timesheet.ts";
import { WORKLOAD_CASES } from "./timeCases-workload.ts";
import { TEAM_CASES } from "./timeCases-team.ts";

export type SelectorCase = {
  /** The prototype page renderVals() runs for (`state.page`). */
  view: string;
  /** Seed persona uid. */
  uid: string;
  /** renderVals() field name. */
  field: string;
  /** The new-app selector on the same data. */
  select: (rows: Rows, uid: string) => unknown;
};

export type SnapshotCase = {
  label: string;
  uid: string;
  /** The renderVals() field (and sub-fields) compared. */
  field: string;
  /** Prototype state for the route: page, projName, grouping, filters. */
  patch: (snap: Snapshot) => Record<string, unknown>;
  proto: (vals: Record<string, unknown>) => unknown;
  select: (snap: Snapshot, today: string) => unknown;
};

export const SELECTOR_CASES: SelectorCase[] = [
  {
    view: "dashboard",
    uid: "demo-omar",
    field: "coName",
    select: (rows) => selectCompanyName(rows.workspaces[0] as { settings: { company?: string } }),
  },
];

// ---------------------------------------------------------------------------
// Projections: the same keys taken from both sides.
// ---------------------------------------------------------------------------

type Spec = readonly (string | readonly [string, Spec])[];
function shape(value: unknown, spec: Spec): unknown {
  if (Array.isArray(value)) return value.map((v) => shape(v, spec));
  if (!value || typeof value !== "object") return value;
  const o = value as Record<string, unknown>;
  return Object.fromEntries(spec.map((k) => (typeof k === "string" ? [k, o[k]] : [k[0], shape(o[k[0]], k[1])])));
}

const ROW: Spec = [
  "id", "depth", "name", "nameColor", "statusColor", "statusFill", "statusLabel", "isDone", "isSub", "parentName", "hasSubs", "subBadge",
  "subsToggle", "subsOpen", "subsOpenStr", "project", "projectColor", "projectTitle", "priority", "prioColor", "due", "hasDue", "noDue",
  "dueTitle", "dueColor", "dueWeight", "avName", "avIni", "avBg", "avFg", "hasDept", "noDept", "deptLabel", "deptBg", "deptFg",
  "renaming", "notRenaming", "draft", "readOnly",
];
const GROUP: Spec = [
  "dropPatch", "canDrop", "boardKeep", "key", "label", "bg", "fg", "plain", "chip", "hasFlag", "flag", "hasAv", "avIni", "avBg", "avFg",
  "note", "hasNote", "showHead", "count", "keep", "open", "expanded", "chev", "adding", "showAdd", "patch", ["rows", ROW],
];
const LIST: Spec = [
  "searchPh", "show", "view", "isBoard", "isList", "boardDrag", "boardByStatus", "openCount", "overdueCount", "todayCount", "hasOverdue",
  "hasToday", "query", "empty", "emptyTitle", "emptyText", "groupLabel", "groupTip", "groupActive", "groupBorder", "groupFg", "groupWeight",
  "filterActive", "filterBorder", "filterFg", "filterWeight", "doneOn", "doneStr", "doneLabel", "closedBorder", "closedBg", "closedFg",
  "closedWeight", "subMode", "resetAllShow", "subsOn", "subsBg", "subsFg", ["subModes", ["id", "label", "desc", "checked"]],
  ["groups", GROUP], ["boardGroups", GROUP],
];
const PRIORITY_ROW: Spec = ["id", "name", "priority", "num", "prioColor", "due", "dueTip", "dueIso", "dueColor", "dueWeight", "statusColor", "statusFill", "statusLabel"];
const DASH_TASK: Spec = ["id", "name", "priority", "prioColor", "hasPrio", "due", "dueTip", "dueColor", "dueWeight", "nameColor", "inPrio", "prioNum", "statusColor", "statusFill", "statusLabel"];
const DASH_GROUP: Spec = ["id", "label", "color", "bg", "fg", "count", "open", "expanded", "chev", "border", ["tasks", DASH_TASK]];
// guestNothing is AppRoot's, not renderVals' (AppRoot.jsx:77-81): tests/unit/task-selectors.test.ts covers it.
const DASH: Spec = ["stats", ["priorityTasks", PRIORITY_ROW], ["groups", DASH_GROUP], "doneLabel", "showDoneStr", "doneBg", "doneFg"];

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

const PERSONAS = ["demo-omar", "demo-amina", "demo-yusuf", "demo-ibrahim"] as const;
const TASK_UI_KEYS = Object.keys(DEFAULT_TASK_UI) as (keyof TaskUi)[];

/** The new app's UI state for a prototype patch: the person's saved prefs, then the patch's task keys. */
function uiFor(snap: Snapshot, patch: Record<string, unknown>): TaskUi {
  const projectId = typeof patch.projName === "string" ? (snap.projects.find((p) => p.name === patch.projName)?.id ?? null) : null;
  const ui: TaskUi = { ...DEFAULT_TASK_UI, ...taskUiFromPrefs(snap.membership.prefs), page: String(patch.page ?? "dashboard"), projectId };
  for (const k of TASK_UI_KEYS) if (k in patch && k !== "page") (ui as Record<string, unknown>)[k] = patch[k];
  // The prototype keys a project's collapsed groups by its name; the new app by its id (R4).
  ui.mtClosed = Object.fromEntries(
    Object.entries(ui.mtClosed).map(([k, v]) => {
      const m = /^project:(.*):([^:]+)$/.exec(k);
      const id = m && snap.projects.find((p) => p.name === m[1])?.id;
      return [id ? `project:${id}:${m![2]}` : k, v];
    }),
  );
  return ui;
}

function listCase(label: string, uid: string, patch: Record<string, unknown> | ((snap: Snapshot) => Record<string, unknown>)): SnapshotCase {
  const p = typeof patch === "function" ? patch : () => patch;
  return {
    label,
    uid,
    field: "mt",
    patch: p,
    proto: (vals) => shape(vals.mt, LIST),
    select: (snap, today) => shape(selectTaskList(snap, uiFor(snap, p(snap)), today), LIST),
  };
}
function dashCase(label: string, uid: string, patch: Record<string, unknown> = {}): SnapshotCase {
  const full = { page: "dashboard", ...patch };
  return {
    label,
    uid,
    field: "dashboard",
    patch: () => full,
    proto: (vals) => shape(vals, DASH),
    select: (snap, today) => shape(selectDashboard(snap, uiFor(snap, full), today), DASH),
  };
}
const showDone = { ...LIST_FILTERS, status: { ...LIST_FILTERS.status, done: true } };

// Sprints (Phase 12): each sprint's counts and the load formulas (planned,
// capacity, available days, free time, level), in sprint and out of sprint.
const LOAD: Spec = ["uid", "name", "dept", "planned", "plannedLabel", "completed", "member", "tasks", "pct", "level", "capacity", "capLabel", "days", "totalDays", "freeMins"];
const SPRINT_ROW: Spec = ["id", "name", "status", "rangeLabel", "days", "total", "doneCount", "pct", "estLabel", "unfinished", "overCount", "canStart", "startBlocked", "limits", ["tasks", ["id", "name", "status", "done", "estLabel"]], ["load", LOAD], ["outOfSprint", ["id", "name"]], ["outLoad", LOAD]];
const STATS: Spec = ["total", "done", "out", "outDone"];
function sprintCase(uid: string): SnapshotCase {
  // A completed sprint's recorded counts are the owner's only (differences.md #70): others compare the open sprints.
  const owner = uid === "demo-omar";
  const project = (vals: unknown) => {
    const v = vals as { sprints: { isDone: boolean; stats: unknown }[]; backlog: unknown[] };
    const list = v.sprints.filter((sp) => owner || !sp.isDone);
    return { sprints: list.map((sp) => ({ ...(shape(sp, SPRINT_ROW) as object), ...(owner ? { stats: shape(sp.stats, STATS) } : {}) })), backlog: shape(v.backlog, ["id", "name"]) };
  };
  return {
    label: "sprints",
    uid,
    field: "asp",
    patch: () => ({ page: "sprints" }),
    proto: (vals) => project(vals.asp),
    // The prototype's runner passes no `daysOff` (demo/hrms.js), so neither side has any here.
    select: (snap, today) => project(selectSprints({ ...snap, sprintTime: { ...snap.sprintTime, daysOff: {} } }, today)),
  };
}

export const SNAPSHOT_CASES: SnapshotCase[] = [
  // Every page × every persona, as the seed opens it.
  ...PERSONAS.flatMap((uid) => [
    listCase("mytasks", uid, { page: "mytasks" }),
    listCase("managing", uid, { page: "managing" }),
    listCase("project Website", uid, { page: "project", projName: "Website" }),
    dashCase("dashboard", uid),
  ]),
  ...PERSONAS.filter((u) => u !== "demo-ibrahim").map((uid) => listCase("project Online Store", uid, { page: "project", projName: "Online Store" })),
  // Every grouping (owner), with completed tasks shown so every bucket fills.
  ...["status", "due", "priority", "dept", "project"].map((g) => listCase(`mytasks by ${g}`, "demo-omar", { page: "mytasks", mtGroupBy: { mytasks: g }, mtFilters: showDone })),
  ...["assignee", "due", "priority", "dept", "project"].map((g) => listCase(`managing by ${g}`, "demo-amina", { page: "managing", mtGroupBy: { managing: g } })),
  ...["assignee", "manager", "priority", "dept", "due"].map((g) => listCase(`project by ${g}`, "demo-omar", { page: "project", projName: "Website", mtGroupBy: { project: g }, pjFilters: showDone })),
  // Subtask modes, toggles and board view.
  listCase("project expanded", "demo-omar", { page: "project", projName: "Website", mtSubMode: "expanded" }),
  listCase("project separate", "demo-omar", { page: "project", projName: "Website", mtSubMode: "separate", pjFilters: showDone }),
  listCase("project collapsed, one open", "demo-omar", { page: "project", projName: "Website", mtSubOpen: { p8w4n1zr6t: true } }),
  listCase("managing expanded", "demo-amina", { page: "managing", mtSubMode: "expanded", mgFilters: showDone }),
  listCase("mytasks separate", "demo-yusuf", { page: "mytasks", mtSubMode: "separate", mtFilters: showDone }),
  listCase("project board", "demo-omar", { page: "project", projName: "Website", mtView: { project: "board" }, mtGroupBy: { project: "priority" } }),
  listCase("project collapsed group", "demo-omar", { page: "project", projName: "Website", mtClosed: { "project:Website:st-todo": true, "project:Website:st-review": true } }),
  // Filters and search.
  listCase("mytasks filtered", "demo-omar", { page: "mytasks", mtFilters: { ...LIST_FILTERS, status: { ...LIST_FILTERS.status, todo: false }, prio: { ...LIST_FILTERS.prio, Low: false }, due: "overdue" } }),
  listCase("mytasks custom range", "demo-omar", { page: "mytasks", mtFilters: { ...LIST_FILTERS, due: "custom", from: "2026-12-01", to: "2026-12-04" } }),
  listCase("mytasks search", "demo-omar", { page: "mytasks", mtQuery: "web" }),
  listCase("mytasks no match", "demo-omar", { page: "mytasks", mtQuery: "zzz" }),
  listCase("project sprint filter", "demo-omar", { page: "project", projName: "Website", pjFilters: { ...LIST_FILTERS, sprint: "s2m4t7xc9b" } }),
  listCase("project backlog filter", "demo-omar", { page: "project", projName: "Website", pjFilters: { ...LIST_FILTERS, sprint: "backlog" } }),
  // Dashboard: completed shown, filters, closed groups.
  dashCase("dashboard done shown", "demo-omar", { showDone: true }),
  dashCase("dashboard filtered", "demo-amina", { filters: { status: { todo: true, progress: false, review: true, blocked: true }, due: "today", from: "", to: "", prio: { Urgent: true, High: true, Medium: true, Normal: true, Low: true } } }),
  ...PERSONAS.map(sprintCase),
  dashCase("dashboard groups", "demo-yusuf", { openGroups: { todo: false, progress: true, review: true, blocked: false, done: true }, showDone: true }),
  // Time views (Phase 11): Timesheet, Workload and the week picker, the Team page and the Time report.
  ...TIMESHEET_CASES,
  ...WORKLOAD_CASES,
  ...TEAM_CASES,
];
