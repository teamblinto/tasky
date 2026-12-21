// Sprint mutations (Phase 12; feature-inventory B1.5.5): create, edit,
// delete, start, complete, moving tasks between the backlog and a sprint,
// and task detail's Sprint field. Owners and managers change sprints
// (policy.ts sprintChangesAllowed); moving a task is a task edit (canTask).
// Each runs in the one transaction runMutation opens: start and complete
// lock the workspace's sprints, so the partial unique index
// (sprints_one_active_uq) is never the thing that refuses a second active
// sprint. Completing records `done_stats` over every task of the workspace
// and is audited (security.md §8.5, SEC-22). Also: the sprint list and the
// sprint time (days off, own hours) the snapshot carries.
import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { canSetLeave, SPRINT_SCHEMAS, withLeave, type LeaveResult, type SprintResult } from "../lib/sprintMutations.ts";
import { completeSprint, normalizeExcluded, OUT_OF_SPRINT, ownDayMinutes, sprintDraftError, workDaysOf, type DoneStats, type Sprint } from "../lib/sprints.ts";
import { wsSettingsOf, type WsSettings } from "../lib/settings.ts";
import { withOutOfSprint } from "../lib/tasks.ts";
import type { AppEvent, Route } from "./events.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { canSeeSprintStats, canTask, HttpError, sprintChangesAllowed, type MemberCtx } from "./policy.ts";
import { notifier } from "./notify.ts";
import { audit } from "./settings.ts";
import { loadTasks } from "./snapshot.ts";
import { actorOf, loadTask, loadWorld, todayIn, type World } from "./tasks.ts";

const forbidden = () => new HttpError(403, "forbidden");
const notFound = () => new HttpError(404, "not_found");
const invalid = () => new HttpError(400, "invalid");
const conflict = () => new HttpError(409, "conflict");
const ev = (type: AppEvent["type"], id: string, op: AppEvent["op"]): AppEvent => ({ type, id, op });
const atProjects = (ids: string[]): Route => ({ places: [...new Set(ids)].map((id) => ({ type: "project" as const, id })) });

type Db = Pick<ReturnType<typeof getDb>, "select">;

/** The workspace's sprints as `ctx` may see them: everyone reads them; `done_stats` only the owner (security.md F21). */
export async function loadSprints(db: Db, ctx: Pick<MemberCtx, "workspaceId" | "role">): Promise<Sprint[]> {
  const rows = await db.select().from(schema.sprints).where(eq(schema.sprints.workspaceId, ctx.workspaceId)).orderBy(asc(schema.sprints.seq));
  const stats = canSeeSprintStats(ctx.role);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    goal: r.goal,
    status: r.status,
    start: r.start ?? "",
    end: r.end ?? "",
    excludedDays: r.excludedDays ?? [],
    createdAt: r.createdAt.getTime(),
    ...(stats ? { doneStats: (r.doneStats as DoneStats | null) ?? null } : {}),
  }));
}

/**
 * Sample days off (open decision 21, O14): the prototype's src/demo/hrms.js
 * sample (Yusuf the 6th working day, Amina the 3rd and 4th) from the seed's
 * day, 2026-11-30, on the preview and in test builds only, added to the leave
 * recorded in Tasky (`leave_days`).
 */
const SEED_DAYS_OFF: Record<string, string[]> = { "demo-yusuf": ["2026-12-08"], "demo-amina": ["2026-12-03", "2026-12-04"] };
export const sampleDaysOffOn = () => process.env.TASKY_ENV === "preview" || process.env.TASKY_TEST_BUILD === "1";

/** One person's leave days in the workspace, sorted. */
async function leaveOf(db: Db, workspaceId: string, userId: string): Promise<string[]> {
  const rows = await db
    .select({ day: schema.leaveDays.day })
    .from(schema.leaveDays)
    .where(and(eq(schema.leaveDays.workspaceId, workspaceId), eq(schema.leaveDays.userId, userId)))
    .orderBy(asc(schema.leaveDays.day));
  return rows.map((r) => r.day);
}

