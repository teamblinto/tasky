"use client";

// Prototype components/WorkspaceSwitcher.jsx, markup, copy and keys
// verbatim. A dropdown only when the person belongs to more than one
// workspace; otherwise the name and logo.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import type { Shell } from "./types";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("") || "W";

export function WorkspaceSwitcher({ v }: { v: Shell }) {
  const list = v.myWorkspaces.list;
  // Only a dropdown when there's another workspace to switch to.
  const canOpen = list.length > 1;
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { ref: menuRef, style: menuStyle } = usePopoverPosition(open ? trigger : null, `workspace-menu:${open}`, "auto");

  const close = useCallback(() => {
    setOpen(false);
    trigger?.focus();
  }, [trigger]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!wrapperRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, close, menuRef]);

  // Arrow / Home / End move between the menu's items.
  const onMenuKeyDown = (event: KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const identity = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
      <span className="zt-ws-logo">{v.coHasPhoto ? <img src={v.coPhoto} alt="" /> : v.coIni}</span>
      {/* zt-label: kept for screen readers when the sidebar is collapsed. */}
      <span className="zt-ws-name zt-label">
        <strong>{v.coName}</strong>
        <span>Your workspace</span>
      </span>
      {canOpen && (
        <svg className="zt-ws-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      )}
    </>
  );

  if (!canOpen) {
    return (
      <div className="zt-ws-static" data-tip={v.coName}>
        {identity}
      </div>
    );
  }

  const portalTarget = open ? trigger?.closest("[data-zt-root]") : null;
  return (
    <div className="zt-ws-switcher" ref={wrapperRef}>
      <button
        className="zt-ws-trigger"
        type="button"
        aria-label={`Workspace: ${v.coName}. Switch workspace`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={v.collapsed ? v.coName : undefined}
        onClick={(event) => {
          event.stopPropagation();
          // One menu at a time: close any app menu that's open.
          if (!open) v.closeMenus();
          setTrigger(event.currentTarget);
          setOpen(!open);
        }}
      >
        {identity}
      </button>
      {portalTarget &&
        createPortal(
          <div
            className="zt-popover zt-ws-menu"
            ref={menuRef}
            style={menuStyle}
            role="menu"
            aria-label="Workspaces"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={onMenuKeyDown}
          >
            <span className="zt-ws-title" role="presentation">
              Workspaces
            </span>
            {list.map((workspace) => (
              <button
                key={workspace.slug}
                className="zt-ws-option"
                type="button"
                role="menuitemradio"
                aria-checked={workspace.current}
                onClick={() => {
                  close();
                  if (!workspace.current) workspace.switchTo();
                }}
              >
                <span className="zt-ws-tile">
                  {/* eslint-disable-next-line @next/next/no-img-element -- verbatim prototype markup */}
                  {(workspace.current ? v.coHasPhoto && v.coPhoto : workspace.logo) ? <img src={workspace.current ? v.coPhoto : workspace.logo} alt="" /> : initials(workspace.name)}
                </span>
                <span className="zt-ws-name">
                  <strong>{workspace.name}</strong>
                </span>
                {workspace.current && (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0070C9" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12 5 5 9-10" />
                  </svg>
                )}
              </button>
            ))}
          </div>,
          portalTarget,
        )}
    </div>
  );
}
