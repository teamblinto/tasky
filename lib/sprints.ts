// Sprint planning (feature-inventory B1.5; prototype model/sprints.js and
// model/sprintRules.js): working days, the draft checks, the load and
// capacity formulas, out-of-sprint work, outcomes and what completing a
// sprint records and moves. Pure: the client's selectors and optimistic
// applies and the server's mutations run the same code.
import { breakMinutesFor, estimateMinutes, formatDuration, parseDurationMinutes, pmEstimateByDay, workdayMinutes, workToTotalMinutes, type EstimateFields, type WorkSchedule } from "./estimates.ts";
import { dayMinutes, validPlanLimits, validSprintDays } from "./settings.ts";
import { inSprintDates, type Task } from "./tasks.ts";

export type SprintStatus = "planned" | "active" | "done";

/** One department's (or one person's) count of tasks and finished ones (sprints.js countByDept). */
export type DeptCount = { dept: string; total: number; done: number; people: { uid: string; total: number; done: number }[] };
export type OutcomeRecord = { id: string; name: string; status: string; steps: { id: string; name: string; status: string }[] };
/** What completing a sprint records (sprints.js sprintCounts + outcomes); older records may lack parts. */
export type DoneStats = { total: number; done: number; out?: number; outDone?: number; sprintDepts?: DeptCount[]; outDepts?: DeptCount[]; outcomes?: OutcomeRecord[] };

/** A sprint as the client store holds it. `doneStats` only for the owner (security.md F21). */
export type Sprint = {
  id: string;
  name: string;
  goal: string;
  status: SprintStatus;
  start: string;
  end: string;
  /** Days between start and end that don't count (holidays, off-sites); sorted, unique. Older rows: none. */
  excludedDays?: string[];
  createdAt: number;
  doneStats?: DoneStats | null;
};

/** Task detail's Sprint field value for unplanned work (stored as `out_of_sprint` = the sprint's id). */
export const OUT_OF_SPRINT = "out";

export const SPRINT_STATUS: Record<SprintStatus, { label: string; bg: string; fg: string }> = {
  planned: { label: "Planned", bg: "#F3F4F6", fg: "#374151" },
  active: { label: "Active", bg: "#E6F4FF", fg: "#0060AD" },
  done: { label: "Completed", bg: "#DCFCE7", fg: "#166534" },
};

// ---- Working days (Settings → Work schedule, Mon–Fri by default) -----------

const DAY = 86400000;
export const isIso = (d: unknown): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
const weekday = (iso: string) => new Date(iso + "T12:00:00Z").getUTCDay();

export const workDaysOf = (s: { workDays?: number[] } | null | undefined) => (s?.workDays?.length ? s.workDays : [1, 2, 3, 4, 5]);

// A sprint's excluded days are never working days: every count below (length,
// end date, capacity, load) goes through `counts`, so they apply everywhere.
const counts = (d: string, wd: readonly number[], off: ReadonlySet<string>) => wd.includes(weekday(d)) && !off.has(d);

/** `iso`, or the next working day after it (skipping `excluded` days). */
export function firstWorkDay(iso: string, wd: number[], excluded: readonly string[] = []): string {
  const off = new Set(excluded);
  let d = iso;
  for (let i = 0; i < 7 + off.size && !counts(d, wd, off); i++) d = addDays(d, 1);
  return d;
}

/** The last day of a sprint of `count` working days starting on `start` (`excluded` days don't count). */
export function endAfterWorkDays(start: string, count: number, wd: number[], excluded: readonly string[] = []): string {
  const off = new Set(excluded);
  let d = firstWorkDay(start, wd, excluded);
  for (let n = 1; n < count; ) {
    d = addDays(d, 1);
    if (counts(d, wd, off)) n++;
  }
  return d;
}

