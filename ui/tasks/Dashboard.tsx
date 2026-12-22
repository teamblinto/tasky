"use client";

// Prototype components/Dashboard.jsx: the stat tiles, the Priority List
// (sortable rows, a drop zone for tasks dragged from My Tasks) and the My
// Tasks card with its status groups. Markup, class strings and copy verbatim.
import { Fragment } from "react";
import { SortableList } from "@/ui/SortableList";
import {
  IconCalendar,
  IconCalendar2,
  IconCaretDown,
  IconCheckCircle,
  IconClose,
  IconDragHandle,
  IconFilter,
  IconFlag,
  IconMoreHorizontal,
} from "@/ui/icons";
import type { DashboardVals } from "./dashTypes";

function Dashboard({ v: e }: { v: DashboardVals }) {
  return (
    <Fragment>
      {!!e.pgDash && (
        <Fragment>
          <main className="zt-page zt-page-dashboard grow min-h-0 box-border [padding:28px_32px] flex flex-col [gap:24px]">
            <div className="zt-dashboard-stats grid [grid-template-columns:repeat(4,_minmax(0,_1fr))] [gap:16px]">
              <div className="[height:64px] box-border [border:1px_solid_#E3F1FF] [border-radius:12px] [padding:0_20px] flex items-center [gap:10px] [background:#FFFFFF]">
                <span className="[font-size:26px] [line-height:30px] font-semibold [letter-spacing:-0.02em] [color:#111827]">
                  {e.stats.open}
                </span>
                <span className="[font-size:13px] font-medium [color:#6B7280]">Open tasks</span>
              </div>
              <div className="[height:64px] box-border [border:1px_solid_#FCEFD3] [border-radius:12px] [padding:0_20px] flex items-center [gap:10px] [background:#FFFFFF]">
                <span className="[font-size:26px] [line-height:30px] font-semibold [letter-spacing:-0.02em] [color:#111827]">
                  {e.stats.today}
                </span>
                <span className="[font-size:13px] font-medium [color:#6B7280]">Due today</span>
              </div>
              <div className="[height:64px] box-border [border:1px_solid_#FDE4E4] [border-radius:12px] [padding:0_20px] flex items-center [gap:10px] [background:#FFFFFF]">
                <span className="[font-size:26px] [line-height:30px] font-semibold [letter-spacing:-0.02em] [color:#111827]">
                  {e.stats.overdue}
                </span>
                <span className="[font-size:13px] font-medium [color:#6B7280]">Overdue</span>
              </div>
              <div className="[height:64px] box-border [border:1px_solid_#DCF7E5] [border-radius:12px] [padding:0_20px] flex items-center [gap:10px] [background:#FFFFFF]">
                <span className="[font-size:26px] [line-height:30px] font-semibold [letter-spacing:-0.02em] [color:#111827]">
                  {e.stats.done}
                </span>
                <span className="[font-size:13px] font-medium [color:#6B7280]">Done this week</span>
              </div>
            </div>
            <div className="zt-dashboard-columns [flex:0_1_auto] min-h-0 grid [grid-template-columns:minmax(0,_11fr)_minmax(0,_9fr)] [grid-template-rows:minmax(0,_1fr)] [gap:24px] items-start">
              <section
                className="min-w-0 relative [max-height:100%] box-border [border-radius:12px] flex flex-col overflow-hidden"
                style={{
                  border: "1px solid " + (e.zoneBorder ?? ""),
                }}
              >
                <div className="[height:56px] shrink-0 [padding:0_20px] flex items-center justify-between [border-bottom:1px_solid_#EEF0F3]">
                  <h2 className="[margin:0] [font-size:16px] font-semibold">Priority List</h2>
                  {!!e.zoneActive && (
                    <Fragment>
                      <span className="[font-size:12px] font-medium [color:#0060AD]">
                        Drop here to add
                      </span>
                    </Fragment>
                  )}
                </div>
                {/* Due Date fits "Tomorrow, 10:00 am"; longer ones end in "…"
                    (full date in the tooltip). */}
                <div className="zt-priority-heading [height:36px] shrink-0 [padding:0_12px_0_8px] grid [grid-template-columns:16px_24px_minmax(0,_1fr)_88px_156px_28px] [gap:12px] items-center [background:#FAFBFC] [border-bottom:1px_solid_#EEF0F3] [font-size:12px] font-medium [color:#6B7280]">
                  <span />
                  <span>#</span>
                  <span>Task</span>
                  <span>Priority</span>
                  <span>Due Date</span>
                  <span />
                </div>
                <SortableList
                  className="zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto flex flex-col"
                  onReorder={e.reorderPriorities}
                  onStart={e.closeMenus}
                  style={{
                    background: e.zoneBg,
                  }}
                  onDragOver={e.zoneOver}
                  onDrop={e.zoneDrop}
                >
                  {!e.priorityTasks.length && (
                    <div className="flex flex-col items-center justify-center gap-[4px] px-[24px] py-[40px] text-center">
                      <span className="text-[14px] font-semibold text-[#111827]">
                        Your Priority List is empty
                      </span>
                      <span className="text-[13px] text-[#6B7280]">
                        {e.guestNothing
                          ? "Tasks shared with you can be added here."
                          : "Drag tasks here from My Tasks."}
                      </span>
                    </div>
                  )}
                  {(e.priorityTasks || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <div
                        className="zt-row zt-prow [height:52px] shrink-0 box-border [padding:0_12px_0_8px] grid [grid-template-columns:16px_24px_minmax(0,_1fr)_88px_156px_28px] [gap:12px] items-center [border-bottom:1px_solid_#F3F4F6]"
                        data-sort-id={t.id}
                        style={{
                          boxShadow: t.dropLine,
                          opacity: t.opacity,
                          borderBottom:
                            n === e.priorityTasks.length - 1 ? "none" : "1px solid #F3F4F6",
                        }}
                        onDragOver={t.onDragOver}
                        onDrop={t.onDrop}
                      >
                        <button
                          className="zt-grip [height:28px] flex items-center justify-center [border:0] [padding:0] [background:transparent] [color:#9CA3AF] [cursor:grab]"
                          type="button"
                          data-sort-handle={true}
                          aria-label={"Drag to reorder " + t.name}
                          aria-keyshortcuts="ArrowUp ArrowDown"
                          onClick={e.stop}
                        >
                          <IconDragHandle />
                        </button>
                        <span className="[font-size:13px] font-medium [color:#6B7280]">
                          {t.num}
                        </span>
                        <span className="min-w-0 [justify-self:start] [max-width:calc(100%_-_32px)] flex items-center [gap:8px] whitespace-nowrap">
                          <button
                            className="zt-cell [width:24px] [height:24px] shrink-0 [margin-left:-5px] flex items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                            type="button"
                            onClick={t.openStatus}
                            aria-label={"Status: " + (t.statusLabel ?? "")}
                            data-tip={t.statusLabel}
                          >
                            <span
                              className="[width:14px] [height:14px] box-border [border-radius:50%]"
                              style={{
                                border: "2px solid " + (t.statusColor ?? ""),
                                background: t.statusFill,
                              }}
                            />
                          </button>
                          <button
                            className="zt-name min-w-0 [border:0] [background:transparent] [padding:0] font-sans [font-size:14px] font-medium [color:#111827] text-left overflow-hidden text-ellipsis cursor-pointer"
                            type="button"
                            data-nav-row={"prio-" + t.id}
                            onClick={t.openDetail}
                          >
                            {t.name}
                          </button>
                        </span>
                        <div className="relative">
                          <button
                            className="zt-cell [height:30px] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer"
                            type="button"
                            onClick={t.openPrio}
                            aria-haspopup="listbox"
                            aria-expanded={t.prioOpen}
                            aria-label="Change priority"
                          >
                            <IconFlag fill={t.prioColor} stroke={t.prioColor} />
                            {`
${t.priority ?? ""}
`}
                          </button>
                        </div>
                        <div className="relative">
                          <button
                            className="zt-cell [height:30px] min-w-0 [max-width:calc(100%_+_8px)] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                            style={{
                              color: t.dueColor,
                              fontWeight: t.dueWeight,
                            }}
                            type="button"
                            onClick={t.openDue}
                            aria-haspopup="dialog"
                            aria-label="Change due date"
                            data-tip={t.dueTip}
                          >
                            <IconCalendar />
                            <span className="min-w-0 overflow-hidden text-ellipsis">{t.due}</span>
                          </button>
                        </div>
                        <button
                          className="zt-icon [width:28px] [height:28px] [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
                          style={{
                            background: t.moreBg,
                            color: t.moreFg,
                          }}
                          type="button"
                          onClick={t.openMore}
                          aria-haspopup="menu"
                          aria-label="More options"
                          data-tip="More options"
                        >
                          <IconMoreHorizontal />
                        </button>
                      </div>
                    </Fragment>
                  ))}
                  {e.zoneActive && e.priorityTasks.length > 0 && (
                    <div
                      className="shrink-0 box-border h-6"
                      style={{
                        borderTop: e.zoneEndLine,
                      }}
                      aria-label="Drop task at end of Priority List"
                    />
                  )}
                </SortableList>
              </section>
              <section className="min-w-0 relative [max-height:100%] box-border [border:1px_solid_#EEF0F3] [border-radius:12px] flex flex-col overflow-hidden">
                <div className="[height:56px] shrink-0 [padding:0_20px] flex items-center justify-between [border-bottom:1px_solid_#EEF0F3]">
                  <h2 className="[margin:0] [font-size:16px] font-semibold">My Tasks</h2>
                  <div className="flex items-center [gap:4px]">
                    <div
                      className="[height:28px] box-border flex items-center [gap:0] [border-radius:6px] overflow-hidden"
                      style={{
                        border: e.fl.wrapBorder,
                        background: e.fl.wrapBg,
                      }}
                    >
                      <button
                        className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:5px] flex items-center justify-center cursor-pointer [padding:0]"
                        style={{
                          background: e.fl.bg,
                          color: e.fl.fg,
                        }}
                        type="button"
                        onClick={e.fl.openPanel}
                        aria-haspopup="dialog"
                        aria-label="Filter tasks"
                        data-tip="Filter"
                      >
                        <IconFilter />
                      </button>
                      {!!e.fl.active && (
                        <Fragment>
                          <button
                            className="zt-flx [width:24px] [height:26px] [border:0] [border-left:1px_solid_#CCE7FF] [border-radius:0] [background:transparent] [color:#6B9FCC] flex items-center justify-center cursor-pointer [padding:0]"
                            type="button"
                            onClick={e.fl.clear}
                            aria-label="Clear filters"
                            data-tip="Clear filters"
                          >
                            <IconClose />
                          </button>
                        </Fragment>
                      )}
                    </div>
                    <button
                      className="zt-icon [width:28px] [height:28px] [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
                      style={{
                        background: e.doneBg,
                        color: e.doneFg,
                      }}
                      type="button"
                      onClick={e.toggleDone}
                      aria-pressed={e.showDoneStr}
                      aria-label={e.doneLabel}
                      data-tip={e.doneLabel}
                    >
                      <IconCheckCircle />
                    </button>
                  </div>
                </div>
                <div className="zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto [padding:6px_12px_14px]">
                  {/* A guest nothing is shared with: no empty status groups. */}
                  {e.guestNothing && (
                    <div className="flex flex-col items-center justify-center gap-[4px] px-[24px] py-[40px] text-center">
                      <span className="text-[14px] font-semibold text-[#111827]">
                        Nothing has been shared with you yet
                      </span>
                      <span className="text-[13px] text-[#6B7280]">
                        Projects and tasks show here once someone shares them with you.
                      </span>
                    </div>
                  )}
                  {!e.guestNothing && !e.groups.length && (
                    <div className="px-[24px] py-[40px] text-center text-[13px] text-[#6B7280]">No tasks to show</div>
                  )}
                  {(e.guestNothing ? [] : e.groups || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <div
                        className="[padding:4px_0]"
                        style={{
                          borderBottom: t.border,
                        }}
                      >
                        <button
                          className="zt-group w-full [height:40px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:8px] [background:transparent] font-sans cursor-pointer text-left"
                          type="button"
                          onClick={t.toggle}
                          aria-expanded={t.expanded}
                        >
                          <IconCaretDown
                            style={{
                              transform: t.chev,
                            }}
                          />
                          <span
                            className="[height:24px] [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold flex items-center whitespace-nowrap"
                            style={{
                              background: t.bg,
                              color: t.fg,
                            }}
                          >
                            {t.label}
                          </span>
                          <span className="[font-size:13px] font-medium [color:#6B7280]">
                            {t.count}
                          </span>
                        </button>
                        {!!t.open && (
                          <Fragment>
                            <div className="flex flex-col [padding-bottom:4px]">
                              {(t.tasks || []).map((a, i) => (
                                <Fragment key={a.id ?? i}>
                                  <div
                                    className="zt-row zt-mrow relative [height:38px] box-border [padding:0_8px_0_34px] [border-radius:8px] grid [grid-template-columns:minmax(0,_1fr)_24px_144px] items-center [column-gap:24px] [row-gap:12px]"
                                    style={{
                                      opacity: a.opacity,
                                    }}
                                  >
                                    <span
                                      className="zt-grip absolute [left:10px] [top:5px] [width:18px] [height:28px] flex items-center justify-center [color:#9CA3AF] [cursor:grab]"
                                      draggable="true"
                                      onDragStart={a.onDragStart}
                                      onDragEnd={a.onDragEnd}
                                    >
                                      <IconDragHandle />
                                    </span>
                                    <span className="min-w-0 flex items-center [gap:8px]">
                                      <button
                                        className="zt-cell [width:24px] [height:24px] shrink-0 [margin-left:-5px] flex items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                                        type="button"
                                        onClick={a.openStatus}
                                        aria-label={"Status: " + (a.statusLabel ?? "")}
                                        data-tip={a.statusLabel}
                                      >
                                        <span
                                          className="[width:14px] [height:14px] box-border [border-radius:50%]"
                                          style={{
                                            border: "2px solid " + (a.statusColor ?? ""),
                                            background: a.statusFill,
                                          }}
                                        />
                                      </button>
                                      <button
                                        className="zt-name min-w-0 [border:0] [background:transparent] [padding:0] font-sans [font-size:14px] font-medium text-left whitespace-nowrap overflow-hidden text-ellipsis cursor-pointer"
                                        style={{
                                          color: a.nameColor,
                                        }}
                                        type="button"
                                        data-nav-row={"mine-" + a.id}
                                        onClick={a.openDetail}
                                      >
                                        {a.name}
                                      </button>
                                    </span>
                                    {a.hasPrio ? (
                                      <button
                                        className="zt-cell [width:24px] [height:24px] flex items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                                        type="button"
                                        onClick={a.openPrio}
                                        aria-haspopup="listbox"
                                        aria-expanded={a.prioOpen}
                                        aria-label={"Priority: " + (a.priority ?? "")}
                                        data-tip={a.priority}
                                      >
                                        <IconFlag fill={a.prioColor} stroke={a.prioColor} />
                                      </button>
                                    ) : (
                                      <span />
                                    )}
                                    <button
                                      className="zt-cell [justify-self:start] [height:28px] min-w-0 [max-width:calc(100%_+_8px)] flex items-center [gap:5px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] cursor-pointer whitespace-nowrap"
                                      style={{
                                        color: a.dueColor,
                                        fontWeight: a.dueWeight,
                                      }}
                                      type="button"
                                      onClick={a.openDue}
                                      aria-haspopup="dialog"
                                      aria-label="Change due date"
                                      data-tip={a.dueTip}
                                    >
                                      <IconCalendar2 />
                                      <span className="min-w-0 overflow-hidden text-ellipsis">{a.due}</span>
                                    </button>
                                  </div>
                                </Fragment>
                              ))}
                            </div>
                          </Fragment>
                        )}
                      </div>
                    </Fragment>
                  ))}
                </div>
              </section>
            </div>
          </main>
        </Fragment>
      )}
    </Fragment>
  );
}

export { Dashboard };
