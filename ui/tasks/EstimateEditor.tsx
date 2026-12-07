"use client";

// Prototype components/shared/EstimateEditor.jsx (and DurationSuggest.jsx):
// the "Time estimate" popover of task detail, with a field per day when the
// task spans several days, and the manager's own estimate when the manager
// isn't the assignee. Markup, classes and copy verbatim; the rules are in
// lib/estimates.ts.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { InfoTip } from "@/ui/InfoTip";
import { formatDate, type DateFormatPrefs } from "@/lib/dateFormat";
import { todayIso } from "@/lib/dates";
import {
  buildEstimate,
  durationSuggestions,
  estimateByDay,
  estimateMinutes,
  formatDuration,
  parseDurationMinutes,
  parseEstimateInput,
  pmEstimateByDay,
  taskDateSpan,
  taskSpanDays,
  withWorkEstimate,
  type EstimateFields,
  type WorkSchedule,
} from "@/lib/estimates";
import type { DraftSource } from "./detailValues";

type EstimateTask = EstimateFields & { start?: string; due?: string; projectId?: string; name?: string };
type People = {
  first: string;
  photo: string;
  estimate: string;
  /** The manager's own days (working minutes), when they split their estimate. */
  days?: Record<string, number>;
  canEdit: boolean;
  /** Saves the total as typed, or the minutes per day (`days`, a task over several days); false when it can't be saved. */
  saveEstimate: (text: string, days?: Record<string, number>) => boolean;
  assigneeFirst: string;
  assigneePhoto: string;
};
type Props = {
  anchor: HTMLElement;
  task: EstimateTask;
  taskId: string;
  settings: WorkSchedule;
  datePrefs: DateFormatPrefs;
  onSave: (days: Record<string, number> | undefined, estimate: string, work: { estimateWork?: number; estimateWorkDays?: Record<string, number> }) => void;
  onClose: () => void;
  unsaved?: { register: (key: string, source: DraftSource) => () => void; requestClose: (close: () => void) => void };
  people: People | null;
};

export function DurationSuggest({ value, onPick, className = "" }: { value: string; onPick: (s: string) => void; className?: string }) {
  const list = durationSuggestions(value);
  if (!list.length) return null;
  return (
    <div className={"flex flex-wrap items-center gap-[6px] " + className} role="listbox" aria-label="Suggestions">
      {list.map((s) => (
        <button
          key={s}
          type="button"
          role="option"
          aria-selected="false"
          // Keep focus in the field.
          onMouseDown={(ev) => ev.preventDefault()}
          onClick={() => onPick(s)}
          className="zt-btn h-[24px] px-[10px] rounded-full border border-solid border-[#E5E7EB] bg-white font-sans text-[12px] font-medium text-[#374151] cursor-pointer hover:border-[#99C9F0] hover:text-[#0060AD]"
        >
          {s}
        </button>
      ))}
    </div>
  );
}

