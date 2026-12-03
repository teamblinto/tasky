"use client";

// Prototype components/views/SprintsView.jsx: the sprint building blocks the
// Sprints page uses (task rows, the new / edit sprint dialog, the complete
// and delete dialogs, the sprint ⋯ menu). Markup, class strings, copy and
// ARIA are the prototype's.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarGrid } from "@/ui/DateTimePickers";
import type { DateFormatPrefs } from "@/lib/dateFormat";
import type { SprintDraft } from "@/lib/sprints";
import type { SprintPerson, SprintRow, SprintTaskRow } from "@/lib/selectors/sprints";

export const btn =
  "zt-btn shrink-0 h-[32px] box-border inline-flex items-center gap-[6px] px-[12px] rounded-[8px] border border-solid border-[#E5E7EB] bg-white font-sans text-[13px] font-medium text-[#374151] cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-default";
export const primary =
  "shrink-0 h-[32px] box-border inline-flex items-center gap-[6px] px-[12px] rounded-[8px] border-0 bg-[#0070C9] font-sans text-[13px] font-semibold text-white cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-default";

// ── The app's design system, as the task lists use it (toolbar, menus) ──
// Toolbar button (Status / Group by / Filter): 32px, #E5E7EB stroke; when a
// filter is on it turns light blue (`toolbarActive`); `toolbarOpen` while its
// menu is open.
export const toolbarBtn =
  "zt-btn shrink-0 h-[32px] box-border inline-flex items-center gap-[6px] px-[10px] rounded-[8px] border border-solid font-sans text-[13px] cursor-pointer whitespace-nowrap";
export const toolbarStyle = (active: boolean, open: boolean) => ({
  borderColor: active ? "#CCE7FF" : "#E5E7EB",
  background: active ? "#E6F4FF" : open ? "#F3F4F6" : "#FFFFFF",
  color: active ? "#0060AD" : "#374151",
  fontWeight: active ? 500 : 400,
});
// Menus and dropdowns: 12px radius, #E5E7EB stroke, soft shadow, 6px padding.
export const popover =
  "zt-popover absolute z-[50] box-border bg-white border border-solid border-[#E5E7EB] rounded-[12px] shadow-[0_12px_32px_rgba(17,24,39,0.12)] p-[6px] flex flex-col gap-[2px] font-sans";
// A menu option: 34px, 13px text; the picked one is #F3F4F6 with a blue check.
export const menuOpt =
  "zt-opt w-full min-h-[34px] flex items-center gap-[8px] px-[8px] rounded-[6px] border-0 bg-transparent font-sans text-[13px] text-[#374151] text-left cursor-pointer";
// Section title inside a menu.
export const menuTitle = "px-[8px] pt-[6px] pb-[2px] text-[11px] font-semibold uppercase tracking-[0.04em] text-[#9CA3AF]";

/** Closes a popup on a click outside `ref` or on Escape (the prototype's effect in each menu). */
export function useDismiss(open: boolean, setOpen: (open: boolean) => void) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (ev: MouseEvent) => !ref.current?.contains(ev.target as Node) && setOpen(false);
    const key = (ev: KeyboardEvent) => ev.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", key);
    };
  }, [open, setOpen]);
  return ref;
}

