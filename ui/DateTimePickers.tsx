"use client";

// Prototype components/shared/DateTimePickers.jsx CalendarGrid: the app's
// own month calendar (Monday first), in the person's date format. Used by
// the date picker's Repeat "End on" (and later the Log time dialog and
// sprints). Markup verbatim; the month grid is lib/dates.ts monthGrid.
import { formatDate, formatTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { monthGrid, shiftMonth, todayIso } from "@/lib/dates";
import { useCalendarKeys } from "@/ui/hooks/useCalendarKeys";
import { IconDatetimepickers } from "@/ui/icons";
import { Fragment, useEffect, useRef, useState } from "react";

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Month calendar. `min` ("YYYY-MM-DD") disables earlier days. */
export function CalendarGrid({
  value,
  today,
  min,
  max,
  disabled,
  marked,
  month,
  onPick,
  prefs,
}: {
  value?: string;
  today?: string;
  min?: string;
  /** The last day that can be picked. */
  max?: string;
  /** Other days that can't be picked. */
  disabled?: (iso: string) => boolean;
  /** Days shown as picked besides `value` (a multi-day choice, e.g. a sprint's excluded days). */
  marked?: readonly string[];
  /** A day in the month to open on when there is no `value` (else today's). */
  month?: string;
  onPick: (iso: string) => void;
  prefs?: DateFormatPrefs;
}) {
  const now = today || todayIso();
  const start = value || month || now;
  const isOff = (iso: string) => (!!min && iso < min) || (!!max && iso > max) || !!disabled?.(iso);
  const [view, setView] = useState({ y: +start.slice(0, 4), m: +start.slice(5, 7) - 1 });
  const days = monthGrid(view.y, view.m);
  const shift = (n: number) => setView(shiftMonth(view, n));
  const keys = useCalendarKeys({
    days: days.map((d) => d.iso),
    selected: value,
    today: now,
    shift,
    disabled: min || max || disabled ? isOff : undefined,
  });
  return (
    <div className="[padding:6px_10px_10px] flex flex-col [gap:6px]">
      <div className="flex items-center [gap:4px]">
        <span className="grow [font-size:14px] font-semibold [color:#111827] [padding-left:2px]">{MONTH_NAMES[view.m] + " " + view.y}</span>
        <button
          className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#374151] cursor-pointer disabled:[color:#C4C9D1] disabled:cursor-default"
          type="button"
          disabled={isOff(now)}
          onClick={() => onPick(now)}
        >
          Today
        </button>
        <button
          className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
          type="button"
          onClick={() => shift(-1)}
          aria-label="Previous month"
        >
          <IconDatetimepickers d="m15 18-6-6 6-6" />
        </button>
        <button
          className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
          type="button"
          onClick={() => shift(1)}
          aria-label="Next month"
        >
          <IconDatetimepickers d="m9 18 6-6-6-6" />
        </button>
      </div>
      <div className="grid [grid-template-columns:repeat(7,_minmax(0,_1fr))] [gap:2px] [font-size:11px] font-medium [color:#9CA3AF] text-center">
        <span>Mo</span>
        <span>Tu</span>
        <span>We</span>
        <span>Th</span>
        <span>Fr</span>
        <span>Sa</span>
        <span>Su</span>
      </div>
      <div onKeyDown={keys.onKeyDown} className="grid [grid-template-columns:repeat(7,_minmax(0,_1fr))] [gap:2px]">
        {days.map((d) => {
          const sel = d.iso === value || !!marked?.includes(d.iso);
          const isToday = d.iso === now;
          const off = isOff(d.iso);
          return (
            <button
              key={d.iso}
              className={"[height:30px] [border-radius:7px] font-sans [font-size:12px] [padding:0] " + (off ? "cursor-default" : "cursor-pointer") + (sel || off ? "" : " zt-day")}
              style={{
                border: isToday && !sel ? "1px solid #0091FF" : "0",
                background: sel ? "#0091FF" : "transparent",
                color: sel ? "#FFFFFF" : off ? "#D1D5DB" : d.inMonth ? "#111827" : "#9CA3AF",
                fontWeight: sel || isToday ? 600 : 400,
              }}
              type="button"
              disabled={off}
              aria-pressed={sel}
              aria-label={formatDate(d.iso, prefs, { weekday: true, year: "always" })}
              {...keys.dayProps(d.iso)}
              onClick={() => onPick(d.iso)}
            >
              {d.day}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const TIMES = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);

/** Times every 15 minutes; the chosen one is scrolled into view (prototype TimeList, Phase 11). */
export function TimeList({ value, onPick, prefs }: { value?: string; onPick: (hm: string) => void; prefs?: DateFormatPrefs }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>("[aria-selected='true']");
    if (el && ref.current) ref.current.scrollTop = el.offsetTop - ref.current.clientHeight / 2 + 16;
  }, []);
  return (
    <div ref={ref} className="zt-scroll [max-height:200px] overflow-y-auto [padding:4px_6px_6px] flex flex-col [gap:2px] relative" role="listbox" aria-label="Pick a time">
      {TIMES.map((tm) => {
        const sel = tm === value;
        return (
          <Fragment key={tm}>
            <button
              className="zt-opt [height:32px] shrink-0 flex items-center [padding:0_10px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] text-left cursor-pointer"
              style={{ background: sel ? "#E6F4FF" : "transparent", fontWeight: sel ? 600 : 400 }}
              type="button"
              role="option"
              aria-selected={sel}
              onClick={() => onPick(tm)}
            >
              {formatTime(tm, prefs)}
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
