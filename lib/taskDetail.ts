// Task detail (Phase 6): the lazy task fields the snapshot leaves out
// (spike S8 note), the task's comments and its history, read once per open
// task (GET /api/w/:ws/tasks/:id) and kept in the store's `details` slice.
// Also the comment and detail-only task mutations: their input schemas
// (checked again on the server, server/comments.ts, server/tasks.ts) and
// their optimistic applies (R1). Server-owned fields (author, created_at,
// edited_at, likes of other people, activity, notifications) are never
// input (security.md §8.3).
import { z } from "zod";
import type { Snapshot } from "../server/snapshot.ts";
import { ID_PATTERN } from "./ids.ts";
import { richTextToPlain } from "./richText.ts";
import type { Mutation } from "./store.ts";

export type DetailComment = {
  id: string;
  /** The author's user id ("" when the account is gone). */
  author: string;
  /** The id of the comment this one answers, or "". */
  replyTo: string;
  /** Sanitised rich HTML (may be "" for a files-only comment). */
  html: string;
  /** ms since epoch. */
  createdAt: number;
  edited: boolean;
  /** Who liked it, oldest first. */
  likes: string[];
};

/** One task history line (model/history.js; the `activity` table). */
export type DetailActivity = { id: string; actor: string; type: string; from: unknown; to: unknown; sub: string; at: number };

export type TaskDetail = {
  id: string;
  /** Description and Blocked reason: sanitised HTML. */
  desc: string;
  blockNote: string;
  links: { url: string; title: string }[];
  /** The manager's estimate (model/managerTime.js). */
  pmEstimate: string;
  createdBy: string;
  /** ms since epoch. */
  createdAt: number;
  /** Logged time on the task (time entries arrive in full with Phase 11). */
  logged: { mins: number; count: number; pmMins: number };
  comments: DetailComment[];
  /** Oldest first, at most the newest 200 (MAX_TASK_ACTIVITY). */
  activity: DetailActivity[];
  /** Per child task: whether it has a description or links (the subtask rows' small icons). */
  subFlags: Record<string, { desc: boolean; links: boolean }>;
};

/** At most 200 history lines per task (history.js MAX_TASK_ACTIVITY). */
export const MAX_TASK_ACTIVITY = 200;
/** Comment HTML cap (security.md §8.2). */
export const MAX_COMMENT_HTML = 50_000;

const newId = z.string().regex(ID_PATTERN);
const ref = z.string().min(1).max(64);
const html = z.string().max(MAX_COMMENT_HTML);
const link = z.object({ url: z.string().min(1).max(2000), title: z.string().max(500) }).strict();

export const DETAIL_SCHEMAS = {
  /** Write a comment, or a reply (`replyTo`, kept only while that comment exists). */
  "comment.create": z.object({ id: newId, taskId: ref, html, replyTo: ref.optional() }).strict(),
  /** Edit a comment: its author only (security.md F4). */
  "comment.edit": z.object({ id: ref, html }).strict(),
  /** Delete: the author, or an owner or manager who can open the task (F4). */
  "comment.delete": z.object({ id: ref }).strict(),
  /** Like or unlike, for the caller only. */
  "comment.like": z.object({ id: ref, liked: z.boolean() }).strict(),
  /** The description or the Blocked reason (local-mode editors; collaborative from Phase 8). */
  "task.setText": z.object({ id: ref, field: z.enum(["desc", "blockNote"]), html }).strict(),
  /** The task's links, in order (add, edit, delete from the link menu). */
  "task.setLinks": z.object({ id: ref, links: z.array(link).max(50) }).strict(),
  /** The manager's own estimate ("2h", "" to clear): the manager, or an owner or manager role. */
  "task.setPmEstimate": z.object({ id: ref, pmEstimate: z.string().max(40) }).strict(),
} as const;

export type DetailMutationName = keyof typeof DETAIL_SCHEMAS;
export type DetailArgs<N extends DetailMutationName> = z.infer<(typeof DETAIL_SCHEMAS)[N]>;

