// What the time views' values (Timesheet, Workload, Team, the week picker)
// are given by WorkspaceApp: the store, the task opener, Log time's opener
// (ui/time/timeValues.ts openLog) and the person's date format.
import type { DateFormatPrefs } from "@/lib/dateFormat";
import type { TimeViewsUi } from "@/lib/selectors/timeViews";
import type { TimeEntry } from "@/lib/timeEntries";
import type { Mutation } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";

export type TimeViewDeps = {
  getServer: () => Snapshot;
  getUi: () => UiState;
  setUi: (patch: Partial<UiState>) => void;
  mutate: (m: Mutation<Snapshot>) => unknown;
  /** Opens task detail (the prototype's `ro`: detailId set, menus closed). */
  openTask: (id: string) => void;
  /** Log time for a task at `el`; `date`: a Timesheet cell's day; `draft`: the time field's text (B2 §1.8). */
  openLog: (taskId: string, el: HTMLElement | null, date?: string, draft?: string) => void;
  /** The time entry editor on one of my entries (timeValues.ts openEntry: a dirty editor open asks first). */
  editEntry: (entry: TimeEntry) => void;
  prefs: DateFormatPrefs;
  today: string;
};

/** Merges into the time views' UI state (and `rest` into the UI state). */
export const setTv = (d: Pick<TimeViewDeps, "getUi" | "setUi">, patch: Partial<TimeViewsUi>, rest: Partial<UiState> = {}) => d.setUi({ ...rest, tv: { ...d.getUi().tv, ...patch } });

/**
 * The week-range button (`openWeekPick`, TMB:7359-7382, 7684-7707,
 * 8623-8646): opens the week picker below it for the page's offset `key`,
 * or closes it when it is open; the picker's month starts at the week's.
 */
export function openWeekPick(d: Pick<TimeViewDeps, "getUi" | "setUi">, key: "tsWeek" | "wlWeek" | "tpWeek", e: { stopPropagation: () => void; currentTarget: Element }) {
  e.stopPropagation();
  const menu = d.getUi().menu;
  if (menu && typeof menu === "object" && menu.type === "tswk") {
    d.setUi({ menu: null });
    return;
  }
  const el = e.currentTarget;
  const root = el.closest("[data-zt-root]");
  const r = el.getBoundingClientRect();
  const o = root ? root.getBoundingClientRect() : { left: 0, top: 0 };
  setTv(d, { tsCalView: null }, { menu: { type: "tswk", key, left: r.left - o.left, top: r.bottom - o.top + 6 } });
}
