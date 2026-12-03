// Time entries and the per-person timer (Phase 11; feature-inventory B1.4,
// B2 §1.6). Every write checks server/policy.ts canTimeEntry: an entry
// follows its task's project, and only its author edits or deletes it, for
// every role (security.md §5, SEC-5). The author and the logged minutes
// (break share added from Settings → Work schedule) are set here, never
// taken from the input (§8.3). Deletes are soft and stamp a batch (Undo,
// Phase 13).
//
// Events: `{type: "time", id: <task id>}` to the task's project (the client
// re-reads the snapshot: lib/live.ts), and `{type: "timer", id: <user id>}`
// to the caller only, so their other tabs and devices follow the timer.
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import {
  applyEntryEdit,
  asTimer,
  dayChange,
  entryMinutes,
  MAX_TOTAL_MINS,
  newTimer,
  pauseTimer,
  resumeTimer,
  TIME_SCHEMAS,
  type TimeEntry,
  type TimeResult,
  type TimeSlice,
  type Timer,
} from "../lib/timeEntries.ts";
import type { getDb } from "../db/client.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { canTimeEntry, HttpError, type MemberCtx, type TimeAction } from "./policy.ts";
import { taskSettings } from "./snapshot.ts";
import { actorOf, loadTask, loadWorld, type World } from "./tasks.ts";
import type { Task } from "../lib/tasks.ts";

type Db = Pick<ReturnType<typeof getDb>, "select">;
type Row = typeof schema.timeEntries.$inferSelect;

const atProject = (projectId: string) => ({ places: [{ type: "project" as const, id: projectId }] });
/** A row as the client holds it (lib/timeEntries.ts TimeEntry). */
export const entryOf = (r: Row): TimeEntry => ({
  id: r.id,
  taskId: r.taskId,
  who: r.userId ?? "",
  date: r.date,
  time: r.time,
  mins: r.mins,
  workMins: r.workMins,
  note: r.note,
  billable: r.billable,
});

/** The time slice of the snapshot: live entries and manager estimates of `taskIds` (tasks in projects the caller can open). */
export async function loadTime(db: Db, workspaceId: string, taskIds: string[]): Promise<TimeSlice> {
  if (!taskIds.length) return { entries: {}, pmEstimates: {} };
  const rows = await db
    .select()
    .from(schema.timeEntries)
    .where(and(eq(schema.timeEntries.workspaceId, workspaceId), inArray(schema.timeEntries.taskId, taskIds), isNull(schema.timeEntries.deletedAt)))
    .orderBy(asc(schema.timeEntries.seq));
  const pm = await db
    .select({ id: schema.tasks.id, pmEstimate: schema.tasks.pmEstimate })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.workspaceId, workspaceId), inArray(schema.tasks.id, taskIds)));
  return {
    entries: Object.fromEntries(rows.map((r) => [r.id, entryOf(r)])),
    pmEstimates: Object.fromEntries(pm.filter((p) => p.pmEstimate).map((p) => [p.id, p.pmEstimate!])),
  };
}

function allow(ctx: MemberCtx, w: World, action: TimeAction, task: Task, authorId?: string | null) {
  if (!canTimeEntry(actorOf(ctx), action, task.projectId, w.data, authorId)) throw new HttpError(403, "forbidden");
}

/** The work schedule and the billable default (Settings). */
async function settingsOf(tx: Tx, ctx: MemberCtx) {
  const [ws] = await tx.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId));
  return { work: taskSettings(ws?.settings).work, billableDefault: (ws?.settings as { billableDefault?: unknown } | null)?.billableDefault === true };
}

/** A live entry of this workspace on a task the caller can open (404 otherwise, never confirming the id). */
async function loadEntry(tx: Tx, ctx: MemberCtx, w: World, id: string): Promise<{ row: Row; task: Task }> {
  const [row] = await tx
    .select()
    .from(schema.timeEntries)
    .where(and(eq(schema.timeEntries.id, id), eq(schema.timeEntries.workspaceId, ctx.workspaceId), isNull(schema.timeEntries.deletedAt)));
  if (!row) throw new HttpError(404, "not_found");
  return { row, task: await loadTask(tx, ctx, w, row.taskId) };
}

async function readTimer(tx: Tx, ctx: MemberCtx): Promise<Timer | null> {
  const [m] = await tx
    .select({ timer: schema.memberships.timer })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)));
  return asTimer(m?.timer);
}

async function writeTimer(tx: Tx, ctx: MemberCtx, timer: Timer | null) {
  await tx
    .update(schema.memberships)
    .set({ timer })
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)));
}

/** Whether the caller may time `taskId` now (canTimeTask, TM:1678-1688): a live task they may log time on. */
async function timeable(tx: Tx, ctx: MemberCtx, w: World, taskId: string): Promise<Task | null> {
  try {
    const t = await loadTask(tx, ctx, w, taskId);
    return canTimeEntry(actorOf(ctx), "create", t.projectId, w.data) ? t : null;
  } catch {
    return null;
  }
}

