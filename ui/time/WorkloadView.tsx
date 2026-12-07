"use client";

// Prototype components/views/WorkloadView.jsx (feature-inventory B2 §2).
// Markup verbatim; the data and handlers are ui/time/workloadValues.ts.
// `weekOpen`: the week picker is open (the range button's aria-expanded).
import type { CSSProperties } from "react";
import { InfoTip } from "@/ui/InfoTip";
import { useScrollToToday } from "./useScrollToToday";
import type { WorkloadVals } from "./workloadValues";

export function WorkloadView({ wl, weekOpen = false }: { wl: WorkloadVals; weekOpen?: boolean }) {
  const days = wl.show ? wl.days : [];
  const weekScroll = useScrollToToday([wl.show, wl.show ? wl.rangeLabel : "", days.length, wl.show ? wl.empty : ""].join("|"));
  const weekDays = { "--zt-days": days.length } as CSSProperties;
  if (!wl.show) return null;
  return (
    <main className="zt-page zt-page-workload grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]">
      <div className="zt-week-toolbar flex flex-wrap items-center justify-between [gap:16px]">
        <div className="zt-week-controls flex items-center [gap:4px]">
          <button
            className="zt-icon [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={wl.prev}
            aria-label="Previous week"
            data-tip="Previous week"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            className="zt-icon [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={wl.next}
            aria-label="Next week"
            data-tip="Next week"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
          <button
            className="zt-cell [height:36px] flex items-center [gap:6px] [padding:0_10px] [margin-left:4px] [border:0] [border-radius:8px] font-sans [font-size:20px] font-semibold [letter-spacing:-0.01em] [color:#111827] cursor-pointer whitespace-nowrap"
            style={{ background: wl.wkBtnBg }}
            type="button"
            onClick={wl.openWeekPick}
            aria-haspopup="dialog"
            aria-expanded={weekOpen}
          >
            {`
${wl.rangeLabel ?? ""}
`}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          {!!wl.notThisWeek && (
            <button
              className="zt-btn [height:32px] [margin-left:8px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
              type="button"
              onClick={wl.thisWeek}
            >
              This week
            </button>
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-center [gap:20px] whitespace-nowrap">
          <button
            className="flex items-center [gap:8px] [padding:0] [border:0] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
            type="button"
            onClick={wl.toggleWeekends}
            role="switch"
            aria-checked={wl.hideWkStr}
            data-tip="Days off in your work schedule"
          >
            <span className="[width:34px] [height:20px] box-border [border-radius:10px] [padding:2px] flex" style={{ background: wl.swBg, justifyContent: wl.swJustify }}>
              <span className="[width:16px] [height:16px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)]" />
            </span>
            {`
Hide weekends
`}
          </button>
          <button
            className="flex items-center [gap:8px] [padding:0] [border:0] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
            type="button"
            onClick={wl.toggleDone}
            role="switch"
            aria-checked={wl.hideDoneStr}
            data-tip="Totals still include completed tasks"
          >
            <span className="[width:34px] [height:20px] box-border [border-radius:10px] [padding:2px] flex" style={{ background: wl.doneBg, justifyContent: wl.doneJustify }}>
              <span className="[width:16px] [height:16px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)]" />
            </span>
            {`
Hide completed
`}
          </button>
          <span className="[width:1px] [height:18px] [background:#E5E7EB]" />
          <span className="flex items-center [gap:10px] [font-size:13px] [color:#6B7280]">
            <span className="flex items-center [gap:2px]">
              Planned
              <InfoTip text={"Each task's estimate is placed on its due date." + (wl.hasNoEst ? "\n" + wl.noEstText + "." : "")} />
            </span>
            <span className="[font-size:14px] font-semibold [color:#111827]">
              {(wl.assigned ?? "") + " "}
              <span className="font-normal [color:#9CA3AF]" data-tip={wl.weekCapTip || undefined}>
                {"/ " + (wl.weekCap ?? "")}
              </span>
            </span>
            <span className="[width:120px] [height:6px] [border-radius:3px] [background:#EEF0F3] overflow-hidden flex">
              <span className="h-full [background:#66B8FF]" style={{ width: wl.okW }} />
              <span className="h-full [background:#EF4444]" style={{ width: wl.overW }} />
            </span>
          </span>
        </div>
      </div>
      <section className="[flex:0_1_auto] min-h-0 box-border [border:1px_solid_#E5E7EB] [border-radius:12px] flex flex-col overflow-hidden [background:#FFFFFF]">
        <div ref={weekScroll} className="zt-week-scroll zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto" style={{ "--zt-week-min": wl.minW } as CSSProperties}>
          <div
            className="zt-week-grid zt-week-head [position:sticky] [top:0] [z-index:2] grid [background:#FFFFFF] [border-bottom:1px_solid_#E5E7EB]"
            style={{ gridTemplateColumns: wl.cols, ...weekDays }}
          >
            <span className="flex items-center [padding:0_20px] [font-size:13px] font-medium [color:#374151]">Task / Location</span>
            {days.map((t, n) => (
              <span
                key={n}
                data-today={t.today || undefined}
                className="box-border flex flex-col [gap:4px] [padding:12px_12px_10px] [border-left:1px_solid_#E5E7EB]"
                style={{ borderTop: "3px solid " + (t.topBorder ?? ""), background: t.colBg }}
              >
                <span className="[font-size:12px] whitespace-nowrap" style={{ color: t.labelFg, fontWeight: t.labelWeight }}>
                  {t.label}
                </span>
                <span className="[font-size:15px] font-semibold" style={{ color: t.totalFg }}>
                  {t.total}
                  <span className={"[font-size:12px] font-normal [color:#9CA3AF]" + (t.leave ? " block" : "")} data-tip={t.capTip || undefined}>
                    {t.capText}
                  </span>
                </span>
                <span className="[height:4px] [border-radius:2px] [background:#EEF0F3] overflow-hidden flex">
                  <span className="h-full [background:#66B8FF]" style={{ width: t.okW }} />
                  <span className="h-full [background:#EF4444]" style={{ width: t.overW }} />
                </span>
              </span>
            ))}
            <span className="box-border flex flex-col justify-center [gap:4px] [padding:12px_16px_10px_12px] [border-left:1px_solid_#E5E7EB] [border-top:3px_solid_transparent]">
              <span className="[font-size:12px] [color:#6B7280] [text-align:right]">Estimate</span>
              <span className="[font-size:15px] font-bold [color:#111827] [text-align:right]">{wl.assigned}</span>
            </span>
          </div>
          {wl.rows.map((t) => (
            <div
              key={t.id}
              className="zt-row zt-week-grid w-full box-border grid [padding:0] [border:0] [border-bottom:1px_solid_#E5E7EB] [background:transparent] font-sans text-left cursor-pointer"
              style={{ gridTemplateColumns: wl.cols, ...weekDays }}
              role="button"
              tabIndex={0}
              onClick={t.open}
              onKeyDown={t.key}
            >
              <span className="min-w-0 [height:60px] box-border flex flex-col justify-center [gap:4px] [padding:0_16px_0_20px]">
                <span className="[max-width:100%] flex items-center [gap:8px] [font-size:14px] font-medium [color:#111827]">
                  <svg className="shrink-0" width="12" height="12" viewBox="0 0 24 24" fill={t.prioColor} stroke={t.prioColor} strokeWidth="2" strokeLinejoin="round" aria-label={t.priority}>
                    <path d="M5 21V4h11l-2 4 2 4H5" />
                  </svg>
                  <span className="whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                </span>
                <span className="[max-width:100%] flex items-center [gap:6px] [font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden">
                  <span className="[width:11px] [height:11px] shrink-0 box-border [border-radius:50%]" style={{ border: "2px solid " + (t.statusColor ?? ""), background: t.statusFill }} />
                  <span>{t.statusLabel}</span>
                  <span className="[color:#D1D5DB]">•</span>
                  <span className="overflow-hidden text-ellipsis">{t.project}</span>
                </span>
              </span>
              {t.cells.map((a, i) => (
                <span
                  key={i}
                  className="flex items-center [justify-content:flex-end] [padding:0_14px] [border-left:1px_solid_#E5E7EB] [font-size:14px]"
                  style={{ background: a.colBg, fontWeight: a.weight, color: a.fg }}
                >
                  {a.label}
                </span>
              ))}
              <span className="flex items-center [justify-content:flex-end] [padding:0_16px_0_12px] [border-left:1px_solid_#E5E7EB] [font-size:14px] font-semibold" style={{ color: t.estColor }}>
                {t.est}
              </span>
            </div>
          ))}
          {!!wl.empty && (
            <div className="[padding:48px_20px] flex flex-col items-center [gap:6px] text-center">
              <span className="[font-size:15px] font-semibold [color:#111827]">{wl.emptyTitle}</span>
              <span className="[font-size:13px] [color:#6B7280]">{wl.emptyText}</span>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