export function Check() {
  return (
    <svg className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0070C9" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

export function Avatar({ person, size = 22 }: { person: SprintPerson; size?: number }) {
  return (
    <span
      className="shrink-0 rounded-full inline-flex items-center justify-center font-bold overflow-hidden"
      style={{
        width: size,
        height: size,
        fontSize: size <= 22 ? 9 : 10,
        background: person.uid ? "#E6F4FF" : "#F3F4F6",
        color: person.uid ? "#0060AD" : "#9CA3AF",
      }}
      aria-hidden="true"
    >
      {person.photo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={person.photo} alt="" width={size} height={size} className="block object-cover w-full h-full" />
      ) : person.uid ? (
        person.ini
      ) : (
        "–"
      )}
    </span>
  );
}

export function Icon({ d, size = 15 }: { d: string[]; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {d.map((p) => (
        <path key={p} d={p} />
      ))}
    </svg>
  );
}

export type OpenRow = SprintTaskRow & { open: () => void };

/**
 * One task. In the backlog: a checkbox to pick it for "Add to sprint". (The
 * prototype's "Back to backlog" remove button has no caller: not ported,
 * feature-inventory B1.5.4.)
 */
export function TaskRow({ row, selected, onSelect, showProject = false }: { row: OpenRow; selected?: boolean; onSelect?: (id: string) => void; showProject?: boolean }) {
  return (
    <li className="zt-sprint-row group flex items-center gap-[10px] min-h-[42px] px-[12px] border-t border-solid border-x-0 border-b-0 border-[#F1F3F5]">
      {onSelect && (
        <input
          type="checkbox"
          className="shrink-0 w-[15px] h-[15px] m-0 accent-[#0070C9] cursor-pointer disabled:cursor-default"
          checked={!!selected}
          disabled={!row.canMove}
          onChange={() => onSelect(row.id)}
          aria-label={`Select “${row.name}”`}
        />
      )}
      <span className="shrink-0 w-[10px] h-[10px] rounded-full" style={{ background: row.statusColor }} data-tip={row.statusLabel} aria-hidden="true" />
      <button type="button" onClick={row.open} className="grow min-w-0 text-left border-0 bg-transparent p-0 font-sans cursor-pointer">
        <span className="block truncate text-[14px]" style={{ color: row.done ? "#9CA3AF" : "#111827", textDecoration: row.done ? "line-through" : "none" }}>
          {row.name}
        </span>
        {((showProject && row.projectName) || row.parentName || row.due) && (
          <span className="block truncate text-[12px] text-[#9CA3AF]">
            {showProject && row.projectName && (
              <span className="text-[#6B7280] font-medium">
                {row.projectName}
                {(row.parentName || row.due) && " · "}
              </span>
            )}
            {row.parentName && "↳ " + row.parentName}
            {row.parentName && row.due && " · "}
            {row.due && <span style={{ color: row.overdue ? "#B91C1C" : undefined }}>Due {row.due}</span>}
          </span>
        )}
      </button>
      <span className="sr-only">{row.statusLabel}</span>
      <span className="zt-sprint-est shrink-0 w-[64px] text-right text-[13px] text-[#6B7280] tabular-nums" data-tip="Estimate">
        {row.estLabel || <span className="text-[#C4C9D1]">—</span>}
      </span>
      <span className="shrink-0 inline-flex" data-tip={row.assignee.name}>
        <Avatar person={row.assignee} />
      </span>
    </li>
  );
}

/** Minutes as "54h" / "54h 30m". */
export const hoursLabel = (mins: number) => {
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  return (h ? h + "h" : "") + (m ? (h ? " " : "") + m + "m" : "") || "0h";
};

/** A date as "Mon, Dec 21, 2026" (dates are UTC days, see lib/dateFormat). */
const longDate = (iso: string) =>
  iso
    ? new Date(iso + "T12:00:00Z").toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : "Pick a date";

type DialogDraft = { name: string; goal?: string; start: string; end?: string; days?: number };

/**
 * New / edit sprint: name, start and end dates (calendar pickers).
 * Any goal saved earlier is kept as is. A new sprint's end
 * defaults to the length in Settings → Sprints; moving the start keeps the length.
 */
export function SprintDialog({
  title,
  initial,
  error,
  endFor,
  daysFor,
  prefs,
  onSave,
  onClose,
  saveLabel,
}: {
  title: string;
  initial: DialogDraft;
  error: (draft: SprintDraft) => string;
  endFor: (start: string, days: number) => string;
  daysFor: (start: string, end: string) => number;
  prefs?: DateFormatPrefs & { today?: string };
  onSave: (draft: SprintDraft) => boolean;
  onClose: () => void;
  saveLabel: string;
}) {
  const [form, setForm] = useState(() => ({
    ...initial,
    end: initial.end || endFor(initial.start, initial.days || 10),
  }));
  const [tried, setTried] = useState(false);
  // Which calendar is open under the date fields: "start", "end" or null.
  const [picker, setPicker] = useState<"start" | "end" | null>(null);
  const draft = form;
  const days = daysFor(form.start, form.end);
  const msg = error(draft);
  const set = (k: "name") => (ev: { target: { value: string } }) => setForm({ ...form, [k]: ev.target.value });
  const pickStart = (start: string) => {
    // Keep the sprint's length in working days when the start moves.
    setForm({ ...form, start, end: endFor(start, Math.max(1, days || 10)) });
    setPicker(null);
  };
  const pickEnd = (end: string) => {
    setForm({ ...form, end });
    setPicker(null);
  };
  const dateBtn = (which: "start" | "end") => (
    <button
      type="button"
      className={field + " text-left cursor-pointer whitespace-nowrap overflow-hidden text-ellipsis"}
      style={picker === which ? { borderColor: "#0091FF" } : undefined}
      aria-expanded={picker === which}
      aria-label={(which === "start" ? "Start date: " : "End date: ") + longDate(form[which])}
      onClick={() => setPicker(picker === which ? null : which)}
    >
      {longDate(form[which])}
    </button>
  );
  const save = (ev: FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (!msg && onSave({ name: draft.name, goal: draft.goal || "", start: draft.start, end: draft.end })) onClose();
  };
  const field = "w-full box-border h-[36px] rounded-[8px] border border-solid border-[#D1D5DB] bg-white px-[10px] font-sans text-[14px] text-[#111827]";
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={onClose} onKeyDown={(ev) => ev.key === "Escape" && (ev.stopPropagation(), onClose())}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="zt-fluid-dialog w-[440px] max-w-[calc(100vw-32px)] box-border rounded-[16px] border border-solid border-[#e5e7eb] bg-white p-[24px] font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)] flex flex-col gap-[14px]"
        onClick={(ev) => ev.stopPropagation()}
        onSubmit={save}
      >
        <h2 className="m-0 text-[16px] font-semibold text-[#111827]">{title}</h2>
        <label className="flex flex-col gap-[6px] text-[13px] font-medium text-[#374151]">
          Name
          <input className={field} value={form.name} onChange={set("name")} autoFocus maxLength={80} />
        </label>
        <div className="flex gap-[12px]">
          <div className="grow basis-0 min-w-0 flex flex-col gap-[6px] text-[13px] font-medium text-[#374151]">
            Start date
            {dateBtn("start")}
          </div>
          <div className="grow basis-0 min-w-0 flex flex-col gap-[6px] text-[13px] font-medium text-[#374151]">
            End date
            {dateBtn("end")}
          </div>
        </div>
        {picker && (
          <div className="-mt-[4px] rounded-[10px] border border-solid border-[#E5E7EB]">
            <CalendarGrid key={picker} value={form[picker]} today={prefs?.today} prefs={prefs} min={picker === "end" ? form.start : undefined} onPick={picker === "start" ? pickStart : pickEnd} />
          </div>
        )}
        {tried && msg && (
          <p className="m-0 text-[13px] text-[#B91C1C]" role="alert">
            {msg}
          </p>
        )}
        <div className="flex justify-end gap-[8px] mt-[4px]">
          <button type="button" className={btn + " h-[36px]"} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={primary + " h-[36px]"}>
            {saveLabel}
          </button>
        </div>
      </form>
    </div>
  );
}

