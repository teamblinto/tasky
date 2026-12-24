// Task writes: each mutation's input schema (checked again on the server,
// server/tasks.ts) and its optimistic `apply` on the client's snapshot (R1).
// The domain rules come from lib/tasks.ts and lib/repeat.ts, the same code
// the server runs. Server-owned fields (created_by, completed_at, last_done,
// out_of_sprint, deleted_*, trash, activity) are never input
// (security.md §8.3); the apply mirrors them to draw the optimistic state,
// and each mutation's result (the rows as committed) replaces them.
import { z } from "zod";
import type { Snapshot } from "../server/snapshot.ts";
import { todayIso } from "./dates.ts";
import { ID_PATTERN } from "./ids.ts";
import { templateNameTaken } from "./statusEditor.ts";
import { nextOccurrence } from "./repeat.ts";
import { syncTaskEstimate } from "./estimates.ts";
import type { Mutation } from "./store.ts";
import {
  canNestUnder,
  DEFAULT_STATUSES,
  duplicateOf,
  isLockedStatus,
  PRIORITIES,
  projectStatuses,
  statusForPlacement,
  subtreeIds,
  TASK_NAME_MAX,
  withOpenSprint,
  withOutOfSprint,
  isOpenSprint,
  withParentSprint,
  type Status,
  type Task,
} from "./tasks.ts";

const newId = z.string().regex(ID_PATTERN);
/** An existing row; the server looks it up (seed ids predate R3). */
const ref = z.string().min(1).max(64);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dateOrEmpty = z.union([isoDate, z.literal("")]);
const timeOrEmpty = z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), z.literal("")]);
const statusRef = z.string().min(1).max(40);
const taskName = z.string().trim().min(1).max(TASK_NAME_MAX);
const person = ref;
const shortText = z.string().max(100);
/** EstimateEditor's fields: text plus per-day splits ({ "YYYY-MM-DD": minutes }). */
const estimate = z
  .object({
    estimate: z.string().max(40).optional(),
    estimateDays: z.record(isoDate, z.number().nonnegative().max(1_000_000)).optional(),
    // Working minutes typed in, before break time (lib/estimates.ts; a number in the seed).
    estimateWork: z.number().nonnegative().max(5_256_000).optional(),
    estimateWorkDays: z.record(isoDate, z.number().nonnegative().max(1_000_000)).optional(),
  })
  .strict();
/** The repeat rule (DatePickerPopover; lib/repeat.ts). */
const repeat = z
  .object({
    every: z.number().int().min(1).max(99),
    unit: z.enum(["day", "week", "month", "year"]),
    skipWk: z.boolean().optional(),
    when: z.enum(["done", "schedule"]).optional(),
    mode: z.enum(["copy", "reopen"]).optional(),
    ends: z.enum(["never", "count", "date"]),
    count: z.number().int().min(1).max(99).optional(),
    endDate: dateOrEmpty.optional(),
    done: z.number().int().min(0).max(10_000).optional(),
    day: z.number().int().min(1).max(31).nullable().optional(),
    at: dateOrEmpty.nullable().optional(),
    custom: z.boolean().optional(),
    on: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  })
  .strict();
const link = z.object({ url: z.string().min(1).max(2000), title: z.string().max(500) }).strict();
export const statusSchema = z
  .object({
    id: z.string().min(1).max(40),
    name: z.string().trim().min(1).max(50),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    group: z.enum(["notstarted", "active", "closed"]).optional(),
    builtin: z.boolean().optional(),
    locked: z.boolean().optional(),
  })
  .strict();

/** The fields a task edit may change. */
const patch = z
  .object({
    name: taskName,
    status: z.string().min(1).max(40),
    priority: z.enum(PRIORITIES),
    assignee: person,
    pm: person,
    dept: shortText,
    due: dateOrEmpty,
    start: dateOrEmpty,
    startTime: timeOrEmpty,
    time: timeOrEmpty,
    estimate,
    repeat: repeat.nullable(),
    outcome: z.boolean().nullable(),
  })
  .partial()
  .strict();
export type TaskPatch = z.infer<typeof patch>;

