// Time entries and the per-person timer (Phase 11; feature-inventory B1.4,
// B2 §0.4, §1.6): the prototype's lib/timeEntries.js and lib/timer.js, the
// Timesheet cell's save algorithm (`vE`, TMB:6827-6895), the mutation input
// schemas and the client's optimistic applies. Pure: the server
// (server/time.ts) runs the same rules. The author (`who`) and the logged
// minutes (`mins`, break share added) are the server's (security.md §8.3);
// the applies mirror them to draw the optimistic state.
import { z } from "zod";
import type { Snapshot } from "../server/snapshot.ts";
import { formatTime, type DateFormatPrefs } from "./dateFormat.ts";
import { formatDuration, isIsoDate, parseWorkDuration, workToTotalMinutes, type WorkSchedule } from "./estimates.ts";
import { ID_PATTERN } from "./ids.ts";
import type { Mutation } from "./store.ts";

/** A time entry as the client holds it (was task.logs[], B1.4.1). `who` is "" when the author's account is gone. */
export type TimeEntry = {
  id: string;
  taskId: string;
  who: string;
  date: string;
  /** "HH:MM" start, or "". */
  time: string;
  /** Logged minutes, break share included. */
  mins: number;
  /** Working minutes as typed (null on old entries: use `mins`). */
  workMins: number | null;
  note: string;
  billable: boolean;
};

/** The snapshot's time slice: entries on the tasks it carries, and their managers' own estimates (Workload, Team). */
export type TimeSlice = { entries: Record<string, TimeEntry>; pmEstimates: Record<string, string> };

/** One person's timer (memberships.timer, B1.4.4): wall-clock, so it runs while the app is closed. */
export type Timer = { taskId: string; startedAt: number | null; elapsedMs: number; paused: boolean; since: number };

// ---- Durations (timeEntries.js) -------------------------------------------

/** Working time as typed: "1h 30m", "1.5h", "45m", "1:30" or plain hours; "" and "0" are 0; null when unreadable. */
export function parseEntryDuration(text: unknown): number | null {
  const m = /^\s*(\d+):([0-5]\d)\s*$/.exec(String(text ?? ""));
  if (m) return +m[1] * 60 + +m[2];
  return parseWorkDuration(text);
}

const ENTRY_FORMAT_ERROR = "Try a format like 1h 30m, 45m or 1:30.";
const ENTRY_TOO_LONG = "One entry can be up to 24h. Enter the time you worked, or log the rest separately.";
/** The most one entry may hold, in working minutes. */
export const MAX_ENTRY_MINS = 1440;
/** The most an entry may total with its break share (about 10 years). */
export const MAX_TOTAL_MINS = 5256000;

/** Why `text` can't be saved ("" when it can, or nothing is typed). `zeroOk`: a Timesheet cell, where 0 clears the day. */
export function entryDurationError(text: unknown, zeroOk = false): string {
  if (!String(text ?? "").trim()) return "";
  const n = parseEntryDuration(text);
  if (n === null) return ENTRY_FORMAT_ERROR;
  if (n > MAX_ENTRY_MINS) return ENTRY_TOO_LONG;
  if (!n && !zeroOk) return "Enter at least 1 minute.";
  return "";
}

/** Logged minutes for `work` minutes on `day`: the break share added, whole minutes. */
export const entryMinutes = (work: number, w: WorkSchedule, day: string) => Math.round(workToTotalMinutes(work, w, day));

/** "1h worked + 8m break"; "" without a break share. */
export function breakSplit(mins: number, workMins?: number | null): string {
  const n = Math.round(mins || 0);
  const a = Math.round(workMins ?? n);
  return n > a ? `${formatDuration(a) || "0h"} worked + ${formatDuration(n - a)} break` : "";
}

/** Minutes after midnight for "HH:MM" (null when not a valid time). */
export function clockMinutes(v: unknown): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(v ?? ""));
  return m ? +m[1] * 60 + +m[2] : null;
}

