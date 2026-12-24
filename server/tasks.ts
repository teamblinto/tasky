// Task mutations (Phase 5): create, edit and complete, move, convert to a
// subtask or a parent, delete to Trash, the Priority List, and status-list
// edits. Each checks server/policy.ts (canTask: the task's project, by id
// only, F11) inside the transaction, sets the server-owned fields itself
// (security.md §8.3), records task history in `activity` (model/history.js
// recordActivity), and emits {type,id,op} events routed to the task's
// project (a move: the old and the new one), published after commit.
// Input schemas and the client's optimistic applies: lib/taskMutations.ts;
// the domain rules both run: lib/tasks.ts, lib/repeat.ts.
import { and, eq, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { nextOccurrence } from "../lib/repeat.ts";
import { syncTaskEstimate } from "../lib/estimates.ts";
import { richTextToPlain, safeUrl, sanitizeRichHtml } from "../lib/richText.ts";
import { wsSettingsOf } from "../lib/settings.ts";
import { templateNameTaken } from "../lib/statusEditor.ts";
import { TASK_SCHEMAS, validStatusList, type TaskResult } from "../lib/taskMutations.ts";
import { validRepoStages } from "../lib/workflow.ts";
import {
  asStatusList,
  canNestUnder,
  normalizeStatusList,
  projectStatuses,
  statusForPlacement,
  subtreeIds,
  taskFromRow,
  withOpenSprint,
  withOutOfSprint,
  isOpenSprint,
  withParentSprint,
  type SprintLite,
  type Status,
  type StatusPlaces,
  type StatusTemplate,
  type Task,
} from "../lib/tasks.ts";
import type { AppEvent, Route } from "./events.ts";
import { defineMutation, type Emit, type Tx } from "./mutation.ts";
import { canPlace, canTask, HttpError, isProjectMember, loadAccessData, type MemberCtx, type PlaceData, type Role, type TaskAction } from "./policy.ts";
import { cancelRuns, holdWorkflow, holdWorkspace, lockWorkflows, runsAfterStatus } from "./runState.ts";
import { loadTasks, TASK_COLUMNS } from "./snapshot.ts";
import { notifier, type Notify } from "./notify.ts";
import { loadTaskDetail } from "./taskDetail.ts";
import { DETAIL_SCHEMAS, pmEstimateInput, type DetailResult } from "../lib/taskDetail.ts";

const forbidden = () => new HttpError(403, "forbidden");
const notFound = () => new HttpError(404, "not_found");

const ev = (type: AppEvent["type"], id: string, op: AppEvent["op"]): AppEvent => ({ type, id, op });
/** Whoever can open one of these projects now (or could before: the bus keeps the old visible set). */
const atProjects = (...ids: string[]): Route => ({ places: [...new Set(ids)].map((id) => ({ type: "project" as const, id })) });

/** "Today" in the workspace's time zone (architecture §4.2 `timezone`). */
export function todayIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** When `date` starts in `timeZone`: 01:00 where its clocks go forward at midnight. */
export function dayStart(date: string, timeZone: string): Date {
  const utc = Date.parse(`${date}T00:00:00Z`);
  // The zone's clock read as if it were UTC, minus the real time: its offset then.
  const offset = (at: number) => {
    const day = new Date(at);
    return Date.parse(`${todayIn(timeZone, day)}T${timeIn(timeZone, day)}:00Z`) - Math.floor(at / 60_000) * 60_000;
  };
  // Twice: the offset at UTC midnight may not be the one at local midnight (a clock change).
  const start = new Date(utc - offset(utc - offset(utc)));
  return todayIn(timeZone, start) < date ? new Date(start.getTime() + 3_600_000) : start;
}

/** "HH:MM" on the clock in `timeZone`. */
export const timeIn = (timeZone: string, at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

/** What every task write reads: access data, roles, status lists, sprints, settings. */
export type World = {
  data: PlaceData;
  roles: Map<string, Role>;
  places: StatusPlaces;
  sprints: SprintLite[];
  subtaskLevels: unknown;
  timezone: string;
};

export async function loadWorld(tx: Tx, ctx: Pick<MemberCtx, "workspaceId">): Promise<World> {
  const data = await loadAccessData(ctx.workspaceId, tx);
  const [ws] = await tx
    .select({ settings: schema.workspaces.settings, statuses: schema.workspaces.statuses, timezone: schema.workspaces.timezone })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, ctx.workspaceId));
  const live = (t: typeof schema.spaces | typeof schema.folders | typeof schema.projects) => and(eq(t.workspaceId, ctx.workspaceId), isNull(t.deletedAt));
  const spaces = await tx.select({ id: schema.spaces.id, statuses: schema.spaces.statuses }).from(schema.spaces).where(live(schema.spaces));
  const folders = await tx.select({ id: schema.folders.id, statuses: schema.folders.statuses }).from(schema.folders).where(live(schema.folders));
  const projects = await tx.select({ id: schema.projects.id, statuses: schema.projects.statuses }).from(schema.projects).where(live(schema.projects));
  const lists = (rows: { id: string; statuses: unknown }[]) => new Map(rows.map((r) => [r.id, asStatusList(r.statuses)]));
  const sl = lists(spaces);
  const fl = lists(folders);
  const pl = lists(projects);
  const memberRows = await tx
    .select({ userId: schema.memberships.userId, role: schema.memberships.role })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.status, "active")));
  const sprints = await tx
    .select({ id: schema.sprints.id, status: schema.sprints.status, start: schema.sprints.start, end: schema.sprints.end })
    .from(schema.sprints)
    .where(eq(schema.sprints.workspaceId, ctx.workspaceId));
  return {
    data,
    roles: new Map(memberRows.filter((m) => m.userId).map((m) => [m.userId!, m.role as Role])),
    places: {
      workspaceStatuses: asStatusList(ws?.statuses),
      spaces: data.spaces.map((s) => ({ id: s.id, statuses: sl.get(s.id) ?? null })),
      folders: data.folders.map((f) => ({ id: f.id, spaceId: f.spaceId, statuses: fl.get(f.id) ?? null })),
      projects: data.projects.map((p) => ({ ...p, statuses: pl.get(p.id) ?? null })),
    },
    sprints: sprints.map((s) => ({ id: s.id, status: s.status, start: s.start ?? "", end: s.end ?? "" })),
    subtaskLevels: (ws?.settings as { subtaskLevels?: unknown } | null)?.subtaskLevels,
    timezone: ws?.timezone ?? "UTC",
  };
}

