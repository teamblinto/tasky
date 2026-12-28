"use client";
// The workspace Settings tabs (components/views/SettingsView.jsx:398-1687 and
// components/shared/SprintRulesSection.jsx): General, Tasks, Departments,
// Work schedule, Sprints, and Team and roles. Markup, class strings, copy,
// data-* and ARIA are the prototype's; values come from workspaceValues.ts.
import { useState, type ChangeEvent, type KeyboardEvent } from "react";
import { InfoTip } from "@/ui/InfoTip";
import { SelectMenu } from "@/ui/SelectMenu";
import { SortableList } from "@/ui/SortableList";
import type { SettingsVals } from "./settingsValues";

const CARD = "[max-width:760px] [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF]";
const LOCK_MGR = "View only. Only the owner and managers can change this.";
const LOCK_OWNER = "View only. Only the owner can change this.";
const INPUT = "zt-valin w-full [height:40px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]";
const DAY_BTN = "[width:44px] [height:36px] flex items-center justify-center [padding:0] [border-radius:8px] font-sans [font-size:13px] cursor-pointer";
const BREAK_IN = "zt-valin w-[180px] h-10 box-border border border-[#E5E7EB] rounded-lg px-3 text-sm font-sans outline-none";
const ROLE_BTN =
  "zt-btn zt-rolebtn [width:132px] [height:34px] box-border flex items-center justify-between [gap:6px] [padding:0_10px_0_12px] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#111827] cursor-pointer";
const MORE_BTN = "zt-icon zt-xcl [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]";
const MEMBER_GRID = "grid [grid-template-columns:minmax(0,_1fr)_156px_132px_44px] items-center [gap:12px]";
const STATUS_PILL = "[justify-self:start] [height:24px] flex items-center [gap:6px] [padding:0_9px] [border-radius:12px] [font-size:12px] font-semibold whitespace-nowrap";
const AVATAR = "[width:32px] [height:32px] shrink-0 [border-radius:50%] overflow-hidden [font-size:12px] font-semibold flex items-center justify-center";

/** lib/keyboard.js activateOnKey: Enter or Space on the element itself. */
const activateOnKey = (handler: (event: KeyboardEvent) => void) => (event: KeyboardEvent) => {
  if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
    event.preventDefault();
    handler(event);
  }
};
const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

function Dots() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  );
}
function Plus() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
function Chevron() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}
function ClockIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}
function AddPeopleIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="8" r="4" />
      <path d="M2 21c0-3.9 3.1-7 7-7 1.5 0 2.9.5 4 1.2" />
      <path d="M19 14v6M16 17h6" />
    </svg>
  );
}

type Pic = { photo: string; hasPhoto: boolean; noPhoto: boolean; ini: string };
function Face({ a }: { a: Pic }) {
  return (
    <>
      {a.hasPhoto && (
        // eslint-disable-next-line @next/next/no-img-element -- a stored file or the Google picture, as the prototype
        <img className="w-full h-full object-cover" src={a.photo} alt="" />
      )}
      {a.noPhoto && a.ini}
    </>
  );
}

const REMOVE_PICTURE =
  "zt-cell zt-rmph [align-self:flex-start] [height:26px] [margin:4px_0_0_-6px] [padding:0_6px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#6B7280] cursor-pointer";

/** The round picture that picks a new one (the logo, a team's photo). */
function PictureInput({ a, bg, fg, tip, label, upload }: { a: Pic; bg: string; fg: string; tip: string; label: string; upload: (event: ChangeEvent<HTMLInputElement>) => Promise<void> }) {
  return (
    <label className="zt-avup relative [width:72px] [height:72px] shrink-0 cursor-pointer" data-tip={tip}>
      <span className="[width:72px] [height:72px] box-border [border-radius:50%] overflow-hidden [font-size:24px] font-bold flex items-center justify-center" style={{ background: bg, color: fg }}>
        <Face a={a} />
      </span>
      <span className="zt-avcam absolute [right:-2px] [bottom:-2px] [width:28px] [height:28px] box-border [border-radius:50%] [border:1px_solid_#E5E7EB] [background:#FFFFFF] [box-shadow:0_1px_3px_rgba(17,_24,_39,_0.12)] [color:#374151] flex items-center justify-center">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" />
          <circle cx="12" cy="13.5" r="3.5" />
        </svg>
      </span>
      <input
        className="absolute [width:1px] [height:1px] [opacity:0] overflow-hidden"
        type="file"
        accept="image/png, image/jpeg, image/webp"
        onChange={(event) => void upload(event)}
        aria-label={label}
      />
    </label>
  );
}

/** Segmented buttons (Default priority, Subtask levels). */
type SegItem = { label: string; bg: string; shadow: string; weight: number; onStr: "true" | "false"; pick: () => void };