export function CompleteDialog({ sprint, planned, onComplete, onClose }: { sprint: SprintRow; planned: SprintRow[]; onComplete: (to: string) => void; onClose: () => void }) {
  // Two choices: the next sprint (the next planned one, or a new one made
  // for them) or the backlog.
  const next = planned[0];
  const [to, setTo] = useState(next?.id || "new");
  const done = sprint.tasks.filter((t) => t.done).length;
  const open = sprint.unfinished;
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={onClose} onKeyDown={(ev) => ev.key === "Escape" && (ev.stopPropagation(), onClose())}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Complete ${sprint.name}`}
        className="zt-fluid-dialog w-[440px] max-w-[calc(100vw-32px)] box-border rounded-[16px] border border-solid border-[#e5e7eb] bg-white p-[24px] font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)] flex flex-col gap-[14px]"
        onClick={(ev) => ev.stopPropagation()}
      >
        <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Complete {sprint.name}?</h2>
        <p className="m-0 text-[13px] leading-[20px] text-[#6b7280]">
          {done} of {sprint.tasks.length} {sprint.tasks.length === 1 ? "task is" : "tasks are"} complete.
          {open > 0 && ` ${open} unfinished ${open === 1 ? "task" : "tasks"} will move to:`}
        </p>
        {open > 0 && (
          <div role="radiogroup" aria-label="Move unfinished tasks to" className="flex flex-col gap-[8px]">
            {[
              { value: next?.id || "new", label: next ? next.name : "Next sprint", hint: next ? "Next planned sprint" : "A new sprint is created right after this one" },
              { value: "", label: "Backlog", hint: "Plan them again later" },
            ].map((o) => (
              <label
                key={o.value || "backlog"}
                className="flex items-start gap-[10px] p-[10px_12px] rounded-[10px] border border-solid cursor-pointer"
                style={{ borderColor: to === o.value ? "#0070C9" : "#E5E7EB", background: to === o.value ? "#F0F8FF" : "#fff" }}
              >
                <input type="radio" name="complete-to" className="mt-[3px] accent-[#0070C9]" checked={to === o.value} onChange={() => setTo(o.value)} autoFocus={to === o.value} />
                <span className="flex flex-col">
                  <span className="text-[14px] font-medium text-[#111827]">{o.label}</span>
                  <span className="text-[12px] text-[#6B7280]">{o.hint}</span>
                </span>
              </label>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-[8px] mt-[4px]">
          <button type="button" className={btn + " h-[36px]"} onClick={onClose} autoFocus={open === 0}>
            Cancel
          </button>
          <button
            type="button"
            className={primary + " h-[36px]"}
            onClick={() => {
              onComplete(to);
              onClose();
            }}
          >
            Complete sprint
          </button>
        </div>
      </div>
    </div>
  );
}

export function ConfirmDelete({ sprint, onDelete, onClose }: { sprint: SprintRow; onDelete: () => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={onClose} onKeyDown={(ev) => ev.key === "Escape" && (ev.stopPropagation(), onClose())}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Delete ${sprint.name}`}
        className="zt-fluid-dialog w-[420px] max-w-[calc(100vw-32px)] box-border rounded-[16px] border border-solid border-[#e5e7eb] bg-white p-[24px] font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)]"
        onClick={(ev) => ev.stopPropagation()}
      >
        <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Delete {sprint.name}?</h2>
        <p className="mt-[12px] mb-[24px] text-[13px] leading-[20px] text-[#6b7280]">
          {sprint.unfinished > 0 ? `Its ${sprint.unfinished} unfinished ${sprint.unfinished === 1 ? "task goes" : "tasks go"} back to the backlog. ` : ""}
          The tasks themselves aren’t deleted.
        </p>
        <div className="flex justify-end gap-[8px]">
          <button autoFocus type="button" className={btn + " h-[36px]"} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="h-[36px] cursor-pointer rounded-[8px] border-0 bg-[#dc2626] px-[14px] font-sans text-[13px] font-semibold text-white"
            onClick={() => {
              onDelete();
              onClose();
            }}
          >
            Delete sprint
          </button>
        </div>
      </div>
    </div>
  );
}

