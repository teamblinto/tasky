"use client";

// Prototype components/views/SubtaskMenu.jsx: a task row's ⋯ menu (copy link,
// new tab, rename, change status, Priority List, "Move to" with its project
// search submenu, convert, delete). Markup, class strings and copy verbatim.
import { Fragment, useState } from "react";
import { createPortal } from "react-dom";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { ProjectSearchList, type SearchGroup } from "@/ui/ProjectSearch";
import {
  IconBackToTaskOptions,
  IconBoard2,
  IconCheck,
  IconChevronRight2,
  IconCircle2,
  IconConvertToParentTask,
  IconConvertToSubtask,
  IconPencil,
  IconSubtaskmenu,
  IconSubtaskmenu2,
  IconTrash,
} from "@/ui/icons";
import type { SmMoveProject, SubtaskMenuVals } from "./dashTypes";

function MoveTaskSubmenu({
  anchor: e,
  spaces: t,
  back: n,
}: {
  anchor: HTMLElement | null;
  spaces: SearchGroup<SmMoveProject>[];
  back: () => void;
}) {
  const { ref: aRef, style: aStyle } = usePopoverPosition(e, "move", "side");
  const i = e?.closest("[data-zt-root]");
  if (i) {
    return createPortal(
      <div
        ref={aRef}
        className="zt-popover absolute [z-index:61] [width:220px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
        style={aStyle}
        role="menu"
        aria-label="Move to project"
      >
        <button
          type="button"
          className="zt-mobile-only zt-opt items-center gap-2 border-0 bg-transparent p-2 text-left font-sans text-sm text-[#374151]"
          onClick={n}
        >
          <IconBackToTaskOptions />
          Back to task options
        </button>
        <ProjectSearchList
          groups={t}
          visible={aStyle.visibility === "visible"}
          row={(l, c) => (
            <button
              className="zt-opt [height:32px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#374151] text-left cursor-pointer"
              {...c}
              type="button"
              role="menuitemradio"
              aria-checked={l.checkedStr}
              onClick={l.pick}
            >
              <IconBoard2 />
              <span className="grow min-w-0 whitespace-nowrap overflow-hidden text-ellipsis">
                {l.name}
              </span>
              {!!l.checked && (
                <Fragment>
                  <IconCheck />
                </Fragment>
              )}
            </button>
          )}
        />
      </div>,
      i,
    );
  } else {
    return null;
  }
}

