"use client";

// Prototype components/views/TaskDetailView.jsx: the task panel (inline on
// My Tasks, Managed by Me and project pages; a modal elsewhere) with its
// fields, Blocked reason, description, subtasks, links, attachments and the
// Activity feed with comments. Markup, class strings, copy, data-* and ARIA
// verbatim (inline SVGs as in the prototype). Values: ui/tasks/detailValues.ts.
import { Fragment, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Editor } from "@/ui/editor/Editor";
import { CollabEditor } from "@/ui/editor/CollabEditor";
import { useCollabNotice } from "@/ui/editor/collab";
import { RichText } from "@/ui/RichText";
import { useCompactDates } from "@/ui/hooks/useCompactDates";
import { ChangeBox } from "@/ui/runs/ChangeBox";
import { RunPanel } from "@/ui/runs/RunPanel";
import { CommentFiles, ComposerAttachButton, ComposerFiles } from "./CommentAttachments";
import { ReplyBar, ReplyButton, ReplyQuote } from "./CommentReply";
import { EstimateEditor } from "./EstimateEditor";
import { TaskAttachments } from "./TaskAttachments";
import { TaskPlanningFields } from "./TaskPlanningFields";
import { TaskTimerControls } from "./TimerControls";
import { shortCrumb, type CfVals, type DetailDeps, type DtVals } from "./detailValues";
import type { DateFormatPrefs } from "@/lib/dateFormat";
import type { TimeVals } from "@/ui/time/timeValues";

type DtFeedEvent = NonNullable<DtVals["feed"][number]["event"]>;
export type DetailViewVals = {
  dt: DtVals;
  cf: CfVals;
  stop: (event: MouseEvent) => void;
  datePrefs: DateFormatPrefs;
  unsaved: DetailDeps["unsaved"];
  timer: TimeVals["timer"];
};

// Small line icons for the history lines in Activity.
const ACTIVITY_ICONS: Record<string, ReactNode> = {
  status: <circle cx="12" cy="12" r="8" />,
  check: (
    <Fragment>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </Fragment>
  ),
  reopen: (
    <Fragment>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v5h5" />
    </Fragment>
  ),
  person: (
    <Fragment>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </Fragment>
  ),
  calendar: (
    <Fragment>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 10h18" />
    </Fragment>
  ),
  flag: <path d="M5 21V4h11l-1.5 4L16 12H5" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16v4Z" />,
  move: (
    <Fragment>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </Fragment>
  ),
  subtask: (
    <Fragment>
      <path d="M6 4v10a2 2 0 0 0 2 2h10" />
      <path d="m15 13 3 3-3 3" />
    </Fragment>
  ),
  clock: (
    <Fragment>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Fragment>
  ),
  clip: <path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7" />,
  repeat: (
    <Fragment>
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11V9a3 3 0 0 1 3-3h15" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v2a3 3 0 0 1-3 3H3" />
    </Fragment>
  ),
};

/** One history event: a compact muted line with an icon and a relative time. */
function ActivityLine({ ev }: { ev: DtFeedEvent }) {
  return (
    <div className="zt-activity-line flex items-start [gap:8px] [padding:0_2px] [font-size:12px] [line-height:18px] [color:#6B7280]">
      <svg
        className="shrink-0 [margin-top:2px] [color:#9CA3AF]"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {ACTIVITY_ICONS[ev.icon] || ACTIVITY_ICONS.status}
      </svg>
      <span className="min-w-0 grow [overflow-wrap:anywhere]">
        {!!ev.actor && (
          <span className="font-medium [color:#374151]" data-tip={ev.startedBy || undefined} tabIndex={ev.startedBy ? 0 : undefined}>
            {ev.actor}{" "}
          </span>
        )}
        {ev.text}
      </span>
      <time
        className="shrink-0 [color:#9CA3AF] whitespace-nowrap"
        dateTime={ev.timeISO}
        data-tip={ev.timeTooltip}
        tabIndex={ev.timeTooltip ? 0 : undefined}
      >
        {ev.time}
      </time>
    </div>
  );
}

