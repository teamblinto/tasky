// The Inbox read and its mutations (Phase 10; feature-inventory A §3.12,
// §3.13). Rows are made only by server/notify.ts. Reading re-checks each
// row (security.md F10, §6.7): a notification shows only while its task is
// live and the reader can still open its project (a sprint's, while they are a
// member). Read state lives on the
// row (read_at, cleared_at); every write touches the caller's rows only.
//
// A deleted note about the runner's login keeps its row, marked `parts.gone`:
// its dedupe key is what stops it from being sent again (server/runs.ts). No
// read or write here sees a marked row.
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { INBOX_SCHEMAS, keepNotes, type InboxNote } from "../lib/inbox.ts";
import { defineMutation } from "./mutation.ts";
import { HttpError, loadAccessData, notificationRecipient, type MemberCtx } from "./policy.ts";
import { loadTask, loadWorld } from "./tasks.ts";

type Db = Pick<ReturnType<typeof getDb>, "select">;

// shortcut: reads at most 1000 rows per person, newest first; page it if inboxes ever grow past that.
const READ_LIMIT = 1000;

const notGone = sql`${schema.notifications.parts}->>'gone' is null`;

/** The caller's Inbox: newest 200 plus every unread one, each re-checked for access now. */
export async function loadInbox(db: Db = getDb(), ctx: MemberCtx): Promise<InboxNote[]> {
  const rows = await db
    .select({
      id: schema.notifications.id,
      kind: schema.notifications.kind,
      taskId: schema.notifications.taskId,
      actorId: schema.notifications.actorId,
      parts: schema.notifications.parts,
      readAt: schema.notifications.readAt,
      clearedAt: schema.notifications.clearedAt,
      createdAt: schema.notifications.createdAt,
      projectId: schema.tasks.projectId,
    })
    .from(schema.notifications)
    .leftJoin(schema.tasks, and(eq(schema.tasks.id, schema.notifications.taskId), isNull(schema.tasks.deletedAt)))
    .where(and(eq(schema.notifications.workspaceId, ctx.workspaceId), eq(schema.notifications.recipientId, ctx.userId), notGone, or(isNotNull(schema.tasks.id), inArray(schema.notifications.kind, ["sprint", "runner"]))))
    .orderBy(desc(schema.notifications.createdAt), asc(schema.notifications.seq))
    .limit(READ_LIMIT);
  const data = await loadAccessData(ctx.workspaceId, db);
  const notes = rows
    .filter((r) => r.kind === "sprint" || r.kind === "runner" || (r.projectId !== null && notificationRecipient(ctx.role, ctx.userId, r.projectId, data)))
    .map((r): InboxNote => {
      const p = (r.parts ?? {}) as Record<string, unknown>;
      const str = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : "");
      return {
        id: r.id,
        kind: r.kind === "comment" ? "comment" : "task",
        taskId: r.taskId ?? "",
        ...(str("sprintId") ? { sprintId: str("sprintId") } : {}),
        ...(str("reminder") ? { reminder: true } : {}),
        ...(str("ai") ? { ai: true as const } : {}),
        ...(r.kind === "runner" ? { runner: true as const } : {}),
        who: r.actorId ?? "",
        createdAt: new Date(r.createdAt).getTime(),
        pre: str("pre"),
        hl: str("hl"),
        ...(str("hlDate") ? { hlDate: str("hlDate") } : {}),
        post: str("post"),
        read: !!r.readAt,
        cleared: !!r.clearedAt,
      };
    });
  return keepNotes(notes);
}

const mine = (ctx: MemberCtx) => and(eq(schema.notifications.workspaceId, ctx.workspaceId), eq(schema.notifications.recipientId, ctx.userId), notGone);
const selfEvent = (ctx: MemberCtx) => [{ type: "inbox" as const, id: ctx.userId, op: "upd" as const }, { userId: ctx.userId }] as const;