/** The leave days of `peopleIds` in the workspace (leave_days), by person. */
export async function loadLeave(db: Db, workspaceId: string, peopleIds: readonly string[]): Promise<Record<string, string[]>> {
  if (!peopleIds.length) return {};
  const rows = await db
    .select({ userId: schema.leaveDays.userId, day: schema.leaveDays.day })
    .from(schema.leaveDays)
    .where(and(eq(schema.leaveDays.workspaceId, workspaceId), inArray(schema.leaveDays.userId, [...peopleIds])))
    .orderBy(asc(schema.leaveDays.day));
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.userId] ??= []).push(r.day);
  return out;
}

/**
 * Sprint time for the people `ctx` sees: their days off (leave) and their own
 * hours a day (Settings → Sprints, as minutes; null follows the Work
 * schedule). Sprint capacity, Workload and Timesheet read them
 * (sprints.js:344). Prototype behaviour until the owner decides D5: everyone
 * who sees a person sees their days off.
 */
export function sprintTimeFor(stored: WsSettings, peopleIds: readonly string[], leave: Record<string, string[]> = {}): { daysOff: Record<string, string[]>; ownMinutes: Record<string, number | null> } {
  const sample = sampleDaysOffOn() ? SEED_DAYS_OFF : {};
  const daysOff: Record<string, string[]> = {};
  for (const id of peopleIds) {
    const days = withLeave(sample[id], leave[id] ?? [], true);
    if (days.length) daysOff[id] = days;
  }
  return { daysOff, ownMinutes: Object.fromEntries(peopleIds.map((id) => [id, ownDayMinutes(stored, id)])) };
}

// ---------------------------------------------------------------------------

function allowSprints(ctx: MemberCtx) {
  if (!sprintChangesAllowed(ctx.role)) throw forbidden();
}

/** The workspace's sprints, locked for this transaction (one start or complete at a time). */
async function lockSprints(tx: Tx, ctx: MemberCtx) {
  return tx.select().from(schema.sprints).where(eq(schema.sprints.workspaceId, ctx.workspaceId)).for("update");
}

/** The Work schedule's working days (Settings → Work schedule), for excluded days and draft checks. */
async function workDaysIn(tx: Tx, ctx: MemberCtx): Promise<number[]> {
  const [ws] = await tx.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId));
  return workDaysOf(wsSettingsOf(ws?.settings));
}

async function findSprint(tx: Tx, ctx: MemberCtx, id: string) {
  const [row] = await tx.select().from(schema.sprints).where(and(eq(schema.sprints.id, id), eq(schema.sprints.workspaceId, ctx.workspaceId)));
  if (!row) throw notFound();
  return row;
}

const visibleProjects = (ctx: MemberCtx, w: World) => w.data.projects.filter((p) => canTask(actorOf(ctx), "view", p.id, w.data)).map((p) => p.id);

/** The result: the sprint list as the caller sees it, and the committed rows of the changed tasks they can see. */
async function result(tx: Tx, ctx: MemberCtx, w: World | null, taskIds: string[]): Promise<SprintResult> {
  const world = w ?? (taskIds.length ? await loadWorld(tx, ctx) : null);
  const tasks = world && taskIds.length ? Object.values(await loadTasks(tx, ctx.workspaceId, visibleProjects(ctx, world), taskIds)) : [];
  return { sprints: await loadSprints(tx, ctx), tasks };
}

/** Notifies the people with tasks in a sprint (assignee or manager) about it. `sprintId` still holds its tasks. */
async function notifySprint(tx: Tx, ctx: MemberCtx, w: World, emit: (e: AppEvent, to: Route) => void, sprintId: string, text: string) {
  const t = schema.tasks;
  const rows = await tx.select({ assignee: t.assigneeId, pm: t.pmId }).from(t).where(and(eq(t.workspaceId, ctx.workspaceId), eq(t.sprintId, sprintId), isNull(t.deletedAt)));
  const notify = await notifier(tx, ctx, w.data, emit);
  for (const to of new Set(rows.flatMap((r) => [r.assignee, r.pm]))) if (to) await notify({ to, kind: "sprint", sprintId, text });
}

/** Tells everyone about tasks that changed, in their projects (also ones the caller can't see). */
function emitTasks(emit: (e: AppEvent, to: Route) => void, rows: { id: string; projectId: string }[]) {
  for (const r of rows) emit(ev("task", r.id, "upd"), atProjects([r.projectId]));
}

