// Trash and Undo (Phase 13; feature-inventory A §1.10, §1.11, §2.16, B3 §12;
// architecture.md §5.4). The input schemas (checked again on the server,
// server/trash.ts), the shapes the server sends, and the pure display rules
// (lib/trash.js and history.js of the prototype), shared by both sides.
import { z } from "zod";
import { formatDate, formatDateTime, type DateFormatPrefs } from "./dateFormat.ts";
import type { NoteView } from "./notes.ts";
import type { DetailResult } from "./taskDetail.ts";
import type { Task } from "./tasks.ts";
import type { TimeEntry } from "./timeEntries.ts";

/** Deleted tasks and notes are removed for good this many days after deletion (trash.js:4). */
export const TRASH_DAYS = 30;
/** The Undo toast's life (history.js:13). */
export const TOAST_MS = 6000;
const DAY = 86_400_000;

const ref = z.string().min(1).max(64);

export const TRASH_SCHEMAS = {
  /** The Undo toast: everything deleted in `batchId` comes back, each item checked again. */
  undo: z.object({ batchId: ref }).strict(),
  /** Settings → Trash → Restore. */
  "trash.restore": z.object({ id: ref }).strict(),
  /** Settings → Trash → Delete forever (one entry). */
  "trash.delete": z.object({ id: ref }).strict(),
  /** Delete all: the entries the caller was shown; the server keeps only those they may manage (security.md F9). */
  "trash.deleteAll": z.object({ ids: z.array(ref).min(1).max(1000) }).strict(),
} as const;

export type TrashMutationName = keyof typeof TRASH_SCHEMAS;

/** A Trash row as the Settings tab shows it (GET /api/w/:ws/trash). Only entries the caller may manage. */
export type TrashEntry = {
  id: string;
  type: "task" | "note" | "projnote";
  name: string;
  projectId: string | null;
  /** Who deleted it (a user id), or null when that account is gone. */
  deletedBy: string | null;
  /** ms since epoch. */
  deletedAt: number;
  /** Its project was deleted: Restore is off ("Its project was deleted"). */
  orphaned: boolean;
};

/** What `undo` and `trash.restore` bring back, as the caller may now see it. */
export type RestoreResult = {
  tasks: Record<string, Task>;
  notes: NoteView[];
  /** Details of the tasks whose comments, files or time entries came back. */
  details: DetailResult[];
  /** Time entries that came back (the snapshot's time slice). */
  entries: TimeEntry[];
  /** The caller's Priority List, when restoring changed it. */
  priorityOrder: string[] | null;
};

/** Days until an entry is removed for good (0 = today) (trash.js trashDaysLeft). */
export function trashDaysLeft(deletedAt: number, now = Date.now()): number {
  return Math.max(0, Math.ceil((deletedAt + TRASH_DAYS * DAY - now) / DAY));
}

/** "Deletes today", "1 day left", "N days left" (TrashSection.jsx:4-8). */
export function daysLeftLabel(deletedAt: number, now = Date.now()): string {
  const days = trashDaysLeft(deletedAt, now);
  if (days <= 0) return "Deletes today";
  return days === 1 ? "1 day left" : `${days} days left`;
}

/** "Today", "Yesterday" or the date in the person's format (trash.js deletedLabel). */
export function deletedLabel(deletedAt: number, now = Date.now(), prefs?: DateFormatPrefs): string {
  const day = (time: number) => new Date(new Date(time).toDateString()).getTime();
  const days = Math.round((day(now) - day(deletedAt)) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return formatDate(deletedAt, prefs, { style: "numeric" });
}

/** The tooltip: "Deleted Mon, 10/12/2026, 4:30 pm" (trash.js deletedTip). */
export const deletedTip = (deletedAt: number, prefs?: DateFormatPrefs): string => `Deleted ${formatDateTime(deletedAt, prefs)}`;

export const TRASH_TYPE_LABEL: Record<TrashEntry["type"], string> = { task: "Task", projnote: "Project note", note: "Note" };

/** What a deletion is, for the toast's text (history.js:78-82, 89-155). */
export type UndoKind = "task" | "subtask" | "note" | "comment" | "time" | "link" | "attachment";

const TEXTS: Record<UndoKind, [one: string, many: string]> = {
  task: ["Task deleted", "Task deleted"],
  subtask: ["Subtask deleted", "Subtask deleted"],
  note: ["Note deleted", "Note deleted"],
  comment: ["Comment deleted", "Comments deleted"],
  time: ["Time entry deleted", "Time entries deleted"],
  link: ["Link deleted", "Links deleted"],
  attachment: ["Attachment deleted", "Attachments deleted"],
};

/**
 * The toast text for what one change deleted: each kind's own text; several
 * different texts → "{N} items deleted"; the same text twice still shows once
 * (`new Set(texts).size === 1`, history.js:151).
 */
export function undoText(parts: { kind: UndoKind; count: number }[]): string {
  const texts = parts.filter((p) => p.count > 0).map((p) => TEXTS[p.kind][p.count === 1 ? 0 : 1]);
  if (!texts.length) return "";
  return new Set(texts).size === 1 ? texts[0] : `${texts.length} items deleted`;
}

/** How many rows a delete took out, for the toast's singular or plural text (a Timesheet cell can remove several). */
export function undoCountOf(name: string, result: unknown): number {
  const removed = (result as { removed?: unknown } | null)?.removed;
  return name === "time.setDay" && Array.isArray(removed) ? Math.max(1, removed.length) : 1;
}

/**
 * The mutations that offer the Undo toast, and what each deleted. A mutation
 * whose result carries no `batch` (an empty note, a project's or space's
 * delete) shows none.
 */
export function undoKindOf(name: string, result: unknown): UndoKind | null {
  const r = result as { batch?: unknown; subtask?: unknown } | null;
  if (!r || typeof r.batch !== "string") return null;
  switch (name) {
    case "task.delete":
      return r.subtask ? "subtask" : "task";
    case "note.delete":
      return "note";
    case "comment.delete":
      return "comment";
    case "file.remove":
      return "attachment";
    case "time.delete":
    case "time.setDay": // a cell lowered or cleared removed entries (history.js deletionToast, "logs")
      return "time";
    default:
      return null;
  }
}
