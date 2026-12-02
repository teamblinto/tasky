"use client";

// Prototype components/views/StatusEditorDialog.jsx: a space's, folder's or
// project's task statuses, by category, with reorder, colours, add and
// remove, and "use the inherited list instead". Markup verbatim; values:
// ui/places/statusEditorValues.ts (`sed`).
import { Fragment, type MouseEvent } from "react";
import { IconCheck4, IconClose13, IconClose3, IconLock, IconPlus2, IconPlus6, IconStatuseditordialog } from "@/ui/icons";
import { InfoTip } from "@/ui/InfoTip";
import { SortableList } from "@/ui/SortableList";
import type { SedVals } from "./statusEditorValues";

export function StatusEditorDialog({ v: e }: { v: { sed: SedVals; stop: (event: MouseEvent) => void } }) {
  return (
    <Fragment>
      {!!e.sed.open && (
        <Fragment>
          <div className="absolute [inset:0] [z-index:46] [background:rgba(17,_24,_39,_0.28)]" onClick={e.sed.close} />
          <div
            className="zt-fluid-dialog zt-modal absolute [left:50%] [top:50%] [transform:translate(-50%,_-50%)] [z-index:47] [width:480px] [max-height:min(720px,_calc(100%_-_32px))] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:16px] [box-shadow:0_24px_64px_rgba(17,_24,_39,_0.18)] flex flex-col overflow-hidden font-sans"
            role="dialog"
            aria-modal="true"
            aria-label="Edit task statuses"
            onClick={e.stop}
          >
            <div className="[height:56px] shrink-0 box-border [padding:0_16px_0_24px] [border-bottom:1px_solid_#EEF0F3] flex items-center justify-between">
              <span className="min-w-0 flex items-center [gap:4px]">
                <span className="[font-size:16px] font-semibold [color:#111827]">{e.sed.title}</span>
                <InfoTip text={e.sed.note} />
              </span>
              <button
                className="zt-icon zt-xcl [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                type="button"
                onClick={e.sed.close}
                aria-label="Close"
                data-tip="Close"
              >
                <IconClose3 />
              </button>
            </div>
            <div className="zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto [padding:16px_24px_20px] flex flex-col [gap:12px]">
              {(e.sed.groups || []).map((g) => (
                <Fragment key={g.id}>
                  <div className="flex flex-col [gap:6px]" role="group" aria-label={g.label}>
                    <div className="flex items-center [gap:4px] [margin-top:4px]">
                      <span className="[font-size:12px] font-semibold [color:#6B7280]">{g.label}</span>
                      <InfoTip text={g.tip} />
                    </div>
                    <SortableList className="flex flex-col [gap:6px]" onReorder={g.reorder} disabled={g.sortOff}>
                      {(g.rows || []).map((t) => (
                        <div key={t.id} data-sort-id={t.sortId} className="flex items-center [gap:8px] [margin-left:-6px] [padding:2px_0_2px_0] [border-radius:8px]">
                          {t.canMove ? (
                            <button
                              className="zt-grip2 [width:18px] [height:36px] shrink-0 flex items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] cursor-grab"
                              type="button"
                              data-sort-handle={true}
                              disabled={g.sortOff}
                              aria-label={"Drag to reorder " + (t.name ?? "")}
                              aria-keyshortcuts="ArrowUp ArrowDown"
                              data-tip={g.sortOff ? undefined : "Drag to reorder"}
                              onClick={e.stop}
                              style={g.sortOff ? { color: "transparent", cursor: "default" } : undefined}
                            >
                              <IconStatuseditordialog />
                            </button>
                          ) : (
                            <span className="[width:18px] [height:36px] shrink-0" />
                          )}
                          <button
                            className="[width:34px] [height:36px] shrink-0 [border-radius:8px] [background:#FFFFFF] flex items-center justify-center cursor-pointer [padding:0]"
                            style={{
                              border: "1px solid " + (t.colRing ?? ""),
                            }}
                            type="button"
                            onClick={t.cycle}
                            aria-haspopup="dialog"
                            aria-label={"Change color of " + (t.name ?? "")}
                            data-tip="Change color"
                          >
                            <span
                              className="[width:12px] [height:12px] [border-radius:50%]"
                              style={{
                                background: t.color,
                              }}
                            />
                          </button>
                          <input
                            className="zt-valin grow min-w-0 [height:36px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                            value={t.name}
                            onChange={t.rename}
                            aria-label="Status name"
                          />
                          {t.canDel ? (
                            <button
                              className="zt-icon zt-xcl [width:32px] [height:32px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                              type="button"
                              onClick={t.remove}
                              aria-label={"Remove " + (t.name ?? "")}
                              data-tip="Remove"
                            >
                              <IconClose13 />
                            </button>
                          ) : t.locked ? (
                            <span className="[width:32px] [height:32px] shrink-0 flex items-center justify-center [color:#C4C9D1]" data-tip={t.lockTitle}>
                              <IconLock />
                            </span>
                          ) : (
                            <span className="[width:32px] [height:32px] shrink-0" />
                          )}
                        </div>
                      ))}
                    </SortableList>
                    {!!g.canAdd &&
                      (g.adding ? (
                        <div className="flex items-center [gap:8px] [margin-left:20px]">
                          <button
                            className="[width:34px] [height:36px] shrink-0 [border-radius:8px] [background:#FFFFFF] flex items-center justify-center cursor-pointer [padding:0]"
                            style={{
                              border: "1px solid " + (e.sed.newColRing ?? ""),
                            }}
                            type="button"
                            onClick={e.sed.openNewColor}
                            aria-haspopup="dialog"
                            aria-label="Color for the new status"
                            data-tip="Change color"
                          >
                            <span
                              className="[width:12px] [height:12px] [border-radius:50%]"
                              style={{
                                background: e.sed.newColor,
                              }}
                            />
                          </button>
                          <input
                            className="zt-valin grow min-w-0 [height:36px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                            value={e.sed.newName}
                            onChange={e.sed.setNew}
                            onKeyDown={e.sed.newKey}
                            placeholder="New status name"
                            aria-label={"New status name in " + g.label}
                            autoFocus
                          />
                          <button
                            className="[height:36px] flex items-center [gap:6px] [padding:0_12px_0_10px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold [color:#FFFFFF] whitespace-nowrap"
                            style={{
                              background: e.sed.addBg,
                              cursor: e.sed.addCur,
                            }}
                            type="button"
                            onClick={e.sed.add}
                            disabled={e.sed.addOff}
                          >
                            <IconPlus6 />
                            Add
                          </button>
                          <button
                            className="zt-icon zt-xcl [width:32px] [height:32px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                            type="button"
                            onClick={e.sed.closeAdd}
                            aria-label="Cancel adding a status"
                            data-tip="Cancel"
                          >
                            <IconClose13 />
                          </button>
                        </div>
                      ) : (
                        <button
                          className="zt-btn [height:36px] box-border flex items-center [gap:6px] [margin:2px_40px_0_20px] [padding:0_12px] [border:1px_dashed_#D1D5DB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#6B7280] cursor-pointer"
                          type="button"
                          onClick={g.openAdd}
                          aria-label={"Add status to " + g.label}
                        >
                          <IconPlus2 />
                          Add status
                        </button>
                      ))}
                  </div>
                </Fragment>
              ))}
              {!!e.sed.canInherit && (
                <Fragment>
                  {!!e.sed.custom && (
                    <Fragment>
                      <button
                        className="zt-cell [align-self:flex-start] [height:30px] [margin-left:-8px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#0070C9] cursor-pointer"
                        type="button"
                        onClick={e.sed.useSpace}
                      >
                        {e.sed.inheritLabel}
                      </button>
                    </Fragment>
                  )}
                </Fragment>
              )}
            </div>
            <div className="[padding:14px_24px] [border-top:1px_solid_#EEF0F3] flex [justify-content:flex-end] [gap:8px]">
              <button
                className="zt-btn [height:36px] [padding:0_14px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                type="button"
                onClick={e.sed.close}
              >
                Cancel
              </button>
              <button
                className="[height:36px] [padding:0_16px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold [color:#FFFFFF]"
                style={{
                  background: e.sed.saveBg,
                  cursor: e.sed.saveCur,
                }}
                type="button"
                onClick={e.sed.save}
                disabled={e.sed.saveOff}
              >
                Save
              </button>
            </div>
          </div>
          {!!e.sed.cpOpen && (
            <Fragment>
              <div className="absolute [inset:0] [z-index:60]" onClick={e.sed.cpClose} />
              <div
                className="zt-fluid-dialog zt-popover absolute [z-index:61] [width:232px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:12px] flex flex-col [gap:10px] font-sans"
                style={{
                  left: e.sed.cpLeft,
                  top: e.sed.cpTop,
                }}
                role="dialog"
                aria-label="Status color"
                onClick={e.stop}
              >
                <span className="[font-size:12px] font-semibold [color:#6B7280]">Color</span>
                <div className="grid [grid-template-columns:repeat(5,_1fr)] [gap:8px]">
                  {(e.sed.cpSw || []).map((t, n) => (
                    <Fragment key={t.id ?? n}>
                      <button
                        className="[width:32px] [height:32px] box-border flex items-center justify-center [padding:0] [border-radius:50%] [background:#FFFFFF] cursor-pointer"
                        style={{
                          border: "2px solid " + (t.ring ?? ""),
                        }}
                        type="button"
                        onClick={t.pick}
                        aria-label={t.name}
                        data-tip={t.name}
                        aria-pressed={t.onStr}
                      >
                        <span
                          className="[width:22px] [height:22px] [border-radius:50%] flex items-center justify-center"
                          style={{
                            background: t.hex,
                          }}
                        >
                          {!!t.on && (
                            <Fragment>
                              <IconCheck4 />
                            </Fragment>
                          )}
                        </span>
                      </button>
                    </Fragment>
                  ))}
                </div>
                <div className="[height:1px] [background:#F3F4F6]" />
                <label className="zt-opt [height:36px] flex items-center [gap:10px] [padding:0_6px] [margin:0_-6px] [border-radius:6px] cursor-pointer [font-size:13px] font-medium [color:#374151]">
                  <span className="relative [width:22px] [height:22px] shrink-0 [border-radius:50%] [background:conic-gradient(#EF4444,_#F59E0B,_#22C55E,_#06B6D4,_#3B82F6,_#A855F7,_#EF4444)] overflow-hidden">
                    <input
                      className="absolute [inset:0] w-full h-full [opacity:0] cursor-pointer [border:0] [padding:0]"
                      type="color"
                      value={e.sed.cpHex}
                      onChange={e.sed.cpCustom}
                      aria-label="Custom color"
                    />
                  </span>
                  <span className="grow">Custom color</span>
                  {!!e.sed.cpIsCustom && (
                    <Fragment>
                      <span
                        className="[width:16px] [height:16px] [border-radius:50%]"
                        style={{
                          background: e.sed.cpHex,
                        }}
                      />
                    </Fragment>
                  )}
                </label>
              </div>
            </Fragment>
          )}
        </Fragment>
      )}
    </Fragment>
  );
}