/** New sprint (sprints.js create). Emits: sprint new. */
const sprintCreate = defineMutation({
  name: "sprint.create",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["sprint.create"],
  run: async ({ ctx, input, tx, emit }): Promise<SprintResult> => {
    allowSprints(ctx);
    const wd = await workDaysIn(tx, ctx);
    const excludedDays = normalizeExcluded(input.excludedDays, input.start, input.end, wd);
    if (sprintDraftError({ ...input, excludedDays }, wd)) throw invalid();
    await tx.insert(schema.sprints).values({
      id: input.id,
      workspaceId: ctx.workspaceId,
      name: input.name.trim(),
      goal: (input.goal ?? "").trim(),
      start: input.start,
      end: input.end,
      excludedDays,
      status: "planned",
      createdBy: ctx.userId,
    });
    emit(ev("sprint", input.id, "new"), "workspace");
    return result(tx, ctx, null, []);
  },
});

/**
 * Edit sprint: name, goal, dates and excluded days (sprints.js update).
 * Excluded days left out of the input stay as saved, trimmed to the new
 * dates. A completed sprint's days can still change; its record doesn't.
 * New dates of the active sprint notify its people. Emits: sprint upd.
 */
const sprintUpdate = defineMutation({
  name: "sprint.update",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["sprint.update"],
  run: async ({ ctx, input, tx, emit }): Promise<SprintResult> => {
    allowSprints(ctx);
    const sp = await findSprint(tx, ctx, input.id);
    const wd = await workDaysIn(tx, ctx);
    const excludedDays = normalizeExcluded(input.excludedDays ?? sp.excludedDays, input.start, input.end, wd);
    if (sprintDraftError({ ...input, excludedDays }, wd)) throw invalid();
    await tx
      .update(schema.sprints)
      .set({ name: input.name.trim(), start: input.start, end: input.end, excludedDays, ...(input.goal !== undefined ? { goal: input.goal.trim() } : {}) })
      .where(eq(schema.sprints.id, input.id));
    if (sp.status === "active" && (sp.start !== input.start || sp.end !== input.end)) await notifySprint(tx, ctx, await loadWorld(tx, ctx), emit, sp.id, "changed the sprint’s dates");
    emit(ev("sprint", input.id, "upd"), "workspace");
    return result(tx, ctx, null, []);
  },
});

/**
 * Delete sprint (sprints.js remove): every task in it goes back to the
 * backlog (finished ones lose the link), and out-of-sprint marks for it go.
 * The tasks themselves aren't deleted. Emits: sprint del, task upd.
 */
const sprintDelete = defineMutation({
  name: "sprint.delete",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["sprint.delete"],
  run: async ({ ctx, input, tx, emit }): Promise<SprintResult> => {
    allowSprints(ctx);
    await findSprint(tx, ctx, input.id);
    const inWs = eq(schema.tasks.workspaceId, ctx.workspaceId);
    const left = await tx.update(schema.tasks).set({ sprintId: null }).where(and(inWs, eq(schema.tasks.sprintId, input.id))).returning({ id: schema.tasks.id, projectId: schema.tasks.projectId });
    const unmarked = await tx.update(schema.tasks).set({ outOfSprint: null }).where(and(inWs, eq(schema.tasks.outOfSprint, input.id))).returning({ id: schema.tasks.id, projectId: schema.tasks.projectId });
    await tx.delete(schema.sprints).where(eq(schema.sprints.id, input.id));
    emit(ev("sprint", input.id, "del"), "workspace");
    const changed = [...left, ...unmarked];
    emitTasks(emit, changed);
    return result(tx, ctx, null, [...new Set(changed.map((r) => r.id))]);
  },
});

/** Start sprint: only a planned one, and only when no sprint is active (sprints.js start). Notifies its people. Emits: sprint upd. */
const sprintStart = defineMutation({
  name: "sprint.start",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["sprint.start"],
  run: async ({ ctx, input, tx, emit }): Promise<SprintResult> => {
    allowSprints(ctx);
    const list = await lockSprints(tx, ctx);
    const sp = list.find((s) => s.id === input.id);
    if (!sp) throw notFound();
    if (sp.status !== "planned" || list.some((s) => s.status === "active")) throw conflict();
    await tx.update(schema.sprints).set({ status: "active", startedAt: new Date() }).where(eq(schema.sprints.id, sp.id));
    await notifySprint(tx, ctx, await loadWorld(tx, ctx), emit, sp.id, "started the sprint");
    emit(ev("sprint", sp.id, "upd"), "workspace");
    return result(tx, ctx, null, []);
  },
});

