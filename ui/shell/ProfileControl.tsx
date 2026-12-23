"use client";

// The profile control at the bottom of the sidebar, replacing the demo
// AccountSwitcher (new UI; owner decision O16 default: the WorkspaceSwitcher's
// menu styles with "Sign out"; docs/differences.md #1) until the owner signs
// off a design.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { promptInstall, useInstall } from "@/lib/pwa/install";
import type { Shell } from "./types";

const FOOTPRINT = { flexShrink: 0, minWidth: 0, marginTop: "auto", maxWidth: "none" } as const;
// 48.578px: the demo trigger's measured height (two 13px/1.4 lines + 6px padding + border).
const TRIGGER = { width: "100%", height: 48.578125, boxSizing: "border-box", padding: "6px 8px" } as const;

export function ProfileControl({ v }: { v: Shell }) {
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const install = useInstall();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const { ref: menuRef, style: menuStyle } = usePopoverPosition(open ? trigger : null, `profile-control:${open}`, "above");

  const close = useCallback(() => {
    setOpen(false);
    trigger?.focus();
  }, [trigger]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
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

  const onMenuKeyDown = (event: KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  const portalTarget = open ? trigger?.closest("[data-zt-root]") : null;
  return (
    // The same footprint as the demo switcher it replaces (bottom of the
    // sidebar, full width, same height), so its parity mask lines up.
    <div className="zt-ws-switcher" ref={wrapperRef} data-profile-control="" style={FOOTPRINT}>
      <button
        className="zt-ws-trigger"
        style={TRIGGER}
        type="button"
        aria-label={`Your account: ${v.myName}, ${v.roleLabel}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={v.collapsed ? v.myName : undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (!open) v.closeMenus();
          setTrigger(event.currentTarget);
          setOpen(!open);
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a Google profile photo */}
        <span className="zt-ws-logo">{v.myHasPhoto ? <img src={v.myPhoto} alt="" /> : v.myIni}</span>
        <span className="zt-ws-name zt-label">
          <strong>{v.myName}</strong>
          <span>{v.roleLabel}</span>
        </span>
      </button>
      {portalTarget &&
        createPortal(
          <div
            className="zt-popover zt-ws-menu"
            ref={menuRef}
            style={menuStyle}
            role="menu"
            aria-label="Your account"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={onMenuKeyDown}
          >
            <span className="zt-ws-title" role="presentation">
              {v.myEmail}
            </span>
            {(install === "prompt" || install === "ios") && (
              <button
                className="zt-ws-option"
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  // iOS has no prompt: Settings → Notifications shows the steps.
                  if (install === "prompt") void promptInstall();
                  else v.goDevice();
                }}
              >
                <span className="zt-ws-name">
                  <strong>Install app</strong>
                </span>
              </button>
            )}
            <button
              className="zt-ws-option"
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                v.signOut();
              }}
            >
              <span className="zt-ws-name">
                <strong>Sign out</strong>
              </span>
            </button>
          </div>,
          portalTarget,
        )}
    </div>
  );
}
