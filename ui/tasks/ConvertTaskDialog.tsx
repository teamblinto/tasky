"use client";

// Prototype components/views/ConvertTaskDialog.jsx: "Convert to subtask",
// picking a parent in the same project (arrow keys, Enter, focus trapped,
// Escape returns focus to the menu button). Markup, classes and copy
// verbatim. Values: ui/tasks/detailValues.ts (convertTask); the server checks
// the move again (task.setParent, security.md F18).
import { useEffect, useRef, useState } from "react";
import { InfoTip } from "@/ui/InfoTip";
import type { ConvertVals } from "./detailValues";

export function ConvertTaskDialog({ v: e }: { v: { convertTask: ConvertVals } }) {
  const t = e.convertTask;
  const n = useRef<HTMLElement>(null);
  const a = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Arrow-key highlight in the parent list, like the project pickers.
  const [hi, setHi] = useState(-1);
  const [wasOpen, setWasOpen] = useState(!!t.open);
  if (wasOpen !== !!t.open) {
    setWasOpen(!!t.open);
    setHi(-1);
  }
  const choices = t.choices || [];
  const active = hi >= 0 && hi < choices.length ? hi : (t.query || "").trim() && choices.length ? 0 : -1;
  useEffect(() => {
    listRef.current?.querySelector(`[data-choice-index="${active}"]`)?.scrollIntoView({
      block: "nearest",
    });
  }, [active]);
  useEffect(() => {
    if (!t.open) {
      return;
    }
    a.current?.focus();
    const i = (r: KeyboardEvent) => {
      if (r.key === "Escape") {
        r.preventDefault();
        r.stopPropagation();
        t.close();
      }
      if (r.key === "Tab") {
        const l = [...(n.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input") || [])];
        if (r.shiftKey && document.activeElement === l[0]) {
          r.preventDefault();
          l.at(-1)?.focus();
        } else if (!r.shiftKey && document.activeElement === l.at(-1)) {
          r.preventDefault();
          l[0]?.focus();
        }
      }
    };
    document.addEventListener("keydown", i, true);
    return () => {
      document.removeEventListener("keydown", i, true);
      if (t.anchor?.isConnected) {
        t.anchor.focus();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as in the prototype: once per opening
  }, [t.open]);
  if (t.open) {
    return (
      <div
        className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)] p-4"
        onClick={t.close}
      >
        <section
          ref={n}
          role="dialog"
          aria-modal="true"
          aria-labelledby="task-convert-title"
          className="zt-fluid-dialog flex max-h-[80vh] w-[440px] max-w-full flex-col rounded-xl border border-solid border-[#E5E7EB] bg-white font-sans shadow-[0_16px_48px_rgba(17,24,39,0.16)]"
          onClick={(i) => i.stopPropagation()}
        >
          <header className="flex items-center justify-between gap-3 border-0 border-b border-solid border-[#EEF0F3] px-5 py-4">
            <h2 id="task-convert-title" className="m-0 text-[16px] font-semibold text-[#111827]">
              Convert to subtask
            </h2>
            <button
              type="button"
              aria-label="Close task conversion"
              className="zt-icon flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[#6B7280]"
              onClick={t.close}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </header>
          <p className="m-0 px-5 pt-4 text-[13px] leading-5 text-[#6B7280]">
            Choose a parent for <strong className="font-medium text-[#374151]">{t.name}</strong> in{" "}
            {t.project}.
            {!!t.levelNote && <InfoTip className="ml-1 -mt-px" text={t.levelNote} />}
          </p>
          <label className="mx-5 my-4 flex h-10 shrink-0 items-center gap-2 rounded-lg border border-solid border-[#E5E7EB] px-3 text-[#6B7280] focus-within:border-[#0091FF]">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              ref={a}
              type="search"
              aria-label="Search parent task by name"
              placeholder="Search task names"
              value={t.query}
              onChange={(i) => {
                setHi(-1);
                t.search(i);
              }}
              aria-controls="task-convert-choices"
              aria-activedescendant={active >= 0 ? `task-convert-choice-${active}` : undefined}
              onKeyDown={(i) => {
                if (i.nativeEvent.isComposing) {
                  return;
                }
                if (i.key === "ArrowDown" || i.key === "ArrowUp") {
                  i.preventDefault();
                  if (choices.length) {
                    const d = i.key === "ArrowDown" ? 1 : -1;
                    setHi(active < 0 ? (d > 0 ? 0 : choices.length - 1) : (active + d + choices.length) % choices.length);
                  }
                } else if (i.key === "Enter") {
                  const c = choices[active < 0 ? 0 : active];
                  if (c) {
                    i.preventDefault();
                    c.pick();
                  }
                }
              }}
              className="min-w-0 grow border-0 bg-transparent p-0 font-sans text-[14px] text-[#111827] outline-none"
            />
          </label>
          {t.error && (
            <p role="alert" className="m-0 px-5 pb-3 text-[13px] text-[#DC2626]">
              {t.error}
            </p>
          )}
          <div ref={listRef} id="task-convert-choices" className="zt-scroll min-h-0 overflow-y-auto px-3 pb-3">
            {choices.map((i, r) => (
              <button
                type="button"
                onClick={i.pick}
                id={`task-convert-choice-${r}`}
                data-choice-index={r}
                onMouseMove={() => {
                  if (active !== r) {
                    setHi(r);
                  }
                }}
                className="zt-opt flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-lg border-0 px-2 py-2.5 text-left font-sans"
                style={{
                  background: active === r ? "#F3F4F6" : "transparent",
                }}
                key={i.id}
              >
                <svg
                  className="shrink-0 text-[#9CA3AF]"
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="8" />
                </svg>
                <span className="min-w-0 grow">
                  <span className="block truncate text-[14px] text-[#111827]">{i.name}</span>
                  {i.parent && (
                    <span className="mt-1 block truncate text-[12px] text-[#6B7280]">
                      Subtask of {i.parent}
                    </span>
                  )}
                </span>
              </button>
            ))}
            {!choices.length && (
              <p className="m-0 px-2 py-5 text-center text-[13px] text-[#6B7280]">
                {t.query.trim()
                  ? "No matching tasks in this project."
                  : "No other tasks are available in this project."}
              </p>
            )}
          </div>
        </section>
      </div>
    );
  } else {
    return null;
  }
}