/**
 * Complete sprint (sprints.js complete): only the active one. Records
 * `done_stats` over every live task of the workspace (not only the
 * caller's projects) and each of its tasks (`sprint_tasks`), moves its unfinished tasks to `moveTo` (a planned
 * sprint, the backlog, or a new sprint right after it), and writes an audit
 * row. Emits: sprint upd (and new), task upd for each of its tasks.
 */
const sprintComplete = defineMutation({
  name: "sprint.complete",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["sprint.complete"],
  run: async ({ ctx, input, tx, emit }): Promise<SprintResult> => {
    allowSprints(ctx);
    const rows = await lockSprints(tx, ctx);
    if (!rows.some((s) => s.id === input.id)) throw notFound();
    const w = await loadWorld(tx, ctx);
    const [ws] = await tx.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId));
    const list: Sprint[] = rows.map((r) => ({ id: r.id, name: r.name, goal: r.goal, status: r.status, start: r.start ?? "", end: r.end ?? "", excludedDays: r.excludedDays ?? [], createdAt: r.createdAt.getTime() }));
    const all = await loadTasks(tx, ctx.workspaceId, w.data.projects.map((p) => p.id));
    const now = new Date();
    const done = completeSprint(list, all, input.id, input.moveTo, { today: todayIn(w.timezone, now), settings: wsSettingsOf(ws?.settings), newId: input.newId, now: now.getTime() });
    if (!done) throw conflict();
    if (done.fresh) {
      const f = done.fresh;
      await tx.insert(schema.sprints).values({ id: f.id, workspaceId: ctx.workspaceId, name: f.name, goal: "", start: f.start, end: f.end, status: "planned", createdBy: ctx.userId });
      emit(ev("sprint", f.id, "new"), "workspace");
    }
    // The sprint's record, before its tasks move on: trashed ones too, so a restored task still has its sprint.
    const t = schema.tasks;
    const recorded = await tx
      .select({ id: t.id, projectId: t.projectId, sprintId: t.sprintId, status: t.status })
      .from(t)
      .where(and(eq(t.workspaceId, ctx.workspaceId), or(eq(t.sprintId, input.id), and(isNull(t.sprintId), eq(t.outOfSprint, input.id)), inArray(t.id, done.out))));
    if (recorded.length) await tx.insert(schema.sprintTasks).values(recorded.map((r) => ({ sprintId: input.id, taskId: r.id, out: r.sprintId !== input.id, status: r.status })));
    await notifySprint(tx, ctx, w, emit, input.id, "completed the sprint");
    // Unfinished tasks move on, trashed ones too (as the prototype's did); finished ones keep the sprint as its record.
    const moved = await tx
      .update(schema.tasks)
      .set({ sprintId: done.target || null })
      .where(and(eq(schema.tasks.workspaceId, ctx.workspaceId), eq(schema.tasks.sprintId, input.id), ne(schema.tasks.status, "done")))
      .returning({ id: schema.tasks.id, projectId: schema.tasks.projectId });
    await tx.update(schema.sprints).set({ status: "done", doneAt: now, doneStats: done.doneStats }).where(eq(schema.sprints.id, input.id));
    const s = done.doneStats;
    await audit(tx, ctx, "sprint.complete", "sprint", input.id, { moveTo: done.target || "backlog", created: done.fresh?.id ?? null, moved: moved.length, total: s.total, done: s.done, out: s.out ?? 0, outDone: s.outDone ?? 0 });
    emit(ev("sprint", input.id, "upd"), "workspace");
    emitTasks(emit, recorded);
    return result(tx, ctx, w, recorded.map((r) => r.id));
  },
});

/**
 * Moves tasks between the backlog ("") and an open sprint (sprints.js
 * moveTasks; Add tasks). Tasks the caller can't edit, or that are gone,
 * are skipped, never confirmed (security.md §6.5). Out-of-sprint marks
 * follow (lib/tasks.ts withOutOfSprint). Emits: task upd.
 */
