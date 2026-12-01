"use client";

// Prototype components/views/FilterPanel.jsx: the task-list Filter panel
// (Status, Sprint, Due date with the custom-range calendar, Priority, and the
// single-field Department / Assignee / Subtasks / Project panels). Markup,
// class strings and copy verbatim; the inline SVGs are ui/icons.tsx's.
import { Fragment } from "react";
import { IconCalendar4, IconChevronLeft2, IconChevronRight3, IconFlag, IconFlag3 } from "@/ui/icons";
import { useCalendarKeys } from "@/ui/hooks/useCalendarKeys";
import type { FilterPanelVals } from "./filterTypes";

export function FilterPanel({ v: e }: { v: FilterPanelVals }) {
  // Arrow keys, Page Up / Down, Home / End in the date range calendar.
  const flDays = e.fl.days || [];
  const calKeys = useCalendarKeys({
    days: flDays.map((t) => t.iso),
    selected: flDays.find((t) => t.sel)?.iso,
    today: flDays.find((t) => t.today)?.iso,
    shift: (n, ev) => (n < 0 ? e.fl.prevMonth(ev) : e.fl.nextMonth(ev)),
  });
  return (
    <Fragment>
      {!!e.fl.open && (
        <Fragment>
          <div
            className="zt-fluid-dialog zt-popover absolute [z-index:50] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:12px] flex flex-col [gap:14px] font-sans"
            style={{
              left: e.fl.left,
              top: e.fl.top,
              width: e.fl.panelW,
            }}
            role="dialog"
            aria-label="Filter tasks"
            onClick={e.stop}
          >
            <div className="flex items-center justify-between">
              <span className="[font-size:14px] font-semibold [color:#111827]">
                {e.fl.panelTitle}
              </span>
              <button
                className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#0070C9] cursor-pointer"
                type="button"
                onClick={e.fl.clear}
              >
                {e.fl.resetLabel}
              </button>
            </div>
            {!!e.fl.showStatus && (
              <Fragment>
                <fieldset
                  className="[margin:0] [padding:0] [border:0] flex flex-col"
                  style={{
                    gap: e.fl.legendGap,
                  }}
                >
                  <legend
                    className="[padding:0_0_6px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]"
                    style={{
                      display: e.fl.legendDisplay,
                    }}
                  >
                    Status
                  </legend>
                  {!!e.fl.chips && (
                    <Fragment>
                      <div className="flex flex-wrap [gap:6px]">
                        {(e.fl.statusOpts || []).map((t, n) => (
                          <Fragment key={t.id ?? n}>
                            <label
                              className="zt-fchip relative [height:28px] box-border flex items-center [gap:6px] [padding:0_10px] [border-radius:14px] cursor-pointer [font-size:12px] whitespace-nowrap"
                              style={{
                                border: "1px solid " + (t.cBorder ?? ""),
                                background: t.cBg,
                                fontWeight: t.cWeight,
                                color: t.cFg,
                              }}
                            >
                              <input
                                className="absolute [opacity:0] [width:1px] [height:1px] [margin:0] [pointer-events:none]"
                                type="checkbox"
                                checked={t.checked}
                                onChange={t.toggle}
                              />
                              <span
                                className="[width:8px] [height:8px] [border-radius:50%]"
                                style={{
                                  background: t.dot,
                                }}
                              />
                              {t.label}
                            </label>
                          </Fragment>
                        ))}
                      </div>
                    </Fragment>
                  )}
                  {!!e.fl.list && (
                    <Fragment>
                      {(e.fl.statusOpts || []).map((t, n) => (
                        <Fragment key={t.id ?? n}>
                          <label className="zt-opt [height:30px] flex items-center [gap:10px] [padding:0_6px] [border-radius:6px] cursor-pointer [font-size:13px] [color:#111827]">
                            <input
                              className="[width:15px] [height:15px] [margin:0] [accent-color:#0091FF]"
                              type="checkbox"
                              checked={t.checked}
                              onChange={t.toggle}
                            />
                            <span
                              className="[height:22px] [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold flex items-center"
                              style={{
                                background: t.bg,
                                color: t.fg,
                              }}
                            >
                              {t.label}
                            </span>
                          </label>
                        </Fragment>
                      ))}
                    </Fragment>
                  )}
                </fieldset>
              </Fragment>
            )}
            {/* Project task lists: the open sprints (shared by every project) and Backlog. */}
            {(e.fl.sprintOpts || []).length > 0 && (
              <fieldset className="[margin:0] [padding:0] [border:0] flex flex-col" style={{ gap: e.fl.legendGap }}>
                <legend className="[padding:0_0_6px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]">
                  Sprint
                </legend>
                <div className="flex flex-wrap [gap:6px]">
                  {e.fl.sprintOpts.map((t, n) => (
                    <label
                      key={t.label + n}
                      className="zt-fchip relative [height:28px] box-border flex items-center [gap:6px] [padding:0_10px] [border-radius:14px] cursor-pointer [font-size:12px] whitespace-nowrap"
                      style={{
                        border: "1px solid " + (t.cBorder ?? ""),
                        background: t.cBg,
                        fontWeight: t.cWeight,
                        color: t.cFg,
                      }}
                    >
                      <input
                        className="absolute [opacity:0] [width:1px] [height:1px] [margin:0] [pointer-events:none]"
                        type="checkbox"
                        checked={t.checked}
                        onChange={t.pick}
                      />
                      {t.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {!!e.fl.showDue && (
              <Fragment>
                <fieldset
                  className="[margin:0] [padding:0] [border:0] flex flex-col"
                  style={{
                    gap: e.fl.legendGap,
                  }}
                >
                  <legend
                    className="[padding:0_0_6px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]"
                    style={{
                      display: e.fl.legendDisplay,
                    }}
                  >
                    Due date
                  </legend>
                  {!!e.fl.chips && (
                    <Fragment>
                      <div className="flex flex-wrap [gap:6px]">
                        {(e.fl.dueOpts || []).map((t, n) => (
                          <Fragment key={t.id ?? n}>
                            <label
                              className="zt-fchip relative [height:28px] box-border flex items-center [gap:6px] [padding:0_10px] [border-radius:14px] cursor-pointer [font-size:12px] whitespace-nowrap"
                              style={{
                                border: "1px solid " + (t.cBorder ?? ""),
                                background: t.cBg,
                                fontWeight: t.cWeight,
                                color: t.cFg,
                              }}
                            >
                              <input
                                className="absolute [opacity:0] [width:1px] [height:1px] [margin:0] [pointer-events:none]"
                                type="radio"
                                name="zt-due-filter"
                                checked={t.checked}
                                onChange={t.pick}
                              />
                              {t.label}
                            </label>
                          </Fragment>
                        ))}
                      </div>
                    </Fragment>
                  )}
                  {!!e.fl.list && (
                    <Fragment>
                      {(e.fl.dueOpts || []).map((t, n) => (
                        <Fragment key={t.id ?? n}>
                          <label className="zt-opt [height:30px] flex items-center [gap:10px] [padding:0_6px] [border-radius:6px] cursor-pointer [font-size:13px] [color:#111827]">
                            <input
                              className="[width:15px] [height:15px] [margin:0] [accent-color:#0091FF]"
                              type="radio"
                              name="zt-due-filter"
                              checked={t.checked}
                              onChange={t.pick}
                            />
                            {`
${t.label ?? ""}
`}
                          </label>
                        </Fragment>
                      ))}
                    </Fragment>
                  )}
                  {!!e.fl.isCustom && (
                    <Fragment>
                      <button
                        className="zt-btn [height:32px] flex items-center [gap:8px] [padding:0_10px] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium cursor-pointer text-left whitespace-nowrap"
                        style={{
                          margin: e.fl.rangeMargin,
                          border: "1px solid " + (e.fl.rangeBorder ?? ""),
                          color: e.fl.rangeFg,
                        }}
                        type="button"
                        onClick={e.fl.toggleCal}
                      >
                        <IconCalendar4 />
                        {`
${e.fl.rangeLabel ?? ""}
`}
                      </button>
                    </Fragment>
                  )}
                </fieldset>
              </Fragment>
            )}
            {!!e.fl.showPrio && (
              <Fragment>
                <fieldset
                  className="[margin:0] [padding:0] [border:0] flex flex-col"
                  style={{
                    gap: e.fl.legendGap,
                  }}
                >
                  <legend
                    className="[padding:0_0_6px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]"
                    style={{
                      display: e.fl.legendDisplay,
                    }}
                  >
                    Priority
                  </legend>
                  {!!e.fl.chips && (
                    <Fragment>
                      <div className="flex flex-wrap [gap:6px]">
                        {(e.fl.prioOpts || []).map((t, n) => (
                          <Fragment key={t.id ?? n}>
                            <label
                              className="zt-fchip relative [height:28px] box-border flex items-center [gap:6px] [padding:0_10px] [border-radius:14px] cursor-pointer [font-size:12px] whitespace-nowrap"
                              style={{
                                border: "1px solid " + (t.cBorder ?? ""),
                                background: t.cBg,
                                fontWeight: t.cWeight,
                                color: t.cFg,
                              }}
                            >
                              <input
                                className="absolute [opacity:0] [width:1px] [height:1px] [margin:0] [pointer-events:none]"
                                type="checkbox"
                                checked={t.checked}
                                onChange={t.toggle}
                              />
                              <IconFlag3 fill={t.color} stroke={t.color} />
                              {t.label}
                            </label>
                          </Fragment>
                        ))}
                      </div>
                    </Fragment>
                  )}
                  {!!e.fl.list && (
                    <Fragment>
                      {(e.fl.prioOpts || []).map((t, n) => (
                        <Fragment key={t.id ?? n}>
                          <label className="zt-opt [height:30px] flex items-center [gap:10px] [padding:0_6px] [border-radius:6px] cursor-pointer [font-size:13px] [color:#111827]">
                            <input
                              className="[width:15px] [height:15px] [margin:0] [accent-color:#0091FF]"
                              type="checkbox"
                              checked={t.checked}
                              onChange={t.toggle}
                            />
                            <IconFlag fill={t.color} stroke={t.color} />
                            {`
${t.label ?? ""}
`}
                          </label>
                        </Fragment>
                      ))}
                    </Fragment>
                  )}
                </fieldset>
              </Fragment>
            )}
            {!!e.fl.showDept && (
              <Fragment>
                <fieldset
                  className="[margin:0] [padding:0] [border:0] flex flex-col"
                  style={{
                    gap: e.fl.legendGap,
                  }}
                >
                  <legend
                    className="[padding:0_0_6px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]"
                    style={{
                      display: e.fl.legendDisplay,
                    }}
                  >
                    Department
                  </legend>
                  {(e.fl.deptOpts || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <label className="zt-opt [height:32px] flex items-center [gap:10px] [padding:0_6px] [border-radius:6px] cursor-pointer [font-size:13px] [color:#111827]">
                        <input
                          className="[width:15px] [height:15px] [margin:0] [accent-color:#0091FF]"
                          type="checkbox"
                          checked={t.checked}
                          onChange={t.toggle}
                        />
                        <span
                          className="[width:8px] [height:8px] shrink-0 [border-radius:50%]"
                          style={{
                            background: t.dot,
                          }}
                        />
                        <span
                          style={{
                            color: t.color,
                          }}
                        >
                          {t.label}
                        </span>
                        <span className="[margin-left:auto] [font-size:12px] [color:#9CA3AF]">
                          {t.count}
                        </span>
                      </label>
                    </Fragment>
                  ))}
                </fieldset>
              </Fragment>
            )}
            {!!e.fl.showAsg && (
              <Fragment>
                <fieldset
                  className="[margin:0] [padding:0] [border:0] flex flex-col"
                  style={{
                    gap: e.fl.legendGap,
                  }}
                >
                  <legend
                    className="[padding:0_0_6px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]"
                    style={{
                      display: e.fl.legendDisplay,
                    }}
                  >
                    Assignee
                  </legend>
                  {(e.fl.asgOpts || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <label className="zt-opt [height:32px] flex items-center [gap:10px] [padding:0_6px] [border-radius:6px] cursor-pointer [font-size:13px] [color:#111827]">
                        <input
                          className="[width:15px] [height:15px] [margin:0] [accent-color:#0091FF]"
                          type="checkbox"
                          checked={t.checked}
                          onChange={t.toggle}
                        />
                        <span
                          className="[width:22px] [height:22px] shrink-0 [border-radius:50%] [font-size:10px] font-semibold flex items-center justify-center"
                          style={{
                            background: t.avBg,
                            color: t.avFg,
                          }}
                        >
                          {t.ini}
                        </span>
                        <span>{t.label}</span>
                        <span className="[margin-left:auto] [font-size:12px] [color:#9CA3AF]">
                          {t.count}
                        </span>
                      </label>
                    </Fragment>
                  ))}
                </fieldset>
              </Fragment>
            )}
            {!!e.fl.showSubs && (
              <Fragment>
                <fieldset className="[margin:0] [padding:0] [border:0] flex flex-col [gap:2px]">
                  {(e.fl.subsOpts || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <label className="zt-opt [height:30px] flex items-center [gap:10px] [padding:0_6px] [border-radius:6px] cursor-pointer [font-size:13px] [color:#111827]">
                        <input
                          className="[width:15px] [height:15px] [margin:0] [accent-color:#0091FF]"
                          type="radio"
                          name="zt-subs-show"
                          checked={t.checked}
                          onChange={t.pick}
                        />
                        {`
${t.label ?? ""}
`}
                      </label>
                    </Fragment>
                  ))}
                </fieldset>
              </Fragment>
            )}
            {!!e.fl.showProject && (
              <Fragment>
                <fieldset className="[margin:0] [padding:0] [border:0] flex flex-col [gap:2px]">
                  <legend
                    className="[padding:0_0_6px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]"
                    style={{
                      display: e.fl.legendDisplay,
                    }}
                  >
                    Sort by project name
                  </legend>
                  {(e.fl.projSortOpts || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <label className="zt-opt [height:30px] flex items-center [gap:10px] [padding:0_6px] [border-radius:6px] cursor-pointer [font-size:13px] [color:#111827]">
                        <input
                          className="[width:15px] [height:15px] [margin:0] [accent-color:#0091FF]"
                          type="radio"
                          name="zt-proj-sort"
                          checked={t.checked}
                          onChange={t.pick}
                        />
                        {`
${t.label ?? ""}
`}
                      </label>
                    </Fragment>
                  ))}
                </fieldset>
              </Fragment>
            )}
            {!!e.fl.calOpen && (
              <Fragment>
                <div
                  className="zt-fluid-dialog zt-popover absolute [width:264px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:12px] flex flex-col [gap:8px]"
                  style={{
                    left: e.fl.calLeft,
                    top: e.fl.calTop,
                  }}
                  role="dialog"
                  aria-label="Pick date range"
                >
                  {/* Start / End: the outlined box is the one the next day fills. */}
                  <div className="flex items-end [gap:6px] [font-size:12px] [color:#6B7280]">
                    <button
                      type="button"
                      className="[flex:1] min-w-0 flex flex-col [gap:3px] [padding:0] [border:0] [background:transparent] text-left font-sans cursor-pointer"
                      onClick={e.fl.pickFrom}
                      aria-pressed={e.fl.fromActive}
                      aria-label={"Start date: " + (e.fl.fromLabel ?? "")}
                    >
                      <span className="[font-size:11px] font-semibold [color:#6B7280]">Start</span>
                      <span
                        className="w-full [height:30px] box-border flex items-center [padding:0_8px] [border-radius:6px] font-medium [font-size:12px]"
                        style={{
                          border: "1px solid " + (e.fl.fromBorder ?? ""),
                          boxShadow: e.fl.fromActive ? "0 0 0 3px #0091FF1F" : "none",
                          color: e.fl.fromFg,
                        }}
                      >
                        {e.fl.fromLabel}
                      </span>
                    </button>
                    <span className="[height:30px] flex items-center">→</span>
                    <button
                      type="button"
                      className="[flex:1] min-w-0 flex flex-col [gap:3px] [padding:0] [border:0] [background:transparent] text-left font-sans cursor-pointer"
                      onClick={e.fl.pickTo}
                      aria-pressed={e.fl.toActive}
                      aria-label={"End date: " + (e.fl.toLabel ?? "")}
                    >
                      <span className="[font-size:11px] font-semibold [color:#6B7280]">End</span>
                      <span
                        className="w-full [height:30px] box-border flex items-center [padding:0_8px] [border-radius:6px] font-medium [font-size:12px]"
                        style={{
                          border: "1px solid " + (e.fl.toBorder ?? ""),
                          boxShadow: e.fl.toActive ? "0 0 0 3px #0091FF1F" : "none",
                          color: e.fl.toFg,
                        }}
                      >
                        {e.fl.toLabel}
                      </span>
                    </button>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="[font-size:14px] font-semibold [color:#111827]">
                      {e.fl.monthLabel}
                    </span>
                    <span className="flex [gap:2px]">
                      <button
                        className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                        type="button"
                        onClick={e.fl.prevMonth}
                        aria-label="Previous month"
                      >
                        <IconChevronLeft2 />
                      </button>
                      <button
                        className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                        type="button"
                        onClick={e.fl.nextMonth}
                        aria-label="Next month"
                      >
                        <IconChevronRight3 />
                      </button>
                    </span>
                  </div>
                  <div
                    onKeyDown={calKeys.onKeyDown}
                    className="grid [grid-template-columns:repeat(7,_1fr)] [row-gap:2px] text-center"
                  >
                    <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Mo</span>
                    <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Tu</span>
                    <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">We</span>
                    <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Th</span>
                    <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Fr</span>
                    <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Sa</span>
                    <span className="[font-size:11px] [color:#9CA3AF] [padding:4px_0]">Su</span>
                    {(e.fl.days || []).map((t, n) => (
                      <Fragment key={t.id ?? n}>
                        <span
                          className="[height:32px] flex items-center justify-center"
                          style={{
                            background: t.band,
                            borderRadius: t.bandRadius,
                          }}
                        >
                          <button
                            className="[width:32px] [height:32px] [border-radius:8px] font-sans [font-size:12px] cursor-pointer [padding:0]"
                            style={{
                              border: t.border,
                              background: t.bg,
                              color: t.fg,
                              fontWeight: t.weight,
                            }}
                            type="button"
                            {...calKeys.dayProps(t.iso)}
                            onClick={t.pick}
                          >
                            {t.label}
                          </button>
                        </span>
                      </Fragment>
                    ))}
                  </div>
                  <div className="flex items-center justify-between [gap:8px]">
                    <span className="[font-size:12px] [color:#9CA3AF]">{e.fl.calHint}</span>
                    <button
                      className="[height:30px] [padding:0_12px] [border:0] [border-radius:8px] [background:#0070C9] [color:#FFFFFF] font-sans [font-size:12px] font-semibold cursor-pointer"
                      type="button"
                      onClick={e.fl.closeCal}
                    >
                      Done
                    </button>
                  </div>
                </div>
              </Fragment>
            )}
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}
