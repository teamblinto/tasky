// Selectors for the task screens: My Tasks, Managed by Me and the project
// task list / board (one view-model, `v.mt` = `tn`, TaskyModelBase.js
// TMB:4714-5770), and the Dashboard (stats, Priority List `SS`, My Tasks
// card `qp`; TMB:774-1110, 1906-2000, lib/tasks.js taskStatsFor). They read
// the client store (the scoped snapshot plus the list UI state) and return
// the same values renderVals() does for the same data; the views add the
// handlers. Pure: no DOM, no store.
import { dateOrder, formatDate, formatTime, type DateFormatPrefs } from "../dateFormat.ts";
import { DEFAULT_STATUSES, effectiveStatuses, normalizeStatusList, type Status, type Task } from "../tasks.ts";
import type { Snapshot } from "../../server/snapshot.ts";
import { personalOf } from "../settings.ts";
import { PRIORITY_COLORS, TEAM_COLORS } from "../../ui/palette.ts";
import type { StageMode } from "../workflow.ts";

export type ListPage = "mytasks" | "managing" | "project";

export type FilterState = {
  status: Record<string, boolean>;
  due: string;
  from: string;
  to: string;
  prio: Record<string, boolean>;
  proj?: Record<string, boolean>;
  dept?: Record<string, boolean>;
  asg?: Record<string, boolean>;
  sprint?: string;
};

/** The task screens' UI state (the prototype's per-account keys, mockData.js:222-280). */
export type TaskUi = {
  page: string;
  projectId: string | null;
  mtGroupBy: Partial<Record<ListPage, string>>;
  mtView: Partial<Record<ListPage, "list" | "board" | "workflow">>;
  mtSubMode: string;
  mtSubOpen: Record<string, boolean>;
  mtClosed: Record<string, boolean>;
  mtFilters: FilterState | null;
  mgFilters: FilterState | null;
  pjFilters: FilterState | null;
  /** The Dashboard My Tasks card's filters. */
  filters: FilterState;
  showDone: boolean;
  openGroups: Record<string, boolean>;
  mtQuery: string;
  mtNew: string[];
  /** The group key an inline add is open in (project pages). */
  mtAdd: string | null;
  renameId: string | null;
  renameDraft: string | null;
};

/** Default list filters (`Ll`, TMB:2018). */
export const LIST_FILTERS: FilterState = {
  status: { blocked: true, todo: true, progress: true, review: true, done: false },
  due: "any",
  from: "",
  to: "",
  prio: { Urgent: true, High: true, Medium: true, Normal: true, Low: true },
  proj: {},
  dept: {},
  asg: {},
};
/** Default Dashboard filters (`qS`, TMB:2000). */
export const DASH_FILTERS: FilterState = {
  status: { todo: true, progress: true, review: true, blocked: true },
  due: "any",
  from: "",
  to: "",
  prio: { Urgent: true, High: true, Medium: true, Normal: true, Low: true },
};

export const DEFAULT_TASK_UI: TaskUi = {
  page: "dashboard",
  projectId: null,
  mtGroupBy: {},
  mtView: {},
  mtSubMode: "collapsed",
  mtSubOpen: {},
  mtClosed: {},
  mtFilters: null,
  mgFilters: null,
  pjFilters: null,
  filters: DASH_FILTERS,
  showDone: false,
  openGroups: { todo: true, progress: true, review: false, blocked: false, done: true },
  mtQuery: "",
  mtNew: [],
  mtAdd: null,
  renameId: null,
  renameDraft: null,
};

/** The task UI keys a person's saved prefs hold (memberships.prefs), over the defaults. */
export function taskUiFromPrefs(prefs: unknown): Omit<TaskUi, "page" | "projectId"> {
  const p = (prefs ?? {}) as Partial<Record<keyof TaskUi, unknown>>;
  const obj = <T>(v: unknown, d: T): T => (v && typeof v === "object" && !Array.isArray(v) ? (v as T) : d);
  return {
    mtGroupBy: obj(p.mtGroupBy, {}),
    mtView: obj(p.mtView, {}),
    mtSubMode: typeof p.mtSubMode === "string" ? p.mtSubMode : "collapsed",
    mtSubOpen: obj(p.mtSubOpen, {}),
    mtClosed: obj(p.mtClosed, {}),
    mtFilters: obj<FilterState | null>(p.mtFilters, null),
    mgFilters: obj<FilterState | null>(p.mgFilters, null),
    pjFilters: obj<FilterState | null>(p.pjFilters, null),
    filters: obj(p.filters, DASH_FILTERS),
    showDone: p.showDone === true,
    openGroups: obj(p.openGroups, DEFAULT_TASK_UI.openGroups),
    mtQuery: typeof p.mtQuery === "string" ? p.mtQuery : "",
    mtNew: Array.isArray(p.mtNew) ? (p.mtNew as string[]) : [],
    mtAdd: null,
    renameId: null,
    renameDraft: null,
  };
}

// ---------------------------------------------------------------------------
// Shared lookups (TMB:165-470, 2645-2672, 3055-3215)
// ---------------------------------------------------------------------------

/** Status chip colours of the built-ins (`so`/`GS`, TMB:1818-1849). */
const BUILTIN_CHIPS: Record<string, { bg: string; fg: string }> = {
  todo: { bg: "#F3F4F6", fg: "#374151" },
  progress: { bg: "#E6F4FF", fg: "#0060AD" },
  review: { bg: "#FEF3C7", fg: "#92400E" },
  blocked: { bg: "#FEE2E2", fg: "#B91C1C" },
  done: { bg: "#DCFCE7", fg: "#166534" },
};
/** Status circles: [stroke, fill] (`Xi`, TMB:3109). */
const CIRCLES: Record<string, [string, string]> = {
  todo: ["#9CA3AF", "transparent"],
  progress: ["#0091FF", "transparent"],
  review: ["#F59E0B", "transparent"],
  blocked: ["#DC2626", "transparent"],
  done: ["#16A34A", "#16A34A"],
};
/** Department chips: [background, text, accent] (`Tt`, TMB:3156). */
const DEPT_BASE: Record<string, readonly [string, string, string]> = {
  Design: ["#F3E8FF", "#6B21A8", "#A855F7"],
  Development: ["#E6F4FF", "#0060AD", "#0091FF"],
  SEO: ["#DCFCE7", "#166534", "#22C55E"],
  Content: ["#FEF3C7", "#92400E", "#F59E0B"],
  Marketing: ["#FCE7F3", "#9D174D", "#EC4899"],
  Management: ["#F3F4F6", "#374151", "#6B7280"],
  x: ["#F3F4F6", "#374151", "#6B7280"],
};