export const TASK_SCHEMAS = {
  /** CreateTaskDialog, the list's inline add and the subtask quick-add (TMB:6679-6710, 5664-5713). */
  "task.create": z
    .object({
      id: newId,
      projectId: ref,
      parent: z.union([ref, z.literal("")]),
      name: taskName,
      status: z.string().min(1).max(40),
      priority: z.enum(PRIORITIES),
      assignee: person,
      pm: person,
      dept: shortText,
      due: dateOrEmpty,
      start: dateOrEmpty,
      startTime: timeOrEmpty,
      time: timeOrEmpty,
      estimate,
      repeat: repeat.nullable(),
      descHtml: z.string().max(50_000),
      links: z.array(link).max(50),
      /** The Blocked reason, when created Blocked (CreateTaskDialog, CTD:364-381). */
      blockNoteHtml: z.string().max(50_000).optional(),
      /** CreateTaskDialog → Sprint: an open sprint to put it in (as sprint.moveTasks), "" or left out for none. */
      sprintId: z.union([ref, z.literal("")]).optional(),
    })
    .strict(),
  /** SubtaskMenu "Duplicate task": `newId` is the copy's; sent again, it answers with the copy already made (server/taskDuplicate.ts). */
  "task.duplicate": z.object({ id: ref, newId }).strict(),
  /**
   * Field edits, status changes and completing (TM.setState). `copyId` is the
   * id for the next copy when this completes a repeating task (R3: ids are
   * made by the client). `from`: the status this tab showed before a status
   * change. In a project whose workflow is on, 409 `conflict` when the task is
   * in neither that nor the new one: a change sent late would undo a later
   * one, and start an AI run again. A list when it replaced an unsaved change
   * (lib/store.ts `takeOver`). Left out by AI apps and older tabs.
   */
  "task.update": z.object({ id: ref, patch, copyId: newId.optional(), from: z.union([statusRef, z.array(statusRef).min(1).max(50)]).optional() }).strict(),
  /** SubtaskMenu "Move to": the task and its subtasks go to `projectId`, top-level (TMB:4514-4531). */
  "task.move": z.object({ id: ref, projectId: ref }).strict(),
  /** Convert to subtask / to parent task: `parent` "" makes it top-level (security.md F18). */
  "task.setParent": z.object({ id: ref, parent: z.union([ref, z.literal("")]) }).strict(),
  /** Delete: the task and every subtask go to Trash as one entry (TMB:4683-4700). */
  "task.delete": z.object({ id: ref }).strict(),
  /** The caller's Priority List: `order`, minus `removed` (Dashboard; SubtaskMenu "Add to Priority List"). */
  "priority.set": z.object({ order: z.array(ref).max(5000), removed: z.array(ref).max(5000) }).strict(),
  /** StatusEditorDialog save: a place's own list, or null to inherit again (TMB:~12100-12152). */
  "statuses.set": z
    .object({
      placeType: z.enum(["workspace", "space", "folder", "project"]),
      placeId: z.union([ref, z.literal("")]),
      statuses: z.array(statusSchema).min(2).max(50).nullable(),
    })
    .strict(),
  /** The status editor's "Save as template": a list the whole workspace can start from. */
  "statusTemplate.save": z.object({ id: newId, name: z.string().trim().min(1).max(50), statuses: z.array(statusSchema).min(2).max(50) }).strict(),
  "statusTemplate.delete": z.object({ id: ref }).strict(),
} as const;

export type TaskMutationName = keyof typeof TASK_SCHEMAS;
export type TaskArgs<N extends TaskMutationName> = z.infer<(typeof TASK_SCHEMAS)[N]>;

/** What every task mutation returns: the rows as committed, and the ids that left. */
/** `batch` and `subtask` (task.delete): what the Undo toast needs (lib/trash.ts). */
export type TaskResult = { tasks: Task[]; removed: string[]; batch?: string; subtask?: boolean };

type S = Snapshot;

/** A status list is valid: unique ids, To Do and Complete present (locked), no Done-group status but Complete. */
export function validStatusList(list: readonly Status[]): boolean {
  const ids = list.map((s) => s.id);
  if (new Set(ids).size !== ids.length) return false;
  if (!ids.includes("todo") || !ids.includes("done")) return false;
  return list.every((s) => s.id === "done" || s.group !== "closed") && list.every((s) => !isLockedStatus(s.id) || DEFAULT_STATUSES.some((d) => d.id === s.id));
}