/** The working days from `start` to `end`, both included, without the `excluded` ones. */
export function workDates(start: string, end: string, wd: number[], excluded: readonly string[] = []): string[] {
  if (!isIso(start) || !isIso(end) || end < start) return [];
  const off = new Set(excluded);
  const dates: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) if (counts(d, wd, off)) dates.push(d);
  return dates;
}
export const workDaysBetween = (start: string, end: string, wd: number[], excluded: readonly string[] = []) => workDates(start, end, wd, excluded).length;

/** The most days a sprint can exclude (a sprint is at most ~3 months, sprintDraftError). */
export const MAX_EXCLUDED_DAYS = 93;

/**
 * The excluded days as stored: valid dates between `start` and `end` that
 * would otherwise be working days (`wd`), unique and sorted. Anything else
 * (outside the sprint after its dates moved, a weekend) is dropped, as it
 * would change nothing.
 */
export function normalizeExcluded(days: readonly string[] | undefined, start: string, end: string, wd: number[]): string[] {
  if (!days?.length || !isIso(start) || !isIso(end)) return [];
  return [...new Set(days)].filter((d) => isIso(d) && !Number.isNaN(Date.parse(d)) && d >= start && d <= end && wd.includes(weekday(d))).sort();
}

// ---- Sprint rules (Settings → Sprints; sprintRules.js) ---------------------

export const DEFAULT_SPRINT_DAYS = 10;
export const sprintDaysOf = (s: { sprintDays?: unknown } | null | undefined) => (validSprintDays(s?.sprintDays) ? (s!.sprintDays as number) : DEFAULT_SPRINT_DAYS);
export type PlanLimits = { min: number; max: number };
export const plannedLimits = (s: { planMin?: unknown; planMax?: unknown } | null | undefined): PlanLimits =>
  validPlanLimits(s?.planMin, s?.planMax) ? { min: s!.planMin as number, max: s!.planMax as number } : { min: 0, max: 100 };

/** "over" or "under" when `planned` is outside the limits of `capacity` (minutes), else "". By the whole percentage, as shown. */
export function plannedLevel(limits: PlanLimits, planned: number, capacity: number): "" | "over" | "under" {
  if (!capacity) return planned > 0 ? "over" : "";
  const pct = Math.round((planned / capacity) * 100);
  return pct > limits.max ? "over" : pct < limits.min ? "under" : "";
}

/** A person's own working minutes a day (part time, or full time with other hours); null: the Work schedule's (sprintRules.js:51). */
export function ownDayMinutes(s: { workHours?: Record<string, string>; fullHours?: Record<string, string> }, uid: string): number | null {
  const part = s.workHours?.[uid];
  return part === undefined ? dayMinutes(s.fullHours?.[uid]) : dayMinutes(part) || 0;
}

/** The Work schedule's working minutes on `weekday` (break taken off). */
export const fullTimeMinutes = (w: WorkSchedule, wd: number) => Math.max(0, workdayMinutes(w) - breakMinutesFor(w, wd));

/**
 * One person's time in a sprint (`dates`: its working days): the days they're
 * available (days off taken out) and their minutes on them, with each day's
 * proportional break time added as task estimates have it (so a full day is
 * the whole Work schedule day), keeping planned against capacity in the same
 * units (sprintRules.js personTime). `own`: their ownDayMinutes.
 */
export function personTime(w: WorkSchedule, own: number | null, daysOff: readonly string[] | undefined, dates: readonly string[]): { days: number; mins: number } {
  const off = new Set(daysOff ?? []);
  let days = 0;
  let mins = 0;
  for (const d of dates) {
    if (off.has(d)) continue;
    days += 1;
    mins += workToTotalMinutes(own ?? fullTimeMinutes(w, weekday(d)), w, d);
  }
  return { days, mins };
}

// ---- Drafts -----------------------------------------------------------------

export type SprintDraft = { name: string; goal?: string; start: string; end: string; excludedDays?: string[] };

