// What the time views share (Phase 11 C; feature-inventory B2 §0): week math
// (weeks start on Monday, offsets from this week), the work schedule's
// capacity (TMB:388-436), the duration label `Be`, the capacity bars, the
// project path, and the views' UI state (session keys and the per-person
// preferences, B2 §0.9). Pure: the Timesheet, Workload, Team and Time report
// selectors (lib/selectors/timesheet.ts, workload.ts, team.ts,
// timeReport.ts) build on it.
import { formatDuration, breakMinutesFor, workdayMinutes, type WorkSchedule } from "../estimates.ts";
import type { Snapshot } from "../../server/snapshot.ts";

// ---- Durations ------------------------------------------------------------

/** `Be`: whole minutes as "1h 30m", "0h" for nothing (TMB:513-515). */
export const durLabel = (mins: number) => formatDuration(Math.round(mins || 0)) || "0h";

// ---- Weeks (B2 §0.5) ------------------------------------------------------

const DAY = 86_400_000;
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** The Monday on or before `iso`. */
export const mondayOf = (iso: string) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));
/** JS weekday (0 = Sunday) of an ISO day. */
export const weekdayOf = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();

export type Week = { start: string; end: string; days: string[] };
/** The week `offset` weeks from the one holding `today`: Monday … Sunday. */
export function weekOf(today: string, offset: number): Week {
  const start = addDays(mondayOf(today), (offset || 0) * 7);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return { start, end: days[6], days };
}
/** The offset (in weeks) of the week starting `monday` from the week holding `today` (WorkWeekPopover's pick). */
export const weekOffsetOf = (today: string, monday: string) => Math.round((Date.parse(`${monday}T00:00:00Z`) - Date.parse(`${mondayOf(today)}T00:00:00Z`)) / (7 * DAY));

// ---- Work schedule and capacity (B2 §0.2) ---------------------------------

export type Capacity = {
  /** `ut`: work days as JS weekdays. */
  workDays: number[];
  /** `E`: the work day in minutes, break included. */
  dayMins: number;
  /** `U(wd)`: working minutes on a weekday, break excluded (0 off). */
  workMins: (wd: number) => number;
  /** `je`: the week's working minutes without breaks. */
  weekWork: number;
  /** `Qe(iso)`: the day's capacity, break included (0 off or on leave). */
  dayCap: (iso: string) => number;
  /** `offDay(iso)`: not a work day in the schedule. */
  offDay: (iso: string) => boolean;
  /** A work day the person is on leave (their days off, Sprints → Team): no capacity, shown as "Leave". */
  leave: (iso: string) => boolean;
  /** The capacity of `days` (a week), break included, leave taken out. */
  capIn: (days: readonly string[]) => number;
  /** The working minutes of `days` without breaks, leave taken out. */
  workIn: (days: readonly string[]) => number;
  /** `workCols`: the week columns (0 = Monday … 6 = Sunday) that are work days. */
  workCols: number[];
  /** `De`: the week's capacity, break included. */
  weekCap: number;
};

/** The workspace's schedule (Settings → Work schedule), as the time views read it; with `uid`, that person's leave too. */
export function capacityOf(s: Pick<Snapshot, "settings" | "wsSettings"> & { sprintTime?: Pick<Snapshot["sprintTime"], "daysOff"> }, uid?: string): Capacity {
  const w: WorkSchedule = s.settings.work;
  const workDays = s.wsSettings.workDays?.length ? s.wsSettings.workDays : [1, 2, 3, 4, 5];
  const dayMins = workdayMinutes(w);
  const workMins = (wd: number) => (workDays.includes(wd) ? Math.max(0, dayMins - breakMinutesFor(w, wd)) : 0);
  const offDay = (iso: string) => !workDays.includes(weekdayOf(iso));
  const away = new Set(uid ? (s.sprintTime?.daysOff?.[uid] ?? []) : []);
  const leave = (iso: string) => away.has(iso) && !offDay(iso);
  const dayCap = (iso: string) => (offDay(iso) || leave(iso) ? 0 : dayMins);
  return {
    workDays,
    dayMins,
    workMins,
    weekWork: workDays.reduce((a, wd) => a + workMins(wd), 0),
    dayCap,
    offDay,
    leave,
    capIn: (days) => days.reduce((a, d) => a + dayCap(d), 0),
    workIn: (days) => days.reduce((a, d) => a + (leave(d) ? 0 : workMins(weekdayOf(d))), 0),
    workCols: [0, 1, 2, 3, 4, 5, 6].filter((c) => workDays.includes((c + 1) % 7)),
    weekCap: dayMins * workDays.length,
  };
}

