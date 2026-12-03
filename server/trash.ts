// Trash and Undo (Phase 13; architecture.md §5.4, §7.2; security.md §5
// trash rows, F7, F8, F9; feature-inventory A §1.10, §1.11, B3 §12).
//
// Every delete stamps one `deleted_batch` on what it soft-deletes; tasks
// and notes also get a `trash` row (server/tasks.ts, notes.ts, places.ts).
// `undo {batchId}` brings a batch back through RESTORERS, one per kind of
// row, each item checked again under the policy; `trash.restore` is the same
// code for one Trash entry. Restoring a note or a task clears `deleted_at`,
// which is all the collaboration server needs to let its sockets in again
// (onAuthenticate refuses deleted rows, §7.2); trashing closes them through
// runMutation's revoke on a "del" event (SEC-13).
//
// `trash.delete` and `trash.deleteAll` delete for good, only entries the
// caller may manage (canManageTrash), and write an audit row (SEC-22). Their
// files' rows are marked deleted; the bucket objects go with the Phase 16
// purge job (security.md §8.4: the bucket after commit, idempotently).
// Undo and restore notify nobody and record no history (TM:727-729, 1340).
import { and, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import type { DetailResult } from "../lib/taskDetail.ts";
import { TRASH_DAYS, TRASH_SCHEMAS, type RestoreResult, type TrashEntry } from "../lib/trash.ts";
import type { AppEvent, Route } from "./events.ts";
import { restoreFiles } from "./files.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { noteRoutes, topPosition, view as noteView } from "./notes.ts";
import { canComment, canManageTrash, canTask, HttpError, loadAccessData, type MemberCtx, type PlaceData } from "./policy.ts";
import { loadTasks } from "./snapshot.ts";
import { loadTaskDetail } from "./taskDetail.ts";
import { entryOf } from "./time.ts";

type Emit = (event: AppEvent, to: Route) => void;
type TrashRow = typeof schema.trash.$inferSelect;
type Db = Pick<Tx, "select">;

const DAY = 86_400_000;
const atProject = (id: string): Route => ({ places: [{ type: "project", id }] });
const actor = (ctx: MemberCtx) => ({ role: ctx.role, userId: ctx.userId });
const liveProject = (data: PlaceData, id: string | null) => !!id && data.projects.some((p) => p.id === id);

/** What the restorers gather for the caller's store. */
type Out = { taskIds: Set<string>; noteIds: Set<string>; detailIds: Set<string>; entryIds: Set<string>; priorityOrder: string[] | null };
type Ctx = { tx: Tx; ctx: MemberCtx; data: PlaceData; emit: Emit; out: Out };

// ---------------------------------------------------------------------------
// One Trash entry (a task with its subtasks, a project note, a personal note)
// ---------------------------------------------------------------------------

/**
 * Puts back entry `e` (the caller may manage it: checked by the callers).
 * 409 `orphaned` when its project was deleted ("Its project was deleted").
 * Task: every row it holds; the deleter's Priority List entries and
 * favourites come back only when the deleter restores (TM:1568-1606). Note:
 * back on top of its list.
 */
async function restoreEntry(c: Ctx, e: TrashRow): Promise<void> {
  const { tx, ctx, data, emit, out } = c;
  if (e.type !== "note" && !liveProject(data, e.projectId)) throw new HttpError(409, "orphaned");
  if (e.type === "task") {
    const rows = await tx
      .update(schema.tasks)
      .set({ deletedAt: null, deletedBatch: null, trashId: null })
      .where(and(eq(schema.tasks.trashId, e.id), eq(schema.tasks.workspaceId, ctx.workspaceId)))
      .returning({ id: schema.tasks.id, projectId: schema.tasks.projectId, parentId: schema.tasks.parentId });
    // A subtask deleted on its own whose parent is gone since: it comes back as a task.
    const root = rows.find((r) => r.id === e.rootId);
    if (root?.parentId) {
      const [parent] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.id, root.parentId), isNull(schema.tasks.deletedAt)));
      if (!parent) await tx.update(schema.tasks).set({ parentId: null }).where(eq(schema.tasks.id, root.id));
    }
    const ids = rows.map((r) => r.id);
    if (e.deletedBy === ctx.userId && ids.length) {
      const mine = and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId));
      const back = e.priorityIds.filter((id) => ids.includes(id));
      if (back.length) {
        const [me] = await tx.select({ order: schema.memberships.priorityOrder }).from(schema.memberships).where(mine);
        // shortcut: the entry keeps the ids, not their slots, so they go back at the end; store positions if the toast's Undo must keep them.
        const order = [...(me?.order ?? []).filter((id) => !back.includes(id)), ...back];
        await tx.update(schema.memberships).set({ priorityOrder: order }).where(mine);
        out.priorityOrder = order;
      }
      const favs = e.favoriteIds.filter((id) => ids.includes(id));
      if (favs.length)
        await tx
          .insert(schema.favorites)
          .values(favs.map((targetId) => ({ workspaceId: ctx.workspaceId, userId: ctx.userId, targetType: "task" as const, targetId })))
          .onConflictDoNothing();
    }
    for (const r of rows) {
      emit({ type: "task", id: r.id, op: "new" }, atProject(r.projectId));
      out.taskIds.add(r.id);
    }
  } else {
    const [n] = await tx.select().from(schema.notes).where(and(eq(schema.notes.trashId, e.id), eq(schema.notes.workspaceId, ctx.workspaceId)));
    if (n) {
      const position = await topPosition(tx, ctx, n);
      await tx.update(schema.notes).set({ deletedAt: null, deletedBatch: null, trashId: null, position }).where(eq(schema.notes.id, n.id));
      for (const to of noteRoutes(n, n.sharedWithWorkspace)) emit({ type: "note", id: n.id, op: "new" }, to);
      out.noteIds.add(n.id);
    }
  }
  await tx.delete(schema.trash).where(eq(schema.trash.id, e.id));
  emit({ type: "trash", id: e.id, op: "del" }, { userId: ctx.userId });
}

