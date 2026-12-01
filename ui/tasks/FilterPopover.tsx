"use client";

// Prototype components/views/FilterPopover.jsx: a task row's field quick-edit
// popover (status, priority, assignee, manager, department). Markup, class
// strings and copy verbatim; the inline SVGs are ui/icons.tsx's.
import { Fragment } from "react";
import { IconCheck, IconFlag4 } from "@/ui/icons";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import type { FilterPopoverVals } from "./filterTypes";

export function FilterPopover({ v: e }: { v: FilterPopoverVals }) {
  const { ref: tRef, style: tStyle } = usePopoverPosition(
    e.fp.anchor,
    `${e.fp.key}:${e.fp.open}:${e.fp.showTitle}:${e.fp.options?.length}`,
    e.fp.placement,
  );
  return (
    <Fragment>
      {!!e.fp.open && (
        <Fragment>
          <div
            className="zt-popover absolute [z-index:50] [width:220px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
            ref={tRef}
            style={tStyle}
            role="listbox"
            aria-label={e.fp.title}
            onClick={e.stop}
          >
            {e.fp.showTitle && (
              <span className="[padding:6px_8px_4px] [font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]">
                {e.fp.title}
              </span>
            )}
            {(e.fp.options || []).map((n, a) => (
              <Fragment key={n.id ?? a}>
                <button
                  className="zt-opt [height:36px] flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:14px] [color:#111827] text-left cursor-pointer"
                  style={{
                    background: n.rowBg,
                  }}
                  type="button"
                  role="option"
                  aria-selected={n.selStr}
                  onClick={n.pick}
                >
                  {!!n.isChip && (
                    <Fragment>
                      <span
                        className="[height:22px] [padding:0_8px] [border-radius:6px] [font-size:11px] font-bold [letter-spacing:0.02em] [text-transform:uppercase] flex items-center"
                        style={{
                          background: n.bg,
                          color: n.fg,
                        }}
                      >
                        {n.label}
                      </span>
                    </Fragment>
                  )}
                  {!!n.isFlag && (
                    <Fragment>
                      <IconFlag4 fill={n.color} stroke={n.color} />
                    </Fragment>
                  )}
                  {!!n.isAv && (
                    <Fragment>
                      <span
                        className="[width:24px] [height:24px] shrink-0 [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center"
                        style={{
                          background: n.bg,
                          color: n.fg,
                        }}
                      >
                        {n.ini}
                      </span>
                    </Fragment>
                  )}
                  {!!n.showText && (
                    <Fragment>
                      <span className="grow">{n.label}</span>
                    </Fragment>
                  )}
                  {!!n.isChip && (
                    <Fragment>
                      <span className="grow" />
                    </Fragment>
                  )}
                  {!!n.sel && (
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
    </Fragment>
  );
}