const sprintMoveTasks = defineMutation({
  name: "sprint.moveTasks",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["sprint.moveTasks"],
  run: async ({ ctx, input, tx, emit }): Promise<SprintResult> => {
    const w = await loadWorld(tx, ctx);
    if (input.sprintId && !w.sprints.some((s) => s.id === input.sprintId && s.status !== "done")) throw conflict();
    const ids = [...new Set(input.ids)];
    const tasks = await loadTasks(tx, ctx.workspaceId, visibleProjects(ctx, w), ids);
    const changed: { id: string; projectId: string }[] = [];
    for (const before of Object.values(tasks)) {
      if (before.sprintId === input.sprintId || !canTask(actorOf(ctx), "edit", before.projectId, w.data)) continue;
      const after = withOutOfSprint({ ...before, sprintId: input.sprintId }, before, w.sprints);
      await tx
        .update(schema.tasks)
        .set({ sprintId: after.sprintId || null, outOfSprint: after.outOfSprint || null })
        .where(eq(schema.tasks.id, before.id));
      changed.push({ id: before.id, projectId: before.projectId });
    }
    emitTasks(emit, changed);
    return result(tx, ctx, w, changed.map((r) => r.id));
  },
});

/**
 * Task detail → Sprint (sprints.js taskSprintVals set): with a sprint
 * active, into it (the mark cleared) or "Out of sprint" (out of any sprint,
 * marked with the active one). Anything else is refused. Emits: task upd.
 */
const taskSetSprint = defineMutation({
  name: "task.setSprint",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["task.setSprint"],
  run: async ({ ctx, input, tx, emit }): Promise<SprintResult> => {
    const w = await loadWorld(tx, ctx);
    const t = await loadTask(tx, ctx, w, input.id);
    if (!canTask(actorOf(ctx), "edit", t.projectId, w.data)) throw forbidden();
    const active = w.sprints.find((s) => s.status === "active");
    if (!active || (input.sprint !== OUT_OF_SPRINT && input.sprint !== active.id)) throw conflict();
    const out = input.sprint === OUT_OF_SPRINT;
    await tx
      .update(schema.tasks)
      .set(out ? { sprintId: null, outOfSprint: active.id } : { sprintId: active.id, outOfSprint: null })
      .where(eq(schema.tasks.id, t.id));
    emitTasks(emit, [t]);
    return result(tx, ctx, w, [t.id]);
  },
});

/**
 * Leave (Sprints → Team): marks days as a person's leave, or not. Their own,
 * or anyone's in the workspace for owners and managers. Emits: member upd
 * (everyone's snapshot: sprint capacity, Workload, Timesheet).
 */
const leaveSet = defineMutation({
  name: "leave.set",
  scope: "workspace",
  schema: SPRINT_SCHEMAS["leave.set"],
  run: async ({ ctx, input, tx, emit }): Promise<LeaveResult> => {
    if (!canSetLeave(ctx.role, ctx.userId, input.userId)) throw forbidden();
    const [member] = await tx
      .select({ userId: schema.memberships.userId })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, input.userId), eq(schema.memberships.status, "active")));
    if (!member) throw notFound();
    const days = [...new Set(input.days)];
    if (input.leave) {
      await tx
        .insert(schema.leaveDays)
        .values(days.map((day) => ({ workspaceId: ctx.workspaceId, userId: input.userId, day, createdBy: ctx.userId })))
        .onConflictDoNothing();
    } else {
      await tx
        .delete(schema.leaveDays)
        .where(and(eq(schema.leaveDays.workspaceId, ctx.workspaceId), eq(schema.leaveDays.userId, input.userId), inArray(schema.leaveDays.day, days)));
    }
    emit(ev("member", input.userId, "upd"), "workspace");
    const sample = sampleDaysOffOn() ? (SEED_DAYS_OFF[input.userId] ?? []) : [];
    return { userId: input.userId, days: withLeave(sample, await leaveOf(tx, ctx.workspaceId, input.userId), true) };
  },
});

export const SPRINT_MUTATIONS = [sprintCreate, sprintUpdate, sprintDelete, sprintStart, sprintComplete, sprintMoveTasks, taskSetSprint, leaveSet];