// ---------------------------------------------------------------------------
// The restore registry: one restorer per kind of row a batch can hold. Each
// returns how many rows of the batch it found (restored or refused).
// ---------------------------------------------------------------------------

type Restorer = (c: Ctx, batch: string) => Promise<number>;

/** The loaded, live task `id` of this workspace in a project the caller can open, or null. */
async function openTask(c: Ctx, id: string): Promise<{ id: string; projectId: string } | null> {
  const [t] = await c.tx
    .select({ id: schema.tasks.id, projectId: schema.tasks.projectId })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.id, id), eq(schema.tasks.workspaceId, c.ctx.workspaceId), isNull(schema.tasks.deletedAt)));
  return t && canTask(actor(c.ctx), "view", t.projectId, c.data) ? t : null;
}

export const RESTORERS: Record<"trash" | "comment" | "file" | "time", Restorer> = {
  /** Tasks and notes: the batch's Trash entries the caller deleted and may still manage. */
  trash: async (c, batch) => {
    const entries = await c.tx
      .select()
      .from(schema.trash)
      .where(and(eq(schema.trash.workspaceId, c.ctx.workspaceId), eq(schema.trash.deletedBatch, batch), eq(schema.trash.deletedBy, c.ctx.userId)));
    for (const e of entries) {
      if (!canManageTrash(actor(c.ctx), e, c.data)) throw new HttpError(403, "forbidden");
      await restoreEntry(c, e);
    }
    return entries.length;
  },
  /** Comments: their task must still be open to the caller, and the caller may delete the comment (F4). */
  comment: async (c, batch) => {
    const rows = await c.tx
      .select({ id: schema.comments.id, taskId: schema.comments.taskId, authorId: schema.comments.authorId })
      .from(schema.comments)
      .where(and(eq(schema.comments.workspaceId, c.ctx.workspaceId), eq(schema.comments.deletedBatch, batch), isNotNull(schema.comments.deletedAt)));
    for (const r of rows) {
      const t = await openTask(c, r.taskId);
      if (!t) throw new HttpError(404, "not_found");
      if (!canComment(actor(c.ctx), "delete", t.projectId, c.data, r.authorId)) throw new HttpError(403, "forbidden");
      await c.tx.update(schema.comments).set({ deletedAt: null, deletedBatch: null }).where(eq(schema.comments.id, r.id));
      c.emit({ type: "comment", id: t.id, op: "new" }, atProject(t.projectId));
      c.out.detailIds.add(t.id);
    }
    return rows.length;
  },
  /** Attachments: file.restore's own check (server/files.ts). */
  file: async (c, batch) => {
    const { found, taskIds } = await restoreFiles(c.tx, c.ctx, batch, c.emit);
    for (const id of taskIds) c.out.detailIds.add(id);
    return found ? 1 : 0;
  },
  /** Time entries (Phase 11 deletes them in a batch): own entries only, for every role (SEC-5). */
  time: async (c, batch) => {
    const rows = await c.tx
      .select({ id: schema.timeEntries.id, taskId: schema.timeEntries.taskId, userId: schema.timeEntries.userId })
      .from(schema.timeEntries)
      .where(and(eq(schema.timeEntries.workspaceId, c.ctx.workspaceId), eq(schema.timeEntries.deletedBatch, batch), isNotNull(schema.timeEntries.deletedAt)));
    for (const r of rows) {
      if (r.userId !== c.ctx.userId) throw new HttpError(403, "forbidden");
      const t = await openTask(c, r.taskId);
      if (!t) throw new HttpError(404, "not_found");
      await c.tx.update(schema.timeEntries).set({ deletedAt: null, deletedBatch: null }).where(eq(schema.timeEntries.id, r.id));
      // `time` as time.ts's own writes: other tabs re-read the snapshot's time slice (lib/live.ts).
      c.emit({ type: "time", id: t.id, op: "upd" }, atProject(t.projectId));
      c.out.entryIds.add(r.id);
    }
    return rows.length;
  },
};

