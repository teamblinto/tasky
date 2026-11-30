// Dates and times in the person's format (Settings → Preferences → Date and time).
// Port of the prototype's lib/dateFormat.js; the rules below are its spec.
//
// Preferences: `prefs.dateFmt` is "text" (the default) | "mdy" | "dmy" | "ymd"
// (legacy "nmdy" / "ndmy" mean mdy / dmy); `prefs.time24` is true for a 24-hour clock.
//
// - Full date (tooltips, Trash, "created" line, time entries, repeat end, a
//   picker's selected day): text "Oct 19, 2026" · mdy 10/19/2026 · dmy
//   19/10/2026 · ymd 2026/10/19
// - Short (dense lists, chips, headings): month name in the preferred order,
//   year only when not the current year: text / mdy "Oct 19" / "Oct 19, 2025"
//   · dmy "19 Oct" / "19 Oct 2025" · ymd "Oct 19" / "2025 Oct 19".
//   `relative: true` turns today / tomorrow / yesterday into words.
// - Time: 12-hour "4:30 pm" · 24-hour "16:30".
// - Date and time: "Mon, 10/19/2026, 4:30 pm"; with "text" joined by "at":
//   "Mon, Oct 19, 2026 at 4:30 pm".
// - Ranges: "Oct 13 – Oct 19"; the year shows on both ends when the range
//   spans years, and once when the whole range is in another year.
//
// Inputs: "YYYY-MM-DD" is a calendar day (never shifted by time zone), "HH:MM"
// (or an old saved "10:05 AM") is a clock time, and numbers, Dates and other
// date strings are moments, shown in local time (or `opts.timeZone`, or UTC
// with `opts.utc`). `opts.today` ("YYYY-MM-DD") sets what "this year" / "today" is.

export type DateFormatPrefs = { dateFmt?: string | null; time24?: boolean | null } | null | undefined;
export type DateOrder = "text" | "mdy" | "dmy" | "ymd";
export type DateInput = string | number | Date | null | undefined;

export type DateOpts = {
  utc?: boolean;
  timeZone?: string;
  today?: string;
  style?: "short" | "numeric";
  year?: "auto" | "always" | "never";
  relative?: boolean;
  weekday?: boolean;
};

/** { y, m (0-11), d, wd (0-6), h, min } */
export type DateParts = { y: number; m: number; d: number; wd: number; h: number; min: number };

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*(?:([ap])\.?\s*m\.?)?\s*$/i;

const pad = (n: number) => (n < 10 ? "0" : "") + n;

/** "text" | "mdy" | "dmy" | "ymd" from the person's preferences ("text" when unset). */
export function dateOrder(prefs: DateFormatPrefs): DateOrder {
  const raw = prefs?.dateFmt;
  const f = raw === "nmdy" ? "mdy" : raw === "ndmy" ? "dmy" : raw;
  return f === "mdy" || f === "dmy" || f === "ymd" ? f : "text";
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();
function zoneFormat(timeZone: string): Intl.DateTimeFormat {
  let f = zoneFormats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    zoneFormats.set(timeZone, f);
  }
  return f;
}

/** The parts of a day, a moment or a Date, or null when it isn't one. */
export function dateParts(x: DateInput, opts: DateOpts = {}): DateParts | null {
  if (x == null || x === "") return null;
  if (typeof x === "string") {
    const iso = ISO_DAY.exec(x);
    if (iso) {
      const y = +iso[1];
      const m = +iso[2] - 1;
      const d = +iso[3];
      return { y, m, d, wd: new Date(Date.UTC(y, m, d)).getUTCDay(), h: 0, min: 0 };
    }
  }
  const t = x instanceof Date ? x.getTime() : typeof x === "number" ? x : Date.parse(x);
  if (!Number.isFinite(t)) return null;
  const dt = new Date(t);
  if (opts.utc) {
    return {
      y: dt.getUTCFullYear(),
      m: dt.getUTCMonth(),
      d: dt.getUTCDate(),
      wd: dt.getUTCDay(),
      h: dt.getUTCHours(),
      min: dt.getUTCMinutes(),
    };
  }
  if (opts.timeZone) {
    try {
      const p: Record<string, string> = {};
      for (const part of zoneFormat(opts.timeZone).formatToParts(dt)) p[part.type] = part.value;
      return {
        y: +p.year,
        m: +p.month - 1,
        d: +p.day,
        wd: Math.max(0, (WEEKDAYS as readonly string[]).indexOf(p.weekday)),
        h: +p.hour % 24,
        min: +p.minute,
      };
    } catch {
      // Unknown time zone: fall back to local time.
    }
  }
  return { y: dt.getFullYear(), m: dt.getMonth(), d: dt.getDate(), wd: dt.getDay(), h: dt.getHours(), min: dt.getMinutes() };
}

