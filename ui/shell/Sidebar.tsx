"use client";

// Prototype components/Sidebar.jsx: the brand row with the workspace and the
// collapse button, the main navigation, Favorites, the Spaces tree (folders,
// projects, inline rename, drag reorder), the Folders and Projects sections
// for members and guests, and the profile control in place of the demo
// AccountSwitcher (O16). Markup, class strings, copy, data-* and ARIA
// verbatim; the values come from ui/places/placeValues.ts.
import { Fragment, useEffect, useRef, type MouseEvent } from "react";
import { SortableList } from "@/ui/SortableList";
import type { PlaceValues } from "@/ui/places/placeValues";
import { ProfileControl } from "./ProfileControl";
import type { Shell } from "./types";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

type SpaceRow = PlaceValues["sideSpaces"][number];
type FolderRow = SpaceRow["folders"][number];
type ProjectRowVals = SpaceRow["projects"][number];

// The project icon: a board (rounded square with three columns).
function ProjectIcon() {
  return (
    <svg className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M7 8h10M7 12h10M7 16h6" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="#E5E7EB" stroke="#6B7280" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function MoreDots() {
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
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

// One project in the sidebar (directly in a space, or `nested` in a folder).
function ProjectRow({ e, r, nested }: { e: Shell; r: ProjectRowVals; nested?: boolean }) {
  const pad = nested ? 48 : 30;
  return (
    <div id={"zt-project-" + r.id} className="zt-nav zt-pjrow relative flex items-center [gap:2px] [height:32px] [padding:0_4px_0_0] [border-radius:8px]" data-sort-id={r.id} style={{ background: r.bg }}>
      {r.canReorder && r.notRenaming && (
        <button
          style={{ left: pad - 26 }}
          className="zt-pjdrag absolute top-[4px] flex h-[24px] w-[24px] items-center justify-center rounded border-0 bg-transparent p-0 text-[#9CA3AF] cursor-grab"
          type="button"
          data-sort-handle={true}
          aria-keyshortcuts="ArrowUp ArrowDown"
          onClick={e.stop}
          aria-label={"Drag to reorder " + r.name}
          data-tip="Drag to reorder"
        >
          <svg width="14" height="16" viewBox="0 0 16 20" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="4" r="1.4" />
            <circle cx="11" cy="4" r="1.4" />
            <circle cx="5" cy="10" r="1.4" />
            <circle cx="11" cy="10" r="1.4" />
            <circle cx="5" cy="16" r="1.4" />
            <circle cx="11" cy="16" r="1.4" />
          </svg>
        </button>
      )}
      {!!r.renaming && (
        <span className="grow min-w-0 flex items-center [gap:10px]" style={{ paddingLeft: pad }}>
          <ProjectIcon />
          <input
            className="zt-spin grow min-w-0 [height:28px] box-border [border:1px_solid_#0091FF] [border-radius:6px] [padding:0_8px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
            data-ren="1"
            value={r.renVal}
            onChange={r.renType}
            onBlur={r.renSave}
            onKeyDown={r.renKey}
            onClick={e.stop}
            aria-label="Name"
          />
        </span>
      )}
      {!!r.notRenaming && (
        <button
          className="zt-project grow min-w-0 [height:32px] flex items-center [gap:10px] [font-size:14px] no-underline border-0 bg-transparent font-sans text-left cursor-pointer"
          style={{ color: r.fg, paddingLeft: pad, fontWeight: r.w }}
          type="button"
          onClick={r.go}
        >
          <ProjectIcon />
          <span className="whitespace-nowrap overflow-hidden text-ellipsis">{r.name}</span>
        </button>
      )}
      <button
        className="zt-icon zt-pjmore [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
        style={{ opacity: r.moreOp, background: r.moreBg }}
        type="button"
        onClick={r.openMenu}
        aria-haspopup="menu"
        aria-expanded={r.menuOpen ? "true" : "false"}
        aria-label="Project options"
        data-tip="Project options"
      >
        <MoreDots />
      </button>
    </div>
  );
}

// One folder in the sidebar (in a space, or under "Folders" for people it was
// shared with on its own): collapsible, with its projects inside.
function FolderBlock({ e, fd }: { e: Shell; fd: FolderRow }) {
  return (
    <div className="flex flex-col [gap:2px]">
      <div id={"zt-folder-" + fd.id} className="zt-nav zt-sprow flex items-center [gap:2px] [height:32px] [padding:0_4px_0_0] [border-radius:8px]">
        {!!fd.renaming && (
          <span className="grow min-w-0 flex items-center [gap:6px] [padding-left:26px]">
            <FolderIcon />
            <input
              className="zt-spin grow min-w-0 [height:28px] box-border [border:1px_solid_#0091FF] [border-radius:6px] [padding:0_8px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
              data-ren="1"
              value={fd.renVal}
              onChange={fd.renType}
              onBlur={fd.renSave}
              onKeyDown={fd.renKey}
              onClick={e.stop}
              aria-label="Folder name"
            />
          </span>
        )}
        {!!fd.notRenaming && (
          <button
            className="grow min-w-0 [height:32px] flex items-center [gap:6px] [padding:0_0_0_10px] [border:0] [background:transparent] [color:#374151] font-sans [font-size:14px] text-left cursor-pointer"
            type="button"
            onClick={fd.toggle}
            aria-expanded={fd.expanded as "true" | "false"}
          >
            <svg
              className="shrink-0 [transition:transform_0.15s_ease]"
              style={{ transform: fd.chev }}
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="#9CA3AF"
              stroke="#9CA3AF"
              strokeWidth="1.5"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M7 10l5 5 5-5z" />
            </svg>
            <FolderIcon />
            <span className="whitespace-nowrap overflow-hidden text-ellipsis">{fd.name}</span>
          </button>
        )}
        <button
          className="zt-icon zt-rowbtn [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
          style={{ background: fd.moreBg }}
          type="button"
          onClick={fd.openMenu}
          aria-haspopup="menu"
          aria-expanded={fd.menuOpen ? "true" : "false"}
          aria-label="Folder options"
          data-tip="Folder options"
        >
          <MoreDots />
        </button>
        {!!e.canNewProject && (
          <button
            className="zt-icon zt-rowbtn [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={fd.addProject}
            aria-label={"New project in " + (fd.name ?? "")}
            data-tip="New project"
          >
            <Plus />
          </button>
        )}
      </div>
      {!!fd.open && (
        <SortableList className="flex flex-col [gap:2px]" disabled={!fd.canReorder} onReorder={fd.reorderProjects} onStart={e.closeMenus}>
          {fd.projects.map((r) => (
            <ProjectRow e={e} r={r} nested={true} key={r.id} />
          ))}
          {!!fd.empty && <span className="[padding:4px_10px_6px_48px] [font-size:12px] [color:#9CA3AF]">No projects yet</span>}
        </SortableList>
      )}
    </div>
  );
}

export function Sidebar({ v }: { v: Shell }) {
  const asideRef = useRef<HTMLElement>(null);
  const nav = v.mobileNav;
  // Nav items the person hid (Settings → Preferences → Sidebar). Dashboard and
  // Inbox (the only unread count) always show.
  const hide = new Set(v.navHidden);
  // Tooltips name the page while the sidebar is collapsed to icons.
  const goTip = (page: string) => v.navTip[page];

  // Phones: the open drawer traps Tab and closes on Escape.
  const navOpen = nav.open;
  const navClose = nav.close;
  useEffect(() => {
    if (!navOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    asideRef.current?.querySelector<HTMLElement>("[data-mobile-close]")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('.zt-popover,[aria-modal="true"]')) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        navClose();
      }
      if (event.key === "Tab") {
        const items = [...(asideRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input, a[href]") ?? [])].filter((el) => el.getClientRects().length);
        if (event.shiftKey && document.activeElement === items[0]) {
          event.preventDefault();
          items.at(-1)?.focus();
        } else if (!event.shiftKey && document.activeElement === items.at(-1)) {
          event.preventDefault();
          items[0]?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [navOpen, navClose]);

  const go = (page: Parameters<Shell["go"]>[0]) => (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    v.go(page);
  };

  return (
    <aside
      ref={asideRef}
      id="workspace-navigation"
      data-mobile-open={nav.open ? "true" : "false"}
      aria-label="Workspace navigation"
      aria-hidden={nav.active && !nav.open ? true : undefined}
      inert={nav.active && !nav.open ? true : undefined}
      onClickCapture={(event) => {
        // Phones: close the drawer only when a page opens, not for a section
        // chevron, a ⋯ / + button or a menu.
        const el = event.target as HTMLElement;
        const navigates =
          !!el.closest(".zt-project,[data-sidebar-route]") ||
          (!!el.closest(".zt-nav") && !el.closest(".zt-sprow,.zt-pjrow,input,textarea,[aria-haspopup],[data-sort-handle]"));
        if (navigates) nav.close();
      }}
      className={[
        "shrink-0 box-border overflow-hidden [background:#FAFBFC] [border-right:1px_solid_#EEF0F3] [padding:12px_12px_10px] flex flex-col [gap:24px]",
        "zt-aside " + (v.collapsedCls ?? ""),
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {/* Top row: the workspace, and on the right the collapse / expand
          button. Phones and tablets: the drawer's close button instead. */}
      <div className="zt-brand flex items-center justify-between [gap:8px] [margin-bottom:-8px]">
        <WorkspaceSwitcher v={v} />
        <button
          type="button"
          className="zt-desktop-only zt-icon zt-toggle [width:34px] [height:34px] shrink-0 [border:0] [border-radius:8px] [background:transparent] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]"
          onClick={v.toggleSidebar}
          aria-label={v.toggleLabel}
          data-tip={v.toggleLabel}
        >
          {/* Panel with an arrow: points in to collapse, out to expand. */}
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="3" />
            <path d="M9 3v18" />
            <path d={v.collapsedCls ? "m14 9 3 3-3 3" : "m16 15-3-3 3-3"} />
          </svg>
        </button>
        <button type="button" data-mobile-close={true} className="zt-mobile-only zt-icon zt-drawer-close" aria-label="Close navigation" onClick={nav.close}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <nav className="flex flex-col [gap:2px]" aria-label="Main">
        <button
          className="zt-nav zt-item flex items-center [gap:10px] [height:36px] [padding:0_10px] [border-radius:8px] [font-size:14px] no-underline border-0 bg-transparent font-sans text-left cursor-pointer"
          style={{ background: v.dashBg, color: v.dashFg, fontWeight: v.dashW }}
          type="button"
          onClick={go("dashboard")}
          aria-current={v.dashCurrent as "page" | "false"}
          data-tip={goTip("dashboard")}
        >
          <svg className="shrink-0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
          </svg>
          <span className="zt-label whitespace-nowrap">Dashboard</span>
        </button>
        <button
          className="zt-nav zt-item relative flex items-center [gap:10px] [height:36px] [padding:0_10px] [border-radius:8px] [font-size:14px] no-underline border-0 bg-transparent font-sans text-left cursor-pointer"
          style={{ background: v.inboxBg, color: v.inboxFg, fontWeight: v.inboxW }}
          type="button"
          onClick={go("inbox")}
          aria-current={v.inboxCurrent as "page" | "false"}
          data-tip={goTip("inbox")}
        >
          <svg className="shrink-0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M22 12h-6l-2 3h-4l-2-3H2" />
            <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
          </svg>
          {!!v.hasInboxCount && (
            <span
              className="zt-colbadge absolute [top:2px] [left:22px] [min-width:18px] [height:18px] [padding:0_4px] box-border [border-radius:9px] [background:#0091FF] [color:#FFFFFF] [font-size:10px] [line-height:14px] font-bold [font-variant-numeric:tabular-nums] text-center items-center justify-center [border:2px_solid_#FAFBFC]"
              aria-hidden="true"
            >
              {v.inboxCount}
            </span>
          )}
          <span className="zt-label grow whitespace-nowrap">Inbox</span>
          {!!v.hasInboxCount && (
            <span className="zt-label [min-width:20px] [height:20px] [padding:0_6px] box-border [border-radius:10px] [background:#E5E7EB] [color:#374151] [font-size:12px] font-semibold flex items-center justify-center">
              {v.inboxCount}
            </span>
          )}
        </button>
        <NavButton v={v} page="mytasks" label="My Tasks" hidden={hide.has("mytasks")} onClick={go("mytasks")} tip={goTip("mytasks")}>
          <rect x="3" y="3" width="18" height="18" rx="4" />
          <path d="m8.5 12 2.5 2.5 4.5-5" />
        </NavButton>
        <NavButton v={v} page="managing" label="Managed by Me" hidden={hide.has("managing")} onClick={go("managing")} tip={goTip("managing")}>
          <circle cx="9" cy="7" r="4" />
          <path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" />
          <path d="m16 11 2 2 4-4" />
        </NavButton>
        {/* Phones: the header has no room for the Notes button, so Notes
            opens from here (desktop and tablets: the header button). */}
        <button
          type="button"
          className="zt-nav zt-item zt-notes-entry items-center [gap:10px] [height:36px] [padding:0_10px] [border-radius:8px] [font-size:14px] border-0 bg-transparent font-sans text-left cursor-pointer"
          style={{ background: v.nv.notes.bg, color: v.nv.notes.fg, fontWeight: v.nv.notes.w }}
          onClick={go("notes")}
          aria-current={v.nv.notes.current}
        >
          <svg className="shrink-0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
            <path d="M14 3v6h6" />
            <path d="M8 13h8M8 17h5" />
          </svg>
          <span className="zt-label whitespace-nowrap">Notes</span>
        </button>
        <NavButton v={v} page="timesheet" label="Timesheet" hidden={hide.has("timesheet")} onClick={go("timesheet")} tip={goTip("timesheet")}>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </NavButton>
        <NavButton v={v} page="workload" label="Workload" hidden={hide.has("workload")} onClick={go("workload")} tip={goTip("workload")}>
          <path d="M3 20h18" />
          <path d="M6 16v-5" />
          <path d="M11 16V6" />
          <path d="M16 16v-8" />
          <path d="M21 16v-3" />
        </NavButton>
        <NavButton v={v} page="sprints" label="Sprints" hidden={hide.has("sprints")} onClick={go("sprints")} tip={goTip("sprints")}>
          <path d="M21 12a9 9 0 1 1-3-6.7" />
          <path d="M21 4v5h-5" />
          <path d="M12 8v4l3 2" />
        </NavButton>
        {!!v.showTeamNav && (
          <NavButton v={v} page="team" label="Team" hidden={hide.has("team")} onClick={go("team")} tip={v.navTip.team}>
            <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
          </NavButton>
        )}
      </nav>
      {/* Collapsed sidebar: this section is hidden, so Tab skips it too. */}
      <div
        className="zt-scroll zt-label grow min-h-0 overflow-y-auto [overflow-x:hidden] [margin:-12px_-8px_0_0] [padding:14px_4px_8px_0] [border-top:1px_solid_#EEF0F3] flex flex-col [gap:12px]"
        inert={v.collapsed || undefined}
      >
        <div className="zt-label flex flex-col [gap:2px]" hidden={hide.has("favorites")}>
          <SectionHead label="Favorites" onToggle={v.toggleFavSec} open={v.favOpenStr} chev={v.favChev} />
          {!!v.favOpen && (
            <div className="flex flex-col [gap:2px]">
              {v.favList.map((a) => (
                <div key={a.id} className="zt-nav zt-sprow flex items-center [gap:2px] [height:32px] [padding:0_4px_0_0] [border-radius:8px]">
                  <button
                    className="zt-favorite grow min-w-0 flex items-center [gap:10px] [height:32px] [padding:0_0_0_28px] [color:#374151] [font-size:14px] no-underline border-0 bg-transparent font-sans text-left cursor-pointer"
                    type="button"
                    onClick={a.open}
                  >
                    {!!a.folder && <FolderIcon />}
                    <span className="whitespace-nowrap overflow-hidden text-ellipsis">{a.name}</span>
                  </button>
                  {/* Filled star on hover / focus: removes it from Favorites. */}
                  {!!a.unfav && (
                    <button
                      className="zt-icon zt-rowbtn [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#F59E0B] flex items-center justify-center cursor-pointer [padding:0]"
                      type="button"
                      onClick={a.unfav}
                      aria-label={"Remove " + (a.name ?? "") + " from favorites"}
                      data-tip="Remove from favorites"
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
                        <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9Z" />
                      </svg>
                    </button>
                  )}
                </div>
              ))}
              {!!v.favEmpty && (
                <span className="[padding:4px_10px_4px_28px] [font-size:12px] [color:#9CA3AF]">Add a project or folder to favorites to see it here</span>
              )}
            </div>
          )}
        </div>
        <div className="zt-label flex flex-col [gap:2px]" hidden={!v.showWsSec}>
          <div className="flex items-center justify-between [padding:0_4px_6px_0]">
            <button
              className="zt-sechead grow [height:24px] flex items-center [gap:6px] [padding:0_0_0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans cursor-pointer text-left"
              type="button"
              onClick={v.toggleWsSec}
              aria-expanded={v.wsOpenStr as "true" | "false"}
            >
              <Chevron transform={v.wsChev} />
              <span className="[font-size:12px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.04em]">Spaces</span>
            </button>
            {!!v.canNewSpace && (
              <button
                className="zt-icon [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                type="button"
                onClick={v.newSpace}
                aria-label="New space"
                data-tip="New space"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            )}
          </div>
          {!!v.wsOpen && (
            <div className="flex flex-col [gap:2px]">
              {v.noSharedProjects && <p className="m-0 px-3 py-3 text-[12px] leading-5 text-[#9CA3AF]">No projects shared with you yet.</p>}
              {v.sideSpaces.map((a) => (
                <div className="flex flex-col [gap:2px]" key={a.id}>
                  <div className="zt-nav zt-sprow flex items-center [gap:2px] [height:34px] [padding:0_4px_0_0] [border-radius:8px]">
                    {!!a.renaming && (
                      <span className="grow min-w-0 flex items-center [gap:6px] [padding-left:8px]">
                        <Chevron transform={a.chev} />
                        <input
                          className="zt-spin grow min-w-0 [height:28px] box-border [border:1px_solid_#0091FF] [border-radius:6px] [padding:0_8px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                          data-ren="1"
                          value={a.renVal}
                          onChange={a.renType}
                          onBlur={a.renSave}
                          onKeyDown={a.renKey}
                          onClick={v.stop}
                          aria-label="Name"
                        />
                      </span>
                    )}
                    {!!a.notRenaming && (
                      <button
                        className="grow min-w-0 [height:34px] flex items-center [gap:6px] [padding:0_0_0_8px] [border:0] [background:transparent] [color:#111827] font-sans [font-size:14px] font-medium text-left cursor-pointer"
                        type="button"
                        onClick={a.toggle}
                        aria-expanded={a.expanded as "true" | "false"}
                      >
                        <Chevron transform={a.chev} />
                        <span className="whitespace-nowrap overflow-hidden text-ellipsis">{a.name}</span>
                      </button>
                    )}
                    {/* Every space option needs space-editing rights (owners and
                        managers), so others get no empty ⋯ menu. */}
                    {!!v.canNewSpace && (
                      <button
                        className="zt-icon zt-rowbtn [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                        style={{ background: a.moreBg }}
                        type="button"
                        onClick={a.openMenu}
                        aria-haspopup="menu"
                        aria-expanded={a.menuOpen ? "true" : "false"}
                        aria-label="Space options"
                        data-tip="Space options"
                      >
                        <MoreDots />
                      </button>
                    )}
                    {!!v.canNewProject && (
                      <button
                        className="zt-icon zt-rowbtn [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                        style={{ background: a.addBg }}
                        type="button"
                        onClick={a.addProject}
                        aria-haspopup="menu"
                        aria-expanded={a.addOpen ? "true" : "false"}
                        aria-label={"New project or folder in " + (a.name ?? "")}
                        data-tip="New project or folder"
                      >
                        <Plus />
                      </button>
                    )}
                  </div>
                  {!!a.open && (
                    <Fragment>
                      {/* Folders first (each one collapsible), then the projects
                          directly in the space. */}
                      {a.folders.map((fd) => (
                        <FolderBlock e={v} fd={fd} key={fd.id} />
                      ))}
                      <SortableList className="flex flex-col [gap:2px]" disabled={!a.canReorder} onReorder={a.reorderProjects} onStart={v.closeMenus}>
                        {a.projects.map((r) => (
                          <ProjectRow e={v} r={r} key={r.id} />
                        ))}
                        {!!a.empty && <span className="[padding:4px_10px_6px_30px] [font-size:12px] [color:#9CA3AF]">No projects yet</span>}
                      </SortableList>
                    </Fragment>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        {/* Members and guests: folders and projects shared with them without
            their space (or folder). */}
        {!!v.sideFolders.length && (
          <div className="zt-label flex flex-col [gap:2px]">
            <SectionHead label="Folders" onToggle={v.toggleFdSec} open={v.fdOpenStr} chev={v.fdChev} />
            {!!v.fdSecOpen && (
              <div className="flex flex-col [gap:2px]">
                {v.sideFolders.map((fd) => (
                  <FolderBlock e={v} fd={fd} key={fd.id} />
                ))}
              </div>
            )}
          </div>
        )}
        {!!v.sideProjects.length && (
          <div className="zt-label flex flex-col [gap:2px]">
            <SectionHead label="Projects" onToggle={v.togglePjSec} open={v.pjOpenStr} chev={v.pjChev} />
            {!!v.pjSecOpen && (
              <div className="flex flex-col [gap:2px]">
                {v.sideProjects.map((r) => (
                  <ProjectRow e={v} r={r} key={r.id} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <ProfileControl v={v} />
    </aside>
  );
}

function Chevron({ transform }: { transform: string }) {
  return (
    <svg
      className="shrink-0 [transition:transform_0.15s_ease]"
      style={{ transform }}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="#6B7280"
      stroke="#6B7280"
      strokeWidth="1.5"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7 10l5 5 5-5z" />
    </svg>
  );
}

// A collapsible sidebar section header ("Favorites", "Spaces", …).
function SectionHead({ label, onToggle, open, chev }: { label: string; onToggle: () => void; open: string; chev: string }) {
  return (
    <div className="flex items-center justify-between [padding:0_4px_6px_0]">
      <button
        className="zt-sechead grow [height:24px] flex items-center [gap:6px] [padding:0_0_0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans cursor-pointer text-left"
        type="button"
        onClick={onToggle}
        aria-expanded={open as "true" | "false"}
      >
        <Chevron transform={chev} />
        <span className="[font-size:12px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.04em]">{label}</span>
      </button>
    </div>
  );
}

/** One main-navigation item (the prototype repeats this markup per page). */
function NavButton({
  v,
  page,
  label,
  hidden,
  onClick,
  tip,
  children,
}: {
  v: Shell;
  page: "mytasks" | "managing" | "timesheet" | "workload" | "sprints" | "team";
  label: string;
  hidden: boolean;
  onClick: (event: MouseEvent) => void;
  tip: string;
  children: React.ReactNode;
}) {
  const item = v.nv[page];
  return (
    <button
      className="zt-nav zt-item flex items-center [gap:10px] [height:36px] [padding:0_10px] [border-radius:8px] [font-size:14px] no-underline border-0 bg-transparent font-sans text-left cursor-pointer"
      style={{ background: item.bg, color: item.fg, fontWeight: item.w }}
      type="button"
      onClick={onClick}
      hidden={hidden}
      aria-current={item.current}
      data-tip={tip}
    >
      <svg className="shrink-0" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {children}
      </svg>
      <span className="zt-label whitespace-nowrap">{label}</span>
    </button>
  );
}