type Run = false | (() => void);

/**
 * The ⋯ menu on a sprint card: an action shows when its handler is given (all
 * but adding tasks are for owners and managers).
 */
export function SprintMenu({ sprint, onAdd, onEdit, onComplete, onDelete }: { sprint: SprintRow; onAdd: Run; onEdit: Run; onComplete: Run; onDelete: Run }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, setOpen);
  const actions = (
    [
      ["Add tasks", onAdd],
      ["Edit sprint", onEdit],
      ["Complete sprint", onComplete],
      ["Delete sprint", onDelete, "#B91C1C"],
    ] as [string, Run, string?][]
  ).filter(([, run]) => run);
  return (
    <span className="relative" ref={ref}>
      <button
        type="button"
        className="zt-btn w-[32px] h-[32px] inline-flex items-center justify-center rounded-[8px] border border-solid border-[#E5E7EB] bg-white text-[#6B7280] cursor-pointer"
        aria-label={`More actions for ${sprint.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </button>
      {open && (
        <div role="menu" className={popover + " right-0 top-[36px] w-[180px]"}>
          {actions.map(([label, run, color]) => (
            <button
              key={label}
              role="menuitem"
              type="button"
              className={menuOpt}
              style={{ color }}
              onClick={() => {
                setOpen(false);
                (run as () => void)();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

