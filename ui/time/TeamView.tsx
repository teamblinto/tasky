"use client";

// Prototype components/views/TeamView.jsx (feature-inventory B2 §3). Markup
// verbatim; the data and handlers are ui/time/teamValues.ts. Render it when
// `tp.show` (owners and managers on /team or /team/{id}).
import { Fragment, type CSSProperties, type KeyboardEvent } from "react";
import type { CmpCellData } from "@/lib/selectors/team";
import { InfoTip } from "@/ui/InfoTip";
import type { TeamVals } from "./teamValues";
import { TimeReport } from "./TimeReport";
import { useScrollToToday } from "./useScrollToToday";

/** lib/keyboard.js activateOnKey: Enter or Space on the element itself. */
const activateOnKey = (handler: () => void) => (event: KeyboardEvent) => {
  if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
    event.preventDefault();
    handler();
  }
};

/**
 * Logged vs Estimate cell: "logged / estimate", or "—".
 * A person's row is the day's summary: bold numbers with a bar (blue up to
 * the estimate, red over it, amber when nothing was estimated).
 * `small` = a task row under the person: lighter numbers, no bar, so the
 * person's totals stand out from the task details.
 */
function CmpCell({ cell: a, small }: { cell: CmpCellData; small?: boolean }) {
  const plain = a.fg === "#111827";
  return (
    <span className="flex flex-col justify-center [gap:5px] [padding:0_12px] [border-left:1px_solid_#F3F4F6]" data-tip={a.title}>
      {a.none ? (
        <span className="text-center" style={{ fontSize: small ? 12 : 13, color: small ? "#D9DDE3" : "#C4C9D0" }}>
          —
        </span>
      ) : small ? (
        <span className="whitespace-nowrap text-center [font-size:12px] font-normal" style={{ color: plain ? "#4B5563" : a.fg }}>
          {a.logged}
          <span className="[font-size:11px] [color:#9CA3AF]">{a.est}</span>
        </span>
      ) : (
        <Fragment>
          <span className="whitespace-nowrap text-center [font-size:14px] font-bold" style={{ color: a.fg }}>
            {a.logged}
            <span className="[font-size:12px] font-normal [color:#9CA3AF]">{a.est}</span>
          </span>
          <span className="[height:4px] [border-radius:2px] [background:#EEF0F3] overflow-hidden flex">
            <span className="h-full [background:#66B8FF]" style={{ width: a.okW }} />
            <span className="h-full" style={{ width: a.overW, background: a.overBg }} />
          </span>
        </Fragment>
      )}
    </span>
  );
}

const chevron = (d: string) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

const flag = (color: string) => (
  <svg className="shrink-0" width="13" height="13" viewBox="0 0 24 24" fill={color} stroke={color} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 21V4h11l-2 4 2 4H5" />
  </svg>
);