export function EstimateEditor({ anchor: e, task: t, taskId, settings: n, datePrefs, onSave: a, onClose: i, unsaved: r, people }: Props) {
  // `people` (task detail, see src/model/managerTime.js): when the task has a
  // manager other than its assignee, the estimate is split per person — the
  // assignee's (the task estimate) and the manager's own (`pmEstimate`), each
  // with a field per day when the task spans several days.
  const [pm, setPm] = useState(people?.estimate || "");
  const [pmInit] = useState(() =>
    Object.fromEntries(
      Object.entries(pmEstimateByDay({ pmEstimate: people?.estimate, pmEstimateDays: people?.days, start: t.start, due: t.due })).map(([D, O]) => [D, formatDuration(O)]),
    ),
  );
  const [pmDays, setPmDays] = useState<Record<string, string>>(pmInit);
  const pmMins = people ? parseEstimateInput(pm) : 0;
  const l = withWorkEstimate(t);
  const [d, f] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(estimateByDay(l)).map(([D, O]) => [D, formatDuration(O)])),
  );
  const [g, M] = useState(formatDuration(estimateMinutes(l)));
  const [m, b] = useState(0);
  const [k, F] = useState("");
  // What it opened with: the unsaved-changes check compares with it.
  const [S] = useState(() => ({
    total: formatDuration(estimateMinutes(l)),
    entries: JSON.stringify(d),
  }));
  const pmDirty = !!people && (pm.trim() !== (people.estimate || "") || JSON.stringify(pmDays) !== JSON.stringify(pmInit));
  const dirty = g !== S.total || JSON.stringify(d) !== S.entries || pmDirty;
  const y = useRef(false);
  useLayoutEffect(() => {
    y.current = dirty;
  });
  const T = () => (r?.requestClose ? r.requestClose(i) : i());
  const I = taskDateSpan(t);
  const z = taskSpanDays(t, m);
  const { ref: popRef, style: popStyle } = usePopoverPosition<HTMLFormElement>(e, m, "auto"); // the prototype passes "below", which computePopoverPosition treats as "auto"
  useEffect(() => {
    const D = (P: PointerEvent) => {
      const target = P.target as HTMLElement;
      if (!popRef.current?.contains(target) && !e.contains(target)) {
        if (!target.closest?.("[data-unsaved-dialog]")) {
          T();
        }
      }
    };
    const O = (P: KeyboardEvent) => {
      if (P.key === "Escape") {
        P.stopPropagation();
        if (!document.querySelector("[data-unsaved-dialog]")) {
          T();
        }
        e.focus();
      }
    };
    document.addEventListener("pointerdown", D);
    document.addEventListener("keydown", O, true);
    return () => {
      document.removeEventListener("pointerdown", D);
      document.removeEventListener("keydown", O, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as in the prototype: attached once per anchor
  }, [e, i, popRef]);
  const se = (D: Pick<FormEvent, "preventDefault">) => {
    D.preventDefault();
    let O: Record<string, number> | undefined;
    if (I.count > 1) {
      O = {};
      for (const [ce, ae] of Object.entries(d)) {
        const ue = parseEstimateInput(ae);
        if (ue === null) {
          F("Enter time like 2h or 30m.");
          return false;
        }
        if (ue) {
          O[ce] = ue;
        }
      }
    } else {
      const ce = parseEstimateInput(g);
      if (ce === null) {
        F("Enter time like 2h or 30m.");
        return false;
      }
      O = I.start
        ? ce
          ? {
              [t.due!]: ce,
            }
          : {}
        : undefined;
    }
    const P = O ? Object.values(O).reduce((ce, ae) => ce + ae, 0) : (parseEstimateInput(g) ?? 0);
    const he = buildEstimate(O, P, n, t.due || todayIso());
    if (parseDurationMinutes(he.estimate) > 5256000) {
      F("The total including break is too large. Enter a shorter duration.");
      return false;
    }
    if (people?.canEdit && pmDirty) {
      let pmSplit: Record<string, number> | undefined;
      if (I.count > 1) {
        pmSplit = {};
        for (const [ce, ae] of Object.entries(pmDays)) {
          const ue = parseEstimateInput(ae);
          if (ue === null) {
            F(`Enter ${people.first}'s time like 2h or 30m.`);
            return false;
          }
          if (ue) pmSplit[ce] = ue;
        }
      }
      if (pmMins === null || !people.saveEstimate(pm, pmSplit)) {
        F(`Enter ${people.first}'s time like 2h or 30m.`);
        return false;
      }
    }
    y.current = false;
    a(he.estimateDays, he.estimate, {
      estimateWork: he.estimateWork,
      estimateWorkDays: he.estimateWorkDays,
    });
    i();
    e.focus();
  };
  useEffect(
    () =>
      // One unsaved-estimate draft per task (by id; names can repeat).
      r?.register(`estimate:${taskId || `${t.projectId}:${t.name}`}`, {
        dirty: () => y.current,
        save: () =>
          se({
            preventDefault() {},
          }),
        discard: () => {
          y.current = false;
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-registered when the fields change, as in the prototype
    [r, d, g, pm, pmDays],
  );
  const R = (D: string, O: string) => {
    const P = {
      ...d,
      [D]: O,
    };
    f(P);
    F("");
    const he = Object.values(P).map(parseEstimateInput);
    if (he.every((ce) => ce !== null)) {
      M(formatDuration((he as number[]).reduce((ce, ae) => ce + ae, 0)));
    }
  };
  /** A manager's day changed: the total follows when every day reads. */
  const setPmDay = (D: string, O: string) => {
    const P = { ...pmDays, [D]: O };
    setPmDays(P);
    F("");
    const he = Object.values(P).map(parseEstimateInput);
    if (he.every((ce) => ce !== null)) setPm(formatDuration((he as number[]).reduce((ce, ae) => ce + ae, 0)));
  };
  const setPmTotal = (v: string) => {
    setPm(v);
    F("");
    // As the assignee's: a new total goes on the due date.
    if (I.count > 1) setPmDays({ [t.due!]: v });
  };
  return createPortal(
    <form
      ref={popRef}
      style={popStyle}
      onSubmit={se}
      onClick={(D) => D.stopPropagation()}
      className="zt-fluid-dialog zt-popover absolute z-[65] w-[320px] rounded-xl border border-[#E5E7EB] bg-white shadow-xl font-sans p-4"
      role="dialog"
      aria-label="Time estimate"
    >
      <div className="mb-3 flex items-center gap-1">
        <h3 className="m-0 text-[15px] font-semibold">Time estimate</h3>
        <InfoTip
          text={
            "Enter working time. Proportional break time is added when saved." +
            (I.count > 1
              ? "\nChanging the total places it on the due date. Edit days below to plan time separately."
              : "")
          }
        />
      </div>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span className="flex items-center gap-2 min-w-0">
          {people && <Avatar photo={people.assigneePhoto} name={people.assigneeFirst} />}
          {people
            ? people.assigneeFirst + (I.count > 1 ? " · total" : "")
            : I.count > 1
            ? "Total"
            : t.due
              ? formatDate(t.due, datePrefs)
              : "Estimate"}
        </span>
        <input
          autoFocus={true}
          aria-label="Total estimate"
          className="zt-valin w-[110px] h-8 rounded-md border border-[#E5E7EB] px-2 outline-none text-sm"
          placeholder="e.g. 2h 30m"
          value={g}
          onChange={(D) => {
            M(D.target.value);
            F("");
            if (I.count > 1) {
              f({
                [t.due!]: D.target.value,
              });
            }
          }}
        />
      </label>
      <DurationSuggest
        className="mt-2 justify-end"
        value={g}
        onPick={(s) => {
          M(s);
          F("");
          if (I.count > 1) f({ [t.due!]: s });
        }}
      />
      {I.count > 1 && (
        <Fragment>
          <div className="zt-scroll mt-3 max-h-[250px] overflow-y-auto flex flex-col gap-2 border-t border-[#EEF0F3] pt-3">
            {(z as string[]).map((D) => (
              <label className="flex items-center justify-between gap-3 text-sm" key={D}>
                <span>{formatDate(D, datePrefs, { weekday: true })}</span>
                <input
                  aria-label={`Estimate for ${formatDate(D, datePrefs, { weekday: true, year: "always" })}`}
                  className="zt-valin w-[110px] h-8 rounded-md border border-[#E5E7EB] px-2 outline-none text-sm"
                  placeholder="Empty"
                  value={d[D] || ""}
                  onChange={(O) => R(D, O.target.value)}
                />
              </label>
            ))}
          </div>
          {I.count > 31 && (
            <div className="flex justify-between mt-3">
              <button
                type="button"
                className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#374151] cursor-pointer disabled:[color:#C4C9D1] disabled:cursor-default"
                disabled={!m}
                onClick={() => b(m - 31)}
              >
                Previous days
              </button>
              <button
                type="button"
                className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#374151] cursor-pointer disabled:[color:#C4C9D1] disabled:cursor-default"
                disabled={m + 31 >= I.count}
                onClick={() => b(m + 31)}
              >
                Next days
              </button>
            </div>
          )}
        </Fragment>
      )}
      {people && (
        <Fragment>
          <label className={(I.count > 1 ? "mt-3 pt-3 border-t border-[#EEF0F3] " : "mt-2 ") + "flex items-center justify-between gap-3 text-sm"}>
            <span className="flex items-center gap-2 min-w-0">
              <Avatar photo={people.photo} name={people.first} />
              {people.first}
              <span className="text-[12px] text-[#9CA3AF]">manager{I.count > 1 ? " · total" : ""}</span>
            </span>
            <input
              aria-label={`${people.first}'s estimate as manager`}
              className="zt-valin w-[110px] h-8 rounded-md border border-[#E5E7EB] px-2 outline-none text-sm disabled:bg-[#F9FAFB] disabled:text-[#6B7280]"
              placeholder="–"
              value={pm}
              disabled={!people.canEdit}
              onChange={(D) => setPmTotal(D.target.value)}
            />
          </label>
          {people.canEdit && (
            <DurationSuggest className="mt-2 justify-end" value={pm} onPick={(s) => setPmTotal(s)} />
          )}
          {I.count > 1 && (
            <div className="zt-scroll mt-3 max-h-[250px] overflow-y-auto flex flex-col gap-2 border-t border-[#EEF0F3] pt-3">
              {(z as string[]).map((D) => (
                <label className="flex items-center justify-between gap-3 text-sm" key={D}>
                  <span>{formatDate(D, datePrefs, { weekday: true })}</span>
                  <input
                    aria-label={`${people.first}'s estimate as manager for ${formatDate(D, datePrefs, { weekday: true, year: "always" })}`}
                    className="zt-valin w-[110px] h-8 rounded-md border border-[#E5E7EB] px-2 outline-none text-sm disabled:bg-[#F9FAFB] disabled:text-[#6B7280]"
                    placeholder="Empty"
                    value={pmDays[D] || ""}
                    disabled={!people.canEdit}
                    onChange={(O) => setPmDay(D, O.target.value)}
                  />
                </label>
              ))}
            </div>
          )}
          <div className="mt-3 pt-3 border-t border-[#EEF0F3] flex items-center justify-between text-[13px] text-[#6B7280]">
            <span>Total</span>
            <span className="text-[#111827] tabular-nums">
              {(() => {
                const main = parseEstimateInput(g);
                if (main === null || pmMins === null) return "–";
                return formatDuration(main + pmMins) || "0h";
              })()}
            </span>
          </div>
        </Fragment>
      )}
      {k && (
        <p role="alert" className="m-0 mt-2 [font-size:13px] leading-5 [color:#DC2626]">
          {k}
        </p>
      )}
      <div className="flex justify-end gap-2 border-t border-[#EEF0F3] mt-4 pt-3">
        <button
          type="button"
          onClick={T}
          className="zt-btn h-[30px] px-3 rounded-lg border border-[#E5E7EB] bg-white font-sans text-[13px] font-medium text-[#374151] cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="h-[30px] px-4 border-0 rounded-lg bg-[#0070C9] hover:bg-[#005EA8] text-white font-sans text-[13px] font-semibold cursor-pointer"
        >
          Save
        </button>
      </div>
    </form>,
    e.closest("[data-zt-root]") ?? document.body,
  );
}

function Avatar({ photo, name }: { photo: string; name: string }) {
  return photo ? (
    // eslint-disable-next-line @next/next/no-img-element -- a profile photo URL, as in the prototype
    <img src={photo} alt="" className="w-[22px] h-[22px] rounded-full object-cover shrink-0" />
  ) : (
    <span
      aria-hidden="true"
      className="w-[22px] h-[22px] rounded-full bg-[#E5E7EB] text-[#374151] text-[10px] font-semibold flex items-center justify-center shrink-0"
    >
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}