export function TaskDetailView({ v: e }: { v: DetailViewVals }) {
  // The description's connection notice ("Reconnecting…", too large) goes in the textError slot (architecture.md §7.9).
  const descNotice = useCollabNotice(e.dt.descDoc);
  // The open estimate editor's anchor; it closes when another task opens.
  const [est, setEst] = useState<{ key: string; el: HTMLElement } | null>(null);
  const t = est && est.key === e.dt.editorKey ? est.el : null;
  const n = (el: HTMLElement | null) => setEst(el ? { key: e.dt.editorKey, el } : null);
  // Phones show the task's details and its activity one at a time (Details |
  // Activity switch). Each task opens on Details, unless the link points at
  // one of its comments.
  const [phoneTabState, setPhoneTabState] = useState<{ key: string | null; tab: string }>({ key: null, tab: "details" });
  const phoneTab =
    phoneTabState.key === e.dt.editorKey
      ? phoneTabState.tab
      : typeof window !== "undefined" && window.location.hash.startsWith("#comment-task-")
        ? "activity"
        : "details";
  const showPhoneTab = (tab: string) => setPhoneTabState({ key: e.dt.editorKey, tab });
  // Activity lists oldest first: it opens on the newest entry and follows new
  // ones while you're down there, not once you've scrolled up to read.
  const actRef = useRef<HTMLDivElement>(null);
  const actEnd = useRef(true);
  const actView = e.dt.open ? `${e.dt.editorKey}:${phoneTab}:${!!e.dt.actHidden}` : "";
  useLayoutEffect(() => {
    const el = actRef.current;
    if (!el) {
      return;
    }
    actEnd.current = true;
    el.scrollTop = el.scrollHeight;
    // New entries, images loading, a taller composer.
    const ro = new ResizeObserver(() => {
      if (actEnd.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    ro.observe(el);
    if (el.firstElementChild) {
      ro.observe(el.firstElementChild);
    }
    return () => ro.disconnect();
  }, [actView]);
  // Sending a comment scrolls Activity down to it.
  const ownComment = () => {
    actEnd.current = true;
  };
  const crumbs = e.dt.breadcrumbs || [];
  // On phones the breadcrumb is one line: just the project (or the nearest
  // parent when there's no project); the whole path stays in the label.
  let phoneCrumb = crumbs.findIndex((i) => String(i.key).startsWith("project:"));
  if (phoneCrumb < 0) {
    phoneCrumb = Math.max(0, crumbs.length - 2);
  }
  const crumbPath = crumbs.map((i) => i.name).join(" › ");
  const commentCount = (e.dt.comments || []).length;
  const { ref: datesRef, compact: datesCompact } = useCompactDates(
    JSON.stringify([
      e.dt.editorKey,
      e.dt.open,
      e.dt.startLabel,
      e.dt.dueLabel,
      e.dt.repeatShort,
      e.dt.hasRepeat,
      e.dt.hasAnyDate,
    ]),
  );
  return (
    <Fragment>
      {!!e.dt.open && (
        <Fragment>
          {!!e.dt.modal && (
            <Fragment>
              <div
                className="absolute [inset:0] [z-index:40] [background:rgba(17,_24,_39,_0.28)]"
                onClick={e.dt.close}
              />
            </Fragment>
          )}
          <aside
            className="zt-task-detail absolute [z-index:45] box-border [background:#FFFFFF] flex flex-col overflow-hidden font-sans"
            style={{
              top: e.dt.pTop,
              left: e.dt.pLeft,
              right: e.dt.pRight,
              bottom: e.dt.pBottom,
              border: "1px solid " + (e.dt.pBorder ?? ""),
              borderRadius: e.dt.pRadius,
              boxShadow: e.dt.pShadow,
            }}
            role="dialog"
            aria-modal="true"
            aria-label="Task details"
            data-initial-focus="container"
            data-mode={e.dt.modal ? "modal" : "inline"}
            data-phone-tab={phoneTab}
            data-activity={e.dt.actHidden ? "hidden" : "shown"}
            tabIndex={-1}
            onClick={e.dt.bgClick}
          >
            <div className="zt-task-topbar [min-height:56px] shrink-0 box-border [padding:10px_16px_10px_24px] [border-bottom:1px_solid_#EEF0F3] flex items-center [gap:8px]">
              <nav
                className="zt-task-breadcrumb"
                aria-label={crumbPath ? `Task breadcrumb: ${crumbPath}` : "Task breadcrumb"}
              >
                <ol>
                  {crumbs.map((i, r) => (
                    <li key={i.key} className={r === phoneCrumb ? "zt-crumb-phone" : undefined}>
                      {r > 0 && (
                        <svg
                          width="14"
                          height="14"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="m9 5 7 7-7 7" />
                        </svg>
                      )}
                      <button
                        type="button"
                        className="zt-cell zt-breadcrumb-link"
                        aria-current={i.current ? "page" : undefined}
                        aria-label={i.name}
                        data-tip={shortCrumb(i.name) !== i.name ? i.name : undefined}
                        onClick={i.open}
                      >
                        {shortCrumb(i.name)}
                      </button>
                    </li>
                  ))}
                </ol>
              </nav>
              <button
                className={
                  e.dt.actHidden
                    ? "zt-btn zt-task-act-toggle [height:32px] flex items-center [gap:6px] [padding:0_10px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] [color:#374151] font-sans [font-size:13px] font-medium cursor-pointer"
                    : "zt-icon zt-task-act-toggle [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                }
                type="button"
                onClick={e.dt.toggleAct}
                aria-expanded={!e.dt.actHidden}
                aria-controls="zt-task-activity"
                aria-label={e.dt.actHidden ? undefined : e.dt.actLabel}
                data-tip={e.dt.actLabel}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <path d="M15 3v18" />
                </svg>
                {!!e.dt.actHidden && <Fragment>Activity</Fragment>}
              </button>
              <button
                className="zt-icon zt-task-more [width:32px] [height:32px] [border:0] [border-radius:8px] flex items-center justify-center cursor-pointer [padding:0]"
                style={{
                  background: e.dt.moreOpen ? "#E5E7EB" : "transparent",
                  color: e.dt.moreOpen ? "#111827" : "#6B7280",
                }}
                type="button"
                onClick={e.dt.openMenu}
                aria-haspopup="menu"
                aria-expanded={!!e.dt.moreOpen}
                aria-label="Task options"
                data-tip="Task options"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="5" cy="12" r="1.8" />
                  <circle cx="12" cy="12" r="1.8" />
                  <circle cx="19" cy="12" r="1.8" />
                </svg>
              </button>
              <button
                className="zt-icon zt-xcl [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                type="button"
                onClick={e.dt.close}
                aria-label={e.dt.closeLabel}
                data-tip={e.dt.closeLabel}
              >
                <svg
                  className="zt-xcl-x"
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M6 6l12 12M18 6 6 18" />
                </svg>
                <svg
                  className="zt-xcl-back"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
            </div>
            <div className="zt-task-layout grow min-h-0 flex">
              <div
                className="zt-task-body zt-scroll grow min-w-0 overflow-y-auto flex flex-col [gap:24px]"
                style={{
                  padding: e.dt.bodyPad,
                }}
              >
                <input
                  className="zt-title w-full box-border [border:1px_solid_transparent] [border-radius:8px] [padding:4px_8px] [margin-left:-9px] font-sans [font-size:26px] [line-height:34px] font-semibold [letter-spacing:-0.01em] [color:#111827] [background:transparent] outline-none"
                  aria-label="Task name"
                  value={e.dt.name}
                  readOnly={e.dt.readOnly}
                  onChange={e.dt.setName}
                  onBlur={e.dt.saveName}
                />
                {(e.dt.textError || descNotice) && (
                  <p role="alert" className="m-0 text-sm text-[#B91C1C]">
                    {e.dt.textError || descNotice}
                  </p>
                )}
                {e.dt.readOnly && (
                  <span className="-mt-4 flex items-center gap-1.5 text-[12px] text-[#6B7280]">
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      aria-hidden="true"
                    >
                      <rect x="5" y="11" width="14" height="10" rx="2" />
                      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                    </svg>
                    View Only
                  </span>
                )}
                <div className="zt-task-phone-tabs" role="tablist" aria-label="Task sections">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={phoneTab === "details"}
                    onClick={() => showPhoneTab("details")}
                  >
                    Details
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={phoneTab === "activity"}
                    onClick={() => showPhoneTab("activity")}
                  >
                    Activity
                    {commentCount > 0 && <span className="zt-task-phone-count">{commentCount}</span>}
                  </button>
                </div>
                <div
                  className="zt-task-fields grid [grid-template-columns:repeat(2,_minmax(0,_1fr))] [row-gap:6px]"
                  style={{
                    columnGap: e.dt.colGap,
                  }}
                >
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns:
                        (e.dt.leftLabelW ?? e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M12 3a9 9 0 1 0 9 9" />
                        <path d="M21 3 12 12" />
                        <path d="M15 3h6v6" />
                      </svg>
                      Status
                    </span>
                    <div className="min-w-0 flex items-center">
                      <span
                        className="flex [align-items:stretch] [height:28px] [border-radius:6px] overflow-hidden"
                        style={{
                          background: e.dt.statusBg,
                          color: e.dt.statusFg,
                        }}
                      >
                        <button
                          className="zt-stat flex items-center [padding:0_10px] [border:0] [background:transparent] [color:inherit] font-sans [font-size:12px] font-bold [letter-spacing:0.03em] [text-transform:uppercase] whitespace-nowrap cursor-pointer"
                          type="button"
                          onClick={e.dt.openStatus}
                          disabled={e.dt.readOnly}
                          aria-haspopup="listbox"
                          aria-label={"Status: " + (e.dt.statusLabel ?? "")}
                        >
                          {e.dt.statusLabel}
                        </button>
                        {!!e.dt.hasNext && (
                          <Fragment>
                            <button
                              className="zt-stat [width:28px] flex items-center justify-center [padding:0] [border:0] [background:transparent] [color:inherit] cursor-pointer"
                              style={{
                                borderLeft: "1px solid " + (e.dt.statusDiv ?? ""),
                              }}
                              type="button"
                              onClick={e.dt.nextStatus}
                              disabled={e.dt.readOnly}
                              aria-label={e.dt.nextLabel}
                              data-tip={e.dt.nextLabel}
                            >
                              <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2.4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="m9 6 6 6-6 6" />
                              </svg>
                            </button>
                          </Fragment>
                        )}
                      </span>
                    </div>
                  </div>
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns: (e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="8" r="4" />
                        <path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" />
                      </svg>
                      Assignee
                    </span>
                    <div className="min-w-0 flex items-center">
                      <button
                        className="zt-val [height:30px] flex items-center [gap:8px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] cursor-pointer text-left whitespace-nowrap"
                        type="button"
                        onClick={e.dt.openAssignee}
                        disabled={e.dt.readOnly}
                        aria-haspopup="listbox"
                        aria-label="Assignee"
                      >
                        <span
                          className="[width:24px] [height:24px] shrink-0 [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center"
                          style={{
                            background: e.dt.assigneeBg,
                            color: e.dt.assigneeFg,
                          }}
                        >
                          {e.dt.assigneeIni}
                        </span>
                        {`
${e.dt.assigneeName ?? ""}
`}
                      </button>
                    </div>
                  </div>
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns:
                        (e.dt.leftLabelW ?? e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <rect x="3" y="5" width="18" height="16" rx="3" />
                        <path d="M3 10h18M8 3v4M16 3v4" />
                      </svg>
                      Dates
                    </span>
                    <div
                      className="zt-task-dates min-w-0 flex items-center"
                      data-dates="1"
                      ref={datesRef}
                      data-compact-dates={datesCompact ? "true" : "false"}
                    >
                      {/* eslint-disable-next-line jsx-a11y/role-supports-aria-props -- verbatim from the prototype (TDV:546) */}
                      <button
                        className="zt-val zt-task-date-button flex items-center [gap:8px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] cursor-pointer text-left"
                        style={{
                          color: e.dt.startColor,
                        }}
                        type="button"
                        onClick={e.dt.openStart}
                        disabled={e.dt.readOnly}
                        aria-label="Start date"
                        aria-description={e.dt.startLabel}
                        data-tip={"Start: " + e.dt.startLabel}
                      >
                        <svg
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
                          <rect x="3" y="5" width="18" height="16" rx="3" />
                          <path d="M3 10h18M8 3v4M16 3v4" />
                        </svg>
                        <span className="zt-task-date-label">
                          <span>{e.dt.startDateLabel}</span>
                          {e.dt.startTimeLabel && (
                            <span className="zt-task-date-time">{", " + e.dt.startTimeLabel}</span>
                          )}
                        </span>
                      </button>
                      <span className="zt-task-due-group">
                        <span
                          className="shrink-0 [color:#9CA3AF] [margin:0_6px_0_4px]"
                          aria-hidden="true"
                        >
                          →
                        </span>
                        {/* eslint-disable-next-line jsx-a11y/role-supports-aria-props -- verbatim from the prototype (TDV:586) */}
                        <button
                          className="zt-val zt-task-date-button flex items-center [gap:8px] [padding:0_8px] [margin-left:0] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] cursor-pointer text-left"
                          style={{
                            color: e.dt.dueColor,
                            fontWeight: e.dt.dueWeight,
                          }}
                          type="button"
                          onClick={e.dt.openDue}
                          disabled={e.dt.readOnly}
                          aria-label="Due date"
                          aria-description={e.dt.dueLabel}
                          data-tip={"Due: " + e.dt.dueLabel}
                        >
                          <svg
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
                            <rect x="3" y="5" width="18" height="16" rx="3" />
                            <path d="M3 10h18M8 3v4M16 3v4" />
                          </svg>
                          <span className="zt-task-date-label">
                            <span>{e.dt.dueDateLabel}</span>
                            {e.dt.dueTimeLabel && (
                              <span className="zt-task-date-time">{", " + e.dt.dueTimeLabel}</span>
                            )}
                          </span>
                        </button>
                      </span>
                      {!!e.dt.hasRepeat && (
                        <Fragment>
                          <button
                            className="zt-val [width:26px] [height:26px] [min-height:26px] shrink-0 flex items-center justify-center [padding:0] [margin-left:4px] [border:0] [border-radius:6px] [background:transparent] [color:#0091FF] cursor-pointer"
                            type="button"
                            onClick={e.dt.openDue}
                            disabled={e.dt.readOnly}
                            data-tip={"Repeats " + (e.dt.repeatLong ?? "")}
                            aria-label={"Repeats " + (e.dt.repeatLong ?? "")}
                          >
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="m17 2 4 4-4 4" />
                              <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
                              <path d="m7 22-4-4 4-4" />
                              <path d="M21 13v1a4 4 0 0 1-4 4H3" />
                            </svg>
                          </button>
                        </Fragment>
                      )}
                    </div>
                  </div>
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns: (e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="9" cy="8" r="4" />
                        <path d="M2 21v-1a6 6 0 0 1 6-6h2" />
                        <path d="m16 15 2 2 4-4" />
                      </svg>
                      Manager
                    </span>
                    <div className="min-w-0 flex items-center">
                      <button
                        className="zt-val [height:30px] flex items-center [gap:8px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] cursor-pointer text-left whitespace-nowrap"
                        type="button"
                        onClick={e.dt.openPm}
                        disabled={e.dt.readOnly}
                        aria-haspopup="listbox"
                        aria-label="Manager"
                      >
                        <span
                          className="[width:24px] [height:24px] shrink-0 [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center"
                          style={{
                            background: e.dt.pmBg,
                            color: e.dt.pmFg,
                          }}
                        >
                          {e.dt.pmIni}
                        </span>
                        {`
${e.dt.pmName ?? ""}
`}
                      </button>
                    </div>
                  </div>
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns:
                        (e.dt.leftLabelW ?? e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M5 3h14M5 21h14M7 3v4l5 5-5 5v4M17 3v4l-5 5 5 5v4" />
                      </svg>
                      Estimate
                    </span>
                    <div className="min-w-0 flex items-center">
                      <button
                        className="zt-val zt-time-field h-[30px] px-2 -ml-2 rounded-md border-0 bg-transparent font-sans text-[14px] font-normal text-[#111827] cursor-pointer"
                        type="button"
                        aria-label="Estimate time"
                        disabled={e.dt.readOnly}
                        aria-haspopup="dialog"
                        onClick={(i) => {
                          i.stopPropagation();
                          n(i.currentTarget);
                        }}
                      >
                        {e.dt.estimate || <span className="text-[#9CA3AF]">Add estimate</span>}
                      </button>
                    </div>
                  </div>
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns: (e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M5 21V4h11l-2 4 2 4H5" />
                      </svg>
                      Priority
                    </span>
                    <div className="min-w-0 flex items-center">
                      <button
                        className="zt-val [height:30px] flex items-center [gap:8px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] cursor-pointer text-left whitespace-nowrap"
                        type="button"
                        onClick={e.dt.openPrioF}
                        disabled={e.dt.readOnly}
                        aria-haspopup="listbox"
                        aria-label="Priority"
                      >
                        <svg
                          width="15"
                          height="15"
                          viewBox="0 0 24 24"
                          fill={e.dt.prioColor}
                          stroke={e.dt.prioColor}
                          strokeWidth="2"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M5 21V4h11l-2 4 2 4H5" />
                        </svg>
                        {`
${e.dt.priority ?? ""}
`}
                      </button>
                    </div>
                  </div>
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns:
                        (e.dt.leftLabelW ?? e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M10 2h4" />
                        <path d="m12 14 3-3" />
                        <circle cx="12" cy="14" r="8" />
                      </svg>
                      Time log
                    </span>
                    {/* One field, like ClickUp: the round icon starts / stops the
                        timer, the time next to it logs time by hand. */}
                    <div className="min-w-0 flex flex-col items-start">
                    <div className="zt-timelog min-w-0 [justify-self:start] [width:fit-content] [max-width:100%] flex items-center [gap:2px] [padding-left:4px] [margin-left:-8px] [border-radius:8px]">
                      <TaskTimerControls v={e} />
                      {/* While timing, the logged total stays, to open past entries. */}
                      {(!e.dt.timerHere || !!e.dt.hasLogs) && (
                      <button
                        className="zt-val zt-time-field zt-timelog-field [height:30px] flex items-center [gap:8px] [padding:0_8px_0_6px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] cursor-pointer text-left whitespace-nowrap"
                        type="button"
                        onClick={e.dt.openLog}
                        disabled={e.dt.readOnly}
                        aria-haspopup="dialog"
                        aria-label={e.dt.timerHere ? "Time log: " + e.dt.logged + " logged" : "Time log"}
                        data-tip={e.dt.timerHere ? "Logged time" : undefined}
                      >
                        {!!e.dt.hasLogs && (
                          <Fragment>
                            <span
                              className="font-normal"
                              style={{
                                color: e.dt.loggedColor,
                              }}
                            >
                              {e.dt.logged}
                            </span>
                          </Fragment>
                        )}
                        {!!e.dt.noLogs && (
                          <Fragment>
                            <span className="[color:#9CA3AF]">Add time</span>
                          </Fragment>
                        )}
                      </button>
                      )}
                    </div>
                    </div>
                  </div>
                  <div
                    className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
                    style={{
                      gridTemplateColumns: (e.dt.labelW ?? "") + " minmax(0, 1fr)",
                    }}
                  >
                    <span className="flex items-center [gap:10px] [font-size:14px] [color:#6B7280]">
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M3 21h18" />
                        <path d="M5 21V7l7-4 7 4v14" />
                        <path d="M9 21v-6h6v6" />
                      </svg>
                      Department
                    </span>
                    <div className="min-w-0 flex items-center">
                      <button
                        type="button"
                        onClick={e.dt.openDept}
                        disabled={e.dt.readOnly}
                        aria-label="Change department"
                        className="zt-val zt-dept [height:30px] flex items-center [gap:8px] border-0 bg-transparent p-0 rounded-md font-sans [font-size:14px] [color:#111827] whitespace-nowrap cursor-pointer"
                      >
                        {!!e.dt.hasDept && (
                          <Fragment>
                            <span
                              className="zt-dchip [height:26px] flex items-center [gap:8px] [padding:0_10px] [border-radius:6px] [font-size:13px] font-semibold"
                              style={{
                                background: e.dt.deptBg,
                                color: e.dt.deptFg,
                              }}
                            >{`
${e.dt.deptLabel ?? ""}
`}</span>
                          </Fragment>
                        )}
                        {!!e.dt.noDept && (
                          <Fragment>
                            <span className="zt-dempty [height:30px] flex items-center [padding:0_8px] [border-radius:6px] [color:#9CA3AF]">
                              Empty
                            </span>
                          </Fragment>
                        )}
                      </button>
                    </div>
                  </div>
                  {/* Sprint and the manager's own time (sprint planning, manager time). */}
                  <TaskPlanningFields v={e} />
                </div>
                {!!e.dt.change && <ChangeBox key={`change-${e.dt.editorKey}`} v={e.dt.change} />}
                {!!e.dt.run && <RunPanel key={e.dt.run.taskId} v={e.dt.run} />}
                {!!e.dt.isBlocked && (
                  <Fragment>
                    <div className="flex flex-col [gap:8px]">
                      <label
                        className="flex items-center [gap:8px] [font-size:13px] font-semibold [color:#374151]"
                        htmlFor="zt-block"
                      >
                        <span className="[width:8px] [height:8px] [border-radius:50%] [background:#DC2626]" />
                        {`
Blocked reason
`}
                      </label>
                      <Editor
                        editorKey={e.dt.editorKey}
                        className="zt-soft-focus min-h-[44px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:12px_14px] font-sans [font-size:14px] [line-height:21px] [color:#111827] [background:#FFFFFF]"
                        id="zt-block"
                        aria-label="Blocked reason"
                        value={e.dt.blockNote}
                        onChange={e.dt.setBlockNote}
                        uploadImage={e.dt.uploadDescImage}
                        onBlur={e.dt.saveBlockNote}
                        readOnly={e.dt.readOnly}
                        placeholder="What is blocking this task?"
                      />
                    </div>
                  </Fragment>
                )}
                <div className="flex flex-col [gap:8px]">
                  <label
                    className="[font-size:14px] font-semibold [color:#111827]"
                    htmlFor="zt-desc"
                  >
                    Description
                  </label>
                  <CollabEditor
                    key={e.dt.descDoc}
                    name={e.dt.descDoc}
                    kind="description"
                    html={e.dt.desc}
                    className="zt-soft-focus min-h-[160px] [min-height:160px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:12px_14px] font-sans [font-size:14px] [line-height:21px] [color:#111827]"
                    id="zt-desc"
                    aria-label="Description"
                    uploadImage={e.dt.uploadDescImage}
                    readOnly={e.dt.readOnly}
                    placeholder="Add details, links or notes…"
                  />
                </div>
                <div className="flex flex-col [gap:8px]">
                  <button
                    className="zt-val [align-self:flex-start] [height:30px] flex items-center [gap:8px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans cursor-pointer"
                    type="button"
                    onClick={e.dt.toggleSubs}
                    aria-expanded={e.dt.subsOpenStr}
                  >
                    <svg
                      className="[transition:transform_0.15s_ease]"
                      style={{
                        transform: e.dt.subsChev,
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
                    <span className="[font-size:14px] font-semibold [color:#111827]">Subtasks</span>
                    {!!e.dt.hasSubs && (
                      <Fragment>
                        <span className="[font-size:13px] [color:#6B7280]">
                          {e.dt.subOpenLabel}
                        </span>
                      </Fragment>
                    )}
                  </button>
                  {!!e.dt.subsOpen && (
                    <Fragment>
                      <div className="[border:1px_solid_#EEF0F3] [border-radius:12px] overflow-hidden">
                        {!!e.dt.hasSubs && (
                          <Fragment>
                            <div className="zt-subtask-heading [height:36px] box-border [padding:0_12px_0_16px] grid [grid-template-columns:minmax(0,_1fr)_90px_110px_130px_28px] [gap:12px] items-center [background:#FAFBFC] [border-bottom:1px_solid_#EEF0F3] [font-size:12px] font-medium [color:#6B7280]">
                              <span>Name</span>
                              <span>Assignee</span>
                              <span>Priority</span>
                              <span>Due date</span>
                              <span />
                            </div>
                          </Fragment>
                        )}
                        {e.dt.subs.map((i, r) => (
                          <Fragment key={i.id ?? r}>
                            <div
                              className="zt-subtask-card zt-row [height:48px] box-border grid [grid-template-columns:minmax(0,_1fr)_90px_110px_130px_28px] [gap:12px] items-center [padding:0_12px_0_16px] [border-bottom:1px_solid_#F3F4F6] cursor-pointer"
                              role="button"
                              tabIndex={0}
                              onClick={i.open}
                              onKeyDown={i.key}
                            >
                              <span className="zt-card-name min-w-0 flex items-center [gap:10px]">
                                <button
                                  className="zt-cell [width:24px] [height:24px] shrink-0 [margin-left:-5px] flex items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                                  type="button"
                                  onClick={i.openStatus}
                                  disabled={i.readOnly}
                                  aria-label={"Status: " + (i.statusLabel ?? "")}
                                  data-tip={i.statusLabel}
                                >
                                  <span
                                    className="[width:14px] [height:14px] box-border [border-radius:50%]"
                                    style={{
                                      border: "2px solid " + (i.statusColor ?? ""),
                                      background: i.statusFill,
                                    }}
                                  />
                                </button>
                                {!!i.renaming && (
                                  <Fragment>
                                    <input
                                      className="grow min-w-0 [height:30px] box-border [border:1px_solid_#0091FF] [border-radius:6px] [padding:0_8px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                                      aria-label="Subtask name"
                                      value={i.draft}
                                      onChange={i.typeName}
                                      onKeyDown={i.nameKey}
                                      onBlur={i.saveName}
                                      onClick={e.stop}
                                      autoFocus={true}
                                    />
                                  </Fragment>
                                )}
                                {!!i.notRenaming && (
                                  <Fragment>
                                    <span
                                      className="min-w-0 [font-size:14px] font-medium whitespace-nowrap overflow-hidden text-ellipsis"
                                      style={{
                                        color: i.nameColor,
                                      }}
                                    >
                                      {i.name}
                                    </span>
                                  </Fragment>
                                )}
                                {!!i.hasDesc && (
                                  <Fragment>
                                    <svg
                                      className="shrink-0"
                                      width="14"
                                      height="14"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="#9CA3AF"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      aria-label="Has description"
                                    >
                                      <path d="M4 6h16M4 12h16M4 18h10" />
                                    </svg>
                                  </Fragment>
                                )}
                                {!!i.hasLinks && (
                                  <Fragment>
                                    <svg
                                      className="shrink-0"
                                      width="14"
                                      height="14"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="#9CA3AF"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      aria-label="Has links"
                                    >
                                      <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
                                      <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
                                    </svg>
                                  </Fragment>
                                )}
                              </span>
                              <span className="zt-card-field flex" data-field-label="Assignee">
                                <button
                                  className="zt-cell [height:32px] flex items-center [padding:0_6px] [margin-left:-6px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                                  type="button"
                                  onClick={i.openAssignee}
                                  disabled={i.readOnly}
                                  aria-label={"Assignee: " + (i.assigneeName ?? "")}
                                  data-tip={i.assigneeName}
                                >
                                  <span
                                    className="[width:26px] [height:26px] [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center font-sans"
                                    style={{
                                      background: i.avBg,
                                      color: i.avFg,
                                    }}
                                  >
                                    {i.avIni}
                                  </span>
                                </button>
                              </span>
                              <span className="zt-card-field flex" data-field-label="Priority">
                                <button
                                  className="zt-cell [height:30px] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
                                  type="button"
                                  onClick={i.openPrio}
                                  disabled={i.readOnly}
                                  aria-label={"Priority: " + (i.priority ?? "")}
                                >
                                  <svg
                                    width="14"
                                    height="14"
                                    viewBox="0 0 24 24"
                                    fill={i.prioColor}
                                    stroke={i.prioColor}
                                    strokeWidth="2"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                  >
                                    <path d="M5 21V4h11l-2 4 2 4H5" />
                                  </svg>
                                  {`${i.priority ?? ""}
`}
                                </button>
                              </span>
                              <span className="zt-card-field flex min-w-0" data-field-label="Due date">
                                <button
                                  className="zt-cell min-w-0 [height:30px] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                                  style={{
                                    color: i.dueColor,
                                    fontWeight: i.dueWeight,
                                  }}
                                  type="button"
                                  onClick={i.openDue}
                                  disabled={i.readOnly}
                                  aria-label={"Due date: " + (i.due ?? "")}
                                  data-tip={i.hasDue ? "Due: " + i.due : "Due date"}
                                >
                                  {!!i.hasDue && (
                                    <span className="min-w-0 overflow-hidden text-ellipsis">{i.due}</span>
                                  )}
                                  {!!i.noDue && (
                                    <Fragment>
                                      <svg
                                        width="16"
                                        height="16"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="#9CA3AF"
                                        strokeWidth="2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        aria-hidden="true"
                                      >
                                        <rect x="3" y="5" width="18" height="16" rx="3" />
                                        <path d="M3 10h18M8 3v4M16 3v4" />
                                      </svg>
                                    </Fragment>
                                  )}
                                </button>
                              </span>
                              <button
                                className="zt-card-menu zt-icon [width:28px] [height:28px] [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
                                style={{
                                  background: i.moreBg,
                                  color: i.moreFg,
                                }}
                                type="button"
                                onClick={i.openMenu}
                                aria-haspopup="menu"
                                aria-label="Subtask options"
                                data-tip="More options"
                              >
                                <svg
                                  width="16"
                                  height="16"
                                  viewBox="0 0 24 24"
                                  fill="currentColor"
                                  aria-hidden="true"
                                >
                                  <circle cx="5" cy="12" r="1.8" />
                                  <circle cx="12" cy="12" r="1.8" />
                                  <circle cx="19" cy="12" r="1.8" />
                                </svg>
                              </button>
                            </div>
                          </Fragment>
                        ))}
                        {!!e.dt.subAdding && (
                          <Fragment>
                            <div
                              className="zt-subtask-compose [height:52px] box-border flex items-center [gap:8px] [padding:0_12px_0_16px] [border-bottom:1px_solid_#F3F4F6]"
                              onClick={e.stop}
                            >
                              <span className="[width:14px] [height:14px] shrink-0 box-border [border-radius:50%] [border:2px_dashed_#D1D5DB] [margin-right:2px]" />
                              <input
                                className="grow min-w-0 [height:34px] box-border [border:1px_solid_#0091FF] [border-radius:8px] [padding:0_10px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                                aria-label="Subtask name"
                                value={e.dt.subDraft}
                                onChange={e.dt.typeSub}
                                onKeyDown={e.dt.subKey}
                                autoFocus={true}
                                placeholder="Subtask name"
                              />
                              <button
                                className="zt-cell [width:34px] [height:34px] shrink-0 flex items-center justify-center [padding:0] [border:0] [border-radius:8px] [background:transparent] cursor-pointer"
                                type="button"
                                onClick={e.dt.newAssignee}
                                disabled={e.dt.readOnly}
                                aria-label={"Assignee: " + (e.dt.newAvName ?? "")}
                                data-tip={"Assignee: " + (e.dt.newAvName ?? "")}
                              >
                                <span
                                  className="[width:26px] [height:26px] [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
                                  style={{
                                    background: e.dt.newAvBg,
                                    color: e.dt.newAvFg,
                                  }}
                                >
                                  {e.dt.newAvIni}
                                </span>
                              </button>
                              <button
                                className="zt-cell [width:34px] [height:34px] shrink-0 flex items-center justify-center [padding:0] [border:0] [border-radius:8px] [background:transparent] cursor-pointer"
                                type="button"
                                onClick={e.dt.newPrio}
                                disabled={e.dt.readOnly}
                                aria-label={"Priority: " + (e.dt.newPrioLabel ?? "")}
                                data-tip={"Priority: " + (e.dt.newPrioLabel ?? "")}
                              >
                                <svg
                                  width="16"
                                  height="16"
                                  viewBox="0 0 24 24"
                                  fill={e.dt.newPrioColor}
                                  stroke={e.dt.newPrioColor}
                                  strokeWidth="2"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M5 21V4h11l-2 4 2 4H5" />
                                </svg>
                              </button>
                              <button
                                className="zt-cell [height:34px] shrink-0 flex items-center [gap:6px] [padding:0_9px] [border:0] [border-radius:8px] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
                                type="button"
                                onClick={e.dt.newDue}
                                disabled={e.dt.readOnly}
                                aria-label="Due date"
                                data-tip="Due date"
                              >
                                <svg
                                  width="16"
                                  height="16"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke={e.dt.newDueIcon}
                                  strokeWidth="1.8"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <rect x="3" y="5" width="18" height="16" rx="3" />
                                  <path d="M3 10h18M8 3v4M16 3v4" />
                                </svg>
                                {!!e.dt.newHasDue && <Fragment>{e.dt.newDueLabel}</Fragment>}
                              </button>
                              <span className="zt-subtask-compose-split [width:1px] [height:20px] shrink-0 [background:#E5E7EB] [margin:0_2px]" />
                              <button
                                className="zt-btn [height:34px] shrink-0 [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                                type="button"
                                onClick={e.dt.cancelSub}
                              >
                                Cancel
                              </button>
                              <button
                                className="[height:34px] shrink-0 [padding:0_14px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold"
                                style={{
                                  background: e.dt.saveBg,
                                  cursor: e.dt.saveCursor,
                                }}
                                type="button"
                                onClick={e.dt.saveSub}
                                disabled={e.dt.readOnly}
                                aria-disabled={e.dt.saveOffStr}
                              >
                                Save
                              </button>
                            </div>
                          </Fragment>
                        )}
                        {!!e.dt.subNotAdding && (
                          <Fragment>
                            {/* At the deepest subtask level (Settings → Tasks): no new subtasks. */}
                            <button
                              className={
                                "w-full [height:44px] flex items-center [gap:10px] [padding:0_16px] [border:0] [background:transparent] font-sans [font-size:14px] font-medium [color:#6B7280] text-left " +
                                (e.dt.canAddSub === false ? "cursor-default opacity-50" : "zt-row cursor-pointer")
                              }
                              type="button"
                              onClick={e.dt.canAddSub === false ? undefined : e.dt.startSub}
                              disabled={e.dt.readOnly}
                              aria-disabled={e.dt.canAddSub === false || undefined}
                              data-tip={e.dt.canAddSub === false ? e.dt.subLimitTip : undefined}
                            >
                              <svg
                                width="16"
                                height="16"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                aria-hidden="true"
                              >
                                <path d="M12 5v14M5 12h14" />
                              </svg>
                              {`
Add subtask
`}
                            </button>
                          </Fragment>
                        )}
                      </div>
                    </Fragment>
                  )}
                </div>
                <div className="flex flex-col [gap:8px]">
                  <span className="[font-size:14px] font-semibold [color:#111827]">
                    Links <span className="font-medium [color:#9CA3AF]">{e.dt.linkCount}</span>
                  </span>
                  {!!e.dt.lkClosed && (
                    <Fragment>
                      <button
                        className="zt-val [align-self:flex-start] [height:34px] flex items-center [gap:10px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:8px] [background:transparent] font-sans [font-size:14px] [color:#6B7280] cursor-pointer"
                        type="button"
                        onClick={e.dt.lkStart}
                        disabled={e.dt.readOnly}
                      >
                        <svg
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
                          <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
                        </svg>
                        {`
Add link
`}
                      </button>
                    </Fragment>
                  )}
                  {!!e.dt.lkOpen && (
                    <Fragment>
                      <div
                        className="flex flex-col [gap:8px] [padding:12px] [border:1px_solid_#E5E7EB] [border-radius:10px] [background:#FAFBFC]"
                        onClick={e.stop}
                      >
                        <div className="zt-link-form-row flex [gap:8px]">
                          <input
                            className="grow min-w-0 [height:36px] box-border [border-radius:8px] [padding:0_10px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                            style={{
                              border: "1px solid " + (e.dt.lkBorder ?? ""),
                            }}
                            aria-label="Link URL"
                            value={e.dt.lkUrl}
                            onChange={e.dt.lkSetUrl}
                            onKeyDown={e.dt.lkKey}
                            autoFocus={true}
                            placeholder="Paste link"
                          />
                          <input
                            className="[width:280px] [height:36px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_10px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                            aria-label="Link name"
                            value={e.dt.lkTitle}
                            onChange={e.dt.lkSetTitle}
                            onKeyDown={e.dt.lkKey}
                            placeholder="Name (optional)"
                          />
                        </div>
                        <div className="flex items-center justify-between [gap:8px]">
                          <span
                            className="[font-size:12px]"
                            style={{
                              color: e.dt.lkHintFg,
                            }}
                          >
                            {e.dt.lkHint}
                          </span>
                          <span className="flex [gap:8px]">
                            <button
                              className="zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                              type="button"
                              onClick={e.dt.lkCancel}
                            >
                              Cancel
                            </button>
                            <button
                              className="[height:32px] [padding:0_14px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold"
                              style={{
                                background: e.dt.lkAddBg,
                                cursor: e.dt.lkAddCursor,
                              }}
                              type="button"
                              onClick={e.dt.lkAdd}
                              disabled={e.dt.readOnly}
                              aria-disabled={e.dt.lkOffStr}
                            >
                              Add link
                            </button>
                          </span>
                        </div>
                      </div>
                    </Fragment>
                  )}
                  {!!e.dt.hasLinks && (
                    <Fragment>
                      <div className="zt-link-grid grid [grid-template-columns:repeat(2,_minmax(0,_1fr))] [gap:8px]">
                        {e.dt.links.map((i, r) => (
                          <Fragment key={i.id ?? r}>
                            <div className="zt-lkcard zt-lkdone flex items-center [gap:4px] [padding:0_6px_0_0] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FFFFFF]">
                              {!!i.editing && (
                                <Fragment>
                                  <div
                                    className="grow min-w-0 flex flex-col [gap:6px] [padding:8px]"
                                    onClick={e.stop}
                                  >
                                    <input
                                      className="[height:32px] box-border [border-radius:6px] [padding:0_8px] font-sans [font-size:13px] [color:#111827] outline-none [background:#FFFFFF]"
                                      style={{
                                        border: "1px solid " + (i.eBorder ?? ""),
                                      }}
                                      aria-label="Link URL"
                                      value={i.eUrl}
                                      onChange={i.eSetUrl}
                                      onKeyDown={i.eKey}
                                      autoFocus={true}
                                      placeholder="Link"
                                    />
                                    <input
                                      className="[height:32px] box-border [border:1px_solid_#E5E7EB] [border-radius:6px] [padding:0_8px] font-sans [font-size:13px] [color:#111827] outline-none [background:#FFFFFF]"
                                      aria-label="Link name"
                                      value={i.eTitle}
                                      onChange={i.eSetTitle}
                                      onKeyDown={i.eKey}
                                      placeholder="Name (optional)"
                                    />
                                    <span className="flex [justify-content:flex-end] [gap:6px]">
                                      <button
                                        className="zt-btn [height:28px] [padding:0_10px] [border:1px_solid_#E5E7EB] [border-radius:6px] [background:#FFFFFF] font-sans [font-size:12px] font-medium [color:#374151] cursor-pointer"
                                        type="button"
                                        onClick={i.eCancel}
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        className="[height:28px] [padding:0_12px] [border:0] [border-radius:6px] [color:#FFFFFF] font-sans [font-size:12px] font-semibold"
                                        style={{
                                          background: i.eSaveBg,
                                          cursor: i.eSaveCursor,
                                        }}
                                        type="button"
                                        onClick={i.eSave}
                                      >
                                        Save
                                      </button>
                                    </span>
                                  </div>
                                </Fragment>
                              )}
                              {!!i.notEditing && (
                                <Fragment>
                                  <a
                                    className="grow min-w-0 flex items-center [gap:10px] [padding:10px_6px_10px_12px] no-underline"
                                    href={i.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                  >
                                    <span
                                      className="[width:32px] [height:32px] shrink-0 [border-radius:8px] flex items-center justify-center"
                                      style={{
                                        background: i.iconBg,
                                        color: i.iconFg,
                                      }}
                                    >
                                      {!!i.isDrive && (
                                        <Fragment>
                                          <svg
                                            width="16"
                                            height="16"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            aria-hidden="true"
                                          >
                                            <path d="M8.5 3h7l6.5 11-3.5 6h-13L2 14z" />
                                            <path d="M8.5 3 15 14H2M15.5 3 9 14l3.5 6" />
                                          </svg>
                                        </Fragment>
                                      )}
                                      {!!i.isImage && (
                                        <Fragment>
                                          <svg
                                            width="16"
                                            height="16"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            aria-hidden="true"
                                          >
                                            <rect x="3" y="4" width="18" height="16" rx="2" />
                                            <circle cx="9" cy="10" r="2" />
                                            <path d="m21 16-5-5-9 9" />
                                          </svg>
                                        </Fragment>
                                      )}
                                      {!!i.isLink && (
                                        <Fragment>
                                          <svg
                                            width="16"
                                            height="16"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                            aria-hidden="true"
                                          >
                                            <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
                                            <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
                                          </svg>
                                        </Fragment>
                                      )}
                                    </span>
                                    <span className="min-w-0 flex flex-col [gap:1px]">
                                      <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">
                                        {i.title}
                                      </span>
                                      <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">
                                        {i.host}
                                      </span>
                                    </span>
                                  </a>
                                  <button
                                    className="zt-icon [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
                                    style={{
                                      background: i.moreBg,
                                      color: i.moreFg,
                                    }}
                                    type="button"
                                    onClick={i.openMenu}
                                    disabled={e.dt.readOnly}
                                    aria-haspopup="menu"
                                    aria-label="Link options"
                                    data-tip="More options"
                                  >
                                    <svg
                                      width="16"
                                      height="16"
                                      viewBox="0 0 24 24"
                                      fill="currentColor"
                                      aria-hidden="true"
                                    >
                                      <circle cx="5" cy="12" r="1.8" />
                                      <circle cx="12" cy="12" r="1.8" />
                                      <circle cx="19" cy="12" r="1.8" />
                                    </svg>
                                  </button>
                                </Fragment>
                              )}
                            </div>
                          </Fragment>
                        ))}
                      </div>
                    </Fragment>
                  )}
                </div>
                <TaskAttachments data={e.dt} />
              </div>
              <div
                id="zt-task-activity"
                className="zt-task-activity shrink-0 min-h-0 min-w-0 [border-left:1px_solid_#EEF0F3] [background:#FAFBFC] flex flex-col"
                style={{
                  width: e.dt.actW,
                }}
              >
                <div className="zt-task-activity-head [height:52px] shrink-0 box-border [padding:0_20px] flex items-center [border-bottom:1px_solid_#EEF0F3] [font-size:15px] font-semibold [color:#111827]">
                  Activity
                </div>
                <div
                  className="zt-scroll grow min-h-0 overflow-y-auto overflow-x-hidden [padding:16px_20px]"
                  data-activity-scroll={true}
                  ref={actRef}
                  onScroll={(ev) => {
                    const el = ev.currentTarget;
                    actEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                  }}
                >
                  <div className="flex flex-col min-h-full justify-end gap-3 [&>div]:shrink-0">
                    <div className="[font-size:12px] [color:#6B7280] flex justify-between [gap:8px]">
                      <span>{e.dt.createdLabel}</span>
                      <span>{e.dt.createdDate}</span>
                    </div>
                    {e.dt.feed
                      .map((f) =>
                        f.event ? (
                          <ActivityLine key={f.key} ev={f.event} />
                        ) : (
                          ((i) => (
                      <Fragment key={f.key}>
                        <div
                          id={i.anchor}
                          className="zt-comment [border:1px_solid_#EEF0F3] [border-radius:12px] [background:#FFFFFF] [padding:14px_16px] flex flex-col [gap:8px]"
                        >
                          <div className="zt-comment-meta flex items-center [gap:8px]">
                            <span
                              className="[width:26px] [height:26px] shrink-0 [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center"
                              style={{
                                background: i.avBg,
                                color: i.avFg,
                              }}
                            >
                              {i.initials}
                            </span>
                            <span className="min-w-0 truncate text-[13px] font-semibold text-[#111827]">
                              {i.who}
                            </span>
                            {!!i.startedBy && <span className="min-w-0 truncate text-[12px] text-[#6B7280]">{i.startedBy}</span>}
                            <time
                              className="ml-auto shrink-0 text-[12px] text-[#9CA3AF] whitespace-nowrap"
                              dateTime={i.timeISO}
                              data-tip={i.timeTooltip}
                              tabIndex={i.timeTooltip ? 0 : undefined}
                            >
                              {(i.time ?? "") + (i.editedTag ?? "")}
                            </time>
                            <button
                              className="zt-icon [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                              style={{
                                background: i.moreBg,
                              }}
                              type="button"
                              onClick={i.openMenu}
                              aria-haspopup="menu"
                              aria-label="Comment options"
                              data-tip="More options"
                            >
                              <svg
                                width="16"
                                height="16"
                                viewBox="0 0 24 24"
                                fill="currentColor"
                                aria-hidden="true"
                              >
                                <circle cx="5" cy="12" r="1.8" />
                                <circle cx="12" cy="12" r="1.8" />
                                <circle cx="19" cy="12" r="1.8" />
                              </svg>
                            </button>
                          </div>
                          <ReplyQuote c={i} />
                          {!!i.editing && (
                            <Fragment>
                              <div className="flex flex-col [gap:8px]">
                                <Editor
                                  editorKey={i.anchor}
                                  className="min-h-[64px] zt-valin w-full box-border [border:1px_solid_#0091FF] [border-radius:8px] [padding:10px_12px] font-sans [font-size:14px] [line-height:21px] [color:#111827]  outline-none [background:#FFFFFF]"
                                  value={i.editText}
                                  onChange={i.setEdit}
                                  uploadImage={e.dt.uploadEditImage}
                                  onKeyDown={i.editKey}
                                  aria-label="Edit comment"
                                  autoFocus={true}
                                  mentions={e.dt.mentionPeople}
                                />
                                <div className="flex [justify-content:flex-end] [gap:8px]">
                                  <button
                                    className="zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                                    type="button"
                                    onClick={i.cancelEdit}
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    className="[height:32px] [padding:0_14px] [border:0] [border-radius:8px] [background:#0070C9] font-sans [font-size:13px] font-semibold [color:#FFFFFF] cursor-pointer"
                                    type="button"
                                    onClick={i.saveEdit}
                                  >
                                    Save
                                  </button>
                                </div>
                              </div>
                            </Fragment>
                          )}
                          {!!i.notEditing && !!i.hasText && (
                            <RichText
                              value={i.text}
                              className="text-[14px] leading-[21px] text-[#374151]"
                            />
                          )}
                          <CommentFiles c={i} />
                          <div className="flex items-center [gap:6px]">
                            <button
                              className="zt-like [height:28px] flex items-center [gap:6px] [padding:0_10px] [border-radius:999px] font-sans [font-size:12px] font-semibold cursor-pointer"
                              style={{
                                border: "1px solid " + (i.likeBorder ?? ""),
                                background: i.likeBg,
                                color: i.likeColor,
                              }}
                              type="button"
                              onClick={i.like}
                              disabled={e.dt.readOnly}
                              aria-pressed={i.likedStr}
                              aria-label={i.likeLabel}
                              data-tip={i.likedBy}
                            >
                              <svg
                                width="15"
                                height="15"
                                viewBox="0 0 24 24"
                                fill={i.likeFill}
                                stroke={i.likeStroke}
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M7 10v12" stroke={i.likeCuff} strokeWidth={i.likeCuffW} />
                                <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
                              </svg>
                              <span>{i.likeText}</span>
                            </button>
                            <ReplyButton c={i} />
                          </div>
                        </div>
                      </Fragment>
                          ))(e.dt.comments[f.idx!])
                        ),
                      )}
                  </div>
                </div>
                <div className="zt-task-composer shrink-0 [padding:12px_16px_16px] [border-top:1px_solid_#EEF0F3]">
                  <div className="[border:1px_solid_#E5E7EB] [border-radius:10px] [background:#FFFFFF] flex flex-col">
                    <ReplyBar d={e.dt} />
                    <Editor
                      data-rte="dt-comment"
                      editorKey={e.dt.editorKey}
                      className="min-h-[64px]  [border:0] outline-none [border-radius:10px] [padding:10px_12px_2px] font-sans [font-size:14px] [line-height:20px] [color:#111827] [background:transparent]"
                      aria-label="Write a comment"
                      placeholder="Write a comment…"
                      value={e.dt.draft}
                      uploadImage={e.dt.uploadCommentImage}
                      onChange={e.dt.typeDraft}
                      readOnly={e.dt.readOnly}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" && !ev.shiftKey && !("nativeEvent" in ev ? ev.nativeEvent : ev).isComposing) {
                          ownComment();
                        }
                        e.dt.draftKey(ev);
                      }}
                      mentions={e.dt.mentionPeople}
                    />
                    <ComposerFiles d={e.dt} editor='[data-rte="dt-comment"]' />
                    <div className="flex items-center justify-between [gap:8px] [padding:6px_8px_8px]">
                      <span className="flex items-center [gap:4px] min-w-0">
                        <button
                          className="zt-icon [width:30px] [height:30px] shrink-0 [border:0] [border-radius:8px] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]"
                          style={{
                            background: e.cf.btnBgDt,
                          }}
                          type="button"
                          onClick={e.cf.openMenuDt}
                          disabled={e.dt.readOnly}
                          aria-haspopup="menu"
                          aria-label="Text formats"
                          data-tip="Format text"
                        >
                          <svg
                            width="18"
                            height="18"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            aria-hidden="true"
                          >
                            <path d="M12 5v14M5 12h14" />
                          </svg>
                        </button>
                        <ComposerAttachButton d={e.dt} />
                        <span className="zt-composer-hint [margin-left:4px] [font-size:12px] [color:#9CA3AF] whitespace-nowrap overflow-hidden text-ellipsis">
                          Shift + Enter for new line
                        </span>
                      </span>
                      <button
                        className="[height:32px] shrink-0 [padding:0_14px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold cursor-pointer"
                        style={{
                          background: e.dt.sendBg,
                        }}
                        type="button"
                        onClick={(ev) => {
                          ownComment();
                          e.dt.send(ev);
                        }}
                        disabled={e.dt.readOnly}
                      >
                        Comment
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </aside>
        </Fragment>
      )}
      {t && e.dt.open && (
        <EstimateEditor
          anchor={t}
          task={e.dt.estimateTask}
          taskId={e.dt.editorKey}
          settings={e.dt.estimateSettings}
          datePrefs={e.datePrefs}
          unsaved={e.unsaved}
          onSave={e.dt.saveEstimateDays}
          people={e.dt.mgr?.show ? e.dt.mgr : null}
          onClose={() => n(null)}
          key={`${e.dt.editorKey}-${e.dt.estimateTask.start}-${e.dt.estimateTask.due}`}
        />
      )}
    </Fragment>
  );
}

