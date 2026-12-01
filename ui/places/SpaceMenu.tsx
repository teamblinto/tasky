"use client";

// Prototype components/views/SpaceMenu.jsx: a space, folder or project's ⋯
// menu (and the space's "+" menu), with "Move to…" and the delete confirm in
// the same popover. Markup, class strings and copy verbatim.
import { Fragment } from "react";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { ProjectSearchList } from "@/ui/ProjectSearch";
import type { Shell } from "@/ui/shell/types";

const OPT =
  "zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer";

function NewProjectIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {/* The project (board) icon, like "New folder" uses the folder icon. */}
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M7 8h10M7 12h10M7 16h6" />
    </svg>
  );
}

// A folder: a filled folder shape (projects use a board icon).
function FolderIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="#E5E7EB" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

type Open = Extract<Shell["spm"], { main: boolean }>;

export function SpaceMenu({ v: e }: { v: Shell }) {
  const m = e.spm as Open;
  const { ref: popRef, style: popStyle } = usePopoverPosition(m.anchor, `${m.confirm}:${m.canEdit}:${m.canFav}:${m.addMenu}:${m.moveOpen}`);
  const onKeyDown = useMenuKeys(popRef, { close: e.closeMenus, trigger: m.anchor, view: `${m.confirm}:${m.addMenu}:${m.moveOpen}` });
  return (
    <div
      className="zt-popover absolute [z-index:60] [width:232px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:6px] flex flex-col [gap:2px] font-sans"
      ref={popRef}
      style={popStyle}
      role="menu"
      aria-label={m.moveOpen ? m.moveTitle : "Options"}
      onClick={e.stop}
      onKeyDown={onKeyDown}
    >
      {!!m.addMenu && (
        <Fragment>
          {!!m.canNewProject && (
            <button className={OPT} type="button" role="menuitem" onClick={m.newProject}>
              <NewProjectIcon />
              New project
            </button>
          )}
          {!!m.canNewFolder && (
            <button className={OPT} type="button" role="menuitem" onClick={m.newFolder}>
              <FolderIcon />
              New folder
            </button>
          )}
        </Fragment>
      )}
      {!!m.moveOpen && (
        <Fragment>
          <span className="[padding:4px_8px_6px] [font-size:12px] font-semibold [color:#6B7280]">{m.moveTitle}</span>
          <ProjectSearchList
            groups={m.moveGroups}
            visible={!!m.moveOpen}
            maxHeight="240px"
            placeholder={m.moveSearch}
            emptyText="Nothing found"
            row={(n, a) => (
              <button
                className="zt-opt [height:32px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#374151] text-left cursor-pointer"
                {...a}
                type="button"
                role="menuitemradio"
                aria-checked={n.checkedStr as "true" | "false"}
                onClick={n.pick}
              >
                {!!n.isFolder && <FolderIcon size={14} />}
                <span className="grow min-w-0 whitespace-nowrap overflow-hidden text-ellipsis">{n.name}</span>
                {!!n.checked && (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0070C9" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                )}
              </button>
            )}
          />
        </Fragment>
      )}
      {!!m.main && (
        <Fragment>
          {m.canShare && (
            <button className={OPT} type="button" role="menuitem" onClick={m.share}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <circle cx="18" cy="5" r="3" />
                <circle cx="6" cy="12" r="3" />
                <circle cx="18" cy="19" r="3" />
                <path d="m9 10 6-3M9 14l6 3" />
              </svg>
              Share
            </button>
          )}
          {!!m.canEdit && (
            <button
              className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={m.rename}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
              </svg>
              Rename
            </button>
          )}
          {m.canCopy !== false && (
            <button
              className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              style={{ color: m.copyFg }}
              type="button"
              role="menuitem"
              onClick={m.copy}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
                <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
              </svg>
              {m.copyLabel}
            </button>
          )}
          {!!m.canFav && (
            <button
              className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={m.fav}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9Z" />
              </svg>
              {m.favLabel}
            </button>
          )}
          {!!m.canEdit && (
            <button
              className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={m.statuses}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="6" cy="7" r="2" />
                <circle cx="6" cy="17" r="2" />
                <path d="M11 7h9M11 17h9" />
              </svg>
              Edit task statuses
            </button>
          )}
          {!!m.canNewProject && (
            <button className={OPT} type="button" role="menuitem" onClick={m.newProject}>
              <NewProjectIcon />
              New project
            </button>
          )}
          {!!m.canNewFolder && (
            <button className={OPT} type="button" role="menuitem" onClick={m.newFolder}>
              <FolderIcon />
              New folder
            </button>
          )}
          {!!m.canMove && (
            <button className={OPT} type="button" role="menuitem" aria-haspopup="menu" onClick={m.move}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12h14" />
                <path d="m13 6 6 6-6 6" />
              </svg>
              Move to…
            </button>
          )}
          {!!m.canDel && (
            <Fragment>
              <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
              <button
                className="zt-opt zt-danger [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                type="button"
                role="menuitem"
                onClick={m.askDel}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 7h16" />
                  <path d="M10 11v6M14 11v6" />
                  <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
                  <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
                </svg>
                {m.delLabel}
              </button>
            </Fragment>
          )}
        </Fragment>
      )}
      {!!m.confirm && (
        <Fragment>
          <div className="[padding:8px_8px_4px] flex flex-col [gap:4px]">
            <span className="[font-size:14px] font-semibold [color:#111827]">{"Delete " + (m.name ?? "") + "?"}</span>
            <span className="[font-size:12px] [line-height:18px] [color:#6B7280]">{m.delNote}</span>
          </div>
          <div className="[padding:8px] flex [justify-content:flex-end] [gap:8px]">
            <button
              className="zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
              type="button"
              onClick={m.cancel}
            >
              Cancel
            </button>
            <button
              className="[height:32px] [padding:0_12px] [border:0] [border-radius:8px] [background:#DC2626] font-sans [font-size:13px] font-semibold [color:#FFFFFF] cursor-pointer"
              type="button"
              onClick={m.del}
            >
              Delete
            </button>
          </div>
        </Fragment>
      )}
    </div>
  );
}
