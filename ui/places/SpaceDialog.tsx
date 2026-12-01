"use client";

// Prototype components/views/SpaceDialog.jsx: Create space / folder /
// project. Markup, class strings and copy verbatim.
import { Fragment } from "react";
import type { Shell } from "@/ui/shell/types";

type Open = Extract<Shell["spx"], { open: true }>;

export function SpaceDialog({ v: e }: { v: Shell }) {
  const x = e.spx as Open;
  return (
    <Fragment>
      <div className="absolute [inset:0] [z-index:46] [background:rgba(17,_24,_39,_0.28)]" onClick={x.close} />
      <div
        className="zt-fluid-dialog zt-modal absolute [left:50%] [top:50%] [transform:translate(-50%,_-50%)] [z-index:47] [width:480px] [max-height:calc(100%_-_32px)] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:16px] [box-shadow:0_24px_64px_rgba(17,_24,_39,_0.18)] flex flex-col overflow-hidden font-sans"
        role="dialog"
        aria-modal="true"
        aria-label={x.title}
        onClick={x.bg}
      >
        <div className="[height:56px] shrink-0 box-border [padding:0_16px_0_24px] [border-bottom:1px_solid_#EEF0F3] flex items-center justify-between">
          <span className="[font-size:16px] font-semibold [color:#111827]">{x.title}</span>
          <button
            className="zt-icon zt-xcl [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={x.close}
            aria-label="Close"
            data-tip="Close"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto [padding:20px_24px_24px] flex flex-col [gap:16px]">
          {!!x.isProject && (
            <div className="flex flex-col [gap:6px]">
              <span className="[font-size:13px] font-medium [color:#374151]">Space</span>
              <button
                className="zt-btn [height:40px] box-border flex items-center justify-between [gap:8px] [padding:0_12px] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:14px] [color:#111827] cursor-pointer"
                style={{ border: "1px solid " + (x.spBorder ?? "") }}
                type="button"
                onClick={x.openSpace}
                aria-haspopup="listbox"
              >
                <span className="flex items-center [gap:8px]">
                  <span className="[width:22px] [height:22px] [border-radius:6px] [background:#E6F4FF] [color:#0060AD] [font-size:11px] font-bold flex items-center justify-center">{x.spIni}</span>
                  {x.spName}
                </span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {!!x.spOpen && (
                <div className="[border:1px_solid_#E5E7EB] [border-radius:8px] [padding:4px] flex flex-col [gap:2px]" role="listbox">
                  {x.spOpts.map((t) => (
                    <button
                      key={t.id}
                      className="zt-opt [height:34px] flex items-center justify-between [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] text-left cursor-pointer"
                      style={{ background: t.bg, fontWeight: t.weight, paddingLeft: t.indent ? "24px" : undefined }}
                      type="button"
                      role="option"
                      aria-selected={t.selStr === "true"}
                      onClick={t.pick}
                    >
                      <span className="flex items-center [gap:8px] min-w-0">
                        {!!t.indent && (
                          <svg className="shrink-0" width="14" height="14" viewBox="0 0 24 24" fill="#E5E7EB" stroke="#6B7280" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                          </svg>
                        )}
                        <span className="whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                      </span>
                      {!!t.on && (
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0070C9" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="m5 12 5 5 9-10" />
                        </svg>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <label className="flex flex-col [gap:6px]">
            <span className="[font-size:13px] font-medium [color:#374151]">{x.nameLabel}</span>
            <input
              className="zt-valin w-full [height:40px] box-border [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
              style={{ border: "1px solid " + (x.nameBorder ?? "") }}
              value={x.name}
              aria-invalid={x.err || undefined}
              onChange={x.setName}
              onKeyDown={x.key}
              autoFocus={true}
              placeholder={x.namePh}
            />
            {!!x.err && <span className="[font-size:12px] [color:#B91C1C]">{x.errText}</span>}
          </label>
        </div>
        <div className="[padding:14px_24px] shrink-0 [border-top:1px_solid_#EEF0F3] flex [justify-content:flex-end] [gap:8px]">
          <button
            className="zt-btn [height:36px] [padding:0_14px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
            type="button"
            onClick={x.close}
          >
            Cancel
          </button>
          <button
            className="[height:36px] [padding:0_16px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold [color:#FFFFFF]"
            style={{ background: x.okBg, cursor: x.okCur }}
            type="button"
            onClick={x.create}
            aria-disabled={x.offStr as "true" | "false"}
          >
            {x.okLabel}
          </button>
        </div>
      </div>
    </Fragment>
  );
}