/** `capTip`: "45h including 5h break"; "" without a break. */
export const capTip = (total: number, brk: number) => (brk > 0 ? `${durLabel(total)} including ${durLabel(brk)} break` : "");

// ---- Bars -----------------------------------------------------------------

/**
 * A capacity bar's [ok, over] widths (`v4` TMB:7063-7076, `_4` TMB:7530-7544):
 * a day off with time shows as a full ok bar.
 */
export function capBar(total: number, cap: number): [string, string] {
  if (!total) return ["0%", "0%"];
  if (!cap) return ["100%", "0%"];
  if (total <= cap) return [`${(total / cap) * 100}%`, "0%"];
  return [`${(cap / total) * 100}%`, `${((total - cap) / total) * 100}%`];
}

// ---- Places ---------------------------------------------------------------

/** "<Space> / <Project>", or "No project" (B2 §0.3). */
export function projectPath(s: Pick<Snapshot, "projects" | "spaces">, projectId: string): string {
  const p = s.projects.find((x) => x.id === projectId);
  if (!p) return "No project";
  const sp = s.spaces.find((x) => x.id === p.spaceId);
  return sp ? `${sp.name} / ${p.name}` : p.name;
}

// ---- UI state (B2 §0.9) ---------------------------------------------------

/** Time report preferences (`trPrefs`, B2 §4.2). */
export type ReportPrefs = { mode?: "week" | "month"; group?: "person" | "project"; bill?: "all" | "bill" | "non"; person?: string | null; project?: string | null };

/** The time views' UI state: what's saved per person, then session-only keys. */
export type TimeViewsUi = {
  // Saved per person (me.prefs).
  tsView: "grid" | "entries";
  /** Rows added with "Add task", per week start. */
  tsExtra: Record<string, string[]>;
  tsHideWk: boolean;
  trPrefs: ReportPrefs;
  /** false: Hide completed is on. */
  wlShowDone: boolean;
  wlHideWk: boolean;
  // Session only.
  tsWeek: number;
  /** The cell being edited: task, day and the typed text. */
  tsEdit: { k: string; iso: string; val: string } | null;
  tsPickQ: string;
  wlWeek: number;
  tpWeek: number;
  tpTab: "prio" | "workload" | "timesheet" | "compare" | "report";
  tpHideWk: boolean;
  tpOpen: Record<string, boolean>;
  tpCmpOpen: Record<string, boolean>;
  trOff: number;
  trOpen: Record<string, boolean>;
  /** The week picker's month, when moved off the selected week's. */
  tsCalView: { y: number; m: number } | null;
};

export const TIME_VIEWS_UI: TimeViewsUi = {
  tsView: "grid",
  tsExtra: {},
  tsHideWk: true,
  trPrefs: {},
  wlShowDone: true,
  wlHideWk: true,
  tsWeek: 0,
  tsEdit: null,
  tsPickQ: "",
  wlWeek: 0,
  tpWeek: 0,
  tpTab: "prio",
  tpHideWk: true,
  tpOpen: {},
  tpCmpOpen: {},
  trOff: 0,
  trOpen: {},
  tsCalView: null,
};

/** The saved keys (lib/settings.ts PREF_KEYS; ui/shell/prefsSync.ts). */
export const TIME_PREF_KEYS = ["tsView", "tsExtra", "tsHideWk", "trPrefs", "wlShowDone", "wlHideWk"] as const;

/** The first UI state's saved choices (anything unreadable keeps the default). */
export function timeViewsFromPrefs(prefs: unknown): TimeViewsUi {
  const p = (prefs ?? {}) as Record<string, unknown>;
  const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const extra = Object.fromEntries(
    Object.entries(obj(p.tsExtra) ?? {}).flatMap(([k, v]) => (/^\d{4}-\d{2}-\d{2}$/.test(k) && Array.isArray(v) ? [[k, v.filter((x): x is string => typeof x === "string")]] : [])),
  );
  const tr = obj(p.trPrefs) ?? {};
  return {
    ...TIME_VIEWS_UI,
    tsView: p.tsView === "entries" ? "entries" : "grid",
    tsExtra: extra,
    tsHideWk: p.tsHideWk !== false,
    trPrefs: {
      ...(tr.mode === "month" || tr.mode === "week" ? { mode: tr.mode } : {}),
      ...(tr.group === "project" || tr.group === "person" ? { group: tr.group } : {}),
      ...(tr.bill === "bill" || tr.bill === "non" || tr.bill === "all" ? { bill: tr.bill } : {}),
      ...(typeof tr.person === "string" ? { person: tr.person } : {}),
      ...(typeof tr.project === "string" ? { project: tr.project } : {}),
    },
    wlShowDone: p.wlShowDone !== false,
    wlHideWk: p.wlHideWk !== false,
  };
}