/** A team's photo, or its letter. The name is beside it, so the picture has no text of its own. */
function TeamFace({ photo, ini }: { photo: string; ini: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a stored file, as the avatars
  return photo ? <img className="w-full h-full object-cover" src={photo} alt="" /> : ini;
}

export function TeamView({ tp }: { tp: TeamVals }) {
  const detail = tp.show && tp.isDetail ? tp : null;
  const cmpDays = (detail?.cmp?.days || []).length;
  const weekScroll = useScrollToToday([tp.show, !!detail?.isCmp, detail?.rangeLabel ?? "", (detail?.days || []).length, cmpDays].join("|"));
  const weekDays = { "--zt-days": (detail?.days || []).length } as CSSProperties;
  // Logged vs Estimate: wider day cells, no Total column.
  const cmpWeekDays = { "--zt-days": cmpDays, "--zt-day-w": "96px", "--zt-week-total": "0px" } as CSSProperties;
  if (!tp.show) return null;
  return (
    <main className="zt-page zt-page-team grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]">
      {tp.isList && (
        <Fragment>
          <div className="flex [align-items:baseline] [gap:10px]">
            <h1 className="[margin:0] [font-size:20px] font-semibold [letter-spacing:-0.01em] [color:#111827]">Teams</h1>
            <span className="[font-size:13px] [color:#6B7280]">{tp.teamCount}</span>
            <InfoTip className="[align-self:center]" text="Pick a team to see its people’s priorities, workload and timesheet." />
          </div>
          <div className="zt-team-cards zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto grid [grid-template-columns:repeat(auto-fill,_minmax(300px,_1fr))] [gap:16px] [align-content:start] [padding:2px_2px_4px]">
            {tp.teams.map((t) => (
              <button
                key={t.id}
                className="zt-tcard box-border flex flex-col [gap:16px] [padding:18px] [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF] font-sans text-left cursor-pointer"
                type="button"
                onClick={t.open}
              >
                <span className="flex items-center [gap:12px]">
                  <span
                    className="[width:40px] [height:40px] shrink-0 [border-radius:10px] overflow-hidden [font-size:17px] font-bold flex items-center justify-center"
                    style={{ background: t.icBg, color: t.icFg }}
                  >
                    <TeamFace photo={t.photo} ini={t.ini} />
                  </span>
                  <span className="min-w-0 flex flex-col [gap:2px]">
                    <span className="flex items-center [gap:8px]">
                      <span className="[font-size:15px] font-semibold [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                      {t.isDefault && (
                        <span className="shrink-0 [height:20px] flex items-center [padding:0_6px] [border-radius:5px] [background:#F1F3F5] [font-size:11px] font-semibold [color:#4B5563]">
                          Default
                        </span>
                      )}
                    </span>
                    <span className="[font-size:13px] [color:#6B7280]">{t.count}</span>
                  </span>
                </span>
                <span className="flex items-center [padding-left:6px] [min-height:28px]">
                  {t.stack.map((a, i) => (
                    <span
                      key={i}
                      className="[width:28px] [height:28px] [margin-left:-6px] box-border [border:2px_solid_#FFFFFF] [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center"
                      style={{ background: a.avBg, color: a.avFg }}
                      data-tip={a.name}
                    >
                      {a.ini}
                    </span>
                  ))}
                  {t.hasMore && (
                    <span className="[height:28px] [margin-left:-6px] box-border [padding:0_8px] [border:2px_solid_#FFFFFF] [border-radius:14px] [background:#F1F3F5] [font-size:11px] font-semibold [color:#4B5563] flex items-center">
                      {t.more}
                    </span>
                  )}
                  {t.empty && <span className="[margin-left:-6px] [font-size:13px] [color:#9CA3AF]">No one in this team yet</span>}
                </span>
              </button>
            ))}
          </div>
        </Fragment>
      )}
      {detail && (
        <Fragment>
          <div className="flex flex-col [gap:4px] [border-bottom:1px_solid_#E5E7EB]">
            {detail.hasMultipleTeams && (
              <button
                className="zt-cell [align-self:flex-start] [height:28px] flex items-center [gap:4px] [padding:0_8px_0_4px] [margin:-6px_0_6px_-4px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#6B7280] cursor-pointer"
                type="button"
                onClick={detail.back}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m15 18-6-6 6-6" />
                </svg>
                All teams
              </button>
            )}
            <div className="flex items-center [gap:12px]">
              <span
                className="[width:36px] [height:36px] shrink-0 [border-radius:9px] overflow-hidden [font-size:16px] font-bold flex items-center justify-center"
                style={{ background: detail.icBg, color: detail.icFg }}
              >
                <TeamFace photo={detail.photo} ini={detail.ini} />
              </span>
              <span className="flex flex-col [gap:1px]">
                <h1 className="[margin:0] [font-size:20px] font-semibold [letter-spacing:-0.01em] [color:#111827]">{detail.name}</h1>
                <span className="[font-size:13px] [color:#6B7280]">{detail.countLabel}</span>
              </span>
            </div>
            <div className="zt-team-tabs flex [gap:24px] [margin-top:8px]" role="tablist" aria-label="Team views">
              {detail.tabs.map((t) => (
                <button
                  key={t.id}
                  className="zt-tab [height:40px] box-border flex items-center [padding:2px_2px_0] [margin-bottom:-1px] [border:0] [background:transparent] font-sans [font-size:14px] cursor-pointer whitespace-nowrap"
                  style={{ borderBottom: "2px solid " + t.line, fontWeight: t.weight, color: t.fg }}
                  type="button"
                  role="tab"
                  onClick={t.pick}
                  aria-selected={t.onStr}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          {detail.isPrio && (
            <div className="zt-team-cards zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto grid [grid-template-columns:repeat(auto-fill,_minmax(320px,_1fr))] [grid-auto-rows:380px] [gap:16px] [align-content:start] [padding-bottom:4px]">
              {detail.prio.map((t) => (
                <section key={t.key} className="[height:380px] box-border [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF] overflow-hidden flex flex-col">
                  <div className="shrink-0 flex items-center [gap:10px] [padding:14px_16px] [border-bottom:1px_solid_#F3F4F6]">
                    <span
                      className="[width:32px] [height:32px] shrink-0 [border-radius:50%] [font-size:12px] font-bold flex items-center justify-center"
                      style={{ background: t.avBg, color: t.avFg }}
                    >
                      {t.ini}
                    </span>
                    <span className="grow min-w-0 flex flex-col [gap:1px]">
                      <span className="[font-size:14px] font-semibold [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                      <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{t.title}</span>
                    </span>
                    <span className="shrink-0 [font-size:12px] [color:#6B7280]">{t.count}</span>
                  </div>
                  <div className="zt-scroll [flex:1_1_auto] min-h-0 overflow-y-auto flex flex-col">
                    {t.items.map((a) => (
                      <button
                        key={a.id}
                        className="zt-row w-full [height:44px] shrink-0 box-border grid [grid-template-columns:20px_minmax(0,_1fr)_auto_auto] items-center [gap:10px] [padding:0_16px] border-0 border-b border-solid border-[#F3F4F6] [background:transparent] font-sans text-left cursor-pointer"
                        type="button"
                        onClick={a.open}
                      >
                        <span className="[font-size:12px] [color:#9CA3AF]">{a.n}</span>
                        <span className="min-w-0 [font-size:13px] [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{a.name}</span>
                        <span className="flex" data-tip={a.priority}>
                          {flag(a.prioColor)}
                        </span>
                        <span className="[min-width:64px] [text-align:right] [font-size:12px] whitespace-nowrap" style={{ color: a.dueFg, fontWeight: a.dueW }}>
                          {a.due}
                        </span>
                      </button>
                    ))}
                    {t.empty && <span className="[padding:20px_16px] [font-size:13px] [color:#9CA3AF]">No tasks in the Priority List.</span>}
                  </div>
                </section>
              ))}
            </div>
          )}
          {detail.isGrid && (
            <Fragment>
              <div className="zt-week-toolbar flex flex-wrap items-center justify-between [gap:16px]">
                <div className="zt-week-controls flex items-center [gap:4px]">
                  <button
                    className="zt-icon [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                    type="button"
                    onClick={() => detail.prev()}
                    aria-label="Previous week"
                    data-tip="Previous week"
                  >
                    {chevron("m15 18-6-6 6-6")}
                  </button>
                  <button
                    className="zt-icon [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                    type="button"
                    onClick={() => detail.next()}
                    aria-label="Next week"
                    data-tip="Next week"
                  >
                    {chevron("m9 18 6-6-6-6")}
                  </button>
                  <button
                    className="zt-cell [height:36px] flex items-center [gap:6px] [padding:0_10px] [margin-left:4px] [border:0] [border-radius:8px] font-sans [font-size:18px] font-semibold [letter-spacing:-0.01em] [color:#111827] cursor-pointer whitespace-nowrap"
                    style={{ background: detail.wkBtnBg }}
                    type="button"
                    onClick={detail.openWeekPick}
                    aria-haspopup="dialog"
                  >
                    {detail.rangeLabel}
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </button>
                  {detail.notThisWeek && (
                    <button
                      className="zt-btn [height:32px] [margin-left:8px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                      type="button"
                      onClick={() => detail.thisWeek()}
                    >
                      This week
                    </button>
                  )}
                </div>
                <button
                  className="flex items-center [gap:8px] [padding:0] [border:0] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
                  type="button"
                  onClick={() => detail.toggleWeekends()}
                  role="switch"
                  aria-checked={detail.hideWkStr}
                  data-tip="Days off in your work schedule"
                >
                  <span className="[width:34px] [height:20px] box-border [border-radius:10px] [padding:2px] flex" style={{ background: detail.swBg, justifyContent: detail.swJustify }}>
                    <span className="[width:16px] [height:16px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)]" />
                  </span>
                  Hide weekends
                </button>
              </div>
              {detail.isCmp && detail.cmp && (
                <section className="[flex:0_1_auto] min-h-0 box-border [border:1px_solid_#E5E7EB] [border-radius:12px] flex flex-col overflow-hidden [background:#FFFFFF]">
                  <div ref={weekScroll} className="zt-week-scroll zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto" style={{ "--zt-week-min": detail.cmpMinW } as CSSProperties}>
                    <div
                      className="zt-week-grid zt-week-head [position:sticky] [top:0] [z-index:2] grid [background:#FFFFFF] [border-bottom:1px_solid_#E5E7EB]"
                      style={{ gridTemplateColumns: detail.cmpCols, ...cmpWeekDays }}
                    >
                      <span className="flex items-center [gap:4px] [padding:0_20px] [font-size:13px] font-medium [color:#374151]">
                        {detail.peopleHead}
                        <InfoTip text={detail.note} />
                      </span>
                      {/* Just the day names; each person's numbers are in their row. */}
                      {detail.cmp.days.map((t, n) => (
                        <span
                          key={n}
                          data-today={t.today || undefined}
                          className="box-border flex items-center [min-height:48px] [padding:10px_12px] [border-left:1px_solid_#F3F4F6]"
                          style={{ borderTop: "3px solid " + t.topBorder }}
                        >
                          <span className="[font-size:12px] whitespace-nowrap" style={{ color: t.labelFg, fontWeight: t.labelWeight }}>
                            {t.label}
                          </span>
                        </span>
                      ))}
                    </div>
                    {!detail.cmp.empty &&
                      detail.cmp.rows.map((t) => (
                        <Fragment key={t.key}>
                          {/* Person: totals per day; click to show their tasks. */}
                          <div
                            className="zt-row zt-week-grid [min-height:56px] grid [border-bottom:1px_solid_#F3F4F6]"
                            style={{ gridTemplateColumns: detail.cmpCols, ...cmpWeekDays, cursor: t.hasTasks ? "pointer" : "default" }}
                            role={t.hasTasks ? "button" : undefined}
                            tabIndex={t.hasTasks ? 0 : undefined}
                            aria-expanded={t.hasTasks ? t.expandedStr : undefined}
                            aria-label={t.hasTasks ? (t.expanded ? "Hide " : "Show ") + t.name + "'s tasks" : undefined}
                            onClick={t.hasTasks ? () => t.open() : undefined}
                            onKeyDown={t.hasTasks ? activateOnKey(() => t.open()) : undefined}
                          >
                            <span className="min-w-0 flex items-center [gap:8px] [padding:0_16px_0_12px]">
                              <svg
                                className="shrink-0 [transition:transform_.15s]"
                                style={{ transform: t.chev, visibility: t.hasTasks ? "visible" : "hidden" }}
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="#6B7280"
                                aria-hidden="true"
                              >
                                <path d="M10 7l5 5-5 5z" />
                              </svg>
                              <span
                                className="[width:30px] [height:30px] shrink-0 [border-radius:50%] [font-size:11px] font-bold flex items-center justify-center"
                                style={{ background: t.avBg, color: t.avFg }}
                              >
                                {t.ini}
                              </span>
                              <span className="min-w-0 flex flex-col [gap:1px]">
                                <span className="[font-size:14px] font-semibold [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                                {!!t.title && <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{t.title}</span>}
                              </span>
                            </span>
                            {t.cells.map((a, i) => (
                              <CmpCell key={i} cell={a} />
                            ))}
                          </div>
                          {/* Their tasks: logged / estimate per day for each task. */}
                          {t.expanded &&
                            t.tasks.map((k) => (
                              <div
                                key={k.id}
                                className="zt-row zt-week-grid zt-week-sub [min-height:44px] grid [border-bottom:1px_solid_#F3F4F6] [background:#FAFBFC]"
                                style={{ gridTemplateColumns: detail.cmpCols, ...cmpWeekDays }}
                              >
                                <button
                                  type="button"
                                  className="min-w-0 flex items-center [gap:10px] [padding:0_16px_0_60px] [border:0] [background:transparent] text-left font-sans cursor-pointer"
                                  onClick={() => k.open()}
                                  aria-label={"Open " + k.name}
                                >
                                  <span
                                    className="[width:12px] [height:12px] shrink-0 box-border [border-radius:50%]"
                                    style={{ border: "2px solid " + k.statusColor, background: k.statusFill }}
                                    data-tip={k.statusLabel}
                                  />
                                  <span className="min-w-0 flex flex-col [gap:1px]">
                                    <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{k.name}</span>
                                    <span className="[font-size:11px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{k.project}</span>
                                  </span>
                                </button>
                                {k.cells.map((a, i) => (
                                  <CmpCell key={i} cell={a} small />
                                ))}
                              </div>
                            ))}
                        </Fragment>
                      ))}
                    {detail.cmp.empty && (
                      <div className="[padding:20px] [font-size:13px] [color:#9CA3AF]">{detail.noPeople ? "No one in this team yet." : "No estimates or logged time in this week."}</div>
                    )}
                  </div>
                </section>
              )}
              {!detail.isCmp && (
                <section className="[flex:0_1_auto] min-h-0 box-border [border:1px_solid_#E5E7EB] [border-radius:12px] flex flex-col overflow-hidden [background:#FFFFFF]">
                  <div ref={weekScroll} className="zt-week-scroll zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto" style={{ "--zt-week-min": detail.minW } as CSSProperties}>
                    <div
                      className="zt-week-grid zt-week-head [position:sticky] [top:0] [z-index:2] [height:44px] grid [background:#FFFFFF] [border-bottom:1px_solid_#E5E7EB]"
                      style={{ gridTemplateColumns: detail.cols, ...weekDays }}
                    >
                      <span className="flex items-center [gap:4px] [padding:0_20px] [font-size:13px] font-medium [color:#374151]">
                        {detail.peopleHead}
                        <InfoTip text={detail.note} />
                      </span>
                      {detail.days.map((t, n) => (
                        <span
                          key={n}
                          data-today={t.today || undefined}
                          className="flex items-center justify-center [border-left:1px_solid_#F3F4F6] [font-size:13px] whitespace-nowrap"
                          style={{ fontWeight: t.w, color: t.fg }}
                        >
                          {t.label}
                        </span>
                      ))}
                      <span className="flex items-center justify-center [border-left:1px_solid_#E5E7EB] [font-size:13px] font-medium [color:#374151]">Total</span>
                    </div>
                    {detail.rows.map((t) => (
                      <div key={t.key} className="zt-week-group [border-bottom:1px_solid_#F3F4F6]">
                        <div
                          className="zt-row zt-week-grid [min-height:56px] grid cursor-pointer"
                          style={{ gridTemplateColumns: detail.cols, ...weekDays }}
                          role="button"
                          tabIndex={0}
                          onClick={() => t.toggle()}
                          onKeyDown={activateOnKey(() => t.toggle())}
                          aria-expanded={t.openStr}
                        >
                          <span className="min-w-0 flex items-center [gap:10px] [padding:0_16px_0_12px]">
                            <svg
                              className="shrink-0 [transition:transform_0.15s_ease]"
                              style={{ transform: "rotate(" + t.chev + ")" }}
                              width="16"
                              height="16"
                              viewBox="0 0 24 24"
                              fill="#6B7280"
                              aria-hidden="true"
                            >
                              <path d="M10 7l5 5-5 5z" />
                            </svg>
                            <span
                              className="[width:30px] [height:30px] shrink-0 [border-radius:50%] [font-size:11px] font-bold flex items-center justify-center"
                              style={{ background: t.avBg, color: t.avFg }}
                            >
                              {t.ini}
                            </span>
                            <span className="min-w-0 flex flex-col [gap:1px]">
                              <span className="[font-size:14px] font-semibold [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                              <span className="[font-size:12px] [color:#6B7280]" data-tip={t.capTip || undefined}>
                                {t.capText}
                              </span>
                            </span>
                          </span>
                          {t.cells.map((a, i) => (
                            <span key={i} className="flex items-center [padding:0_6px] [border-left:1px_solid_#F3F4F6]">
                              <span className="relative w-full [height:36px] [border-radius:6px] overflow-hidden" style={{ background: a.boxBg }} data-tip={a.title}>
                                <span className="absolute [left:0] [right:0] [bottom:0] [background:#CFE6FF]" style={{ height: a.okH }} />
                                <span className="absolute [left:0] [right:0] [top:0] [background:#FCC8C8]" style={{ height: a.overH }} />
                                <span className="relative h-full flex items-center justify-center [font-size:13px]" style={{ fontWeight: a.weight, color: a.fg }}>
                                  {a.label}
                                </span>
                              </span>
                            </span>
                          ))}
                          <span className="flex items-center [padding:0_8px] [border-left:1px_solid_#E5E7EB]">
                            <span className="relative w-full [height:36px] [border-radius:6px] overflow-hidden [background:#F3F4F6]">
                              <span className="absolute [left:0] [right:0] [bottom:0] [background:#CFE6FF]" style={{ height: t.total.okH }} />
                              <span className="absolute [left:0] [right:0] [top:0] [background:#FCC8C8]" style={{ height: t.total.overH }} />
                              <span className="relative h-full flex items-center justify-center [font-size:13px] font-semibold" style={{ color: t.total.fg }}>
                                {t.total.label}
                              </span>
                            </span>
                          </span>
                        </div>
                        {t.open && (
                          <div className="[background:#FAFBFC] [border-top:1px_solid_#F3F4F6]">
                            {t.tasks.map((a) => (
                              <div
                                key={a.id}
                                className="zt-row zt-week-grid zt-week-sub [min-height:48px] grid [border-bottom:1px_solid_#F3F4F6] cursor-pointer"
                                style={{ gridTemplateColumns: detail.cols, ...weekDays }}
                                role="button"
                                tabIndex={0}
                                onClick={() => a.open()}
                                onKeyDown={activateOnKey(() => a.open())}
                              >
                                <span className="min-w-0 flex items-center [gap:8px] [padding:0_16px_0_66px]">
                                  {flag(a.prioColor)}
                                  <span className="min-w-0 flex flex-col [gap:1px]">
                                    <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{a.name}</span>
                                    <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{a.project}</span>
                                  </span>
                                </span>
                                {a.cells.map((r, l) => (
                                  <span key={l} className="flex items-center justify-center [border-left:1px_solid_#F3F4F6] [font-size:13px]" style={{ fontWeight: r.weight, color: r.fg }}>
                                    {r.label}
                                  </span>
                                ))}
                                <span className="flex items-center justify-center [border-left:1px_solid_#E5E7EB] [font-size:13px] font-semibold [color:#111827]">{a.total}</span>
                              </div>
                            ))}
                            {t.noTasks && <div className="[padding:14px_16px_14px_66px] [font-size:13px] [color:#6B7280]">{t.emptyText}</div>}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </Fragment>
          )}
          {detail.isReport && detail.report && <TimeReport r={detail.report} team />}
        </Fragment>
      )}
    </main>
  );
}