export function CompanyTab({ sg }: { sg: SettingsVals }) {
  const co = sg.co;
  return (
    <section className={CARD}>
      <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
        <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Workspace profile</h2>
        <InfoTip text="Your agency’s details, shown across this workspace." />
        {sg.roOwner && <InfoTip lock text={LOCK_OWNER} />}
      </div>
      <fieldset className="zt-fs" disabled={sg.roOwner}>
        <div className="[padding:20px_24px_24px] [border-top:1px_solid_#F3F4F6] flex flex-col [gap:20px]">
          <div className="flex items-center [gap:16px]">
            <PictureInput a={co} bg="#E6F4FF" fg="#0060AD" tip="Change logo" label="Upload agency logo" upload={co.upload} />
            <span className="min-w-0 flex flex-col [gap:2px]">
              <span className="[font-size:18px] font-semibold [color:#111827]">{co.nameShow}</span>
              <span className="[font-size:13px] [color:#6B7280]">{co.sub}</span>
              {co.custom && (
                <button className={REMOVE_PICTURE} type="button" onClick={co.removePhoto}>
                  Remove logo
                </button>
              )}
            </span>
          </div>
          <div className="zt-settings-fields grid [grid-template-columns:1fr_1fr] [gap:16px]">
            <label className="flex flex-col [gap:6px]">
              <span className="[font-size:13px] font-medium [color:#374151]">Agency name</span>
              <input className={INPUT} type="text" value={co.name} onChange={co.set_name} placeholder="e.g. Noor Studio" />
            </label>
            <label className="flex flex-col [gap:6px]">
              <span className="[font-size:13px] font-medium [color:#374151]">Website</span>
              <input className={INPUT} type="text" value={co.web} onChange={co.set_web} placeholder="e.g. youragency.com" />
            </label>
          </div>
          <label className="flex flex-col [gap:6px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Email</span>
            <input className={INPUT} type="email" value={co.email} onChange={co.set_email} placeholder="e.g. hello@youragency.com" />
          </label>
          <label className="flex flex-col [gap:6px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Address</span>
            <textarea
              className="zt-valin w-full [min-height:64px] [resize:vertical] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:10px_12px] font-sans [font-size:14px] [line-height:21px] [color:#111827] outline-none [background:#FFFFFF]"
              value={co.addr}
              onChange={co.set_addr}
              rows={2}
              placeholder="Street, area, city"
            />
          </label>
        </div>
      </fieldset>
    </section>
  );
}

export function TasksTab({ sg }: { sg: SettingsVals }) {
  const segBtn = (t: SegItem, extra: string, children: React.ReactNode, key: string) => (
    <button
      key={key}
      className={extra}
      style={{ background: t.bg, boxShadow: t.shadow, fontWeight: t.weight }}
      type="button"
      onClick={t.pick}
      aria-pressed={t.onStr}
    >
      {children}
    </button>
  );
  return (
    <>
      <section className={CARD}>
        <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
          <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Tasks</h2>
          <InfoTip text="Default priority, subtask levels and task statuses for the whole workspace." />
          {sg.roMgr && <InfoTip lock text={LOCK_MGR} />}
        </div>
        <fieldset className="zt-fs" disabled={sg.roMgr}>
          <div className="[padding:20px_24px_24px] [border-top:1px_solid_#F3F4F6] flex flex-col [gap:20px]">
            <div className="flex flex-col [gap:8px]">
              <span className="[font-size:13px] font-medium [color:#374151]">Default priority</span>
              <span className="[align-self:flex-start] [height:36px] box-border flex items-center [gap:2px] [padding:2px] [border-radius:8px] [background:#F1F3F5]">
                {sg.prios.map((t) =>
                  segBtn(
                    t,
                    "[height:32px] flex items-center [gap:6px] [padding:0_12px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap",
                    <>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill={t.color} stroke={t.color} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                        <path d="M5 21V4h11l-2 4 2 4H5" />
                      </svg>
                      {t.label}
                    </>,
                    t.id,
                  ),
                )}
              </span>
            </div>
            <div className="flex flex-col [gap:8px]">
              <span className="flex items-center [gap:2px]">
                <span id="zt-subtask-levels" className="[font-size:13px] font-medium [color:#374151]">
                  Subtask levels
                </span>
                <InfoTip text="How deep subtasks can go. Task › Subtask › …" />
              </span>
              <span
                className="[align-self:flex-start] [height:36px] box-border flex items-center [gap:2px] [margin-top:2px] [padding:2px] [border-radius:8px] [background:#F1F3F5]"
                role="group"
                aria-labelledby="zt-subtask-levels"
              >
                {sg.levels.map((t) =>
                  segBtn(
                    t,
                    "[height:32px] [min-width:36px] flex items-center justify-center [padding:0_12px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap",
                    t.label,
                    t.label,
                  ),
                )}
              </span>
            </div>
            <div className="flex flex-col [gap:8px]">
              <span className="flex items-center [gap:2px]">
                <span className="[font-size:13px] font-medium [color:#374151]">Task statuses</span>
                <InfoTip text="Every space, folder and project uses these statuses. Each one can set its own from its ⋯ menu; that applies to it and everything inside it that doesn’t set its own." />
              </span>
              <div className="flex flex-wrap items-center [gap:6px] [margin-top:2px]">
                {sg.gst.map((t) => (
                  <span
                    key={t.id}
                    className="[height:28px] box-border flex items-center [gap:6px] [padding:0_10px] [border:1px_solid_#E5E7EB] [border-radius:14px] [background:#FFFFFF] [font-size:13px] font-medium [color:#374151] whitespace-nowrap"
                    data-tip={t.groupLabel}
                  >
                    <span className="[width:8px] [height:8px] [border-radius:50%]" style={{ background: t.color }} />
                    {t.name}
                  </span>
                ))}
                <button
                  className="zt-btn zt-rmph [height:28px] flex items-center [gap:6px] [margin-left:4px] [padding:0_10px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                  type="button"
                  onClick={sg.editGst}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                  Edit statuses
                </button>
              </div>
            </div>
          </div>
        </fieldset>
      </section>
      <section className={CARD}>
        <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
          <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Time tracking</h2>
          <InfoTip text="Choose whether new time entries start as billable or non-billable. People can still change it when they log time." />
          {sg.roOwner && <InfoTip lock text={LOCK_OWNER} />}
        </div>
        <fieldset className="zt-fs" disabled={sg.roOwner}>
          <button
            className="w-full [min-height:64px] box-border [padding:12px_24px] flex items-center justify-between [gap:24px] [border-top:1px_solid_#F3F4F6] [border-left:0] [border-right:0] [border-bottom:0] [border-radius:0_0_12px_12px] [background:transparent] font-sans text-left cursor-pointer"
            type="button"
            onClick={sg.billable.toggle}
            role="switch"
            aria-checked={sg.billable.onStr}
          >
            <span className="[font-size:14px] font-medium [color:#111827]">Billable by default</span>
            <span
              className="[width:38px] [height:22px] shrink-0 box-border [border-radius:11px] [padding:2px] flex [transition:background_.15s]"
              style={{ background: sg.billable.swBg, justifyContent: sg.billable.swJustify }}
            >
              <span className="[width:18px] [height:18px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)]" />
            </span>
          </button>
        </fieldset>
      </section>
    </>
  );
}