/**
 * sprintDraftError (sprints.js:118): the message, or "" when it can be saved.
 * With the working days `wd`, excluded days must also leave at least one
 * working day.
 */
export function sprintDraftError(draft: Partial<SprintDraft> | null | undefined, wd?: number[]): string {
  if (!String(draft?.name || "").trim()) return "Give the sprint a name.";
  if (!isIso(draft!.start) || !isIso(draft!.end)) return "Choose a start date.";
  if (draft!.end < draft!.start) return "The end date must be on or after the start date.";
  if (daysBetween(draft!.start, draft!.end) > 92) return "A sprint can be at most 3 months long.";
  if ((draft!.excludedDays?.length ?? 0) > MAX_EXCLUDED_DAYS) return "Too many excluded days.";
  if (wd && draft!.excludedDays?.length && !workDaysBetween(draft!.start, draft!.end, wd, draft!.excludedDays)) return "Leave at least one working day in the sprint.";
  return "";
}

/** "Sprint N": one past the highest number in use (a workspace's first sprint may not be Sprint 1). */
export const nextSprintName = (list: readonly Pick<Sprint, "name">[]) =>
  "Sprint " + (Math.max(list.length, ...list.map((s) => Number(/^Sprint (\d{1,6})$/i.exec(s.name.trim())?.[1] ?? 0))) + 1);

/** A new sprint's default: starts after the last open sprint (or today), as long as Settings → Sprints says (sprints.js:220). */
export function newSprintDraft(list: readonly Pick<Sprint, "name" | "status" | "end">[], settings: { workDays?: number[]; sprintDays?: unknown }, today: string) {
  const last = list
    .filter((s) => s.status !== "done" && isIso(s.end))
    .map((s) => s.end)
    .sort()
    .pop();
  const start = firstWorkDay(last && last >= today ? addDays(last, 1) : today, workDaysOf(settings));
  return { name: nextSprintName(list), goal: "", start, days: sprintDaysOf(settings) };
}

/** Plan order: active, planned by start date (then created), then completed, newest first (sprints.js sprintsOf). */
export function sprintsOf<T extends Pick<Sprint, "status" | "start" | "end" | "createdAt">>(list: readonly T[]): T[] {
  const rank: Record<string, number> = { active: 0, planned: 1, done: 2 };
  return [...list].sort((a, b) => {
    if (rank[a.status] !== rank[b.status]) return (rank[a.status] ?? 1) - (rank[b.status] ?? 1);
    if (a.status === "done") return (b.end || "").localeCompare(a.end || "");
    return (a.start || "").localeCompare(b.start || "") || (a.createdAt || 0) - (b.createdAt || 0);
  });
}

// ---- Tasks in sprints -------------------------------------------------------

type SprintTask = Pick<Task, "parent" | "sprintId" | "outOfSprint" | "status" | "start" | "due" | "assignee" | "dept" | "name" | "outcome">;

/** A task's estimate in minutes with its proportional break time, as task lists and details show it. */
export function taskEstimate(task: Pick<Task, "estimate">): number {
  return estimateMinutes((task.estimate ?? {}) as EstimateFields);
}

/** A manager's own time on a task (entered as working time) with each of its days' (no due date: `day`'s) proportional break time. */
export function managerEstimate(task: Pick<Task, "pmEstimate" | "pmEstimateDays" | "due" | "start">, w: WorkSchedule, day: string): number {
  const days = Object.entries(pmEstimateByDay(task));
  if (days.length) return days.reduce((sum, [d, m]) => sum + workToTotalMinutes(m, w, d), 0);
  const mins = parseDurationMinutes(task.pmEstimate);
  return mins ? workToTotalMinutes(mins, w, task.due || day) : 0;
}

/** Who may change `userId`'s leave (their days off): themselves, or an owner or manager. */
export const canSetLeave = (role: string, me: string, userId: string) => me === userId || role === "owner" || role === "manager";