/** The status list places of a snapshot (lib/tasks.ts StatusPlaces). */
export const statusPlaces = (s: S) => ({ workspaceStatuses: s.workspace.statuses, spaces: s.spaces, folders: s.folders, projects: s.projects });

const withTasks = (s: S, tasks: Record<string, Task>): S => ({ ...s, tasks });

/** Merges a mutation's committed rows into the snapshot. */
export function mergeTaskResult(s: S, result: unknown): S {
  const r = result as Partial<TaskResult> | null;
  if (!r || (!r.tasks?.length && !r.removed?.length)) return s;
  const tasks = { ...s.tasks };
  for (const id of r.removed ?? []) delete tasks[id];
  for (const t of r.tasks ?? []) tasks[t.id] = t;
  return { ...s, tasks, projectStats: recount(s, tasks) };
}

function recount(s: S, tasks: Record<string, Task>): S["projectStats"] {
  const out: S["projectStats"] = Object.fromEntries(Object.entries(s.projectStats).map(([id, v]) => [id, { ...v, tasks: 0 }]));
  for (const t of Object.values(tasks)) if (out[t.projectId]) out[t.projectId].tasks++;
  return out;
}

/** A completed status change: the completion day, and a repeating task's next time. */
function complete(s: S, before: Task, after: Task, copyId: string | undefined, today: string): Record<string, Task> {
  const out: Record<string, Task> = {};
  let done = { ...after, completedAt: today };
  const rp = nextOccurrence(done, today);
  if (rp) {
    // lastDone is server-owned and not in the store's Task.
    done = { ...rp.task };
    delete (done as Partial<typeof rp.task>).lastDone;
    if (rp.copy && copyId) out[copyId] = { ...withOpenSprint(rp.copy, s.sprints), id: copyId };
  }
  out[before.id] = done;
  return out;
}

/** Applies `patch` to task `id` as the server will (TM.setState's task rules). */
export function applyTaskPatch(s: S, a: TaskArgs<"task.update">, today = todayIso()): S {
  const before = s.tasks[a.id];
  if (!before) return s;
  let after: Task = { ...before, ...(a.patch as Partial<Task>) };
  // An unknown status is undone (a board drop on My Tasks), TM:1335-1343.
  if (a.patch.status !== undefined && !projectStatuses(statusPlaces(s), before.projectId).some((x) => x.id === a.patch.status)) after.status = before.status;
  after = syncTaskEstimate(withOutOfSprint(after, before, s.sprints), before);
  // A run belongs to the status it ran in; don't flash it on the new one.
  if (after.status !== before.status) delete after.run;
  const changed = before.status !== "done" && after.status === "done" ? complete(s, before, after, a.copyId, today) : { [a.id]: after };
  return withTasks(s, { ...s.tasks, ...changed });
}

