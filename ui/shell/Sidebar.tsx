"use client";

// Prototype components/Sidebar.jsx, the static parts (Phase 2): the brand row
// with the workspace and the collapse button, the main navigation, the
// Favorites and Spaces section heads with their empty notes, and the
// profile control in place of the demo AccountSwitcher (O16). Markup, class
// strings, copy, data-* and ARIA verbatim. The spaces tree, favourites list
// and drag reorder arrive with Phase 3.
import { useEffect, useRef, type MouseEvent } from "react";
import { ProfileControl } from "./ProfileControl";
import type { Shell } from "./types";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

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
            </div>
          )}
        </div>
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
