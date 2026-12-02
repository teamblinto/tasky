// notify(): Inbox rows made by a user action, inside its transaction
// (architecture.md §5.3; prototype TM.setState's `c`, TaskyModel.js:1225-1277).
// Never for yourself, for someone inactive, someone who can't open the
// task's project (security.md F10, §6.7), or a kind the recipient turned
// off (Settings → Notifications). Phase 10 builds the Inbox that reads them;
// each new row sends an `inbox` event to its recipient only.
import { and, eq } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { formatDate } from "../lib/dateFormat.ts";
import { createId } from "../lib/ids.ts";
import type { AppEvent, Route } from "./events.ts";
import type { Tx } from "./mutation.ts";
import { notificationRecipient, type MemberCtx, type PlaceData, type Role } from "./policy.ts";

/** The settings each kind sits under (model/defaults.js:139-147); status is off unless turned on. */
export type NotifyKind = "assign" | "status" | "due" | "mention" | "comment";
const DEFAULT_NOTIF: Record<NotifyKind, boolean> = { assign: true, status: false, due: true, mention: true, comment: true };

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

type Person = { role: Role; notif: Partial<Record<NotifyKind, unknown>> };

/**
 * A notifier for one action: reads the workspace's active members once,
 * then `notify(...)` adds one row per call it accepts and returns whether
 * it did. `emit` sends each recipient an `inbox` event (after commit).
 */
export async function notifier(tx: Tx, ctx: MemberCtx, data: PlaceData, emit: (event: AppEvent, to: Route) => void, opts: { quiet?: boolean } = {}) {
  const rows = await tx
    .select({ userId: schema.memberships.userId, role: schema.memberships.role, profile: schema.memberships.profile })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.status, "active")));
  const people = new Map<string, Person>();
  for (const r of rows) {
    if (!r.userId) continue;
    const profile = (r.profile ?? {}) as { notif?: unknown; settings?: { notif?: unknown } };
    const notif = (profile.notif ?? profile.settings?.notif ?? {}) as Person["notif"];
    people.set(r.userId, { role: r.role as Role, notif: typeof notif === "object" && notif ? notif : {} });
  }
  const at = new Date();
  return async function notify(n: { to: string; kind: NotifyKind; taskId: string; projectId: string; text: string; source?: NotifySource; commentId?: string }): Promise<boolean> {
    const source = n.source ?? "task";
    if (opts.quiet || !n.to || n.to === ctx.userId) return false;
    const person = people.get(n.to);
    if (!person || !notificationRecipient(person.role, n.to, n.projectId, data)) return false;
    if ((person.notif[n.kind] ?? DEFAULT_NOTIF[n.kind]) === false) return false;
    await tx.insert(schema.notifications).values({
      id: createId(),
      workspaceId: ctx.workspaceId,
      recipientId: n.to,
      actorId: ctx.userId,
      kind: source === "task" ? "task" : "comment",
      taskId: n.taskId,
      commentId: n.commentId ?? null,
      parts: noteParts(n.kind, n.text, source),
      createdAt: at,
    });
    emit({ type: "inbox", id: n.to, op: "new" }, { userId: n.to });
    return true;
  };
}

export type Notify = Awaited<ReturnType<typeof notifier>>;
