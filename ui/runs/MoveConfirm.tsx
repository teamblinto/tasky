"use client";

// Asked before a change that would cancel Claude's work on a task, or before
// the run panel's Cancel, on the pattern of Settings' ConfirmDialog: the safe
// button first and focused. It covers the whole window, so it needs no app
// root to portal into.
import { useEffect, useRef } from "react";
import { useEscape } from "@/ui/settings/SettingsDialog";

const MOVE = { text: "Claude is working on this task. Moving it will cancel that work.", action: "Move and cancel" };
const PLACE = { text: "Claude is working on tasks here. That work will be cancelled.", action: "Move and cancel" };
const CANCEL = { text: "Cancelling stops Claude’s work on this task.", action: "Cancel work" };

export function MoveConfirm({ cancelOnly = false, place = false, onConfirm, onClose }: { cancelOnly?: boolean; place?: boolean; onConfirm: () => void; onClose: () => void }) {
  const { text, action } = cancelOnly ? CANCEL : place ? PLACE : MOVE;
  const dialogRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  useEscape(dialogRef, onClose);
  // An effect, not autoFocus: a dialog that closes as this opens ("Make subtask")
  // gives focus back to its opener after autoFocus would have run.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    keepRef.current?.focus();
    return () => {
      if (before?.isConnected) before.focus();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Cancel Claude’s work?"
        className="zt-fluid-dialog w-[420px] max-w-[calc(100%-32px)] box-border rounded-[16px] border border-solid border-[#e5e7eb] bg-white p-[24px] font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)]"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="mt-0 mb-[24px] text-[14px] leading-[22px] text-[#111827]">{text}</p>
        <div className="flex justify-end gap-[8px]">
          <button
            ref={keepRef}
            type="button"
            onClick={onClose}
            className="zt-run-confirm zt-btn h-[36px] cursor-pointer rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[14px] text-[13px] font-medium text-[#374151]"
          >
            Keep working
          </button>
          <button type="button" onClick={onConfirm} className="zt-run-confirm h-[36px] cursor-pointer rounded-[8px] border-0 bg-[#dc2626] px-[14px] text-[13px] font-semibold text-white">
            {action}
          </button>
        </div>
      </div>
    </div>
  );
}
