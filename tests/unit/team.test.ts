// Phase 11: the Team page (feature-inventory B2 §3): lib/selectors/team.ts
// on a hand-built snapshot (teams, member matching, every tab's formulas),
// and the owner / manager gate of ui/time/teamValues.ts.
import { describe, expect, it } from "vitest";
import { canSeeTeam, cmpBar, cmpCell, selectTeam, teamBar, teamsOf, type TeamDetailData, type TeamListData } from "@/lib/selectors/team";
import { TIME_VIEWS_UI, type TimeViewsUi } from "@/lib/selectors/timeViews";
import type { Task } from "@/lib/tasks";
import type { TimeEntry } from "@/lib/timeEntries";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";
import { teamValues } from "@/ui/time/teamValues";
import type { TimeViewDeps } from "@/ui/time/viewDeps";

const today = "2026-12-03"; // Thursday; the week is Mon Nov 30 – Sun Dec 6

const task = (id: string, p: Partial<Task>): Task => ({
  id, projectId: "p1", parent: "", name: id, status: "todo", priority: "Normal", assignee: "", pm: "", dept: "", due: "", start: "", startTime: "", time: "",
  estimate: {}, repeat: null, sprintId: "", outOfSprint: "", outcome: null, completedAt: "", ...p,
});
const entry = (id: string, taskId: string, who: string, date: string, mins: number): TimeEntry => ({ id, taskId, who, date, time: "", mins, workMins: null, note: "", billable: false });

type Over = { people?: Snapshot["people"]; teams?: Snapshot["wsSettings"]["teams"]; ws?: Partial<Snapshot["wsSettings"]>; prefs?: unknown; teamPriorities?: Record<string, string[]>; role?: string };
function snap(o: Over = {}): Snapshot {
  const people = o.people ?? [
    { id: "u1", name: "Omar", image: null, role: "owner", email: "omar@x.com", title: "Founder" },
    { id: "u2", name: "Amina", image: null, role: "manager", email: "AMINA@x.com", title: "" },
    { id: "u3", name: "Yusuf", image: null, role: "member", email: "yusuf@x.com", title: "Dev" },
  ];
  const tasks = {
    t1: task("t1", { name: "Home page", assignee: "u1", due: "2026-12-02", estimate: { estimate: "2h" }, priority: "High", status: "progress" }),
    t2: task("t2", { name: "Checkout", assignee: "u2", due: "2026-12-05", estimate: { estimate: "1h" } }),
    t3: task("t3", { name: "Logo", assignee: "", due: "2026-12-01", estimate: { estimate: "30m" }, status: "done" }),
    t4: task("t4", { name: "Other's", assignee: "u3", due: "2026-12-02", estimate: { estimate: "4h" } }),
  };
  const entries = [entry("e1", "t1", "u1", "2026-11-30", 600), entry("e2", "t1", "u2", "2026-12-01", 60), entry("e3", "t2", "u2", "2026-12-05", 90), entry("e4", "t4", "u1", "2026-12-02", 30)];
  return {
    me: { id: "u1", name: "Omar", email: "omar@x.com", image: null },
    membership: { role: o.role ?? "owner", title: "", dept: "", profile: {}, prefs: o.prefs ?? {}, priorityOrder: ["t1", "t3", "tX"], timer: null },
    workspace: { id: "w", slug: "w", name: "W", company: "Noor Studio", statuses: null, ownerId: "u1", logo: "" },
    settings: { defPrio: "Normal", depts: [], subtaskLevels: null, work: { workStart: "09:00", workEnd: "18:00", breakStart: "13:00", breakEnd: "14:00" } },
    wsSettings: {
      company: "Noor Studio",
      defTeamName: "",
      defTeamColor: "",
      workDays: [1, 2, 3, 4, 5],
      teams: o.teams ?? [{ id: "tA", name: "Design", color: "purple", members: ["omar@x.com", "amina@x.com", "ghost@x.com"] }],
      ...o.ws,
    },
    people,
    spaces: [{ id: "s1", name: "Studio", position: 0, statuses: null }],
    folders: [],
    projects: [{ id: "p1", spaceId: "s1", folderId: null, name: "Website", position: 0, statuses: null }],
    tasks,
    time: { entries: Object.fromEntries(entries.map((e) => [e.id, e])), pmEstimates: {} },
    teamPriorities: o.teamPriorities,
  } as unknown as Snapshot;
}
const tv = (p: Partial<TimeViewsUi> = {}): TimeViewsUi => ({ ...TIME_VIEWS_UI, ...p });
const detail = (p: Partial<TimeViewsUi> = {}, o: Over = {}, teamId: string | null = "tA") => selectTeam(snap(o), tv(p), teamId, today) as TeamDetailData;
const person = <T extends { name: string }>(rows: T[], name: string) => rows.find((r) => r.name === name)!;