const rowsByIds = async (tx: Tx, ids: string[]) => (ids.length ? (await tx.select().from(schema.timeEntries).where(inArray(schema.timeEntries.id, ids))).map(entryOf) : []);

/** Inserts a new entry by the caller (Log time, the timer's Stop). */
async function insertEntry(tx: Tx, ctx: MemberCtx, task: Task, id: string, a: { date: string; time: string; workMins: number; note: string; billable: boolean }, work: Awaited<ReturnType<typeof settingsOf>>["work"]) {
  const mins = entryMinutes(a.workMins, work, a.date);
  if (mins > MAX_TOTAL_MINS) throw new HttpError(400, "invalid");
  await tx.insert(schema.timeEntries).values({ id, workspaceId: ctx.workspaceId, taskId: task.id, userId: ctx.userId, date: a.date, time: a.time, workMins: a.workMins, mins, note: a.note.trim(), billable: a.billable });
}

/** Log time. Emits: time new (the task's project). */
const timeCreate = defineMutation({
  name: "time.create",
  scope: "workspace",
  schema: TIME_SCHEMAS["time.create"],
  run: async ({ ctx, input, tx, emit }): Promise<TimeResult> => {
    const w = await loadWorld(tx, ctx);
    const task = await loadTask(tx, ctx, w, input.taskId);
    allow(ctx, w, "create", task);
    await insertEntry(tx, ctx, task, input.id, input, (await settingsOf(tx, ctx)).work);
    emit({ type: "time", id: task.id, op: "new" }, atProject(task.projectId));
    return { timer: await readTimer(tx, ctx), entries: await rowsByIds(tx, [input.id]), removed: [] };
  },
});

/** Edit your own entry (minutes recomputed only when the duration or date changed). Emits: time upd. */
const timeEdit = defineMutation({
  name: "time.edit",
  scope: "workspace",
  schema: TIME_SCHEMAS["time.edit"],
  run: async ({ ctx, input, tx, emit }): Promise<TimeResult> => {
    const w = await loadWorld(tx, ctx);
    const { row, task } = await loadEntry(tx, ctx, w, input.id);
    allow(ctx, w, "edit", task, row.userId);
    const next = applyEntryEdit(entryOf(row), input, (await settingsOf(tx, ctx)).work);
    if (next.mins > MAX_TOTAL_MINS) throw new HttpError(400, "invalid");
    await tx
      .update(schema.timeEntries)
      .set({ date: next.date, time: next.time, note: next.note, billable: next.billable, mins: next.mins, workMins: next.workMins })
      .where(eq(schema.timeEntries.id, row.id));
    emit({ type: "time", id: task.id, op: "upd" }, atProject(task.projectId));
    return { timer: await readTimer(tx, ctx), entries: await rowsByIds(tx, [row.id]), removed: [] };
  },
});

/** Delete your own entry, softly, in one batch (Phase 13 restores it). Emits: time del. */
const timeDelete = defineMutation({
  name: "time.delete",
  scope: "workspace",
  schema: TIME_SCHEMAS["time.delete"],
  run: async ({ ctx, input, tx, emit }): Promise<TimeResult> => {
    const w = await loadWorld(tx, ctx);
    const { row, task } = await loadEntry(tx, ctx, w, input.id);
    allow(ctx, w, "delete", task, row.userId);
    const batch = createId();
    await tx.update(schema.timeEntries).set({ deletedAt: new Date(), deletedBatch: batch }).where(eq(schema.timeEntries.id, row.id));
    emit({ type: "time", id: task.id, op: "del" }, atProject(task.projectId));
    return { timer: await readTimer(tx, ctx), entries: [], removed: [row.id], batch };
  },
});

/**
 * A Timesheet cell: my working time on a task and day becomes `workMins`
 * (one new entry when it grows; latest entries cut first when it shrinks;
 * 0 clears the day). Unlike the prototype's `vE`, it checks access
 * (feature-inventory B2 §1.6 flag). Emits: time upd.
 */
const timeSetDay = defineMutation({
  name: "time.setDay",
  scope: "workspace",
  schema: TIME_SCHEMAS["time.setDay"],
  run: async ({ ctx, input, tx, emit }): Promise<TimeResult> => {
    const w = await loadWorld(tx, ctx);
    const task = await loadTask(tx, ctx, w, input.taskId);
    allow(ctx, w, "create", task);
    const s = await settingsOf(tx, ctx);
    const mine = (
      await tx
        .select()
        .from(schema.timeEntries)
        .where(
          and(
            eq(schema.timeEntries.taskId, task.id),
            eq(schema.timeEntries.userId, ctx.userId),
            eq(schema.timeEntries.date, input.date),
            isNull(schema.timeEntries.deletedAt),
          ),
        )
    ).map(entryOf);
    const c = dayChange(mine, input.workMins, input.date, s.work, input.time, s.billableDefault);
    const batch = c.remove.length ? createId() : undefined;
    if (c.add) await tx.insert(schema.timeEntries).values({ id: input.id, workspaceId: ctx.workspaceId, taskId: task.id, userId: ctx.userId, ...c.add });
    for (const x of c.set) await tx.update(schema.timeEntries).set({ workMins: x.workMins, mins: x.mins }).where(eq(schema.timeEntries.id, x.id));
    if (c.remove.length) await tx.update(schema.timeEntries).set({ deletedAt: new Date(), deletedBatch: batch }).where(inArray(schema.timeEntries.id, c.remove));
    if (c.add || c.set.length || c.remove.length) emit({ type: "time", id: task.id, op: "upd" }, atProject(task.projectId));
    return { timer: await readTimer(tx, ctx), entries: await rowsByIds(tx, [...(c.add ? [input.id] : []), ...c.set.map((x) => x.id)]), removed: c.remove, ...(batch ? { batch } : {}) };
  },
});