/** Read / unread, clear / unclear. Emits: inbox upd to the caller (their other tabs). */
const inboxMark = defineMutation({
  name: "inbox.mark",
  scope: "workspace",
  schema: INBOX_SCHEMAS["inbox.mark"],
  run: async ({ ctx, input, tx, emit }) => {
    const now = new Date();
    const set: Partial<typeof schema.notifications.$inferInsert> = {};
    if (input.read !== undefined) set.readAt = input.read ? now : null;
    if (input.cleared !== undefined) set.clearedAt = input.cleared ? now : null;
    await tx.update(schema.notifications).set(set).where(and(mine(ctx), inArray(schema.notifications.id, input.ids)));
    emit(...selfEvent(ctx));
  },
});

/** Mark all as read. Emits: inbox upd to the caller. */
const inboxMarkAllRead = defineMutation({
  name: "inbox.markAllRead",
  scope: "workspace",
  schema: INBOX_SCHEMAS["inbox.markAllRead"],
  run: async ({ ctx, tx, emit }) => {
    await tx.update(schema.notifications).set({ readAt: sql`now()` }).where(and(mine(ctx), isNull(schema.notifications.readAt)));
    emit(...selfEvent(ctx));
  },
});

/** Delete all cleared, for good (Model:2535-2547); the runner's rows are only marked. Emits: inbox upd to the caller. */
const inboxDeleteCleared = defineMutation({
  name: "inbox.deleteCleared",
  scope: "workspace",
  schema: INBOX_SCHEMAS["inbox.deleteCleared"],
  run: async ({ ctx, tx, emit }) => {
    const n = schema.notifications;
    const cleared = and(mine(ctx), isNotNull(n.clearedAt));
    await tx.delete(n).where(and(cleared, ne(n.kind, "runner")));
    await tx.update(n).set({ parts: sql`${n.parts} || '{"gone":"1"}'::jsonb` }).where(cleared);
    emit(...selfEvent(ctx));
  },
});

/**
 * Follow / unfollow (Model:1066-1126; security.md §5 Followers rows): the
 * task must be open to the caller; following someone else needs them active
 * and able to open its project; removing someone else is theirs who added
 * them (owners and managers: anyone). Followers get no notifications: the
 * prototype's c() never targets them (feature-inventory §3.13).
 * Emits: task upd (its detail carries the followers).
 */
const taskFollow = defineMutation({
  name: "task.follow",
  scope: "workspace",
  schema: INBOX_SCHEMAS["task.follow"],
  run: async ({ ctx, input, tx, emit }) => {
    const w = await loadWorld(tx, ctx);
    // 404 for a task the caller can't open (security.md §6.5).
    const task = await loadTask(tx, ctx, w, input.taskId);
    const self = input.userId === ctx.userId;
    const key = and(eq(schema.taskFollowers.taskId, task.id), eq(schema.taskFollowers.userId, input.userId));
    if (input.on) {
      if (!self && !notificationRecipient(w.roles.get(input.userId), input.userId, task.projectId, w.data)) throw new HttpError(403, "forbidden");
      await tx.insert(schema.taskFollowers).values({ workspaceId: ctx.workspaceId, taskId: task.id, userId: input.userId, addedBy: ctx.userId }).onConflictDoNothing();
    } else {
      const [row] = await tx.select({ addedBy: schema.taskFollowers.addedBy }).from(schema.taskFollowers).where(key);
      if (!row) return;
      const limited = ctx.role === "member" || ctx.role === "guest";
      if (!self && limited && row.addedBy !== ctx.userId) throw new HttpError(403, "forbidden");
      await tx.delete(schema.taskFollowers).where(key);
    }
    emit({ type: "task", id: task.id, op: "upd" }, { places: [{ type: "project", id: task.projectId }] });
  },
});

export const INBOX_MUTATIONS = [inboxMark, inboxMarkAllRead, inboxDeleteCleared, taskFollow];
