"use client";
import { Fragment, type ReactNode } from "react";
import { shortcutGroups, useModKey } from "@/lib/shortcuts";
import { IconClose3 } from "@/ui/icons";

/** One key, drawn as a small keycap (`subtle`: lighter, for hints in fields). */
export function Kbd({ children, className = "", subtle = false }: { children?: ReactNode; className?: string; subtle?: boolean }) {
  return (
    <kbd
      className={
        "inline-flex h-[22px] min-w-[22px] box-border items-center justify-center rounded-[6px] border border-solid px-[6px] font-sans text-[11px] leading-none " +
        (subtle
          ? "border-[#EEF0F3] bg-[#FFFFFF] font-normal text-[#9CA3AF] "
          : "border-[#E5E7EB] bg-[#F9FAFB] font-medium text-[#374151] shadow-[inset_0_-1px_0_#E5E7EB] ") +
        className
      }
    >
      {children}
    </kbd>
  );
}

// Modifier keys as a Mac's keyboard shows them.
const MAC_KEYS: Record<string, string> = { Alt: "⌥", Shift: "⇧" };

export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
  /** Lists "Create task" (default true). */
  canCreate?: boolean;
}

/** "Keyboard shortcuts" (? or the profile menu): every shortcut, grouped. */
export function ShortcutsDialog({ open, onClose, canCreate }: ShortcutsDialogProps) {
  const mod = useModKey();
  const mac = mod === "⌘";
  if (!open) {
    return null;
  }
  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="zt-shortcuts-title"
        data-shortcuts-dialog={true}
        className="zt-fluid-dialog flex max-h-[min(640px,calc(100vh-48px))] w-[560px] flex-col rounded-[16px] border border-solid border-[#e5e7eb] bg-white font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)]"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="flex shrink-0 items-center justify-between gap-[12px] px-[24px] pb-[12px] pt-[20px]">
          <h2 id="zt-shortcuts-title" className="m-0 text-[16px] font-semibold text-[#111827]">
            Keyboard shortcuts
          </h2>
          <button
            type="button"
            className="zt-icon flex h-[32px] w-[32px] cursor-pointer items-center justify-center rounded-[8px] border-0 bg-transparent p-0 text-[#6B7280]"
            onClick={onClose}
            aria-label="Close"
            data-tip="Close"
          >
            <IconClose3 />
          </button>
        </div>
        {/* Two fixed columns (each group's `col`), stacked on narrow screens. */}
        <div className="zt-scroll grid min-h-0 grid-cols-1 items-start gap-x-[32px] gap-y-[20px] overflow-y-auto px-[24px] pb-[24px] pt-[4px] min-[640px]:grid-cols-2">
          {[1, 2].map((col) => (
            <div key={col} className="flex flex-col gap-[20px]">
              {shortcutGroups({ canCreate })
                .filter((g) => g.col === col)
                .map((g) => (
                  <section key={g.title} aria-labelledby={`zt-shortcuts-${g.title}`}>
                    <h3
                      id={`zt-shortcuts-${g.title}`}
                      className="m-0 mb-[6px] text-[11px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]"
                    >
                      {g.title}
                    </h3>
                    <dl className="m-0 flex flex-col">
                      {g.items.map((s) => (
                        <div
                          key={s.label}
                          className="flex min-h-[34px] items-center justify-between gap-[12px] border-0 border-b border-solid border-[#F3F4F6] last:border-b-0"
                        >
                          <dt className="text-[13px] text-[#374151]">{s.label}</dt>
                          <dd className="m-0 flex shrink-0 items-center gap-[4px] text-[11px] text-[#9CA3AF]">
                            {s.keys.map((alt, i) => (
                              <Fragment key={i}>
                                {i > 0 && <span className="px-[2px]">or</span>}
                                {alt.map((k, j) => (
                                  <Fragment key={j}>
                                    {j > 0 && s.seq && <span className="px-[2px]">then</span>}
                                    <Kbd>{(mac && MAC_KEYS[k]) || (k === "Mod" ? mod : k)}</Kbd>
                                  </Fragment>
                                ))}
                              </Fragment>
                            ))}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
