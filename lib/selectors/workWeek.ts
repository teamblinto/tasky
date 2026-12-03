// The week picker popover's data (feature-inventory B2 §0.6; prototype view
// model `wp` = A4, TMB:7427-7516), shared by Timesheet, Workload and Team:
// the viewed month, its 6 week rows from the Monday on or before the 1st, the
// selected week (the page's offset) highlighted. Field names mirror the
// prototype's; ui/time/workWeekValues.ts adds the handlers. Pure.
import { formatDateRange, type DateFormatPrefs } from "../dateFormat.ts";
import { addDays, mondayOf, weekOffsetOf, type TimeViewsUi } from "./timeViews.ts";

export type WeekKey = "tsWeek" | "wlWeek" | "tpWeek";

export type WorkWeekRow = {
  /** The row's Monday. */
  start: string;
  /** The page offset picking this row sets. */
  offset: number;
  bg: string;
  sel: boolean;
  /** "Oct 13 – Oct 19": the row's `aria-label` is "Week of " + this. */
  aria: string;
  days: { num: number; fg: string; weight: number }[];
};

export type WorkWeekData =
  | { wkOpen: false; wkLeft: "0px"; wkTop: "0px" }
  | { wkOpen: true; wkLeft: string; wkTop: string; key: WeekKey; calView: { y: number; m: number }; calMonth: string; calWeeks: WorkWeekRow[] };

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The picker, open when `menu` is `{type: "tswk"}`; the month is `tv.tsCalView`, else the selected week's. */
export function selectWorkWeek(tv: TimeViewsUi, menu: unknown, today: string, prefs: DateFormatPrefs): WorkWeekData {
  const m = menu && typeof menu === "object" && (menu as { type?: unknown }).type === "tswk" ? (menu as { key?: WeekKey; left: number; top: number }) : null;
  if (!m) return { wkOpen: false, wkLeft: "0px", wkTop: "0px" };
  const key: WeekKey = m.key || "tsWeek";
  const selected = addDays(mondayOf(today), (tv[key] || 0) * 7);
  const sd = new Date(`${selected}T00:00:00Z`);
  const view = tv.tsCalView || { y: sd.getUTCFullYear(), m: sd.getUTCMonth() };
  const first = mondayOf(new Date(Date.UTC(view.y, view.m, 1)).toISOString().slice(0, 10));
  return {
    wkOpen: true,
    wkLeft: m.left + "px",
    wkTop: m.top + "px",
    key,
    calView: view,
    calMonth: MONTH_NAMES[view.m] + " " + view.y,
    calWeeks: [0, 1, 2, 3, 4, 5].map((w) => {
      const start = addDays(first, w * 7);
      const sel = start === selected;
      return {
        start,
        offset: weekOffsetOf(today, start),
        bg: sel ? "#0091FF" : "transparent",
        sel,
        aria: formatDateRange(start, addDays(start, 6), prefs, { today }),
        days: [0, 1, 2, 3, 4, 5, 6].map((d) => {
          const iso = addDays(start, d);
          const inMonth = +iso.slice(5, 7) - 1 === view.m;
          return { num: +iso.slice(8, 10), fg: sel ? "#FFFFFF" : inMonth ? "#111827" : "#C4C9D1", weight: sel || iso === today ? 600 : 400 };
        }),
      };
    }),
  };
}
