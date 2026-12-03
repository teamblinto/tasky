// The Timesheet page's values (`v.ts`, prototype P0, TMB:6744-7426): the
// selector's data (lib/selectors/timesheet.ts) plus the handlers. A cell
// saves through the `time.setDay` mutation (my working time on a task and
// day); entries are edited and deleted by their author only (security.md
// SEC-5, differences.md #60), and the Timesheet only shows mine.
import { createId } from "@/lib/ids";
import { selectTimesheet, sanitizeDuration, type TsCell, type TsEntry, type TsEntryDay, type TsPickItem, type TsRow } from "@/lib/selectors/timesheet";
import { durLabel } from "@/lib/selectors/timeViews";
import { entryDurationError, myDayEntries, parseEntryDuration, quarterTime, timeMutation } from "@/lib/timeEntries";
import type { Snapshot } from "@/server/snapshot";
import type { TimeViewMenu, UiState } from "@/ui/shell/viewModel";
import { openWeekPick, setTv, type TimeViewDeps } from "./viewDeps";

type Ev = { stopPropagation?: () => void; preventDefault?: () => void; currentTarget?: unknown };
type KeyEv = { key: string; stopPropagation: () => void; preventDefault: () => void; currentTarget: { value: string; blur: () => void } };
type ElEv = { stopPropagation: () => void; currentTarget: Element };

export type TsCellV = TsCell & {
  keepFocus: (e: { preventDefault: () => void }) => void;
  startEdit: (e?: Ev) => void;
  setDraft: (e: { target: { value: string } }) => void;
  editKey: (e: KeyEv) => void;
  saveEdit: () => void;
  /** The clock inside an editing cell: Log time takes over, with the typed extra time (B2 §1.8). */
  logEd: (e: ElEv) => void;
  /** The clock on a cell: Log time for this task and day. */
  log: (e: ElEv) => void;
};
export type TsRowV = Omit<TsRow, "cells"> & { cells: TsCellV[]; openTask: () => void; remove: ((e?: Ev) => void) | null };
export type TsEntryV = TsEntry & { openTask: () => void; edit: ((e?: Ev) => void) | null; remove: (e?: Ev) => void };
export type TsEntryDayV = Omit<TsEntryDay, "items"> & { items: TsEntryV[] };
export type TsPickItemV = TsPickItem & { pick: () => void };

const stop = (e?: Ev | null) => e?.stopPropagation?.();
const tsMenu = (ui: UiState) => (ui.menu && typeof ui.menu === "object" ? (ui.menu as { type: string }) : null);

/** My working minutes on a task and day, whole minutes (what a cell edits). */
const dayWork = (s: Snapshot, taskId: string, iso: string) => Math.round(myDayEntries(s, taskId, iso).reduce((a, e) => a + (e.workMins ?? e.mins), 0));

