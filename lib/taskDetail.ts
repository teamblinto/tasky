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
import { formatDuration, isIsoDate, MAX_PM_MINS } from "./estimates.ts";
import { ID_PATTERN } from "./ids.ts";
import { richTextToPlain } from "./richText.ts";
import type { ChangeState, RiskReason, RunState } from "./runner.ts";
import type { Mutation } from "./store.ts";
import type { RunOutcome } from "./workflow.ts";

/** Set on what an AI run made: it shows as AI_NAME. `startedBy` is "" when that account is gone. */
export type DetailRun = { id: string; startedBy: string };
export const AI_NAME = "Claude";

/** A file's metadata (the bytes are at /api/files/<id>, lib/files.ts fileUrl). */
export type DetailFile = { id: string; name: string; size: number; type: string; addedBy: string; addedOn: number; run?: DetailRun };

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
  /** Its attachments (not the images inside its text), oldest first. */
  files: DetailFile[];
  run?: DetailRun;
};

/** One task history line (model/history.js; the `activity` table). */
export type DetailActivity = { id: string; actor: string; type: string; from: unknown; to: unknown; sub: string; at: number; run?: DetailRun };

export type TaskDetail = {
  id: string;
  /** Description and Blocked reason: sanitised HTML. */
  desc: string;
  blockNote: string;
  links: { url: string; title: string }[];
  /** The task's attachments, oldest first. */
  attachments: DetailFile[];
  /** The manager's estimate (model/managerTime.js). */
  pmEstimate: string;
  /** Its days (ISO date → working minutes), when the manager split it; else it is all on the due date. */
  pmEstimateDays?: Record<string, number>;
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
  /** Its AI runs, newest first, at most MAX_TASK_RUNS. */
  runs: { id: string; statusId: string; state: RunState; startedBy: string; createdAt: number; outcome?: RunOutcome }[];
  /** Its pull request in the project's repository. Not for guests. `reasons`: why it is risky, while it waits. */
  repo?: DetailRepo;
  /** Who follows the task (task_followers, Phase 10), oldest first. */
  followers: string[];
};

export type DetailRepo = { state: ChangeState; number: number; url: string; reason: string; reasons: RiskReason[] };

/** At most 200 history lines per task (history.js MAX_TASK_ACTIVITY). */
export const MAX_TASK_ACTIVITY = 200;
export const MAX_TASK_RUNS = 50;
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
  // The description is a collaborative document (Phase 8): written only through /api/collab.
  "task.setText": z.object({ id: ref, field: z.enum(["blockNote"]), html }).strict(),
  /** The task's links, in order (add, edit, delete from the link menu). */
  "task.setLinks": z.object({ id: ref, links: z.array(link).max(50) }).strict(),
  /** The manager's own estimate ("2h", "" to clear): the manager, or an owner or manager role. */
  "task.setPmEstimate": z
    .object({
      id: ref,
      pmEstimate: z.string().max(40),
      /** Per day (ISO date → working minutes); left out: the whole estimate goes on the due date. */
      pmEstimateDays: z
        .record(z.string().refine(isIsoDate), z.number().int().positive().max(MAX_PM_MINS))
        .refine((d) => Object.keys(d).length <= 400 && Object.values(d).reduce((x, y) => x + y, 0) <= MAX_PM_MINS)
        .optional(),
    })
    .strict(),
  /** Remove an attachment (soft, in a batch): anyone who can edit its task or comment. */
  "file.remove": z.object({ id: ref }).strict(),
  /** Bring a removed batch back (Undo, Phase 13). */
  "file.restore": z.object({ batch: ref }).strict(),
} as const;

export type DetailMutationName = keyof typeof DETAIL_SCHEMAS;
export type DetailArgs<N extends DetailMutationName> = z.infer<(typeof DETAIL_SCHEMAS)[N]>;

/** What these mutations return: the committed detail of the task, when the caller can still open it. */
export type DetailResult = { detail: TaskDetail | null; taskId: string; batch?: string };

/**
 * What task.setPmEstimate stores: with days, their total as the label (days
 * of 0 dropped; none at all clears it); without, the label as typed and no
 * days. Server and optimistic apply alike.
 */