export const actorOf = (ctx: MemberCtx) => ({ role: ctx.role, userId: ctx.userId });

function allowTask(ctx: MemberCtx, w: World, action: TaskAction, projectId: string, to?: string) {
  if (!canTask(actorOf(ctx), action, projectId, w.data, to)) throw forbidden();
}

/**
 * A live task of this workspace in a project the caller can open, or 404:
 * a task they can't read answers as if it didn't exist, so its id is never
 * confirmed (security.md §6.5). `lock` holds the task row until commit, so
 * what is read is what the change starts from. Never `for update`: rows that
 * point at the task (history, notifications, runs) must still go in.
 */
export async function loadTask(tx: Tx, ctx: MemberCtx, w: World, id: string, opts: { lock?: boolean } = {}): Promise<Task> {
  // A statement of its own: the read after it sees what was committed while it waited.
  if (opts.lock) await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.id, id), eq(schema.tasks.workspaceId, ctx.workspaceId))).for("no key update");
  const [row] = await tx
    .select(TASK_COLUMNS)
    .from(schema.tasks)
    .where(and(eq(schema.tasks.id, id), eq(schema.tasks.workspaceId, ctx.workspaceId), isNull(schema.tasks.deletedAt)));
  if (!row || !canTask(actorOf(ctx), "view", row.projectId, w.data)) throw notFound();
  return taskFromRow(row);
}

/** The project's live tasks (id and parent): what depth and subtree checks read. */
async function projectTree(tx: Tx, ctx: MemberCtx, projectId: string): Promise<Record<string, { id: string; parent: string }>> {
  const rows = await tx
    .select({ id: schema.tasks.id, parentId: schema.tasks.parentId })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.workspaceId, ctx.workspaceId), eq(schema.tasks.projectId, projectId), isNull(schema.tasks.deletedAt)));
  return Object.fromEntries(rows.map((r) => [r.id, { id: r.id, parent: r.parentId ?? "" }]));
}

/** Holds these tasks until commit. Locked in `seq` order, as every loop that writes several tasks goes, so two can't deadlock. */
export async function lockTasks(tx: Tx, where: SQL): Promise<void> {
  await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(where).orderBy(schema.tasks.seq).for("no key update");
}

/** A project's live tasks whose status isn't one of `ids`. */
export const statusGone = (projectId: string, ids: string[]) => and(eq(schema.tasks.projectId, projectId), isNull(schema.tasks.deletedAt), sql`not (${schema.tasks.status} = any(${sql.param(ids)}::text[]))`)!;

/** Loads a task as loadTask does, holding it and its subtasks until commit. */
async function lockSubtree(tx: Tx, ctx: MemberCtx, w: World, id: string): Promise<Task> {
  const t = await loadTask(tx, ctx, w, id);
  const ids = subtreeIds(await projectTree(tx, ctx, t.projectId), id);
  await lockTasks(tx, inArray(schema.tasks.id, ids));
  // Read again: what was committed while it waited.
  return loadTask(tx, ctx, w, id);
}

/** The DB columns for (part of) a store Task. */
export function columns(t: Partial<Task>): Partial<typeof schema.tasks.$inferInsert> {
  const out: Partial<typeof schema.tasks.$inferInsert> = {};
  const nul = (v: string) => (v === "" ? null : v);
  if (t.projectId !== undefined) out.projectId = t.projectId;
  if (t.parent !== undefined) out.parentId = nul(t.parent);
  if (t.name !== undefined) out.name = t.name;
  if (t.status !== undefined) out.status = t.status;
  if (t.priority !== undefined) out.priority = t.priority;
  if (t.assignee !== undefined) out.assigneeId = nul(t.assignee);
  if (t.pm !== undefined) out.pmId = nul(t.pm);
  if (t.dept !== undefined) out.dept = t.dept;
  if (t.due !== undefined) out.due = nul(t.due);
  if (t.start !== undefined) out.start = nul(t.start);
  if (t.startTime !== undefined) out.startTime = t.startTime;
  if (t.time !== undefined) out.time = t.time;
  if (t.estimate !== undefined) out.estimate = t.estimate;
  if (t.repeat !== undefined) out.repeat = t.repeat;
  if (t.sprintId !== undefined) out.sprintId = nul(t.sprintId);
  if (t.outOfSprint !== undefined) out.outOfSprint = nul(t.outOfSprint);
  if (t.outcome !== undefined) out.outcome = t.outcome;
  if (t.completedAt !== undefined) out.completedAt = nul(t.completedAt);
  return out;
}

