"use client";

// Prototype components/views/InboxView.jsx: the Inbox list (tabs, toolbar,
// day groups, empty states) and the conversation. Markup, class strings,
// copy and ARIA verbatim. Values: ui/inbox/inboxValues.ts; the thread's
// comments and composer are the task detail's (Phase 6 components).
import { Fragment, useLayoutEffect, useRef } from "react";
import { Editor } from "@/ui/editor/Editor";
import { RichText } from "@/ui/RichText";
import { CommentFiles, ComposerAttachButton, ComposerFiles } from "@/ui/tasks/CommentAttachments";
import { ReplyBar, ReplyButton, ReplyQuote } from "@/ui/tasks/CommentReply";
import type { CfVals } from "@/ui/tasks/detailValues";
import type { InboxPage } from "./inboxValues";

export function InboxView({ v: e }: { v: InboxPage & { cf: CfVals } }) {
  // The conversation lists oldest first: like the task's Activity, it opens on
  // the newest message and follows new ones while you're down there.
  const thRef = useRef<HTMLDivElement>(null);
  const thEnd = useRef(true);
  const cv = e.cv.open ? e.cv : null;
  const dt = cv?.dt ?? null;
  const thView = e.pgInbox && e.cv.open ? String(e.cv.editorKey) : "";
  const thLen = e.cv.open ? e.cv.thread.length + e.cv.synthetic.length : 0;
  useLayoutEffect(() => {
    thEnd.current = true;
  }, [thView]);
  useLayoutEffect(() => {
    const el = thRef.current;
    if (!el) {
      return;
    }
    if (thEnd.current) {
      el.scrollTop = el.scrollHeight;
    }
    // Images loading, a message growing.
    const ro = new ResizeObserver(() => {
      if (thEnd.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    ro.observe(el);
    for (const c of el.children) {
      ro.observe(c);
    }
    return () => ro.disconnect();
  }, [thView, thLen]);
  return (
    <Fragment>
      {!!e.pgInbox && (
        <Fragment>
          <main className="zt-page zt-page-inbox grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]">
            {!!e.cvClosed && (
              <Fragment>
                <div className="zt-inbox-toolbar shrink-0 flex items-center justify-between [gap:16px] [border-bottom:1px_solid_#EEF0F3]">
                  <div
                    className="zt-inbox-tabs flex [align-items:flex-end] [gap:24px]"
                    role="tablist"
                    aria-label="Inbox view"
                  >
                    {(e.tabs || []).map((t, n) => (
                      <Fragment key={t.id ?? n}>
                        <button
                          className="[height:40px] flex items-center [gap:8px] [padding:0_2px] [margin-bottom:-1px] [border:0] [background:transparent] font-sans [font-size:14px] cursor-pointer"
                          style={{
                            borderBottom: "2px solid " + (t.line ?? ""),
                            fontWeight: t.weight,
                            color: t.fg,
                          }}
                          type="button"
                          role="tab"
                          aria-selected={t.selStr}
                          onClick={t.pick}
                        >
                          {`
${t.label ?? ""}
`}
                          {!!t.hasCount && (
                            <Fragment>
                              <span
                                className="[min-width:20px] [height:20px] [padding:0_6px] box-border [border-radius:10px] [font-size:11px] font-bold flex items-center justify-center"
                                style={{
                                  background: t.countBg,
                                  color: t.countFg,
                                }}
                              >
                                {t.count}
                              </span>
                            </Fragment>
                          )}
                        </button>
                      </Fragment>
                    ))}
                  </div>
                  <div className="flex items-center [gap:8px]">
                    {!!e.canDeleteCleared && (
                      <button
                        className="zt-btn [height:32px] [margin-bottom:6px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                        type="button"
                        onClick={e.deleteCleared}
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
                          <path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6" />
                        </svg>
                        Delete all cleared
                      </button>
                    )}
                    <button
                      className="zt-btn [height:32px] [margin-bottom:6px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                      type="button"
                      onClick={e.markAllRead}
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
                        <path d="m2 12 5 5L18 6" />
                        <path d="m12 16 1 1L22 8" />
                      </svg>
                      {`
Mark all as read
`}
                    </button>
                    {!!e.canClearAll && (
                      <Fragment>
                        <button
                          className="zt-btn [height:32px] [margin-bottom:6px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                          type="button"
                          onClick={e.ibClearAll}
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
                            <path d="m5 12 5 5 9-10" />
                          </svg>
                          {`
Clear all
`}
                        </button>
                      </Fragment>
                    )}
                  </div>
                </div>
                <div className="zt-scroll grow min-h-0 overflow-y-auto flex flex-col [gap:20px] [padding-bottom:8px]">
                  {(e.sections || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <div className="flex flex-col [gap:8px]">
                        <div className="[font-size:13px] font-semibold [color:#374151]">
                          {t.label}
                        </div>
                        <div className="[border:1px_solid_#EEF0F3] [border-radius:12px] overflow-hidden [background:#FFFFFF]">
                          {(t.items || []).map((a, i) => (
                            <Fragment key={a.id ?? i}>
                              <div
                                className={(a.wrap ? "min-h-[52px] py-2" : "[height:52px]") + " zt-inbox-note zt-inbox-layout zt-note relative box-border [padding-inline:16px] grid [grid-template-columns:18px_minmax(0,_320px)_minmax(0,_1fr)_150px] [gap:14px] items-center cursor-pointer"}
                                style={{
                                  borderBottom: a.border,
                                  background: a.bg,
                                }}
                                role="button"
                                tabIndex={0}
                                data-nav-row={"inbox-" + (a.id ?? i)}
                                onClick={a.open}
                                onKeyDown={a.key}
                                aria-label={a.aria}
                              >
                                <span
                                  className="[width:14px] [height:14px] box-border [border-radius:50%] flex items-center justify-center"
                                  style={{
                                    border: "2px solid " + (a.statusColor ?? ""),
                                    background: a.statusFill,
                                  }}
                                  data-tip={a.statusLabel}
                                >
                                  {!!a.isDone && (
                                    <Fragment>
                                      <svg
                                        width="8"
                                        height="8"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="#FFFFFF"
                                        strokeWidth="4"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        aria-hidden="true"
                                      >
                                        <path d="m5 12 5 5 9-10" />
                                      </svg>
                                    </Fragment>
                                  )}
                                </span>
                                <span
                                  className="[font-size:14px] whitespace-nowrap overflow-hidden text-ellipsis"
                                  style={{
                                    fontWeight: a.titleWeight,
                                    color: a.titleColor,
                                  }}
                                >
                                  {a.task}
                                </span>
                                <span className="min-w-0 flex items-center [gap:10px]">
                                  <span
                                    className="[width:24px] [height:24px] shrink-0 [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center"
                                    style={{
                                      opacity: a.avOpacity,
                                      background: a.avBg,
                                      color: a.avFg,
                                    }}
                                  >
                                    {a.initials}
                                  </span>
                                  <span
                                    className={"min-w-0 [font-size:14px] " + (a.wrap ? "[overflow-wrap:anywhere]" : "whitespace-nowrap overflow-hidden text-ellipsis")}
                                    style={{
                                      color: a.msgColor,
                                    }}
                                  >
                                    <span
                                      className="font-medium"
                                      style={{
                                        color: a.whoColor,
                                      }}
                                    >
                                      {a.who}
                                    </span>
                                    {" " + (a.pre ?? "")}
                                    <span
                                      style={{
                                        color: a.hlColor,
                                      }}
                                    >
                                      {a.hl}
                                    </span>
                                    {a.post}
                                  </span>
                                </span>
                                <span
                                  className="zt-time [justify-self:end] [font-size:13px] whitespace-nowrap"
                                  style={{
                                    color: a.timeColor,
                                  }}
                                >
                                  {a.time}
                                </span>
                                <div className="zt-actions absolute [right:12px] [top:9px] flex items-center [gap:6px]">
                                  <button
                                    className="zt-icon [width:32px] [height:32px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                                    type="button"
                                    onClick={a.toggleRead}
                                    aria-label={a.readLabel}
                                    data-tip={a.readLabel}
                                  >
                                    {!!a.isUnreadIcon && (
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
                                          <rect x="3" y="5" width="18" height="14" rx="2" />
                                          <path d="m3 7 9 6 9-6" />
                                        </svg>
                                      </Fragment>
                                    )}
                                    {!!a.isReadIcon && (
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
                                          <path d="M3 10v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9" />
                                          <path d="M3 10l9-7 9 7" />
                                          <path d="m3 10 9 6 9-6" />
                                        </svg>
                                      </Fragment>
                                    )}
                                  </button>
                                  <button
                                    className="zt-clearbtn [height:32px] flex items-center [gap:6px] [padding:0_12px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold cursor-pointer whitespace-nowrap"
                                    style={{
                                      background: a.clearBg,
                                      color: a.clearFg,
                                    }}
                                    type="button"
                                    onClick={a.clear}
                                    aria-label={a.clearLabel}
                                  >
                                    {!!a.notCleared && (
                                      <Fragment>
                                        <svg
                                          width="15"
                                          height="15"
                                          viewBox="0 0 24 24"
                                          fill="none"
                                          stroke="currentColor"
                                          strokeWidth="2.6"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                          aria-hidden="true"
                                        >
                                          <path d="m5 12 5 5 9-10" />
                                        </svg>
                                      </Fragment>
                                    )}
                                    {!!a.cleared && (
                                      <Fragment>
                                        <svg
                                          width="15"
                                          height="15"
                                          viewBox="0 0 24 24"
                                          fill="none"
                                          stroke="currentColor"
                                          strokeWidth="2.2"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                          aria-hidden="true"
                                        >
                                          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                                          <path d="M3 3v5h5" />
                                        </svg>
                                      </Fragment>
                                    )}
                                    <span className="zt-clear-label">{a.clearLabel ?? ""}</span>
                                  </button>
                                </div>
                              </div>
                            </Fragment>
                          ))}
                        </div>
                      </div>
                    </Fragment>
                  ))}
                  {!!e.listEmpty && (
                    <Fragment>
                      <div className="[padding:80px_24px] flex flex-col items-center [gap:8px] text-center">
                        <svg
                          width="32"
                          height="32"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="#9CA3AF"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M22 12h-6l-2 3h-4l-2-3H2" />
                          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                        </svg>
                        <span className="[font-size:15px] font-semibold [color:#111827]">
                          {e.emptyTitle}
                        </span>
                        <span className="[font-size:13px] [color:#6B7280]">{e.emptyText}</span>
                      </div>
                    </Fragment>
                  )}
                </div>
              </Fragment>
            )}
            {cv && (
              <Fragment>
                <div className="zt-inbox-thread grow min-h-0 flex [gap:16px]">
                  <div className="zt-inbox-thread-nav flex flex-col [gap:8px] shrink-0">
                    <button
                      className="zt-icon [width:34px] [height:34px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={cv.back}
                      aria-label="Back to Inbox"
                      data-tip="Back to Inbox"
                    >
                      <svg
                        width="17"
                        height="17"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M19 12H5" />
                        <path d="m12 19-7-7 7-7" />
                      </svg>
                    </button>
                    <div className="flex flex-col [border:1px_solid_#E5E7EB] [border-radius:8px] overflow-hidden [background:#FFFFFF]">
                      <button
                        className="zt-icon [width:32px] [height:30px] [border:0] [border-bottom:1px_solid_#E5E7EB] [background:transparent] flex items-center justify-center cursor-pointer [padding:0]"
                        style={{
                          color: cv.prevColor,
                        }}
                        type="button"
                        onClick={cv.prev}
                        disabled={cv.noPrev}
                        aria-label="Previous notification"
                        data-tip="Previous"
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
                          <path d="m6 15 6-6 6 6" />
                        </svg>
                      </button>
                      <button
                        className="zt-icon [width:32px] [height:30px] [border:0] [background:transparent] flex items-center justify-center cursor-pointer [padding:0]"
                        style={{
                          color: cv.nextColor,
                        }}
                        type="button"
                        onClick={cv.next}
                        disabled={cv.noNext}
                        aria-label="Next notification"
                        data-tip="Next"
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
                          <path d="m6 9 6 6 6-6" />
                        </svg>
                      </button>
                    </div>
                  </div>
                  <div className="zt-inbox-thread-main grow min-w-0 min-h-0 flex flex-col [gap:14px]">
                    <div className="zt-inbox-thread-header flex [align-items:flex-start] justify-between [gap:16px]">
                      <div className="min-w-0 flex flex-col [gap:4px]">
                        <span className="[font-size:12px] [color:#6B7280]">
                          {(cv.workspace ?? "") + " / " + (cv.project ?? "")}
                        </span>
                        <button
                          className="zt-name flex items-center [gap:8px] [border:0] [background:transparent] [padding:0] font-sans [font-size:16px] font-semibold [color:#111827] text-left cursor-pointer"
                          type="button"
                          onClick={cv.openTask}
                        >
                          <span
                            className="[width:14px] [height:14px] shrink-0 box-border [border-radius:50%]"
                            style={{
                              border: "2px solid " + (cv.statusColor ?? ""),
                              background: cv.statusFill,
                            }}
                          />
                          {`
${cv.task ?? ""}
`}
                        </button>
                      </div>
                      <div className="flex items-center [gap:8px] shrink-0">
                        <button
                          className="zt-btn [height:34px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                          type="button"
                          onClick={cv.openTask}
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
                            <rect x="3" y="3" width="18" height="18" rx="4" />
                            <path d="m8.5 12 2.5 2.5 4.5-5" />
                          </svg>
                          <span className="zt-open-label">Open task</span>
                        </button>
                        <button
                          className="zt-icon [width:34px] [height:34px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
                          type="button"
                          onClick={cv.markUnread}
                          aria-label="Mark as unread"
                          data-tip="Mark as unread"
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
                            <path d="M3 10v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9" />
                            <path d="M3 10l9-7 9 7" />
                            <path d="m3 10 9 6 9-6" />
                          </svg>
                        </button>
                        <button
                          className="zt-clearbtn [height:34px] flex items-center [gap:6px] [padding:0_14px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold cursor-pointer"
                          style={{
                            background: cv.clearBg,
                            color: cv.clearFg,
                          }}
                          type="button"
                          onClick={cv.clear}
                          aria-label={cv.clearLabel}
                        >
                          {!!cv.notCleared && (
                            <svg
                              width="15"
                              height="15"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.6"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="m5 12 5 5 9-10" />
                            </svg>
                          )}
                          {!!cv.cleared && (
                            <svg
                              width="15"
                              height="15"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              aria-hidden="true"
                            >
                              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                              <path d="M3 3v5h5" />
                            </svg>
                          )}
                          <span className="zt-clear-label">{cv.clearLabel ?? ""}</span>
                        </button>
                      </div>
                    </div>
                    <div
                      className="zt-scroll zt-inbox-thread-scroll grow min-h-0 overflow-y-auto flex flex-col [gap:12px] [padding-right:4px]"
                      ref={thRef}
                      onScroll={(ev) => {
                        const el = ev.currentTarget;
                        thEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                      }}
                    >
                      {cv.synthetic.map((t) => (
                        // A task notification with no comments yet: its message (Base:12447-12467).
                        <div
                          key={t.id}
                          id={t.anchor}
                          className="zt-comment [border-radius:12px] [background:#FFFFFF] [padding:18px_20px] flex flex-col [gap:10px]"
                          style={{
                            border: "1px solid " + (t.border ?? ""),
                          }}
                        >
                          <div className="zt-comment-meta flex items-center [gap:10px]">
                            <span
                              className="[width:30px] [height:30px] shrink-0 [border-radius:50%] [font-size:11px] font-bold flex items-center justify-center"
                              style={{
                                background: t.avBg,
                                color: t.avFg,
                              }}
                            >
                              {t.photo ? (
                                // eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup (InboxView.jsx:590)
                                <img className="h-full w-full rounded-full object-cover" src={t.photo} alt="" />
                              ) : (
                                t.initials
                              )}
                            </span>
                            <span className="min-w-0 truncate text-[13px] font-semibold text-[#111827]">{t.who}</span>
                            <time className="ml-auto shrink-0 text-[12px] text-[#9CA3AF] whitespace-nowrap" dateTime={t.timeISO}>
                              {t.time}
                            </time>
                          </div>
                          <RichText value={t.text} className="text-[14px] leading-[21px] text-[#374151]" />
                        </div>
                      ))}
                      {(cv.thread || []).map((t, n) => (
                        <Fragment key={t.id ?? n}>
                          <div
                            id={t.anchor}
                            className="zt-comment [border-radius:12px] [background:#FFFFFF] [padding:18px_20px] flex flex-col [gap:10px]"
                            style={{
                              border: "1px solid " + (t.border ?? ""),
                            }}
                          >
                            <div className="zt-comment-meta flex items-center [gap:10px]">
                              <span
                                className="[width:30px] [height:30px] shrink-0 [border-radius:50%] [font-size:11px] font-bold flex items-center justify-center"
                                style={{
                                  background: t.avBg,
                                  color: t.avFg,
                                }}
                              >
                                {t.photo ? (
                                  // eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup (InboxView.jsx:590)
                                  <img
                                    className="h-full w-full rounded-full object-cover"
                                    src={t.photo}
                                    alt=""
                                  />
                                ) : (
                                  t.initials
                                )}
                              </span>
                              <span className="min-w-0 truncate text-[13px] font-semibold text-[#111827]">
                                {t.who}
                              </span>
                              {!!t.startedBy && <span className="min-w-0 truncate text-[12px] text-[#6B7280]">{t.startedBy}</span>}
                              <time
                                className="ml-auto shrink-0 text-[12px] text-[#9CA3AF] whitespace-nowrap"
                                dateTime={t.timeISO}
                                data-tip={t.timeTooltip}
                                tabIndex={t.timeTooltip ? 0 : undefined}
                              >
                                {(t.time ?? "") + (t.editedTag ?? "")}
                              </time>
                              <button
                                className="zt-icon [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                                style={{
                                  background: t.moreBg,
                                }}
                                type="button"
                                onClick={t.openMenu}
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
                            <ReplyQuote c={t} />
                            {!!t.editing && (
                              <Fragment>
                                <div className="flex flex-col [gap:8px]">
                                  <Editor
                                    editorKey={t.anchor}
                                    className="min-h-[64px] zt-valin w-full box-border [border:1px_solid_#0091FF] [border-radius:8px] [padding:10px_12px] font-sans [font-size:14px] [line-height:21px] [color:#111827]  outline-none [background:#FFFFFF]"
                                    value={t.editText}
                                    onChange={t.setEdit}
                                    onKeyDown={t.editKey}
                                    aria-label="Edit comment"
                                    autoFocus={true}
                                    uploadImage={dt?.uploadEditImage}
                                    mentions={dt?.mentionPeople}
                                  />
                                  <div className="flex [justify-content:flex-end] [gap:8px]">
                                    <button
                                      className="zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                                      type="button"
                                      onClick={t.cancelEdit}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      className="[height:32px] [padding:0_14px] [border:0] [border-radius:8px] [background:#0070C9] font-sans [font-size:13px] font-semibold [color:#FFFFFF] cursor-pointer"
                                      type="button"
                                      onClick={t.saveEdit}
                                    >
                                      Save
                                    </button>
                                  </div>
                                </div>
                              </Fragment>
                            )}
                            {!!t.notEditing && !!t.hasText && (
                              <RichText
                                value={t.text}
                                className="text-[14px] leading-[21px] text-[#374151]"
                              />
                            )}
                            <CommentFiles c={t} />
                            <div className="flex items-center [gap:6px]">
                              <button
                                className="zt-like [height:28px] flex items-center [gap:6px] [padding:0_10px] [border-radius:999px] font-sans [font-size:12px] font-semibold cursor-pointer"
                                style={{
                                  border: "1px solid " + (t.likeBorder ?? ""),
                                  background: t.likeBg,
                                  color: t.likeColor,
                                }}
                                type="button"
                                onClick={t.like}
                                aria-pressed={t.likedStr}
                                aria-label={t.likeLabel}
                                data-tip={t.likedBy}
                              >
                                <svg
                                  width="15"
                                  height="15"
                                  viewBox="0 0 24 24"
                                  fill={t.likeFill}
                                  stroke={t.likeStroke}
                                  strokeWidth="1.8"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M7 10v12"
                                    stroke={t.likeCuff}
                                    strokeWidth={t.likeCuffW}
                                  />
                                  <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
                                </svg>
                                <span>{t.likeText}</span>
                              </button>
                              <ReplyButton c={t} />
                            </div>
                          </div>
                        </Fragment>
                      ))}
                    </div>
                    {dt && (
                    <div className="zt-inbox-composer shrink-0 [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF] flex flex-col">
                      <ReplyBar d={dt} />
                      <Editor
                        data-rte="ib-reply"
                        editorKey={cv.editorKey}
                        className="min-h-[64px]  [border:0] outline-none [border-radius:12px] [padding:12px_14px_4px] font-sans [font-size:14px] [line-height:20px] [color:#111827] [background:transparent]"
                        aria-label="Write a reply"
                        placeholder={cv.replyHint}
                        value={dt.draft}
                        onChange={dt.typeDraft}
                        mentions={dt.mentionPeople}
                        uploadImage={dt.uploadCommentImage}
                        onKeyDown={(ev) => {
                          // Sending scrolls to your message.
                          if (ev.key === "Enter" && !ev.shiftKey && !("nativeEvent" in ev ? ev.nativeEvent : ev).isComposing) {
                            thEnd.current = true;
                          }
                          dt.draftKey(ev);
                        }}
                      />
                      <ComposerFiles d={dt} editor='[data-rte="ib-reply"]' />
                      <div className="flex items-center justify-between [gap:8px] [padding:6px_8px_8px]">
                        <span className="flex items-center [gap:4px] min-w-0">
                          <button
                            className="zt-icon [width:30px] [height:30px] shrink-0 [border:0] [border-radius:8px] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]"
                            style={{
                              background: e.cf.btnBgIb,
                            }}
                            type="button"
                            onClick={e.cf.openMenuIb}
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
                          <ComposerAttachButton d={dt} />
                          <span className="zt-composer-hint [margin-left:4px] [font-size:12px] [color:#9CA3AF] whitespace-nowrap overflow-hidden text-ellipsis">
                            Shift + Enter for new line
                          </span>
                        </span>
                        <button
                          className="[height:32px] shrink-0 [padding:0_14px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold cursor-pointer"
                          style={{
                            background: dt.sendBg,
                          }}
                          type="button"
                          onClick={(ev) => {
                            thEnd.current = true;
                            dt.send(ev);
                          }}
                        >
                          Reply
                        </button>
                      </div>
                    </div>
                    )}
                  </div>
                </div>
              </Fragment>
            )}
          </main>
        </Fragment>
      )}
    </Fragment>
  );
}

