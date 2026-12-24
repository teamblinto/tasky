// The task domain shared by the client store's optimistic applies and the
// server's mutations (architecture.md §5.3): the task shape the snapshot
// carries, status lists and their inheritance, subtask depth, sprint
// inheritance and out-of-sprint marking. Pure: no DB, no DOM.
// Prototype: model/statuses.js, model/defaults.js, model/folders.js,
// model/links.js, model/sprints.js, TM.setState (TaskyModel.js:717-1000).
import { pmDaysOf } from "./estimates.ts";
import type { TaskRun } from "./workflow.ts";

/** A task as the client store holds it. Empty values are "" as in the prototype's state. */
export type Task = {
  id: string;
  projectId: string;
  /** Parent task id, or "" for a top-level task. */
  parent: string;
  name: string;
  status: string;
  priority: string;
  assignee: string;
  pm: string;
  dept: string;
  due: string;
  start: string;
  startTime: string;
  time: string;
  /** estimate, estimateDays, estimateWork, estimateWorkDays (EstimateEditor). */
  estimate: Record<string, unknown>;
  repeat: Repeat | null;
  sprintId: string;
  outOfSprint: string;
  /** The completed sprints it was in or (`out`) out-of-sprint work of, oldest first, with its status then (`sprint_tasks`). */
  sprints?: SprintRecord[];
  outcome: boolean | null;
  /** The day it was completed. */
  completedAt: string;
  /** The manager's own estimate ("2h"; managerTime.js), read by sprint load (Phase 12). */
  pmEstimate?: string;
  /** Its days (ISO date → working minutes) when the manager split it; else all on the due date. */
  pmEstimateDays?: Record<string, number>;
  /** The newest AI run of its current status, unless that one succeeded (`ai_runs`). */
  run?: TaskRun;
};

export type SprintRecord = { id: string; out: boolean; status: string };

export type Repeat = Record<string, unknown>;

export const PRIORITIES = ["Urgent", "High", "Medium", "Normal", "Low"] as const;
export type Priority = (typeof PRIORITIES)[number];

// ---------------------------------------------------------------------------
// Statuses (model/statuses.js, model/defaults.js DEFAULT_STATUSES)
// ---------------------------------------------------------------------------

export type StatusGroup = "notstarted" | "active" | "closed";
export type Status = { id: string; name: string; color: string; group?: StatusGroup; builtin?: boolean; locked?: boolean };
/** A status as stored data may hold it (an older or unknown category). */
type StatusLike = { id?: string; name?: string; color?: string; group?: string };

export const STATUS_GROUPS = [
  { id: "notstarted", label: "Not started", tip: "Work that hasn't started yet. New tasks start in To Do.", canAdd: true },
  { id: "active", label: "Active", tip: "Work that is under way.", canAdd: true },
  { id: "closed", label: "Done", tip: "When a task is in this status, it is done and counts as completed.", canAdd: false },
] as const;
const GROUP_IDS: string[] = STATUS_GROUPS.map((g) => g.id);

export const DEFAULT_STATUSES: Status[] = [
  { id: "todo", name: "To Do", color: "#9CA3AF", group: "notstarted", builtin: true, locked: true },
  { id: "progress", name: "In Progress", color: "#0091FF", group: "active", builtin: true },
  { id: "review", name: "In Review", color: "#F59E0B", group: "active", builtin: true },
  { id: "blocked", name: "Blocked", color: "#EF4444", group: "active", builtin: true },
  { id: "done", name: "Complete", color: "#22C55E", group: "closed", builtin: true, locked: true },
];

const BUILTIN_GROUP: Record<string, StatusGroup> = { todo: "notstarted", progress: "active", review: "active", blocked: "active", done: "closed" };

export const isLockedStatus = (id: string) => id === "todo" || id === "done";
export const isBuiltinStatus = (id: string) => !!BUILTIN_GROUP[id];

/** A status's category. Unknown or missing → Active; only Complete is Done. */
export function statusGroupOf(s: StatusLike | null | undefined): StatusGroup {
  if (!s) return "active";
  if (s.id && BUILTIN_GROUP[s.id]) return BUILTIN_GROUP[s.id];
  return GROUP_IDS.includes(s.group ?? "") && s.group !== "closed" ? (s.group as StatusGroup) : "active";
}

