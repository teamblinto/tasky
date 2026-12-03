// The week picker's values (`v.wp`, prototype A4 TMB:7427-7516): the
// selector's data (lib/selectors/workWeek.ts) plus Today, the month arrows,
// picking a week (sets the page's offset and closes) and closing.
import type { Snapshot } from "@/server/snapshot";
import { shiftMonth } from "@/lib/dates";
import type { TimeViewsUi } from "@/lib/selectors/timeViews";
import { selectWorkWeek, type WorkWeekData, type WorkWeekRow } from "@/lib/selectors/workWeek";
import type { UiState } from "@/ui/shell/viewModel";
import { setTv, type TimeViewDeps } from "./viewDeps";

type Ev = { stopPropagation: () => void };

export type WorkWeekVals =
  | { wkOpen: false }
  | (Omit<Extract<WorkWeekData, { wkOpen: true }>, "calWeeks"> & {
      calWeeks: (WorkWeekRow & { pick: () => void })[];
      calToday: (e: Ev) => void;
      calPrev: (e: Ev) => void;
      calNext: (e: Ev) => void;
      close: () => void;
    });

// `server` is unused today: kept so every time view's values share one call shape.
export function workWeekValues(_server: Snapshot, ui: UiState, deps: TimeViewDeps): WorkWeekVals {
  const data = selectWorkWeek(ui.tv, ui.menu, deps.today, deps.prefs);
  if (!data.wkOpen) return { wkOpen: false };
  const set = (offset: number) => {
    const patch: Partial<TimeViewsUi> = {};
    patch[data.key] = offset;
    setTv(deps, patch, { menu: null });
  };
  const month = (n: number) => (e: Ev) => {
    e.stopPropagation();
    setTv(deps, { tsCalView: shiftMonth(data.calView, n) });
  };
  return {
    ...data,
    calWeeks: data.calWeeks.map((w) => ({ ...w, pick: () => set(w.offset) })),
    calToday: (e) => {
      e.stopPropagation();
      set(0);
    },
    calPrev: month(-1),
    calNext: month(1),
    close: () => deps.setUi({ menu: null }),
  };
}
