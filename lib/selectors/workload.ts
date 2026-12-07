// The Workload page's data (feature-inventory B2 §2; prototype view model
// `wl` = K0, TMB:7517-7752): my planned work for one week, each task's
// estimate placed on its planned days (estimateByDay), the tasks I manage
// counted with my own manager estimate. Field names mirror the prototype's so
// selector parity compares the same keys; ui/time/workloadValues.ts adds the
// handlers. Pure.
import { formatDate, formatDateRange } from "../dateFormat.ts";
import { estimateByDay, parseDurationMinutes, type EstimateFields } from "../estimates.ts";
import { personalOf } from "../settings.ts";
import type { Task } from "../tasks.ts";
import type { Snapshot } from "../../server/snapshot.ts";
import { PRIORITY_COLORS } from "../../ui/palette.ts";
import { taskContext } from "./tasks.ts";
import { addDays, capacityOf, capBar, capTip, durLabel, projectPath, weekdayOf, weekOf, type TimeViewsUi } from "./timeViews.ts";

export type WorkloadDay = {
  label: string;
  /** On leave that day (the total reads "Leave" when nothing is planned). */
  leave: boolean;
  today: boolean;
  labelFg: string;
  labelWeight: number;
  total: string;
  totalFg: string;
  capText: string;
  capTip: string;
  okW: string;
  overW: string;
  topBorder: string;
  colBg: string;
};

export type WorkloadCell = { label: string; fg: string; weight: number; colBg: string };

export type WorkloadRow = {
  id: string;
  name: string;
  priority: string;
  prioColor: string | undefined;
  statusLabel: string;
  statusColor: string;
  statusFill: string;
  project: string;
  est: string;
  estColor: string;
  cells: WorkloadCell[];
};

export type WorkloadData = {
  show: true;
  rangeLabel: string;
  notThisWeek: boolean;
  assigned: string;
  okW: string;
  overW: string;
  hasNoEst: boolean;
  noEstText: string;
  cols: string;
  minW: string;
  hideWkStr: "true" | "false";
  swBg: string;
  swJustify: string;
  wkBtnBg: string;
  hideDoneStr: "true" | "false";
  doneBg: string;
  doneJustify: string;
  emptyTitle: string;
  emptyText: string;
  days: WorkloadDay[];
  rows: WorkloadRow[];
  empty: boolean;
  weekCap: string;
  weekCapTip: string;
  dayCap: string;
};

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A manager's estimate: the snapshot's time slice, else the task row's. */
export const pmEstimateOf = (s: Pick<Snapshot, "time">, t: Task) => s.time?.pmEstimates?.[t.id] || t.pmEstimate || "";

/** `wlManaged` (TMB:7550-7552): someone else's task I manage, with my estimate above 0. */
export function wlManaged(s: Pick<Snapshot, "time">, me: string, t: Task | undefined): boolean {
  return !!t && (t.assignee || me) !== me && t.pm === me && parseDurationMinutes(pmEstimateOf(s, t)) > 0;
}

/** `WL` (TMB:7553-7563): the estimate the week counts. A managed task's is my manager estimate, on the days I gave it (else its due date). */
export function wlEstimate(s: Pick<Snapshot, "time">, me: string, t: Task): EstimateFields & { start?: string; due?: string } {
  const e = (t.estimate ?? {}) as EstimateFields;
  if (wlManaged(s, me, t)) return { estimate: pmEstimateOf(s, t), ...(t.pmEstimateDays ? { estimateDays: t.pmEstimateDays } : {}), start: t.start, due: t.due };
  return { ...e, start: t.start, due: t.due };
}