export function normalizeStatus(s: Status | (StatusLike & { id: string; name: string; color: string })): Status {
  const out: Status = { ...s, group: statusGroupOf(s) };
  if (s.id === "done" && !s.group && (s.name || "").trim() === "Done") out.name = "Complete";
  if (isBuiltinStatus(s.id)) out.builtin = true;
  else delete out.builtin;
  if (isLockedStatus(s.id)) out.locked = true;
  else delete out.locked;
  return out;
}

/** Stable order by category, with To Do first in Not started. */
export function sortStatuses<T extends StatusLike>(list: T[]): T[] {
  const rank = (s: T) => GROUP_IDS.indexOf(statusGroupOf(s)) * 2 + (s.id === "todo" ? 0 : 1);
  return list
    .map((s, i) => [s, i] as const)
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1])
    .map((x) => x[0]);
}

export const normalizeStatusList = (list: Status[]) => sortStatuses(list.map(normalizeStatus));

/** A named status list, saved for the whole workspace, that any place can start its own list from. */
export type StatusTemplate = { id: string; name: string; statuses: Status[] };

/** A stored list (jsonb) as statuses, or null when it isn't one. */
export function asStatusList(value: unknown): Status[] | null {
  if (!Array.isArray(value)) return null;
  const list = value.filter((s): s is StatusLike & { id: string } => !!s && typeof s === "object" && typeof (s as StatusLike).id === "string");
  return sortStatuses(list.map((s) => normalizeStatus({ ...s, name: String(s.name ?? ""), color: String(s.color ?? "") })));
}

/** Where a project's statuses come from: project → folder → space → workspace → defaults (folders.js effectiveStatuses). */
export type StatusSources = { workspace: Status[] | null; space?: Status[] | null; folder?: Status[] | null; project?: Status[] | null };

export function effectiveStatuses(src: StatusSources): Status[] {
  return src.project ?? src.folder ?? src.space ?? src.workspace ?? DEFAULT_STATUSES;
}

/** The places statuses inherit through, as the snapshot holds them. */
export type StatusPlaces = {
  workspaceStatuses: Status[] | null;
  spaces: { id: string; statuses: Status[] | null }[];
  folders: { id: string; spaceId: string; statuses: Status[] | null }[];
  projects: { id: string; spaceId: string; folderId: string | null; statuses: Status[] | null }[];
};

/** A project's effective status list (TM.getStatusList without the task extras). */
export function projectStatuses(places: StatusPlaces, projectId: string): Status[] {
  const p = places.projects.find((x) => x.id === projectId);
  if (!p) return places.workspaceStatuses ?? DEFAULT_STATUSES;
  const folder = p.folderId ? places.folders.find((f) => f.id === p.folderId && f.spaceId === p.spaceId) : undefined;
  const space = places.spaces.find((s) => s.id === p.spaceId);
  return effectiveStatuses({ workspace: places.workspaceStatuses, space: space?.statuses, folder: folder?.statuses, project: p.statuses });
}

/**
 * Status integrity (TM.setState, TM:1335-1343): a new or moved task whose
 * status isn't in its project's list starts in To Do.
 */
export function statusForPlacement(status: string, list: readonly Status[]): string {
  return list.some((s) => s.id === status) ? status : "todo";
}

// ---------------------------------------------------------------------------
// Subtask depth (model/links.js:172-256, TM:916-935)
// ---------------------------------------------------------------------------

type ParentMap = Readonly<Record<string, Pick<Task, "id" | "parent">>>;

/** How many levels a task can have below it, 1–5 (Settings → Tasks; default 3). */
export function subtaskLevelLimit(levels: unknown): number {
  const n = levels == null ? NaN : Math.round(Number(levels));
  return Number.isFinite(n) ? Math.min(5, Math.max(1, n)) : 3;
}

/** A task's level: 0 for a top-level task, 1 for its subtask, and so on. */
export function taskLevel(tasks: ParentMap, id: string): number {
  let level = 0;
  const seen = new Set<string>();
  let t = tasks[id];
  while (t?.parent && tasks[t.parent] && !seen.has(t.id)) {
    seen.add(t.id);
    level++;
    t = tasks[t.parent];
  }
  return level;
}