/** The rows put back, as the caller's store merges them (lib/trash.ts RestoreResult). */
async function result(c: Ctx): Promise<RestoreResult> {
  const { tx, ctx, data, out } = c;
  const visible = data.projects.filter((p) => canTask(actor(ctx), "view", p.id, data)).map((p) => p.id);
  const tasks = out.taskIds.size ? await loadTasks(tx, ctx.workspaceId, visible, [...out.taskIds]) : {};
  const notes = out.noteIds.size ? (await tx.select().from(schema.notes).where(inArray(schema.notes.id, [...out.noteIds]))).map((n) => noteView(n, data, ctx)) : [];
  const details: DetailResult[] = [];
  for (const id of out.detailIds) details.push({ taskId: id, detail: await loadTaskDetail(tx, ctx, id) });
  const entries = out.entryIds.size ? (await tx.select().from(schema.timeEntries).where(inArray(schema.timeEntries.id, [...out.entryIds]))).map(entryOf) : [];
  return { tasks, notes, details, entries, priorityOrder: out.priorityOrder };
}

const start = async (tx: Tx, ctx: MemberCtx, emit: Emit): Promise<Ctx> => ({
  tx,
  ctx,
  emit,
  data: await loadAccessData(ctx.workspaceId, tx),
  out: { taskIds: new Set(), noteIds: new Set(), detailIds: new Set(), entryIds: new Set(), priorityOrder: null },
});

/**
 * The Undo toast (and Ctrl/⌘+Z): everything deleted in `batchId` comes back,
 * each item checked again; all or nothing. 404 when the batch holds nothing
 * to restore (already restored, or not the caller's to know about).
 * Emits: task / note new, comment / file new, trash del (the caller).
 */
const undo = defineMutation({
  name: "undo",
  scope: "workspace",
  schema: TRASH_SCHEMAS.undo,
  run: async ({ ctx, input, tx, emit }): Promise<RestoreResult> => {
    const c = await start(tx, ctx, emit);
    let found = 0;
    for (const restore of Object.values(RESTORERS)) found += await restore(c, input.batchId);
    if (!found) throw new HttpError(404, "not_found");
    return result(c);
  },
});

/** A Trash entry the caller may manage, or 404 (another person's note is never confirmed, F7). */
async function manageable(c: Ctx, id: string): Promise<TrashRow> {
  const [e] = await c.tx.select().from(schema.trash).where(and(eq(schema.trash.id, id), eq(schema.trash.workspaceId, c.ctx.workspaceId)));
  if (!e || !canManageTrash(actor(c.ctx), e, c.data)) throw new HttpError(404, "not_found");
  return e;
}

/** Settings → Trash → Restore. Emits: as undo. */
const trashRestore = defineMutation({
  name: "trash.restore",
  scope: "workspace",
  schema: TRASH_SCHEMAS["trash.restore"],
  run: async ({ ctx, input, tx, emit }): Promise<RestoreResult> => {
    const c = await start(tx, ctx, emit);
    await restoreEntry(c, await manageable(c, input.id));
    return result(c);
  },
});

/**
 * Deletes entries for good: their rows (subtasks, comments, time entries,
 * history and follows go by cascade), their files' rows marked deleted for
 * the purge job, and the entries. Trash rows whose task or note went with
 * them (a subtask deleted alone before its parent) go too. Emits nothing:
 * Delete forever and the `trash-purge` job (server/jobs) both run it.
 */