/** Only the fields that differ. */
export function diff(before: Task, after: Task): Partial<Task> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(after) as (keyof Task)[]) if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = after[k];
  return out as Partial<Task>;
}

/** A history line; `record` adds who made it. */
type Line = { taskId: string; type: string; from?: unknown; to?: unknown; subId?: string; at: Date };
const FIELD_EVENTS = ["status", "assignee", "pm", "due", "start", "priority", "name"] as const;

/** History lines for a change (recordActivity, history.js:224-300): the fields shown, subtasks done, project moves. */
function activityFor(before: Task, after: Task, opts: { repeated: boolean; parentLive: boolean; at: Date }): Line[] {
  const rows: Line[] = [];
  const push = (taskId: string, e: Omit<Line, "taskId" | "at">) => rows.push({ taskId, ...e, at: opts.at });
  for (const field of FIELD_EVENTS) {
    if (opts.repeated && (field === "status" || field === "due" || field === "start")) continue;
    if ((before[field] || "") !== (after[field] || "")) push(before.id, { type: field, from: before[field] || "", to: after[field] || "" });
  }
  if (opts.repeated) {
    if (before.status !== "done") push(before.id, { type: "status", from: before.status || "", to: "done" });
    push(before.id, { type: "repeat", to: "" });
  }
  if (after.parent && opts.parentLive && (opts.repeated || (before.status !== "done" && after.status === "done"))) {
    push(after.parent, { type: "subdone", to: after.name, subId: before.id });
  }
  if (before.projectId !== after.projectId) push(before.id, { type: "project", from: before.projectId, to: after.projectId });
  return rows;
}

export async function record(tx: Tx, by: By, lines: Line[]) {
  if (lines.length) await tx.insert(schema.activity).values(lines.map((l) => ({ id: createId(), workspaceId: by.workspaceId, actorId: by.userId || null, runId: by.runId ?? null, ...l })));
}

/**
 * Inserts `copy`, the next time of repeating task `sourceId` (its description,
 * links, block note and manager estimate go with it), and its "created" line.
 * Completing a task (task.update) and the `repeats` job (nobody) share it.
 */
export async function insertRepeatCopy(tx: Tx, by: By, sourceId: string, copy: Task, at: Date): Promise<void> {
  const [src] = await tx.select({ descHtml: schema.tasks.descHtml, descText: schema.tasks.descText, links: schema.tasks.links, blockNoteHtml: schema.tasks.blockNoteHtml, pmEstimate: schema.tasks.pmEstimate }).from(schema.tasks).where(eq(schema.tasks.id, sourceId));
  await tx.insert(schema.tasks).values({ ...(columns(copy) as typeof schema.tasks.$inferInsert), id: copy.id, workspaceId: by.workspaceId, ...src, createdBy: by.userId || null });
  await record(tx, by, [{ taskId: copy.id, type: "created", to: { repeat: true }, at }]);
}

/** The committed rows to hand back (the client merges them, lib/taskMutations.ts mergeTaskResult). */
export async function rowsOf(tx: Tx, ctx: MemberCtx, w: World, ids: string[]): Promise<Task[]> {
  const visible = w.data.projects.filter((p) => canTask(actorOf(ctx), "view", p.id, w.data)).map((p) => p.id);
  return Object.values(await loadTasks(tx, ctx, visible, ids));
}

function assertMembers(w: World, projectId: string, people: (string | undefined)[]) {
  for (const uid of people) if (uid !== undefined && uid !== "" && !isProjectMember(w.roles.get(uid), uid, projectId, w.data)) throw forbidden();
}

const cleanLinks = (links: { url: string; title: string }[]) =>
  links.flatMap((l) => {
    const url = safeUrl(l.url);
    return url ? [{ url, title: l.title.trim() }] : [];
  });

/**
 * The Inbox rows a task change makes (TaskyModel.js:1349-1368): the new
 * assignee; the assignee and the manager on a status change; the assignee
 * on a due date change. notify() drops yourself, people who can't open the
 * project and kinds turned off.
 */
export async function notifyTaskChange(notify: Notify, w: World, before: Task | null, after: Task) {
  const base = { taskId: after.id, projectId: after.projectId };
  if (after.assignee && (!before || before.assignee !== after.assignee)) await notify({ ...base, to: after.assignee, kind: "assign", text: "assigned this task to you" });
  if (!before) return;
  if (before.status !== after.status) {
    const name = projectStatuses(w.places, after.projectId).find((s) => s.id === after.status)?.name || after.status;
    for (const to of new Set([after.assignee, after.pm])) await notify({ ...base, to, kind: "status", text: `changed status to ${name}` });
  }
  if (before.due !== after.due) await notify({ ...base, to: after.assignee, kind: "due", text: after.due ? `set the due date to ${after.due}` : "removed the due date" });
}

/** Who made a change: a person, or "" for nobody: Claude (with its run) or the `repeats` job. */
export type By = { workspaceId: string; userId: string; runId?: string };

/**
 * Writes a task change and everything that follows from it: completion and
 * its next copy, history, notifications and events. `before` is the task as
 * loaded with `lock`, `after` what was asked for (already checked). `userId`
 * "" means Claude here: the notifications say so. Returns the task as saved
 * and its next copy.
 */
