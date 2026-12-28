// The Team page's data (feature-inventory B2 §3; prototype view model `tp` =
// `kl`, TMB:8003-8677): the teams (the default team everyone is in, then
// Settings → Team's), and a team's people with their Priorities, Workload,
// Timesheet, Logged vs Estimate and the Time report (lib/selectors/
// timeReport.ts). Owners and managers only (security.md §5). Team members
// are matched by email. Field names mirror the prototype's so selector
// parity compares the same keys; ui/time/teamValues.ts adds the handlers.
// Pure.
import { formatDate, formatDateRange } from "../dateFormat.ts";
import { estimateByDay, type EstimateFields } from "../estimates.ts";
import { fileUrl, personalOf } from "../settings.ts";
import { normalizeEmail } from "../settingsAccess.ts";
import type { Task } from "../tasks.ts";
import type { TimeEntry } from "../timeEntries.ts";
import type { Snapshot } from "../../server/snapshot.ts";
import { PRIORITY_COLORS } from "../../ui/palette.ts";
import { deptColors, priorityIds, taskContext } from "./tasks.ts";
import { buildTimeReport, type ReportPerson } from "./timeReport.ts";
import { addDays, capacityOf, capTip, durLabel as Be, projectPath, weekOf, type TimeViewsUi } from "./timeViews.ts";

export const canSeeTeam = (role: string) => role === "owner" || role === "manager";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const prioColor = (p: string) => (PRIORITY_COLORS as Record<string, string>)[p] || "#9CA3AF";
const dayIndex = (from: string, iso: string) => Math.round((Date.parse(iso) - Date.parse(from)) / 86400000);
const estByDay = (t: Task) => estimateByDay({ ...((t.estimate ?? {}) as EstimateFields), start: t.start, due: t.due });

export type TeamDef = { id: string; name: string; color: string; members: string[] };

/** `Ai`: the default team (everyone active), then the workspace's teams. */
export function teamsOf(s: Pick<Snapshot, "people" | "wsSettings">): TeamDef[] {
  const w = s.wsSettings;
  const name = (w.defTeamName || "").trim() || ((w.company || "").trim() || "Workspace") + " team";
  return [{ id: "default", name, color: w.defTeamColor || "blue", members: s.people.flatMap((p) => (p.email ? [p.email] : [])) }, ...(w.teams || [])];
}

/** A team's photo (its URL), or "" to show its letter. */
const photoOf = (s: Pick<Snapshot, "wsSettings">, teamId: string) => fileUrl(s.wsSettings.teamPhotos?.[teamId] ?? "");

/** `X4`: a team cell's [ok, over] heights; a day off with time is all over (unlike the personal views). */
export function teamBar(total: number, cap: number) {
  const u = cap ? (total <= cap ? [(total / cap) * 100, 0] : [(cap / total) * 100, ((total - cap) / total) * 100]) : total ? [0, 100] : [0, 0];
  return { okH: u[0] + "%", overH: u[1] + "%" };
}

/** `cmpBar`: logged against estimate (blue up to it, red over, amber with no estimate). */
export function cmpBar(l: number, e: number) {
  if (!l && !e) return { okW: "0%", overW: "0%", overBg: "#EF4444" };
  if (!e) return { okW: "0%", overW: "100%", overBg: "#F59E0B" };
  return l <= e ? { okW: (l / e) * 100 + "%", overW: "0%", overBg: "#EF4444" } : { okW: (e / l) * 100 + "%", overW: ((l - e) / l) * 100 + "%", overBg: "#EF4444" };
}

/** `cmpCell`: a Logged vs Estimate cell; `wk`: the week's total. */
export function cmpCell(l: number, e: number, wk: boolean) {
  const b = cmpBar(l, e);
  const none = !l && !e;
  const over = !!e && l > e;
  const noEst = !e && !!l;
  return {
    none,
    logged: Be(l),
    est: " / " + Be(e),
    fg: over ? "#B91C1C" : noEst ? "#92400E" : "#111827",
    okW: b.okW,
    overW: b.overW,
    overBg: b.overBg,
    title: none
      ? wk
        ? "Nothing estimated or logged this week"
        : "Nothing estimated or logged"
      : noEst
        ? "Logged " + Be(l) + " with no estimate" + (wk ? " this week" : " for this day")
        : "Logged " + Be(l) + " of " + Be(e) + " estimated · " + (l > e ? Be(l - e) + " over" : l < e ? Be(e - l) + " left" : "right on estimate"),
  };
}
export type CmpCellData = ReturnType<typeof cmpCell>;

