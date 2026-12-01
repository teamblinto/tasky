"use client";

// Prototype components/Topbar.jsx, markup, copy and key handling verbatim.
// The header timer is Phase 11: with no timer it renders only its live
// region, as the prototype's HeaderTimer does when idle.
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { formatDate } from "@/lib/dateFormat";
import { todayIso } from "@/lib/dates";
import { useModKey } from "@/lib/shortcuts";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import type { Shell } from "./types";

// The header's avatar button (opens the profile menu).
const avatarButton = () => document.querySelector<HTMLElement>(".zt-pav");

const searchIcon = (size: number) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

const SETTINGS_PATH =
  "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z";

export function Topbar({ v }: { v: Shell }) {
  // Today's date, kept current (checked every minute and on focus).
  const [today, setToday] = useState(todayIso);
  const day = formatDate(today, v.datePrefs, { weekday: true, style: "numeric", today });
  const modKey = useModKey();
  const [profileOpen, setProfileOpen] = useState(false);
  const pmRef = useRef<HTMLDivElement>(null);
  // Phones: the search is an icon button that expands into a full-width field.
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const restoreSearchFocus = useRef(false);
  const expandSearch = () => {
    flushSync(() => setSearchExpanded(true));
    // Focus inside the tap so phones open the keyboard.
    searchInputRef.current?.focus();
  };
  const collapseSearch = (refocus: boolean) => {
    restoreSearchFocus.current = refocus;
    setSearchExpanded(false);
  };
  useEffect(() => {
    if (!searchExpanded && restoreSearchFocus.current) {
      restoreSearchFocus.current = false;
      searchToggleRef.current?.focus();
    }
  }, [searchExpanded]);
  // A result was picked (query cleared, field left): back to the icon.
  useEffect(() => {
    if (searchExpanded && !v.search.query && !v.search.open && document.activeElement !== searchInputRef.current) {
      setSearchExpanded(false);
    }
  }, [searchExpanded, v.search.query, v.search.open]);
  // Another page: the search field folds and the profile menu closes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on navigation, as in the prototype
    setSearchExpanded(false);
    setProfileOpen(false);
  }, [v.navigationKey]);
  // Profile menu keyboard: focus moves into it, ↑ ↓ / Home / End, Tab closes.
  const profileMenu = useRef<HTMLDivElement>(null);
  const profileKeys = useMenuKeys(profileMenu, { close: () => setProfileOpen(false), trigger: avatarButton, open: profileOpen });
  // Closes on a click or focus outside it, or on Escape (focus back on the avatar).
  useEffect(() => {
    if (!profileOpen) return;
    const outside = (event: Event) => {
      if (!pmRef.current?.contains(event.target as Node)) setProfileOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setProfileOpen(false);
        pmRef.current?.querySelector<HTMLElement>(".zt-pav")?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [profileOpen]);
  useEffect(() => {
    const refresh = () => setToday(todayIso());
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const goNotes = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    v.go("notes");
  };

  return (
    <header
      className="zt-header [height:64px] shrink-0 box-border [border-bottom:1px_solid_#EEF0F3] [padding:0_20px] flex items-center justify-between [gap:16px]"
      inert={v.mobileNav.open || undefined}
      aria-hidden={v.mobileNav.open || undefined}
      data-search-expanded={searchExpanded ? "true" : undefined}
    >
      <button
        type="button"
        className="zt-mobile-only zt-mobile-menu zt-icon"
        aria-label="Open navigation"
        aria-controls="workspace-navigation"
        aria-expanded={v.mobileNav.open || false}
        onClick={(event) => {
          event.stopPropagation();
          v.mobileNav.openNavigation();
        }}
      >
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      </button>
      {/* Desktop: keeps the search centred. */}
      <div className="zt-header-start zt-desktop-only" />
      <label
        id="zt-header-search"
        data-global-search={true}
        className="zt-search [width:360px] [height:38px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] flex items-center [gap:8px] [padding:0_8px_0_12px] [color:#6B7280]"
      >
        {searchIcon(16)}
        <input
          ref={searchInputRef}
          className="grow min-w-0 [border:0] outline-none font-sans [font-size:14px] [color:#111827] [background:transparent] [padding:0]"
          type="text"
          aria-label="Search"
          placeholder="Search tasks, projects and notes"
          value={v.search.query}
          onChange={v.search.setQuery}
          onFocus={v.search.focus}
          onBlur={() => {
            if (searchExpanded && !v.search.query) collapseSearch(false);
          }}
          onKeyDown={(event) => {
            v.search.key(event);
            if (event.key === "Escape" && searchExpanded) collapseSearch(true);
          }}
          autoComplete="off"
          role="combobox"
          aria-expanded={v.search.open}
          aria-controls="global-search-results"
          aria-activedescendant={v.search.activeId}
          aria-autocomplete="list"
          aria-keyshortcuts={modKey === "⌘" ? "Meta+K /" : "Control+K /"}
        />
        {/* Shortcuts are only listed in the Keyboard shortcuts dialog. */}
        {v.search.query ? (
          <button
            type="button"
            aria-label="Clear search"
            data-tip="Clear search"
            className="zt-icon flex h-[22px] w-[22px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[#6B7280]"
            onClick={v.search.clear}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        ) : null}
      </label>
      {/* Phones: closes the expanded search field. */}
      <button
        type="button"
        className="zt-search-cancel"
        hidden={!searchExpanded}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => {
          v.search.close();
          collapseSearch(true);
        }}
      >
        Cancel
      </button>
      <div className="zt-header-actions flex items-center [gap:4px]">
        {/* HeaderTimer (Phase 11): idle, it is only this live region. */}
        <span className="sr-only" role="status" aria-live="polite"></span>
        <span className="zt-header-day [font-size:14px] font-medium [color:#374151] whitespace-nowrap [margin-right:8px]">{day}</span>
        {/* Phones: the search field is folded into this button. */}
        <button
          ref={searchToggleRef}
          type="button"
          className="zt-search-toggle zt-hbtn [width:38px] [height:38px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] items-center justify-center cursor-pointer [padding:0]"
          aria-label="Search"
          aria-controls="zt-header-search"
          aria-expanded={searchExpanded}
          onClick={expandSearch}
        >
          {searchIcon(18)}
        </button>
        <button
          className="zt-hbtn [width:38px] [height:38px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
          hidden={!v.canCreateTask}
          type="button"
          onClick={v.openCreate}
          aria-label="Create task"
          aria-keyshortcuts="C"
          data-tip="Create task"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
            <path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z" />
          </svg>
        </button>
        {/* Personal notes (phones: in the navigation drawer instead). */}
        <button
          className="zt-hbtn zt-hbtn-page [width:38px] [height:38px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
          type="button"
          onClick={goNotes}
          aria-current={v.nv.notes.current}
          aria-label="Notes"
          data-tip="Notes"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
            <path d="M14 3v6h6" />
            <path d="M8 13h8M8 17h5" />
          </svg>
        </button>
        {/* Phones: Settings is in the profile menu. */}
        <button
          className="zt-hbtn zt-hbtn-page [width:38px] [height:38px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
          type="button"
          onClick={v.goSettings}
          aria-current={v.nv.settings.current}
          aria-label="Settings"
          data-tip="Settings"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={SETTINGS_PATH} />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
        <div ref={pmRef} data-profile-open={profileOpen ? "true" : "false"} className="zt-pm relative flex">
          <button
            className="zt-pav [height:38px] box-border [padding:0_6px_0_3px] [border:1px_solid_transparent] [border-radius:999px] [background:transparent] cursor-pointer font-sans flex items-center [gap:4px] [color:#6B7280]"
            type="button"
            aria-haspopup="menu"
            aria-label="Your profile menu"
            aria-expanded={profileOpen}
            onClick={(event) => {
              event.stopPropagation();
              // One menu at a time: close any app menu that's open.
              if (!profileOpen) v.closeMenus();
              setProfileOpen((open) => !open);
            }}
          >
            <span className="[width:32px] [height:32px] shrink-0 [border-radius:50%] overflow-hidden [background:#DBEAFE] [color:#1E40AF] [font-size:12px] font-semibold flex items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
              {!!v.myHasPhoto && <img className="w-full h-full object-cover" src={v.myPhoto} alt="" />}
              {!!v.myNoPhoto && v.myIni}
            </span>
            <svg className="zt-pav-chev shrink-0" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          {/* Picking an item closes the menu (capture: Settings stops the click's propagation). */}
          <div
            onClickCapture={(event) => {
              if ((event.target as HTMLElement).closest('[role="menuitem"]')) setProfileOpen(false);
            }}
            className="zt-pmenu absolute [right:0] [top:100%] [z-index:70] [padding-top:8px] flex-col"
          >
            <div
              ref={profileMenu}
              className="zt-profile-menu [width:248px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] [padding:6px] flex flex-col [gap:2px] font-sans"
              role="menu"
              aria-label="Profile menu"
              onKeyDown={profileKeys}
            >
              <div className="[padding:8px_10px_10px] flex items-center [gap:12px]">
                <span className="[width:40px] [height:40px] shrink-0 [border-radius:50%] overflow-hidden [background:#DBEAFE] [color:#1E40AF] [font-size:14px] font-semibold flex items-center justify-center">
                  {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
                  {!!v.myHasPhoto && <img className="w-full h-full object-cover" src={v.myPhoto} alt="" />}
                  {!!v.myNoPhoto && v.myIni}
                </span>
                <span className="min-w-0 flex flex-col [gap:2px]">
                  <span className="[font-size:14px] font-semibold [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{v.myName}</span>
                  <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{v.myTitle}</span>
                </span>
              </div>
              <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
              <a
                className="zt-opt [height:36px] flex items-center [gap:10px] [padding:0_10px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] font-medium [color:#374151] text-left no-underline cursor-pointer"
                href="#"
                role="menuitem"
                onClick={v.goSettings}
              >
                <svg className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={SETTINGS_PATH} />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                Settings
              </a>
              <a
                className="zt-opt zt-desktop-only [height:36px] flex items-center [gap:10px] [padding:0_10px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] font-medium [color:#374151] text-left no-underline cursor-pointer"
                href="#"
                role="menuitem"
                aria-keyshortcuts="Shift+?"
                onClick={(event) => {
                  event.preventDefault();
                  v.openShortcuts();
                }}
              >
                <svg className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="2" y="5" width="20" height="14" rx="2" />
                  <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M10 13h4M7 16h10" />
                </svg>
                <span className="grow">Keyboard shortcuts</span>
              </a>
              <div className="[height:1px] [background:#F3F4F6] [margin:2px_0]" />
              <a
                className="zt-opt zt-danger [height:36px] flex items-center [gap:10px] [padding:0_10px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] font-medium [color:#374151] text-left no-underline cursor-pointer"
                href="#"
                onClick={(event) => {
                  event.preventDefault();
                  v.signOut();
                }}
                role="menuitem"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <path d="m16 17 5-5-5-5" />
                  <path d="M21 12H9" />
                </svg>
                Log out
              </a>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