/** "10:00–11:30 am": an entry's start and end ("" without a start). */
export function entryTimeRange(start: string, mins: number, prefs?: DateFormatPrefs): string {
  const a = clockMinutes(start);
  if (a === null) return "";
  const b = (a + Math.round(mins || 0)) % 1440;
  const hm = (x: number) => `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  let l = formatTime(hm(a), prefs);
  const r = formatTime(hm(b), prefs);
  // Same half of the day: the am / pm shows once, at the end.
  if (!prefs?.time24 && a < 720 === b < 720) l = l.replace(/ [ap]m$/, "");
  return `${l}–${r}`;
}

/** Local "YYYY-MM-DD" of a Date. */
export const localIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** "HH:MM" of a Date, rounded down to 15 minutes (the Log time default and a cell's new entry). */
export const quarterTime = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(Math.floor(d.getMinutes() / 15) * 15).padStart(2, "0")}`;

/** Soft warnings (never blocking): the entry starts in the future. */
export function entryWarnings(e: { date: string; time: string }, o: { today?: string; now?: Date } = {}): string[] {
  const a = clockMinutes(e.time);
  if (!e.date || a === null) return [];
  const now = o.now || new Date();
  const local = localIso(now);
  const today = o.today || local;
  return e.date > today || (e.date === today && today === local && a > now.getHours() * 60 + now.getMinutes()) ? ["This entry is in the future."] : [];
}

/** The time entry editor's draft (`logEdit`, TM:481-517). */
export type EntryDraft = {
  taskId: string;
  entryId: string;
  base: TimeEntry;
  baseWork: number;
  baseDate: string;
  baseTime: string;
  duration: string;
  date: string;
  time: string;
  note: string;
  billable: boolean;
  error: string;
};

export function entryDraft(e: TimeEntry, today: string): EntryDraft {
  // Whole minutes, as typed (older entries could have seconds).
  const work = Math.round(e.workMins ?? e.mins);
  const date = e.date || today;
  const time = e.time || "10:00";
  return { taskId: e.taskId, entryId: e.id, base: e, baseWork: work, baseDate: date, baseTime: time, duration: formatDuration(work), date, time, note: e.note || "", billable: e.billable === true, error: "" };
}

export function isTimeEntryDirty(d: EntryDraft | null | undefined): boolean {
  return (
    !!d &&
    (parseEntryDuration(d.duration) !== d.baseWork ||
      d.date !== d.baseDate ||
      d.time !== d.baseTime ||
      d.note.trim() !== (d.base.note || "").trim() ||
      d.billable !== (d.base.billable === true))
  );
}

/** The editor's blocking errors (timeEntries.js validateTimeEntry). */
export function validateTimeEntry(d: Pick<EntryDraft, "duration" | "date" | "time">, w: WorkSchedule): string {
  const err = String(d.duration ?? "").trim() ? entryDurationError(d.duration) : "Enter the time you worked.";
  if (err) return err;
  if (!isIsoDate(d.date)) return "Choose a valid date.";
  if (clockMinutes(d.time) === null) return "Choose a valid time.";
  return workToTotalMinutes(parseEntryDuration(d.duration) ?? 0, w, d.date) > MAX_TOTAL_MINS ? "The total time is too large." : "";
}

/**
 * An edit applied (timeEntries.js applyTimeEntryEdit): the minutes are
 * recomputed only when the duration or the date changed, so a later change
 * to the break schedule never alters an old entry.
 */
export function applyEntryEdit(e: TimeEntry, x: { workMins: number; date: string; time: string; note: string; billable: boolean }, w: WorkSchedule): TimeEntry {
  const recompute = x.workMins !== Math.round(e.workMins ?? e.mins) || x.date !== e.date;
  return { ...e, date: x.date, time: x.time, note: x.note.trim(), billable: x.billable, ...(recompute ? { workMins: x.workMins, mins: entryMinutes(x.workMins, w, x.date) } : {}) };
}

// ---- A Timesheet cell (vE, TMB:6827-6895) ---------------------------------

export type DayChange = { add: Omit<TimeEntry, "id" | "taskId" | "who"> | null; set: { id: string; workMins: number; mins: number }[]; remove: string[] };

/**
 * A cell set to `work` working minutes: my entries on that task and day
 * grow by one new entry, or shrink latest first (an entry reaching 0 is
 * removed). 0 clears the day. `time`: the new entry's start (now, rounded
 * down to 15 minutes); `billable`: the workspace default.
 */
export function dayChange(mine: TimeEntry[], work: number, day: string, w: WorkSchedule, time: string, billable: boolean): DayChange {
  const out: DayChange = { add: null, set: [], remove: [] };
  const current = Math.round(mine.reduce((s, e) => s + (e.workMins ?? e.mins), 0));
  if (current === work) return out;
  if (work > current) {
    const diff = work - current;
    out.add = { date: day, time, workMins: diff, mins: entryMinutes(diff, w, day), note: "", billable };
    return out;
  }
  let cut = current - work;
  const latest = [...mine].sort((a, b) => (b.time || "").localeCompare(a.time || ""));
  for (const e of latest) {
    if (cut <= 0) break;
    const had = e.workMins ?? e.mins;
    const take = Math.min(had, cut);
    cut -= take;
    const left = had - take;
    const mins = entryMinutes(left, w, day);
    if (mins <= 0) out.remove.push(e.id);
    else out.set.push({ id: e.id, workMins: left, mins });
  }
  return out;
}

// ---- The timer (lib/timer.js) ---------------------------------------------

export const newTimer = (taskId: string, now = Date.now()): Timer => ({ taskId, startedAt: now, elapsedMs: 0, paused: false, since: now });
export const timerElapsedMs = (t: Timer | null | undefined, now = Date.now()) => (!t ? 0 : Math.max(0, (t.elapsedMs || 0) + (t.startedAt && !t.paused ? now - t.startedAt : 0)));
export const pauseTimer = (t: Timer, now = Date.now()): Timer => ({ ...t, elapsedMs: timerElapsedMs(t, now), startedAt: null, paused: true });
export const resumeTimer = (t: Timer, now = Date.now()): Timer => ({ ...t, startedAt: now, paused: false });
/** Whole minutes of work for Log time: the nearest minute, at least 1. */
export const timerWorkMinutes = (t: Timer | null | undefined, now = Date.now()) => Math.max(1, Math.round(timerElapsedMs(t, now) / 60000));
/** "0:42:10". */
export function formatClock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** A stored timer, or null when the jsonb isn't one. */
export function asTimer(v: unknown): Timer | null {
  const t = v as Partial<Timer> | null;
  if (!t || typeof t !== "object" || typeof t.taskId !== "string" || typeof t.since !== "number") return null;
  return { taskId: t.taskId, startedAt: typeof t.startedAt === "number" ? t.startedAt : null, elapsedMs: typeof t.elapsedMs === "number" ? t.elapsedMs : 0, paused: t.paused === true, since: t.since };
}

// ---- Mutations ------------------------------------------------------------

const newId = z.string().regex(ID_PATTERN);
/** An existing row (seed ids predate R3). */
const ref = z.string().min(1).max(64);
const isoDate = z.string().refine(isIsoDate);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const entryFields = {
  date: isoDate,
  time: clock,
  workMins: z.number().int().min(1).max(MAX_ENTRY_MINS),
  note: z.string().max(5000),
  billable: z.boolean(),
};

export const TIME_SCHEMAS = {
  /** Log time (B1.4.5): one new entry, as the caller. */
  "time.create": z.object({ id: newId, taskId: ref, ...entryFields }).strict(),
  /** The time entry editor (B1.4.6): your own entry only. */
  "time.edit": z.object({ id: ref, ...entryFields }).strict(),
  /** Your own entry, softly, in a batch (Undo, Phase 13). */
  "time.delete": z.object({ id: ref }).strict(),
  /** A Timesheet cell (B2 §1.6): my working time on a task and day. `id`: the new entry's, when it grows. */
  "time.setDay": z.object({ id: newId, taskId: ref, date: isoDate, time: clock, workMins: z.number().int().min(0).max(MAX_ENTRY_MINS) }).strict(),
  /** Start or resume on `taskId`; `replace` drops another task's timer ("Discard and switch"). */
  "timer.start": z.object({ taskId: ref, replace: z.boolean().optional() }).strict(),
  "timer.pause": z.object({}).strict(),
  "timer.resume": z.object({}).strict(),
  /** "Discard time": the timer is dropped, nothing is logged. */
  "timer.discard": z.object({}).strict(),
  /** Stop and log: the entry on the timer's task, then the timer is cleared (or `next` starts: "Log time and switch"). */
  "timer.log": z.object({ id: newId, ...entryFields, next: ref.optional() }).strict(),
} as const;

export type TimeMutationName = keyof typeof TIME_SCHEMAS;
export type TimeArgs<N extends TimeMutationName> = z.infer<(typeof TIME_SCHEMAS)[N]>;
/** What every time mutation returns: the caller's timer and the changed entries as committed. */
export type TimeResult = { timer: Timer | null; entries: TimeEntry[]; removed: string[]; batch?: string };

type S = Snapshot;
const timerOf = (s: S) => asTimer(s.membership.timer);
const withTimer = (s: S, timer: Timer | null): S => ({ ...s, membership: { ...s.membership, timer } });
const withEntries = (s: S, put: TimeEntry[], drop: string[] = []): S => {
  const entries = { ...s.time.entries };
  for (const id of drop) delete entries[id];
  for (const e of put) entries[e.id] = e;
  return { ...s, time: { ...s.time, entries } };
};
const newEntry = (s: S, id: string, taskId: string, a: z.infer<z.ZodObject<typeof entryFields>>): TimeEntry => ({
  id,
  taskId,
  who: s.me.id,
  date: a.date,
  time: a.time,
  workMins: a.workMins,
  mins: entryMinutes(a.workMins, s.settings.work, a.date),
  note: a.note.trim(),
  billable: a.billable,
});
/** My live entries on a task and day. */
export const myDayEntries = (s: S, taskId: string, date: string) => Object.values(s.time.entries).filter((e) => e.taskId === taskId && e.date === date && e.who === s.me.id);

export const TIME_APPLY: { [N in TimeMutationName]: (s: S, a: TimeArgs<N>, now: number) => S } = {
  "time.create": (s, a) => withEntries(s, [newEntry(s, a.id, a.taskId, a)]),
  "time.edit": (s, a) => {
    const e = s.time.entries[a.id];
    return e ? withEntries(s, [applyEntryEdit(e, a, s.settings.work)]) : s;
  },
  "time.delete": (s, a) => withEntries(s, [], [a.id]),
  "time.setDay": (s, a) => {
    const c = dayChange(myDayEntries(s, a.taskId, a.date), a.workMins, a.date, s.settings.work, a.time, s.wsSettings.billableDefault);
    const put: TimeEntry[] = c.set.flatMap((x) => (s.time.entries[x.id] ? [{ ...s.time.entries[x.id], workMins: x.workMins, mins: x.mins }] : []));
    if (c.add) put.push({ ...c.add, id: a.id, taskId: a.taskId, who: s.me.id });
    return withEntries(s, put, c.remove);
  },
  "timer.start": (s, a, now) => {
    const t = timerOf(s);
    if (t && t.taskId === a.taskId) return t.paused ? withTimer(s, resumeTimer(t, now)) : s;
    return !t || a.replace ? withTimer(s, newTimer(a.taskId, now)) : s;
  },
  "timer.pause": (s, _a, now) => {
    const t = timerOf(s);
    return t && !t.paused ? withTimer(s, pauseTimer(t, now)) : s;
  },
  "timer.resume": (s, _a, now) => {
    const t = timerOf(s);
    return t && t.paused ? withTimer(s, resumeTimer(t, now)) : s;
  },
  "timer.discard": (s) => withTimer(s, null),
  "timer.log": (s, a, now) => {
    const t = timerOf(s);
    if (!t) return s;
    return withTimer(withEntries(s, [newEntry(s, a.id, t.taskId, a)]), a.next && a.next !== t.taskId ? newTimer(a.next, now) : null);
  },
};

/** Merges a committed result: the server's timer and rows replace the optimistic ones. */
export function mergeTimeResult(s: S, result: unknown): S {
  const r = result as Partial<TimeResult> | null;
  if (!r) return s;
  const next = withEntries(s, r.entries ?? [], r.removed ?? []);
  return r.timer !== undefined ? withTimer(next, r.timer) : next;
}

/** A store mutation: the optimistic apply (clocked once, so a re-apply draws the same state), then the committed result. */
export function timeMutation<N extends TimeMutationName>(name: N, args: TimeArgs<N>, now = Date.now()): Mutation<S> {
  const apply = (s: S) => TIME_APPLY[name](s, args, now);
  return { name, args: args as Record<string, unknown>, apply, commit: (s, result) => mergeTimeResult(apply(s), result) };
}
