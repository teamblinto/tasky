"use client";
// Settings (components/views/SettingsView.jsx): the left nav (My settings,
// Workspace settings, Integrations), the personal tabs (Profile,
// Notifications, Preferences with the Sidebar card, Workspaces) and the
// floating save bar. Markup and classes are the prototype's; values come
// from settingsValues.ts. Profile adds a picture upload (differences.md #44).
// The workspace tabs are WorkspaceTabs.tsx, their menus SettingsMenus.tsx.
import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import { InfoTip } from "@/ui/InfoTip";
import { DeviceSection } from "@/ui/pwa/DeviceSection";
import { AiAppsSection } from "./AiAppsSection";
import { ApiTokensSection } from "./ApiTokensSection";
import { ImportsSection } from "./ImportsSection";
import type { SettingsVals } from "./settingsValues";
import { TrashSection } from "./TrashSection";
import { CompanyTab, DeptsTab, SprintsTab, TasksTab, TeamTab, WorkTab } from "./WorkspaceTabs";
import { DangerZoneSection, TransferOwnershipSection } from "./WorkspaceLifecycle";

const NAV_ITEMS: [string, string][] = [
  ["mytasks", "My Tasks"],
  ["managing", "Managed by Me"],
  ["timesheet", "Timesheet"],
  ["workload", "Workload"],
  ["sprints", "Sprints"],
  ["team", "Team"],
  ["favorites", "Favorites"],
];

/**
 * Floating save bar (View:17-106): hidden until something changes, then
 * "You have unsaved changes · Discard · Save changes"; after a save, "Saved"
 * for 1.6 s.
 */
export function SaveBar({ sg }: { sg: Pick<SettingsVals, "saveDirty" | "saveOff" | "saveOffWhy" | "saveChanges" | "discardChanges"> }) {
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const dirty = !!sg.saveDirty;
  const off = !!sg.saveOff;
  const [wasDirty, setWasDirty] = useState(dirty);
  if (wasDirty !== dirty) {
    setWasDirty(dirty);
    // Clean again right after Save was pressed: show "Saved" briefly.
    // eslint-disable-next-line react-hooks/refs -- the prototype's render-time check (View:24-31): saving is set by the click that made it clean
    if (!dirty && saving.current) setSaved(true);
    if (dirty) setSaved(false);
    if (error) setError("");
    // eslint-disable-next-line react-hooks/refs -- as above
    saving.current = false;
  }
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 1600);
    return () => clearTimeout(t);
  }, [saved]);
  if (!dirty && !saved) return null;
  return (
    <div className="zt-settings-savebar sticky [bottom:16px] [z-index:5] [max-width:760px] w-full box-border flex justify-center [margin-top:auto] pointer-events-none">
      <div
        className="zt-savebar-card pointer-events-auto flex items-center justify-between [gap:32px] [width:min(560px,_100%)] box-border [padding:8px_8px_8px_18px] [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] font-sans"
        role="status"
        aria-live="polite"
      >
        {saved ? (
          <span className="flex items-center [gap:6px] [padding:6px_8px_6px_0] [font-size:13px] font-medium [color:#067647]">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m5 12 5 5 9-10" />
            </svg>
            Saved
          </span>
        ) : (
          <Fragment>
            <span className="flex items-center [gap:8px] [font-size:13px] font-medium [color:#B45309] whitespace-nowrap">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v4.5M12 16h.01" />
              </svg>
              You have unsaved changes
            </span>
            {!!error && (
              <span className="min-w-0 [font-size:13px] [color:#DC2626]" role="alert">
                {error}
              </span>
            )}
            <span className="flex items-center [gap:8px]">
              <button
                className="zt-btn [height:32px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                type="button"
                onClick={() => {
                  saving.current = false;
                  setError("");
                  sg.discardChanges();
                }}
              >
                Discard
              </button>
              <button
                className={
                  "[height:32px] [padding:0_14px] [border:0] [border-radius:8px] font-sans [font-size:13px] font-semibold [color:#FFFFFF] whitespace-nowrap " +
                  (off ? "[background:#99C9F0] cursor-default" : "[background:#0070C9] hover:[background:#005EA8] cursor-pointer")
                }
                type="button"
                aria-disabled={off ? "true" : undefined}
                data-tip={off ? sg.saveOffWhy || undefined : undefined}
                onClick={() => {
                  if (off) return;
                  saving.current = true;
                  const err = sg.saveChanges();
                  if (err) {
                    saving.current = false;
                    setError(typeof err === "string" ? err : "Couldn't save your changes.");
                  } else {
                    setError("");
                  }
                }}
              >
                Save changes
              </button>
            </span>
          </Fragment>
        )}
      </div>
    </div>
  );
}