/** The Team page; `teamId`: the route's team; `menu`: the open app menu (the week button's pressed background). */
export function selectTeam(s: Snapshot, tv: TimeViewsUi, teamId: string | null, today: string, menu?: unknown) {
  const c = taskContext(s, today);
  const Ai = teamsOf(s);
  const mf = Ai.length === 1 ? Ai[0] : Ai.find((t) => t.id === teamId);
  const inTeam = (t: TeamDef) => {
    const set = new Set(t.members.map(normalizeEmail));
    return s.people.filter((p) => !!p.email && set.has(normalizeEmail(p.email)));
  };
  const base = { show: true as const, hasMultipleTeams: Ai.length > 1 };
  if (!mf) {
    return {
      ...base,
      isList: true as const,
      isDetail: false as const,
      teamCount: Ai.length + (Ai.length === 1 ? " team" : " teams"),
      teams: Ai.map((o) => {
        const [icBg, icFg] = deptColors(o.color);
        const name = (o.name || "").trim() || "Team";
        const p = inTeam(o).map((h) => {
          const av = c.person(h.id);
          return { name: h.name || h.email || "", ini: av[1], avBg: av[2], avFg: av[3] };
        });
        return {
          id: o.id,
          name,
          photo: photoOf(s, o.id),
          ini: name.charAt(0).toUpperCase(),
          icBg,
          icFg,
          isDefault: o.id === "default",
          count: p.length + (p.length === 1 ? " member" : " members"),
          stack: p.slice(0, 5),
          hasMore: p.length > 5,
          more: "+" + (p.length - 5),
          empty: !p.length,
        };
      }),
    };
  }
  return { ...base, ...teamDetail(s, tv, mf, inTeam(mf), today, menu, c) };
}

