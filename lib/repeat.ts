// Repeating tasks: the next occurrence when one is completed (TM.nextOccurrence,
// TaskyModel.js:365-431; lib/tasks.js:48-127; lib/estimates.js:151). Pure and
// shared: the client's optimistic complete and the server's task.update run it.

export type RepeatRule = {
  every: number;
  unit: "day" | "week" | "month" | "year" | string;
  skipWk?: boolean;
  when?: string;
  mode?: string;
  ends: "never" | "count" | "date" | string;
  count?: number | string;
  endDate?: string;
  done: number;
  day?: number | null;
  at?: string | null;
  [key: string]: unknown;
};

const LEGACY_UNITS: Record<string, string> = { daily: "day", weekdays: "day", weekly: "week", monthly: "month", yearly: "year" };

/** A stored repeat as a rule (legacy strings included), or null for none. */
export function normalizeRepeat(value: unknown): RepeatRule | null {
  if (!value) return null;
  if (typeof value === "object") return { every: 1, unit: "week", ends: "never", done: 0, ...(value as object) } as RepeatRule;
  const s = String(value);
  return { every: 1, unit: LEGACY_UNITS[s] || "week", skipWk: s === "weekdays", ends: "never", done: 0 };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** `date` moved to the Monday after a weekend when `skip` is set. */
export function skipWeekend(date: string, skip: unknown): string {
  const n = new Date(`${date}T00:00:00Z`);
  if (skip && (n.getUTCDay() === 6 || n.getUTCDay() === 0)) n.setUTCDate(n.getUTCDate() + (n.getUTCDay() === 6 ? 2 : 1));
  return iso(n);
}

export function repeatAnchor(due: string, rule: RepeatRule) {
  const from = rule.at && skipWeekend(rule.at, rule.skipWk) === due ? rule.at : due;
  const day = from === rule.at && rule.day ? rule.day : Number(from.slice(8, 10));
  return { from, day };
}

/** The next occurrence after a task due on `due` (lib/tasks.js nextRepeat). */
export function nextRepeat(due: string, rule: RepeatRule): { date: string; day: number | null; at: string | null } {
  const every = Math.max(1, Number(rule.every) || 1);
  if (rule.unit === "month" || rule.unit === "year") {
    const { from, day } = repeatAnchor(due, rule);
    const n = new Date(`${from}T00:00:00Z`);
    n.setUTCDate(1);
    n.setUTCMonth(n.getUTCMonth() + every * (rule.unit === "year" ? 12 : 1));
    const last = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0)).getUTCDate();
    n.setUTCDate(Math.min(day, last));
    const at = iso(n);
    return { date: skipWeekend(at, rule.skipWk), day, at };
  }
  const n = new Date(`${due}T00:00:00Z`);
  n.setUTCDate(n.getUTCDate() + every * (rule.unit === "week" ? 7 : 1));
  return { date: skipWeekend(iso(n), rule.skipWk), day: null, at: null };
}

type Repeatable = { due: string; start: string; status: string; repeat: unknown; estimate: Record<string, unknown>; completedAt: string };

/** Day-split estimates shifted by `ms` (lib/estimates.js shiftEstimateDays). */
function shiftEstimate(estimate: Record<string, unknown>, ms: number): Record<string, unknown> {
  const out = { ...estimate };
  for (const key of ["estimateDays", "estimateWorkDays"]) {
    const days = estimate[key];
    if (days && typeof days === "object")
      out[key] = Object.fromEntries(Object.entries(days as Record<string, unknown>).map(([d, v]) => [iso(new Date(Date.parse(d) + ms)), v]));
  }
  return out;
}

/**
 * What completing repeating task `task` on `today` does: `task` is the
 * completed task as it stays, and `copy` (copy mode) the next To Do copy,
 * or null ("reopen" moves the task itself on; a finished repeat just stops).
 * Returns null when the task doesn't repeat. `catchUp` (the "on schedule"
 * job, TM:427-481): missed periods count as done and only the first
 * occurrence from `today` on is made; "reopen" keeps the task's status.
 */
