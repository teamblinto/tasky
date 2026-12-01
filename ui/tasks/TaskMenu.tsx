"use client";

// Prototype components/views/TaskMenu.jsx: a Priority List row's ⋯ menu
// ("Status ›" submenu, "Remove from list"). Markup, class strings and copy
// verbatim.
import { Fragment, useRef } from "react";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { IconCheck, IconChevronRight2, IconClock5, IconTrash } from "@/ui/icons";
import type { TaskMenuVals } from "./dashTypes";

function TaskMenu({ v: e }: { v: TaskMenuVals }) {
  const ref = useRef<HTMLDivElement>(null);
  // ↑ ↓ also walk the Status sub-menu while it's open.
  const onKeyDown = useMenuKeys(ref, {
    close: e.closeMenus,
    open: !!e.mm.open,
    view: e.mm.sub,
  });
  return (
    <Fragment>
      {!!e.mm.open && (
        <Fragment>
          <div
            className="zt-popover absolute [z-index:50] [width:220px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
            style={{
              left: e.mm.left,
              top: e.mm.top,
            }}
            ref={ref}
            role="menu"
            aria-label="Task options"
            onClick={e.stop}
            onKeyDown={onKeyDown}
          >
            <div className="relative">
              <button
                className="zt-opt w-full [height:36px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
                style={{
                  background: e.mm.subBg,
                }}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={e.mm.subStr}
                onClick={e.mm.toggleSub}
                onMouseEnter={e.mm.openSub}
              >
                <IconClock5 />
                <span className="grow">Status</span>
                <span
                  className="[height:22px] [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold flex items-center whitespace-nowrap"
                  style={{
                    background: e.mm.curBg,
                    color: e.mm.curFg,
                  }}
                >
                  {e.mm.curLabel}
                </span>
                <IconChevronRight2 />
              </button>
              {!!e.mm.sub && (
                <Fragment>
                  <div
                    className="zt-popover absolute [width:176px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px]"
                    style={{
                      left: e.mm.subLeft,
                      top: e.mm.subTop,
                      bottom: e.mm.subBottom,
                    }}
                    role="menu"
                    aria-label="Change status"
                  >
                    {(e.mm.statuses || []).map((t, n) => (
                      <Fragment key={t.id ?? n}>
                        <button
                          className="zt-opt [height:34px] flex items-center justify-between [gap:8px] [padding:0_8px] [border:0] [border-radius:6px] font-sans cursor-pointer"
                          style={{
                            background: t.rowBg,
                          }}
                          type="button"
                          role="menuitemradio"
                          aria-checked={t.checkedStr}
                          onClick={t.pick}
                        >
                          <span
                            className="[height:22px] [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold flex items-center"
                            style={{
                              background: t.bg,
                              color: t.fg,
                            }}
                          >
                            {t.label}
                          </span>
                          {!!t.checked && (
                            <Fragment>
                              <IconCheck />
                            </Fragment>
                          )}
                        </button>
                      </Fragment>
                    ))}
                  </div>
                </Fragment>
              )}
            </div>
            <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
            <button
              className="zt-opt zt-danger [height:36px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
              type="button"
              role="menuitem"
              onClick={e.mm.remove}
              onMouseEnter={e.mm.closeSub}
            >
              <IconTrash />
              {`
Remove from list
`}
            </button>
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}

export { TaskMenu };
