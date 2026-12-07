// Estimates and durations (prototype lib/estimates.js, lib/workSchedule.js,
// lib/tasks.js parseDurationMinutes, EstimateEditor's parseEstimateInput):
// what the EstimateEditor reads and saves. Working time typed in is saved
// with proportional break time added (Settings → Work schedule). Pure.

/** "1h 30m", "45m", "2h": minutes as the app's duration label (formatDuration). */
export function formatDuration(mins: number): string {
  const secs = Math.round((mins || 0) * 60);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return [h ? h + "h" : "", m ? m + "m" : "", s ? s + "s" : ""].filter(Boolean).join(" ");
}

/** "2h 30m", "1.5h", "45m", "90s", or a bare number of hours, as minutes (0 when unreadable). */
export function parseDurationMinutes(value: unknown): number {
  const t = String(value || "").trim().toLowerCase();
  const h = /(\d+(?:\.\d+)?)\s*h/.exec(t);
  const m = /(\d+)\s*m/.exec(t);
  const s = /(\d+)\s*s/.exec(t);
  if (s) return Math.round(Number(h?.[1] || 0) * 3600 + Number(m?.[1] || 0) * 60 + Number(s[1])) / 60;
  if (h || m) return Math.round(Number(h?.[1] || 0) * 60 + Number(m?.[1] || 0));
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 60) : 0;
}

/** The estimate editor's fields: "", "0", "2h", "1.5h", "2h 30m", "45m" or bare hours; null when not one of those (or > 5,256,000 min). */
export function parseEstimateInput(value: string): number | null {
  const t = value.trim().toLowerCase();
  if (!t || t === "0") return 0;
  if (!/^(?:\d+(?:\.\d+)?\s*h(?:\s*\d+\s*m)?|\d+\s*m|\d+(?:\.\d+)?)$/.test(t)) return null;
  const n = parseDurationMinutes(t);
  return n >= 0 && n <= 5256000 ? n : null;
}

/** DurationSuggest: a bare number offered as hours and as minutes ("2" → "2h", "2m"; "1h 30" → "1h 30m"). */
export function durationSuggestions(text: string): string[] {
  const m = String(text ?? "").match(/^(.*?)(\d+(?:\.\d+)?)\s*$/);
  if (!m) return [];
  const head = m[1].trim();
  const n = m[2];
  if (head && !/^\d+(?:\.\d+)?\s*h$/i.test(head)) return [];
  if (Number(n) <= 0) return [];
  const pre = head ? head.replace(/\s+/g, "") + " " : "";
  const out: string[] = [];
  if (!head && Number(n) <= 24) out.push(`${n}h`);
  if (!n.includes(".") && Number(n) < 60) out.push(`${pre}${n}m`);
  if (!head && Number(n) > 24 && Number(n) >= 60) out.push(`${n}m`);
  return out.filter((s, i, a) => a.indexOf(s) === i);
}

export const isIsoDate = (v: unknown): v is string =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

const isValidMinutes = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 5256000 && Math.abs(v * 60 - Math.round(v * 60)) < 1e-7;

/** `estimateWork`: the working minutes typed in (break time not added), as the prototype stores it. */
export type EstimateFields = { estimate?: string; estimateDays?: Record<string, number>; estimateWork?: number; estimateWorkDays?: Record<string, number> };
type Dated = { start?: string; due?: string };

/** The task's days: from its start (if before due) to its due date (taskDateSpan). */
export function taskDateSpan(t: Dated): { start: string | null; count: number } {
  if (!isIsoDate(t.due)) return { start: null, count: 1 };
  const start = isIsoDate(t.start) && t.start < t.due ? t.start : t.due;
  return { start, count: Math.round((Date.parse(t.due) - Date.parse(start)) / 86400000) + 1 };
}

