"use client";

// Prototype components/views/TimeEntryEditor.jsx: edit one of your own time
// entries. Markup verbatim; the model is ui/time/timeValues.ts `logEditor`.
// Its draft joins the unsaved-changes prompt while open.
import { useEffect, useRef, useState } from "react";
import { formatDate, formatTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { CalendarGrid, TimeList } from "@/ui/DateTimePickers";
import { DurationSuggest } from "@/ui/tasks/EstimateEditor";
import type { DraftSource } from "@/ui/tasks/detailValues";
import type { TimeVals } from "./timeValues";
import { BillableSwitch } from "./BillableSwitch";

type Props = {
  v: {
    logEditor: TimeVals["logEditor"];
    datePrefs: DateFormatPrefs;
    unsaved: { register: (key: string, source: DraftSource) => () => void };
  };
};

export function TimeEntryEditor({ v: e }: Props) {
  const t = e.logEditor;
  const n = useRef<HTMLElement | null>(null);
  const a = useRef<HTMLInputElement | null>(null);
  // Which picker is open under the Date / Time fields.
  const [picker, setPicker] = useState<"date" | "time" | null>(null);
  const latest = useRef(t);
  useEffect(() => {
    latest.current = t;
  });
  useEffect(() => {
    if (!t.open) return;
    return e.unsaved.register("time-entry", { dirty: () => latest.current.dirty(), save: () => latest.current.save(), discard: () => latest.current.discard() });
  }, [t.open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!t.open) {
      return;
    }
    const i = document.activeElement as HTMLElement | null;
    a.current?.focus();
    a.current?.select();
    const r = (l: KeyboardEvent) => {
      // The "unsaved changes" question on top handles its own keys.
      if (document.querySelector("[data-unsaved-dialog]")) {
        return;
      }
      if (l.key === "Escape") {
        l.preventDefault();
        l.stopPropagation();
        latest.current.close();
      }
      if (l.key === "Tab") {
        const c = [...(n.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input, textarea") || [])];
        if (l.shiftKey && document.activeElement === c[0]) {
          l.preventDefault();
          c.at(-1)?.focus();
        } else if (!l.shiftKey && document.activeElement === c.at(-1)) {
          l.preventDefault();
          c[0]?.focus();
        }
      }
    };
    document.addEventListener("keydown", r, true);
    return () => {
      document.removeEventListener("keydown", r, true);
      if (i?.isConnected) {
        i.focus();
      }
    };
  }, [t.open]);
  if (!t.open) {
    return null;
  }
  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-transparent p-4"
      onClick={(i) => {
        // Only the editor closes (not the Log time dialog under it).
        i.stopPropagation();
        t.close();
      }}
    >
      <section
        ref={n}
        role="dialog"
        aria-modal="true"
        aria-labelledby="time-edit-title"
        className="zt-fluid-dialog zt-popover zt-scroll [width:360px] max-w-full [max-height:600px] overflow-y-auto box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] flex flex-col font-sans"
        onClick={(i) => i.stopPropagation()}
      >
        <header className="[padding:14px_16px_10px] flex items-center justify-between [gap:8px]">
          <h2 id="time-edit-title" className="m-0 [font-size:14px] font-semibold [color:#111827]">
            Edit time entry
          </h2>
          <span className="flex items-center [gap:4px]">
            <span
              className="[width:22px] [height:22px] shrink-0 [border-radius:50%] flex items-center justify-center [font-size:10px] font-semibold"
              style={{
                background: t.author.photo ? `url(${t.author.photo}) center / cover no-repeat` : "#E6F4FF",
                color: t.author.photo ? "transparent" : "#0060AD",
              }}
              role="img"
              aria-label={"Logged by " + (t.author.name || "")}
              data-tip={t.author.name ? "Logged by " + t.author.name : undefined}
            >
              {t.author.name?.[0]}
            </span>
            <button
              type="button"
              aria-label="Close time entry editor"
              data-tip="Close"
              onClick={t.close}
              className="zt-icon [width:26px] [height:26px] [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </span>
        </header>
        <form
          onSubmit={(i) => {
            i.preventDefault();
            t.save();
          }}
        >
          <div className="flex flex-col [gap:12px] [padding:0_16px_12px]">
            <div className="flex items-center [gap:8px] min-w-0">
              <span
                className="[width:12px] [height:12px] shrink-0 [border-radius:50%] [border:2px_solid]"
                style={{ borderColor: t.taskColor, background: t.taskDone ? t.taskColor : "transparent" }}
                aria-hidden="true"
              />
              <span className="min-w-0 truncate [font-size:13px] font-medium [color:#374151]">{t.task}</span>
            </div>
            <label className="flex flex-col [gap:6px] [font-size:13px] [color:#374151]">
              Working time
              <input
                ref={a}
                aria-label="Edit working time"
                value={t.draft.duration}
                onChange={(i) => t.change("duration", i.target.value)}
                placeholder="Working time (ex: 3h 20m)"
                className="[height:44px] box-border [border:1px_solid_#E5E7EB] [border-radius:10px] [padding:0_12px] font-sans [font-size:15px] [color:#111827] outline-none focus:[border-color:#0091FF]"
              />
              <DurationSuggest value={t.draft.duration} onPick={(s) => t.change("duration", s)} />
              {t.durationError ? (
                <span role="alert" className="text-xs leading-5 text-[#DC2626]">
                  {t.durationError}
                </span>
              ) : (
                <span className="text-xs leading-5 [color:#6B7280]">{t.inclusiveTime}</span>
              )}
            </label>
            {/* Date and time use the app's pickers (as in Log time), in the person's format. */}
            <div className="grid grid-cols-2 gap-3">
              <div className="flex min-w-0 flex-col gap-2 text-[13px] text-[#374151]">
                Date
                <button
                  type="button"
                  aria-label={"Edit entry date: " + formatDate(t.draft.date, e.datePrefs, { style: "numeric" })}
                  aria-expanded={picker === "date"}
                  onClick={() => setPicker(picker === "date" ? null : "date")}
                  className="h-10 min-w-0 rounded-lg border border-solid border-[#E5E7EB] bg-white px-2 text-left font-sans text-[13px] text-[#111827] outline-none cursor-pointer focus:border-[#0091FF]"
                  style={picker === "date" ? { borderColor: "#0091FF" } : undefined}
                >
                  {formatDate(t.draft.date, e.datePrefs, { style: "numeric" }) || "Pick a date"}
                </button>
              </div>
              <div className="flex min-w-0 flex-col gap-2 text-[13px] text-[#374151]">
                Time
                <button
                  type="button"
                  aria-label={"Edit entry time: " + formatTime(t.draft.time, e.datePrefs)}
                  aria-expanded={picker === "time"}
                  onClick={() => setPicker(picker === "time" ? null : "time")}
                  className="h-10 min-w-0 rounded-lg border border-solid border-[#E5E7EB] bg-white px-2 text-left font-sans text-[13px] text-[#111827] outline-none cursor-pointer focus:border-[#0091FF]"
                  style={picker === "time" ? { borderColor: "#0091FF" } : undefined}
                >
                  {formatTime(t.draft.time, e.datePrefs) || "Pick a time"}
                </button>
              </div>
            </div>
            {!!t.warnings.length && (
              <p role="status" className="m-0 -mt-1 text-xs leading-5 text-[#B45309]">
                {t.warnings.join(" ")}
              </p>
            )}
            {picker === "date" && (
              <div className="rounded-lg border border-solid border-[#E5E7EB]">
                <CalendarGrid
                  value={t.draft.date}
                  prefs={e.datePrefs}
                  onPick={(d) => {
                    t.change("date", d);
                    setPicker(null);
                  }}
                />
              </div>
            )}
            {picker === "time" && (
              <div className="rounded-lg border border-solid border-[#E5E7EB]">
                <TimeList
                  value={t.draft.time}
                  prefs={e.datePrefs}
                  onPick={(tm) => {
                    t.change("time", tm);
                    setPicker(null);
                  }}
                />
              </div>
            )}
            <label className="flex flex-col gap-2 text-[13px] text-[#374151]">
              Notes
              <textarea
                aria-label="Edit entry notes"
                value={t.draft.note}
                onChange={(i) => t.change("note", i.target.value)}
                onKeyDown={(i) => {
                  // As in Log time: Enter saves, Shift+Enter adds a line.
                  if (i.key === "Enter" && !i.shiftKey && !i.nativeEvent.isComposing) {
                    i.preventDefault();
                    t.save();
                  }
                }}
                placeholder="Add notes"
                className="min-h-20 resize-y rounded-lg border border-solid border-[#E5E7EB] p-3 font-sans text-[13px] text-[#111827] outline-none focus:border-[#0091FF]"
              />
            </label>
            {!!t.error && t.error !== t.durationError && (
              <p role="alert" className="m-0 text-[13px] leading-5 text-[#DC2626]">
                {t.error}
              </p>
            )}
          </div>
          <footer className="[padding:8px_10px] [border-top:1px_solid_#F3F4F6] flex items-center [gap:8px]">
            <span className="grow flex items-center [padding-left:2px]">
              <BillableSwitch on={t.billable} onToggle={t.toggleBillable} />
            </span>
            <button
              type="button"
              onClick={t.close}
              className="zt-btn [height:30px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!t.valid}
              className="[height:30px] [padding:0_16px] [border:0] [border-radius:8px] [background:#0070C9] hover:[background:#005EA8] [color:#FFFFFF] font-sans [font-size:13px] font-semibold cursor-pointer disabled:cursor-default disabled:[background:#99C9F0]"
            >
              Save
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