export const TASK_APPLY: { [N in TaskMutationName]: (s: S, a: TaskArgs<N>) => S } = {
  "task.create": (s, a) => {
    if (s.tasks[a.id] || (a.sprintId && !isOpenSprint(s.sprints, a.sprintId))) return s;
    const list = projectStatuses(statusPlaces(s), a.projectId);
    let t: Task = {
      id: a.id,
      projectId: a.projectId,
      parent: a.parent,
      name: a.name.trim(),
      status: statusForPlacement(a.status, list),
      priority: a.priority,
      assignee: a.assignee,
      pm: a.pm,
      dept: a.dept,
      due: a.due,
      start: a.start,
      startTime: a.startTime,
      time: a.time,
      estimate: a.estimate,
      repeat: a.repeat,
      sprintId: a.sprintId ?? "",
      outOfSprint: "",
      outcome: null,
      completedAt: "",
    };
    t = withOutOfSprint(withParentSprint(t, a.parent ? s.tasks[a.parent] : undefined, s.sprints), undefined, s.sprints);
    const tasks = { ...s.tasks, [a.id]: t };
    return { ...s, tasks, projectStats: recount(s, tasks) };
  },
  "task.duplicate": (s, a) => {
    const t = s.tasks[a.id];
    if (!t || s.tasks[a.newId]) return s;
    const members = s.projectMembers[t.projectId] ?? [];
    const tasks = { ...s.tasks, [a.newId]: duplicateOf(t, a.newId, s.tasks[t.parent], s.sprints, (uid) => members.includes(uid)) };
    return { ...s, tasks, projectStats: recount(s, tasks) };
  },
  "task.update": (s, a) => applyTaskPatch(s, a),
  "task.move": (s, a) => {
    const t = s.tasks[a.id];
    if (!t || t.projectId === a.projectId) return s;
    const list = projectStatuses(statusPlaces(s), a.projectId);
    const tasks = { ...s.tasks };
    for (const id of subtreeIds(s.tasks, a.id)) {
      const x = tasks[id];
      tasks[id] = { ...x, projectId: a.projectId, parent: id === a.id ? "" : x.parent, status: statusForPlacement(x.status, list) };
      delete tasks[id].run; // a move cancels the run
    }
    return { ...s, tasks, projectStats: recount(s, tasks) };
  },
  "task.setParent": (s, a) => {
    const t = s.tasks[a.id];
    if (!t || t.parent === a.parent) return s;
    if (a.parent && (s.tasks[a.parent]?.projectId !== t.projectId || !canNestUnder(s.tasks, a.id, a.parent, s.settings.subtaskLevels))) return s;
    return withTasks(s, { ...s.tasks, [a.id]: { ...t, parent: a.parent } });
  },
  "task.delete": (s, a) => {
    if (!s.tasks[a.id]) return s;
    const gone = new Set(subtreeIds(s.tasks, a.id));
    const tasks = Object.fromEntries(Object.entries(s.tasks).filter(([id]) => !gone.has(id)));
    return {
      ...s,
      tasks,
      projectStats: recount(s, tasks),
      membership: { ...s.membership, priorityOrder: s.membership.priorityOrder.filter((id) => !gone.has(id)) },
    };
  },
  "priority.set": (s, a) => ({
    ...s,
    membership: { ...s.membership, priorityOrder: a.order, prefs: { ...((s.membership.prefs as object) ?? {}), removed: a.removed } },
  }),
  "statuses.set": (s, a) => {
    const list = a.statuses as Status[] | null;
    const next: S =
      a.placeType === "workspace"
        ? { ...s, workspace: { ...s.workspace, statuses: list } }
        : a.placeType === "space"
          ? { ...s, spaces: s.spaces.map((x) => (x.id === a.placeId ? { ...x, statuses: list } : x)) }
          : a.placeType === "folder"
            ? { ...s, folders: s.folders.map((x) => (x.id === a.placeId ? { ...x, statuses: list } : x)) }
            : { ...s, projects: s.projects.map((x) => (x.id === a.placeId ? { ...x, statuses: list } : x)) };
    // Tasks whose status their project no longer has go back to To Do (TMB:~12140-12152).
    const places = statusPlaces(next);
    const tasks = { ...next.tasks };
    let changed = false;
    for (const t of Object.values(next.tasks)) {
      if (!projectStatuses(places, t.projectId).some((x) => x.id === t.status)) {
        tasks[t.id] = { ...t, status: "todo" };
        delete tasks[t.id].run;
        changed = true;
      }
    }
    return changed ? { ...next, tasks } : next;
  },
  "statusTemplate.save": (s, a) => {
    const saved = s.wsSettings.statusTemplates;
    if (saved.some((t) => t.id === a.id) || templateNameTaken(saved, a.name)) return s;
    return { ...s, wsSettings: { ...s.wsSettings, statusTemplates: [...saved, { id: a.id, name: a.name.trim(), statuses: a.statuses as Status[] }] } };
  },
  "statusTemplate.delete": (s, a) => ({ ...s, wsSettings: { ...s.wsSettings, statusTemplates: s.wsSettings.statusTemplates.filter((t) => t.id !== a.id) } }),
};

/** A store mutation for `name`: the optimistic apply, and the committed rows merged back in. */
export function taskMutation<N extends TaskMutationName>(name: N, args: TaskArgs<N>): Mutation<S> {
  const apply = (s: S) => TASK_APPLY[name](s, args);
  return {
    name,
    args: args as Record<string, unknown>,
    apply,
    // The apply again (it is idempotent: lists and the Priority List aren't returned rows), then the rows as committed.
    commit: (s, result) => mergeTaskResult(apply(s), result),
  };
}
