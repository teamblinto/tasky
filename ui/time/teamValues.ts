// The Team page's values (`v.tp`, prototype `kl` TMB:8003-8677, and the
// Time report's `reportArgs` handlers TMB:2664-2713): the selector's data
// (lib/selectors/team.ts) plus the handlers. Owners and managers only.
// Picking a team sets ui.teamId (the /team/{id} URL follows it in the shell).
// The report's Project and Person menus keep their open state in
// TimeReport's Dropdown (local component state, as the prototype).
import type { MouseEvent } from "react";
import type { Snapshot } from "@/server/snapshot";
import { canSeeTeam, selectTeam, type TeamCmp, type TeamDetailData, type TeamGridRow, type TeamListData } from "@/lib/selectors/team";
import type { ReportData, ReportRow, Seg } from "@/lib/selectors/timeReport";
import type { ReportPrefs } from "@/lib/selectors/timeViews";
import type { UiState } from "@/ui/shell/viewModel";
import { openWeekPick, setTv, type TimeViewDeps } from "./viewDeps";

type Ev = { stopPropagation?: () => void } | null | undefined;
type Fn = (e?: Ev) => void;
type WithPick<T> = T & { pick: Fn };

export type ReportVals = Omit<ReportData, "rows" | "modes" | "groups" | "bills" | "projectSpaces" | "personOptions"> & {
  rows: (Omit<ReportRow, "tasks"> & { toggle: Fn; tasks: (ReportRow["tasks"][number] & { open: Fn })[] })[];
  modes: WithPick<Seg<"week" | "month">>[];
  groups: WithPick<Seg<"person" | "project">>[];
  bills: WithPick<Seg<"all" | "bill" | "non">>[];
  projectSpaces: { name: string; projects: WithPick<ReportData["projectSpaces"][number]["projects"][number]>[] }[];
  personOptions: WithPick<ReportData["personOptions"][number]>[];
  pickAllProjects: Fn;
  prev: Fn;
  next: Fn;
  reset: Fn;
};

export type TeamListVals = Omit<TeamListData, "teams"> & { teams: (TeamListData["teams"][number] & { open: Fn })[] };
export type TeamDetailVals = Omit<TeamDetailData, "tabs" | "prio" | "rows" | "cmp" | "report"> & {
  tabs: WithPick<TeamDetailData["tabs"][number]>[];
  prio: (Omit<TeamDetailData["prio"][number], "items"> & { items: (TeamDetailData["prio"][number]["items"][number] & { open: Fn })[] })[];
  rows: (Omit<TeamGridRow, "tasks"> & { toggle: Fn; tasks: (TeamGridRow["tasks"][number] & { open: Fn })[] })[];
  cmp: (Omit<TeamCmp, "rows"> & { rows: (Omit<TeamCmp["rows"][number], "tasks"> & { open: Fn; tasks: (TeamCmp["rows"][number]["tasks"][number] & { open: Fn })[] })[] }) | null;
  report: ReportVals | null;
  back: Fn;
  prev: Fn;
  next: Fn;
  thisWeek: Fn;
  openWeekPick: (e: MouseEvent<HTMLElement>) => void;
  toggleWeekends: Fn;
};
export type TeamVals = { show: false } | TeamListVals | TeamDetailVals;

const stop = (e?: Ev) => e?.stopPropagation?.();