function SubtaskMenu({ v: e }: { v: SubtaskMenuVals }) {
  // The "Move to" button, as state (not a ref) so the submenu can anchor to it while rendering.
  const [t, setT] = useState<HTMLButtonElement | null>(null);
  const { ref: nRef, style: nStyle } = usePopoverPosition(
    e.sm.open ? e.sm.anchor : null,
    [
      e.sm.open,
      e.sm.id,
      e.sm.showPrio,
      e.sm.showStatus,
      e.sm.canDuplicate,
      e.sm.isSub,
      e.sm.canMove,
      e.sm.canDel,
      e.sm.canConvert,
    ].join(":"),
    "auto-end",
  );
  // The "Move to" sub-menu's search field keeps its own keys (ProjectSearch).
  const onKeyDown = useMenuKeys(nRef, {
    close: e.closeMenus,
    trigger: e.sm.anchor,
    open: !!e.sm.open,
  });
  return (
    <Fragment>
      {!!e.sm.open && (
        <Fragment>
          <div
            ref={nRef}
            className="zt-popover absolute [z-index:60] [width:240px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
            style={nStyle}
            role="menu"
            aria-label="Task options"
            onClick={e.stop}
            onKeyDown={onKeyDown}
          >
            <div className="grid [grid-template-columns:1fr_1fr] [border:1px_solid_#E5E7EB] [border-radius:8px] overflow-hidden [margin-bottom:4px]">
              <button
                className="zt-opt [height:32px] [border:0] [background:transparent] font-sans [font-size:13px] font-medium cursor-pointer"
                style={{
                  color: e.sm.copyFg,
                }}
                type="button"
                role="menuitem"
                onClick={e.sm.copyLink}
                onMouseEnter={e.sm.closeMove}
              >
                {e.sm.copyLabel}
              </button>
              <button
                className="zt-opt [height:32px] [border:0] [border-left:1px_solid_#E5E7EB] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                type="button"
                role="menuitem"
                onClick={e.sm.newTab}
                onMouseEnter={e.sm.closeMove}
              >
                New tab
              </button>
            </div>
            <button
              className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={e.sm.rename}
              disabled={e.sm.readOnly}
              onMouseEnter={e.sm.closeMove}
            >
              <IconPencil />
              Rename
            </button>
            {!!e.sm.showStatus && (
              <button
                className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                onClick={e.sm.changeStatus}
                disabled={e.sm.readOnly}
                onMouseEnter={e.sm.closeMove}
              >
                <IconCircle2 />
                Change status
              </button>
            )}
            {!!e.sm.showPrio && (
              <Fragment>
                <button
                  className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                  type="button"
                  role="menuitem"
                  onClick={e.sm.togglePrio}
                  onMouseEnter={e.sm.closeMove}
                >
                  <IconSubtaskmenu />
                  {e.sm.prioLabel}
                </button>
              </Fragment>
            )}
            {!!e.sm.canDuplicate && (
              // New (docs/differences.md #117): the notes' "Make a copy" icon.
              <button
                className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                type="button"
                role="menuitem"
                onClick={e.sm.duplicate}
                onMouseEnter={e.sm.closeMove}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="8" y="8" width="13" height="13" rx="2" />
                  <path d="M4 16V5a1 1 0 0 1 1-1h11" />
                </svg>
                Duplicate task
              </button>
            )}
            <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
            {!!e.sm.canMove && (
              <Fragment>
                <div className="relative">
                  <button
                    ref={setT}
                    className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                    style={{
                      background: e.sm.moveBg,
                    }}
                    type="button"
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={e.sm.moveStr}
                    onClick={e.sm.toggleMove}
                    onMouseEnter={e.sm.openMove}
                  >
                    <IconSubtaskmenu2 />
                    <span className="grow">Move to</span>
                    <IconChevronRight2 />
                  </button>
                  {!!e.sm.move && (
                    <Fragment>
                      <MoveTaskSubmenu anchor={t} spaces={e.sm.spaces} back={e.sm.closeMove} />
                    </Fragment>
                  )}
                </div>
              </Fragment>
            )}
            {!!e.sm.canFollow && (
              // New (docs/differences.md #52): Follow / Unfollow, on the task detail's menu only.
              <button
                className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                type="button"
                role="menuitem"
                data-follow-item=""
                onClick={e.sm.toggleFollow}
                onMouseEnter={e.sm.closeMove}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
                {e.sm.followLabel}
              </button>
            )}
            {!!e.sm.canConvert && (
              <button
                className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                type="button"
                role="menuitem"
                onClick={e.sm.toSubtask}
                onMouseEnter={e.sm.closeMove}
              >
                <IconConvertToSubtask />
                Convert to subtask
              </button>
            )}
            {!!e.sm.isSub && (
              <Fragment>
                <button
                  className="zt-opt w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                  type="button"
                  role="menuitem"
                  onClick={e.sm.toParent}
                  onMouseEnter={e.sm.closeMove}
                >
                  <IconConvertToParentTask />
                  Convert to parent task
                </button>
              </Fragment>
            )}
            {!!e.sm.canDel && (
              <Fragment>
                <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
                <button
                  className="zt-opt zt-danger w-full [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                  type="button"
                  role="menuitem"
                  onClick={e.sm.remove}
                  onMouseEnter={e.sm.closeMove}
                >
                  <IconTrash />
                  Delete
                </button>
              </Fragment>
            )}
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}

export { SubtaskMenu };