export async function writeTaskChange(tx: Tx, w: World, emit: Emit, before: Task, after: Task, by: By, opts: { copyId?: string } = {}): Promise<{ after: Task; copy: Task | null }> {
  // What was asked for, before a repeat moves the dates on: what notifications describe.
  const requested = after;
  const now = new Date();
  let copy: Task | null = null;
  let lastDone: string | undefined;
  let repeated = false;
  if (before.status !== "done" && after.status === "done") {
    const today = todayIn(w.timezone, now);
    after = { ...after, completedAt: today };
    const rp = nextOccurrence(after, today);
    if (rp) {
      repeated = true;
      const { lastDone: ld, ...task } = rp.task;
      lastDone = ld;
      after = task;
      if (rp.copy) copy = { ...withOpenSprint(rp.copy, w.sprints), id: opts.copyId ?? createId() };
    }
  }
  const changed = diff(before, after);
  if (Object.keys(changed).length || lastDone) {
    await tx
      .update(schema.tasks)
      .set({ ...columns(changed), ...(lastDone ? { lastDone } : {}) })
      .where(eq(schema.tasks.id, before.id));
  }
  const [parentRow] = after.parent ? await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.id, after.parent), isNull(schema.tasks.deletedAt))) : [];
  const lines = activityFor(before, after, { repeated, parentLive: !!parentRow, at: now });
  if (copy) {
    await insertRepeatCopy(tx, by, before.id, copy, now);
    emit(ev("task", copy.id, "new"), atProjects(copy.projectId));
  }
  await record(tx, by, lines);
  await notifyTaskChange(await notifier(tx, by, w.data, emit, { ai: !by.userId }), w, before, requested);
  emit(ev("task", before.id, "upd"), atProjects(before.projectId));
  if (lines.some((l) => l.type === "subdone")) emit(ev("task", after.parent, "upd"), atProjects(before.projectId));
  return { after, copy };
}

// ---------------------------------------------------------------------------

/**
 * A sprint picked in CreateTaskDialog must be one of the workspace's open
 * sprints, as for sprint.moveTasks (whoever may create the task may put it in
 * a sprint, a task edit); otherwise 409 and nothing is created.
 * Emits: task new (the task's project).
 */
const taskCreate = defineMutation({
  name: "task.create",
  scope: "workspace",
  schema: TASK_SCHEMAS["task.create"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    await holdWorkflow(tx, ctx.workspaceId, input.projectId);
    const w = await loadWorld(tx, ctx);
    allowTask(ctx, w, "create", input.projectId);
    assertMembers(w, input.projectId, [input.assignee, input.pm]);
    if (input.sprintId && !isOpenSprint(w.sprints, input.sprintId)) throw new HttpError(409, "conflict");
    let parent: Task | undefined;
    if (input.parent) {
      parent = await loadTask(tx, ctx, w, input.parent);
      if (parent.projectId !== input.projectId) throw new HttpError(400, "invalid");
      const tree = await projectTree(tx, ctx, input.projectId);
      tree[input.id] = { id: input.id, parent: "" };
      if (!canNestUnder(tree, input.id, input.parent, w.subtaskLevels)) throw new HttpError(409, "too_deep");
    }
    let t: Task = {
      id: input.id,
      projectId: input.projectId,
      parent: input.parent,
      name: input.name.trim(),
      status: statusForPlacement(input.status, projectStatuses(w.places, input.projectId)),
      priority: input.priority,
      assignee: input.assignee,
      pm: input.pm,
      dept: input.dept.trim(),
      due: input.due,
      start: input.start,
      startTime: input.startTime,
      time: input.time,
      estimate: input.estimate,
      repeat: input.repeat,
      sprintId: input.sprintId ?? "",
      outOfSprint: "",
      outcome: null,
      completedAt: "",
    };
    t = withOutOfSprint(withParentSprint(t, parent, w.sprints), undefined, w.sprints);
    const descHtml = sanitizeRichHtml(input.descHtml);
    await tx.insert(schema.tasks).values({
      ...(columns(t) as typeof schema.tasks.$inferInsert),
      id: t.id,
      workspaceId: ctx.workspaceId,
      links: cleanLinks(input.links),
      descHtml,
      descText: richTextToPlain(descHtml),
      // A reason is kept only for a Blocked task (shown and edited only then).
      blockNoteHtml: t.status === "blocked" && input.blockNoteHtml ? sanitizeRichHtml(input.blockNoteHtml) || null : null,
      createdBy: ctx.userId,
    });
    // "added subtask “X”" on the parent; creation itself is shown from created_by/at (history.js:236-245).
    if (parent) await record(tx, ctx, [{ taskId: parent.id, type: "subtask", to: t.name, subId: t.id, at: new Date() }]);
    await notifyTaskChange(await notifier(tx, ctx, w.data, emit), w, null, t);
    await runsAfterStatus(tx, emit, w, { workspaceId: ctx.workspaceId, before: null, after: t, by: ctx, start: true });
    emit(ev("task", t.id, "new"), atProjects(t.projectId));
    if (parent) emit(ev("task", parent.id, "upd"), atProjects(t.projectId));
    return { tasks: await rowsOf(tx, ctx, w, [t.id]), removed: [] };
  },
});