type DayBtn = SettingsVals["wdays"][number];
function DayButtons({ list }: { list: DayBtn[] }) {
  return (
    <div className="flex flex-wrap [gap:6px]">
      {list.map((t) => (
        <button
          key={t.id}
          className={DAY_BTN}
          style={{ border: "1px solid " + t.border, background: t.bg, fontWeight: t.weight, color: t.fg }}
          type="button"
          onClick={t.pick}
          aria-pressed={t.onStr}
          aria-label={t.full}
          data-tip={t.full}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function WorkTab({ sg }: { sg: SettingsVals }) {
  const timeBtn = (f: SettingsVals["tf"]["ws"], label: string) => (
    <button
      className="zt-btn [width:148px] [height:40px] box-border flex items-center justify-between [gap:8px] [padding:0_12px] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:14px] [color:#111827] cursor-pointer"
      style={{ border: "1px solid " + f.border }}
      type="button"
      onClick={f.open}
      aria-haspopup="listbox"
      aria-label={label}
    >
      {f.label}
      <ClockIcon />
    </button>
  );
  return (
    <section className={CARD}>
      <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
        <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">{sg.companyName + "'s Work schedule"}</h2>
        <InfoTip text="Your working days and hours. Timesheet and Workload use this for capacity." />
        {sg.roMgr && <InfoTip lock text={LOCK_MGR} />}
      </div>
      <fieldset className="zt-fs" disabled={sg.roMgr}>
        <div className="[padding:20px_24px_24px] [border-top:1px_solid_#F3F4F6] flex flex-col [gap:24px]">
          <div className="flex flex-col [gap:8px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Working days</span>
            <DayButtons list={sg.wdays} />
            <span className="[font-size:12px] [color:#6B7280]">{sg.offText}</span>
          </div>
          <div className="flex flex-col [gap:8px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Working hours</span>
            <span className="zt-schedule-times flex items-center [gap:10px]">
              {timeBtn(sg.tf.ws, "Start time")}
              <span className="[font-size:13px] [color:#6B7280]">to</span>
              {timeBtn(sg.tf.we, "End time")}
            </span>
            <span className="[font-size:12px] [color:#6B7280]" data-tip={sg.capTip || undefined}>
              Daily capacity: <span className="font-semibold [color:#374151]">{sg.dayCap}</span>
              <span className="[margin:0_6px] [color:#D1D5DB]">•</span>Weekly capacity: <span className="font-semibold [color:#374151]">{sg.weekCap}</span>
            </span>
          </div>
          <div className="flex flex-col [gap:8px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Break</span>
            <span className="flex items-center gap-3">
              <input className={BREAK_IN} aria-label="Break duration" placeholder="e.g. 1h 30m" value={sg.breakDuration} onChange={sg.setBreakDuration} />
              <span className="text-xs text-[#6B7280]">{sg.brLen}</span>
            </span>
            {sg.brNotShown && (
              <button
                className="zt-cell zt-rmph [align-self:flex-start] [height:30px] [margin:2px_0_0_-8px] flex items-center [gap:6px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-medium [color:#0070C9] cursor-pointer"
                type="button"
                onClick={sg.brShow}
              >
                <Plus />
                Set a different break for some days
              </button>
            )}
            {sg.brShown && (
              <div className="[margin-top:10px] [padding:14px_16px] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FAFBFC] flex flex-col [gap:10px]">
                <span className="flex items-center justify-between [gap:12px]">
                  <span className="[font-size:13px] font-medium [color:#374151]">Different break on</span>
                  {sg.brNoDays && (
                    <button
                      className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#6B7280] cursor-pointer"
                      type="button"
                      onClick={sg.brHide}
                    >
                      Cancel
                    </button>
                  )}
                </span>
                <DayButtons list={sg.brPick} />
                {sg.brDays.map((t) => (
                  <div key={t.id} className="zt-break-row flex items-center [gap:10px]">
                    <span className="[width:104px] [font-size:14px] [color:#111827]">{t.day}</span>
                    <input className={BREAK_IN} aria-label={t.day + " break duration"} placeholder="e.g. 30m" value={t.duration} onChange={t.setDuration} />
                    <span className="text-xs text-[#6B7280]">{t.cap}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          {sg.schedErr && <span className="[font-size:13px] [color:#B91C1C]">{sg.schedErrText}</span>}
        </div>
      </fieldset>
    </section>
  );
}

export function DeptsTab({ sg }: { sg: SettingsVals }) {
  return (
    <section className={CARD}>
      <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
        <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Departments</h2>
        <InfoTip text="Departments you can tag tasks with. Click a name to rename it." />
      </div>
      <div className="[border-top:1px_solid_#F3F4F6]">
        <SortableList onReorder={sg.reorderDepartments} onStart={sg.closeMenus} disabled={sg.departmentSortOff}>
          {sg.dl.map((t, i) => (
            // By position: a rename changes the row's sort id, and the name input must keep focus.
            <div
              key={i}
              data-sort-id={t.sortId}
              className="zt-deptrow group relative [min-height:56px] box-border [padding:8px_16px_8px_32px] flex items-center [gap:12px] [border-bottom:1px_solid_#F3F4F6]"
            >
              <button
                type="button"
                data-sort-handle={true}
                disabled={sg.departmentSortOff}
                aria-label={"Drag to reorder " + t.name}
                aria-keyshortcuts="ArrowUp ArrowDown"
                onClick={stop}
                className="zt-grip absolute left-1 flex h-7 w-6 cursor-grab items-center justify-center rounded border-0 bg-transparent p-0 text-[#9CA3AF] disabled:hidden"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="9" cy="5" r="1.8" />
                  <circle cx="15" cy="5" r="1.8" />
                  <circle cx="9" cy="12" r="1.8" />
                  <circle cx="15" cy="12" r="1.8" />
                  <circle cx="9" cy="19" r="1.8" />
                  <circle cx="15" cy="19" r="1.8" />
                </svg>
              </button>
              <button
                className="[width:28px] [height:28px] shrink-0 flex items-center justify-center [padding:0] [border:0] [border-radius:8px] cursor-pointer"
                style={{ background: t.bg }}
                type="button"
                onClick={t.openColor}
                aria-label="Change color"
                data-tip="Change color"
              >
                <span className="[width:10px] [height:10px] [border-radius:50%]" style={{ background: t.dot }} />
              </button>
              <input
                className="zt-dname grow min-w-0 [height:34px] box-border [border:1px_solid_transparent] [border-radius:8px] [padding:0_10px] [margin-left:-10px] font-sans [font-size:14px] font-medium [color:#111827] outline-none [background:transparent]"
                data-dname={t.ix}
                value={t.name}
                onChange={t.rename}
                onBlur={t.fix}
                aria-label="Department name"
              />
              <span className="shrink-0 [font-size:13px] [color:#6B7280]">{t.count}</span>
              <button
                className={MORE_BTN}
                style={{ background: t.moreBg }}
                type="button"
                onClick={t.openMenu}
                aria-haspopup="menu"
                aria-label={"Options for " + t.name}
                data-tip="More options"
              >
                <Dots />
              </button>
            </div>
          ))}
        </SortableList>
        {/* Colour button lined up with the rows above. */}
        <div className="zt-new-department [padding:14px_16px_16px_32px] flex items-center [gap:12px]">
          <button
            className="[width:28px] [height:28px] shrink-0 flex items-center justify-center [padding:0] [border:0] [border-radius:8px] cursor-pointer"
            style={{ background: sg.newDeptPal.bg }}
            type="button"
            onClick={sg.openNewDeptColor}
            aria-haspopup="dialog"
            aria-label="Color for the new department"
            data-tip="Change color"
          >
            <span className="[width:10px] [height:10px] [border-radius:50%]" style={{ background: sg.newDeptPal.dot }} />
          </button>
          <input
            className="zt-valin grow min-w-0 [height:38px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
            value={sg.newDept}
            onChange={sg.setNewDept}
            onKeyDown={sg.newDeptKey}
            placeholder="New department name"
            aria-label="New department name"
          />
          <button
            className="[height:38px] flex items-center [gap:6px] [padding:0_14px_0_12px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold [color:#FFFFFF]"
            style={{ background: sg.addDeptBg, cursor: sg.addDeptCur }}
            type="button"
            onClick={sg.addDept}
            disabled={sg.addDeptOff}
          >
            <Plus />
            Add department
          </button>
        </div>
      </div>
    </section>
  );
}

const SPRINT_INPUT = "zt-valin h-9 box-border border border-solid rounded-lg px-3 text-[13px] font-sans outline-none bg-white text-[#111827]";
const EMPLOYMENT = [
  { id: "full", name: "Full-time" },
  { id: "part", name: "Part-time" },
];
const SPRINT_GRID =
  "grid [grid-template-columns:minmax(0,1fr)_110px_90px] sm:[grid-template-columns:minmax(0,1fr)_140px_120px] gap-[12px] items-center px-[24px] border-t border-solid border-x-0 border-b-0 border-[#F3F4F6]";

/** SprintsView's Avatar (24 px here). */
function SmallAvatar({ p, size }: { p: { uid: string; photo: string; ini: string }; size: number }) {
  return (
    <span
      className="shrink-0 rounded-full inline-flex items-center justify-center font-bold overflow-hidden"
      style={{ width: size, height: size, fontSize: size <= 22 ? 9 : 10, background: p.uid ? "#E6F4FF" : "#F3F4F6", color: p.uid ? "#0060AD" : "#9CA3AF" }}
      aria-hidden="true"
    >
      {p.photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- a stored file or the Google picture, as the prototype
        <img src={p.photo} alt="" width={size} height={size} className="block object-cover w-full h-full" />
      ) : p.uid ? (
        p.ini
      ) : (
        "–"
      )}
    </span>
  );
}

/** SprintRulesSection.jsx: a sprint's length, the planned-hours band, and who works part time. */
export function SprintsTab({ sg }: { sg: SettingsVals }) {
  const s = sg.sprints;
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const people = s.people.filter((p) => p.name.toLowerCase().includes(needle));
  return (
    <>
      <section className={CARD}>
        <div className="[padding:20px_24px_16px]">
          <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Sprints</h2>
        </div>
        <div className="[padding:20px_24px_24px] [border-top:1px_solid_#F3F4F6] flex flex-col [gap:8px]">
          <label className="[font-size:13px] font-medium [color:#374151]" htmlFor="sprint-days">
            Sprint length
          </label>
          <span className="flex items-center [gap:10px]">
            <input
              id="sprint-days"
              className={SPRINT_INPUT + " w-[80px]"}
              style={{ borderColor: s.daysBad ? "#DC2626" : "#E5E7EB" }}
              inputMode="numeric"
              maxLength={2}
              value={s.days}
              onChange={s.setDays}
              aria-invalid={s.daysBad}
            />
            <span className="[font-size:13px] [color:#6B7280]">working days</span>
          </span>
        </div>
        <div className="[padding:0_24px_24px] flex flex-col [gap:8px]">
          <span className="flex items-center [gap:4px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Planned hours</span>
            <InfoTip text="How much of each person's available hours should be planned in a sprint." />
          </span>
          <span className="flex flex-wrap items-center [gap:10px] [font-size:13px] [color:#6B7280]">
            <input
              className={SPRINT_INPUT + " w-[64px]"}
              style={{ borderColor: s.planBad ? "#DC2626" : "#E5E7EB" }}
              inputMode="numeric"
              maxLength={3}
              value={s.planMin}
              onChange={s.setPlanMin}
              aria-label="Minimum planned hours, percent"
              aria-invalid={s.planBad}
            />
            <span>% minimum to</span>
            <input
              className={SPRINT_INPUT + " w-[64px]"}
              style={{ borderColor: s.planBad ? "#DC2626" : "#E5E7EB" }}
              inputMode="numeric"
              maxLength={3}
              value={s.planMax}
              onChange={s.setPlanMax}
              aria-label="Maximum planned hours, percent"
              aria-invalid={s.planBad}
            />
            <span>% maximum</span>
          </span>
        </div>
      </section>
      <section className={CARD}>
        <div className="[padding:16px_24px] flex flex-wrap items-center justify-between [gap:12px]">
          <span className="flex items-center [gap:4px]">
            <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Working hours</h2>
            <InfoTip text="Full-time employees follow the Work schedule unless you change their hours. Leave days are set in Sprints → Team (Available)." />
          </span>
          <input
            className={SPRINT_INPUT + " w-[200px]"}
            style={{ borderColor: "#E5E7EB" }}
            type="search"
            placeholder="Search people"
            aria-label="Search people"
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
          />
        </div>
        <div className={SPRINT_GRID + " h-[38px] bg-[#FAFBFC] text-[12px] font-medium text-[#6B7280]"}>
          <span>Person</span>
          <span>Employment</span>
          <span>Hours a day</span>
        </div>
        {people.map((p) => (
          <div key={p.uid} className={SPRINT_GRID + " min-h-[52px]"}>
            <span className="min-w-0 flex items-center gap-[10px]">
              <SmallAvatar p={p} size={24} />
              <span className="truncate text-[14px] text-[#111827]">{p.name}</span>
            </span>
            <SelectMenu
              className="zt-btn h-9 w-full box-border flex items-center gap-[8px] border border-solid border-[#E5E7EB] rounded-lg px-[10px] bg-white font-sans text-[13px] text-[#111827] text-left cursor-pointer"
              label={"Employment of " + p.name}
              value={p.part ? "part" : "full"}
              options={EMPLOYMENT}
              onPick={p.setType}
              chevron
            />
            <input
              className={SPRINT_INPUT + " w-full"}
              style={{ borderColor: p.bad ? "#DC2626" : "#E5E7EB" }}
              value={p.hours}
              onChange={p.setHours}
              onBlur={p.fillHours}
              aria-label={"Hours a day for " + p.name}
              aria-invalid={p.bad}
            />
          </div>
        ))}
        {!people.length && (
          <p className="m-0 px-[24px] py-[16px] text-[13px] text-[#9CA3AF] border-t border-solid border-x-0 border-b-0 border-[#F3F4F6]">No one found.</p>
        )}
      </section>
    </>
  );
}

function MemberRows({ sg }: { sg: SettingsVals }) {
  const o = sg.tmOwner;
  return (
    <>
      <div className={"zt-member-heading [height:36px] box-border [padding:0_12px_0_20px] " + MEMBER_GRID + " [border-bottom:1px_solid_#F3F4F6] [background:#F9FAFB] [font-size:12px] font-medium [color:#6B7280]"}>
        <span>Member</span>
        <span>Role</span>
        <span>Status</span>
        <span />
      </div>
      <div className={"zt-member-row [min-height:60px] box-border [padding:10px_12px_10px_20px] " + MEMBER_GRID + " [border-bottom:1px_solid_#F3F4F6]"}>
        <span className="min-w-0 flex items-center [gap:12px]">
          <span className={AVATAR} style={{ background: o.avBg, color: o.avFg }}>
            <Face a={o} />
          </span>
          <span className="min-w-0 flex flex-col [gap:1px]">
            <span className="[font-size:14px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{o.main}</span>
            {o.hasSub && <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{o.sub}</span>}
          </span>
        </span>
        <span className="[font-size:13px] font-semibold [color:#111827]" style={{ paddingLeft: sg.ownerPad }}>
          Owner
        </span>
        <span className={STATUS_PILL} style={{ background: o.stBg, color: o.stFg }}>
          <span className="[width:6px] [height:6px] [border-radius:50%]" style={{ background: o.stDot }} />
          {o.stLabel}
        </span>
        <span />
      </div>
      {sg.tmRows.map((t) => (
        <div
          key={t.id}
          className={["zt-member-row [min-height:60px] box-border [padding:10px_12px_10px_20px] " + MEMBER_GRID + " [border-bottom:1px_solid_#F3F4F6]", t.rowCls].filter(Boolean).join(" ")}
        >
          <span className="min-w-0 flex items-center [gap:12px]">
            <span className={AVATAR} style={{ background: t.avBg, color: t.avFg }}>
              <Face a={t} />
            </span>
            <span className="min-w-0 flex flex-col [gap:1px]">
              <span className="[font-size:14px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.main}</span>
              {t.hasSub && <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{t.sub}</span>}
            </span>
          </span>
          <button className={ROLE_BTN} style={{ border: "1px solid " + t.roleBorder }} type="button" onClick={t.openRole} aria-haspopup="listbox">
            {t.roleLabel}
            <Chevron />
          </button>
          <span className={STATUS_PILL} style={{ background: t.stBg, color: t.stFg }}>
            <span className="[width:6px] [height:6px] [border-radius:50%]" style={{ background: t.stDot }} />
            {t.stLabel}
          </span>
          <button
            className="zt-icon zt-xcl zt-edit [width:28px] [height:28px] [justify-self:end] [border:0] [border-radius:6px] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
            style={{ background: t.moreBg }}
            type="button"
            onClick={t.openMenu}
            aria-haspopup="menu"
            aria-label={"Options for " + t.email}
            data-tip="More options"
          >
            <Dots />
          </button>
        </div>
      ))}
      <div className={["zt-settings-invite [padding:14px_12px_16px_20px] grid [grid-template-columns:minmax(0,_1fr)_156px_132px_44px] items-start [gap:12px]", "zt-edit " + sg.tmNewRoleCls].join(" ")}>
        <span className="flex flex-col [gap:6px]">
          <input
            className="zt-valin w-full [height:34px] box-border [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
            style={{ border: "1px solid " + sg.tmInBorder }}
            type="email"
            value={sg.tmNew}
            onChange={sg.tmSetNew}
            onKeyDown={sg.tmKey}
            placeholder="name@company.com"
            aria-label="Email to invite"
          />
          {sg.tmErr && <span className="[font-size:12px] [color:#B91C1C]">{sg.tmErrText}</span>}
        </span>
        <button className={ROLE_BTN} style={{ border: "1px solid " + sg.tmNewRole.roleBorder }} type="button" onClick={sg.tmNewRole.openRole} aria-haspopup="listbox">
          {sg.tmNewRole.roleLabel}
          <Chevron />
        </button>
        <button
          className="[grid-column:span_2] [justify-self:start] [height:34px] flex items-center [gap:6px] [padding:0_14px_0_12px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold [color:#FFFFFF] whitespace-nowrap"
          style={{ background: sg.tmAddBg, cursor: sg.tmAddCur }}
          type="button"
          onClick={sg.tmAdd}
          disabled={sg.tmAddOff}
        >
          <Plus />
          Invite member
        </button>
      </div>
    </>
  );
}

function TeamRows({ sg }: { sg: SettingsVals }) {
  return (
    <>
      <div className="zt-settings-team-heading [height:36px] box-border [padding:0_12px_0_20px] grid [grid-template-columns:minmax(0,_1fr)_200px_44px] items-center [gap:12px] [border-bottom:1px_solid_#F3F4F6] [background:#F9FAFB] [font-size:12px] font-medium [color:#6B7280]">
        <span>Team</span>
        <span>Members</span>
        <span />
      </div>
      {sg.teamRows.map((t) => (
        <div key={t.id} className="[border-bottom:1px_solid_#F3F4F6]">
          <div
            className="zt-settings-team-row zt-row [min-height:60px] box-border [padding:10px_12px_10px_14px] grid [grid-template-columns:minmax(0,_1fr)_200px_44px] items-center [gap:12px] cursor-pointer"
            role="button"
            tabIndex={0}
            onClick={t.toggle}
            onKeyDown={activateOnKey(t.toggle)}
            aria-expanded={t.openStr}
          >
            <span className="min-w-0 flex items-center [gap:10px]">
              <svg
                className="[transition:transform_.15s]"
                style={{ transform: "rotate(" + t.chev + ")" }}
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#6B7280"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m9 6 6 6-6 6" />
              </svg>
              <span className="[width:32px] [height:32px] shrink-0 [border-radius:50%] overflow-hidden [font-size:13px] font-bold flex items-center justify-center" style={{ background: t.bg, color: t.fg }}>
                <Face a={t} />
              </span>
              <span className="min-w-0 grow flex flex-col [gap:1px]">
                {t.editing && (
                  <input
                    className="zt-dname w-full [height:30px] box-border [border:1px_solid_#0091FF] [border-radius:6px] [padding:0_8px] [margin-left:-9px] font-sans [font-size:14px] font-medium [color:#111827] outline-none [background:#FFFFFF]"
                    data-tname={t.id}
                    value={t.name}
                    onClick={stop}
                    onChange={t.rename}
                    onBlur={t.doneEdit}
                    onKeyDown={t.editKey}
                    aria-label="Team name"
                  />
                )}
                {t.notEditing && (
                  <span className="flex items-center [gap:8px] min-w-0">
                    <span className="[font-size:14px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                    {t.isDefault && (
                      <>
                        <span className="shrink-0 [height:20px] flex items-center [padding:0_7px] [border-radius:10px] [background:#E6F4FF] [color:#0060AD] [font-size:11px] font-semibold">Default</span>
                        <InfoTip className="[margin-left:-4px]" text="Everyone in the workspace is in this team. People join it when they’re added in Members and roles." />
                      </>
                    )}
                  </span>
                )}
                <span className="[font-size:12px] [color:#6B7280]">{t.countLabel}</span>
              </span>
            </span>
            <span className="flex items-center [padding-left:6px]">
              {t.stack.map((a) => (
                <span
                  key={a.id}
                  className="[width:28px] [height:28px] [margin-left:-6px] box-border [border:2px_solid_#FFFFFF] [border-radius:50%] overflow-hidden [font-size:10px] font-semibold flex items-center justify-center"
                  style={{ background: a.avBg, color: a.avFg }}
                >
                  <Face a={a} />
                </span>
              ))}
              {t.hasMore && (
                <span className="[min-width:28px] [height:28px] [margin-left:-6px] box-border [padding:0_6px] [border:2px_solid_#FFFFFF] [border-radius:14px] [background:#F3F4F6] [color:#4B5563] [font-size:11px] font-semibold flex items-center justify-center">
                  {t.more}
                </span>
              )}
              {t.canAdd && (
                <button
                  className="zt-addav [width:28px] [height:28px] [margin-left:4px] shrink-0 box-border [border:1.5px_dashed_#C4C9D1] [border-radius:50%] [background:#FFFFFF] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                  type="button"
                  onClick={t.openAdd}
                  aria-label={"Add people to " + t.name}
                  data-tip="Add people"
                >
                  <AddPeopleIcon size={14} />
                </button>
              )}
            </span>
            <button
              className="zt-icon zt-xcl zt-edit [width:28px] [height:28px] [justify-self:end] [border:0] [border-radius:6px] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
              style={{ background: t.moreBg }}
              type="button"
              onClick={t.openMenu}
              aria-haspopup="menu"
              aria-label={"Options for " + t.name}
              data-tip="More options"
            >
              <Dots />
            </button>
          </div>
          {t.open && (
            <div className="[margin:0_16px_14px_50px] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FAFBFC] [padding:6px_6px_8px]">
              {t.canPhoto && (
                <div className="flex items-center [gap:16px] [padding:8px_8px_12px]">
                  <PictureInput a={t} bg={t.bg} fg={t.fg} tip="Change photo" label={"Upload photo for " + t.name} upload={t.upload} />
                  <span className="min-w-0 flex flex-col [gap:2px]">
                    <span className="[font-size:13px] font-medium [color:#111827]">Team photo</span>
                    <span className="[font-size:12px] [color:#6B7280]" role="status">
                      {t.photoBusy ? "Uploading…" : "PNG, JPEG or WebP, up to 2 MB"}
                    </span>
                    {t.photoError && (
                      <span className="[font-size:12px] [color:#B91C1C]" role="alert">
                        {t.photoError}
                      </span>
                    )}
                    {t.hasPhoto && !t.photoBusy && (
                      <button className={REMOVE_PICTURE} type="button" onClick={t.removePhoto} aria-label={"Remove photo of " + t.name}>
                        Remove photo
                      </button>
                    )}
                  </span>
                </div>
              )}
              {t.people.map((a) => (
                <div key={a.id} className="[min-height:44px] box-border [padding:6px_6px_6px_8px] flex items-center [gap:10px]">
                  <span className="[width:28px] [height:28px] shrink-0 [border-radius:50%] overflow-hidden [font-size:11px] font-semibold flex items-center justify-center" style={{ background: a.avBg, color: a.avFg }}>
                    <Face a={a} />
                  </span>
                  <span className="min-w-0 grow flex flex-col [gap:1px]">
                    <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{a.main}</span>
                    <span className="[font-size:12px] [color:#6B7280]">{a.role}</span>
                  </span>
                  {a.canRemove && (
                    <button
                      className="zt-icon zt-xcl [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={a.remove}
                      aria-label={"Remove " + a.main + " from team"}
                      data-tip="Remove from team"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                        <path d="M6 6l12 12M18 6 6 18" />
                      </svg>
                    </button>
                  )}
                </div>
              ))}
              {t.empty && <span className="block [padding:10px_8px] [font-size:13px] [color:#9CA3AF]">No one in this team yet.</span>}
              {t.canAdd && (
                <button
                  className="zt-cell [height:32px] [margin:4px_0_0_2px] flex items-center [gap:8px] [padding:0_10px] [border:0] [border-radius:8px] [background:transparent] font-sans [font-size:13px] font-medium [color:#0070C9] cursor-pointer"
                  type="button"
                  onClick={t.openAdd}
                >
                  <AddPeopleIcon size={15} />
                  Add people
                </button>
              )}
            </div>
          )}
        </div>
      ))}
      <div className="zt-new-team zt-edit [padding:14px_16px_16px_20px] flex items-center [gap:10px]">
        <input
          className="zt-valin grow min-w-0 [height:38px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
          value={sg.newTeam}
          onChange={sg.setNewTeam}
          onKeyDown={sg.newTeamKey}
          placeholder="New team name, like SEO or Ishrat's team"
          aria-label="New team name"
        />
        <button
          className="[height:38px] flex items-center [gap:6px] [padding:0_14px_0_12px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold [color:#FFFFFF] whitespace-nowrap"
          style={{ background: sg.addTeamBg, cursor: sg.addTeamCur }}
          type="button"
          onClick={sg.addTeam}
          disabled={sg.addTeamOff}
        >
          <Plus />
          Create team
        </button>
      </div>
    </>
  );
}

export function TeamTab({ sg }: { sg: SettingsVals }) {
  return (
    <section className={["zt-team-card [max-width:760px] [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF]", sg.tmRoCls].filter(Boolean).join(" ")}>
      <div className="[padding:0_24px] flex items-center [gap:12px] [border-bottom:1px_solid_#E5E7EB]">
        <div className="flex [gap:24px] min-w-0" role="tablist" aria-label="Team and roles">
          {sg.tmTabs.map((t) => (
            <button
              key={t.id}
              className="zt-tab [height:52px] box-border flex items-center [gap:8px] [padding:2px_2px_0] [margin-bottom:-1px] [border:0] [background:transparent] font-sans [font-size:14px] cursor-pointer whitespace-nowrap"
              style={{ borderBottom: "2px solid " + t.line, fontWeight: t.weight, color: t.fg }}
              type="button"
              role="tab"
              onClick={t.pick}
              aria-selected={t.onStr}
            >
              {t.label}
              <span
                className="[min-width:20px] [height:20px] box-border [padding:0_6px] [border-radius:10px] [font-size:11px] font-semibold flex items-center justify-center"
                style={{ background: t.cBg, color: t.cFg }}
              >
                {t.count}
              </span>
            </button>
          ))}
        </div>
        <span className="ml-auto flex items-center [gap:2px]">
          <InfoTip
            text={
              sg.tmMembersTab
                ? "Only people on this list can sign in to " + sg.companyName + ". Removing someone blocks them right away."
                : sg.tmTeamsTab
                  ? "Group people by skill or by manager. A person can be in more than one team."
                  : ""
            }
          />
          {sg.roTeam && <InfoTip lock text={LOCK_MGR} />}
        </span>
      </div>
      {sg.tmMembersTab && <MemberRows sg={sg} />}
      {sg.tmTeamsTab && <TeamRows sg={sg} />}
    </section>
  );
}
