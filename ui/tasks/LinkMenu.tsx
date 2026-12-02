"use client";

// Prototype components/views/LinkMenu.jsx: a link card's ⋯ menu (Edit, Copy
// link, Delete). Markup verbatim.
import { Fragment, useRef, type MouseEvent } from "react";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { IconLinkmenu, IconPencil, IconTrash } from "@/ui/icons";
import type { LkmVals } from "./dialogValues";

export function LinkMenu({ v: e }: { v: { lkm: LkmVals; closeMenus: () => void; stop: (event: MouseEvent) => void } }) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = useMenuKeys(ref, { close: e.closeMenus, open: !!e.lkm.open });
  return (
    <Fragment>
      {!!e.lkm.open && (
        <Fragment>
          <div
            className="zt-popover absolute [z-index:60] [width:180px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:6px] flex flex-col [gap:2px] font-sans"
            style={{
              left: e.lkm.left,
              top: e.lkm.top,
            }}
            ref={ref}
            role="menu"
            aria-label="Link options"
            onClick={e.stop}
            onKeyDown={onKeyDown}
          >
            <button
              className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={e.lkm.edit}
            >
              <IconPencil />
              Edit
            </button>
            <button
              className="zt-opt [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium text-left cursor-pointer"
              style={{
                color: e.lkm.copyFg,
              }}
              type="button"
              role="menuitem"
              onClick={e.lkm.copy}
            >
              <IconLinkmenu />
              {e.lkm.copyLabel}
            </button>
            <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
            <button
              className="zt-opt zt-danger [height:34px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={e.lkm.remove}
            >
              <IconTrash />
              Delete
            </button>
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}