export function teamValues(server: Snapshot, ui: UiState, deps: TimeViewDeps): TeamVals {
  if (ui.page !== "team" || !canSeeTeam(server.membership.role)) return { show: false };
  const data = selectTeam(server, ui.tv, ui.teamId, deps.today, ui.menu);
  const tv = () => deps.getUi().tv;
  const open = (id: string) => () => deps.openTask(id);
  if (data.isList) {
    return {
      ...data,
      teams: data.teams.map((t) => ({
        ...t,
        open: (e?: Ev) => {
          stop(e);
          deps.setUi({ teamId: t.id, menu: null });
        },
      })),
    };
  }
  const flip = (key: "tpOpen" | "tpCmpOpen", k: string) => {
    const next = { ...tv()[key], [k]: !tv()[key][k] };
    setTv(deps, key === "tpOpen" ? { tpOpen: next } : { tpCmpOpen: next }, key === "tpCmpOpen" ? { menu: null } : {});
  };
  const week = (n: number) => setTv(deps, { tpWeek: n }, { menu: null });
  return {
    ...data,
    back: (e) => {
      stop(e);
      deps.setUi({ teamId: null, menu: null });
    },
    // The report opens on the current week / month.
    tabs: data.tabs.map((t) => ({ ...t, pick: () => setTv(deps, { tpTab: t.id, ...(t.id === "report" && !t.on ? { trOff: 0 } : {}) }, { menu: null }) })),
    prio: data.prio.map((p) => ({ ...p, items: p.items.map((i) => ({ ...i, open: open(i.id) })) })),
    rows: data.rows.map((r) => ({
      ...r,
      toggle: (e?: Ev) => {
        stop(e);
        flip("tpOpen", r.key);
      },
      tasks: r.tasks.map((k) => ({ ...k, open: open(k.id) })),
    })),
    cmp: data.cmp && {
      ...data.cmp,
      rows: data.cmp.rows.map((r) => ({
        ...r,
        // Clicking a person shows / hides their tasks underneath.
        open: (e?: Ev) => {
          stop(e);
          flip("tpCmpOpen", r.key);
        },
        tasks: r.tasks.map((k) => ({ ...k, open: open(k.id) })),
      })),
    },
    report: data.report && reportValues(data.report, deps),
    prev: () => week((tv().tpWeek || 0) - 1),
    next: () => week((tv().tpWeek || 0) + 1),
    thisWeek: () => week(0),
    openWeekPick: (e) => openWeekPick(deps, "tpWeek", e),
    toggleWeekends: () => setTv(deps, { tpHideWk: tv().tpHideWk === false }),
  };
}

/** The Time report's handlers (`reportArgs`): preferences, the period and expanded rows; each closes the app menu. */
function reportValues(r: ReportData, deps: TimeViewDeps): ReportVals {
  const tv = () => deps.getUi().tv;
  // A mode change goes back to the current week / month.
  const setPrefs = (patch: ReportPrefs, resetOffset = false) => setTv(deps, { trPrefs: { ...tv().trPrefs, ...patch }, ...(resetOffset ? { trOff: 0 } : {}) }, { menu: null });
  const setOffset = (v: number) => setTv(deps, { trOff: v }, { menu: null });
  const segs = <K extends string>(list: Seg<K>[], pick: (id: K) => void) => list.map((o) => ({ ...o, pick: () => !o.on && pick(o.id) }));
  return {
    ...r,
    prev: () => setOffset(r.offset - 1),
    next: () => setOffset(r.offset + 1),
    reset: () => setOffset(0),
    modes: segs(r.modes, (id) => setPrefs({ mode: id }, true)),
    groups: segs(r.groups, (id) => setPrefs({ group: id })),
    bills: segs(r.bills, (id) => setPrefs({ bill: id })),
    projectSpaces: r.projectSpaces.map((s) => ({ ...s, projects: s.projects.map((x) => ({ ...x, pick: () => setPrefs({ project: x.id }) })) })),
    pickAllProjects: () => setPrefs({ project: null }),
    personOptions: r.personOptions.map((o) => ({ ...o, pick: () => setPrefs({ person: o.key || null }) })),
    rows: r.rows.map((row) => ({
      ...row,
      toggle: (e?: Ev) => {
        stop(e);
        setTv(deps, { trOpen: { ...tv().trOpen, [row.key]: !row.expanded } }, { menu: null });
      },
      tasks: row.tasks.map((k) => ({ ...k, open: () => deps.openTask(k.id) })),
    })),
  };
}