// ---- The timer --------------------------------------------------------------

const timerEvent = (ctx: MemberCtx) => [{ type: "timer" as const, id: ctx.userId, op: "upd" as const }, { userId: ctx.userId }] as const;

/**
 * Start (or resume) the timer on a task. Another task's running timer is
 * never dropped silently (TM:1691-1705): 409 unless `replace` ("Discard and
 * switch"). Emits: timer upd (the caller only).
 */
const timerStart = defineMutation({
  name: "timer.start",
  scope: "workspace",
  schema: TIME_SCHEMAS["timer.start"],
  run: async ({ ctx, input, tx, emit }): Promise<TimeResult> => {
    const w = await loadWorld(tx, ctx);
    const task = await loadTask(tx, ctx, w, input.taskId);
    allow(ctx, w, "create", task);
    const now = Date.now();
    const cur = await readTimer(tx, ctx);
    let next: Timer;
    if (cur && cur.taskId === task.id) next = cur.paused ? resumeTimer(cur, now) : cur;
    else if (cur && !input.replace && (await timeable(tx, ctx, w, cur.taskId))) throw new HttpError(409, "timer_running");
    else next = newTimer(task.id, now);
    await writeTimer(tx, ctx, next);
    emit(...timerEvent(ctx));
    return { timer: next, entries: [], removed: [] };
  },
});

/** Pause or resume the caller's timer. Emits: timer upd. */
const timerToggle = (name: "timer.pause" | "timer.resume") =>
  defineMutation({
    name,
    scope: "workspace",
    schema: TIME_SCHEMAS[name],
    run: async ({ ctx, tx, emit }): Promise<TimeResult> => {
      const cur = await readTimer(tx, ctx);
      if (!cur) throw new HttpError(409, "no_timer");
      const next = name === "timer.pause" ? (cur.paused ? cur : pauseTimer(cur)) : cur.paused ? resumeTimer(cur) : cur;
      await writeTimer(tx, ctx, next);
      emit(...timerEvent(ctx));
      return { timer: next, entries: [], removed: [] };
    },
  });

/** "Discard time", or a stale timer cleared (its task gone). Emits: timer upd. */
const timerDiscard = defineMutation({
  name: "timer.discard",
  scope: "workspace",
  schema: TIME_SCHEMAS["timer.discard"],
  run: async ({ ctx, tx, emit }): Promise<TimeResult> => {
    await writeTimer(tx, ctx, null);
    emit(...timerEvent(ctx));
    return { timer: null, entries: [], removed: [] };
  },
});

/**
 * Stop and log (TM:1715-1781): the entry on the timer's task, as the
 * caller, then the timer is cleared, or `next` starts ("Log time and
 * switch"). A timer whose task can't be timed any more is cleared quietly,
 * logging nothing (TM:1723-1726). Emits: time new (the task's project), timer upd.
 */
const timerLog = defineMutation({
  name: "timer.log",
  scope: "workspace",
  schema: TIME_SCHEMAS["timer.log"],
  run: async ({ ctx, input, tx, emit }): Promise<TimeResult> => {
    const w = await loadWorld(tx, ctx);
    const cur = await readTimer(tx, ctx);
    if (!cur) throw new HttpError(409, "no_timer");
    const task = await timeable(tx, ctx, w, cur.taskId);
    if (!task) {
      await writeTimer(tx, ctx, null);
      emit(...timerEvent(ctx));
      return { timer: null, entries: [], removed: [] };
    }
    await insertEntry(tx, ctx, task, input.id, input, (await settingsOf(tx, ctx)).work);
    const nextTask = input.next && input.next !== task.id ? await timeable(tx, ctx, w, input.next) : null;
    const next = nextTask ? newTimer(nextTask.id) : null;
    await writeTimer(tx, ctx, next);
    emit({ type: "time", id: task.id, op: "new" }, atProject(task.projectId));
    emit(...timerEvent(ctx));
    return { timer: next, entries: await rowsByIds(tx, [input.id]), removed: [] };
  },
});

export const TIME_MUTATIONS = [timeCreate, timeEdit, timeDelete, timeSetDay, timerStart, timerToggle("timer.pause"), timerToggle("timer.resume"), timerDiscard, timerLog];
