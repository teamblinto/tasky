// The Inbox (Phase 10; feature-inventory A §3.10-3.13): the notification
// rows the server stores (server/notify.ts), read per person through
// GET /api/w/:ws/inbox (a scoped read, never in the snapshot), their read
// and cleared state, and following a task. Input schemas here are checked
// again on the server (server/inbox.ts); the applies are the optimistic
// side (R1). Notifications themselves are server-made only (security.md §8.3).
import { z } from "zod";
import type { Snapshot } from "../server/snapshot.ts";
import type { Mutation } from "./store.ts";

/** One notification as the Inbox shows it (the prototype's `notes` entry plus `nState`). */
export type InboxNote = {
  id: string;
  kind: "task" | "comment";
  /** "" for a sprint's. */
  taskId: string;
  sprintId?: string;
  /** A due date reminder: made by the daily job, so nobody's. */
  reminder?: boolean;
  /** Claude did it (`parts.ai`). */
  ai?: true;
  /** About the workspace's AI runner, not a task (kind "runner"): `taskId` is "", `pre` the whole text. */
  runner?: true;
  /** The actor's user id ("" when the account is gone: "Former member"). */
  who: string;
  /** ms since epoch. */
  createdAt: number;
  pre: string;
  hl: string;
  /** A due date (YYYY-MM-DD), shown in the reader's format instead of `hl`. */
  hlDate?: string;
  post: string;
  read: boolean;
  cleared: boolean;
};

export type InboxTab = "all" | "unread" | "cleared";

/** The Inbox keeps the newest 200 and every unread one (DemoStore.js:162-178 MAX_NOTES). */
export const MAX_NOTES = 200;

const ref = z.string().min(1).max(64);
const ids = z.array(ref).min(1).max(1000);

export const INBOX_SCHEMAS = {
  /** Read / unread, clear / unclear: the caller's own notifications only. */
  "inbox.mark": z
    .object({ ids, read: z.boolean().optional(), cleared: z.boolean().optional() })
    .strict()
    .refine((a) => a.read !== undefined || a.cleared !== undefined),
  /** Mark all as read: every notification of the caller's in this workspace. */
  "inbox.markAllRead": z.object({}).strict(),
  /** Delete all cleared: permanently (Model:2535-2547). */
  "inbox.deleteCleared": z.object({}).strict(),
  /** Follow or unfollow a task: yourself, or someone else (security.md §5 Followers rows). */
  "task.follow": z.object({ taskId: ref, userId: ref, on: z.boolean() }).strict(),
} as const;

export type InboxMutationName = keyof typeof INBOX_SCHEMAS;
export type InboxArgs<N extends InboxMutationName> = z.infer<(typeof INBOX_SCHEMAS)[N]>;

type S = Snapshot;
const onNotes = (s: S, fn: (n: InboxNote) => InboxNote | null): S =>
  s.inbox ? { ...s, inbox: s.inbox.flatMap((n) => fn(n) ?? []) } : s;

export const INBOX_APPLY: { [N in InboxMutationName]: (s: S, a: InboxArgs<N>, me: string) => S } = {
  "inbox.mark": (s, a) =>
    onNotes(s, (n) => (a.ids.includes(n.id) ? { ...n, ...(a.read !== undefined ? { read: a.read } : {}), ...(a.cleared !== undefined ? { cleared: a.cleared } : {}) } : n)),
  "inbox.markAllRead": (s) => onNotes(s, (n) => ({ ...n, read: true })),
  "inbox.deleteCleared": (s) => onNotes(s, (n) => (n.cleared ? null : n)),
  "task.follow": (s, a) => {
    const d = s.details?.[a.taskId];
    if (!d) return s;
    const followers = a.on ? (d.followers.includes(a.userId) ? d.followers : [...d.followers, a.userId]) : d.followers.filter((u) => u !== a.userId);
    return { ...s, details: { ...s.details, [a.taskId]: { ...d, followers } } };
  },
};

/** A store mutation for `name`; the server returns nothing, so the store folds the apply in on commit. */
export function inboxMutation<N extends InboxMutationName>(me: string, name: N, args: InboxArgs<N>): Mutation<S> {
  return { name, args: args as Record<string, unknown>, apply: (s) => INBOX_APPLY[name](s, args, me) };
}

/** The notifications shown: the runner's, and those whose task or sprint the snapshot still has (it may have been trashed or hidden since). */
export const shownNotes = (s: Pick<S, "inbox" | "tasks" | "sprints">): InboxNote[] =>
  (s.inbox ?? []).filter((n) => n.runner || (n.sprintId ? s.sprints.some((x) => x.id === n.sprintId) : !!s.tasks[n.taskId]));

/** The sidebar's count: unread and not cleared (`inboxCount`, Base:12659-12673). */
export const inboxCount = (s: Pick<S, "inbox" | "tasks" | "sprints">): number => shownNotes(s).filter((n) => !n.read && !n.cleared).length;

/** The current tab's notifications, newest first (Base:12263-12276). */
export function tabNotes(notes: InboxNote[], tab: InboxTab): InboxNote[] {
  return notes.filter((n) => (tab === "cleared" ? n.cleared : !n.cleared && (tab !== "unread" || !n.read)));
}

/** Newest 200 plus every unread (and not cleared) one, newest first (`withCappedNotes`). Stable for equal times. */
export function keepNotes<N extends { read: boolean; cleared: boolean; createdAt: number }>(notes: N[]): N[] {
  return [...notes].sort((a, b) => b.createdAt - a.createdAt).filter((n, i) => i < MAX_NOTES || (!n.read && !n.cleared));
}