describe("who sees the Team page", () => {
  it("owners and managers only (security.md §5)", () => {
    expect(["owner", "manager", "member", "guest"].map(canSeeTeam)).toEqual([true, true, false, false]);
  });
  const deps = (ui: UiState): TimeViewDeps => ({ getServer: () => snap(), getUi: () => ui, setUi: (p) => Object.assign(ui, p), mutate: () => {}, openTask: () => {}, openLog: () => {}, editEntry: () => {}, prefs: null, today });
  const ui = (): UiState => ({ page: "team", teamId: "tA", menu: null, tv: tv({ trOff: 3 }) }) as unknown as UiState;
  it("members and guests get show: false", () => {
    for (const role of ["member", "guest"]) expect(teamValues(snap({ role }), ui(), deps(ui()))).toEqual({ show: false });
    expect(teamValues(snap(), { ...ui(), page: "mytasks" } as UiState, deps(ui()))).toEqual({ show: false });
    expect(teamValues(snap({ role: "manager" }), ui(), deps(ui())).show).toBe(true);
  });
  it("opening the Report tab goes back to the current period; picking a team sets teamId", () => {
    const u = ui();
    const v = teamValues(snap(), u, deps(u));
    if (!v.show || !v.isDetail) throw new Error("detail expected");
    v.tabs.find((t) => t.id === "report")!.pick();
    expect(u.tv).toMatchObject({ tpTab: "report", trOff: 0 });
    v.back();
    expect(u.teamId).toBe(null);
  });
});