/** Up to `n` of the task's days from `from` ([null] without a due date). */
export function taskSpanDays(t: Dated, from = 0, n = 31): (string | null)[] {
  const span = taskDateSpan(t);
  if (!span.start) return [null];
  return Array.from({ length: Math.max(0, Math.min(n, span.count - from)) }, (_, i) => new Date(Date.parse(span.start!) + (from + i) * 86400000).toISOString().slice(0, 10));
}

export function estimateMinutes(e: EstimateFields): number {
  const days = e.estimateDays;
  if (!days || typeof days !== "object" || Array.isArray(days)) return parseDurationMinutes(e.estimate);
  return Object.entries(days).reduce((sum, [d, m]) => sum + (isIsoDate(d) && isValidMinutes(m) ? m : 0), 0);
}

/** Minutes per day, kept within the task's dates (a day outside goes to the due date). */
export function estimateByDay(e: EstimateFields & Dated): Record<string, number> {
  if (!isIsoDate(e.due)) return {};
  const { start } = taskDateSpan(e);
  if (!e.estimateDays) {
    const m = parseDurationMinutes(e.estimate);
    return m ? { [e.due]: m } : {};
  }
  const out: Record<string, number> = {};
  for (const [d, m] of Object.entries(e.estimateDays)) {
    if (!isIsoDate(d) || !isValidMinutes(m)) continue;
    const day = start && d >= start && d <= e.due ? d : e.due;
    out[day] = (out[day] || 0) + m;
  }
  return out;
}

/** The most a manager's estimate may hold, in working minutes (999h, as the editor allows). */
export const MAX_PM_MINS = 999 * 60;

/** A manager's per-day estimate as stored (ISO date → working minutes), or undefined when it isn't one. */
export function pmDaysOf(v: unknown): Record<string, number> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, number> = {};
  for (const [d, m] of Object.entries(v)) if (isIsoDate(d) && isValidMinutes(m)) out[d] = m;
  return out;
}

/**
 * A manager's own estimate (working time, no break) per day of the task:
 * their per-day estimate kept within the task's dates, else the whole of it
 * on the due date (as the assignee's estimate is). No due date: {}.
 */
export function pmEstimateByDay(t: { pmEstimate?: string; pmEstimateDays?: Record<string, number>; start?: string; due?: string }): Record<string, number> {
  return estimateByDay({ estimate: t.pmEstimate, estimateDays: pmDaysOf(t.pmEstimateDays), start: t.start, due: t.due });
}

/** The working-time side of an estimate (what was typed), for the editor's fields. */
export function withWorkEstimate<T extends EstimateFields>(e: T): T {
  return { ...e, estimate: formatDuration(e.estimateWork ?? estimateMinutes(e)), estimateDays: e.estimateWorkDays ?? e.estimateDays };
}

// ---- Work schedule (Settings → Work schedule; lib/workSchedule.js) --------

export type WorkSchedule = {
  workStart?: string;
  workEnd?: string;
  breakStart?: string;
  breakEnd?: string;
  breakDuration?: string;
  breakDays?: number[];
  breaks?: Record<number, { s?: string; e?: string; duration?: string }>;
};

export const timeToMinutes = (v: unknown) => {
  const [h, m] = String(v || "00:00").split(":").map(Number);
  return h * 60 + m;
};
export const workdayMinutes = (w: WorkSchedule) => Math.max(0, timeToMinutes(w.workEnd) - timeToMinutes(w.workStart));

/** A break or hours-a-day text as minutes (workSchedule.js parseWorkDuration): "" or "0" is 0; null when unreadable. */
export function parseWorkDuration(v: unknown): number | null {
  const t = String(v ?? "").trim().toLowerCase();
  if (!t || t === "0") return 0;
  return /^(?:\d+(?:\.\d+)?\s*h(?:\s*\d+\s*m)?|\d+\s*m|\d+(?:\.\d+)?)$/.test(t) ? parseDurationMinutes(t) : null;
}