export function pmEstimateInput(a: { pmEstimate: string; pmEstimateDays?: Record<string, number> }): { pmEstimate: string | null; pmEstimateDays: Record<string, number> | null } {
  if (!a.pmEstimateDays) return { pmEstimate: a.pmEstimate.trim() || null, pmEstimateDays: null };
  const days = Object.fromEntries(Object.entries(a.pmEstimateDays).filter(([, m]) => m > 0).sort(([x], [y]) => x.localeCompare(y)));
  const total = Object.values(days).reduce((x, y) => x + y, 0);
  return total ? { pmEstimate: formatDuration(total), pmEstimateDays: days } : { pmEstimate: null, pmEstimateDays: null };
}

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
                { id: a.id, author: me, replyTo: a.replyTo && d.comments.some((c) => c.id === a.replyTo) ? a.replyTo : "", html: a.html, createdAt: now(), edited: false, likes: [], files: [] },
              ],
            },
      ),
    "comment.edit": (s, a) => onComment(s, a.id, (c) => (c.author === me ? { ...c, html: a.html, edited: true } : c)),
    "comment.delete": (s, a) => onComment(s, a.id, () => null),
    "comment.like": (s, a) =>
      onComment(s, a.id, (c) => ({ ...c, likes: a.liked ? (c.likes.includes(me) ? c.likes : [...c.likes, me]) : c.likes.filter((u) => u !== me) })),
    "task.setText": (s, a) => withDetail(s, a.id, (d) => ({ ...d, [a.field]: a.html })),
    "task.setLinks": (s, a) => withDetail(s, a.id, (d) => ({ ...d, links: a.links })),
    "task.setPmEstimate": (s, a) => {
      const pm = pmEstimateInput(a);
      const fields = { pmEstimate: pm.pmEstimate ?? "", pmEstimateDays: pm.pmEstimateDays ?? undefined };
      const next = withDetail(s, a.id, (d) => ({ ...d, ...fields }));
      const t = next.tasks[a.id];
      const pmEstimates = { ...(next.time?.pmEstimates ?? {}) };
      if (fields.pmEstimate) pmEstimates[a.id] = fields.pmEstimate;
      else delete pmEstimates[a.id];
      const time = next.time ? { ...next.time, pmEstimates } : next.time;
      // The task's copy too: sprint load and Workload read it (Phase 12).
      return { ...next, time, tasks: t ? { ...next.tasks, [a.id]: { ...t, ...fields } } : next.tasks };
    },
    "file.remove": (s, a) => {
      const details = Object.fromEntries(
        Object.entries(s.details ?? {}).map(([k, d]) => [
          k,
          d.attachments.some((f) => f.id === a.id) || d.comments.some((c) => c.files.some((f) => f.id === a.id))
            ? { ...d, attachments: d.attachments.filter((f) => f.id !== a.id), comments: d.comments.map((c) => ({ ...c, files: c.files.filter((f) => f.id !== a.id) })) }
            : d,
        ]),
      );
      return s.details ? { ...s, details } : s;
    },
    // What comes back is the server's to say: the result's detail.
    "file.restore": (s) => s,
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

// ---------------------------------------------------------------------------
// Display helpers for the detail (pure; tested against the prototype).
// ---------------------------------------------------------------------------

/** "5 minutes ago" … "Just now", with the full date and time for the tooltip (permissions.js relativeTime). */
export function relativeTime(at: number, now: number, fullDate: (d: Date) => string): { time: string; timeTooltip: string; timeISO: string | undefined } {
  if (!Number.isFinite(at)) return { time: "Date unavailable", timeTooltip: "", timeISO: undefined };
  const secs = Math.max(0, Math.floor((now - at) / 1000));
  const unit = (
    [
      [31536000, "year"],
      [2592000, "month"],
      [604800, "week"],
      [86400, "day"],
      [3600, "hour"],
      [60, "minute"],
    ] as const
  ).find(([s]) => secs >= s);
  const n = unit ? Math.floor(secs / unit[0]) : 0;
  const d = new Date(at);
  return { time: unit ? `${n} ${unit[1]}${n === 1 ? "" : "s"} ago` : "Just now", timeTooltip: fullDate(d), timeISO: d.toISOString() };
}