type NavTab = SettingsVals["tabs"][number];
function NavTabs({ list }: { list: NavTab[] }) {
  return (
    <>
      {list.map((t) => (
        <button
          key={t.id}
          className="zt-cell [height:38px] flex items-center [gap:10px] [padding:0_12px] [border:0] [border-radius:8px] font-sans [font-size:14px] text-left cursor-pointer"
          style={{ background: t.bg, fontWeight: t.weight, color: t.fg }}
          type="button"
          onClick={t.pick}
          aria-current={t.currentStr}
        >
          {t.label}
        </button>
      ))}
    </>
  );
}

const HEADING = "[height:28px] flex items-center [padding:0_12px] [margin-bottom:2px] [font-size:12px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.04em]";
const CARD = "[max-width:760px] [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF]";
const INPUT = "zt-valin w-full [height:40px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_12px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]";
const SEG_BTN = "[height:32px] flex items-center [gap:6px] [padding:0_12px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] cursor-pointer whitespace-nowrap";
export const SWITCH = "[width:38px] [height:22px] shrink-0 box-border [border-radius:11px] [padding:2px] flex [transition:background_.15s]";
export const KNOB = "[width:18px] [height:18px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)]";

function ProfileTab({ sg, signOut }: { sg: SettingsVals; signOut: () => void }) {
  return (
    <section className={CARD}>
      <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
        <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Edit profile</h2>
        <InfoTip text="Your personal information and account details." />
      </div>
      <div className="[padding:20px_24px_24px] [border-top:1px_solid_#F3F4F6] flex flex-col [gap:20px]">
        <div className="flex items-center [gap:16px]">
          <label className="zt-avup relative [width:72px] [height:72px] shrink-0 cursor-pointer" data-tip="Change photo">
            <span className="[width:72px] [height:72px] shrink-0 box-border [border-radius:50%] overflow-hidden [background:#DBEAFE] [color:#1E40AF] [font-size:24px] font-bold flex items-center justify-center">
              {sg.av.hasPhoto && (
                // eslint-disable-next-line @next/next/no-img-element -- a stored file or the Google picture, as the prototype
                <img className="w-full h-full object-cover" src={sg.av.photo} alt="" />
              )}
              {sg.av.noPhoto && <Fragment>{sg.av.ini}</Fragment>}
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
              onChange={(event) => void sg.av.upload(event)}
              aria-label="Upload your photo"
            />
          </label>
          <span className="min-w-0 flex flex-col [gap:2px]">
            <span className="[font-size:18px] font-semibold [color:#111827]">{sg.av.nameShow}</span>
            <span className="[font-size:13px] [color:#6B7280]">{sg.av.sub}</span>
            {sg.av.custom && (
              <button
                className="zt-cell zt-rmph [align-self:flex-start] [height:26px] [margin:4px_0_0_-6px] [padding:0_6px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#6B7280] cursor-pointer"
                type="button"
                onClick={sg.av.removePhoto}
              >
                Remove photo
              </button>
            )}
          </span>
        </div>
        <div className="zt-settings-fields grid [grid-template-columns:1fr_1fr] [gap:16px]">
          <label className="flex flex-col [gap:6px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Name</span>
            <input className={INPUT} value={sg.name} onChange={sg.setName} placeholder="Your name" />
          </label>
          <label className="flex flex-col [gap:6px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Job title</span>
            <input className={INPUT} value={sg.title} onChange={sg.setTitle} placeholder="e.g. Frontend Developer" />
          </label>
        </div>
      </div>
      <div className="[padding:20px_24px_24px] [border-top:1px_solid_#F3F4F6] flex flex-col [gap:12px]">
        <span className="flex items-center [gap:4px]">
          <span className="[font-size:14px] font-semibold [color:#111827]">Workspace account</span>
          <InfoTip text="You access this workspace using your Google account." />
        </span>
        <div className="zt-account-card box-border [padding:14px_16px] [border:1px_solid_#E5E7EB] [border-radius:10px] flex items-center [gap:14px]">
          <span className="[width:40px] [height:40px] shrink-0 box-border [border:1px_solid_#E5E7EB] [border-radius:10px] [background:#FFFFFF] flex items-center justify-center">
            <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
              <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
            </svg>
          </span>
          <span className="grow min-w-0 flex flex-col [gap:2px]">
            <span className="flex items-center [gap:8px]">
              <span className="[font-size:14px] font-semibold [color:#111827]">Google</span>
              <span className="[height:20px] flex items-center [gap:4px] [padding:0_8px] [border-radius:10px] [background:#ECFDF3] [color:#067647] [font-size:11px] font-semibold">
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="m5 12 5 5 9-10" />
                </svg>
                Connected
              </span>
            </span>
            <span className="[font-size:13px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{sg.email}</span>
          </span>
          <a
            className="zt-btn [height:36px] shrink-0 flex items-center [gap:8px] [padding:0_14px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] no-underline"
            href="#"
            onClick={(event) => {
              event.preventDefault();
              signOut();
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <path d="m16 17 5-5-5-5" />
              <path d="M21 12H9" />
            </svg>
            Log out
          </a>
        </div>
      </div>
    </section>
  );
}

function PrefsTab({ sg }: { sg: SettingsVals }) {
  const hidden = new Set(sg.navHidden);
  const rows = NAV_ITEMS.filter(([key]) => key !== "team" || sg.showTeamNav);
  const segs = (list: SettingsVals["dateOpts"]) => (
    <span className="[align-self:flex-start] [height:36px] box-border flex items-center [gap:2px] [padding:2px] [border-radius:8px] [background:#F1F3F5]">
      {list.map((t) => (
        <button key={t.id} className={SEG_BTN} style={{ background: t.bg, boxShadow: t.shadow, fontWeight: t.weight }} type="button" onClick={t.pick} aria-pressed={t.onStr}>
          {t.label}
        </button>
      ))}
    </span>
  );
  return (
    <>
      <section className={CARD}>
        <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
          <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Date and time</h2>
          <InfoTip text="How dates and times show for you across Tasky. Only you see these." />
        </div>
        <div className="[padding:20px_24px_24px] [border-top:1px_solid_#F3F4F6] flex flex-col [row-gap:20px]">
          <div className="flex flex-col [gap:8px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Date format</span>
            {segs(sg.dateOpts)}
          </div>
          <div className="flex flex-col [gap:8px]">
            <span className="[font-size:13px] font-medium [color:#374151]">Time format</span>
            {segs(sg.timeOpts)}
          </div>
          {!!sg.dateTimeExample && <p className="[margin:-8px_0_0] [font-size:12px] [color:#6B7280]">{sg.dateTimeExample}</p>}
        </div>
      </section>
      {/* SidebarItemsSection.jsx: which pages show in the sidebar; applied with "Save changes". */}
      <section id="sidebar-settings" className="zt-settings-card [max-width:760px] [border:1px_solid_#E5E7EB] [border-radius:12px] [background:#FFFFFF] [scroll-margin-top:16px]">
        <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
          <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Sidebar</h2>
          <InfoTip text="Choose which pages and sections show in your sidebar. Dashboard and Inbox always show." />
        </div>
        {rows.map(([key, label]) => {
          const on = !hidden.has(key);
          return (
            <button
              key={key}
              className="w-full [min-height:44px] box-border [padding:8px_24px] flex items-center justify-between [gap:24px] [border-top:1px_solid_#F3F4F6] [border-left:0] [border-right:0] [border-bottom:0] [background:transparent] font-sans text-left cursor-pointer"
              type="button"
              role="switch"
              aria-checked={on ? "true" : "false"}
              onClick={() => sg.toggleNav(key)}
            >
              <span className="[font-size:14px] font-medium [color:#111827]">{label}</span>
              <span className={SWITCH} style={{ background: on ? "#0091FF" : "#D1D5DB", justifyContent: on ? "flex-end" : "flex-start" }}>
                <span className={KNOB} />
              </span>
            </button>
          );
        })}
      </section>
    </>
  );
}

function NotifTab({ sg }: { sg: SettingsVals }) {
  return (
    <>
      <DeviceSection pushKey={sg.pushKey} />
      <section className={CARD}>
        <div className="[padding:20px_24px_16px] flex items-center [gap:4px]">
          <h2 className="[margin:0] [font-size:16px] font-semibold [color:#111827]">Inbox notifications</h2>
          <InfoTip text="Choose what shows up in your Inbox. Devices with push notifications on get the same ones." />
        </div>
        {sg.notifs.map((t) => (
          <button
            key={t.id}
            className="w-full [min-height:64px] box-border [padding:12px_24px] flex items-center justify-between [gap:24px] [border-top:1px_solid_#F3F4F6] [border-left:0] [border-right:0] [border-bottom:0] [background:transparent] font-sans text-left cursor-pointer"
            type="button"
            onClick={t.toggle}
            role="switch"
            aria-checked={t.onStr}
          >
            <span className="flex flex-col [gap:2px]">
              <span className="[font-size:14px] font-medium [color:#111827]">{t.label}</span>
              <span className="[font-size:12px] [color:#6B7280]">{t.desc}</span>
            </span>
            <span className={SWITCH} style={{ background: t.swBg, justifyContent: t.swJustify }}>
              <span className={KNOB} />
            </span>
          </button>
        ))}
      </section>
    </>
  );
}

const wsInitials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("") || "W";

/** WorkspacesSection.jsx: the workspaces this person belongs to; switch, or create one (approved creators). */
function WorkspacesTab({ sg }: { sg: SettingsVals }) {
  const { list, canCreate, create } = sg.myWorkspaces;
  return (
    <section className="max-w-[760px] shrink-0 overflow-hidden rounded-[12px] border border-solid border-[#e5e7eb] bg-white">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-[24px] pt-[20px] pb-[16px]">
        <div className="flex min-h-[34px] min-w-0 flex-[1_1_240px] items-center gap-[4px]">
          <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Workspaces</h2>
          <InfoTip text="Workspaces you belong to. Switch between them or create a new one." />
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={create}
            className="zt-primary flex h-[34px] shrink-0 cursor-pointer items-center gap-[6px] rounded-[8px] border-0 bg-[#0070C9] px-[12px] text-[13px] font-medium text-white"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Create workspace
          </button>
        )}
      </div>
      {list.map((ws) => (
        <div key={ws.slug} className="zt-row flex items-center gap-[14px] border-0 border-t border-solid border-[#f3f4f6] px-[24px] py-[14px]">
          <span className="flex h-[36px] w-[36px] shrink-0 items-center justify-center overflow-hidden rounded-[8px] bg-[#E6F4FF] text-[13px] font-bold text-[#0060AD]">
            {/* eslint-disable-next-line @next/next/no-img-element -- a stored logo file, as the prototype */}
            {ws.logo ? <img src={ws.logo} alt="" className="h-full w-full object-cover" /> : wsInitials(ws.name)}
          </span>
          <span className="flex min-w-0 grow flex-col gap-[2px]">
            <span className="flex items-center gap-[8px]">
              <span className="truncate text-[14px] font-medium text-[#111827]">{ws.name}</span>
              <span className="shrink-0 rounded-[6px] bg-[#F3F4F6] px-[6px] py-[1px] text-[11px] font-semibold text-[#4B5563]">{ws.role}</span>
            </span>
            <span className="truncate text-[12px] text-[#6b7280]">{ws.link}</span>
          </span>
          {ws.current ? (
            <span className="shrink-0 rounded-[999px] bg-[#ECFDF3] px-[10px] py-[4px] text-[12px] font-medium text-[#067647]">Current</span>
          ) : (
            <button
              type="button"
              onClick={ws.switchTo}
              className="zt-btn h-[32px] shrink-0 cursor-pointer rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[12px] text-[13px] font-medium text-[#374151]"
            >
              Switch
            </button>
          )}
        </div>
      ))}
      <div className="border-0 border-t border-solid border-[#f3f4f6] px-[24px] py-[12px] text-[12px] text-[#6b7280]">
        Deleted a workspace you own? Restore it within 30 days from{" "}
        <Link className="text-[#0060AD]" href="/deleted-workspaces">
          Deleted workspaces
        </Link>
        .
      </div>
    </section>
  );
}