export type StatusChip = { id: string; label: string; color: string; bg: string; fg: string };
/** A status as the task screens group and filter by it: `ids` are the statuses it stands for. */
export type StatusGroup = StatusChip & { ids: string[] };
export type Person = [name: string, initials: string, bg: string, fg: string];
const FORMER: Person = ["Former member", "?", "#F3F4F6", "#6B7280"];

/** A dept colour: a hex is tinted (`tE`); a team colour name is looked up (`hs`). */
export function deptColors(color: string): readonly [string, string, string] {
  if (/^#[0-9a-f]{6}$/i.test(color || "")) {
    const s = parseInt(color.slice(1), 16);
    const rgb = [(s >> 16) & 255, (s >> 8) & 255, s & 255];
    const mix = (to: number, k: number) => "#" + rgb.map((c) => ("0" + Math.round(c + (to - c) * k).toString(16)).slice(-2)).join("");
    return [mix(255, 0.86), mix(0, 0.55), color];
  }
  return (TEAM_COLORS as Record<string, readonly [string, string, string]>)[color] ?? DEPT_BASE.x;
}

export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .map((s) => s[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

/** What every task screen reads, computed once per snapshot. */
export type TaskContext = {
  me: string;
  today: string;
  prefs: DateFormatPrefs;
  tasks: Record<string, Task>;
  people: Record<string, Person>;
  person: (uid: string) => Person;
  depts: Record<string, readonly [string, string, string]>;
  deptNames: string[];
  /** Project names in sidebar order, and each one's space name (`P`, `Wa`). */
  projectNames: string[];
  spaceOfProject: Record<string, string>;
  projectName: (id: string) => string;
  /** A status list (`getStatusList`) for a project, or for all projects. */
  statusList: (projectId?: string) => StatusChip[];
  /** Status label by id (`wa`) and circle colours (`Xi`) for the page's list. */
  circles: (list: StatusChip[]) => Record<string, [string, string]>;
  kids: (id: string) => string[];
  /** The date label (`M`): "Today", "Tomorrow" or the short date. */
  dateLabel: (iso: string) => string;
  timeLabel: (hhmm: string) => string;
};

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The places in sidebar order: spaces by position, each space's projects by position. */
function orderedProjects(s: Snapshot) {
  const spaces = [...s.spaces].sort((a, b) => a.position - b.position);
  return spaces.flatMap((sp) => s.projects.filter((p) => p.spaceId === sp.id).sort((a, b) => a.position - b.position).map((p) => ({ project: p, space: sp })));
}

function chipOf(st: Status): StatusChip {
  const builtin = DEFAULT_STATUSES.some((d) => d.id === st.id && d.color === st.color) ? BUILTIN_CHIPS[st.id] : undefined;
  return { id: st.id, label: st.name, color: st.color, bg: builtin ? builtin.bg : st.color + "20", fg: builtin ? builtin.fg : st.color };
}

export function taskContext(s: Snapshot, today: string): TaskContext {
  const me = s.me.id;
  const tasks = s.tasks;
  const people: Record<string, Person> = {};
  for (const p of s.people) {
    const name = p.name || p.email || "";
    people[p.id] = [name, initialsOf(name), p.image ? `url(${p.image}) center / cover no-repeat #E6F4FF` : "#E6F4FF", p.image ? "transparent" : "#0060AD"];
  }
  if (!people[me]) people[me] = [s.me.name || "You", "U", "#E6F4FF", "#0060AD"];
  const person = (uid: string) => people[uid] ?? FORMER;
  const depts: Record<string, readonly [string, string, string]> = { ...DEPT_BASE };
  for (const d of s.settings.depts) depts[d.name] = deptColors(d.color);
  const ordered = orderedProjects(s);
  const projectNames = ordered.map((x) => x.project.name);
  const spaceOfProject = Object.fromEntries(ordered.map((x) => [x.project.name, x.space.name]));
  const nameOf = new Map(s.projects.map((p) => [p.id, p.name]));
  const folders = new Map(s.folders.map((f) => [f.id, f]));
  const listOf = (p: Snapshot["projects"][number]) => {
    const folder = p.folderId ? folders.get(p.folderId) : undefined;
    return effectiveStatuses({
      workspace: s.workspace.statuses,
      space: s.spaces.find((x) => x.id === p.spaceId)?.statuses,
      folder: folder && folder.spaceId === p.spaceId ? folder.statuses : undefined,
      project: p.statuses,
    });
  };
  const withTaskExtras = (list: Status[], projectId?: string) => {
    const byId = new Map(list.map((x) => [x.id, x]));
    for (const t of Object.values(tasks)) {
      if (!t.status || (projectId !== undefined && t.projectId !== projectId) || byId.has(t.status)) continue;
      byId.set(t.status, DEFAULT_STATUSES.find((d) => d.id === t.status) ?? { id: t.status, name: "Previous status", color: "#9CA3AF" });
    }
    return normalizeStatusList([...byId.values()]);
  };
  const cache = new Map<string, StatusChip[]>();
  const statusList = (projectId?: string) => {
    const key = projectId ?? "*";
    if (!cache.has(key)) {
      let list: Status[];
      if (projectId !== undefined) {
        const p = s.projects.find((x) => x.id === projectId);
        list = withTaskExtras(p ? listOf(p) : (s.workspace.statuses ?? DEFAULT_STATUSES), projectId);
      } else {
        const merged = new Map<string, Status>();
        for (const st of [s.workspace.statuses ?? DEFAULT_STATUSES, ...ordered.map((x) => listOf(x.project))].flat()) if (!merged.has(st.id)) merged.set(st.id, st);
        list = withTaskExtras([...merged.values()]);
      }
      cache.set(key, list.map(chipOf));
    }
    return cache.get(key)!;
  };
  const circles = (list: StatusChip[]) => {
    const out = { ...CIRCLES };
    for (const o of list) {
      if (!out[o.id] || !DEFAULT_STATUSES.some((d) => d.id === o.id && d.color === o.color)) out[o.id] = [o.color, o.id === "done" ? o.color : "transparent"];
    }
    return out;
  };
  const kidsMap = new Map<string, string[]>();
  for (const [id, t] of Object.entries(tasks)) if (t.parent) kidsMap.set(t.parent, [...(kidsMap.get(t.parent) ?? []), id]);
  const prefs: DateFormatPrefs = personalOf(s.membership.profile);
  const dateLabel = (iso: string) => {
    if (!iso) return "No date";
    if (iso === today) return "Today";
    if (iso === addDays(today, 1)) return "Tomorrow";
    return formatDate(iso, prefs, { today });
  };
  return {
    me,
    today,
    prefs,
    tasks,
    people,
    person,
    depts,
    deptNames: s.settings.depts.map((d) => d.name).filter((n) => (n || "").trim()),
    projectNames,
    spaceOfProject,
    projectName: (id) => nameOf.get(id) ?? "",
    statusList,
    circles,
    kids: (id) => kidsMap.get(id) ?? [],
    dateLabel,
    timeLabel: (hhmm) => formatTime(hhmm, prefs),
  };
}

/**
 * The statuses a page groups and filters by. A project's are its own; the
 * other pages mix projects, so statuses with the same name are one (the
 * first one's id and colour). Complete stays apart: it has its own switch.
 */
export function statusGroups(c: Pick<TaskContext, "statusList">, projectId?: string): StatusGroup[] {
  const list = c.statusList(projectId);
  if (projectId !== undefined) return list.map((x) => ({ ...x, ids: [x.id] }));
  const byName = new Map<string, StatusGroup>();
  for (const x of list) {
    const key = x.id === "done" ? "done" : `name:${x.label.trim().toLowerCase()}`;
    const same = byName.get(key);
    if (same) same.ids.push(x.id);
    else byName.set(key, { ...x, ids: [x.id] });
  }
  return [...byName.values()];
}

const mine = (c: TaskContext, t: Task | undefined) => !!t && (t.assignee || c.me) === c.me;
const managed = (c: TaskContext, t: Task | undefined) => !!t && t.pm === c.me && !!t.assignee && t.assignee !== c.me;

/** compareByDue (lib/tasks.js:6): date + time; no due date last. */
export function compareByDue(a: Pick<Task, "due" | "time">, b: Pick<Task, "due" | "time">): number {
  const x = a.due ? a.due + (a.time || "") : "9999";
  const y = b.due ? b.due + (b.time || "") : "9999";
  return x < y ? -1 : x > y ? 1 : 0;
}
const PRIO_RANK: Record<string, number> = { Urgent: 0, High: 1, Medium: 2, Normal: 3, Low: 4 };
const byPriority = (a: Task, b: Task) => (PRIO_RANK[a.priority] ?? 2) - (PRIO_RANK[b.priority] ?? 2);

/** The due-date filter (`Sb`, TMB:1882-1905). */
export function dueFilterPasses(f: FilterState, t: Pick<Task, "due" | "status">, today: string): boolean {
  const due = f.due || "any";
  if (due === "any") return true;
  if (due === "none") return !t.due;
  if (!t.due) return false;
  if (due === "overdue") return t.due < today && t.status !== "done";
  if (due === "today") return t.due === today;
  if (due === "week") return t.due >= today && t.due <= addDays(today, 5);
  if (due === "custom" && f.from) return f.to && f.to !== f.from ? t.due >= f.from && t.due <= f.to : t.due === f.from;
  return true;
}

/** Whether a filter differs from its defaults (`Lr`, TMB:2054-2065). */
export function filterActive(f: FilterState, list: boolean, projectPage: boolean): boolean {
  const base = list ? LIST_FILTERS : DASH_FILTERS;
  return (
    (f.due || "any") !== "any" ||
    Object.keys(base.status).some((k) => !(list && k === "done") && (f.status[k] !== false) !== base.status[k]) ||
    Object.keys(f.prio).some((k) => f.prio[k] === false) ||
    (projectPage && !!f.sprint)
  );
}

/** nestTaskSelection (links.js:108): subtasks under their parent when both are selected, in the same project. */
export function nestTaskSelection(tasks: Record<string, Task>, ids: string[]): { id: string; rootId: string; depth: number }[] {
  const list = [...new Set(ids)].filter((d) => tasks[d]);
  const sel = new Set(list);
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const d of list) {
    const t = tasks[d];
    const p = tasks[t.parent];
    if (sel.has(t.parent) && t.parent !== d && p.projectId === t.projectId) children.set(t.parent, [...(children.get(t.parent) ?? []), d]);
    else roots.push(d);
  }
  const out: { id: string; rootId: string; depth: number }[] = [];
  const seen = new Set<string>();
  for (const d of [...roots, ...list]) {
    const stack = [{ id: d, rootId: d, depth: 0 }];
    while (stack.length) {
      const g = stack.pop()!;
      if (seen.has(g.id)) continue;
      seen.add(g.id);
      out.push(g);
      const kids = children.get(g.id) ?? [];
      for (let m = kids.length - 1; m >= 0; m--) stack.push({ id: kids[m], rootId: d, depth: g.depth + 1 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Task lists (`tn`)
// ---------------------------------------------------------------------------

export type TaskRowVals = {
  id: string;
  depth: number;
  name: string;
  nameColor: string;
  statusColor: string;
  statusFill: string;
  statusLabel: string;
  isDone: boolean;
  isSub: boolean;
  parentName: string;
  hasSubs: boolean;
  subBadge: string;
  subsToggle: boolean;
  subsOpen: boolean;
  subsOpenStr: string;
  project: string;
  projectColor: string;
  projectTitle: string;
  priority: string;
  prioColor: string;
  due: string;
  hasDue: boolean;
  noDue: boolean;
  dueTitle: string;
  dueColor: string;
  dueWeight: number;
  avName: string;
  avIni: string;
  avBg: string;
  avFg: string;
  hasDept: boolean;
  noDept: boolean;
  deptLabel: string;
  deptBg: string;
  deptFg: string;
  renaming: boolean;
  notRenaming: boolean;
  draft: string;
  readOnly: boolean;
};

export type TaskGroupVals = {
  /** Grouped by status: the statuses in this group. */
  statusIds: string[];
  dropPatch: Partial<Task> | null;
  canDrop: boolean;
  boardKeep: boolean;
  key: string;
  label: string;
  bg: string | undefined;
  fg: string | undefined;
  plain: boolean;
  chip: boolean;
  hasFlag: boolean;
  flag: string;
  hasAv: boolean;
  avIni: string;
  avBg: string;
  avFg: string;
  note: string;
  hasNote: boolean;
  showHead: boolean;
  count: number;
  keep: boolean;
  open: boolean;
  expanded: string;
  chev: string;
  rows: TaskRowVals[];
  adding: boolean;
  showAdd: boolean;
  patch: Partial<Task> | null;
  /** Workflow view: the column's stage mode; "" elsewhere. */
  modeLabel: string;
};

export type GroupOption = { id: string; label: string; short: string };

export type TaskListVals = {
  page: ListPage;
  pageKey: ListPage;
  searchPh: string;
  show: boolean;
  groups: TaskGroupVals[];
  boardGroups: TaskGroupVals[];
  view: "list" | "board" | "workflow";
  /** Columns show (Board and Workflow views). */
  isBoard: boolean;
  isList: boolean;
  /** Workflow view of a project without a workflow, for someone who can set one up. */
  workflowSetup: boolean;
  boardDrag: boolean;
  boardByStatus: boolean;
  openCount: number;
  overdueCount: number;
  todayCount: number;
  hasOverdue: boolean;
  hasToday: boolean;
  query: string;
  empty: boolean;
  emptyTitle: string;
  emptyText: string;
  groupBy: string;
  groupOptions: GroupOption[];
  groupLabel: string;
  groupTip: string;
  groupActive: boolean;
  groupBorder: string;
  groupFg: string;
  groupWeight: number;
  filters: FilterState;
  filterActive: boolean;
  filterBorder: string;
  filterFg: string;
  filterWeight: number;
  doneOn: boolean;
  doneStr: string;
  doneLabel: string;
  closedBorder: string;
  closedBg: string;
  closedFg: string;
  closedWeight: number;
  subMode: string;
  resetAllShow: boolean;
  subsOn: boolean;
  subsBg: string;
  subsFg: string;
  subModes: { id: string; label: string; desc: string; checked: boolean }[];
  /** The page's status list (the filter's statuses). */
  statuses: StatusGroup[];
  /** The `statuses` ids offered as filter chips: on My Tasks and Managed by Me, the ones its tasks are in. */
  usedStatuses: string[];
};

const GROUP_OPTS: [string, string, string][] = [
  ["status", "Status", "Status"],
  ["due", "Due date", "Due date"],
  ["priority", "Priority", "Priority"],
  ["assignee", "Assignee", "Assignee"],
  ["manager", "Manager", "Manager"],
  ["dept", "Department", "Department"],
  ["project", "Project", "Project"],
];

export const SUB_MODES: [string, string, string][] = [
  ["collapsed", "Collapsed", "Open a task's subtasks from its badge"],
  ["expanded", "Expanded", "Show subtasks under their task"],
  ["separate", "Separate", "List subtasks as their own rows"],
];

/** The page a list shows, or null when the current page has no task list. */
export function listPageOf(ui: Pick<TaskUi, "page">): ListPage | null {
  return ui.page === "mytasks" || ui.page === "managing" || ui.page === "project" ? ui.page : null;
}

const MODE_LABELS: Record<StageMode, string> = { ai: "AI", manual: "Manual", off_path: "Off path" };

/**
 * A project page's Workflow view: whether its workflow is on, whether this
 * person can set one up (they can edit the statuses), and so whether the view
 * is offered.
 */
export function workflowAccess(s: Snapshot, projectId: string) {
  const project = s.projects.find((x) => x.id === projectId);
  const on = !!project?.workflow?.enabled;
  const canSetUp = !!project && !on && (s.membership.role === "owner" || s.membership.role === "manager");
  return { on, canSetUp, offered: on || canSetUp };
}

/** The view a project page shows: a workflow view that isn't offered shows the Board; the stored choice stays. */
export function projectView(stored: string | undefined, access: { offered: boolean }): "list" | "board" | "workflow" {
  if (stored === "workflow") return access.offered ? "workflow" : "board";
  return stored === "board" ? "board" : "list";
}

/** The filter object a list page reads. */
export function listFilters(ui: TaskUi, page: ListPage): FilterState {
  return (page === "project" ? ui.pjFilters : page === "managing" ? ui.mgFilters : ui.mtFilters) ?? LIST_FILTERS;
}

/** The collapsed-state key of a group (draftScopeKey, links.js:301). */
export const groupScopeKey = (ui: Pick<TaskUi, "page" | "projectId">, key: string) => `${ui.page === "project" ? `project:${ui.projectId ?? ""}` : ui.page}:${key}`;

type Grouping = { key: string; label: string; bg?: string; fg?: string; plain?: boolean; flag?: string; av?: Person | null; note?: string; test: (t: Task) => boolean; patch: Partial<Task> | null; statusIds?: string[]; keepEmpty: boolean; hideHead?: boolean };

export function selectTaskList(s: Snapshot, ui: TaskUi, today: string, ctx = taskContext(s, today), opts: { readOnly?: (t: Task) => boolean } = {}): TaskListVals | null {
  const page = listPageOf(ui);
  if (!page) return null;
  const c = ctx;
  const Q = c.tasks;
  const projectId = page === "project" ? (ui.projectId ?? "") : null;
  const managing = page === "managing";
  const statuses = c.statusList(page === "project" ? projectId! : undefined);
  const groupedStatuses = statusGroups(c, page === "project" ? projectId! : undefined);
  const statusById = Object.fromEntries(statuses.map((x) => [x.id, x]));
  const circles = c.circles(statuses);

  // Workflow is a project page's view only.
  const access = page === "project" ? workflowAccess(s, projectId!) : null;
  const view = access ? projectView(ui.mtView[page], access) : ui.mtView[page] === "board" ? "board" : "list";
  const columns = view === "workflow";
  const workflowSetup = columns && !!access?.canSetUp;
  const stages = columns ? s.projects.find((x) => x.id === projectId)?.workflow?.stages : undefined;

  let groupBy = columns ? "status" : ui.mtGroupBy[page] || "status";
  const options = GROUP_OPTS.filter(([id]) => !((id === "assignee" && page === "mytasks") || (id === "manager" && page === "managing") || (id === "project" && page === "project")));
  let current = options.find((o) => o[0] === groupBy);
  if (!current) {
    groupBy = "status";
    current = options[0];
  }
  const subMode = ["collapsed", "expanded", "separate"].includes(ui.mtSubMode) ? ui.mtSubMode : "collapsed";
  const subIsOpen = (id: string) => (subMode === "expanded" ? ui.mtSubOpen[id] !== false : ui.mtSubOpen[id] === true);
  const query = (ui.mtQuery || "").trim().toLowerCase();
  const closed = ui.mtClosed || {};

  // The page's tasks (TMB:4790-4803).
  const pageIds = Object.keys(Q).filter((id) => {
    const t = Q[id];
    if (page === "project") return t.projectId === projectId;
    return managing ? managed(c, t) : mine(c, t);
  });
  const f = listFilters(ui, page);
  const statusOn = (id: string) => (f.status[id] === undefined ? LIST_FILTERS.status[id] !== false : f.status[id] !== false);
  const fresh = ui.mtNew || [];
  const sprintIds = page === "project" && f.sprint ? new Set(s.sprints.map((x) => x.id)) : null;
  const sprintPasses = (t: Task) => {
    if (!sprintIds) return true;
    const inSprint = !!t.sprintId && sprintIds.has(t.sprintId);
    return f.sprint === "backlog" ? !inSprint : t.sprintId === f.sprint;
  };
  const passes = (id: string) => {
    const t = Q[id];
    if (fresh.includes(id)) return true;
    return statusOn(t.status) && f.prio[t.priority] !== false && dueFilterPasses(f, t, c.today) && sprintPasses(t) && (!query || (t.name || "").toLowerCase().includes(query));
  };
  const compare = (a: string, b: string) => compareByDue(Q[a], Q[b]) || byPriority(Q[a], Q[b]);
  const listed = pageIds.filter(passes).sort(compare);

  let groupings: Grouping[];
  if (groupBy === "status") {
    groupings = groupedStatuses
      // The Workflow view shows every stage, whatever the filter hides.
      .filter((o) => columns || o.ids.some(statusOn))
      .map((o) => ({ key: "st-" + o.id, label: o.label, bg: o.bg, fg: o.fg, test: (t) => o.ids.includes(t.status), patch: { status: o.id }, statusIds: o.ids, keepEmpty: columns || (page === "project" && o.id !== "done") }));
  } else if (groupBy === "due") {
    const bucket = (t: Task) => (t.status === "done" ? "done" : !t.due ? "none" : t.due < c.today ? "overdue" : t.due === c.today ? "today" : "upcoming");
    groupings = (
      [
        ["overdue", "Overdue", "#B91C1C"],
        ["today", "Today", "#111827"],
        ["upcoming", "Upcoming", "#111827"],
        ["none", "No due date", "#6B7280"],
        ["done", "Complete", "#166534"],
      ] as const
    ).map(([k, label, fg]) => ({ key: "due-" + k, label, fg, plain: true, test: (t) => bucket(t) === k, patch: null, keepEmpty: false }));
  } else if (groupBy === "priority") {
    groupings = ["Urgent", "High", "Medium", "Normal", "Low", ""].map((p) => ({
      key: "pri-" + (p || "none"),
      label: p || "No priority",
      fg: p ? "#111827" : "#6B7280",
      plain: true,
      flag: p ? PRIORITY_COLORS[p as keyof typeof PRIORITY_COLORS] : "",
      test: (t) => (PRIORITY_COLORS[t.priority as keyof typeof PRIORITY_COLORS] ? t.priority : "") === p,
      patch: null,
      keepEmpty: false,
    }));
  } else if (groupBy === "assignee" || groupBy === "manager") {
    const field = groupBy === "assignee" ? "assignee" : "pm";
    const people: string[] = [];
    for (const id of listed) if (!people.includes(Q[id][field] || "")) people.push(Q[id][field] || "");
    people.sort((a, b) => {
      if (!a !== !b) return a ? -1 : 1;
      if (a === c.me || b === c.me) return a === c.me ? -1 : 1;
      return (c.people[a]?.[0] ?? "").localeCompare(c.people[b]?.[0] ?? "");
    });
    groupings = people.map((uid) => {
      const av = uid ? c.person(uid) : null;
      return {
        key: (groupBy === "assignee" ? "asg-" : "mgr-") + (uid || "none"),
        label: av ? av[0] : groupBy === "assignee" ? "Unassigned" : "No manager",
        fg: av ? "#111827" : "#6B7280",
        plain: true,
        av,
        test: (t) => (t[field] || "") === uid,
        patch: null,
        keepEmpty: false,
      };
    });
  } else if (groupBy === "dept") {
    const depts = [...c.deptNames];
    for (const id of listed) if (Q[id].dept && !depts.includes(Q[id].dept)) depts.push(Q[id].dept);
    groupings = [...depts, ""].map((d) => ({
      key: "dep-" + (d || "none"),
      label: d || "No department",
      bg: d ? (c.depts[d] ?? c.depts.x)[0] : "#F3F4F6",
      fg: d ? (c.depts[d] ?? c.depts.x)[1] : "#6B7280",
      test: (t) => (t.dept || "") === d,
      patch: null,
      keepEmpty: false,
    }));
  } else {
    const names = [...c.projectNames];
    for (const id of listed) {
      const n = c.projectName(Q[id].projectId);
      if (n && !names.includes(n)) names.push(n);
    }
    groupings = [...names, ""].map((n) => ({
      key: "proj-" + (n || "none"),
      label: n || "No project",
      note: n ? c.spaceOfProject[n] : "",
      bg: "#F3F4F6",
      fg: n ? "#374151" : "#6B7280",
      test: (t) => (c.projectName(t.projectId) || "") === n,
      patch: null,
      keepEmpty: false,
    }));
  }

  // Managed by Me: a listed task's subtasks show under it whoever they belong to (TMB:5189-5223).
  const top = new Set(listed);
  let nestIds = listed;
  if (page === "managing" && subMode !== "separate") {
    const seen = new Set(listed);
    const extra: string[] = [];
    for (let i = 0; i < listed.length + extra.length; i++) {
      const pid = i < listed.length ? listed[i] : extra[i - listed.length];
      for (const k of c.kids(pid)) {
        if (!seen.has(k) && passes(k)) {
          seen.add(k);
          extra.push(k);
        }
      }
    }
    if (extra.length) nestIds = [...listed, ...extra].sort(compare);
  }
  const nest = subMode === "separate" ? [] : nestTaskSelection(Q, nestIds);
  const hasKids = new Set<string>();
  for (const o of nest) if (o.depth && top.has(o.rootId)) hasKids.add(Q[o.id].parent);
  const shown =
    subMode === "separate"
      ? listed.map((id) => ({ id, rootId: id, depth: 0 }))
      : nest.filter((o) => {
          if (!o.depth) return top.has(o.id);
          if (!top.has(o.rootId)) return false;
          for (let p = Q[o.id].parent; p && Q[p]; p = Q[p].parent) {
            if (!subIsOpen(p)) return false;
            if (p === o.rootId) break;
          }
          return true;
        });

  const row = (id: string, depth: number): TaskRowVals => {
    const t = Q[id];
    const circle = circles[t.status] ?? circles.todo;
    const done = t.status === "done";
    const late = !done && !!t.due && t.due < c.today;
    const kids = c.kids(id).filter((k) => page !== "mytasks" || mine(c, Q[k]));
    const av = c.people[t.assignee || c.me] ?? c.people[c.me];
    const project = c.projectName(t.projectId);
    const dept = c.depts[t.dept] ?? c.depts.x;
    const open = hasKids.has(id) && subIsOpen(id);
    return {
      id,
      depth,
      name: t.name,
      nameColor: done ? "#9CA3AF" : "#111827",
      statusColor: circle[0],
      statusFill: circle[1],
      statusLabel: statusById[t.status]?.label ?? "",
      isDone: done,
      isSub: !!t.parent && !!Q[t.parent],
      parentName: t.parent && Q[t.parent] ? Q[t.parent].name : "",
      hasSubs: kids.length > 0,
      subBadge: `${kids.filter((k) => Q[k].status === "done").length}/${kids.length}`,
      subsToggle: hasKids.has(id),
      subsOpen: open,
      subsOpenStr: open ? "true" : "false",
      project: project || "No project",
      projectColor: project ? "#374151" : "#9CA3AF",
      projectTitle: project ? `${c.spaceOfProject[project] || ""} › ${project}` : "No project",
      priority: t.priority,
      prioColor: PRIORITY_COLORS[t.priority as keyof typeof PRIORITY_COLORS],
      due: t.due ? c.dateLabel(t.due) + (t.time ? ", " + c.timeLabel(t.time) : "") : "",
      hasDue: !!t.due,
      noDue: !t.due,
      dueTitle: t.due ? "Change due date" : "Add due date",
      dueColor: late ? "#B91C1C" : done ? "#9CA3AF" : "#374151",
      dueWeight: late ? 600 : 400,
      avName: av[0],
      avIni: av[1],
      avBg: av[2],
      avFg: av[3],
      hasDept: !!t.dept,
      noDept: !t.dept,
      deptLabel: t.dept || "Empty",
      deptBg: dept[0],
      deptFg: dept[1],
      renaming: ui.renameId === id,
      notRenaming: ui.renameId !== id,
      draft: ui.renameDraft ?? t.name,
      readOnly: opts.readOnly ? opts.readOnly(t) : false,
    };
  };

  const dropPatch = (o: Grouping): Partial<Task> | null => {
    if (groupBy === "status") return o.patch;
    if (groupBy === "priority") return o.flag ? { priority: o.label } : null;
    if (groupBy === "assignee") {
      const uid = o.key.slice(4);
      return o.key !== "asg-none" && c.people[uid] ? { assignee: uid } : null;
    }
    if (groupBy === "dept") return { dept: o.key === "dep-none" ? "" : o.label };
    return null;
  };
  const all: TaskGroupVals[] = groupings.map((o) => {
    const inGroup = shown.filter((x) => o.test(Q[x.rootId]));
    const scope = groupScopeKey(ui, o.key);
    const open = !!o.hideHead || !closed[scope];
    const adding = page === "project" && ui.mtAdd === o.key;
    const dp = dropPatch(o);
    return {
      statusIds: o.statusIds ?? [],
      dropPatch: dp,
      canDrop: !!dp,
      boardKeep: (groupBy === "priority" && !!o.flag) || groupBy === "dept",
      key: o.key,
      label: o.label,
      bg: o.bg,
      fg: o.fg,
      plain: !!o.plain,
      chip: !o.plain,
      hasFlag: !!o.flag,
      flag: o.flag || "",
      hasAv: !!o.av,
      avIni: o.av ? o.av[1] : "",
      avBg: o.av ? o.av[2] : "",
      avFg: o.av ? o.av[3] : "",
      note: o.note || "",
      hasNote: !!o.note,
      showHead: !o.hideHead,
      count: inGroup.filter((x) => !x.depth).length,
      keep: o.keepEmpty || adding || inGroup.length > 0,
      open,
      expanded: open ? "true" : "false",
      chev: open ? "rotate(0deg)" : "rotate(-90deg)",
      rows: inGroup.map((x) => row(x.id, x.depth)),
      adding,
      showAdd: page === "project" && !!o.patch && !adding,
      patch: o.patch,
      modeLabel: columns && !workflowSetup ? MODE_LABELS[stages?.[o.statusIds![0]] ?? "manual"] : "",
    };
  });
  const groups = all.filter((g) => g.keep);
  const groupActive = groupBy !== "status";
  const active = filterActive(f, true, page === "project");
  const doneOn = statusOn("done");
  const open = pageIds.filter((id) => Q[id].status !== "done");
  return {
    page,
    pageKey: page,
    searchPh: managing ? "Search tasks I manage" : page === "project" ? "Search tasks" : "Search my tasks",
    show: true,
    groups,
    boardGroups: all.filter((g) => g.keep || g.boardKeep),
    view,
    isBoard: view !== "list" && !workflowSetup,
    isList: view === "list",
    workflowSetup,
    boardDrag: ["status", "priority", "assignee", "dept"].includes(groupBy),
    boardByStatus: groupBy === "status",
    openCount: open.length,
    overdueCount: open.filter((id) => Q[id].due && Q[id].due < c.today).length,
    todayCount: open.filter((id) => Q[id].due === c.today).length,
    hasOverdue: open.some((id) => Q[id].due && Q[id].due < c.today),
    hasToday: open.some((id) => Q[id].due === c.today),
    query: ui.mtQuery || "",
    empty: groups.every((g) => !g.count) && !ui.mtAdd,
    emptyTitle: pageIds.length ? "No tasks found" : managing ? "No tasks you manage yet" : page === "project" ? "No tasks in this project yet" : "No tasks assigned to you yet",
    emptyText: pageIds.length
      ? "Try a different search or clear your filters."
      : managing
        ? "Tasks where you're the manager show up here."
        : page === "project"
          ? "Tasks added to this project show up here."
          : "Tasks assigned to you show up here.",
    groupBy,
    groupOptions: options.map(([id, label, short]) => ({ id, label, short })),
    groupLabel: current[2],
    groupTip: "Group tasks",
    groupActive,
    groupBorder: groupActive ? "#CCE7FF" : "#E5E7EB",
    groupFg: groupActive ? "#0060AD" : "#374151",
    groupWeight: groupActive ? 500 : 400,
    filters: f,
    filterActive: active,
    filterBorder: active ? "#CCE7FF" : "#E5E7EB",
    filterFg: active ? "#0060AD" : "#374151",
    filterWeight: active ? 600 : 400,
    doneOn,
    doneStr: doneOn ? "true" : "false",
    doneLabel: doneOn ? "Hide completed tasks" : "Show completed tasks",
    closedBorder: doneOn ? "#CCE7FF" : "#E5E7EB",
    closedBg: doneOn ? "#E6F4FF" : "transparent",
    closedFg: doneOn ? "#0060AD" : "#6B7280",
    closedWeight: doneOn ? 600 : 400,
    subMode,
    resetAllShow: active || doneOn || groupActive || subMode !== "collapsed",
    subsOn: subMode !== "collapsed",
    subsBg: subMode !== "collapsed" ? "#E6F4FF" : "transparent",
    subsFg: subMode !== "collapsed" ? "#0060AD" : "#6B7280",
    subModes: SUB_MODES.map(([id, label, desc]) => ({ id, label, desc, checked: subMode === id })),
    statuses: groupedStatuses,
    usedStatuses: groupedStatuses.filter((x) => page === "project" || pageIds.some((id) => x.ids.includes(Q[id].status))).map((x) => x.id),
  };
}

// ---------------------------------------------------------------------------
// Dashboard
// ---------------------------------------------------------------------------

export type DashStats = { open: number; today: number; overdue: number; done: number };

/** taskStatsFor (lib/tasks.js:130): top-level tasks assigned to me (a missing assignee is not me here). */
export function taskStats(tasks: Record<string, Task>, me: string, today: string): DashStats {
  const own = Object.values(tasks).filter((t) => !t.parent && t.assignee === me);
  const open = own.filter((t) => t.status !== "done");
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const monday = d.toISOString().slice(0, 10);
  return {
    open: open.length,
    today: open.filter((t) => t.due === today).length,
    overdue: open.filter((t) => t.due && t.due < today).length,
    done: own.filter((t) => t.status === "done" && (t.completedAt || t.due || "") >= monday && (t.completedAt || t.due || "") <= today).length,
  };
}

export type PriorityRowVals = {
  id: string;
  name: string;
  priority: string;
  num: number;
  prioColor: string;
  due: string;
  dueTip: string | undefined;
  dueIso: string;
  dueColor: string;
  dueWeight: number;
  statusColor: string;
  statusFill: string;
  statusLabel: string;
};

export type DashTaskVals = {
  id: string;
  name: string;
  priority: string;
  prioColor: string;
  hasPrio: boolean;
  due: string;
  dueTip: string | undefined;
  dueColor: string;
  dueWeight: number;
  nameColor: string;
  inPrio: boolean;
  prioNum: number;
  statusColor: string;
  statusFill: string;
  statusLabel: string;
};

export type DashGroupVals = { id: string; label: string; color: string; bg: string; fg: string; count: number; open: boolean; expanded: string; chev: string; border: string; tasks: DashTaskVals[] };

export type DashboardVals = {
  stats: DashStats;
  priorityTasks: PriorityRowVals[];
  groups: DashGroupVals[];
  doneLabel: string;
  showDoneStr: string;
  doneBg: string;
  doneFg: string;
  guestNothing: boolean;
  filterActive: boolean;
  filters: FilterState;
  /** The global status list (`so`) for the filter, same names as one. */
  statuses: StatusGroup[];
  /** The `statuses` ids my tasks are in: the filter's chips. */
  usedStatuses: string[];
};

/** The Priority List ids: my order minus removed, tasks still mine (`h0`, TMB:774). */
export function priorityIds(s: Snapshot, c: TaskContext): string[] {
  const removed = ((s.membership.prefs as { removed?: unknown } | null)?.removed as string[] | undefined) ?? [];
  return s.membership.priorityOrder.filter((id) => !removed.includes(id) && mine(c, c.tasks[id]));
}

export function selectDashboard(s: Snapshot, ui: TaskUi, today: string, ctx = taskContext(s, today)): DashboardVals {
  const c = ctx;
  const Q = c.tasks;
  const statuses = c.statusList();
  const statusById = Object.fromEntries(statuses.map((x) => [x.id, x]));
  const circles = c.circles(statuses);
  const circle = (t: Task) => {
    const x = circles[t.status] ?? circles.todo;
    return { statusColor: x[0], statusFill: x[1], statusLabel: statusById[t.status]?.label ?? "" };
  };
  const dueTip = (t: Task) =>
    t.due ? "Due: " + formatDate(t.due, c.prefs, { today, style: "numeric", weekday: true }) + (t.time ? (dateOrder(c.prefs) === "text" ? " at " : ", ") + c.timeLabel(t.time) : "") : undefined;
  const order = priorityIds(s, c);
  const priorityTasks = order.map((id, i): PriorityRowVals => {
    const t = Q[id];
    const late = !!t.due && t.due < today;
    return {
      id,
      name: t.name,
      priority: t.priority,
      num: i + 1,
      prioColor: PRIORITY_COLORS[t.priority as keyof typeof PRIORITY_COLORS],
      due: c.dateLabel(t.due) + (t.due && t.time ? ", " + c.timeLabel(t.time) : ""),
      dueTip: dueTip(t),
      dueIso: t.due || "",
      dueColor: late ? "#B91C1C" : t.due ? "#374151" : "#9CA3AF",
      dueWeight: late ? 600 : 400,
      ...circle(t),
    };
  });
  const f = ui.filters ?? DASH_FILTERS;
  const myIds = Object.keys(Q).filter((id) => mine(c, Q[id]));
  const groupedStatuses = statusGroups(c);
  const visibleGroups = groupedStatuses
    .map((o) => {
      const on = o.ids.filter((x) => (x === "done" ? ui.showDone : f.status[x] !== false));
      return { o, ids: myIds.filter((id) => on.includes(Q[id].status) && f.prio[Q[id].priority] !== false && dueFilterPasses(f, Q[id], today)).sort((a, b) => compareByDue(Q[a], Q[b])) };
    })
    .filter((g) => g.ids.length);
  const groups = visibleGroups.map(({ o, ids }, gi): DashGroupVals => {
    const open = !!ui.openGroups[o.id];
    return {
      id: o.id,
      label: o.label,
      color: o.color,
      bg: o.bg,
      fg: o.fg,
      count: ids.length,
      open,
      expanded: open ? "true" : "false",
      chev: open ? "rotate(0deg)" : "rotate(-90deg)",
      border: gi === visibleGroups.length - 1 ? "0" : "1px solid #F3F4F6",
      tasks: ids.map((id) => {
        const t = Q[id];
        const done = t.status === "done";
        const late = !done && !!t.due && t.due < today;
        const color = PRIORITY_COLORS[t.priority as keyof typeof PRIORITY_COLORS];
        return {
          id,
          name: t.name,
          priority: t.priority || "",
          prioColor: color,
          hasPrio: !!color,
          due: t.due ? c.dateLabel(t.due) + (t.time ? ", " + c.timeLabel(t.time) : "") : "No date",
          dueTip: dueTip(t),
          dueColor: late ? "#B91C1C" : t.due ? "#6B7280" : "#9CA3AF",
          dueWeight: late ? 600 : 400,
          nameColor: done ? "#6B7280" : "#111827",
          inPrio: order.includes(id),
          prioNum: order.indexOf(id) + 1,
          ...circle(t),
        };
      }),
    };
  });
  const guestNothing = s.membership.role === "guest" && !s.spaces.length && !s.folders.length && !s.projects.length;
  return {
    stats: taskStats(Q, c.me, today),
    priorityTasks,
    groups,
    doneLabel: ui.showDone ? "Hide completed tasks" : "Show completed tasks",
    showDoneStr: ui.showDone ? "true" : "false",
    doneBg: ui.showDone ? "#E6F4FF" : "transparent",
    doneFg: ui.showDone ? "#0060AD" : "#6B7280",
    guestNothing,
    filterActive: filterActive(f, false, false),
    filters: f,
    statuses: groupedStatuses,
    usedStatuses: groupedStatuses.filter((x) => myIds.some((id) => x.ids.includes(Q[id].status))).map((x) => x.id),
  };
}