/** The break on `day` (a weekday number or an ISO date; undefined: the general break), in minutes. */
export function breakMinutesFor(w: WorkSchedule, day: number | string | undefined): number {
  const wd = typeof day === "number" ? day : new Date(`${day}T12:00:00Z`).getUTCDay();
  const own = (w.breakDays || []).includes(wd) ? w.breaks?.[wd] : undefined;
  const dur = own ? own.duration : w.breakDuration;
  if (dur !== undefined) return parseWorkDuration(dur) ?? 0;
  return Math.max(0, timeToMinutes(own ? own.e : w.breakEnd) - timeToMinutes(own ? own.s : w.breakStart));
}

/** Working minutes with that day's proportional break time added. */
export function workToTotalMinutes(work: number, w: WorkSchedule, day: string): number {
  const a = workdayMinutes(w);
  const b = breakMinutesFor(w, day);
  return Math.round(work * (a > b && a > 0 ? a / (a - b) : 1) * 60) / 60;
}

/** What Save stores: per-day totals (break included), the total label, and the typed working time. */
export function buildEstimate(workDays: Record<string, number> | undefined, work: number, w: WorkSchedule, day: string) {
  const days = workDays === undefined ? undefined : Object.fromEntries(Object.entries(workDays).map(([d, m]) => [d, workToTotalMinutes(m, w, d)]));
  const total = days ? Object.values(days).reduce((a, b) => a + b, 0) : workToTotalMinutes(work, w, day);
  return { estimateDays: days, estimate: formatDuration(total), estimateWork: work, estimateWorkDays: workDays };
}

/**
 * Keeps a per-day estimate in step with a task change (estimates.js
 * syncEstimateDays, applied on every task write): a new total label alone
 * goes on the due date (no due date: the day maps are dropped); changed
 * days, or moved dates, re-bucket the days into the task's span and set the
 * label from them.
 */
export function syncEstimateDays(next: EstimateFields & Dated, prev: (EstimateFields & Dated) | null | undefined): EstimateFields & Dated {
  if (!prev || (next.estimateDays === undefined && prev.estimateDays !== undefined)) return next;
  const daysChanged = JSON.stringify(next.estimateDays) !== JSON.stringify(prev.estimateDays);
  const workChanged = next.estimateWork !== prev.estimateWork || JSON.stringify(next.estimateWorkDays) !== JSON.stringify(prev.estimateWorkDays);
  if (!daysChanged && !workChanged && next.estimate !== prev.estimate) {
    const out = { ...next };
    delete out.estimateWorkDays;
    delete out.estimateWork;
    if (!isIsoDate(next.due)) {
      delete out.estimateDays;
      return out;
    }
    const m = parseDurationMinutes(next.estimate);
    return { ...out, estimateDays: m ? { [next.due]: m } : {} };
  }
  if (daysChanged || (next.estimateDays && (next.due !== prev.due || next.start !== prev.start))) {
    const days = isIsoDate(next.due) ? estimateByDay(next) : next.estimateDays;
    return {
      ...next,
      estimateDays: days,
      ...(next.estimateWorkDays ? { estimateWorkDays: isIsoDate(next.due) ? estimateByDay({ ...next, estimateDays: next.estimateWorkDays }) : next.estimateWorkDays } : {}),
      estimate: formatDuration(Object.values(days || {}).reduce((a, b) => a + b, 0)),
    };
  }
  return next;
}

/** A task's estimate (its jsonb) re-split for a change of the task (dates or estimate), as syncEstimateDays. */
export function syncTaskEstimate<T extends { estimate: Record<string, unknown>; due: string; start: string }>(after: T, before: T): T {
  const pick = (t: T) => ({ ...(t.estimate as EstimateFields), due: t.due || undefined, start: t.start || undefined });
  const a = pick(after);
  const out = syncEstimateDays(a, pick(before));
  if (out === a) return after;
  const { due: _due, start: _start, ...estimate } = out;
  void _due;
  void _start;
  return { ...after, estimate };
}
