"use client";

// Prototype components/views/MyTasksOptionsMenu.jsx: the task list toolbar's
// Group / Sort menu. Markup, class strings and copy verbatim; the inline SVG
// is ui/icons.tsx's.
import { Fragment, useRef } from "react";
import { IconCheck3 } from "@/ui/icons";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import type { MyTasksOptionsMenuVals } from "./filterTypes";

// The toolbar button (Group or Sort) that opened this menu.
const toolbarButton = () =>
  document.querySelector<HTMLElement>('[data-zt-group-btn][aria-expanded="true"]') ||
  document.querySelector<HTMLElement>("[data-zt-group-btn]");

// Group menu for the task list toolbar (My Tasks, Managed by Me, project
// lists): the default choice is marked, and a "Reset" link in the header
// goes back to it (like the filter panel).
export function MyTasksOptionsMenu({ v: e }: { v: MyTasksOptionsMenuVals }) {
  const ref = useRef<HTMLDivElement>(null);
  // Opens on the checked option; Tab / Escape / picking one returns focus
  // to the toolbar button.
  const onKeyDown = useMenuKeys(ref, {
    close: e.mt.closeOpt,
    trigger: toolbarButton,
    view: e.mt.optTitle,
  });
  return (
    <Fragment>
      {!!e.mt.optOpen && (
        <Fragment>
          <div
            className="zt-popover absolute [z-index:50] [width:228px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
            ref={ref}
            style={{
              left: e.mt.optLeft,
              top: e.mt.optTop,
            }}
            role="menu"
            aria-label={e.mt.optTitle}
            onClick={e.stop}
            onKeyDown={onKeyDown}
          >
            {(e.mt.optSections || []).map((s, k) => (
              <div className="flex flex-col [gap:2px]" role="group" aria-label={s.title} key={s.title ?? k}>
                <div
                  className="flex items-center justify-between [gap:8px] [padding:2px_2px_2px_8px]"
                  style={{
                    borderTop: k ? "1px solid #F3F4F6" : undefined,
                    marginTop: k ? "4px" : undefined,
                    paddingTop: k ? "8px" : undefined,
                  }}
                >
                  <span
                    className="[font-size:11px] font-semibold [letter-spacing:0.04em] [text-transform:uppercase] [color:#9CA3AF]"
                    aria-hidden="true"
                  >
                    {s.title}
                  </span>
                  {/* Same "Reset" link as the filter panel. */}
                  {!!s.reset && (
                    <button
                      className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#0070C9] cursor-pointer"
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      onClick={s.reset}
                    >
                      Reset
                    </button>
                  )}
                </div>
                {(s.opts || []).map((t, n) => (
                  <Fragment key={t.id ?? n}>
                    <button
                      className="zt-opt [height:34px] flex items-center justify-between [gap:8px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#374151] text-left cursor-pointer whitespace-nowrap"
                      style={{
                        background: t.rowBg,
                      }}
                      type="button"
                      role="menuitemradio"
                      aria-checked={t.checkedStr}
                      tabIndex={-1}
                      onClick={t.pick}
                    >
                      <span className="min-w-0 truncate">
                        {t.label}
                        {!!t.isDefault && (
                          <span className="[margin-left:6px] [color:#9CA3AF]">(default)</span>
                        )}
                      </span>
                      {!!t.checked && (
                        <Fragment>
                          <IconCheck3 />
                        </Fragment>
                      )}
                    </button>
                  </Fragment>
                ))}
              </div>
            ))}
          </div>
        </Fragment>
      )}
    </Fragment>
  );
}