export function nextOccurrence<T extends Repeatable>(task: T, today: string, catchUp = false): { task: T & { lastDone?: string }; copy: T | null } | null {
  const rule = normalizeRepeat(task.repeat);
  if (!rule) return null;
  const ended = (done: number, date: string) => (rule.ends === "count" && done >= (Number(rule.count) || 1)) || (rule.ends === "date" && !!rule.endDate && date > rule.endDate);
  const from = task.due || today;
  let done = rule.done || 0;
  const step = (due: string, r: RepeatRule) => {
    const x = nextRepeat(due, r);
    return { date: x.date, rp: x.at ? { ...r, day: x.day, at: x.at } : r };
  };
  let { date, rp } = step(from, rule);
  if (ended(done, date)) return { task: { ...task, repeat: null }, copy: null };
  for (let guard = 0; catchUp && date < today && guard < 1000; guard++) {
    const s = step(date, rp);
    if (ended(done + 1, s.date)) break;
    ({ date, rp } = s);
    done++;
  }
  const next: RepeatRule = { ...rp, done: done + 1 };
  const more = (next.ends !== "count" || next.done < (Number(next.count) || 1)) && (next.ends !== "date" || !next.endDate || nextRepeat(date, next).date <= next.endDate);
  const shift = Date.parse(`${date}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  const moved = {
    estimate: shiftEstimate(task.estimate, shift),
    status: "todo",
    due: date,
    start: task.start ? iso(new Date(Date.parse(`${task.start}T00:00:00Z`) + shift)) : task.start,
    repeat: more ? next : null,
    completedAt: "",
  };
  if (rule.mode === "reopen") return { task: { ...task, ...moved, ...(catchUp ? { status: task.status } : { lastDone: today }) }, copy: null };
  return { task: { ...task, repeat: null }, copy: { ...task, ...moved } };
}

// ---------------------------------------------------------------------------
// The date picker's Repeat panel (TMB:1109-1188, 1394-1745)
// ---------------------------------------------------------------------------

/** A new rule's fields (`Rp`, TMB:1109). */
export const REPEAT_DEFAULT = { every: 1, unit: "week", when: "done", mode: "copy", ends: "never", count: 4, done: 0, skipWk: false } as const;

/** The Repeat panel's working copy (`rpDraft`). `lastEnds` remembers the end choice while "Repeat forever" is ticked. */
export type RepeatDraft = {
  every: number;
  unit: "day" | "week" | "month" | "year";
  when: "done" | "schedule";
  mode: "copy" | "reopen";
  ends: "never" | "count" | "date";
  count: number;
  done: number;
  skipWk: boolean;
  endDate?: string;
  custom?: boolean;
  lastEnds?: "count" | "date";
  day?: number | null;
  at?: string | null;
};

const LEGACY_DRAFT: Record<string, [RepeatDraft["unit"], boolean]> = {
  daily: ["day", false],
  weekdays: ["day", true],
  weekly: ["week", false],
  monthly: ["month", false],
  yearly: ["year", false],
};

/** A stored repeat as the panel's draft, defaults filled in (`ds`, TMB:1119); null for none. */
export function repeatDraft(value: unknown): RepeatDraft | null {
  if (!value) return null;
  if (typeof value === "string") {
    const [unit, skipWk] = LEGACY_DRAFT[value] ?? ["week", false];
    return { ...REPEAT_DEFAULT, unit, skipWk };
  }
  return { ...REPEAT_DEFAULT, ...(value as object) } as RepeatDraft;
}

/** The rule as saved: the draft's own bookkeeping (`lastEnds`) stays in the browser. */
export function repeatToSave(draft: RepeatDraft, before: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = { ...draft };
  delete out.lastEnds;
  out.done = repeatDraft(before)?.done || 0;
  if (out.ends !== "date") delete out.endDate;
  return out;
}

export type RepeatFreq = "daily" | "weekdays" | "weekly" | "monthly" | "yearly" | "custom";

/** Which Frequency choice a draft is (`Zp`). */
export function repeatFreq(d: Pick<RepeatDraft, "custom" | "every" | "unit" | "skipWk">): RepeatFreq {
  if (d.custom || d.every !== 1) return "custom";
  if (d.unit === "day") return d.skipWk ? "weekdays" : "daily";
  return d.unit === "week" ? "weekly" : d.unit === "month" ? "monthly" : "yearly";
}

/** What picking a Frequency choice sets on the draft. */
export const FREQ_PATCH: Record<RepeatFreq, Partial<RepeatDraft>> = {
  daily: { every: 1, unit: "day", skipWk: false, custom: false },
  weekdays: { every: 1, unit: "day", skipWk: true, custom: false },
  weekly: { every: 1, unit: "week", skipWk: false, custom: false },
  monthly: { every: 1, unit: "month", skipWk: false, custom: false },
  yearly: { every: 1, unit: "year", skipWk: false, custom: false },
  custom: { custom: true, skipWk: false },
};

const UNIT_WORDS: Record<string, [string, string, string]> = {
  day: ["day", "days", "Daily"],
  week: ["week", "weeks", "Weekly"],
  month: ["month", "months", "Monthly"],
  year: ["year", "years", "Yearly"],
};
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The short label: "Weekdays", "Daily", "Weekly", … or "Every 3 days" (`bb`, TMB:1154). */
export function repeatShort(rule: Pick<RepeatDraft, "every" | "unit" | "skipWk"> | null): string {
  if (!rule) return "";
  const every = +rule.every || 1;
  const words = UNIT_WORDS[rule.unit] ?? UNIT_WORDS.week;
  if (every === 1 && rule.unit === "day" && rule.skipWk) return "Weekdays";
  return every === 1 ? words[2] : `Every ${every} ${words[1]}`;
}

/**
 * The long label, e.g. "every week on Monday, skipping weekends · 3 more
 * times · until 12/31/2026" (`Nb`, TMB:1167). `due` (else `today`) is the
 * date it runs from; `endLabel` formats the end date in the person's format.
 */
export function repeatLong(rule: RepeatDraft | null, due: string, today: string, opts: { dmy?: boolean; endLabel?: (iso: string) => string } = {}): string {
  if (!rule) return "";
  const every = +rule.every || 1;
  const from = due || today;
  const words = UNIT_WORDS[rule.unit] ?? UNIT_WORDS.week;
  let text = every === 1 ? `every ${words[0]}` : `every ${every} ${words[1]}`;
  if (rule.unit === "week") text += ` on ${WEEKDAY_NAMES[new Date(`${from}T00:00:00Z`).getUTCDay()]}`;
  // Months and years keep the day they started on (see nextRepeat).
  const anchor = repeatAnchor(from, rule as RepeatRule);
  if (rule.unit === "month") text += ` on day ${anchor.day}`;
  if (rule.unit === "year") {
    const mon = MONTH_SHORT[+anchor.from.slice(5, 7) - 1];
    text += ` on ${opts.dmy ? `${anchor.day} ${mon}` : `${mon} ${anchor.day}`}`;
  }
  const left = rule.ends === "count" ? Math.max(0, (+rule.count || 1) - (rule.done || 0)) : null;
  const until = rule.ends === "date" && rule.endDate ? ` · until ${opts.endLabel ? opts.endLabel(rule.endDate) : rule.endDate}` : "";
  return text + (rule.skipWk ? ", skipping weekends" : "") + (left === null ? "" : ` · ${left} more ${left === 1 ? "time" : "times"}`) + until;
}

/** `iso` plus `months` months, the day clamped to the month's last (`x0`, TMB:1137). */
export function addMonthsIso(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth() + months;
  y += Math.floor(m / 12);
  m = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last))).toISOString().slice(0, 10);
}