/** The Workload page (`menu`: the open app menu, for the week button's pressed background). */
export function selectWorkload(s: Snapshot, tv: TimeViewsUi, today: string, menu?: unknown): WorkloadData {
  const me = s.me.id;
  const prefs = personalOf(s.membership.profile);
  const cap = capacityOf(s, me);
  const week = weekOf(today, tv.wlWeek);
  const weekCap = cap.capIn(week.days);
  const { start: po, end: endDay } = week;
  const showDone = tv.wlShowDone !== false;
  const hideWk = tv.wlHideWk !== false;
  // "Hide weekends" hides the schedule's days off; totals still count all 7 days.
  const cols = hideWk ? cap.workCols : [0, 1, 2, 3, 4, 5, 6];

  const mine = (t: Task) => (t.assignee || me) === me;
  const ids = Object.keys(s.tasks).filter((id) => {
    const t = s.tasks[id];
    return (mine(t) || wlManaged(s, me, t)) && !!t.due;
  });
  const inWeek = ids.filter((id) => {
    const e = wlEstimate(s, me, s.tasks[id]);
    const t = s.tasks[id];
    return Object.keys(estimateByDay(e)).some((d) => d >= po && d <= endDay) || (!parseDurationMinutes(e.estimate) && t.due >= po && t.due <= endDay);
  });
  const sorted = inWeek.slice().sort((a, b) => {
    const x = s.tasks[a];
    const y = s.tasks[b];
    return x.due < y.due ? -1 : x.due > y.due ? 1 : x.name.localeCompare(y.name);
  });

  const c = taskContext(s, today);
  const statuses = c.statusList();
  const statusById = Object.fromEntries(statuses.map((x) => [x.id, x]));
  const circles = c.circles(statuses);

  const dayTotals = [0, 0, 0, 0, 0, 0, 0];
  const allRows = sorted.map((id): WorkloadRow => {
    const t = s.tasks[id];
    const byDay = estimateByDay(wlEstimate(s, me, t));
    const h = week.days.map((d) => byDay[d] || 0);
    h.forEach((m, j) => (dayTotals[j] += m));
    const sum = h.reduce((a, b) => a + b, 0);
    const circle = circles[t.status] ?? circles.todo;
    return {
      id,
      name: t.name + (wlManaged(s, me, t) ? " (you manage)" : ""),
      priority: t.priority,
      prioColor: PRIORITY_COLORS[t.priority as keyof typeof PRIORITY_COLORS],
      statusLabel: statusById[t.status]?.label ?? "",
      statusColor: circle[0],
      statusFill: circle[1],
      project: projectPath(s, t.projectId),
      est: sum ? durLabel(sum) : "—",
      estColor: sum ? "#111827" : "#B8BEC6",
      cells: cols.map((j) => {
        const m = h[j];
        return {
          label: m > 0 ? durLabel(m) : "—",
          fg: m > 0 ? "#111827" : "#B8BEC6",
          weight: m > 0 ? 600 : 400,
          colBg: cap.offDay(week.days[j]) || cap.leave(week.days[j]) ? "#F3F4F6" : "#FAFAFB",
        };
      }),
    };
  });
  const planned = dayTotals.reduce((a, b) => a + b, 0);
  const bar = capBar(planned, weekCap);
  // Hide completed drops the rows only: the totals above still count them.
  const rows = allRows.filter((_, i) => showDone || s.tasks[sorted[i]].status !== "done");
  const noEst = sorted.filter((id) => !parseDurationMinutes(wlEstimate(s, me, s.tasks[id]).estimate)).length;
  const m = menu as { type?: string; key?: string } | null | undefined;

  return {
    show: true,
    rangeLabel: formatDateRange(po, endDay, prefs, { today }),
    notThisWeek: !!tv.wlWeek,
    assigned: durLabel(planned),
    okW: bar[0],
    overW: bar[1],
    hasNoEst: noEst > 0,
    noEstText: noEst + (noEst === 1 ? " task has" : " tasks have") + " no estimate",
    cols: `minmax(180px, 1fr) repeat(${cols.length}, minmax(84px, ${hideWk ? "120px" : "100px"})) 112px`,
    minW: `${180 + cols.length * 84 + 112}px`,
    hideWkStr: hideWk ? "true" : "false",
    swBg: hideWk ? "#0091FF" : "#D1D5DB",
    swJustify: hideWk ? "flex-end" : "flex-start",
    wkBtnBg: m && m.type === "tswk" && m.key === "wlWeek" ? "#F1F3F5" : "transparent",
    hideDoneStr: showDone ? "false" : "true",
    doneBg: showDone ? "#D1D5DB" : "#0091FF",
    doneJustify: showDone ? "flex-start" : "flex-end",
    emptyTitle: allRows.length ? "No open tasks this week" : "Nothing planned this week",
    emptyText: allRows.length ? "Completed tasks are hidden. Turn off Hide completed to see them." : "You have no tasks due in this week.",
    days: cols.map((j): WorkloadDay => {
      const total = dayTotals[j];
      const iso = addDays(po, j);
      const isToday = iso === today;
      const off = cap.offDay(iso);
      const leave = cap.leave(iso);
      const dayCap = cap.dayCap(iso);
      // Work planned on a leave day is all over (a day off in the schedule shows it as a full ok bar).
      const b = leave && total ? ["0%", "100%"] : capBar(total, dayCap);
      return {
        label: DAY_NAMES[j] + ", " + formatDate(iso, prefs, { today, year: "never" }),
        leave,
        today: isToday,
        labelFg: isToday ? "#0060AD" : "#6B7280",
        labelWeight: isToday ? 600 : 400,
        // On leave: "Leave", or the work planned anyway (over) with "Leave" under it.
        total: leave && !total ? "Leave" : durLabel(total),
        totalFg: leave && !total ? "#6B7280" : !off && total > dayCap ? "#B91C1C" : "#111827",
        capText: leave ? (total ? "Leave" : "") : off ? "" : " / " + durLabel(dayCap),
        capTip: off || leave ? "" : capTip(dayCap, dayCap - cap.workMins(weekdayOf(iso))),
        okW: b[0],
        overW: b[1],
        topBorder: isToday ? "#0091FF" : "transparent",
        colBg: off || leave ? "#F7F8F9" : "#FFFFFF",
      };
    }),
    rows,
    empty: !rows.length,
    weekCap: durLabel(weekCap),
    weekCapTip: capTip(weekCap, weekCap - cap.workIn(week.days)),
    dayCap: durLabel(cap.dayMins),
  };
}