/** How many levels of subtasks sit under `id` (0 for none). */
export function subtreeDepth(tasks: ParentMap, id: string): number {
  const children = new Map<string, string[]>();
  for (const t of Object.values(tasks)) if (t.parent) children.set(t.parent, [...(children.get(t.parent) ?? []), t.id]);
  const walk = (x: string, seen: Set<string>): number => {
    if (seen.has(x)) return 0;
    seen.add(x);
    return Math.max(0, ...(children.get(x) ?? []).map((c) => 1 + walk(c, seen)));
  };
  return walk(id, new Set());
}

/** The task and every task under it. */
export function subtreeIds(tasks: ParentMap, id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) for (const t of Object.values(tasks)) if (t.parent === out[i] && !out.includes(t.id)) out.push(t.id);
  return out;
}

/**
 * Whether `id` (with everything under it) may sit under `parent`: not under
 * itself or its own subtree, and the deepest task stays within the limit
 * (TM:916-935; links.js canNestUnder).
 */
export function canNestUnder(tasks: ParentMap, id: string, parent: string, levels: unknown): boolean {
  if (!parent) return true;
  if (!tasks[parent] || subtreeIds(tasks, id).includes(parent)) return false;
  return taskLevel(tasks, parent) + 1 + subtreeDepth(tasks, id) <= subtaskLevelLimit(levels);
}

// ---------------------------------------------------------------------------
// Sprints (model/sprints.js withParentSprints / withOutOfSprint)
// ---------------------------------------------------------------------------

export type SprintLite = { id: string; status: string; start: string; end: string };
type SprintTask = Pick<Task, "parent" | "sprintId" | "outOfSprint" | "status" | "start" | "due">;

const isIso = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);

/** Whether a task's dates overlap the sprint's (sprints.js:666). */
export function inSprintDates(task: Pick<Task, "start" | "due">, sprint: Pick<SprintLite, "start" | "end">): boolean {
  const from = task.start || task.due;
  const to = task.due || task.start;
  return isIso(from) && isIso(to) && from <= sprint.end && to >= sprint.start;
}

/** Whether `id` is an open (planned or active) sprint: the only kind a task can be put in (sprints.js moveTasks). */
export const isOpenSprint = (sprints: readonly Pick<SprintLite, "id" | "status">[], id: string): boolean => sprints.some((s) => s.id === id && s.status !== "done");

/** A repeating task's next copy keeps its open sprint only: completed ones are the finished task's record. */
export function withOpenSprint(copy: Task, sprints: readonly SprintLite[]): Task {
  const open = (id: string) => (isOpenSprint(sprints, id) ? id : "");
  return { ...copy, sprintId: open(copy.sprintId), outOfSprint: open(copy.outOfSprint), sprints: undefined };
}

/**
 * A new subtask with no sprint of its own joins its parent's open sprint
 * (withParentSprints, sprints.js:761; TM:733).
 */
export function withParentSprint<T extends SprintTask>(task: T, parent: Pick<Task, "sprintId"> | undefined, sprints: readonly SprintLite[]): T {
  if (!task.parent || task.sprintId || !parent?.sprintId) return task;
  return isOpenSprint(sprints, parent.sprintId) ? { ...task, sprintId: parent.sprintId } : task;
}

/**
 * Unplanned-work marking (withOutOfSprint, sprints.js:787; TM:736). A task
 * in a known sprint carries no mark. While a sprint is active, an open task
 * in no sprint whose dates overlap it is marked with that sprint; one whose
 * dates moved outside it loses that mark (a completed sprint's mark stays). `before` is the task as it was
 * (undefined for a new one); `restoring` stores nothing.
 */