function teamDetail(s: Snapshot, tv: TimeViewsUi, team: TeamDef, members: Snapshot["people"], today: string, menu: unknown, c: ReturnType<typeof taskContext>) {
  const me = c.me;
  const Q = c.tasks;
  const prefs = personalOf(s.membership.profile);
  const cap = capacityOf(s);
  const Ds = tv.tpTab || "prio";
  const week = weekOf(today, tv.tpWeek);
  const fo = week.start;
  const YE = week.end;
  const kc = tv.tpHideWk !== false;
  // "Hide weekends" hides the days off in the work schedule.
  const go = kc ? cap.workCols : ALL_DAYS;
  const q4 = go.length ? addDays(fo, go[go.length - 1]) : addDays(fo, -1);
  const sh = (i: number) => addDays(fo, i);
  const J4 = Object.keys(Q).filter((id) => !!Q[id] && !!Q[id].name);
  const logsOf = new Map<string, TimeEntry[]>();
  for (const e of Object.values(s.time.entries)) logsOf.set(e.taskId, [...(logsOf.get(e.taskId) ?? []), e]);
  const logs = (id: string) => logsOf.get(id) ?? [];
  const dayLabel = (iso: string) => DAY_NAMES[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7] + ", " + formatDate(iso, prefs, { today, year: "never" });

  // `Sl`: the team's active people.
  const Sl: ReportPerson[] = members.map((o) => {
    const av = c.person(o.id);
    const name = (o.name || "").trim() || o.email || "";
    return { key: o.id, name, title: o.title || (o.role ? o.role.charAt(0).toUpperCase() + o.role.slice(1) : ""), ini: av[1], avBg: av[2], avFg: av[3] };
  });

  // Team Workload / Timesheet (`HE`). Totals (person and task) count the
  // whole week, also with weekends hidden; only those days' columns hide.
  const HE = (tab: "workload" | "timesheet") =>
    Sl.map((sp) => {
      const u: string[] = [];
      const p: Record<number, number> = {};
      const h: Record<string, Record<number, number>> = {};
      const add = (id: string, i: number, m: number) => {
        p[i] = (p[i] || 0) + m;
        if (!h[id]) {
          h[id] = {};
          u.push(id);
        }
        h[id][i] = (h[id][i] || 0) + m;
      };
      for (const id of J4) {
        const B = Q[id];
        if (tab === "workload") {
          // All tasks, completed ones too (as in the personal Workload).
          if ((B.assignee || me) === sp.key && !!B.due) for (const [d, m] of Object.entries(estByDay(B))) if (d >= fo && d <= YE && m) add(id, dayIndex(fo, d), m);
        } else {
          for (const l of logs(id)) if ((l.who || me) === sp.key && l.date >= fo && l.date <= YE) add(id, dayIndex(fo, l.date), l.mins);
        }
      }
      // Their own capacity: leave days have none.
      const pc = capacityOf(s, sp.key);
      const L = ALL_DAYS.reduce((w, i) => w + (pc.dayCap(sh(i)) || 0), 0);
      const j = ALL_DAYS.reduce((w, i) => w + (p[i] || 0), 0);
      const C = !!tv.tpOpen[sp.key];
      u.sort((a, b) => {
        const x = Q[a].due || "9";
        const y = Q[b].due || "9";
        return x < y ? -1 : x > y ? 1 : Q[a].name.localeCompare(Q[b].name);
      });
      const tot = teamBar(j, L);
      return {
        ...sp,
        capText: Be(L),
        capTip: capTip(L, L - pc.workIn(week.days)),
        open: C,
        openStr: C ? ("true" as const) : ("false" as const),
        chev: C ? "90deg" : "0deg",
        cells: go.map((w) => {
          const B = p[w] || 0;
          const oe = pc.dayCap(sh(w)) || 0;
          const bar = teamBar(B, oe);
          const leave = pc.leave(sh(w));
          return {
            label: leave && !B ? "Leave" : Be(B),
            okH: bar.okH,
            overH: bar.overH,
            boxBg: oe ? "#F3F4F6" : "#ECEEF1",
            fg: B ? "#111827" : "#9CA3AF",
            weight: B ? 600 : 400,
            title: Be(B) + (oe ? " of " + Be(oe) : leave ? " (leave)" : " (day off)"),
          };
        }),
        total: { label: Be(j), okH: tot.okH, overH: tot.overH, fg: j > L ? "#B91C1C" : "#111827" },
        tasks: u.map((id) => {
          const B = Q[id];
          return {
            id,
            name: B.name,
            project: projectPath(s, B.projectId),
            prioColor: prioColor(B.priority),
            cells: go.map((d) => {
              const we = h[id][d] || 0;
              return { label: we ? Be(we) : "—", fg: we ? "#111827" : "#C4C9D0", weight: we ? 600 : 400 };
            }),
            total: Be(ALL_DAYS.reduce((a, d) => a + (h[id][d] || 0), 0)),
          };
        }),
        noTasks: !u.length,
        emptyText: tab === "workload" ? "No tasks with estimates planned for these days." : "No time logged in these days.",
      };
    });

  // "Logged vs Estimate" (`CE`): per person and day, time logged (any task)
  // against the estimate planned that day, Monday up to the last visible column.
  const CE = () => {
    const statuses = c.statusList();
    const circles = c.circles(statuses);
    const labels = Object.fromEntries(statuses.map((x) => [x.id, x.label]));
    const dEst: Record<number, number> = {};
    const dLog: Record<number, number> = {};
    const rows = Sl.map((sp) => {
      const est: Record<number, number> = {};
      const lg: Record<number, number> = {};
      const byTask: Record<string, { est: Record<number, number>; lg: Record<number, number> }> = {};
      const taskOf = (id: string) => (byTask[id] ??= { est: {}, lg: {} });
      for (const id of J4) {
        const B = Q[id];
        if ((B.assignee || me) === sp.key && !!B.due) {
          for (const [d, m] of Object.entries(estByDay(B))) {
            if (d >= fo && d <= q4 && m) {
              const i = dayIndex(fo, d);
              est[i] = (est[i] || 0) + m;
              const tk = taskOf(id);
              tk.est[i] = (tk.est[i] || 0) + m;
            }
          }
        }
        for (const l of logs(id)) {
          if ((l.who || me) === sp.key && l.date >= fo && l.date <= q4) {
            const i = dayIndex(fo, l.date);
            lg[i] = (lg[i] || 0) + (l.mins || 0);
            const tk = taskOf(id);
            tk.lg[i] = (tk.lg[i] || 0) + (l.mins || 0);
          }
        }
      }
      const tasks = Object.keys(byTask)
        .sort((a, b) => (Q[a].name || "").localeCompare(Q[b].name || ""))
        .map((id) => {
          const B = Q[id];
          const tk = byTask[id];
          let sE = 0;
          let sL = 0;
          const cells = go.map((d) => {
            const e = tk.est[d] || 0;
            const l = tk.lg[d] || 0;
            sE += e;
            sL += l;
            return cmpCell(l, e, false);
          });
          const st = circles[B.status] || circles.todo;
          return { id, name: B.name, statusColor: st[0], statusFill: st[1], statusLabel: labels[B.status] ?? labels.todo ?? "", project: projectPath(s, B.projectId), cells, total: cmpCell(sL, sE, true) };
        });
      const isOpen = !!tv.tpCmpOpen[sp.key];
      let tE = 0;
      let tL = 0;
      const cells = go.map((w) => {
        const e = est[w] || 0;
        const l = lg[w] || 0;
        tE += e;
        tL += l;
        dEst[w] = (dEst[w] || 0) + e;
        dLog[w] = (dLog[w] || 0) + l;
        return cmpCell(l, e, false);
      });
      return {
        ...sp,
        cells,
        total: cmpCell(tL, tE, true),
        tasks,
        hasTasks: tasks.length > 0,
        expanded: isOpen && tasks.length > 0,
        expandedStr: isOpen ? ("true" as const) : ("false" as const),
        chev: isOpen ? "rotate(90deg)" : "rotate(0deg)",
        any: tE > 0 || tL > 0,
      };
    });
    let wE = 0;
    let wL = 0;
    const days = go.map((w) => {
      const iso = sh(w);
      const u = iso === today;
      const e = dEst[w] || 0;
      const l = dLog[w] || 0;
      wE += e;
      wL += l;
      return { ...cmpCell(l, e, false), label: dayLabel(iso), today: u, labelFg: u ? "#0060AD" : "#6B7280", labelWeight: u ? 600 : 400, topBorder: u ? "#0091FF" : "transparent" };
    });
    return { rows, days, total: cmpCell(wL, wE, true), empty: !rows.some((o) => o.any) };
  };

  // Priorities (`GE`): each person's own Priority List. Mine is my
  // membership's; everyone else's comes from the snapshot's teamPriorities
  // (owners and managers only; removed items already left out).
  const mine = priorityIds(s, c);
  const prio = Sl.map((sp) => {
    const order = sp.key === me ? mine : (s.teamPriorities?.[sp.key] ?? []);
    const ids = order.filter((id) => {
      const L = Q[id];
      return !!L && L.status !== "done" && (L.assignee || me) === sp.key;
    });
    return {
      ...sp,
      count: ids.length + (ids.length === 1 ? " task" : " tasks"),
      empty: !ids.length,
      items: ids.map((id, i) => {
        const j = Q[id];
        const late = !!j.due && j.due < today;
        return { id, n: i + 1, name: j.name, priority: j.priority, prioColor: prioColor(j.priority), due: j.due ? c.dateLabel(j.due) : "No date", dueFg: late ? "#B91C1C" : j.due ? "#374151" : "#9CA3AF", dueW: late ? 600 : 400 };
      }),
    };
  });

  const report =
    Ds === "report"
      ? buildTimeReport({
          tasks: Object.fromEntries(J4.map((id) => [id, Q[id]])),
          entries: Object.values(s.time.entries),
          me,
          today,
          prefs: tv.trPrefs,
          offset: tv.trOff,
          people: Sl,
          spaces: [...s.spaces]
            .sort((a, b) => a.position - b.position)
            .map((sp) => ({ name: sp.name, projects: s.projects.filter((p) => p.spaceId === sp.id).sort((a, b) => a.position - b.position).map((p) => ({ id: p.id, name: p.name })) })),
          open: tv.trOpen || {},
          fmtRange: (a, b) => formatDateRange(a, b, prefs, { today }),
        })
      : null;

  const [icBg, icFg] = deptColors(team.color);
  const wkOpen = !!menu && typeof menu === "object" && (menu as { type?: string; key?: string }).type === "tswk" && (menu as { key?: string }).key === "tpWeek";
  return {
    isList: false as const,
    isDetail: true as const,
    teamId: team.id,
    name: (team.name || "").trim() || "Team",
    photo: photoOf(s, team.id),
    ini: ((team.name || "T").trim().charAt(0) || "T").toUpperCase(),
    icBg,
    icFg,
    countLabel: Sl.length + (Sl.length === 1 ? " member" : " members"),
    tabs: (
      [
        ["prio", "Priorities"],
        ["workload", "Workload"],
        ["timesheet", "Timesheet"],
        ["compare", "Logged vs Estimate"],
        ["report", "Report"],
      ] as const
    ).map(([id, label]) => {
      const on = Ds === id;
      return { id, label, on, onStr: on ? ("true" as const) : ("false" as const), line: on ? "#0091FF" : "transparent", fg: on ? "#111827" : "#6B7280", weight: on ? 600 : 500 };
    }),
    isPrio: Ds === "prio",
    isGrid: Ds !== "prio" && Ds !== "report",
    isWl: Ds === "workload",
    isCmp: Ds === "compare",
    cmp: Ds === "compare" ? CE() : null,
    isReport: Ds === "report",
    report,
    // Same day-column widths as the Workload / Timesheet tabs; no week total column.
    cmpCols: "minmax(180px, 1fr) repeat(" + go.length + ", minmax(92px, " + (kc ? "120px" : "96px") + "))",
    cmpMinW: 180 + go.length * 92 + "px",
    prio,
    noPeople: !Sl.length,
    rangeLabel: formatDateRange(fo, YE, prefs, { today }),
    notThisWeek: !!tv.tpWeek,
    wkBtnBg: wkOpen ? "#F1F3F5" : "transparent",
    hideWkStr: kc ? ("true" as const) : ("false" as const),
    swBg: kc ? "#0091FF" : "#D1D5DB",
    swJustify: kc ? "flex-end" : "flex-start",
    cols: "minmax(180px, 1fr) repeat(" + go.length + ", minmax(84px, " + (kc ? "120px" : "96px") + ")) 120px",
    minW: 180 + go.length * 84 + 120 + "px",
    days: go.map((i) => {
      const iso = sh(i);
      const u = iso === today;
      // No year (the week above shows it), so it fits the column.
      return { label: dayLabel(iso), today: u, fg: u ? "#0060AD" : "#374151", w: u ? 600 : 500 };
    }),
    rows: Ds === "workload" || Ds === "timesheet" ? HE(Ds) : [],
    peopleHead: "People (" + Sl.length + ")",
    note:
      Ds === "workload"
        ? "Each open task’s estimate counts on its planned dates. Estimates without a daily breakdown count on the due date. Click a person to see their tasks."
        : Ds === "compare"
          ? "Total time logged on any task against the total estimate planned for each day (both include break time; completed tasks included). Estimates without a daily breakdown count on the due date. Click a person to see each of their tasks."
          : "Time people logged on their tasks. Click a person to see what they logged time on.",
  };
}

export type TeamData = ReturnType<typeof selectTeam>;
export type TeamListData = Extract<TeamData, { isList: true }>;
export type TeamDetailData = Extract<TeamData, { isList: false }>;
export type TeamGridRow = TeamDetailData["rows"][number];
export type TeamCmp = NonNullable<TeamDetailData["cmp"]>;
