// The Time report (Team → Report; feature-inventory B2 §4): time logged, and
// with "All" also estimated, over a week or a month, per person or per
// project, each row's tasks underneath. A port of the prototype's
// model/timeReport.js (reportPeriod, buildTimeReport) over the client's
// snapshot. Pure data: ui/time/teamValues.ts adds the handlers.
// Differences: projects are keyed by id (trPrefs.project holds a project id,
// the prototype a name); every task in the snapshot is one the viewer can
// see, so there's no canSeeTask; the week label always comes from fmtRange.
import { estimateByDay, type EstimateFields } from "../estimates.ts";
import type { Task } from "../tasks.ts";
import type { TimeEntry } from "../timeEntries.ts";
import { addDays, durLabel as D, mondayOf, type ReportPrefs } from "./timeViews.ts";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** First and last day (ISO) of the week / month `offset` steps from today, and its label. */
export function reportPeriod(mode: "week" | "month", offset: number, today: string, fmtRange: (from: string, to: string) => string) {
  const t = new Date(`${today}T00:00:00Z`);
  if (mode === "month") {
    const first = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + offset, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10), label: MONTHS[first.getUTCMonth()] + " " + first.getUTCFullYear() };
  }
  const monday = addDays(mondayOf(today), offset * 7);
  const sunday = addDays(monday, 6);
  return { from: monday, to: sunday, label: fmtRange(monday, sunday) };
}

export type Seg<K extends string> = { id: K; label: string; on: boolean; onStr: "true" | "false"; bg: string; shadow: string; fg: string; weight: number };
function seg<K extends string>(list: [K, string][], cur: K): Seg<K>[] {
  return list.map(([id, label]) => {
    const on = cur === id;
    return { id, label, on, onStr: on ? "true" : "false", bg: on ? "#FFFFFF" : "transparent", shadow: on ? "0 1px 2px rgba(17, 24, 39, 0.08)" : "none", fg: on ? "#111827" : "#6B7280", weight: on ? 600 : 500 };
  });
}

/** A counted person (the team's people). */
export type ReportPerson = { key: string; name: string; title: string; ini: string; avBg: string; avFg: string };

export type ReportInput = {
  tasks: Record<string, Task>;
  /** Every time entry on those tasks. */
  entries: TimeEntry[];
  /** The viewer: an unassigned task counts as theirs. */
  me: string;
  today: string;
  prefs: ReportPrefs | undefined;
  /** Weeks / months away from the current one. */
  offset: number;
  people: ReportPerson[];
  /** The projects the viewer can see, by space, in sidebar order. */
  spaces: { name: string; projects: { id: string; name: string }[] }[];
  /** Expanded rows. */
  open: Record<string, boolean>;
  defaultOpen?: boolean;
  /** (fromIso, toIso) → the week's label in the viewer's format. */
  fmtRange: (from: string, to: string) => string;
};

type Group = { key: string; lg: number; bl: number; est: number; tasks: Record<string, { id: string; lg: number; bl: number; est: number; who: Set<string> }> };