/** "54h" / "54h 30m", "0h" for none (sprints.js label). */
export const hoursOf = (mins: number) => formatDuration(Math.round(mins || 0)) || "0h";

const isDone = (t: Pick<Task, "status">) => t.status === "done";

/** Whether `task` is sprint `sp`'s out-of-sprint work (`ids`: every sprint's id; sprints.js:215). */
export const isOutOfSprint = (task: SprintTask, sp: Pick<Sprint, "id" | "status" | "start" | "end">, ids: ReadonlySet<string>) =>
  !(task.sprintId && ids.has(task.sprintId)) && (task.outOfSprint === sp.id || (sp.status === "active" && task.status !== "done" && inSprintDates(task, sp)));

/**
 * Task detail's Sprint field: what the task's sprint reads and the menu value
 * it matches (the active sprint, OUT_OF_SPRINT, else no option). Its own sprint
 * first, then the active sprint's out-of-sprint mark, then the last completed
 * sprint it was part of. Null: no sprint to show and none to pick.
 */
export function sprintField(task: Pick<Task, "sprintId" | "outOfSprint" | "sprints" | "status" | "start" | "due">, sprints: readonly Pick<Sprint, "id" | "name" | "status" | "start" | "end">[]): { value: string; label: string; filled: boolean } | null {
  const byId = new Map(sprints.map((s) => [s.id, s]));
  const current = byId.get(task.sprintId);
  if (current) return { value: current.id, label: current.name, filled: true };
  const active = sprints.find((s) => s.status === "active");
  const past = (task.sprints ?? []).filter((r) => byId.has(r.id));
  const lastIn = past.filter((r) => !r.out).pop();
  // Work carried out of a sprint keeps showing it beside a later out-of-sprint mark.
  const out = (name: string) => (lastIn ? byId.get(lastIn.id)!.name + " · " : "") + `Out of sprint (${name})`;
  if (active && task.outOfSprint === active.id) return { value: OUT_OF_SPRINT, label: out(active.name), filled: true };
  const last = past[past.length - 1];
  if (last) return { value: "", label: last.out ? out(byId.get(last.id)!.name) : byId.get(last.id)!.name, filled: true };
  const mark = byId.get(task.outOfSprint);
  if (mark) return { value: "", label: out(mark.name), filled: true };
  if (active && task.status !== "done" && inSprintDates(task, active)) return { value: OUT_OF_SPRINT, label: out(active.name), filled: true };
  return active ? { value: "", label: "Empty", filled: false } : null;
}

/** Counts by department ("" = none) and in each by person ("" = unassigned); the most tasks first. */
export function countByDept(tasks: readonly SprintTask[]): DeptCount[] {
  const depts = new Map<string, { dept: string; total: number; done: number; people: Map<string, { uid: string; total: number; done: number }> }>();
  for (const task of tasks) {
    const dept = task.dept || "";
    if (!depts.has(dept)) depts.set(dept, { dept, total: 0, done: 0, people: new Map() });
    const d = depts.get(dept)!;
    d.total += 1;
    if (isDone(task)) d.done += 1;
    const uid = task.assignee || "";
    if (!d.people.has(uid)) d.people.set(uid, { uid, total: 0, done: 0 });
    const p = d.people.get(uid)!;
    p.total += 1;
    if (isDone(task)) p.done += 1;
  }
  return [...depts.values()]
    .map((d) => ({ dept: d.dept, total: d.total, done: d.done, people: [...d.people.values()].sort((a, b) => b.total - a.total) }))
    .sort((a, b) => b.total - a.total || a.dept.localeCompare(b.dept));
}

/** Counts of a sprint's tasks and its out-of-sprint ones, also by department and person. */
export const sprintCounts = (tasks: readonly SprintTask[], outTasks: readonly SprintTask[]) => ({
  total: tasks.length,
  done: tasks.filter(isDone).length,
  out: outTasks.length,
  outDone: outTasks.filter(isDone).length,
  sprintDepts: countByDept(tasks),
  outDepts: countByDept(outTasks),
});