export async function purgeEntries(tx: Tx, workspaceId: string, entries: TrashRow[], now = new Date()): Promise<{ tasks: number; notes: number }> {
  const ctx = { workspaceId };
  const taskIds = entries.length
    ? (await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(inArray(schema.tasks.trashId, entries.map((e) => e.id)))).map((t) => t.id)
    : [];
  const noteIds = entries.length
    ? (await tx.select({ id: schema.notes.id }).from(schema.notes).where(inArray(schema.notes.trashId, entries.map((e) => e.id)))).map((n) => n.id)
    : [];
  const commentIds = taskIds.length ? (await tx.select({ id: schema.comments.id }).from(schema.comments).where(inArray(schema.comments.taskId, taskIds))).map((x) => x.id) : [];
  const owned = (types: ("task" | "taskdesc" | "comment" | "note")[], ids: string[]) =>
    ids.length ? and(inArray(schema.files.ownerType, types), inArray(schema.files.ownerId, ids)) : undefined;
  const fileOwners = [owned(["task", "taskdesc"], taskIds), owned(["comment"], commentIds), owned(["note"], noteIds)].filter((x) => x !== undefined);
  if (fileOwners.length)
    await tx
      .update(schema.files)
      .set({ deletedAt: now, deletedBatch: null })
      .where(and(eq(schema.files.workspaceId, ctx.workspaceId), or(...fileOwners)));
  if (taskIds.length) await tx.delete(schema.tasks).where(inArray(schema.tasks.id, taskIds));
  if (noteIds.length) await tx.delete(schema.notes).where(inArray(schema.notes.id, noteIds));
  await tx.delete(schema.trash).where(inArray(schema.trash.id, entries.map((e) => e.id)));
  // Entries left holding nothing (their rows went with a purged parent).
  await tx.execute(
    sql`delete from ${schema.trash} t where t.workspace_id = ${ctx.workspaceId} and t.type = 'task' and not exists (select 1 from ${schema.tasks} k where k.trash_id = t.id)`,
  );
  return { tasks: taskIds.length, notes: noteIds.length };
}

async function purge(c: Ctx, entries: TrashRow[]): Promise<{ tasks: number; notes: number }> {
  const gone = await purgeEntries(c.tx, c.ctx.workspaceId, entries);
  for (const e of entries) c.emit({ type: "trash", id: e.id, op: "del" }, { userId: c.ctx.userId });
  return gone;
}

async function audit(tx: Tx, ctx: MemberCtx, action: string, details: Record<string, unknown>) {
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ctx.workspaceId, actorId: ctx.userId, via: "session", action, targetType: "trash", targetId: ctx.workspaceId, details });
}

/** Settings → Trash → Delete forever. Audited (security.md §8.5). Emits: trash del. */
const trashDelete = defineMutation({
  name: "trash.delete",
  scope: "workspace",
  schema: TRASH_SCHEMAS["trash.delete"],
  run: async ({ ctx, input, tx, emit }) => {
    const c = await start(tx, ctx, emit);
    const e = await manageable(c, input.id);
    const gone = await purge(c, [e]);
    await audit(tx, ctx, "trash.purge", { entries: [{ id: e.id, type: e.type, name: e.name }], ...gone });
    return { removed: [e.id] };
  },
});

/**
 * "Delete all": only the listed entries the caller may manage, whatever else
 * they sent (O5: the prototype's rule; security.md F9). 403 when none is
 * theirs. Audited (SEC-22). Emits: trash del.
 */
const trashDeleteAll = defineMutation({
  name: "trash.deleteAll",
  scope: "workspace",
  schema: TRASH_SCHEMAS["trash.deleteAll"],
  run: async ({ ctx, input, tx, emit }) => {
    const c = await start(tx, ctx, emit);
    const rows = await tx.select().from(schema.trash).where(and(eq(schema.trash.workspaceId, ctx.workspaceId), inArray(schema.trash.id, [...new Set(input.ids)])));
    const entries = rows.filter((e) => canManageTrash(actor(ctx), e, c.data));
    if (!entries.length) throw new HttpError(403, "forbidden");
    const gone = await purge(c, entries);
    await audit(tx, ctx, "trash.deleteAll", { entries: entries.map((e) => ({ id: e.id, type: e.type, name: e.name })), asked: input.ids.length, ...gone });
    return { removed: entries.map((e) => e.id) };
  },
});

export const TRASH_MUTATIONS = [undo, trashRestore, trashDelete, trashDeleteAll];

/**
 * Settings → Trash (GET /api/w/:ws/trash): the entries the caller may manage,
 * newest first, within the 30 days (the purge job removes older ones).
 */
export async function listTrash(db: Db, ctx: MemberCtx, now = Date.now()): Promise<TrashEntry[]> {
  const data = await loadAccessData(ctx.workspaceId, db);
  const rows = await db
    .select()
    .from(schema.trash)
    .where(and(eq(schema.trash.workspaceId, ctx.workspaceId), gt(schema.trash.deletedAt, new Date(now - TRASH_DAYS * DAY))))
    .orderBy(sql`${schema.trash.deletedAt} desc`, sql`${schema.trash.id}`);
  return rows
    .filter((e) => canManageTrash(actor(ctx), e, data))
    .map((e) => ({
      id: e.id,
      type: e.type,
      name: e.name,
      projectId: e.type === "note" ? null : e.projectId,
      deletedBy: e.deletedBy,
      deletedAt: e.deletedAt.getTime(),
      orphaned: e.type !== "note" && !liveProject(data, e.projectId),
    }));
}
