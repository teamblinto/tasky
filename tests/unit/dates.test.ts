import { afterEach, describe, expect, it, vi } from "vitest";
import * as protoTasks from "@prototype/lib/tasks.js";
import * as protoFmt from "@prototype/lib/dateFormat.js";
import { todayIso, weekStartIso } from "@/lib/dates";
import * as fmt from "@/lib/dateFormat";

// TZ is UTC (vitest.config.ts). Moments are frozen with fake timers.
const MOMENTS = [
  "2026-11-30T10:00:00Z", // Monday (the seed's frozen time)
  "2026-11-29T23:59:59Z", // Sunday night
  "2026-01-01T00:00:00Z", // Thursday, new year
  "2026-12-31T23:30:00Z",
  "2024-02-29T12:00:00Z", // leap day
  "2026-03-29T01:30:00Z", // EU DST change day
];

afterEach(() => vi.useRealTimers());

const freeze = (iso: string) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
};

describe("lib/dates", () => {
  it.each(MOMENTS)("todayIso and weekStartIso match the prototype at %s", (now) => {
    freeze(now);
    expect(todayIso()).toBe(protoTasks.todayIso());
    expect(weekStartIso()).toBe(protoTasks.weekStartIso());
  });
});

const PREFS = [
  undefined,
  null,
  {},
  { dateFmt: "text" },
  { dateFmt: "mdy" },
  { dateFmt: "dmy" },
  { dateFmt: "ymd" },
  { dateFmt: "nmdy" },
  { dateFmt: "ndmy" },
  { dateFmt: "bogus" },
  { time24: true },
  { dateFmt: "dmy", time24: true },
];

const DATES = [
  "2026-11-30",
  "2026-12-01",
  "2026-11-29",
  "2025-10-19",
  "2027-01-04",
  "2024-02-29",
  "2026-11-30T16:30:00Z",
  "2026-11-30T23:59:00+05:00",
  Date.UTC(2026, 10, 30, 4, 5),
  new Date(Date.UTC(2025, 0, 1, 0, 0)),
  "",
  null,
  undefined,
  "not a date",
  "2026-13-45",
  Number.NaN,
];

const OPTS: fmt.DateOpts[] = [
  {},
  { style: "numeric" },
  { relative: true },
  { relative: true, today: "2026-12-01" },
  { weekday: true },
  { year: "always" },
  { year: "never" },
  { utc: true },
  { timeZone: "Asia/Dhaka" },
  { timeZone: "America/Los_Angeles", style: "numeric" },
  { timeZone: "Not/AZone" },
  { today: "2025-06-01" },
  { today: "garbage" },
];

const TIMES = ["16:30", "09:05", "0:00", "23:59", "10:05 AM", "4:30 PM", "12:00 am", "12:00 p.m.", "7:15:30", "25:00", "noon", "", "2026-11-30T16:30:00Z", 0, null];

describe("lib/dateFormat", () => {
  it("exports the same month and weekday names", () => {
    expect([...fmt.MONTHS]).toEqual(protoFmt.MONTHS);
    expect([...fmt.WEEKDAYS]).toEqual(protoFmt.WEEKDAYS);
  });

  it("matches the prototype on every date × prefs × options combination", () => {
    for (const now of MOMENTS) {
      freeze(now);
      for (const prefs of PREFS) {
        expect(fmt.dateOrder(prefs)).toBe(protoFmt.dateOrder(prefs));
        for (const d of DATES) {
          for (const opts of OPTS) {
            const input = d as fmt.DateInput;
            const ctx = JSON.stringify({ now, prefs, d: String(d), opts });
            expect(fmt.dateParts(input, opts), ctx).toEqual(protoFmt.dateParts(input, opts));
            expect(fmt.formatDate(input, prefs, opts), ctx).toBe(protoFmt.formatDate(input, prefs, opts));
            expect(fmt.formatDateTime(input, prefs, opts), ctx).toBe(protoFmt.formatDateTime(input, prefs, opts));
            expect(fmt.formatTime(input, prefs, opts), ctx).toBe(protoFmt.formatTime(input, prefs, opts));
          }
        }
        for (const t of TIMES) {
          expect(fmt.formatTime(t as fmt.DateInput, prefs), String(t)).toBe(protoFmt.formatTime(t, prefs));
        }
      }
      vi.useRealTimers();
    }
  });

  it("matches the prototype on date ranges", () => {
    const ranges: [fmt.DateInput, fmt.DateInput][] = [
      ["2026-11-23", "2026-11-29"],
      ["2025-12-29", "2026-01-04"],
      ["2025-10-13", "2025-10-19"],
      ["2027-02-01", "2027-02-07"],
      ["", "2026-11-30"],
      ["2026-11-30", null],
      [null, null],
    ];
    for (const now of MOMENTS) {
      freeze(now);
      for (const prefs of PREFS) {
        for (const [a, b] of ranges) {
          for (const opts of [{}, { today: "2025-01-01" }]) {
            expect(fmt.formatDateRange(a, b, prefs, opts)).toBe(protoFmt.formatDateRange(a, b, prefs, opts));
          }
        }
      }
      vi.useRealTimers();
    }
  });
});