/** What these mutations return: the committed detail of the task, when the caller can still open it. */
export type DetailResult = { detail: TaskDetail | null; taskId: string; batch?: string };

type S = Snapshot;

/** The task whose comment `commentId` is, from the loaded details. */
export function taskOfComment(s: S, commentId: string): string {
  for (const d of Object.values(s.details ?? {})) if (d.comments.some((c) => c.id === commentId)) return d.id;
  return "";
}

const withDetail = (s: S, id: string, fn: (d: TaskDetail) => TaskDetail): S => {
  const d = s.details?.[id];
  return d ? { ...s, details: { ...s.details, [id]: fn(d) } } : s;
};
const onComment = (s: S, commentId: string, fn: (c: DetailComment) => DetailComment | null): S =>
  withDetail(s, taskOfComment(s, commentId), (d) => ({
    ...d,
    comments: d.comments.flatMap((c) => {
      if (c.id !== commentId) return [c];
      const next = fn(c);
      return next ? [next] : [];
    }),
  }));

/**
 * The optimistic applies. Comment HTML is shown as typed (the editor
 * already holds sanitised markup); the server's sanitised copy replaces it
 * on commit.
 */
export function detailApply(me: string, now: () => number = Date.now): { [N in DetailMutationName]: (s: S, a: DetailArgs<N>) => S } {
  return {
    "comment.create": (s, a) =>
      withDetail(s, a.taskId, (d) =>
        d.comments.some((c) => c.id === a.id)
          ? d
          : {
              ...d,
              comments: [
                ...d.comments,
                { id: a.id, author: me, replyTo: a.replyTo && d.comments.some((c) => c.id === a.replyTo) ? a.replyTo : "", html: a.html, createdAt: now(), edited: false, likes: [] },
              ],
            },
      ),
    "comment.edit": (s, a) => onComment(s, a.id, (c) => (c.author === me ? { ...c, html: a.html, edited: true } : c)),
    "comment.delete": (s, a) => onComment(s, a.id, () => null),
    "comment.like": (s, a) =>
      onComment(s, a.id, (c) => ({ ...c, likes: a.liked ? (c.likes.includes(me) ? c.likes : [...c.likes, me]) : c.likes.filter((u) => u !== me) })),
    "task.setText": (s, a) => withDetail(s, a.id, (d) => ({ ...d, [a.field]: a.html })),
    "task.setLinks": (s, a) => withDetail(s, a.id, (d) => ({ ...d, links: a.links })),
    "task.setPmEstimate": (s, a) => withDetail(s, a.id, (d) => ({ ...d, pmEstimate: a.pmEstimate.trim() })),
  };
}

/** Merges a committed detail back in (or drops it: the task can't be opened any more). */
export function mergeDetail(s: S, result: unknown): S {
  const r = result as Partial<DetailResult> | null;
  if (!r?.taskId) return s;
  const details = { ...s.details };
  if (r.detail) details[r.taskId] = r.detail;
  else delete details[r.taskId];
  return { ...s, details };
}

/** A store mutation for `name`: the optimistic apply, then the detail as committed. */
export function detailMutation<N extends DetailMutationName>(me: string, name: N, args: DetailArgs<N>): Mutation<S> {
  const apply = (s: S) => detailApply(me)[name](s, args);
  return { name, args: args as Record<string, unknown>, apply, commit: (s, result) => mergeDetail(apply(s), result) };
}

/** A comment's text for a notification: its plain text, or what it carries (TM:1398-1405). Clipped to 140. */
export function commentNoteText(html: string, attachments: { name: string }[] = []): string {
  const text =
    richTextToPlain(html).trim() ||
    (attachments.length ? `Attached ${attachments.length === 1 ? attachments[0].name : `${attachments.length} files`}` : /<img\b/i.test(html) ? "Shared an image" : "");
  return text;
}
