// The Workload page's values (`v.wl`, prototype K0 TMB:7517-7752): the
// selector's data (lib/selectors/workload.ts) plus the handlers: week
// navigation, the week picker, the two switches and opening a row's task.
import type { KeyboardEvent, MouseEvent } from "react";
import type { Snapshot } from "@/server/snapshot";
import { selectWorkload, type WorkloadData, type WorkloadRow } from "@/lib/selectors/workload";
import type { UiState } from "@/ui/shell/viewModel";
import { openWeekPick, setTv, type TimeViewDeps } from "./viewDeps";

export type WorkloadRowV = WorkloadRow & { open: () => void; key: (e: KeyboardEvent<HTMLElement>) => void };

export type WorkloadVals =
  | { show: false }
  | (Omit<WorkloadData, "rows"> & {
      rows: WorkloadRowV[];
      prev: () => void;
      next: () => void;
      thisWeek: () => void;
      openWeekPick: (e: MouseEvent<HTMLElement>) => void;
      toggleWeekends: () => void;
      toggleDone: () => void;
    });

export function workloadValues(server: Snapshot, ui: UiState, deps: TimeViewDeps): WorkloadVals {
  if (ui.page !== "workload") return { show: false };
  const data = selectWorkload(server, ui.tv, deps.today, ui.menu);
  const week = (n: number) => setTv(deps, { wlWeek: n }, { menu: null });
  return {
    ...data,
    rows: data.rows.map((r) => ({
      ...r,
      open: () => deps.openTask(r.id),
      // Enter / Space on the row itself (not a control inside it).
      key: (e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          deps.openTask(r.id);
        }
      },
    })),
    prev: () => week((deps.getUi().tv.wlWeek || 0) - 1),
    next: () => week((deps.getUi().tv.wlWeek || 0) + 1),
    thisWeek: () => week(0),
    openWeekPick: (e) => openWeekPick(deps, "wlWeek", e),
    toggleWeekends: () => setTv(deps, { wlHideWk: deps.getUi().tv.wlHideWk === false }),
    toggleDone: () => setTv(deps, { wlShowDone: deps.getUi().tv.wlShowDone === false }),
  };
}