export function buildTimeReport(o: ReportInput) {
  const p = o.prefs || {};
  const mode = p.mode === "month" ? "month" : "week";
  const group = p.group === "project" ? "project" : "person";
  const bill = p.bill === "bill" || p.bill === "non" ? p.bill : "all";
  const peopleKeys = o.people.map((x) => x.key);
  const person = p.person && peopleKeys.includes(p.person) ? p.person : null;
  const projects = new Map(o.spaces.flatMap((s) => s.projects.map((x) => [x.id, { name: x.name, space: s.name }] as const)));
  const project = p.project && projects.has(p.project) ? p.project : null;
  const withEst = bill === "all";
  const offset = o.offset || 0;
  const per = reportPeriod(mode, offset, o.today, o.fmtRange);

  const counted = (who: string) => (person ? who === person : peopleKeys.includes(who));
  const groups: Record<string, Group> = {};
  const groupOf = (key: string) => (groups[key] ??= { key, lg: 0, bl: 0, est: 0, tasks: {} });
  const taskIn = (g: Group, id: string) => (g.tasks[id] ??= { id, lg: 0, bl: 0, est: 0, who: new Set() });
  const tot = { lg: 0, bl: 0, est: 0 };
  const logsOf = new Map<string, TimeEntry[]>();
  for (const e of o.entries) logsOf.set(e.taskId, [...(logsOf.get(e.taskId) ?? []), e]);

  for (const id of Object.keys(o.tasks)) {
    const t = o.tasks[id];
    if (!t || !t.name || (project && t.projectId !== project)) continue;
    const projKey = t.projectId || "";
    for (const l of logsOf.get(id) ?? []) {
      const who = l.who || o.me;
      if (!l.date || l.date < per.from || l.date > per.to || !counted(who)) continue;
      const isBill = l.billable === true;
      if ((bill === "bill" && !isBill) || (bill === "non" && isBill)) continue;
      const m = l.mins || 0;
      const g = groupOf(group === "person" ? who : projKey);
      const k = taskIn(g, id);
      g.lg += m;
      k.lg += m;
      tot.lg += m;
      if (isBill) {
        g.bl += m;
        k.bl += m;
        tot.bl += m;
      }
      k.who.add(who);
    }
    if (withEst) {
      const who = t.assignee || o.me;
      if (t.due && counted(who)) {
        let e = 0;
        for (const [d, mins] of Object.entries(estimateByDay({ ...(t.estimate as EstimateFields), start: t.start, due: t.due }))) if (d >= per.from && d <= per.to) e += mins || 0;
        if (e) {
          const g = groupOf(group === "person" ? who : projKey);
          g.est += e;
          taskIn(g, id).est += e;
          tot.est += e;
        }
      }
    }
  }

  const projName = (id: string) => projects.get(id)?.name ?? "";
  const projLabel = (id: string) => {
    const x = projects.get(id);
    return x ? (x.space ? x.space + " / " : "") + x.name : "No project";
  };
  const nameOf = (key: string) => o.people.find((x) => x.key === key)?.name || "Someone";
  const est = (lg: number, e: number) => ({
    label: e ? D(e) : "—",
    fg: !e ? "#C4C9D0" : lg > e ? "#B91C1C" : "#111827",
    tip: e ? "Logged " + D(lg) + " of " + D(e) + " estimated" + (lg > e ? " · " + D(lg - e) + " over" : "") : "Nothing estimated in this period",
  });
  const max = Math.max(1, ...Object.values(groups).map((g) => g.lg));
  const bar = (lg: number, bl: number) => ({ billW: (bl / max) * 100 + "%", nonW: ((lg - bl) / max) * 100 + "%", tip: D(bl) + " billable · " + D(lg - bl) + " non-billable" });

  // By person: everyone in the team (no time logged shows "0h"); by project:
  // only projects with time logged or estimated (ties by the project's name, the prototype's key).
  const keys =
    group === "person" ? (person ? [person] : peopleKeys) : Object.keys(groups).sort((a, b) => groups[b].lg - groups[a].lg || projName(a).localeCompare(projName(b)));
  const rows = keys.map((key) => {
    const g = groups[key] || { key, lg: 0, bl: 0, est: 0, tasks: {} };
    const pp = o.people.find((x) => x.key === key);
    const tasks = Object.values(g.tasks)
      .sort((a, b) => b.lg - a.lg || b.est - a.est)
      .map((k) => {
        const t = o.tasks[k.id];
        return {
          id: k.id,
          name: t.name,
          sub: group === "person" ? projLabel(t.projectId) : [...k.who].map(nameOf).join(", ") || "Not logged yet",
          logged: k.lg ? D(k.lg) : "—",
          loggedFg: k.lg ? "#111827" : "#C4C9D0",
          billable: k.bl ? D(k.bl) : "—",
          billFg: k.bl ? "#4B5563" : "#C4C9D0",
          non: k.lg - k.bl ? D(k.lg - k.bl) : "—",
          nonFg: k.lg - k.bl ? "#4B5563" : "#C4C9D0",
          est: est(k.lg, k.est),
        };
      });
    const flag = o.open[key];
    const isOpen = (flag === undefined ? !!o.defaultOpen : !!flag) && tasks.length > 0;
    return {
      key,
      isPerson: group === "person",
      name: group === "person" ? pp?.name || "Someone" : projLabel(key),
      title: group === "person" ? pp?.title || "" : tasks.length + (tasks.length === 1 ? " task" : " tasks"),
      ini: pp?.ini,
      avBg: pp?.avBg,
      avFg: pp?.avFg,
      logged: D(g.lg),
      loggedFg: g.lg ? "#111827" : "#9CA3AF",
      billable: D(g.bl),
      non: D(g.lg - g.bl),
      est: est(g.lg, g.est),
      bar: bar(g.lg, g.bl),
      tasks,
      hasTasks: tasks.length > 0,
      expanded: isOpen,
      expandedStr: isOpen ? ("true" as const) : ("false" as const),
      chev: isOpen ? "rotate(90deg)" : "rotate(0deg)",
    };
  });

  const unit = mode === "month" ? "month" : "week";
  const pct = tot.lg ? Math.round((tot.bl / tot.lg) * 100) + "% of logged" : "";
  return {
    mode,
    isWeek: mode === "week",
    isMonth: mode === "month",
    label: per.label,
    from: per.from,
    to: per.to,
    offset,
    notCurrent: offset !== 0,
    resetLabel: mode === "month" ? "This month" : "This week",
    prevLabel: "Previous " + unit,
    nextLabel: "Next " + unit,
    modes: seg<"week" | "month">([["week", "Week"], ["month", "Month"]], mode),
    groups: seg<"person" | "project">([["person", "Person"], ["project", "Project"]], group),
    bills: seg<"all" | "bill" | "non">([["all", "All"], ["bill", "Billable"], ["non", "Non-billable"]], bill),
    project,
    projectLabel: project ? projName(project) : "All projects",
    projectSpaces: o.spaces
      .map((s) => ({
        name: s.name,
        projects: s.projects.map((x) => ({ id: x.id, name: x.name, checked: project === x.id, checkedStr: project === x.id ? ("true" as const) : ("false" as const), rowBg: project === x.id ? "#F0F7FF" : "transparent" })),
      }))
      .filter((s) => s.projects.length),
    person,
    personLabel: person ? nameOf(person) : "Everyone",
    personOptions: ([{ key: "", name: "Everyone", checked: !person }] as { key: string; name: string; ini?: string; avBg?: string; avFg?: string; checked: boolean }[]).concat(
      o.people.map((x) => ({ key: x.key, name: x.name, ini: x.ini, avBg: x.avBg, avFg: x.avFg, checked: person === x.key })),
    ),
    withEst,
    firstHead: group === "person" ? "People (" + rows.length + ")" : "Projects (" + rows.length + ")",
    summary: (
      [
        { label: "Total logged", value: D(tot.lg) },
        { label: "Billable", value: D(tot.bl), sub: pct },
        { label: "Non-billable", value: D(tot.lg - tot.bl) },
      ] as { label: string; value: string; sub?: string }[]
    ).concat(withEst ? [{ label: "Estimate", value: D(tot.est), sub: tot.est ? "planned this " + unit : "" }] : []),
    // Logged, Billable, Non-billable (+ Estimate) and the bar; flexible so the name column keeps room on narrower screens.
    cols: "minmax(180px, 2fr) repeat(" + (withEst ? 4 : 3) + ", minmax(72px, 1fr)) minmax(88px, 1.2fr)",
    colVars: { "--zt-days": withEst ? 4 : 3, "--zt-day-w": "92px", "--zt-week-total": "110px" },
    rows,
    empty: !tot.lg && !tot.est,
    emptyTitle: bill === "bill" ? "No billable time logged this " + unit : bill === "non" ? "No non-billable time logged this " + unit : "No time logged this " + unit,
    emptyText: project || person ? "Try another period or clear the filters." : "Try another period.",
    note:
      "Totals add up each time entry, break time included" +
      (withEst ? "; the estimate counts what was planned on the period’s days (estimates without a daily breakdown count on the due date)." : ".") +
      " Click a row to see its tasks.",
  };
}

export type ReportData = ReturnType<typeof buildTimeReport>;
export type ReportRow = ReportData["rows"][number];
