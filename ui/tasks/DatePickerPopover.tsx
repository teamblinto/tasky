"use client";

// Prototype components/views/DatePickerPopover.jsx: a task's start and due
// dates, their times, and the due date's Repeat rule. Markup, class
// strings, copy and ARIA verbatim; values: ui/tasks/dialogValues.ts (`dp`).
import { Fragment, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { formatDate } from "@/lib/dateFormat";
import { CalendarGrid } from "@/ui/DateTimePickers";
import { useCalendarKeys } from "@/ui/hooks/useCalendarKeys";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import {
  IconCheck,
  IconChevronDown8,
  IconChevronLeft,
  IconChevronLeft2,
  IconChevronRight,
  IconChevronRight2,
  IconClock2,
  IconClose10,
  IconClose11,
  IconRepeat2,
} from "@/ui/icons";
import type { DpVals } from "./dialogValues";

export function DatePickerPopover({ v: e }: { v: { dp: DpVals; stop: (event: MouseEvent) => void } }) {
  // Repeat → "End on": the app's calendar opens under the date field.
  const [endCal, setEndCal] = useState(false);
  const { ref: tRef, style: tStyle } = usePopoverPosition(e.dp.anchor, `${e.dp.key}:${e.dp.open}:${e.dp.timeShow}:${e.dp.rpOpen}:${endCal && e.dp.rdDate}`, e.dp.placement);
  // Arrow keys, Page Up / Down, Home / End in the due-date calendar.
  const dpDays = e.dp.days || [];
  const calKeys = useCalendarKeys({
    days: dpDays.map((n) => n.iso),
    selected: dpDays.find((n) => n.sel)?.iso,
    today: dpDays.find((n) => n.today)?.iso,
    shift: (n) => (n < 0 ? e.dp.prevMonth() : e.dp.nextMonth()),
  });
  // Repeat's Frequency / "When" lists are taller than the room left inside the popover:
  // while one is open the popover stops clipping it (unless the popover itself has to
  // scroll), and the list opens upward when the screen has no room below.
  const ddRef = useRef<HTMLDivElement>(null);
  const [ddFit, setDdFit] = useState<{ up: boolean; float: boolean } | null>(null);
  const ddKey = e.dp.open && e.dp.rpOpen ? (e.dp.freqOpen ? "freq" : e.dp.whenOpen ? "when" : "") : "";
  useLayoutEffect(() => {
    const m = ddRef.current;
    const p = m?.closest<HTMLElement>(".zt-popover[role=dialog]");
    if (!ddKey || !m || !p) {
      setDdFit(null);
      return;
    }
    const b = m.parentElement!.getBoundingClientRect();
    const h = m.getBoundingClientRect().height;
    const below = window.innerHeight - 8 - b.bottom;
    const above = b.top - 8;
    setDdFit({
      up: below < h + 4 && above > below,
      float: p.offsetHeight < (parseFloat(p.style.maxHeight) || Infinity) - 1,
    });
  }, [ddKey, e.dp.isCustom, e.dp.rdLimited]);
  const ddStyle = ddFit?.up ? { top: "auto", bottom: 42 } : undefined;
  // The time list opens on the chosen time (as the shared TimeList).
  const timeRef = useRef<HTMLDivElement>(null);
  const timeShow = !!(e.dp.open && e.dp.timeShow);
  useLayoutEffect(() => {
    const l = timeRef.current;
    const el = l?.querySelector<HTMLElement>("[aria-selected='true']");
    if (timeShow && l && el) l.scrollTop = el.offsetTop - l.clientHeight / 2 + 17;
  }, [timeShow]);
  return (
    <Fragment>
      {!!e.dp.open && (
        <Fragment>
          <div
            className="zt-fluid-dialog zt-popover absolute [z-index:50] [width:288px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:10px] flex flex-col [gap:10px] font-sans"
            ref={tRef}
            style={{
              ...tStyle,
              overflowX: "hidden",
              ...(ddFit?.float && { overflowX: "visible", overflowY: "visible" }),
            }}
            role="dialog"
            aria-label="Task dates"
            onClick={e.stop}
          >
            <div className="grid grid-cols-2 gap-2">
              {(e.dp.fields || []).map((n) => (
                <div
                  className="flex min-w-0 items-center rounded-lg border border-solid"
                  style={{
                    borderColor: n.active ? "#0091FF" : "#E5E7EB",
                    background: "#FFFFFF",
                  }}
                  key={n.key}
                >
                  <button
                    className="grow min-w-0 flex flex-col gap-1 border-0 bg-transparent px-2 py-2 text-left font-sans cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-[#0091FF]"
                    type="button"
                    aria-label={"Edit " + n.title.toLowerCase()}
                    aria-pressed={n.active}
                    onClick={n.select}
                  >
                    <span className="text-[11px] font-medium text-[#6B7280]">{n.title}</span>
                    <span className="truncate text-[13px] font-medium text-[#111827]">{n.label}</span>
                  </button>
                  {n.hasDate && (
                    <button
                      className="zt-icon shrink-0 w-6 h-6 mr-1 p-0 border-0 rounded bg-transparent text-[#6B7280] flex items-center justify-center cursor-pointer"
                      type="button"
                      aria-label={"Clear " + n.title.toLowerCase()}
                      onClick={n.clear}
                    >
                      <IconClose10 />
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#6B7280] cursor-default select-none">
                <IconClock2 />
                {e.dp.activeField === "start" ? "Start time" : "Due time"}
              </span>
              {!!e.dp.hasTime && (
                <Fragment>
                  <div className="[height:34px] box-border flex items-center [gap:6px] [padding:0_6px_0_10px] [border-radius:8px] [background:#F3F4F6] [font-size:13px] font-medium [color:#111827] whitespace-nowrap">
                    <button
                      className="[border:0] [background:transparent] [padding:0] font-sans [font-size:13px] font-medium [color:#111827] cursor-pointer"
                      type="button"
                      onClick={e.dp.toggleTime}
                    >
                      {e.dp.timeLabel}
                    </button>
                    <button
                      className="zt-icon [width:20px] [height:20px] shrink-0 [border:0] [border-radius:4px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={e.dp.clearTime}
                      aria-label="Clear time"
                    >
                      <IconClose11 />
                    </button>
                  </div>
                </Fragment>
              )}
              {!!e.dp.noTime && (
                <Fragment>
                  <button
                    className="zt-cell [height:34px] [padding:0_10px] [border:0] [border-radius:8px] [background:#F3F4F6] font-sans [font-size:13px] font-medium [color:#6B7280] whitespace-nowrap cursor-pointer"
                    type="button"
                    onClick={e.dp.toggleTime}
                  >
                    Add time
                  </button>
                </Fragment>
              )}
            </div>
            {!!e.dp.timeShow && (
              <Fragment>
                <div className="zt-scroll [height:292px] overflow-y-auto flex flex-col [gap:2px] relative" ref={timeRef} role="listbox" aria-label="Pick a time">
                  {(e.dp.times || []).map((n, a) => (
                    <Fragment key={a}>
                      <button
                        className="zt-opt [height:34px] shrink-0 flex items-center [padding:0_10px] [border:0] [border-radius:6px] font-sans [font-size:14px] [color:#111827] text-left cursor-pointer"
                        style={{
                          background: n.bg,
                          fontWeight: n.weight,
                        }}
                        type="button"
                        role="option"
                        aria-selected={!!n.sel}
                        onClick={n.pick}
                      >
                        {n.label}
                      </button>
                    </Fragment>
                  ))}
                </div>
              </Fragment>
            )}
            {!!e.dp.calShow && (
              <Fragment>
                <div className="flex flex-col [gap:6px]">
                  <div className="flex items-center [gap:4px] [padding:0_2px]">
                    <span className="grow [font-size:15px] font-semibold [color:#111827]">{e.dp.monthLabel}</span>
                    <button
                      className="zt-cell [height:28px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                      type="button"
                      onClick={e.dp.goToday}
                    >
                      Today
                    </button>
                    <button
                      className="zt-icon [width:28px] [height:28px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={e.dp.prevMonth}
                      aria-label="Previous month"
                    >
                      <IconChevronLeft />
                    </button>
                    <button
                      className="zt-icon [width:28px] [height:28px] [border:0] [border-radius:6px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={e.dp.nextMonth}
                      aria-label="Next month"
                    >
                      <IconChevronRight />
                    </button>
                  </div>
                  <div className="grid [grid-template-columns:repeat(7,_minmax(0,_1fr))] [gap:2px] [font-size:12px] font-medium [color:#9CA3AF] text-center">
                    <span>Mo</span>
                    <span>Tu</span>
                    <span>We</span>
                    <span>Th</span>
                    <span>Fr</span>
                    <span>Sa</span>
                    <span>Su</span>
                  </div>
                  <div onKeyDown={calKeys.onKeyDown} className="grid [grid-template-columns:repeat(7,_minmax(0,_1fr))] [gap:2px]">
                    {(e.dp.days || []).map((n, a) => (
                      <Fragment key={a}>
                        <button
                          className={["[height:34px] [border-radius:8px] font-sans [font-size:13px] cursor-pointer [padding:0]", n.cls].filter(Boolean).join(" ")}
                          style={{
                            border: n.border,
                            background: n.bg,
                            color: n.color,
                            fontWeight: n.weight,
                          }}
                          type="button"
                          {...calKeys.dayProps(n.iso)}
                          onClick={n.pick}
                          aria-label={n.aria}
                          aria-pressed={!!n.sel}
                        >
                          {n.label}
                        </button>
                      </Fragment>
                    ))}
                  </div>
                </div>
              </Fragment>
            )}
            {!!e.dp.showRepeat && (
              <Fragment>
                <div className="[height:1px] [background:#F3F4F6] [margin:2px_-10px]" />
                {!!e.dp.rpClosed && (
                  <Fragment>
                    <button
                      className="zt-opt [height:36px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:8px] [background:transparent] font-sans [font-size:13px] [color:#111827] text-left cursor-pointer"
                      type="button"
                      onClick={e.dp.rpToggle}
                    >
                      <IconRepeat2 stroke={e.dp.rpIconFg} />
                      <span className="grow font-medium">Repeat</span>
                      <span
                        className="[font-size:13px] whitespace-nowrap"
                        style={{
                          color: e.dp.rpValFg,
                        }}
                      >
                        {e.dp.rpLabel}
                      </span>
                      <IconChevronRight2 />
                    </button>
                  </Fragment>
                )}
                {!!e.dp.rpOpen && (
                  <Fragment>
                    <div className="flex flex-col [gap:10px] [padding:2px_2px_0]">
                      <div className="flex items-center justify-between">
                        <button
                          className="zt-cell [height:28px] flex items-center [gap:4px] [padding:0_6px] [margin-left:-6px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] font-semibold [color:#111827] cursor-pointer"
                          type="button"
                          onClick={e.dp.rpToggle}
                        >
                          <IconChevronLeft2 />
                          Repeat
                        </button>
                        {!!e.dp.rpHas && (
                          <Fragment>
                            <button
                              className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#B91C1C] cursor-pointer"
                              type="button"
                              onClick={e.dp.rpStop}
                            >
                              Stop repeating
                            </button>
                          </Fragment>
                        )}
                      </div>
                      <div className="relative">
                        <button
                          className="zt-btn w-full [height:38px] flex items-center justify-between [padding:0_12px] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:14px] [color:#111827] cursor-pointer"
                          style={{
                            border: "1px solid " + (e.dp.freqBorder ?? ""),
                          }}
                          type="button"
                          onClick={e.dp.ddFreq}
                          aria-haspopup="listbox"
                        >
                          {e.dp.freqLabel}
                          <IconChevronDown8 />
                        </button>
                        {!!e.dp.freqOpen && (
                          <Fragment>
                            <div
                              className="zt-popover absolute [left:0] [right:0] [top:42px] [z-index:5] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:10px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:4px] flex flex-col [gap:2px]"
                              ref={ddRef}
                              style={ddStyle}
                              role="listbox"
                            >
                              {(e.dp.freqOpts || []).map((n, a) => (
                                <Fragment key={n.id ?? a}>
                                  <button
                                    className="zt-opt [height:34px] flex items-center justify-between [padding:0_10px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] text-left cursor-pointer"
                                    type="button"
                                    role="option"
                                    aria-selected={n.onStr}
                                    onClick={n.pick}
                                  >
                                    {n.label}
                                    {!!n.on && (
                                      <Fragment>
                                        <IconCheck />
                                      </Fragment>
                                    )}
                                  </button>
                                </Fragment>
                              ))}
                            </div>
                          </Fragment>
                        )}
                      </div>
                      {!!e.dp.isCustom && (
                        <Fragment>
                          <div className="flex items-center [gap:6px] [font-size:13px] [color:#374151]">
                            {`Every
`}
                            <input
                              className="[width:48px] [height:32px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_6px] font-sans [font-size:13px] [color:#111827] outline-none text-center"
                              type="number"
                              min="1"
                              max="99"
                              aria-label="Repeat every"
                              value={e.dp.rd.every}
                              onChange={e.dp.rdSetEvery}
                            />
                            <span className="grow [height:32px] box-border grid [grid-template-columns:repeat(4,_1fr)] [gap:2px] [padding:2px] [border-radius:8px] [background:#F1F3F5]">
                              {(e.dp.rdUnits || []).map((n, a) => (
                                <Fragment key={n.id ?? a}>
                                  <button
                                    className="[border:0] [border-radius:6px] font-sans [font-size:11px] [color:#111827] cursor-pointer [padding:0]"
                                    style={{
                                      background: n.bg,
                                      boxShadow: n.shadow,
                                      fontWeight: n.weight,
                                    }}
                                    type="button"
                                    onClick={n.pick}
                                    aria-pressed={n.onStr}
                                  >
                                    {n.label}
                                  </button>
                                </Fragment>
                              ))}
                            </span>
                          </div>
                        </Fragment>
                      )}
                      <div className="relative">
                        <button
                          className="zt-btn w-full [height:38px] flex items-center justify-between [padding:0_12px] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:14px] [color:#111827] cursor-pointer"
                          style={{
                            border: "1px solid " + (e.dp.whenBorder ?? ""),
                          }}
                          type="button"
                          onClick={e.dp.ddWhen}
                          aria-haspopup="listbox"
                        >
                          {e.dp.whenLabel}
                          <IconChevronDown8 />
                        </button>
                        {!!e.dp.whenOpen && (
                          <Fragment>
                            <div
                              className="zt-popover absolute [left:0] [right:0] [top:42px] [z-index:5] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:10px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:4px] flex flex-col [gap:2px]"
                              ref={ddRef}
                              style={ddStyle}
                              role="listbox"
                            >
                              {(e.dp.whenOpts || []).map((n, a) => (
                                <Fragment key={n.id ?? a}>
                                  <button
                                    className="zt-opt [height:34px] flex items-center justify-between [padding:0_10px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] text-left cursor-pointer"
                                    type="button"
                                    role="option"
                                    aria-selected={n.onStr}
                                    onClick={n.pick}
                                  >
                                    {n.label}
                                    {!!n.on && (
                                      <Fragment>
                                        <IconCheck />
                                      </Fragment>
                                    )}
                                  </button>
                                </Fragment>
                              ))}
                            </div>
                          </Fragment>
                        )}
                      </div>
                      <label className="flex items-center [gap:10px] [min-height:28px] [font-size:14px] [color:#374151] cursor-pointer">
                        <input className="[width:16px] [height:16px] [margin:0] [accent-color:#0091FF]" type="checkbox" checked={e.dp.rdCopy} onChange={e.dp.rdToggleCopy} />
                        Create new task
                      </label>
                      <label className="flex items-center [gap:10px] [min-height:28px] [font-size:14px] [color:#374151] cursor-pointer">
                        <input className="[width:16px] [height:16px] [margin:0] [accent-color:#0091FF]" type="checkbox" checked={e.dp.rdNever} onChange={e.dp.rdToggleForever} />
                        Repeat forever
                      </label>
                      {!!e.dp.rdLimited && (
                        <Fragment>
                          <div className="flex items-center [gap:8px] [font-size:14px] [color:#374151]">
                            <div className="relative shrink-0">
                              <button
                                className="zt-btn [width:116px] [height:36px] flex items-center justify-between [padding:0_10px] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:14px] [color:#111827] cursor-pointer"
                                style={{
                                  border: "1px solid " + (e.dp.endBorder ?? ""),
                                }}
                                type="button"
                                onClick={e.dp.ddEnd}
                                aria-haspopup="listbox"
                              >
                                {e.dp.endLabel}
                                <IconChevronDown8 />
                              </button>
                              {!!e.dp.endOpen && (
                                <Fragment>
                                  <div
                                    className="zt-popover absolute [left:0] [bottom:40px] [z-index:5] [width:180px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:10px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:4px] flex flex-col [gap:2px]"
                                    role="listbox"
                                  >
                                    {(e.dp.endOpts || []).map((n, a) => (
                                      <Fragment key={n.id ?? a}>
                                        <button
                                          className="zt-opt [height:34px] flex items-center justify-between [padding:0_10px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] text-left cursor-pointer"
                                          type="button"
                                          role="option"
                                          aria-selected={n.onStr}
                                          onClick={n.pick}
                                        >
                                          {n.label}
                                          {!!n.on && (
                                            <Fragment>
                                              <IconCheck />
                                            </Fragment>
                                          )}
                                        </button>
                                      </Fragment>
                                    ))}
                                  </div>
                                </Fragment>
                              )}
                            </div>
                            {!!e.dp.rdCount && (
                              <Fragment>
                                <input
                                  className="[width:56px] [height:36px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_8px] font-sans [font-size:14px] [color:#111827] outline-none text-center"
                                  type="number"
                                  min="1"
                                  max="99"
                                  aria-label="Number of times"
                                  value={e.dp.rd.count}
                                  onChange={e.dp.rdSetCount}
                                />
                                times
                              </Fragment>
                            )}
                            {!!e.dp.rdDate && (
                              <Fragment>
                                <button
                                  className="zt-btn grow min-w-0 [height:36px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_8px] [background:#FFFFFF] font-sans [font-size:13px] [color:#111827] text-left cursor-pointer whitespace-nowrap overflow-hidden text-ellipsis"
                                  style={endCal ? { borderColor: "#0091FF" } : undefined}
                                  type="button"
                                  aria-label={"End date" + (e.dp.rd.endDate ? ": " + formatDate(e.dp.rd.endDate, e.dp.prefs, { style: "numeric" }) : "")}
                                  aria-expanded={endCal}
                                  onClick={() => setEndCal(!endCal)}
                                >
                                  {formatDate(e.dp.rd.endDate, e.dp.prefs, { style: "numeric" }) || "Pick a date"}
                                </button>
                              </Fragment>
                            )}
                          </div>
                          {!!e.dp.rdDate && endCal && (
                            <div className="[border:1px_solid_#E5E7EB] [border-radius:8px]">
                              <CalendarGrid
                                value={e.dp.rd.endDate}
                                today={e.dp.today}
                                min={e.dp.endMin}
                                prefs={e.dp.prefs}
                                onPick={(d) => {
                                  e.dp.rdSetEnd(d);
                                  setEndCal(false);
                                }}
                              />
                            </div>
                          )}
                        </Fragment>
                      )}
                      <div className="flex [justify-content:flex-end] [gap:8px] [padding-top:2px]">
                        <button
                          className="zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                          type="button"
                          onClick={e.dp.rpToggle}
                        >
                          Cancel
                        </button>
                        <button
                          className="[height:32px] [padding:0_14px] [border:0] [border-radius:8px] [background:#0070C9] [color:#FFFFFF] font-sans [font-size:13px] font-semibold cursor-pointer"
                          type="button"
                          onClick={e.dp.rdSave}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </Fragment>
                )}
              </Fragment>
            )}
            {/* The Repeat panel has its own Cancel / Save. */}
            <div className="flex justify-end pt-1" hidden={!!e.dp.rpOpen}>
              <button className="h-8 px-4 border-0 rounded-lg bg-[#0070C9] text-white font-sans text-[13px] font-semibold cursor-pointer hover:bg-[#0063B3]" type="button" onClick={e.dp.close}>
                Done
              </button>
            </div>
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}
