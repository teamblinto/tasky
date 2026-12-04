"use client";

// Prototype components/views/CreateTaskDialog.jsx: the Create task dialog
// (Topbar "+" and `c`). Markup, class strings, copy, data-* and ARIA
// verbatim; the inline SVGs are ui/icons.tsx's. Values: ui/tasks/dialogValues.ts.
import { Fragment, useState, type MouseEvent } from "react";
import {
  IconBoard4,
  IconBuilding,
  IconCalendar3,
  IconChevronDown3,
  IconClose3,
  IconCreatetaskdialog,
  IconCreatetaskdialog2,
  IconFlag,
  IconHourglass,
  IconLink3,
  IconMoreHorizontal,
  IconRepeat,
  IconUserCheck2,
} from "@/ui/icons";
import { Editor } from "@/ui/editor/Editor";
import { TaskAttachments } from "./TaskAttachments";
import type { CtVals } from "./dialogValues";
import type { DateFormatPrefs } from "@/lib/dateFormat";
import type { DetailDeps } from "./detailValues";
import { EstimateEditor } from "./EstimateEditor";
import { SelectMenu } from "@/ui/SelectMenu";

export function CreateTaskDialog({ v: e }: { v: { ct: CtVals; stop: (event: MouseEvent) => void; datePrefs: DateFormatPrefs; unsaved: DetailDeps["unsaved"] } }) {
  // The Estimate chip the time estimate editor is open under.
  const [estAnchor, setEstAnchor] = useState<HTMLElement | null>(null);
  return (
    <Fragment>
      {!!e.ct.open && (
        <Fragment>
          <div className="absolute [inset:0] [z-index:46] [background:rgba(17,_24,_39,_0.28)]" onClick={e.ct.close} />
          <div
            className="zt-fluid-dialog zt-modal zt-create-task absolute [left:50%] [top:50%] [transform:translate(-50%,_-50%)] [z-index:47] [width:720px] [max-height:min(760px,_calc(100%_-_32px))] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:16px] [box-shadow:0_24px_64px_rgba(17,_24,_39,_0.18)] flex flex-col overflow-hidden font-sans"
            role="dialog"
            aria-modal="true"
            aria-label="Create task"
            onClick={e.ct.bgClick}
          >
            <div className="zt-ct-head [height:56px] shrink-0 box-border [padding:0_16px_0_24px] [border-bottom:1px_solid_#EEF0F3] flex items-center justify-between">
              <span className="[font-size:16px] font-semibold [color:#111827]">Create task</span>
              <button
                className="zt-icon zt-xcl [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                type="button"
                onClick={e.ct.close}
                aria-label="Close"
                data-tip="Close"
              >
                <IconClose3 />
              </button>
            </div>
            <div className="zt-scroll grow min-h-0 overflow-y-auto [padding:20px_24px_24px] flex flex-col [gap:16px]">
              <div className="flex items-center [gap:8px]">
                <span className="[font-size:13px] [color:#6B7280]">Create in</span>
                {/* eslint-disable-next-line jsx-a11y/role-supports-aria-props -- verbatim from the prototype (CTD:60) */}
                <button
                  className="zt-btn [height:32px] [max-width:360px] flex items-center [gap:8px] [padding:0_10px] [border-radius:8px] font-sans [font-size:13px] font-medium cursor-pointer whitespace-nowrap overflow-hidden"
                  style={{
                    border: "1px solid " + (e.ct.projBorder ?? ""),
                    background: e.ct.projBg,
                    color: e.ct.projFg,
                  }}
                  type="button"
                  onClick={e.ct.openProject}
                  aria-haspopup="menu"
                  aria-invalid={e.ct.projErr || undefined}
                  aria-describedby={e.ct.projErr ? "zt-create-project-error" : undefined}
                >
                  <IconBoard4 />
                  <span className="overflow-hidden text-ellipsis">{e.ct.projLabel}</span>
                  <IconChevronDown3 />
                </button>
                {!!e.ct.projErr && (
                  <Fragment>
                    <span id="zt-create-project-error" role="alert" className="[font-size:12px] font-medium [color:#DC2626]">
                      Choose a project
                    </span>
                  </Fragment>
                )}
              </div>
              <input
                className="zt-ct-title w-full [height:48px] box-border [border-radius:10px] [padding:0_14px] font-sans [font-size:18px] font-semibold [color:#111827] outline-none [background:#FFFFFF]"
                style={{
                  border: "1px solid " + (e.ct.nameBorder ?? ""),
                }}
                aria-label="Task name"
                aria-required="true"
                aria-invalid={e.ct.nameErr || undefined}
                aria-describedby={e.ct.nameErr ? "zt-create-name-error" : undefined}
                value={e.ct.name}
                onChange={e.ct.setName}
                onKeyDown={e.ct.nameKey}
                autoFocus={true}
                placeholder="Task name"
              />
              {!!e.ct.nameErr && (
                <Fragment>
                  <span id="zt-create-name-error" role="alert" className="[margin-top:-10px] [font-size:12px] font-medium [color:#DC2626]">
                    Add a task name
                  </span>
                </Fragment>
              )}
              <Editor
                editorKey="create-task"
                className="min-h-[120px] zt-valin w-full [min-height:120px]  box-border [border:1px_solid_#E5E7EB] [border-radius:10px] [padding:12px_14px] font-sans [font-size:14px] [line-height:21px] [color:#111827] outline-none [background:#FFFFFF]"
                aria-label="Description"
                value={e.ct.desc}
                onChange={e.ct.setDesc}
                uploadImage={e.ct.uploadImage}
                placeholder="Add description…"
              />
              <div className="zt-ct-chips flex flex-wrap [gap:8px]">
                <button
                  className="zt-btn [height:34px] flex items-center [padding:0_4px_0_4px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] cursor-pointer"
                  type="button"
                  onClick={e.ct.openStatus}
                  aria-label="Status"
                >
                  <span
                    className="[height:26px] flex items-center [padding:0_8px] [border-radius:6px] font-sans [font-size:11px] font-bold [letter-spacing:0.03em] [text-transform:uppercase]"
                    style={{
                      background: e.ct.statusBg,
                      color: e.ct.statusFg,
                    }}
                  >
                    {e.ct.statusLabel}
                  </span>
                </button>
                <button
                  className="zt-btn [height:34px] flex items-center [gap:8px] [padding:0_12px_0_6px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap"
                  type="button"
                  onClick={e.ct.openAssignee}
                  aria-label="Assignee"
                >
                  <span
                    className="[width:24px] [height:24px] [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center"
                    style={{
                      background: e.ct.avBg,
                      color: e.ct.avFg,
                    }}
                  >
                    {e.ct.avIni}
                  </span>
                  {`${e.ct.avName ?? ""}
`}
                </button>
                <button
                  className="zt-btn [height:34px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap"
                  type="button"
                  onClick={e.ct.openPm}
                  aria-haspopup="listbox"
                  aria-label={"Manager: " + (e.ct.pmName ?? "")}
                  data-tip={e.ct.hint}
                >
                  <IconUserCheck2 />
                  {e.ct.pmName}
                </button>
                <button
                  className="zt-btn [height:34px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                  style={{
                    color: e.ct.startFg,
                  }}
                  type="button"
                  onClick={e.ct.openStart}
                  aria-label="Start date"
                >
                  <IconCalendar3 />
                  {`${e.ct.startLabel ?? ""}
`}
                </button>
                <button
                  className="zt-btn [height:34px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                  style={{
                    color: e.ct.dueFg,
                  }}
                  type="button"
                  onClick={e.ct.openDue}
                  aria-label={"Due date" + (e.ct.hasRepeat ? ". Repeats " + (e.ct.repeatLong ?? "") : "")}
                  data-tip={e.ct.hasRepeat ? "Repeats " + (e.ct.repeatLong ?? "") : undefined}
                >
                  <IconCalendar3 />
                  {`${e.ct.dueLabel ?? ""}
`}
                  {!!e.ct.hasRepeat && <IconRepeat />}
                </button>
                <button
                  className="zt-btn [height:34px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                  style={{
                    color: e.ct.estimate ? "#111827" : "#6B7280",
                  }}
                  type="button"
                  onClick={(i) => {
                    i.stopPropagation();
                    setEstAnchor(estAnchor ? null : i.currentTarget);
                  }}
                  aria-haspopup="dialog"
                  aria-label="Estimate time"
                >
                  <IconHourglass />
                  {e.ct.estimate || "Estimate"}
                </button>
                <button
                  className="zt-btn [height:34px] flex items-center [gap:6px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap"
                  type="button"
                  onClick={e.ct.openPrio}
                  aria-label="Priority"
                >
                  <IconFlag fill={e.ct.prioColor} stroke={e.ct.prioColor} />
                  {`${e.ct.priority ?? ""}
`}
                </button>
                <button
                  type="button"
                  onClick={e.ct.openDept}
                  aria-label="Department"
                  className="zt-btn [height:34px] box-border flex items-center [gap:6px] [padding:0_4px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] whitespace-nowrap cursor-pointer"
                >
                  {!!e.ct.hasDept && (
                    <Fragment>
                      <span
                        className="[height:26px] flex items-center [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold"
                        style={{
                          background: e.ct.deptBg,
                          color: e.ct.deptFg,
                        }}
                      >
                        {e.ct.dept}
                      </span>
                    </Fragment>
                  )}
                  {!!e.ct.noDept && (
                    <Fragment>
                      <span className="flex items-center [gap:6px] [padding:0_8px] [color:#6B7280]">
                        <IconBuilding />
                        Department
                      </span>
                    </Fragment>
                  )}
                </button>
                {e.ct.hasSprints ? (
                  <span className="inline-flex">
                    <SelectMenu
                      value={e.ct.sprintValue}
                      options={e.ct.sprintOptions}
                      onPick={e.ct.setSprint}
                      label="Sprint"
                      placeholder="Sprint"
                      chevron
                      className="zt-btn [height:34px] box-border flex items-center [gap:6px] [padding:0_8px_0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] [color:#111827] whitespace-nowrap cursor-pointer max-w-[220px]"
                    />
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled
                    aria-label="Sprint: no open sprints"
                    data-tip="No open sprints. Create one on the Sprints page."
                    className="[height:34px] box-border flex items-center [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] [color:#9CA3AF] whitespace-nowrap cursor-default"
                  >
                    No open sprints
                  </button>
                )}
              </div>
              {!!e.ct.isBlocked && (
                <div className="flex flex-col [gap:6px]">
                  <label className="flex items-center [gap:8px] [font-size:13px] font-semibold [color:#374151]" htmlFor="zt-ct-block">
                    <span className="[width:8px] [height:8px] [border-radius:50%] [background:#DC2626]" />
                    Blocked reason
                  </label>
                  <Editor
                    editorKey="create-task-block"
                    className="zt-soft-focus min-h-[44px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:8px_12px] font-sans [font-size:14px] [line-height:20px] [color:#111827] [background:#FFFFFF]"
                    id="zt-ct-block"
                    aria-label="Blocked reason"
                    value={e.ct.blockNote}
                    onChange={e.ct.setBlockNote}
                    uploadImage={e.ct.uploadImage}
                    placeholder="What is blocking this task?"
                  />
                </div>
              )}
              <div className="flex flex-col [gap:8px] [margin-top:8px]">
                <span className="[font-size:14px] font-semibold [color:#111827]">
                  Links <span className="font-medium [color:#9CA3AF]">{e.ct.linkCount}</span>
                </span>
                {!!e.ct.lkClosed && (
                  <Fragment>
                    <button
                      className="zt-val [align-self:flex-start] [height:34px] flex items-center [gap:10px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:8px] [background:transparent] font-sans [font-size:14px] [color:#6B7280] cursor-pointer"
                      type="button"
                      onClick={e.ct.lkStart}
                    >
                      <IconLink3 />
                      {`
Add link
`}
                    </button>
                  </Fragment>
                )}
                {!!e.ct.lkOpen && (
                  <Fragment>
                    <div className="flex flex-col [gap:8px] [padding:12px] [border:1px_solid_#E5E7EB] [border-radius:10px] [background:#FAFBFC]" onClick={e.stop}>
                      <div className="zt-ct-linkrow flex [gap:8px]">
                        <input
                          className="grow min-w-0 [height:36px] box-border [border-radius:8px] [padding:0_10px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                          style={{
                            border: "1px solid " + (e.ct.lkBorder ?? ""),
                          }}
                          aria-label="Link URL"
                          value={e.ct.lkUrl}
                          onChange={e.ct.lkSetUrl}
                          onKeyDown={e.ct.lkKey}
                          autoFocus={true}
                          placeholder="Paste link"
                        />
                        <input
                          className="[width:220px] [height:36px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_10px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                          aria-label="Link name"
                          value={e.ct.lkTitle}
                          onChange={e.ct.lkSetTitle}
                          onKeyDown={e.ct.lkKey}
                          placeholder="Name (optional)"
                        />
                      </div>
                      <div className="flex items-center justify-between [gap:8px]">
                        <span
                          className="[font-size:12px]"
                          style={{
                            color: e.ct.lkHintFg,
                          }}
                        >
                          {e.ct.lkHint}
                        </span>
                        <span className="flex [gap:8px]">
                          <button
                            className="zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                            type="button"
                            onClick={e.ct.lkCancel}
                          >
                            Cancel
                          </button>
                          <button
                            className="[height:32px] [padding:0_14px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold"
                            style={{
                              background: e.ct.lkAddBg,
                              cursor: e.ct.lkAddCursor,
                            }}
                            type="button"
                            onClick={e.ct.lkAdd}
                            aria-disabled={e.ct.lkOffStr}
                          >
                            Add link
                          </button>
                        </span>
                      </div>
                    </div>
                  </Fragment>
                )}
                {!!e.ct.hasLinks && (
                  <Fragment>
                    <div className="zt-link-grid grid [grid-template-columns:repeat(2,_minmax(0,_1fr))] [gap:8px]">
                      {(e.ct.links || []).map((t, n) => (
                        <Fragment key={t.id ?? n}>
                          <div className="zt-lkcard zt-lkdone flex items-center [gap:4px] [padding:0_6px_0_0] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FFFFFF]">
                            {!!t.editing && (
                              <Fragment>
                                <div className="grow min-w-0 flex flex-col [gap:6px] [padding:8px]" onClick={e.stop}>
                                  <input
                                    className="[height:32px] box-border [border-radius:6px] [padding:0_8px] font-sans [font-size:13px] [color:#111827] outline-none [background:#FFFFFF]"
                                    style={{
                                      border: "1px solid " + (t.eBorder ?? ""),
                                    }}
                                    aria-label="Link URL"
                                    value={t.eUrl}
                                    onChange={t.eSetUrl}
                                    onKeyDown={t.eKey}
                                    autoFocus={true}
                                    placeholder="Link"
                                  />
                                  <input
                                    className="[height:32px] box-border [border:1px_solid_#E5E7EB] [border-radius:6px] [padding:0_8px] font-sans [font-size:13px] [color:#111827] outline-none [background:#FFFFFF]"
                                    aria-label="Link name"
                                    value={t.eTitle}
                                    onChange={t.eSetTitle}
                                    onKeyDown={t.eKey}
                                    placeholder="Name (optional)"
                                  />
                                  <span className="flex [justify-content:flex-end] [gap:6px]">
                                    <button
                                      className="zt-btn [height:28px] [padding:0_10px] [border:1px_solid_#E5E7EB] [border-radius:6px] [background:#FFFFFF] font-sans [font-size:12px] font-medium [color:#374151] cursor-pointer"
                                      type="button"
                                      onClick={t.eCancel}
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      className="[height:28px] [padding:0_12px] [border:0] [border-radius:6px] [color:#FFFFFF] font-sans [font-size:12px] font-semibold"
                                      style={{
                                        background: t.eSaveBg,
                                        cursor: t.eSaveCursor,
                                      }}
                                      type="button"
                                      onClick={t.eSave}
                                    >
                                      Save
                                    </button>
                                  </span>
                                </div>
                              </Fragment>
                            )}
                            {!!t.notEditing && (
                              <Fragment>
                                <a className="grow min-w-0 flex items-center [gap:10px] [padding:10px_6px_10px_12px] no-underline" href={t.url} target="_blank" rel="noopener noreferrer">
                                  <span
                                    className="[width:32px] [height:32px] shrink-0 [border-radius:8px] flex items-center justify-center"
                                    style={{
                                      background: t.iconBg,
                                      color: t.iconFg,
                                    }}
                                  >
                                    {!!t.isDrive && <IconCreatetaskdialog />}
                                    {!!t.isImage && <IconCreatetaskdialog2 />}
                                    {!!t.isLink && <IconLink3 />}
                                  </span>
                                  <span className="min-w-0 flex flex-col [gap:1px]">
                                    <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.title}</span>
                                    <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{t.host}</span>
                                  </span>
                                </a>
                                <button
                                  className="zt-icon [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
                                  style={{
                                    background: t.moreBg,
                                    color: t.moreFg,
                                  }}
                                  type="button"
                                  onClick={t.openMenu}
                                  aria-haspopup="menu"
                                  aria-label="Link options"
                                  data-tip="More options"
                                >
                                  <IconMoreHorizontal />
                                </button>
                              </Fragment>
                            )}
                          </div>
                        </Fragment>
                      ))}
                    </div>
                  </Fragment>
                )}
              </div>
              <TaskAttachments data={e.ct} className="[margin-top:8px]" />
            </div>
            <div className="zt-ct-foot [height:64px] shrink-0 box-border [padding:0_24px] [border-top:1px_solid_#EEF0F3] flex items-center justify-between [gap:12px]">
              <span />
              <div className="flex items-center [gap:8px]">
                <button
                  className="zt-btn [height:36px] [padding:0_14px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                  type="button"
                  onClick={e.ct.close}
                >
                  Cancel
                </button>
                <button
                  className="[height:36px] [padding:0_16px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold"
                  style={{
                    background: e.ct.createBg,
                    cursor: e.ct.createCursor,
                  }}
                  type="button"
                  onClick={e.ct.create}
                  aria-disabled={e.ct.offStr}
                >
                  Create task
                </button>
              </div>
            </div>
          </div>
          {!!estAnchor && (
            <EstimateEditor
              anchor={estAnchor}
              task={e.ct.estimateTask}
              taskId="_ct"
              settings={e.ct.estimateSettings}
              datePrefs={e.datePrefs}
              unsaved={e.unsaved}
              onSave={e.ct.saveEstimateDays}
              onClose={() => setEstAnchor(null)}
              people={null}
              key={`${e.ct.estimateTask.start}-${e.ct.estimateTask.due}`}
            />
          )}
        </Fragment>
      )}
    </Fragment>
  );
}
