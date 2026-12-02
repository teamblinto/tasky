"use client";

// Prototype components/views/NoteMoreMenu.jsx, NoteProjectMenu.jsx and
// components/NoteColorPopover.jsx: a note's ⋯ menu, its "Add to project"
// menu and its colour popover. Markup, class strings and copy verbatim.
import { useRef, type ReactNode } from "react";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { ProjectSearchList } from "@/ui/ProjectSearch";
import type { Shell } from "@/ui/shell/types";
import type { NoteVals } from "./notesValues";

/** A menu item's 16px line icon (as in the other ⋯ menus). */
function MenuIcon({ children }: { children: ReactNode }) {
  return (
    <svg className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

const ITEM = "zt-opt flex h-[34px] w-full items-center gap-2.5 rounded-md border-0 bg-white px-2 text-left text-[13px] text-[#374151] cursor-pointer";

export function NoteMoreMenu({ v: e, nb }: { v: Shell; nb: NoteVals }) {
  const { ref: mRef, style: mStyle } = usePopoverPosition(nb.moreAnchor, nb.moreOpen, "above");
  const onKeyDown = useMenuKeys(mRef, { close: e.closeMenus, trigger: nb.moreAnchor, open: nb.moreOpen });
  if (!nb.moreOpen) return null;
  return (
    <div
      ref={mRef}
      style={mStyle}
      className="zt-popover absolute z-[60] w-[164px] rounded-[10px] border border-[#E5E7EB] bg-white p-1 shadow-lg font-sans"
      role="menu"
      aria-label="Note options"
      onClick={e.stop}
      onKeyDown={onKeyDown}
    >
      {/* "Link copied" for a moment; a personal note's link shares it (its tooltip says so). */}
      <button className={`${ITEM} disabled:opacity-40`} style={{ color: nb.copyFg }} type="button" role="menuitem" disabled={!nb.canCopyNote} onClick={nb.copyNoteLink} data-tip={nb.copyTip}>
        <MenuIcon>
          <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
          <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
        </MenuIcon>
        {nb.copyLabel}
      </button>
      {!!nb.canUnshare && (
        <button className={ITEM} type="button" role="menuitem" onClick={nb.unshareNote} data-tip="Its link stops working for others">
          <MenuIcon>
            <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
            <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
            <path d="m4 4 16 16" />
          </MenuIcon>
          Stop sharing
        </button>
      )}
      {/* Not for the composer's unsaved note. */}
      {!!nb.canDuplicateNote && (
        <button className={ITEM} type="button" role="menuitem" onClick={nb.duplicateNote}>
          <MenuIcon>
            <rect x="8" y="8" width="13" height="13" rx="2" />
            <path d="M4 16V5a1 1 0 0 1 1-1h11" />
          </MenuIcon>
          Make a copy
        </button>
      )}
      {/* Project notes: only their author, owners and managers delete them. */}
      {nb.canDeleteNote !== false && (
        <button className="zt-opt flex h-[34px] w-full items-center gap-2.5 rounded-md border-0 bg-white px-2 text-left text-[13px] text-[#B91C1C] cursor-pointer" type="button" role="menuitem" onClick={nb.deleteNote}>
          <MenuIcon>
            <path d="M4 7h16" />
            <path d="M10 11v6M14 11v6" />
            <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
            <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
          </MenuIcon>
          Delete note
        </button>
      )}
    </div>
  );
}

export function NoteProjectMenu({ v: e, nb }: { v: Shell; nb: NoteVals }) {
  if (!nb.projOpen) return null;
  return (
    <div
      className="zt-popover absolute [z-index:50] [width:240px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
      style={{ left: nb.popLeft, top: nb.popTop, bottom: nb.popBottom }}
      role="menu"
      aria-label="Add to project"
      onClick={e.stop}
    >
      <ProjectSearchList
        groups={nb.projSpaces}
        maxHeight="240px"
        row={(n, a) => (
          <button
            className="zt-opt [height:32px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#374151] text-left cursor-pointer"
            {...a}
            type="button"
            role="menuitemradio"
            aria-checked={n.checkedStr}
            onClick={n.pick}
          >
            <svg className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <path d="M7 8h10M7 12h10M7 16h6" />
            </svg>
            <span className="grow min-w-0 whitespace-nowrap overflow-hidden text-ellipsis">{n.name}</span>
            {!!n.checked && (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0070C9" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m5 12 5 5 9-10" />
              </svg>
            )}
          </button>
        )}
      />
      <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
      <button
        className="zt-opt [height:32px] flex items-center [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] [color:#6B7280] text-left cursor-pointer"
        type="button"
        role="menuitem"
        onClick={nb.clearProject}
      >
        No project
      </button>
    </div>
  );
}

export function NoteColorPopover({ v: e, nb }: { v: Shell; nb: NoteVals }) {
  const ref = useRef<HTMLDivElement | null>(null);
  // Arrow keys move between the colours (it opens on the current one).
  const onKeyDown = useMenuKeys(ref, { close: e.closeMenus, open: nb.colorOpen, view: `${nb.popLeft}:${nb.popTop}:${nb.popBottom}`, items: "button", grid: true });
  if (!nb.colorOpen) return null;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Note color"
      onClick={e.stop}
      onKeyDown={onKeyDown}
      className="zt-fluid-dialog zt-popover absolute z-[60] w-[300px] rounded-xl border border-solid border-[#E5E7EB] bg-white p-3 shadow-[0_12px_32px_rgba(17,24,39,0.12)]"
      style={{ left: nb.popLeft, top: nb.popTop, bottom: nb.popBottom }}
    >
      <div className="mb-3 text-xs font-semibold text-[#6B7280]">Note color</div>
      <div className="flex flex-wrap gap-2">
        {nb.colors.map((t) => (
          <button
            key={t.name}
            data-tip={t.name}
            aria-label={t.name}
            aria-pressed={t.on}
            onClick={t.pick}
            // Keyboard focus: the usual ring, dark so it differs from the current colour's blue one.
            className="size-8 cursor-pointer rounded-full border border-solid border-[#D1D5DB] focus-visible:[outline-color:#374151]!"
            style={{ background: t.bg, outline: t.on ? "2px solid #0091FF" : undefined, outlineOffset: 2 }}
          />
        ))}
      </div>
    </div>
  );
}