/** Emits: task upd; task new for a repeat's next copy. */
const taskUpdate = defineMutation({
  name: "task.update",
  scope: "workspace",
  schema: TASK_SCHEMAS["task.update"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    if (input.patch.status !== undefined) await holdWorkflow(tx, ctx.workspaceId, sql`(select ${schema.tasks.projectId} from ${schema.tasks} where ${schema.tasks.id} = ${input.id})`);
    const w = await loadWorld(tx, ctx);
    const before = await loadTask(tx, ctx, w, input.id, { lock: true });
    allowTask(ctx, w, "edit", before.projectId);
    const p = input.patch;
    // Sent late, after the task moved on (lib/taskMutations.ts `from`).
    if (p.status !== undefined && input.from !== undefined && ![input.from, p.status].flat().includes(before.status)) {
      const [on] = await tx.select({ id: schema.projectWorkflows.projectId }).from(schema.projectWorkflows).where(and(eq(schema.projectWorkflows.projectId, before.projectId), eq(schema.projectWorkflows.enabled, true)));
      if (on) throw new HttpError(409, "conflict");
    }
    // Assigning someone: an active member who can open the project (TM:902-915).
    assertMembers(w, before.projectId, [p.assignee !== before.assignee ? p.assignee : undefined, p.pm !== before.pm ? p.pm : undefined]);
    let after: Task = { ...before, ...(p as Partial<Task>) };
    if (p.name !== undefined) after.name = p.name.trim();
    if (p.dept !== undefined) after.dept = p.dept.trim();
    // An unknown status is undone (TM:1335-1343).
    if (p.status !== undefined && !projectStatuses(w.places, before.projectId).some((s) => s.id === p.status)) after.status = before.status;
    after = syncTaskEstimate(withOutOfSprint(after, before, w.sprints), before);
    const { after: saved, copy } = await writeTaskChange(tx, w, emit, before, after, ctx, { copyId: input.copyId });
    // Completing never starts a run, also when the task repeats and reopens.
    await runsAfterStatus(tx, emit, w, { workspaceId: ctx.workspaceId, before, after: saved, by: ctx, start: after.status !== "done" });
    return { tasks: await rowsOf(tx, ctx, w, [before.id, ...(copy ? [copy.id] : [])]), removed: [] };
  },
});

/** Emits: task upd for the task and each subtask, to the old and the new project. */
const taskMove = defineMutation({
  name: "task.move",
  scope: "workspace",
  schema: TASK_SCHEMAS["task.move"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    await holdWorkflow(tx, ctx.workspaceId, input.projectId);
    const w = await loadWorld(tx, ctx);
    const root = await lockSubtree(tx, ctx, w, input.id);
    allowTask(ctx, w, "move", root.projectId, input.projectId);
    if (root.projectId === input.projectId) return { tasks: [], removed: [] };
    const tree = await projectTree(tx, ctx, root.projectId);
    const ids = subtreeIds(tree, root.id);
    const list = projectStatuses(w.places, input.projectId);
    const now = new Date();
    const lines: Line[] = [];
    const moving = await loadTasks(tx, ctx, [root.projectId], ids);
    // A status the new project lacks becomes To Do, and that notifies as any change does (TM:1335-1360).
    const notify = await notifier(tx, ctx, w.data, emit);
    for (const before of Object.values(moving)) {
      // Someone who can't open the new project is replaced by the mover (TM:885-901).
      const keep = (uid: string) => (uid && isProjectMember(w.roles.get(uid), uid, input.projectId, w.data) ? uid : ctx.userId);
      const after: Task = {
        ...before,
        projectId: input.projectId,
        parent: before.id === root.id ? "" : before.parent,
        status: statusForPlacement(before.status, list),
        assignee: keep(before.assignee),
        pm: keep(before.pm),
      };
      await tx.update(schema.tasks).set(columns(diff(before, after))).where(eq(schema.tasks.id, before.id));
      lines.push(...activityFor(before, after, { repeated: false, parentLive: false, at: now }));
      await notifyTaskChange(notify, w, before, after);
      emit(ev("task", before.id, "upd"), atProjects(root.projectId, input.projectId));
    }
    await record(tx, ctx, lines);
    // Its subtasks' runs too; only the task itself can start one.
    await cancelRuns(tx, emit, inArray(schema.aiRuns.taskId, ids));
    const after = { ...root, projectId: input.projectId, parent: "", status: statusForPlacement(root.status, list) };
    await runsAfterStatus(tx, emit, w, { workspaceId: ctx.workspaceId, before: null, after, by: ctx, start: true });
    return { tasks: await rowsOf(tx, ctx, w, ids), removed: [] };
  },
});

/** Convert to subtask / to parent task (security.md F18: checked like a move). Emits: task upd. */
const taskSetParent = defineMutation({
  name: "task.setParent",
  scope: "workspace",
  schema: TASK_SCHEMAS["task.setParent"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    await holdWorkspace(tx, ctx.workspaceId);
    const w = await loadWorld(tx, ctx);
    const t = await loadTask(tx, ctx, w, input.id, { lock: true });
    const parent = input.parent ? await loadTask(tx, ctx, w, input.parent) : undefined;
    allowTask(ctx, w, "setParent", t.projectId, parent?.projectId);
    // The old parent's project is the task's own; it was checked above.
    if (t.parent === input.parent) return { tasks: [], removed: [] };
    if (parent && !canNestUnder(await projectTree(tx, ctx, t.projectId), t.id, parent.id, w.subtaskLevels)) throw new HttpError(409, "too_deep");
    const after = withParentSprint({ ...t, parent: input.parent }, parent, w.sprints);
    await tx.update(schema.tasks).set(columns(diff(t, after))).where(eq(schema.tasks.id, t.id));
    await runsAfterStatus(tx, emit, w, { workspaceId: ctx.workspaceId, before: t, after, by: ctx, start: false });
    emit(ev("task", t.id, "upd"), atProjects(t.projectId));
    return { tasks: await rowsOf(tx, ctx, w, [t.id]), removed: [] };
  },
});

