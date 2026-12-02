"use client";

// Prototype components/views/CommentMenu.jsx: a comment's ⋯ menu (Reply,
// Copy link, Edit comment, Delete comment). Markup, classes and copy
// verbatim. Values: ui/tasks/detailValues.ts (cmm); the server enforces who
// may edit and delete (security.md F4).
import { Fragment, useRef, type MouseEvent } from "react";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import type { CmmVals } from "./detailValues";

export function CommentMenu({ v: e }: { v: { cmm: CmmVals; closeMenus: () => void; stop: (event: MouseEvent) => void } }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = useMenuKeys(ref, { close: e.closeMenus, open: !!e.cmm.open });
  return (
    <Fragment>
      {!!e.cmm.open && (
        <Fragment>
          <div
            className="zt-popover absolute [z-index:70] [width:200px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:6px] flex flex-col [gap:2px] font-sans"
            style={{
              left: e.cmm.left,
              top: e.cmm.top,
            }}
            ref={ref}
            role="menu"
            aria-label="Comment options"
            onClick={e.stop}
            onKeyDown={onKeyDown}
          >
            {!!e.cmm.canReply && (
              <button
                className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                type="button"
                role="menuitem"
                aria-label="Reply to this comment"
                onClick={e.cmm.reply}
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
                  <path d="M9 14 4 9l5-5" />
                  <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
                </svg>
                Reply
              </button>
            )}
            <button
              className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={e.cmm.copy}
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
                <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
                <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
              </svg>
              {e.cmm.copyLabel}
            </button>
            {!!e.cmm.canEdit && (
              <button
                className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                type="button"
                role="menuitem"
                onClick={e.cmm.edit}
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
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                </svg>
                Edit comment
              </button>
            )}
            {!!e.cmm.canDel && (
              <Fragment>
                <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
                {/* Deletes straight away; the Undo toast can put it back. */}
                <button
                  className="zt-opt zt-danger [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                  type="button"
                  role="menuitem"
                  onClick={e.cmm.del}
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
                    <path d="M4 7h16" />
                    <path d="M10 11v6M14 11v6" />
                    <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
                    <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
                  </svg>
                  Delete comment
                </button>
              </Fragment>
            )}
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}