/** One line of a comment for a reply quote: plain text, ≤ 90 characters (commentReplies.js). */
export function commentSnippet(html: string, max = 90): string {
  const text = richTextToPlain(html).replace(/\s+/g, " ").trim() || (/<img\b/i.test(html || "") ? "Image" : "");
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

export type ActivityIcon = "status" | "check" | "reopen" | "person" | "calendar" | "flag" | "edit" | "move" | "subtask" | "clock" | "clip" | "repeat";
export type ActivityFmt = {
  person: (uid: string) => string;
  status: (id: string) => string;
  date: (iso: string) => string;
  duration: (mins: number) => string;
  /** A project's name, or "" when the reader can't open it. */
  project: (id: string) => string;
};

/** A history event as { icon, actor, text } (history.js describeActivity). */
export function describeActivity(e: { actor: string; type: string; from: unknown; to: unknown; run?: DetailRun }, fmt: ActivityFmt): { icon: ActivityIcon; actor: string; text: string } | null {
  const s = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
  const from = s(e.from);
  const to = s(e.to);
  const P = (uid: string) => (uid ? fmt.person(uid) : "nobody");
  const q = (x: string) => `“${x}”`;
  const change = (what: string, show: (x: string) => string) => (!from ? `set the ${what} to ${show(to)}` : !to ? `removed the ${what}` : `changed the ${what} from ${show(from)} to ${show(to)}`);
  const actor = e.run ? AI_NAME : e.actor ? fmt.person(e.actor) : "";
  switch (e.type) {
    case "status":
      if (to === "done") return { icon: "check", actor, text: "completed this task" };
      if (from === "done") return { icon: "reopen", actor, text: "reopened this task" };
      return { icon: "status", actor, text: `changed status from ${fmt.status(from)} to ${fmt.status(to)}` };
    case "assignee":
      return { icon: "person", actor, text: !from ? `assigned this task to ${P(to)}` : !to ? "removed the assignee" : `changed the assignee from ${P(from)} to ${P(to)}` };
    case "pm":
      return { icon: "person", actor, text: change("manager", P) };
    case "due":
      return { icon: "calendar", actor, text: change("due date", fmt.date) };
    case "start":
      return { icon: "calendar", actor, text: change("start date", fmt.date) };
    case "priority":
      return { icon: "flag", actor, text: change("priority", (x) => x) };
    case "name":
      return { icon: "edit", actor, text: `renamed this task to ${q(to)}` };
    case "project": {
      const dest = (to && fmt.project(to)) || "another project";
      const src = from && (fmt.project(from) || "another project");
      return { icon: "move", actor, text: src && src !== dest ? `moved this task from ${src} to ${dest}` : `moved this task to ${dest}` };
    }
    case "subtask":
      return { icon: "subtask", actor, text: `added subtask ${q(to)}` };
    case "subdone":
      return { icon: "check", actor, text: `completed subtask ${q(to)}` };
    case "time":
      return { icon: "clock", actor, text: `logged ${fmt.duration(Number(e.to) || 0) || "0h"}` };
    case "attach":
      return { icon: "clip", actor, text: `attached ${to}` };
    case "repeat":
      return { icon: "repeat", actor, text: (actor ? "repeated this task" : "Repeated") + (to ? ` · next due ${fmt.date(to)}` : "") };
    case "created":
      return { icon: "repeat", actor: "", text: "Created as the next time of a repeating task" };
    default:
      return null;
  }
}

/** Whether a "created" line shows: only the next copy of a repeating task (TM:2329-2331). */
export const showsActivity = (e: { type: string; to: unknown }) => e.type !== "created" || !!(e.to as { repeat?: unknown } | null)?.repeat;

/**
 * Convert to subtask: the tasks that can be `id`'s parent (links.js
 * parentTaskCandidates): the same project, not in its own subtree, matching
 * `query`, deep enough room for its subtree under the level limit, A–Z.
 */
export function parentTaskCandidates(tasks: Record<string, { id: string; parent: string; projectId: string; name: string }>, id: string, query = "", max = Infinity): string[] {
  const t = tasks[id];
  if (!t) return [];
  const kids = new Map<string, string[]>();
  for (const x of Object.values(tasks)) if (x.parent) kids.set(x.parent, [...(kids.get(x.parent) ?? []), x.id]);
  const subtree = new Set([id]);
  for (const x of subtree) for (const k of kids.get(x) ?? []) subtree.add(k);
  const depth = (x: string, seen = new Set<string>()): number => (seen.has(x) ? 0 : (seen.add(x), Math.max(0, ...(kids.get(x) ?? []).map((k) => 1 + depth(k, seen)))));
  const level = (x: string) => {
    let n = 0;
    const seen = new Set<string>();
    for (let c = tasks[x]; c?.parent && tasks[c.parent] && !seen.has(c.id); c = tasks[c.parent]) {
      seen.add(c.id);
      n++;
    }
    return n;
  };
  const below = max === Infinity ? 0 : depth(id);
  const q = query.trim().toLowerCase();
  return Object.values(tasks)
    .filter((c) => !subtree.has(c.id) && !c.id.startsWith("_") && c.projectId === t.projectId && (c.name || "").toLowerCase().includes(q) && (max === Infinity || level(c.id) + 1 + below <= max))
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""))
    .map((c) => c.id);
}