/**
 * Delete: the task and its subtasks go to Trash as one entry, in one batch
 * (TMB:4683-4700; TM:1169-1222), keeping the deleter's Priority List
 * positions and favourites for a restore. Emits: task del for each.
 */
const taskDelete = defineMutation({
  name: "task.delete",
  scope: "workspace",
  schema: TASK_SCHEMAS["task.delete"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    const w = await loadWorld(tx, ctx);
    const root = await lockSubtree(tx, ctx, w, input.id);
    allowTask(ctx, w, "delete", root.projectId);
    const ids = subtreeIds(await projectTree(tx, ctx, root.projectId), root.id);
    const batch = createId();
    const now = new Date();
    const mine = and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId));
    const [me] = await tx.select({ order: schema.memberships.priorityOrder }).from(schema.memberships).where(mine);
    const favs = await tx
      .select({ id: schema.favorites.targetId })
      .from(schema.favorites)
      .where(and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.userId, ctx.userId), eq(schema.favorites.targetType, "task"), inArray(schema.favorites.targetId, ids)));
    const trashId = createId();
    await tx.insert(schema.trash).values({
      id: trashId,
      workspaceId: ctx.workspaceId,
      type: "task",
      rootId: root.id,
      name: root.name,
      projectId: root.projectId,
      ownerId: ctx.userId,
      deletedBy: ctx.userId,
      deletedAt: now,
      deletedBatch: batch,
      priorityIds: (me?.order ?? []).filter((id) => ids.includes(id)),
      favoriteIds: favs.map((f) => f.id),
    });
    await tx.update(schema.tasks).set({ deletedAt: now, deletedBatch: batch, trashId }).where(inArray(schema.tasks.id, ids));
    await cancelRuns(tx, emit, inArray(schema.aiRuns.taskId, ids));
    if (me && me.order.some((id) => ids.includes(id))) await tx.update(schema.memberships).set({ priorityOrder: me.order.filter((id) => !ids.includes(id)) }).where(mine);
    if (favs.length) await tx.delete(schema.favorites).where(and(eq(schema.favorites.workspaceId, ctx.workspaceId), eq(schema.favorites.userId, ctx.userId), eq(schema.favorites.targetType, "task"), inArray(schema.favorites.targetId, ids)));
    for (const id of ids) emit(ev("task", id, "del"), atProjects(root.projectId));
    emit(ev("trash", trashId, "new"), { userId: ctx.userId });
    return { tasks: [], removed: ids, batch, subtask: !!root.parent };
  },
});

/** The caller's Priority List. Only tasks they can open are kept (no hidden ids stored). Emits: task upd to the caller. */
const prioritySet = defineMutation({
  name: "priority.set",
  scope: "workspace",
  schema: TASK_SCHEMAS["priority.set"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    const w = await loadWorld(tx, ctx);
    const wanted = [...new Set([...input.order, ...input.removed])];
    const visible = new Set(Object.keys(await loadTasks(tx, ctx, w.data.projects.filter((p) => canTask(actorOf(ctx), "view", p.id, w.data)).map((p) => p.id), wanted)));
    const order = [...new Set(input.order)].filter((id) => visible.has(id));
    const removed = [...new Set(input.removed)].filter((id) => visible.has(id));
    await tx
      .update(schema.memberships)
      .set({ priorityOrder: order, prefs: sql`jsonb_set(coalesce(${schema.memberships.prefs}, '{}'::jsonb), '{removed}', ${JSON.stringify(removed)}::jsonb)` })
      .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)));
    emit(ev("favorite", ctx.userId, "upd"), { userId: ctx.userId });
    return { tasks: [], removed: [] };
  },
});

/**
 * Writes a place's status list (null: inherit; the workspace: placeId unused),
 * sends each task whose status left its project's list back to To Do, which it
 * returns, cancels their runs, and drops that status's workflow stage, whether
 * the workflow is on or off. `only` keeps the reset to one project. Emits:
 * task upd for each task reset. The caller has checked that the person may,
 * and that the list is valid.
 */