describe("teams", () => {
  it("the default team is everyone, named after the company", () => {
    const [d, t] = teamsOf(snap());
    expect(d).toEqual({ id: "default", name: "Noor Studio team", color: "blue", members: ["omar@x.com", "AMINA@x.com", "yusuf@x.com"] });
    expect(t.id).toBe("tA");
    expect(teamsOf(snap({ ws: { company: "" } }))[0].name).toBe("Workspace team");
    expect(teamsOf(snap({ ws: { defTeamName: " Crew ", defTeamColor: "teal" } }))[0]).toMatchObject({ name: "Crew", color: "teal" });
  });
  it("with more than one team and none picked: the list", () => {
    const l = selectTeam(snap(), tv(), null, today) as TeamListData;
    expect(l).toMatchObject({ isList: true, isDetail: false, hasMultipleTeams: true, teamCount: "2 teams" });
    expect(l.teams.map((t) => [t.name, t.ini, t.isDefault, t.count, t.empty])).toEqual([
      ["Noor Studio team", "N", true, "3 members", false],
      ["Design", "D", false, "2 members", false],
    ]);
    expect(l.teams[1]).toMatchObject({ icBg: "#F3E8FF", icFg: "#6B21A8" });
    expect(l.teams[1].stack.map((a) => a.name)).toEqual(["Omar", "Amina"]);
    // An unknown team id shows the list too.
    expect(selectTeam(snap(), tv(), "nope", today).isList).toBe(true);
  });
  it("a team's photo in the list and the header; the letter without one", () => {
    const ws = { teamPhotos: { default: "photo00001", tA: "photo00002" } };
    const l = selectTeam(snap({ ws }), tv(), null, today) as TeamListData;
    expect(l.teams.map((t) => t.photo)).toEqual(["/api/files/photo00001", "/api/files/photo00002"]);
    expect(detail({}, { ws }).photo).toBe("/api/files/photo00002");
    expect(detail({}, { ws }, "default").photo).toBe("/api/files/photo00001");
    expect(detail({}, { ws: { teamPhotos: {} } })).toMatchObject({ photo: "", ini: "D" });
  });
  it("cards: the first five avatars, then +N; an empty team", () => {
    const people = Array.from({ length: 7 }, (_, i) => ({ id: "p" + i, name: "P" + i, image: null, role: "member", email: `p${i}@x.com`, title: "" })) as Snapshot["people"];
    const l = selectTeam(snap({ people, teams: [{ id: "e", name: "", color: "teal", members: [] }] }), tv(), null, today) as TeamListData;
    expect(l.teams[0]).toMatchObject({ hasMore: true, more: "+2", count: "7 members" });
    expect(l.teams[0].stack).toHaveLength(5);
    expect(l.teams[1]).toMatchObject({ name: "Team", empty: true, count: "0 members", icFg: expect.stringMatching(/^#/) });
  });
  it("only the default team: always open", () => {
    expect(selectTeam(snap({ teams: [] }), tv(), null, today)).toMatchObject({ isDetail: true, hasMultipleTeams: false, name: "Noor Studio team", countLabel: "3 members" });
  });
  it("members are the active people whose email is listed (any case); title falls back to the role", () => {
    const d = detail();
    expect(d.prio.map((p) => [p.key, p.name, p.title])).toEqual([
      ["u1", "Omar", "Founder"],
      ["u2", "Amina", "Manager"],
    ]);
    expect(d).toMatchObject({ name: "Design", ini: "D", countLabel: "2 members", peopleHead: "People (2)", noPeople: false });
  });
  it("tabs", () => {
    const d = detail({ tpTab: "compare" });
    expect(d.tabs.map((t) => [t.label, t.onStr, t.line])).toEqual([
      ["Priorities", "false", "transparent"],
      ["Workload", "false", "transparent"],
      ["Timesheet", "false", "transparent"],
      ["Logged vs Estimate", "true", "#0091FF"],
      ["Report", "false", "transparent"],
    ]);
    expect(d).toMatchObject({ isGrid: true, isCmp: true, isPrio: false, report: null });
    expect(detail({ tpTab: "report" }).report).not.toBe(null);
    expect(detail().isPrio).toBe(true);
  });
});

describe("Priorities", () => {
  it("my list from my membership; others' from teamPriorities; open tasks still theirs only", () => {
    const d = detail({}, { teamPriorities: { u1: ["t4"], u2: ["t2", "t1", "gone"] } });
    const me = person(d.prio, "Omar");
    expect(me.items.map((i) => [i.n, i.name, i.dueFg, i.dueW, i.prioColor])).toEqual([[1, "Home page", "#B91C1C", 600, "#F59E0B"]]);
    expect(me.count).toBe("1 task");
    const amina = person(d.prio, "Amina");
    expect(amina.items.map((i) => [i.name, i.dueFg])).toEqual([["Checkout", "#374151"]]);
  });
  it("what I removed is left out; no list is empty", () => {
    const d = detail({}, { prefs: { removed: ["t1"] } });
    expect(person(d.prio, "Omar")).toMatchObject({ empty: true, count: "0 tasks", items: [] });
    expect(person(d.prio, "Amina").empty).toBe(true);
  });
});

describe("team Workload and Timesheet", () => {
  it("columns: the work days, or all seven", () => {
    const on = detail({ tpTab: "workload" });
    expect(on).toMatchObject({ cols: "minmax(180px, 1fr) repeat(5, minmax(84px, 120px)) 120px", minW: "720px", hideWkStr: "true", swBg: "#0091FF" });
    expect(on.days.map((x) => x.label.slice(0, 3))).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
    expect(on.days[3]).toMatchObject({ today: true, fg: "#0060AD", w: 600 });
    const off = detail({ tpTab: "workload", tpHideWk: false });
    expect(off).toMatchObject({ cols: "minmax(180px, 1fr) repeat(7, minmax(84px, 96px)) 120px", minW: "888px", hideWkStr: "false" });
  });
  it("workload: each task's estimate on its days, unassigned and completed tasks counted as mine", () => {
    const u1 = person(detail({ tpTab: "workload" }).rows, "Omar");
    expect(u1).toMatchObject({ capText: "45h", capTip: "45h including 5h break", total: { label: "2h 30m", fg: "#111827" } });
    expect(u1.cells.map((c) => c.label)).toEqual(["0h", "30m", "2h", "0h", "0h"]);
    expect(u1.cells[2]).toMatchObject({ title: "2h of 9h", boxBg: "#F3F4F6", okH: (120 / 540) * 100 + "%", overH: "0%", fg: "#111827", weight: 600 });
    expect(u1.cells[0]).toMatchObject({ fg: "#9CA3AF", weight: 400 });
    // By due date, then name.
    expect(u1.tasks.map((k) => [k.name, k.project, k.total])).toEqual([
      ["Logo", "Studio / Website", "30m"],
      ["Home page", "Studio / Website", "2h"],
    ]);
    expect(u1.tasks[1].cells[2]).toEqual({ label: "2h", fg: "#111827", weight: 600 });
    expect(u1.tasks[1].cells[0]).toEqual({ label: "—", fg: "#C4C9D0", weight: 400 });
  });
  it("a day off with time is all over (X4), and the week totals count hidden days", () => {
    const hidden = person(detail({ tpTab: "workload" }).rows, "Amina");
    expect(hidden.total.label).toBe("1h");
    expect(hidden.cells).toHaveLength(5);
    const shown = person(detail({ tpTab: "workload", tpHideWk: false }).rows, "Amina");
    expect(shown.cells[5]).toMatchObject({ label: "1h", okH: "0%", overH: "100%", boxBg: "#ECEEF1", title: "1h (day off)" });
    expect(shown.cells[6]).toMatchObject({ okH: "0%", overH: "0%", title: "0h (day off)" });
  });
  it("timesheet: each person's logged time; over a day's capacity in red", () => {
    const u1 = person(detail({ tpTab: "timesheet" }).rows, "Omar");
    expect(u1.cells[0]).toMatchObject({ label: "10h", okH: "90%", overH: "10%" });
    expect(u1.total.label).toBe("10h 30m");
    expect(u1.tasks.map((k) => k.name)).toEqual(["Home page", "Other's"]);
    expect(u1.emptyText).toBe("No time logged in these days.");
    expect(person(detail({ tpTab: "workload" }).rows, "Omar").emptyText).toBe("No tasks with estimates planned for these days.");
  });
  it("rows open from tpOpen", () => {
    const d = detail({ tpTab: "timesheet", tpOpen: { u2: true } });
    expect(person(d.rows, "Amina")).toMatchObject({ open: true, openStr: "true", chev: "90deg" });
    expect(person(d.rows, "Omar")).toMatchObject({ open: false, chev: "0deg" });
  });
  it("X4 bars", () => {
    expect(teamBar(0, 0)).toEqual({ okH: "0%", overH: "0%" });
    expect(teamBar(60, 0)).toEqual({ okH: "0%", overH: "100%" });
    expect(teamBar(240, 480)).toEqual({ okH: "50%", overH: "0%" });
    expect(teamBar(600, 480)).toEqual({ okH: "80%", overH: "20%" });
  });
});

describe("Logged vs Estimate", () => {
  it("cmpCell texts, colours and titles", () => {
    expect(cmpCell(0, 0, false)).toMatchObject({ none: true, title: "Nothing estimated or logged" });
    expect(cmpCell(0, 0, true).title).toBe("Nothing estimated or logged this week");
    expect(cmpCell(90, 0, false)).toMatchObject({ fg: "#92400E", okW: "0%", overW: "100%", overBg: "#F59E0B", title: "Logged 1h 30m with no estimate for this day" });
    expect(cmpCell(90, 0, true).title).toBe("Logged 1h 30m with no estimate this week");
    expect(cmpCell(90, 60, false)).toMatchObject({ logged: "1h 30m", est: " / 1h", fg: "#B91C1C", title: "Logged 1h 30m of 1h estimated · 30m over" });
    expect(cmpCell(30, 60, false)).toMatchObject({ fg: "#111827", okW: "50%", overW: "0%", title: "Logged 30m of 1h estimated · 30m left" });
    expect(cmpCell(60, 60, false).title).toBe("Logged 1h of 1h estimated · right on estimate");
    expect(cmpBar(90, 60)).toEqual({ okW: (60 / 90) * 100 + "%", overW: (30 / 90) * 100 + "%", overBg: "#EF4444" });
  });
  it("per person and day, Monday to the last visible column", () => {
    const d = detail({ tpTab: "compare" });
    expect(d).toMatchObject({ cmpCols: "minmax(180px, 1fr) repeat(5, minmax(92px, 120px))", cmpMinW: "640px" });
    const cmp = d.cmp!;
    const u1 = person(cmp.rows, "Omar");
    expect(u1.cells.map((c) => c.title)).toEqual([
      "Logged 10h with no estimate for this day",
      "Logged 0h of 30m estimated · 30m left",
      "Logged 30m of 2h estimated · 1h 30m left",
      "Nothing estimated or logged",
      "Nothing estimated or logged",
    ]);
    // Sorted by name; any task they logged on or are assigned.
    expect(u1.tasks.map((k) => k.name)).toEqual(["Home page", "Logo", "Other's"]);
    expect(u1.tasks.find((k) => k.name === "Logo")).toMatchObject({ statusColor: "#16A34A", statusFill: "#16A34A" });
    // With weekends hidden, Saturday's estimate and log are left out.
    const u2 = person(cmp.rows, "Amina");
    expect(u2.total.title).toBe("Logged 1h with no estimate this week");
    const all = person(detail({ tpTab: "compare", tpHideWk: false }).cmp!.rows, "Amina");
    expect(all.cells[5].title).toBe("Logged 1h 30m of 1h estimated · 30m over");
    expect(cmp.empty).toBe(false);
  });
  it("rows open from tpCmpOpen, only with tasks; empty without people", () => {
    const d = detail({ tpTab: "compare", tpCmpOpen: { u1: true } });
    expect(person(d.cmp!.rows, "Omar")).toMatchObject({ expanded: true, hasTasks: true, chev: "rotate(90deg)" });
    const none = detail({ tpTab: "compare" }, { teams: [{ id: "tA", name: "Design", color: "blue", members: [] }] });
    expect(none).toMatchObject({ noPeople: true, cmp: { empty: true, rows: [] } });
  });
});

describe("Report tab", () => {
  it("counts the team's people over the visible projects", () => {
    const r = detail({ tpTab: "report" }).report!;
    expect(r.rows.map((x) => [x.name, x.logged])).toEqual([
      ["Omar", "10h 30m"],
      ["Amina", "2h 30m"],
    ]);
    expect(r.projectSpaces).toEqual([{ name: "Studio", projects: [{ id: "p1", name: "Website", checked: false, checkedStr: "false", rowBg: "transparent" }] }]);
  });
});
