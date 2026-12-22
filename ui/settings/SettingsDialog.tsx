"use client";
// components/shared/SettingsDialog.jsx: the dialogs of Settings → Imports /
// Exports and Tasky API, and the "Revoke token?" confirm. Markup and classes
// are the prototype's. They portal into the app root (`[data-zt-root]`), so
// they cover the whole app, not just the Settings pane.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

// Escape closes only the dialog on top (not one under it, nor while the
// "unsaved changes" prompt is open). In a menu opened from the dialog (a
// `.zt-popover`), it closes just that menu (useMenuKeys).
export function useEscape(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || !ref.current) return;
      if (document.querySelector("[data-unsaved-dialog]")) return;
      if ((event.target as Element | null)?.closest?.(".zt-popover")) return;
      if ([...document.querySelectorAll('[aria-modal="true"]')].at(-1) !== ref.current) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [ref, onClose]);
}

function useAppRoot(anchorRef: RefObject<HTMLElement | null>) {
  const [root, setRoot] = useState<Element | null>(null);
  useEffect(() => {
    setRoot(anchorRef.current?.closest("[data-zt-root]") ?? null);
  }, [anchorRef]);
  return root;
}

function CloseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

/**
 * A header with the title and X, the body, and `footer`. Escape, X and a
 * click outside close it; `keepOpen` ignores clicks outside (for something
 * that can't be shown again).
 */
export function SettingsDialog({
  title,
  onClose,
  footer,
  children,
  width = 460,
  keepOpen = false,
}: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
  width?: number;
  keepOpen?: boolean;
}) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const root = useAppRoot(anchorRef);
  useEscape(dialogRef, onClose);
  return (
    <>
      <span ref={anchorRef} hidden />
      {root &&
        createPortal(
          <>
            <div className="absolute [inset:0] [z-index:46] [background:rgba(17,_24,_39,_0.28)]" onClick={keepOpen ? undefined : onClose} />
            <div
              ref={dialogRef}
              className="zt-fluid-dialog zt-modal absolute [left:50%] [top:50%] [transform:translate(-50%,_-50%)] [z-index:47] [max-width:calc(100%_-_32px)] [max-height:calc(100%_-_32px)] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:16px] [box-shadow:0_24px_64px_rgba(17,_24,_39,_0.18)] flex flex-col overflow-hidden font-sans"
              style={{ width }}
              role="dialog"
              aria-modal="true"
              aria-label={title}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="[height:56px] shrink-0 box-border [padding:0_16px_0_24px] [border-bottom:1px_solid_#EEF0F3] flex items-center justify-between [gap:12px]">
                <span className="min-w-0 truncate [font-size:16px] font-semibold [color:#111827]">{title}</span>
                <button
                  className="zt-icon zt-xcl [width:32px] [height:32px] shrink-0 [border:0] [border-radius:8px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                  type="button"
                  onClick={onClose}
                  aria-label="Close"
                  data-tip="Close"
                >
                  <CloseIcon />
                </button>
              </div>
              <div className="zt-scroll min-h-0 overflow-y-auto [padding:20px_24px] flex flex-col [gap:16px]">{children}</div>
              {footer && (
                <div className="[min-height:64px] shrink-0 box-border [padding:14px_24px] [border-top:1px_solid_#EEF0F3] flex flex-wrap items-center [justify-content:flex-end] [gap:8px]">
                  {footer}
                </div>
              )}
            </div>
          </>,
          root,
        )}
    </>
  );
}

/** "Revoke token?": Cancel (focused first) and a red button for what can't be undone. */
export function ConfirmDialog({ title, text, confirmLabel, onConfirm, onClose }: { title: string; text: string; confirmLabel: string; onConfirm: () => void; onClose: () => void }) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const root = useAppRoot(anchorRef);
  useEscape(dialogRef, onClose);
  return (
    <>
      <span ref={anchorRef} hidden />
      {root &&
        createPortal(
          <div className="absolute inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={onClose}>
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={title}
              className="zt-fluid-dialog w-[420px] max-w-[calc(100%-32px)] box-border rounded-[16px] border border-solid border-[#e5e7eb] bg-white p-[24px] font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)]"
              onClick={(event) => event.stopPropagation()}
            >
              <h2 className="m-0 text-[16px] font-semibold text-[#111827]">{title}</h2>
              <p className="mt-[12px] mb-[24px] text-[13px] leading-[20px] text-[#6b7280]">{text}</p>
              <div className="flex justify-end gap-[8px]">
                <button
                  autoFocus
                  type="button"
                  onClick={onClose}
                  className="zt-btn h-[36px] cursor-pointer rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[14px] text-[13px] font-medium text-[#374151]"
                >
                  Cancel
                </button>
                <button type="button" onClick={onConfirm} className="h-[36px] cursor-pointer rounded-[8px] border-0 bg-[#dc2626] px-[14px] text-[13px] font-semibold text-white">
                  {confirmLabel}
                </button>
              </div>
            </div>
          </div>,
          root,
        )}
    </>
  );
}

// Footer buttons, as in the app's other dialogs.
export const CANCEL_CLASS =
  "zt-btn [height:36px] [padding:0_14px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer";
export const primaryClass = (off: boolean) =>
  "[height:36px] [padding:0_16px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold whitespace-nowrap " +
  (off ? "[background:#99C9F0] cursor-default" : "[background:#0070C9] cursor-pointer");

/** A Settings → Integrations mutation, sent straight to the server (nothing optimistic): its result or its error code. */
export async function postMutation<T>(slug: string, name: string, args: unknown, signal?: AbortSignal): Promise<{ ok: true; result: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(`/api/w/${encodeURIComponent(slug)}/m/${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(args),
      signal,
    });
    const body = (await res.json().catch(() => ({}))) as { result?: T; error?: string };
    return res.ok ? { ok: true, result: body.result as T } : { ok: false, error: body.error ?? "error" };
  } catch {
    return { ok: false, error: "network" };
  }
}
