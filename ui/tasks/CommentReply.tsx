"use client";

// Prototype components/views/CommentReply.jsx: the quote above a reply, the
// round Reply button and the composer's "Replying to …" bar. Markup verbatim.
import { Fragment } from "react";
import type { DtComment, DtVals } from "./detailValues";

function ReplyIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

/** The quoted comment above a reply; picks out the original when clicked. */
export function ReplyQuote({ c: e }: { c: DtComment }) {
  if (!e.isReply) {
    return null;
  }
  return (
    <Fragment>
      {e.replyFound ? (
        <button
          className="zt-reply-quote flex items-center [gap:6px] min-w-0 w-full box-border text-left [border:0] [border-left:2px_solid_#D1D5DB] [border-radius:0_6px_6px_0] [background:#F9FAFB] [padding:4px_8px] font-sans [font-size:12px] [line-height:17px] [color:#6B7280] cursor-pointer"
          type="button"
          onClick={e.replyJump}
          aria-label={e.replyJumpLabel}
          data-tip="Show original comment"
        >
          <ReplyIcon />
          <span className="shrink-0 max-w-[45%] truncate font-semibold [color:#4B5563]">
            {e.replyWho}:
          </span>
          <span className="min-w-0 truncate">{e.replySnippet}</span>
        </button>
      ) : (
        <div className="flex items-center [gap:6px] min-w-0 [border-left:2px_solid_#E5E7EB] [border-radius:0_6px_6px_0] [background:#F9FAFB] [padding:4px_8px] [font-size:12px] [line-height:17px] [color:#9CA3AF]">
          <ReplyIcon />
          <span className="min-w-0 truncate">Original comment was deleted</span>
        </div>
      )}
    </Fragment>
  );
}

/** Small round reply button next to Like; shows on hover (always on touch screens). */
export function ReplyButton({ c: e }: { c: DtComment }) {
  if (!e.canReply) {
    return null;
  }
  return (
    <button
      className="zt-like zt-creply [width:28px] [height:28px] flex items-center justify-center [padding:0] [border:1px_solid_#E5E7EB] [border-radius:999px] [background:#FFFFFF] [color:#6B7280] cursor-pointer"
      type="button"
      onClick={e.reply}
      aria-label={e.replyLabel}
      data-tip="Reply"
    >
      <ReplyIcon size={14} />
    </button>
  );
}

/** "Replying to …" above a comment composer; announced when it appears. */
export function ReplyBar({ d: e }: { d: Pick<DtVals, "replying" | "replyWho" | "replySnippet" | "cancelReply"> }) {
  return (
    <div aria-live="polite">
      {!!e.replying && (
        <div className="flex items-center [gap:8px] [margin:8px_8px_0] [padding:6px_4px_6px_10px] [border-left:2px_solid_#0091FF] [border-radius:0_6px_6px_0] [background:#F9FAFB] [font-size:12px] [line-height:17px] min-w-0">
          <span className="min-w-0 grow flex flex-col">
            <span className="truncate font-semibold [color:#374151]">
              Replying to {e.replyWho}
            </span>
            <span className="truncate [color:#6B7280]">{e.replySnippet}</span>
          </span>
          <button
            className="zt-icon [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={e.cancelReply}
            aria-label="Cancel reply"
            data-tip="Cancel reply"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}