export async function applyStatuses(
  tx: Tx,
  ctx: MemberCtx,
  w: World,
  place: { type: "workspace" | "space" | "folder" | "project"; id: string },
  list: Status[] | null,
  emit: Emit,
  only?: string,
): Promise<{ id: string; projectId: string }[]> {
  if (place.type === "workspace") await tx.update(schema.workspaces).set({ statuses: list }).where(eq(schema.workspaces.id, ctx.workspaceId));
  else {
    const t = place.type === "space" ? schema.spaces : place.type === "folder" ? schema.folders : schema.projects;
    await tx.update(t).set({ statuses: list }).where(and(eq(t.id, place.id), eq(t.workspaceId, ctx.workspaceId)));
  }
  const after: StatusPlaces = {
    ...w.places,
    workspaceStatuses: place.type === "workspace" ? list : w.places.workspaceStatuses,
    spaces: w.places.spaces.map((s) => (place.type === "space" && s.id === place.id ? { ...s, statuses: list } : s)),
    folders: w.places.folders.map((f) => (place.type === "folder" && f.id === place.id ? { ...f, statuses: list } : f)),
    projects: w.places.projects.map((p) => (place.type === "project" && p.id === place.id ? { ...p, statuses: list } : p)),
  };
  // Reset tasks whose status left their project's list (a project the caller can't open included: its list changed too).
  const reset: { id: string; projectId: string }[] = [];
  // Each reset is a status change, notified as the prototype's setState does (TMB:12140-12152, TM:1353-1360).
  const notify = await notifier(tx, ctx, w.data, emit);
  const projects = w.data.projects
    .filter((p) => !only || p.id === only)
    .map((p) => {
      const list = projectStatuses(after, p.id);
      const ids = list.map((s) => s.id);
      return { id: p.id, list, ids, gone: statusGone(p.id, ids) };
    });
  if (projects.length) {
    await lockWorkflows(tx, ctx.workspaceId, projects.map((p) => p.id));
    await lockTasks(tx, or(...projects.map((p) => p.gone))!);
  }
  for (const p of projects) {
    // Another project's list can't change with a project's, and `w` may be stale about its stages.
    if (place.type !== "project" || p.id === place.id) await tx.delete(schema.workflowStages).where(and(eq(schema.workflowStages.projectId, p.id), notInArray(schema.workflowStages.statusId, p.ids)));
    const rows = await tx.update(schema.tasks).set({ status: "todo" }).where(p.gone).returning({ id: schema.tasks.id, assignee: schema.tasks.assigneeId, pm: schema.tasks.pmId });
    reset.push(...rows.map((r) => ({ id: r.id, projectId: p.id })));
    const text = `changed status to ${p.list.find((s) => s.id === "todo")?.name || "todo"}`;
    for (const r of rows) for (const to of new Set([r.assignee ?? "", r.pm ?? ""])) await notify({ to, kind: "status", taskId: r.id, projectId: p.id, text });
  }
  for (const r of reset) emit(ev("task", r.id, "upd"), atProjects(r.projectId));
  if (reset.length) await cancelRuns(tx, emit, inArray(schema.aiRuns.taskId, reset.map((r) => r.id)));
  return reset;
}

/**
 * StatusEditorDialog save (TMB:~12100-12152): the workspace list (owners and
 * managers, Settings → Tasks) or a place's own list (null: inherit again).
 * Every task in an affected project whose status the list no longer has
 * goes back to To Do. Emits: settings (workspace) or the place upd, and
 * task upd for each task reset.
 */
const statusesSet = defineMutation({
  name: "statuses.set",
  scope: "workspace",
  schema: TASK_SCHEMAS["statuses.set"],
  run: async ({ ctx, input, tx, emit }): Promise<TaskResult> => {
    const w = await loadWorld(tx, ctx);
    const actor = actorOf(ctx);
    if (input.placeType === "workspace") {
      if (ctx.role !== "owner" && ctx.role !== "manager") throw forbidden();
      if (input.statuses === null) throw new HttpError(400, "invalid");
    } else if (!input.placeId || !canPlace(actor, "statuses", { type: input.placeType, id: input.placeId }, w.data)) throw forbidden();
    const list = input.statuses ? normalizeStatusList(input.statuses as Status[]) : null;
    if (list && !validStatusList(list)) throw new HttpError(400, "invalid");
    if (input.placeType === "project") {
      // Held so a workflow.save of this project can't run in between. Never `for update`: a new run takes a key lock on this row.
      await tx.select({ id: schema.projects.id }).from(schema.projects).where(and(eq(schema.projects.id, input.placeId), eq(schema.projects.workspaceId, ctx.workspaceId))).for("no key update");
      const [workflow] = await tx.select({ enabled: schema.projectWorkflows.enabled, repoUrl: schema.projectWorkflows.repoUrl }).from(schema.projectWorkflows).where(eq(schema.projectWorkflows.projectId, input.placeId));
      if (workflow?.enabled && !list) throw new HttpError(409, "workflow_on");
      // A repository's stages must still fit: without its review stage a finished change would complete the task.
      if (workflow?.enabled && workflow.repoUrl && list) {
        const stages = await tx.select().from(schema.workflowStages).where(eq(schema.workflowStages.projectId, input.placeId));
        const kept = stages.filter((s) => list.some((x) => x.id === s.statusId)) as Parameters<typeof validRepoStages>[1];
        if (!validRepoStages(list, kept)) throw new HttpError(409, "repo_stages");
      }
    }
    const prior = input.placeType === "workspace" ? w.places.workspaceStatuses : input.placeType === "space" ? w.places.spaces.find((s) => s.id === input.placeId)?.statuses : input.placeType === "folder" ? w.places.folders.find((f) => f.id === input.placeId)?.statuses : w.places.projects.find((p) => p.id === input.placeId)?.statuses;
    const reset = await applyStatuses(tx, ctx, w, { type: input.placeType, id: input.placeId }, list, emit);
    await tx.insert(schema.auditLog).values({
      id: createId(),
      workspaceId: ctx.workspaceId,
      actorId: ctx.userId,
      via: ctx.via,
      action: "statuses.set",
      targetType: input.placeType,
      targetId: input.placeId || ctx.workspaceId,
      details: { from: prior ?? null, to: list, reset: reset.length },
    });
    if (input.placeType === "workspace") emit(ev("settings", ctx.workspaceId, "upd"), "workspace");
    else emit(ev(input.placeType, input.placeId, "upd"), { places: [{ type: input.placeType, id: input.placeId }] });
    return { tasks: await rowsOf(tx, ctx, w, reset.map((r) => r.id)), removed: [] };
  },
});

const MAX_TEMPLATES = 50;