export function withOutOfSprint<T extends SprintTask>(task: T, before: SprintTask | undefined, sprints: readonly SprintLite[], restoring = false): T {
  if (task.sprintId && sprints.some((s) => s.id === task.sprintId)) return task.outOfSprint ? { ...task, outOfSprint: "" } : task;
  const active = sprints.find((s) => s.status === "active");
  if (restoring || !active) return task;
  // Finished before this change (or created finished): not work of this sprint.
  const open = task.status !== "done" || (!!before && before.status !== "done");
  const dated = !!before && (before.start !== task.start || before.due !== task.due);
  const inside = inSprintDates(task, active);
  if (open && inside && task.outOfSprint !== active.id) return { ...task, outOfSprint: active.id };
  if (!inside && dated && task.outOfSprint === active.id) return { ...task, outOfSprint: "" };
  return task;
}

// ---------------------------------------------------------------------------
// Duplicate task
// ---------------------------------------------------------------------------

/** The longest task name, "Copy of " included. */
export const TASK_NAME_MAX = 500;

/**
 * "Duplicate task": the copy of `t` under `id`, in To Do. Every field is named,
 * so a new one isn't copied by accident. `parent` is the task's own while it
 * exists; `canOpen` says who can still open the project (others are left out).
 */
export function duplicateOf(t: Task, id: string, parent: Pick<Task, "sprintId"> | undefined, sprints: readonly SprintLite[], canOpen: (userId: string) => boolean): Task {
  const keep = (userId: string) => (userId && canOpen(userId) ? userId : "");
  const copy: Task = {
    id,
    projectId: t.projectId,
    parent: parent ? t.parent : "",
    // A cut can leave the first half of an emoji: that goes too.
    name: `Copy of ${t.name}`.slice(0, TASK_NAME_MAX).replace(/[\uD800-\uDBFF]$/, ""),
    status: "todo",
    priority: t.priority,
    assignee: keep(t.assignee),
    pm: keep(t.pm),
    dept: t.dept,
    due: t.due,
    start: t.start,
    startTime: t.startTime,
    time: t.time,
    estimate: t.estimate,
    repeat: null,
    sprintId: isOpenSprint(sprints, t.sprintId) ? t.sprintId : "",
    outOfSprint: "",
    outcome: null,
    completedAt: "",
  };
  return withOutOfSprint(withParentSprint(copy, parent, sprints), undefined, sprints);
}

// ---------------------------------------------------------------------------
// Rows ↔ store
// ---------------------------------------------------------------------------

/** A DB `tasks` row (the columns the snapshot reads) as the store's Task. */
export type TaskRow = {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  status: string;
  priority: string;
  assigneeId: string | null;
  pmId: string | null;
  dept: string;
  due: string | null;
  start: string | null;
  startTime: string;
  time: string;
  estimate: unknown;
  repeat: unknown;
  sprintId: string | null;
  outOfSprint: string | null;
  sprints?: SprintRecord[] | null;
  outcome: boolean | null;
  completedAt: string | null;
  pmEstimate?: string | null;
  pmEstimateDays?: unknown;
  run?: TaskRun | null;
};

export function taskFromRow(r: TaskRow): Task {
  return {
    id: r.id,
    projectId: r.projectId,
    parent: r.parentId ?? "",
    name: r.name,
    status: r.status,
    priority: r.priority,
    assignee: r.assigneeId ?? "",
    pm: r.pmId ?? "",
    dept: r.dept,
    due: r.due ?? "",
    start: r.start ?? "",
    startTime: r.startTime,
    time: r.time,
    estimate: (r.estimate && typeof r.estimate === "object" ? r.estimate : {}) as Record<string, unknown>,
    repeat: r.repeat && typeof r.repeat === "object" ? (r.repeat as Repeat) : null,
    sprintId: r.sprintId ?? "",
    outOfSprint: r.outOfSprint ?? "",
    ...(r.sprints ? { sprints: r.sprints } : {}),
    outcome: r.outcome,
    completedAt: r.completedAt ?? "",
    ...(r.pmEstimate ? { pmEstimate: r.pmEstimate } : {}),
    ...(r.pmEstimate && pmDaysOf(r.pmEstimateDays) ? { pmEstimateDays: pmDaysOf(r.pmEstimateDays) } : {}),
    // Postgres writes the time in jsonb with its own offset.
    ...(r.run ? { run: { ...r.run, until: r.run.until && new Date(r.run.until).toISOString() } } : {}),
  };
}
