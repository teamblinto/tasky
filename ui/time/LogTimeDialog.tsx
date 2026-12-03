"use client";

// Prototype components/views/LogTimeDialog.jsx: the Log time popover (from a
// task's Time log field, a Timesheet cell or the timer's Stop). Markup
// verbatim; the model is ui/time/timeValues.ts `tl`.
import { Fragment } from "react";
import type { DateFormatPrefs } from "@/lib/dateFormat";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { CalendarGrid, TimeList } from "@/ui/DateTimePickers";
import { DurationSuggest } from "@/ui/tasks/EstimateEditor";
import type { TimeVals } from "./timeValues";
import { BillableSwitch } from "./BillableSwitch";

type Props = { v: { tl: TimeVals["tl"]; datePrefs: DateFormatPrefs } };

export function LogTimeDialog({ v: e }: Props) {
  const tl = e.tl.open ? e.tl : null;
  const { ref: popRef, style: popStyle } = usePopoverPosition(tl ? tl.anchor : null, [!!tl, tl?.entriesOpen, tl?.calOpen, tl?.timeOpen, tl?.count, tl?.warnings.length].join(":"));
  return (
    <Fragment>
      {!!tl && (
        <Fragment>
          <div
            ref={popRef}
            className="zt-fluid-dialog zt-popover zt-scroll absolute [z-index:50] [width:360px] [max-height:600px] overflow-y-auto box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] flex flex-col font-sans"
            style={
              tl.anchor
                ? popStyle
                : {
                    left: tl.left,
                    top: tl.top,
                  }
            }
            role="dialog"
            aria-label="Log time"
            onClick={tl.bg}
          >
            <div className="[padding:14px_16px_10px] flex items-center justify-between [gap:8px]">
              <span className="[font-size:14px] font-semibold [color:#111827]">Log time</span>
              {/* Close (X), as in the time entry editor. */}
              <button
                type="button"
                aria-label="Close log time"
                data-tip="Close"
                onClick={tl.close}
                className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
            {!!tl.timerNote && (
              <p className="m-0 [padding:0_16px_10px] [font-size:12px] leading-5 [color:#6B7280]">
                {tl.timerNote}
              </p>
            )}
            <div className="[margin:0_12px] [border:1px_solid_#E5E7EB] [border-radius:10px] flex flex-col">
              <input
                className="[height:44px] box-border [border:0] [border-bottom:1px_solid_#F3F4F6] [border-radius:10px_10px_0_0] [padding:0_12px] font-sans [font-size:15px] [color:#111827] outline-none"
                aria-label="Time spent"
                value={tl.draft}
                onChange={tl.typeDraft}
                onKeyDown={tl.key}
                onFocus={tl.closePickers}
                autoFocus={true}
                placeholder="Working time (ex: 3h 20m)"
              />
              <DurationSuggest
                value={tl.draft}
                onPick={(s: string) => tl.typeDraft({ target: { value: s } })}
                className="[padding:8px_12px_0]"
              />
              {tl.durationError ? (
                <p role="alert" className="m-0 px-3 py-2 text-xs leading-5 text-[#DC2626]">
                  {tl.durationError}
                </p>
              ) : (
                <p className="m-0 px-3 py-2 text-xs leading-5 text-[#6B7280]">{tl.inclusiveTime}</p>
              )}
              <div className="[height:42px] flex items-center [gap:6px] [padding:0_8px_0_12px] [color:#6B7280]">
                <svg
                  className="shrink-0"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
                <button
                  className="zt-val [height:28px] flex items-center [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap"
                  style={{
                    background: tl.calBg,
                  }}
                  type="button"
                  onClick={tl.toggleCal}
                  aria-label={"Change date: " + (tl.dateLabel ?? "")}
                  aria-expanded={!!tl.calOpen}
                >
                  {tl.dateLabel}
                </button>
                <button
                  className="zt-val [height:28px] flex items-center [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap"
                  style={{
                    background: tl.timeBg,
                  }}
                  type="button"
                  onClick={tl.toggleTime}
                  aria-label={"Change time: " + (tl.timeLabel ?? "")}
                  aria-expanded={!!tl.timeOpen}
                >
                  {tl.timeLabel}
                </button>
              </div>
              {!!tl.warnings?.length && (
                <p role="status" className="m-0 [padding:0_12px_8px] text-xs leading-5 text-[#B45309]">
                  {tl.warnings.join(" ")}
                </p>
              )}
              {/* The app's shared pickers, as in the time entry editor. */}
              {!!tl.calOpen && (
                <div className="[border-top:1px_solid_#F3F4F6]">
                  <CalendarGrid
                    value={tl.date}
                                        prefs={e.datePrefs}
                    onPick={tl.pickDate}
                  />
                </div>
              )}
              {!!tl.timeOpen && (
                <div className="[border-top:1px_solid_#F3F4F6]">
                  <TimeList value={tl.time} prefs={e.datePrefs} onPick={tl.pickTime} />
                </div>
              )}
              <label className="[min-height:42px] flex [align-items:flex-start] [gap:10px] [padding:0_12px] [border-top:1px_solid_#F3F4F6] [color:#6B7280]">
                <svg
                  className="shrink-0 [margin-top:13px]"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M4 6h16M4 12h16M4 18h10" />
                </svg>
                {/* Multi-line, as in the entry editor: Enter saves, Shift+Enter adds a line. */}
                <textarea
                  rows={1}
                  className="zt-scroll grow min-w-0 [border:0] [padding:11px_0] [field-sizing:content] [max-height:120px] [resize:none] font-sans [font-size:13px] [line-height:20px] [color:#111827] [background:transparent] outline-none"
                  aria-label="Notes"
                  value={tl.note}
                  onChange={tl.setNote}
                  onKeyDown={tl.key}
                  onFocus={tl.closePickers}
                  placeholder="Notes"
                />
              </label>
              <div className="[padding:8px_10px] [border-top:1px_solid_#F3F4F6] flex items-center [gap:8px]">
                <span className="grow flex items-center [padding-left:2px]">
                  <BillableSwitch on={tl.billable} onToggle={tl.toggleBillable} />
                </span>
                <button
                  className="zt-btn [height:30px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer whitespace-nowrap"
                  type="button"
                  onClick={tl.close}
                >
                  {tl.cancelLabel || "Cancel"}
                </button>
                <button
                  className="[height:30px] [padding:0_16px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold"
                  style={{
                    background: tl.saveBg,
                    cursor: tl.saveCursor,
                  }}
                  type="button"
                  onClick={tl.save}
                >
                  Save
                </button>
              </div>
            </div>
            {!!tl.people?.length && (
              <div className="[margin-top:12px] [border-top:1px_solid_#EEF0F3] [padding:10px_16px_4px]">
                <div className="[font-size:12px] [color:#6B7280] [margin-bottom:6px]">Logged by person</div>
                {tl.people.map((p) => (
                  <div key={p.uid} className="flex items-center [gap:8px] [height:30px] [font-size:13px]">
                    <span
                      className="[width:20px] [height:20px] shrink-0 [border-radius:50%] flex items-center justify-center [font-size:9px] font-semibold"
                      style={{
                        background: p.photo ? `url(${p.photo}) center / cover no-repeat` : "#E6F4FF",
                        color: p.photo ? "transparent" : "#0060AD",
                      }}
                      aria-hidden="true"
                    >
                      {p.ini}
                    </span>
                    <span className="grow min-w-0 truncate [color:#111827]">
                      {p.name}
                      {p.role && <span className="[margin-left:6px] [font-size:12px] [color:#9CA3AF]">{p.role}</span>}
                    </span>
                    <span
                      className="shrink-0 tabular-nums font-semibold"
                      style={{ color: p.over ? "#B91C1C" : "#111827" }}
                    >
                      {p.logged}
                      {p.estimate && <span className="font-normal [color:#9CA3AF]"> / {p.estimate}</span>}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="[margin-top:12px] [border-top:1px_solid_#EEF0F3]">
              <button
                className="zt-group w-full [height:44px] flex items-center [gap:8px] [padding:0_16px] [border:0] [background:transparent] font-sans cursor-pointer text-left"
                type="button"
                onClick={tl.toggleEntries}
                aria-expanded={tl.entriesStr}
              >
                <svg
                  className="[transition:transform_0.15s_ease]"
                  style={{
                    transform: tl.entriesChev,
                  }}
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="#6B7280"
                  stroke="#6B7280"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M7 10l5 5 5-5z" />
                </svg>
                <span className="grow [font-size:13px] font-semibold [color:#374151]">
                  Time entries{" "}
                  <span className="font-medium [color:#9CA3AF]">
                    {"(" + (tl.count ?? "") + ")"}
                  </span>
                </span>
                <span className="[font-size:13px] font-bold [color:#111827]">{tl.total}</span>
              </button>
              {!!tl.entriesOpen && (
                <Fragment>
                  <div
                    className="zt-scroll max-h-[200px] overflow-y-auto overscroll-contain [padding:0_12px_12px] flex flex-col [gap:6px]"
                    role="region"
                    aria-label="Saved time entries"
                    tabIndex={0}
                  >
                    {tl.entries.map((n, a) => (
                      <Fragment key={n.id ?? a}>
                        <div className="shrink-0 flex items-center [gap:4px] [padding:0_6px_0_0] [border:1px_solid_#EEF0F3] [border-radius:8px]">
                          <button
                            type="button"
                            onClick={n.edit}
                            disabled={!n.canEdit}
                            aria-label={
                              "Edit time entry: " +
                              n.when +
                              ", " +
                              n.amount +
                              (n.billable ? ", billable" : "") +
                              (n.whoName ? ", logged by " + n.whoName : "")
                            }
                            className="zt-opt min-w-0 grow flex items-center gap-[10px] rounded-lg border-0 bg-transparent px-[10px] py-2 text-left font-sans cursor-pointer disabled:cursor-default"
                          >
                            {!!n.whoName && (
                              <span
                                className="[width:20px] [height:20px] shrink-0 [border-radius:50%] flex items-center justify-center [font-size:9px] font-semibold"
                                style={{
                                  background: n.whoPhoto ? `url(${n.whoPhoto}) center / cover no-repeat` : "#E6F4FF",
                                  color: n.whoPhoto ? "transparent" : "#0060AD",
                                }}
                                data-tip={"Logged by " + n.whoName}
                              >
                                {n.whoIni}
                              </span>
                            )}
                            <span className="grow min-w-0 flex flex-col [gap:2px]">
                              <span className="[font-size:13px] [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">
                                {n.when}
                              </span>
                              {!!n.hasNote && (
                                <Fragment>
                                  <span className="[max-width:190px] [font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">
                                    {n.note}
                                  </span>
                                </Fragment>
                              )}
                            </span>
                            {!!n.billable && (
                              <span
                                className="shrink-0 [font-size:12px] font-semibold [color:#9CA3AF]"
                                data-tip="Billable"
                                aria-hidden="true"
                              >
                                $
                              </span>
                            )}
                            <span
                              className="shrink-0 [font-size:13px] font-semibold [color:#111827] whitespace-nowrap"
                              data-tip={n.tip || undefined}
                            >
                              {n.amount}
                            </span>
                          </button>
                          <button
                            className="zt-del [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] flex items-center justify-center cursor-pointer [padding:0] disabled:opacity-40 disabled:cursor-default"
                            type="button"
                            onClick={n.remove}
                            disabled={!n.canDelete}
                            aria-label="Delete entry"
                            data-tip="Delete entry"
                          >
                            <svg
                              width="15"
                              height="15"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M4 7h16" />
                              <path d="M10 11v6M14 11v6" />
                              <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
                              <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
                            </svg>
                          </button>
                        </div>
                      </Fragment>
                    ))}
                    {!!tl.noEntries && (
                      <Fragment>
                        <span className="[padding:4px] [font-size:13px] [color:#9CA3AF]">
                          No time logged yet.
                        </span>
                      </Fragment>
                    )}
                  </div>
                </Fragment>
              )}
            </div>
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}