function openVals(server: Snapshot, ui: UiState, d: TimeViewDeps) {
  const tv = ui.tv;
  const data = selectTimesheet(server, tv, d.today);
  const weekStart = data.weekStart;
  const me = server.me.id;
  const menu = tsMenu(ui);
  const pick = menu?.type === "tspick" ? (menu as Extract<TimeViewMenu, { type: "tspick" }>) : null;

  const curEdit = () => d.getUi().tv.tsEdit;
  const close = () => setTv(d, { tsEdit: null });
  // Saves first, then closes (a time it can't read is dropped, B2 §1.6).
  const saveEdit = (taskId: string, iso: string) => () => {
    const ed = curEdit();
    if (!ed || ed.k !== taskId || ed.iso !== iso) return;
    if (!entryDurationError(ed.val, true)) {
      const s = d.getServer();
      const workMins = parseEntryDuration(ed.val) || 0;
      if (s.tasks[taskId] && workMins !== dayWork(s, taskId, iso)) d.mutate(timeMutation("time.setDay", { id: createId(), taskId, date: iso, time: quarterTime(new Date()), workMins }));
    }
    close();
  };

  const cellV = (taskId: string, c: TsCell): TsCellV => ({
    ...c,
    keepFocus: (e) => e.preventDefault(),
    startEdit: (e) => {
      stop(e);
      const worked = myDayEntries(d.getServer(), taskId, c.iso).reduce((a, x) => a + (x.workMins ?? x.mins), 0);
      // An empty day starts empty (the hint shows the format), not "0h".
      setTv(d, { tsEdit: { k: taskId, iso: c.iso, val: worked ? durLabel(worked) : "" } }, { menu: null });
    },
    setDraft: (e) => {
      const ed = curEdit();
      if (ed) setTv(d, { tsEdit: { ...ed, val: sanitizeDuration(e.target.value) } });
    },
    editKey: (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        // A time it can't save stays open, with the reason below it.
        if (!entryDurationError(e.currentTarget.value, true)) e.currentTarget.blur();
      } else if (e.key === "Escape") {
        // Cancel, without asking.
        e.preventDefault();
        close();
      }
    },
    saveEdit: saveEdit(taskId, c.iso),
    logEd: (e) => {
      e.stopPropagation();
      const el = e.currentTarget as HTMLElement;
      // Time typed on top of what's logged goes into Log time's time field (it adds an entry).
      const ed = curEdit();
      const add = ed && ed.k === taskId && ed.iso === c.iso && !entryDurationError(ed.val, true) ? (parseEntryDuration(ed.val) || 0) - dayWork(d.getServer(), taskId, c.iso) : 0;
      close();
      d.openLog(taskId, el, c.iso, add > 0 ? durLabel(add) : "");
    },
    log: (e) => {
      e.stopPropagation();
      d.openLog(taskId, e.currentTarget as HTMLElement, c.iso);
    },
  });

  const rows: TsRowV[] = data.rows.map((r) => ({
    ...r,
    cells: r.cells.map((c) => cellV(r.id, c)),
    openTask: () => d.openTask(r.id),
    remove: r.removable
      ? (e) => {
          stop(e);
          const ex = { ...d.getUi().tv.tsExtra };
          ex[weekStart] = (ex[weekStart] ?? []).filter((id) => id !== r.id);
          setTv(d, { tsExtra: ex });
        }
      : null,
  }));

  const entryDays: TsEntryDayV[] = data.entryDays.map((day) => ({
    ...day,
    items: day.items.map((it) => ({
      ...it,
      openTask: () => d.openTask(it.taskId),
      // The time entry editor, on my own entry (openEntry in timeValues.ts).
      edit: (e) => {
        stop(e);
        const entry = d.getServer().time.entries[it.id];
        if (entry) d.editEntry(entry);
      },
      // Your own entry only, for every role (SEC-5); Undo comes from the store's toast.
      remove: (e) => {
        stop(e);
        if (d.getServer().time.entries[it.id]?.who === me) d.mutate(timeMutation("time.delete", { id: it.id }));
      },
    })),
  }));

  const pickItems: TsPickItemV[] = data.pickItems.map((it) => ({
    ...it,
    pick: () => {
      const ex = { ...d.getUi().tv.tsExtra };
      ex[weekStart] = [...(ex[weekStart] ?? []), it.id];
      setTv(d, { tsExtra: ex }, { menu: null });
    },
  }));

  return {
    ...data,
    show: true as const,
    rows,
    entryDays,
    pickItems,
    prev: () => setTv(d, { tsWeek: (d.getUi().tv.tsWeek || 0) - 1 }, { menu: null }),
    next: () => setTv(d, { tsWeek: (d.getUi().tv.tsWeek || 0) + 1 }, { menu: null }),
    thisWeek: () => setTv(d, { tsWeek: 0 }, { menu: null }),
    wkOpen: menu?.type === "tswk",
    wkBtnBg: menu?.type === "tswk" ? "#F1F3F5" : "transparent",
    openWeekPick: (e: ElEv) => openWeekPick(d, "tsWeek", e),
    toggleWeekends: () => setTv(d, { tsHideWk: !d.getUi().tv.tsHideWk }),
    setView: (view: "grid" | "entries") => setTv(d, { tsView: view }),
    /** Clicks inside a popover or an editing cell stay there. */
    stop: (e: { stopPropagation: () => void }) => e.stopPropagation(),
    // "Add task" (openPicker, TMB:7301-7329): below the button, or upward (by its bottom edge) when the screen ends first.
    openPicker: (e: ElEv) => {
      e.stopPropagation();
      if (tsMenu(d.getUi())?.type === "tspick") {
        d.setUi({ menu: null });
        return;
      }
      const el = e.currentTarget;
      const root = el.closest("[data-zt-root]");
      const r = el.getBoundingClientRect();
      const o = root ? root.getBoundingClientRect() : { left: 0, top: 0, bottom: window.innerHeight || 900 };
      const vh = window.innerHeight || 900;
      const up = r.bottom + 4 + 380 > vh - 10 && r.top > vh - r.bottom;
      const left = Math.min(r.left - o.left, (window.innerWidth || 1440) - 328);
      const maxH = Math.min(380, Math.max(160, (up ? r.top : vh - r.bottom) - 14));
      setTv(d, { tsPickQ: "" }, { menu: up ? { type: "tspick", left, bottom: o.bottom - r.top + 4, maxH } : { type: "tspick", left, top: r.bottom - o.top + 4, maxH } });
    },
    pickOpen: !!pick,
    pickLeft: pick ? pick.left + "px" : "0px",
    pickTop: pick && pick.top != null ? pick.top + "px" : "auto",
    pickBottom: pick && pick.bottom != null ? pick.bottom + "px" : "auto",
    pickMaxH: pick && pick.maxH ? pick.maxH + "px" : "380px",
    setPickQuery: (e: { target: { value: string } }) => setTv(d, { tsPickQ: e.target.value }),
  };
}

export type TimesheetVals = { show: false } | ReturnType<typeof openVals>;

/** The Timesheet's values; shown on the Timesheet page only. */
export function timesheetValues(server: Snapshot, ui: UiState, deps: TimeViewDeps): TimesheetVals {
  if (ui.page !== "timesheet") return { show: false };
  return openVals(server, ui, deps);
}
