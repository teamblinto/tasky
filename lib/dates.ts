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
