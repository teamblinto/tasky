// notify(): Inbox rows made by a user action, inside its transaction
// (architecture.md §5.3; prototype TM.setState's `c`, TaskyModel.js:1225-1277).
// Never for yourself, for someone inactive, someone who can't open the
// task's project (security.md F10, §6.7), or a kind the recipient turned
// off (Settings → Notifications). The Inbox reads them; each new row sends an
// `inbox` event to its recipient only, and a push to their browsers (push.ts).
import { and, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { formatDate } from "../lib/dateFormat.ts";
import { createId } from "../lib/ids.ts";
import type { Emit, Tx } from "./mutation.ts";
import { notifOn } from "../lib/settings.ts";
import { notificationRecipient, type MemberCtx, type PlaceData, type Role } from "./policy.ts";
import { queuePush } from "./push.ts";

/** The settings each kind sits under (lib/settings.ts notifOn); status is off unless turned on. */
export type NotifyKind = "assign" | "status" | "due" | "mention" | "comment" | "sprint" | "approval";

/** "comment" and "reply" make comment notifications (kind "comment"); the rest task ones. */
export type NotifySource = "task" | "comment" | "reply";

const clip = (s: string) => (s.length > 140 ? s.slice(0, 139) + "…" : s);

/** The message pieces the Inbox shows (TaskyModel.js:1240-1262): { pre, hl, hlDate?, post }. */
export function noteParts(kind: NotifyKind, text: string, source: NotifySource): Record<string, string> {
  if (source !== "task") {
    const hl = kind === "mention" ? "mentioned you" : source === "reply" ? "replied to your comment" : "";
    return { pre: "", hl, post: hl ? `: ${clip(text)}` : clip(text) };
  }
  // e.g. "changed status to " + highlighted "In Progress".
  const m = /^(.*\bto )(.+)$/.exec(text);
  const pre = m ? m[1] : text;
  const hl = m ? m[2] : "";
  // A due date is shown in the reader's format from `hlDate` (the label is a fallback).
  if (kind === "due" && /^\d{4}-\d{2}-\d{2}$/.test(hl)) return { pre, hl: formatDate(hl, null), hlDate: hl, post: "" };
  return { pre, hl, post: "" };
}

type Person = { role: Role; notif: unknown };

/** What a notification is about: a task (in `projectId`), or a sprint. */
type About = { taskId: string; projectId: string; source?: NotifySource; commentId?: string } | { sprintId: string };

/**
 * A notifier for one action: reads the workspace's active members once,
 * then `notify(...)` adds one row per call it accepts and returns whether
 * it did. `emit` sends each recipient an `inbox` event (after commit).
 * `ctx.userId` is who did it; "" for a job (nobody) or Claude (`ai`, which marks the parts).
 */
export async function notifier(tx: Tx, ctx: Pick<MemberCtx, "workspaceId" | "userId">, data: PlaceData, emit: Emit, opts: { quiet?: boolean; ai?: boolean } = {}) {
  const rows = await tx
    .select({ userId: schema.memberships.userId, role: schema.memberships.role, profile: schema.memberships.profile })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.status, "active")));
  const people = new Map<string, Person>();
  for (const r of rows) {
    if (!r.userId) continue;
    const profile = (r.profile ?? {}) as { notif?: unknown; settings?: { notif?: unknown } };
    people.set(r.userId, { role: r.role as Role, notif: profile.notif ?? profile.settings?.notif });
  }
  const at = new Date();
  const ai = opts.ai ? { ai: "1" } : {};
  /** `parts` replaces the ones made from `text`; `dedupeKey` makes a notification at most once per person. */
  return async function notify(n: { to: string; kind: NotifyKind; text: string; parts?: Record<string, string>; dedupeKey?: string } & About): Promise<boolean> {
    const source = ("source" in n && n.source) || "task";
    if (opts.quiet || !n.to || n.to === ctx.userId) return false;
    const person = people.get(n.to);
    if (!person || ("taskId" in n && !notificationRecipient(person.role, n.to, n.projectId, data))) return false;
    if (!notifOn(person.notif, n.kind)) return false;
    const id = createId();
    const row = {
      id,
      workspaceId: ctx.workspaceId,
      recipientId: n.to,
      actorId: ctx.userId || null,
      createdAt: at,
      dedupeKey: n.dedupeKey ?? null,
      ...("sprintId" in n
        ? { kind: "sprint", parts: { sprintId: n.sprintId, pre: n.text, ...ai } }
        : { kind: source === "task" ? "task" : "comment", taskId: n.taskId, commentId: n.commentId ?? null, parts: { ...(n.parts ?? noteParts(n.kind, n.text, source)), ...ai } }),
    };
    const made = await tx
      .insert(schema.notifications)
      .values(row)
      .onConflictDoNothing({ target: [schema.notifications.recipientId, schema.notifications.dedupeKey] })
      .returning({ id: schema.notifications.id });
    if (!made.length) return false;
    await queuePush(tx, n.to, id);
    emit({ type: "inbox", id: n.to, op: "new" }, { userId: n.to });
    return true;
  };
}

export type Notify = Awaited<ReturnType<typeof notifier>>;

/** The dedupe key of the notification about a run's request. */
export const requestKey = (requestId: string) => `run-request:${requestId}`;

/**
 * Marks the notifications about these requests of AI runs as read, whoever
 * has them: nobody is waited for any more. Emits: inbox upd to those people.
 *
 * SKIP LOCKED: the Inbox locks a person's rows in any order, so waiting for
 * one could be a deadlock. A row held there is being read, cleared or removed.
 */
export async function readRequestNotes(tx: Tx, emit: Emit, workspaceId: string, requestIds: string[]): Promise<void> {
  if (!requestIds.length) return;
  const n = schema.notifications;
  const about = and(eq(n.workspaceId, workspaceId), inArray(n.dedupeKey, requestIds.map(requestKey)));
  const rows = await tx.select({ id: n.id }).from(n).where(and(about, isNull(n.readAt))).for("no key update", { skipLocked: true });
  if (!rows.length) return;
  const read = await tx.update(n).set({ readAt: new Date() }).where(and(about, inArray(n.id, rows.map((x) => x.id)))).returning({ to: n.recipientId });
  for (const to of new Set(read.map((x) => x.to))) emit({ type: "inbox", id: to, op: "upd" }, { userId: to });
}

/**
 * A note to one person about the runner's login, or a repository's queue that
 * stopped (server/repo.ts). No task, and no switch turns it off: work stops.
 * `dedupeKey` makes it at most once per person. Emits: inbox new to them.
 */
export async function notifyRunner(tx: Tx, workspaceId: string, ownerId: string, text: string, dedupeKey: string, emit: Emit): Promise<void> {
  const [made] = await tx
    .insert(schema.notifications)
    .values({ id: createId(), workspaceId, recipientId: ownerId, kind: "runner", parts: { pre: text }, dedupeKey })
    .onConflictDoNothing({ target: [schema.notifications.recipientId, schema.notifications.dedupeKey] })
    .returning({ id: schema.notifications.id });
  if (!made) return;
  await queuePush(tx, ownerId, made.id);
  emit({ type: "inbox", id: ownerId, op: "new" }, { userId: ownerId });
}
