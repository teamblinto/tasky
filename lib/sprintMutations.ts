// Sprint writes (Phase 12): each mutation's input schema (checked again on
// the server, server/sprints.ts) and its optimistic `apply` on the client's
// snapshot (R1). The rules are lib/sprints.ts and lib/tasks.ts, the code the
// server runs. done_stats, started_at, done_at, created_by and
// out_of_sprint are server-owned (security.md §5, §8.3): never input.
import { z } from "zod";
import type { Snapshot } from "../server/snapshot.ts";
import { todayIso } from "./dates.ts";
import { isIsoDate } from "./estimates.ts";
import { ID_PATTERN } from "./ids.ts";
import type { Mutation } from "./store.ts";
import { canSetLeave, completeSprint, MAX_EXCLUDED_DAYS, normalizeExcluded, OUT_OF_SPRINT, sprintDraftError, workDaysOf, type Sprint } from "./sprints.ts";
import { isOpenSprint, withOutOfSprint, type Task } from "./tasks.ts";

type S = Snapshot;

const newId = z.string().regex(ID_PATTERN);
/** An existing row; the server looks it up (seed ids predate R3). */
const ref = z.string().min(1).max(64);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** The most days one leave change may mark (a sprint is at most 3 months). */
export const MAX_LEAVE_CHANGE = 100;
/** SprintDialog: Name (maxLength 80), the dates and the days left out; a goal saved earlier is kept. Without `excludedDays`, an edit keeps the saved ones. */
const draft = { name: z.string().max(80), goal: z.string().max(2000).optional(), start: isoDate, end: isoDate, excludedDays: z.array(isoDate).max(MAX_EXCLUDED_DAYS).optional() };

export const SPRINT_SCHEMAS = {
  /** New sprint (owners and managers). */
  "sprint.create": z.object({ id: newId, ...draft }).strict(),
  /** Edit sprint: name, goal and dates only. */
  "sprint.update": z.object({ id: ref, ...draft }).strict(),
  /** Delete sprint: its tasks go back to the backlog (finished ones lose the link). */
  "sprint.delete": z.object({ id: ref }).strict(),
  /** Start sprint: a planned one, while none is active. */
  "sprint.start": z.object({ id: ref }).strict(),
  /** Complete sprint: `moveTo` a planned sprint, "" (backlog) or "new" (made with `newId`, R3). */
  "sprint.complete": z.object({ id: ref, moveTo: z.union([ref, z.literal("")]), newId }).strict(),
  /** Add tasks (and any move between the backlog and an open sprint): tasks the caller can't edit are skipped. */
  "sprint.moveTasks": z.object({ ids: z.array(ref).min(1).max(2000), sprintId: z.union([ref, z.literal("")]) }).strict(),
  /** Task detail → Sprint: the active sprint's id, or "out" (Out of sprint). */
  "task.setSprint": z.object({ id: ref, sprint: z.union([ref, z.literal(OUT_OF_SPRINT)]) }).strict(),
  /** Leave: mark `days` as `userId`'s leave, or not. Their own, or anyone's for owners and managers. */
  "leave.set": z.object({ userId: ref, days: z.array(z.string().refine(isIsoDate)).min(1).max(MAX_LEAVE_CHANGE), leave: z.boolean() }).strict(),
} as const;

export type SprintMutationName = keyof typeof SPRINT_SCHEMAS;
export type SprintArgs<N extends SprintMutationName> = z.infer<(typeof SPRINT_SCHEMAS)[N]>;
/** What these return: the sprint list as the caller may see it, and the committed rows of the tasks that changed. */
export type SprintResult = { sprints: Sprint[]; tasks: Task[] };
/** What leave.set returns: the person's leave days as stored now. */
export type LeaveResult = { userId: string; days: string[] };

const isManager = (s: S) => s.membership.role === "owner" || s.membership.role === "manager";

export { canSetLeave };

/** `days` with `change` marked as leave (`leave`) or not: sorted, unique. */
export function withLeave(days: readonly string[] | undefined, change: readonly string[], leave: boolean): string[] {
  const set = new Set(days ?? []);
  for (const d of change) if (leave) set.add(d);
  else set.delete(d);
  return [...set].sort();
}
/** The draft's excluded days as the server stores them (normalizeExcluded), or the sprint's own when the edit leaves them out. */
const excludedOf = (s: S, a: { start: string; end: string; excludedDays?: string[] }, before?: Sprint) =>
  normalizeExcluded(a.excludedDays ?? before?.excludedDays, a.start, a.end, workDaysOf(s.wsSettings));
const isOpen = (s: S, id: string) => isOpenSprint(s.sprints, id);

/** Tasks with their sprint set to `sprintId` ("" = backlog), as TM.setState would store them. */
function moveTo(s: S, ids: readonly string[], sprintId: string): Record<string, Task> {
  const tasks = { ...s.tasks };
  for (const id of ids) {
    const before = tasks[id];
    if (!before || before.sprintId === sprintId) continue;
    tasks[id] = withOutOfSprint({ ...before, sprintId }, before, s.sprints);
  }
  return tasks;
}

