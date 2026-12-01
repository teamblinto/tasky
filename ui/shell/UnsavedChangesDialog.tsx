"use client";

// Prototype components/UnsavedChangesDialog.jsx, markup, copy and key
// handling verbatim (Esc stays; Tab is trapped in the dialog's buttons).
import { useEffect, useRef } from "react";

export type LeaveRequest = { priority: number; busy: boolean; error: string };

export function UnsavedChangesDialog({ request, save, exit, stay }: { request: LeaveRequest | null; save: () => void; exit: () => void; stay: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const open = !!request;
  const stayRef = useRef(stay);
  useEffect(() => {
    stayRef.current = stay;
  });
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        stayRef.current();
      }
      if (event.key === "Tab") {
        const buttons = [...(closeRef.current?.closest("section")?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        if (!buttons.length) {
          event.preventDefault();
          return;
        }
        if (event.shiftKey && document.activeElement === buttons[0]) {
          event.preventDefault();
          buttons.at(-1)!.focus();
        } else if (!event.shiftKey && document.activeElement === buttons.at(-1)) {
          event.preventDefault();
          buttons[0].focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);
  if (!request) return null;
  return (
    <div data-unsaved-dialog={true} className="fixed inset-0 z-[150] flex items-center justify-center bg-[rgba(17,24,39,0.28)] font-sans" onClick={stay}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-title"
        aria-describedby="unsaved-description"
        aria-busy={request.busy}
        className="zt-fluid-dialog w-[420px] max-w-[calc(100%-32px)] rounded-xl border border-solid border-[#E5E7EB] bg-white p-5 shadow-[0_16px_48px_rgba(17,24,39,0.16)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="unsaved-title" className="m-0 text-[16px] font-semibold text-[#111827]">
            You have unsaved changes
          </h2>
          <button
            ref={closeRef}
            type="button"
            disabled={request.busy}
            onClick={stay}
            aria-label="Close warning and stay on this page"
            className="zt-icon flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-0 bg-transparent p-0 text-[#6B7280] cursor-pointer disabled:opacity-60"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <p id="unsaved-description" className="mt-2 mb-5 text-[13px] leading-5 text-[#6B7280]">
          {/* Priority 2: leaving the page (or workspace); otherwise closing something on it. */}
          {request.priority >= 2 ? "Save them before you leave, or discard them." : "Save them before you continue, or discard them."}
        </p>
        {request.error && (
          <p role="alert" className="text-[13px] leading-5 text-[#B91C1C]">
            {request.error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={request.busy} onClick={exit} className="zt-btn h-9 border border-solid border-[#E5E7EB] rounded-lg bg-white px-3 text-[13px] text-[#374151] cursor-pointer">
            Discard
          </button>
          <button type="button" disabled={request.busy} onClick={save} className="h-9 border-0 rounded-lg bg-[#0070C9] px-4 text-[13px] font-semibold text-white cursor-pointer disabled:opacity-60">
            {request.busy ? "Please wait…" : "Save"}
          </button>
        </div>
      </section>
    </div>
  );
}
