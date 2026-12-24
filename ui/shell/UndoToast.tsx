"use client";
// "Task deleted · Undo" (components/UndoToast.jsx; feature-inventory A §1.11):
// bottom left of the page area, right of the sidebar. Hides after 6 s, not
// while the pointer or focus is on it; a new toast starts its own timer.
// Ctrl/⌘+Z outside text fields undoes; Escape closes it when nothing else
// (a menu or dialog) is open, or when focus is inside it. Markup and classes
// are the prototype's; the state is ui/shell/undo.ts.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isTypingTarget } from "@/lib/shortcuts";
import { TOAST_MS } from "@/lib/trash";
import { useUndoToast } from "./undo";

export function UndoToast() {
  const toast = useUndoToast();
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(toast);
  useEffect(() => {
    latest.current = toast;
  });
  // The toast the pointer or focus is on (a new toast starts its own timer).
  const [holdId, setHoldId] = useState<number | null>(null);
  const id = toast?.id;
  const hold = !!id && holdId === id;
  const setHold = (on: boolean) => setHoldId(on && id ? id : null);

  // Sits over the page, right of the sidebar.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!id || !el) return;
    const place = () => {
      const root = el.closest("[data-zt-root]");
      const content = root?.querySelector(".zt-app-content");
      if (!root || !content) return;
      const left = content.getBoundingClientRect().left - root.getBoundingClientRect().left;
      el.style.left = `${Math.max(0, left) + 16}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [id]);

  useEffect(() => {
    if (!id || hold) return;
    const timer = setTimeout(() => latest.current?.close(), TOAST_MS);
    return () => clearTimeout(timer);
  }, [id, hold]);

  useEffect(() => {
    if (!id) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      // Ctrl / ⌘ + Z outside text fields: Undo (text fields keep their own).
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z" && !event.defaultPrevented && !isTypingTarget(event.target)) {
        if (latest.current?.canUndo) {
          event.preventDefault();
          latest.current.undo();
        }
        return;
      }
      if (event.key !== "Escape") return;
      const inside = ref.current?.contains(document.activeElement);
      // Escape closes whatever is open first; only shown menus and dialogs count.
      const busy = [...document.querySelectorAll('[role="menu"], [role="dialog"], [aria-modal="true"]')].some((el) => el.getClientRects().length > 0 && !el.closest("[hidden], [inert]"));
      if (inside || (!event.defaultPrevented && !busy)) latest.current?.close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [id]);

  if (!toast) return null;
  return (
    <div
      ref={ref}
      key={toast.id}
      className="zt-undo-toast absolute [bottom:16px] [left:16px] [z-index:80] [max-width:calc(100%_-_32px)] box-border flex items-center [gap:4px] [padding:6px_6px_6px_14px] [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.14)] font-sans [font-size:13px] [color:#111827]"
      role="status"
      aria-live="polite"
      onClick={(event) => event.stopPropagation()}
      onMouseEnter={() => setHold(true)}
      onMouseLeave={() => setHold(false)}
      onFocus={() => setHold(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHold(false);
      }}
    >
      <span className="min-w-0 truncate [margin-right:6px]">{toast.text}</span>
      {toast.canUndo && (
        <button
          className="zt-btn [height:28px] shrink-0 [padding:0_10px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] font-semibold [color:#0070C9] cursor-pointer"
          type="button"
          onClick={() => toast.undo()}
        >
          Undo
        </button>
      )}
      {toast.link && (
        <a
          className="zt-btn [height:28px] shrink-0 flex items-center [padding:0_10px] [border-radius:6px] font-sans [font-size:13px] font-semibold [color:#0070C9] no-underline"
          href={toast.link.href}
          onClick={(event) => {
            // A click with a key held opens a tab, as any link does.
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            toast.close();
            toast.link?.open();
          }}
        >
          {toast.link.label}
        </a>
      )}
      <button
        className="zt-icon [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
        type="button"
        aria-label="Dismiss"
        data-tip="Dismiss"
        onClick={() => toast.close()}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
  );
}
