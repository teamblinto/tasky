// Calendar-day helpers on "YYYY-MM-DD" strings, in the browser's local time.
// Port of todayIso / weekStartIso from the prototype's lib/tasks.js.

const pad2 = (n: number) => String(n).padStart(2, "0");

const isoOfLocal = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** Today's date in local time, "YYYY-MM-DD". */
export function todayIso(): string {
  return isoOfLocal(new Date());
}

/** Monday of the current week (local time), "YYYY-MM-DD". */
export function weekStartIso(): string {
  // Noon, so a DST change can't move the day.
  const d = new Date(`${todayIso()}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return isoOfLocal(d);
}

/** A month calendar's 42 days ("YYYY-MM-DD"), Monday first (DateTimePickers.jsx; TMB:1206-1212). `m` is 0–11. */
export function monthGrid(y: number, m: number): { iso: string; day: number; inMonth: boolean }[] {
  const first = new Date(Date.UTC(y, m, 1));
  const start = Date.UTC(y, m, 1 - ((first.getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start + i * 86400000);
    return { iso: d.toISOString().slice(0, 10), day: d.getUTCDate(), inMonth: d.getUTCMonth() === m };
  });
}

/** The month `n` months after {y, m}. */
export function shiftMonth(view: { y: number; m: number }, n: number): { y: number; m: number } {
  const d = new Date(Date.UTC(view.y, view.m + n, 1));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() };
}

/** The 96 times of a day every 15 minutes, "00:00" to "23:45" (TMB:1263; DateTimePickers TIMES). */
export const TIME_SLOTS: readonly string[] = Array.from({ length: 96 }, (_, i) => `${pad2(Math.floor(i / 4))}:${pad2((i % 4) * 15)}`);

/** Keeps Start on or before Due: the date not just set follows the one that was (`Od`, TMB:1312). */
export function keepStartBeforeDue<T extends { start?: string; due?: string }>(task: T, set: Partial<T>): T {
  const out = { ...task, ...set };
  if (out.start && out.due && out.start > out.due) {
    if ("start" in set) out.due = out.start;
    else out.start = out.due;
  }
  return out;
}