export function sprintApply(now: () => number = Date.now, today: () => string = todayIso): { [N in SprintMutationName]: (s: S, a: SprintArgs<N>) => S } {
  return {
    "sprint.create": (s, a) =>
      !isManager(s) || sprintDraftError(a, workDaysOf(s.wsSettings)) || s.sprints.some((x) => x.id === a.id)
        ? s
        : { ...s, sprints: [...s.sprints, { id: a.id, name: a.name.trim(), goal: (a.goal || "").trim(), start: a.start, end: a.end, excludedDays: excludedOf(s, a), status: "planned", createdAt: now() }] },
    "sprint.update": (s, a) =>
      !isManager(s) || sprintDraftError(a, workDaysOf(s.wsSettings))
        ? s
        : {
            ...s,
            sprints: s.sprints.map((x) =>
              x.id === a.id ? { ...x, name: a.name.trim(), goal: a.goal === undefined ? x.goal : a.goal.trim(), start: a.start, end: a.end, excludedDays: excludedOf(s, a, x) } : x,
            ),
          },
    "sprint.delete": (s, a) => {
      if (!isManager(s)) return s;
      const tasks = Object.fromEntries(
        Object.entries(s.tasks).map(([id, t]) => [id, t.sprintId === a.id || t.outOfSprint === a.id ? { ...t, sprintId: t.sprintId === a.id ? "" : t.sprintId, outOfSprint: t.outOfSprint === a.id ? "" : t.outOfSprint } : t]),
      );
      return { ...s, sprints: s.sprints.filter((x) => x.id !== a.id), tasks };
    },
    "sprint.start": (s, a) =>
      !isManager(s) || s.sprints.some((x) => x.status === "active") ? s : { ...s, sprints: s.sprints.map((x) => (x.id === a.id && x.status === "planned" ? { ...x, status: "active" } : x)) },
    "sprint.complete": (s, a) => {
      if (!isManager(s)) return s;
      const done = completeSprint(s.sprints, s.tasks, a.id, a.moveTo, { today: today(), settings: s.wsSettings, newId: a.newId, now: now() });
      if (!done) return s;
      const tasks = { ...s.tasks };
      const out = new Set(done.out);
      for (const t of Object.values(s.tasks)) {
        if (t.sprintId === a.id || out.has(t.id)) tasks[t.id] = { ...t, sprints: [...(t.sprints ?? []), { id: a.id, out: out.has(t.id), status: t.status }] };
      }
      for (const id of done.moved) tasks[id] = { ...tasks[id], sprintId: done.target };
      // The record is the owner's to see (security.md F21); the server's copy replaces this one.
      const sprints = s.membership.role === "owner" ? done.list : done.list.map((x) => (x.id === a.id ? { ...x, doneStats: null } : x));
      return { ...s, sprints, tasks };
    },
    "sprint.moveTasks": (s, a) => (a.sprintId && !isOpen(s, a.sprintId) ? s : { ...s, tasks: moveTo(s, a.ids, a.sprintId) }),
    "task.setSprint": (s, a) => {
      const active = s.sprints.find((x) => x.status === "active");
      const before = s.tasks[a.id];
      if (!active || !before) return s;
      if (a.sprint === OUT_OF_SPRINT) return { ...s, tasks: { ...s.tasks, [a.id]: { ...before, sprintId: "", outOfSprint: active.id } } };
      if (a.sprint !== active.id) return s;
      return { ...s, tasks: { ...s.tasks, [a.id]: { ...before, sprintId: active.id, outOfSprint: "" } } };
    },
    "leave.set": (s, a) => {
      if (!canSetLeave(s.membership.role, s.me.id, a.userId)) return s;
      return { ...s, sprintTime: { ...s.sprintTime, daysOff: { ...s.sprintTime.daysOff, [a.userId]: withLeave(s.sprintTime.daysOff[a.userId], a.days, a.leave) } } };
    },
  };
}

/** Merges a committed result: the sprint list as returned, and the task rows. */
export function mergeSprintResult(s: S, result: unknown): S {
  const leave = result as Partial<LeaveResult> | null;
  if (leave && typeof leave.userId === "string" && Array.isArray(leave.days)) {
    return { ...s, sprintTime: { ...s.sprintTime, daysOff: { ...s.sprintTime.daysOff, [leave.userId]: leave.days } } };
  }
  const r = result as Partial<SprintResult> | null;
  if (!r?.sprints) return s;
  const tasks = { ...s.tasks };
  for (const t of r.tasks ?? []) if (tasks[t.id]) tasks[t.id] = t;
  return { ...s, sprints: r.sprints, tasks };
}

/** A store mutation for `name`: the optimistic apply, then the result as committed. */
export function sprintMutation<N extends SprintMutationName>(name: N, args: SprintArgs<N>): Mutation<S> {
  const apply = (s: S) => sprintApply()[name](s, args);
  return { name, args: args as Record<string, unknown>, apply, commit: (s, result) => mergeSprintResult(apply(s), result) };
}
