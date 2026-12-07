"use client";

// Prototype components/views/TimesheetView.jsx: the Timesheet page (`v.ts`,
// timesheetValues.ts). My time this week, one row per task and a cell per
// day (click to type a time, the clock for Log time), or the week's entries
// ("Time entries"). Markup, class strings, copy and ARIA are the prototype's.
import { Fragment, type CSSProperties } from "react";
import type { TimesheetVals } from "./timesheetValues";
import { useScrollToToday } from "./useScrollToToday";

type Ts = Extract<TimesheetVals, { show: true }>;

export function TimesheetView({ ts }: { ts: Ts }) {
  const weekScroll = useScrollToToday([ts.show, ts.gridView, ts.rangeLabel, ts.days.length].join("|"));
  // Phones: a little wider day cells, so the time log button fits while editing.
  const weekDays = { "--zt-days": ts.days.length, "--zt-day-w": "84px" } as CSSProperties;
  return (
    <main className="zt-page zt-page-timesheet grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]">
      <div className="zt-week-toolbar flex flex-wrap items-center justify-between [gap:16px]">
        <div className="zt-week-controls flex items-center [gap:4px]">
          <button
            className="zt-icon [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={ts.prev}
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
            onClick={ts.next}
            aria-label="Next week"
            data-tip="Next week"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
          <button
            className="zt-cell [height:36px] flex items-center [gap:6px] [padding:0_10px] [margin-left:4px] [border:0] [border-radius:8px] font-sans [font-size:20px] font-semibold [letter-spacing:-0.01em] [color:#111827] cursor-pointer whitespace-nowrap"
            style={{ background: ts.wkBtnBg }}
            type="button"
            onClick={ts.openWeekPick}
            aria-haspopup="dialog"
            aria-expanded={ts.wkOpen}
          >
            {`
${ts.rangeLabel}
`}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          {ts.notThisWeek && (
            <button
              className="zt-btn [height:32px] [margin-left:8px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
              type="button"
              onClick={ts.thisWeek}
            >
              This week
            </button>
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-center [gap:16px]">
          <button
            className="flex items-center [gap:8px] [padding:0] [border:0] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
            type="button"
            onClick={ts.toggleWeekends}
            role="switch"
            aria-checked={ts.hideWkStr}
            data-tip="Days off in your work schedule"
          >
            <span className="[width:34px] [height:20px] box-border [border-radius:10px] [padding:2px] flex" style={{ background: ts.swBg, justifyContent: ts.swJustify }}>
              <span className="[width:16px] [height:16px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)]" />
            </span>
            {`
Hide weekends
`}
          </button>
          <div className="[height:34px] box-border flex items-center [gap:2px] [padding:2px] [border-radius:8px] [background:#F1F3F5]">
            {ts.views.map((t) => (
              <button
                key={t.id}
                className="[height:30px] flex items-center [gap:6px] [padding:0_12px] [border:0] [border-radius:6px] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                style={{ background: t.bg, boxShadow: t.shadow, fontWeight: t.weight, color: t.fg }}
                type="button"
                onClick={() => ts.setView(t.id)}
                aria-pressed={t.onStr}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {ts.gridView && (
        <section className="[flex:0_1_auto] min-h-0 box-border [border:1px_solid_#E5E7EB] [border-radius:12px] flex flex-col overflow-hidden [background:#FFFFFF]">
          <div ref={weekScroll} className="zt-week-scroll zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto" style={{ "--zt-week-min": ts.minW } as CSSProperties}>
            <div
              className="zt-week-grid zt-week-head [position:sticky] [top:0] [z-index:2] grid [background:#FFFFFF] [border-bottom:1px_solid_#E5E7EB]"
              style={{ gridTemplateColumns: ts.cols, ...weekDays }}
            >
              <span className="flex items-center [padding:0_20px] [font-size:13px] font-medium [color:#374151]">Task / Location</span>
              {ts.days.map((t) => (
                <span
                  key={t.iso}
                  data-today={t.today || undefined}
                  className="box-border flex flex-col [gap:4px] [padding:12px_12px_10px] [border-left:1px_solid_#E5E7EB]"
                  style={{ borderTop: "3px solid " + t.topBorder, background: t.colBg }}
                >
                  <span className="[font-size:12px] whitespace-nowrap" style={{ color: t.labelFg, fontWeight: t.labelWeight }}>
                    {t.label}
                  </span>
                  <span className="[font-size:15px] font-semibold" style={{ color: t.totalFg }}>
                    {t.total}
                    {t.note && <span className="block [font-size:12px] font-normal [color:#9CA3AF]">{t.note}</span>}
                  </span>
                  <span className="[height:4px] [border-radius:2px] [background:#EEF0F3] overflow-hidden flex">
                    <span className="h-full [background:#66B8FF]" style={{ width: t.okW }} />
                    <span className="h-full [background:#EF4444]" style={{ width: t.overW }} />
                  </span>
                </span>
              ))}
              <span className="box-border flex flex-col [gap:4px] [padding:12px_16px_10px_12px] [border-left:1px_solid_#E5E7EB] [border-top:3px_solid_transparent]">
                <span className="[font-size:12px] [color:#6B7280]">Total</span>
                <span className="[font-size:15px] font-bold [color:#111827]">{ts.weekTotal}</span>
                <span className="[height:4px] [border-radius:2px] [background:#EEF0F3] overflow-hidden flex">
                  <span className="h-full [background:#66B8FF]" style={{ width: ts.wkOkW }} />
                  <span className="h-full [background:#EF4444]" style={{ width: ts.wkOverW }} />
                </span>
              </span>
            </div>
            {ts.rows.map((t) => (
              <div key={t.id} className="zt-row zt-week-grid grid [border-bottom:1px_solid_#E5E7EB]" style={{ gridTemplateColumns: ts.cols, ...weekDays }}>
                <button
                  className="zt-name min-w-0 [height:60px] flex flex-col justify-center [align-items:flex-start] [gap:4px] [padding:0_16px_0_20px] [border:0] [background:transparent] font-sans text-left cursor-pointer"
                  type="button"
                  onClick={t.openTask}
                >
                  <span className="[max-width:100%] [font-size:14px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                  <span className="[max-width:100%] flex items-center [gap:6px] [font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden">
                    <span className="[width:11px] [height:11px] shrink-0 box-border [border-radius:50%]" style={{ border: "2px solid " + t.statusColor, background: t.statusFill }} />
                    <span>{t.statusLabel}</span>
                    <span className="[color:#D1D5DB]">•</span>
                    <span className="overflow-hidden text-ellipsis">{t.project}</span>
                  </span>
                </button>
                {t.cells.map((a) => (
                  <span key={a.iso} className="zt-tsc relative flex [align-items:stretch] [border-left:1px_solid_#E5E7EB]" style={{ background: a.colBg }}>
                    {a.editing && (
                      <Fragment>
                        <span className="grow flex [align-items:stretch] [padding:3px]" onClick={ts.stop}>
                          <span className="relative grow flex [align-items:stretch] [border:1px_solid_#0091FF] [border-radius:6px] [background:#FFFFFF]">
                            <button
                              className="zt-icon absolute [left:4px] [top:50%] [transform:translateY(-50%)] [z-index:1] [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] flex items-center justify-center cursor-pointer [padding:0]"
                              type="button"
                              onMouseDown={a.keepFocus}
                              onClick={a.logEd}
                              aria-label={"Open time log for " + a.aria}
                              data-tip="Time log with note and start time"
                            >
                              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M12 7v5l3 2" />
                                <path d="M20.5 13.5A8.5 8.5 0 1 1 12 3.5" />
                                <path d="M18 3v6M15 6h6" />
                              </svg>
                            </button>
                            <input
                              className="zt-tsin w-full min-w-0 box-border [border:0] [border-radius:6px] [padding:0_11px_0_34px] font-sans [font-size:14px] [color:#111827] [text-align:right] outline-none [background:transparent]"
                              aria-label={a.aria}
                              value={a.draft}
                              onChange={a.setDraft}
                              onKeyDown={a.editKey}
                              onBlur={a.saveEdit}
                              autoFocus={true}
                              placeholder="1h 30m"
                              inputMode="text"
                              maxLength={12}
                            />
                          </span>
                        </span>
                        {a.hintOk && (
                          <button
                            className="zt-tshint absolute [left:0] [top:calc(100%_+_6px)] [z-index:6] flex items-center [gap:8px] [padding:5px_10px] [border-radius:8px] [background:#FFFFFF] [border:1px_solid_#E5E7EB] [box-shadow:0_4px_12px_rgba(17,_24,_39,_0.08)] font-sans [font-size:12px] [color:#374151] whitespace-nowrap cursor-pointer"
                            type="button"
                            onMouseDown={a.keepFocus}
                            onClick={a.saveEdit}
                          >
                            {a.hint}
                            <span className="[font-size:11px] [color:#9CA3AF]">↵</span>
                          </button>
                        )}
                        {a.hintInfo && (
                          <span
                            className="absolute [left:0] [top:calc(100%_+_6px)] [z-index:6] [padding:5px_10px] [border-radius:8px] [background:#FFFFFF] [border:1px_solid_#E5E7EB] [box-shadow:0_4px_12px_rgba(17,_24,_39,_0.08)] [font-size:12px] whitespace-nowrap [pointer-events:none]"
                            style={{ color: a.hintFg }}
                          >
                            {a.hint}
                          </span>
                        )}
                      </Fragment>
                    )}
                    {a.notEditing && (
                      <Fragment>
                        <button
                          className="zt-tsclock zt-icon absolute [left:8px] [top:50%] [transform:translateY(-50%)] [z-index:1] [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] flex items-center justify-center cursor-pointer [padding:0]"
                          type="button"
                          onClick={a.log}
                          aria-label={"Open time log for " + a.aria}
                          data-tip="Time log with note and start time"
                        >
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M12 7v5l3 2" />
                            <path d="M20.5 13.5A8.5 8.5 0 1 1 12 3.5" />
                            <path d="M18 3v6M15 6h6" />
                          </svg>
                        </button>
                        <button
                          className="zt-tscell grow flex items-center [justify-content:flex-end] [padding:0_14px] [border:0] [background:transparent] font-sans [font-size:14px] [cursor:text]"
                          style={{ fontWeight: a.weight, color: a.fg }}
                          type="button"
                          onClick={a.startEdit}
                          aria-label={a.aria}
                          data-tip={a.tip || undefined}
                        >
                          {a.label}
                        </button>
                      </Fragment>
                    )}
                  </span>
                ))}
                <span className="zt-tstotal flex items-center [justify-content:flex-end] [gap:6px] [padding:0_16px_0_12px] [border-left:1px_solid_#E5E7EB] [font-size:14px] font-semibold [color:#111827]">
                  {/* Rows added with "Add task" and no time yet (shows on row hover). */}
                  {!!t.remove && (
                    <button
                      className="zt-del zt-tsplay [width:24px] [height:24px] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={t.remove}
                      aria-label={"Remove " + t.name + " from timesheet"}
                      data-tip="Remove from timesheet"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                        <path d="m6 6 12 12M18 6 6 18" />
                      </svg>
                    </button>
                  )}
                  {t.total}
                </span>
              </div>
            ))}
            {ts.empty && (
              <div className="[padding:40px_20px_24px] flex flex-col items-center [gap:6px] text-center">
                <span className="[font-size:15px] font-semibold [color:#111827]">No time logged this week</span>
                <span className="[font-size:13px] [color:#6B7280]">Add a task, then click a day to log time.</span>
              </div>
            )}
            <div className="[padding:16px_20px]">
              <button
                className="[height:36px] flex items-center [gap:6px] [padding:0_14px] [border:0] [border-radius:8px] [background:#0070C9] [color:#FFFFFF] font-sans [font-size:13px] font-semibold cursor-pointer"
                type="button"
                onClick={ts.openPicker}
                aria-haspopup="menu"
                aria-expanded={ts.pickOpen}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
                {`
Add task
`}
              </button>
            </div>
          </div>
        </section>
      )}
      {ts.entriesView && (
        <section className="zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto box-border [border:1px_solid_#EEF0F3] [border-radius:12px] [background:#FFFFFF]">
          {ts.entryDays.map((t) => (
            <div key={t.iso} className="[border-bottom:1px_solid_#EEF0F3]">
              <div className="[height:44px] box-border [padding:0_20px] flex items-center justify-between [background:#FAFBFC] [border-bottom:1px_solid_#F3F4F6]">
                <span className="[font-size:13px] font-semibold" style={{ color: t.labelFg }}>
                  {t.label}
                </span>
                <span className="[font-size:13px] font-semibold [color:#111827]">{t.total}</span>
              </div>
              {t.items.map((a) => (
                <div
                  key={a.id}
                  className="zt-timesheet-entry zt-row [height:52px] box-border [padding:0_12px_0_20px] grid [grid-template-columns:120px_minmax(0,_1fr)_minmax(0,_1fr)_80px_60px] [gap:16px] items-center [border-bottom:1px_solid_#F7F8FA]"
                >
                  <span className="[font-size:13px] [color:#6B7280] [font-variant-numeric:tabular-nums]">{a.time}</span>
                  <button
                    className="zt-name min-w-0 flex flex-col [align-items:flex-start] [gap:2px] [padding:0] [border:0] [background:transparent] font-sans text-left cursor-pointer"
                    type="button"
                    onClick={a.openTask}
                  >
                    <span className="[max-width:100%] [font-size:14px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{a.task}</span>
                    <span className="[max-width:100%] [font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{a.project}</span>
                  </button>
                  <span className="min-w-0 [font-size:13px] whitespace-nowrap overflow-hidden text-ellipsis" style={{ color: a.noteFg }}>
                    {a.note}
                  </span>
                  <span className="flex items-center justify-end [gap:6px] [font-size:14px] font-semibold [color:#111827] whitespace-nowrap" data-tip={a.tip || undefined}>
                    {a.billable && (
                      <span className="[font-size:12px] font-semibold [color:#9CA3AF]" data-tip="Billable">
                        $<span className="sr-only"> billable</span>
                      </span>
                    )}
                    {a.dur}
                  </span>
                  <span className="flex items-center justify-end [gap:4px]">
                    {!!a.edit && (
                      <button
                        className="zt-icon [width:28px] [height:28px] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] flex items-center justify-center cursor-pointer [padding:0]"
                        type="button"
                        onClick={a.edit}
                        aria-label={"Edit time entry: " + a.task + ", " + a.dur}
                        data-tip="Edit entry"
                      >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 20h9" />
                          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                        </svg>
                      </button>
                    )}
                    <button
                      className="zt-del [width:28px] [height:28px] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={a.remove}
                      aria-label="Delete entry"
                      data-tip="Delete entry"
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M4 7h16" />
                        <path d="M10 11v6M14 11v6" />
                        <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
                        <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
                      </svg>
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ))}
          {ts.noEntries && <div className="[padding:48px_20px] text-center [font-size:14px] [color:#6B7280]">{ts.noEntriesText || "No time entries this week."}</div>}
        </section>
      )}
    </main>
  );
}