/** Changes the workspace's saved status templates (owners and managers, as its own status list). Emits: settings. */
async function saveTemplates(tx: Tx, ctx: MemberCtx, emit: Emit, action: string, id: string, change: (saved: StatusTemplate[]) => StatusTemplate[]): Promise<TaskResult> {
  if (ctx.role !== "owner" && ctx.role !== "manager") throw forbidden();
  const [ws] = await tx.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId)).for("update");
  const saved = wsSettingsOf(ws?.settings).statusTemplates;
  const next = change(saved);
  await tx
    .update(schema.workspaces)
    .set({ settings: sql`${schema.workspaces.settings} || ${JSON.stringify({ statusTemplates: next })}::jsonb` })
    .where(eq(schema.workspaces.id, ctx.workspaceId));
  const row = [...next, ...saved].find((t) => t.id === id);
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ctx.workspaceId, actorId: ctx.userId, via: ctx.via, action, targetType: "workspace", targetId: ctx.workspaceId, details: { template: row ?? { id } } });
  emit(ev("settings", ctx.workspaceId, "upd"), "workspace");
  return { tasks: [], removed: [] };
}

const statusTemplateSave = defineMutation({
  name: "statusTemplate.save",
  scope: "workspace",
  schema: TASK_SCHEMAS["statusTemplate.save"],
  run: ({ ctx, input, tx, emit }) =>
    saveTemplates(tx, ctx, emit, "statusTemplate.save", input.id, (saved) => {
      const statuses = normalizeStatusList(input.statuses as Status[]);
      if (!validStatusList(statuses) || saved.length >= MAX_TEMPLATES || saved.some((t) => t.id === input.id) || templateNameTaken(saved, input.name)) throw new HttpError(400, "invalid");
      return [...saved, { id: input.id, name: input.name, statuses }];
    }),
});

/** Places that used the template keep their own lists. */
const statusTemplateDelete = defineMutation({
  name: "statusTemplate.delete",
  scope: "workspace",
  schema: TASK_SCHEMAS["statusTemplate.delete"],
  run: ({ ctx, input, tx, emit }) => saveTemplates(tx, ctx, emit, "statusTemplate.delete", input.id, (saved) => saved.filter((t) => t.id !== input.id)),
});

/** The committed detail for a detail-only write's result. */
async function detailResult(tx: Tx, ctx: MemberCtx, taskId: string): Promise<DetailResult> {
  return { taskId, detail: await loadTaskDetail(tx, ctx, taskId) };
}

/**
 * The Blocked reason (TDV:909-951, committed from a draft on blur or after
 * 30 s). The description is a collaborative document since Phase 8 and is
 * written only through /api/collab (architecture.md §7). Sanitised here (security.md §6.6); a reason
 * is kept for a Blocked task only. No history line (history.js records
 * neither). Emits: task upd.
 */
const taskSetText = defineMutation({
  name: "task.setText",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["task.setText"],
  run: async ({ ctx, input, tx, emit }): Promise<DetailResult> => {
    const w = await loadWorld(tx, ctx);
    const t = await loadTask(tx, ctx, w, input.id);
    allowTask(ctx, w, "edit", t.projectId);
    const html = sanitizeRichHtml(input.html);
    if (t.status !== "blocked") throw new HttpError(409, "not_blocked");
    await tx.update(schema.tasks).set({ blockNoteHtml: html || null }).where(eq(schema.tasks.id, t.id));
    emit(ev("task", t.id, "upd"), atProjects(t.projectId));
    return detailResult(tx, ctx, t.id);
  },
});

/** The links (add, edit, delete; TMB:2714-2986). Only http(s) and mailto are kept. No history line. Emits: task upd. */
const taskSetLinks = defineMutation({
  name: "task.setLinks",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["task.setLinks"],
  run: async ({ ctx, input, tx, emit }): Promise<DetailResult> => {
    const w = await loadWorld(tx, ctx);
    const t = await loadTask(tx, ctx, w, input.id);
    allowTask(ctx, w, "edit", t.projectId);
    await tx.update(schema.tasks).set({ links: cleanLinks(input.links) }).where(eq(schema.tasks.id, t.id));
    emit(ev("task", t.id, "upd"), atProjects(t.projectId));
    return detailResult(tx, ctx, t.id);
  },
});

/**
 * The manager's own estimate (model/managerTime.js): the task's manager, or
 * an owner or manager role, on a task they can edit. Emits: task upd.
 */
const taskSetPmEstimate = defineMutation({
  name: "task.setPmEstimate",
  scope: "workspace",
  schema: DETAIL_SCHEMAS["task.setPmEstimate"],
  run: async ({ ctx, input, tx, emit }): Promise<DetailResult> => {
    const w = await loadWorld(tx, ctx);
    const t = await loadTask(tx, ctx, w, input.id);
    allowTask(ctx, w, "edit", t.projectId);
    if ((t.pm || ctx.userId) !== ctx.userId && ctx.role !== "owner" && ctx.role !== "manager") throw forbidden();
    await tx.update(schema.tasks).set(pmEstimateInput(input)).where(eq(schema.tasks.id, t.id));
    emit(ev("task", t.id, "upd"), atProjects(t.projectId));
    return detailResult(tx, ctx, t.id);
  },
});

export const TASK_MUTATIONS = [taskCreate, taskUpdate, taskMove, taskSetParent, taskDelete, prioritySet, statusesSet, statusTemplateSave, statusTemplateDelete, taskSetText, taskSetLinks, taskSetPmEstimate];