/** Whether `task` is a main task marked as an outcome of sprint `sprintId` (sprints.js:192). */
export const isOutcomeOf = (task: SprintTask, sprintId: string, tasks: Readonly<Record<string, unknown>>) =>
  !!task.outcome && task.sprintId === sprintId && !(task.parent && tasks[task.parent]);

/** The outcomes `mains` with their steps: the subtasks, at any level, in the sprint (`inIt`: its task ids). */
export function outcomeTree(mains: readonly string[], inIt: readonly string[], tasks: Readonly<Record<string, Pick<Task, "parent"> | undefined>>) {
  const outcomes = new Map(mains.map((id) => [id, { id, steps: [] as string[] }]));
  for (const id of inIt) {
    const seen = new Set([id]);
    for (let up = tasks[id]?.parent; up && !seen.has(up); up = tasks[up]?.parent) {
      seen.add(up);
      outcomes.get(up)?.steps.push(id);
    }
  }
  return [...outcomes.values()];
}

/**
 * Completing sprint `id` (sprints.js:585-634): what it records and where
 * its unfinished tasks go. `tasks`: every live task of the workspace (the
 * server) or of the caller's projects (the client's optimistic copy).
 * `moveTo`: a planned sprint's id, "" for the backlog, or "new" for a new
 * sprint right after this one, made with `newId`. `out`: its out-of-sprint
 * tasks. Returns null when the
 * sprint isn't active.
 */
export function completeSprint(
  list: readonly Sprint[],
  tasks: Readonly<Record<string, Task>>,
  id: string,
  moveTo: string,
  opts: { today: string; settings: { workDays?: number[]; sprintDays?: unknown }; newId: string; now: number },
): { list: Sprint[]; fresh: Sprint | null; target: string; moved: string[]; out: string[]; doneStats: DoneStats } | null {
  const sp = list.find((s) => s.id === id);
  if (!sp || sp.status !== "active") return null;
  const wd = workDaysOf(opts.settings);
  const ids = new Set(list.map((s) => s.id));
  let next = [...list];
  let target = moveTo;
  let fresh: Sprint | null = null;
  if (moveTo === "new") {
    // The same number of working days as this sprint had (its excluded days didn't count).
    const count = workDaysBetween(sp.start, sp.end, wd, sp.excludedDays) || sprintDaysOf(opts.settings);
    const start = firstWorkDay(addDays(isIso(sp.end) && sp.end >= opts.today ? sp.end : opts.today, 1), wd);
    fresh = { id: opts.newId, name: nextSprintName(list), goal: "", start, end: endAfterWorkDays(start, count, wd), excludedDays: [], status: "planned", createdAt: opts.now };
    next = [...next, fresh];
    target = fresh.id;
  } else if (target && !list.some((x) => x.id === target && x.status === "planned")) target = "";
  const all = Object.values(tasks);
  const inIt = all.filter((t) => t.sprintId === id);
  const outTasks = all.filter((t) => isOutOfSprint(t, sp, ids));
  const was = (t: Task | undefined, tid: string) => ({ id: tid, name: t?.name || "Untitled task", status: t?.status || "todo" });
  const doneStats: DoneStats = {
    ...sprintCounts(inIt, outTasks),
    outcomes: outcomeTree(
      inIt.filter((t) => isOutcomeOf(t, id, tasks)).map((t) => t.id),
      inIt.map((t) => t.id),
      tasks,
    ).map((o) => ({ ...was(tasks[o.id], o.id), steps: o.steps.map((s) => was(tasks[s], s)) })),
  };
  const moved = inIt.filter((t) => t.status !== "done").map((t) => t.id);
  next = next.map((x) => (x.id === id ? { ...x, status: "done" as const, doneStats } : x));
  return { list: next, fresh, target, moved, out: outTasks.map((t) => t.id), doneStats };
}