const isoOf = (p: DateParts) => `${p.y}-${pad(p.m + 1)}-${pad(p.d)}`;

function todayOf(opts?: DateOpts): string {
  const t = opts?.today;
  if (typeof t === "string" && ISO_DAY.test(t)) return t;
  const n = new Date();
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
}

function addDays(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function clock(h: number, min: number, prefs: DateFormatPrefs): string {
  if (prefs?.time24) return `${pad(h)}:${pad(min)}`;
  return `${h % 12 || 12}:${pad(min)} ${h < 12 ? "am" : "pm"}`;
}

/** "4:30 pm" / "16:30" for "16:30", an old "4:30 PM" label, a moment or a Date. */
export function formatTime(x: DateInput, prefs?: DateFormatPrefs, opts: DateOpts = {}): string {
  if (typeof x === "string") {
    const c = CLOCK.exec(x);
    if (c) {
      let h = +c[1];
      if (c[3]) h = (h % 12) + (c[3].toLowerCase() === "p" ? 12 : 0);
      return clock(h % 24, +c[2], prefs);
    }
  }
  const p = dateParts(x, opts);
  return p ? clock(p.h, p.min, prefs) : typeof x === "string" ? x : "";
}

function numeric(p: DateParts, prefs: DateFormatPrefs): string {
  const o = dateOrder(prefs);
  const mm = pad(p.m + 1);
  const dd = pad(p.d);
  if (o === "text") return `${MONTHS[p.m]} ${p.d}, ${p.y}`;
  if (o === "dmy") return `${dd}/${mm}/${p.y}`;
  if (o === "ymd") return `${p.y}/${mm}/${dd}`;
  return `${mm}/${dd}/${p.y}`;
}

function short(p: DateParts, prefs: DateFormatPrefs, withYear: boolean): string {
  const o = dateOrder(prefs);
  const mon = MONTHS[p.m];
  if (o === "dmy") return withYear ? `${p.d} ${mon} ${p.y}` : `${p.d} ${mon}`;
  if (o === "ymd") return withYear ? `${p.y} ${mon} ${p.d}` : `${mon} ${p.d}`;
  return withYear ? `${mon} ${p.d}, ${p.y}` : `${mon} ${p.d}`;
}

/**
 * A date in the person's format.
 * opts.style: "short" (default, "Oct 19") or "numeric" ("10/19/2026").
 * opts.year: "auto" (default: only when not this year), "always" or "never" (short style).
 * opts.relative: "Today" / "Tomorrow" / "Yesterday".
 * opts.weekday: prefix the short weekday ("Mon, Oct 19").
 */
export function formatDate(x: DateInput, prefs?: DateFormatPrefs, opts: DateOpts = {}): string {
  const p = dateParts(x, opts);
  if (!p) return "";
  if (opts.relative) {
    const today = todayOf(opts);
    const iso = isoOf(p);
    if (iso === today) return "Today";
    if (iso === addDays(today, 1)) return "Tomorrow";
    if (iso === addDays(today, -1)) return "Yesterday";
  }
  let text: string;
  if (opts.style === "numeric") {
    text = numeric(p, prefs);
  } else {
    const withYear =
      opts.year === "always" ? true : opts.year === "never" ? false : String(p.y) !== todayOf(opts).slice(0, 4);
    text = short(p, prefs, withYear);
  }
  return opts.weekday ? `${WEEKDAYS[p.wd]}, ${text}` : text;
}

/** "Mon, 10/19/2026, 4:30 pm": numeric date (or opts.style) and time; opts.weekday defaults to true. */
export function formatDateTime(x: DateInput, prefs?: DateFormatPrefs, opts: DateOpts = {}): string {
  const p = dateParts(x, opts);
  if (!p) return "";
  const date = formatDate(x, prefs, { style: "numeric", ...opts, weekday: opts.weekday !== false });
  return `${date}${dateOrder(prefs) === "text" ? " at " : ", "}${clock(p.h, p.min, prefs)}`;
}

/** A range of days, e.g. a week: "Oct 13 – Oct 19" (see the rules above for years). */
export function formatDateRange(a: DateInput, b: DateInput, prefs?: DateFormatPrefs, opts: DateOpts = {}): string {
  const pa = dateParts(a, opts);
  const pb = dateParts(b, opts);
  if (!pa || !pb) return formatDate(a || b, prefs, opts);
  const year = todayOf(opts).slice(0, 4);
  if (pa.y !== pb.y) return `${short(pa, prefs, true)} – ${short(pb, prefs, true)}`;
  if (String(pa.y) === year) return `${short(pa, prefs, false)} – ${short(pb, prefs, false)}`;
  if (dateOrder(prefs) === "ymd") return `${short(pa, prefs, true)} – ${short(pb, prefs, false)}`;
  return `${short(pa, prefs, false)} – ${short(pb, prefs, true)}`;
}