export function SettingsView({ sg, signOut }: { sg: SettingsVals; signOut: () => void }) {
  if (!sg.show) return null;
  return (
    <main className="zt-page zt-page-settings grow min-h-0 box-border [padding:24px_32px_12px] grid [grid-template-columns:220px_minmax(0,_1fr)] [gap:32px]">
      {/* Scrolls on its own when the window is short. */}
      <nav className="zt-settings-nav min-h-0 overflow-y-auto flex flex-col [gap:2px] [padding-bottom:8px] [&>*]:shrink-0" aria-label="Settings sections">
        <span className={HEADING}>My settings</span>
        <NavTabs list={sg.tabs} />
        {sg.showCompany && (
          <>
            <div className="[height:1px] [margin:12px_12px] [background:#E5E7EB]" />
            <span className={HEADING}>Workspace settings</span>
            <NavTabs list={sg.ctabs} />
          </>
        )}
        {/* Integrations: Imports / Exports (owner, managers) and Tasky API (not guests). */}
        {!!sg.itabs.length && (
          <>
            <div className="[height:1px] [margin:12px_12px] [background:#E5E7EB]" />
            <span className={HEADING}>Integrations</span>
            <NavTabs list={sg.itabs} />
          </>
        )}
      </nav>
      <div className="zt-settings-body zt-scroll min-h-0 overflow-y-auto flex flex-col [gap:24px] [padding-bottom:8px]">
        {sg.isProfile && <ProfileTab sg={sg} signOut={signOut} />}
        {sg.isPrefs && <PrefsTab sg={sg} />}
        {sg.isNotif && <NotifTab sg={sg} />}
        {sg.isWorkspaces && <WorkspacesTab sg={sg} />}
        {sg.isApps && <AiAppsSection a={sg.apps} />}
        {sg.isTasks && <TasksTab sg={sg} />}
        {sg.isWork && <WorkTab sg={sg} />}
        {sg.isCompany && <CompanyTab sg={sg} />}
        {sg.isCompany && <DangerZoneSection v={sg.lifecycle} />}
        {sg.isDepts && <DeptsTab sg={sg} />}
        {sg.isTeam && <TeamTab sg={sg} />}
        {sg.isTeam && <TransferOwnershipSection v={sg.lifecycle} />}
        {sg.isSprints && <SprintsTab sg={sg} />}
        {sg.isTrash && <TrashSection t={sg.trash} />}
        {sg.isImports && <ImportsSection im={sg.imports} />}
        {sg.isApi && <ApiTokensSection a={sg.api} />}
        {sg.showSave && <SaveBar sg={sg} />}
      </div>
    </main>
  );
}
