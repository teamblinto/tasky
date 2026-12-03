"use client";

// Prototype components/views/WorkWeekPopover.jsx (feature-inventory B2 §0.6):
// the week picker shared by Timesheet, Workload and Team. Markup verbatim;
// the data and handlers are ui/time/workWeekValues.ts.
import { Fragment, useEffect, useRef, type KeyboardEvent } from "react";
import type { WorkWeekVals } from "./workWeekValues";

export function WorkWeekPopover({ wp }: { wp: WorkWeekVals }) {
  const ref = useRef<HTMLDivElement>(null);
  const open = wp.wkOpen;
  // Focus moves into the popover: the chosen week (or the first one).
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const el = ref.current;
    (el?.querySelector<HTMLElement>("[data-week][aria-pressed='true']") || el?.querySelector<HTMLElement>("[data-week]"))?.focus();
    // On close, back to the week button (when focus was left in the popover).
    return () => {
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
    };
  }, [open]);
  // Up / Down move between the weeks (handled, so the page doesn't scroll).
  const weekKey = (ev: KeyboardEvent<HTMLDivElement>) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    const rows = [...(ref.current?.querySelectorAll<HTMLElement>("[data-week]") ?? [])];
    const i = rows.indexOf(document.activeElement as HTMLElement);
    if (i < 0) return;
    ev.preventDefault();
    rows[Math.min(rows.length - 1, Math.max(0, i + (ev.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };
  if (!wp.wkOpen) return null;
  return (
    <div
      ref={ref}
      className="zt-fluid-dialog zt-popover absolute [z-index:50] [width:300px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:12px] flex flex-col [gap:8px] font-sans"
      style={{ left: wp.wkLeft, top: wp.wkTop }}
      role="dialog"
      aria-label="Pick a week"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={weekKey}
    >
      <div className="flex items-center justify-between">
        <span className="[font-size:14px] font-semibold [color:#111827]">{wp.calMonth}</span>
        <span className="flex items-center [gap:2px]">
          <button
            className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#374151] cursor-pointer"
            type="button"
            onClick={wp.calToday}
          >
            Today
          </button>
          <button
            className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={wp.calPrev}
            aria-label="Previous month"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={wp.calNext}
            aria-label="Next month"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        </span>
      </div>
      <div className="grid [grid-template-columns:repeat(7,_1fr)] text-center">
        <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Mo</span>
        <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Tu</span>
        <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">We</span>
        <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Th</span>
        <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Fr</span>
        <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Sa</span>
        <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Su</span>
      </div>
      {wp.calWeeks.map((t) => (
        <button
          key={t.start}
          className="zt-tswk grid [grid-template-columns:repeat(7,_1fr)] [height:34px] [padding:0] [border:0] [border-radius:8px] font-sans cursor-pointer"
          style={{ background: t.bg }}
          type="button"
          data-week=""
          aria-label={t.aria ? "Week of " + t.aria : undefined}
          aria-pressed={!!t.sel}
          onClick={t.pick}
        >
          {t.days.map((a, i) => (
            <Fragment key={i}>
              <span className="flex items-center justify-center [font-size:13px]" style={{ fontWeight: a.weight, color: a.fg }}>
                {a.num}
              </span>
            </Fragment>
          ))}
        </button>
      ))}
    </div>
  );
}
