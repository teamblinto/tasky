// Phase 11: the Time report (Team → Report, feature-inventory B2 §4):
// lib/selectors/timeReport.ts against the prototype's model/timeReport.js on
// a hand-built fixture, and its formulas one by one.
import { describe, expect, it } from "vitest";
import * as proto from "@prototype/model/timeReport.js";
import { formatDateRange } from "@/lib/dateFormat";
import { buildTimeReport, reportPeriod, type ReportInput } from "@/lib/selectors/timeReport";
import { durLabel } from "@/lib/selectors/timeViews";
import type { Task } from "@/lib/tasks";
import type { TimeEntry } from "@/lib/timeEntries";

const today = "2026-12-03"; // a Thursday: the week is Nov 30 – Dec 6
const fmtRange = (a: string, b: string) => formatDateRange(a, b, null, { today });

const task = (id: string, p: Partial<Task>): Task => ({
  id, projectId: "p1", parent: "", name: id, status: "todo", priority: "Normal", assignee: "", pm: "", dept: "", due: "", start: "", startTime: "", time: "",
  estimate: {}, repeat: null, sprintId: "", outOfSprint: "", outcome: null, completedAt: "", ...p,
});
const entry = (id: string, taskId: string, who: string, date: string, mins: number, billable = false): TimeEntry => ({ id, taskId, who, date, time: "", mins, workMins: null, note: "", billable });

const tasks: Record<string, Task> = {
  t1: task("t1", { name: "Home page", projectId: "p1", assignee: "u1", due: "2026-12-02", estimate: { estimate: "2h" } }),
  t2: task("t2", { name: "Checkout", projectId: "p2", assignee: "u2", due: "2026-12-04", estimate: { estimate: "1h" } }),
  t3: task("t3", { name: "Logo", projectId: "p1", assignee: "", due: "2026-12-10", estimate: { estimate: "3h" } }),
  t4: task("t4", { name: "Loose", projectId: "", assignee: "u1" }),
};
const entries = [
  entry("e1", "t1", "u1", "2026-11-30", 90, true),
  entry("e2", "t1", "u2", "2026-12-01", 30),
  entry("e3", "t2", "u2", "2026-12-02", 180, true),
  entry("e4", "t4", "u1", "2026-12-03", 45),
  entry("e5", "t1", "u3", "2026-12-01", 60, true), // not in the team
  entry("e6", "t2", "u2", "2026-11-20", 60), // the week before
];
const people = [
  { key: "u1", name: "Omar", title: "Owner", ini: "O", avBg: "#E6F4FF", avFg: "#0060AD" },
  { key: "u2", name: "Amina", title: "Designer", ini: "A", avBg: "#E6F4FF", avFg: "#0060AD" },
];
const spaces = [{ name: "Studio", projects: [{ id: "p1", name: "Website" }, { id: "p2", name: "Store" }] }];

const input = (over: Partial<ReportInput> = {}): ReportInput => ({ tasks, entries, me: "u1", today, prefs: {}, offset: 0, people, spaces, open: {}, fmtRange, ...over });
const report = (prefs: ReportInput["prefs"] = {}, over: Partial<ReportInput> = {}) => buildTimeReport(input({ prefs, ...over }));
const row = (r: ReturnType<typeof report>, name: string) => r.rows.find((x) => x.name === name)!;

describe("reportPeriod", () => {
  const fmtMD = (m: number, d: number) => `${m}/${d}`;
  it("weeks run Monday to Sunday, `offset` weeks away", () => {
    expect(reportPeriod("week", 0, today, fmtRange)).toEqual({ from: "2026-11-30", to: "2026-12-06", label: fmtRange("2026-11-30", "2026-12-06") });
    expect(reportPeriod("week", -1, today, fmtRange)).toMatchObject({ from: "2026-11-23", to: "2026-11-29" });
  });
  it("months run from the 1st to the last day, labelled 'November 2026'", () => {
    expect(reportPeriod("month", -1, today, fmtRange)).toEqual({ from: "2026-11-01", to: "2026-11-30", label: "November 2026" });
    expect(reportPeriod("month", 1, today, fmtRange)).toEqual({ from: "2027-01-01", to: "2027-01-31", label: "January 2027" });
  });
  it("matches the prototype", () => {
    for (const mode of ["week", "month"] as const) for (const off of [-13, -1, 0, 1, 5]) expect(reportPeriod(mode, off, today, fmtRange), `${mode} ${off}`).toEqual(proto.reportPeriod(mode, off, today, fmtMD, fmtRange));
  });
});

describe("buildTimeReport", () => {
  it("by person: logged, billable and non-billable per person; every team person; others' time left out", () => {
    const r = report();
    expect(r.rows.map((x) => [x.name, x.title, x.logged, x.billable, x.non])).toEqual([
      ["Omar", "Owner", "2h 15m", "1h 30m", "45m"],
      ["Amina", "Designer", "3h 30m", "3h", "30m"],
    ]);
    expect(r.firstHead).toBe("People (2)");
    expect(r.summary).toEqual([
      { label: "Total logged", value: "5h 45m" },
      { label: "Billable", value: "4h 30m", sub: "78% of logged" },
      { label: "Non-billable", value: "1h 15m" },
      { label: "Estimate", value: "3h", sub: "planned this week" },
    ]);
  });
  it("a person with nothing shows 0h", () => {
    const r = report({}, { people: [...people, { key: "u9", name: "Zed", title: "", ini: "Z", avBg: "", avFg: "" }] });
    expect(row(r, "Zed")).toMatchObject({ logged: "0h", loggedFg: "#9CA3AF", hasTasks: false, est: { label: "—", fg: "#C4C9D0", tip: "Nothing estimated in this period" } });
  });
  it("estimate: in the period only, red with the overrun when logged is more", () => {
    const r = report();
    expect(row(r, "Omar").est).toEqual({ label: "2h", fg: "#B91C1C", tip: "Logged 2h 15m of 2h estimated · 15m over" });
    expect(row(r, "Amina").est).toEqual({ label: "1h", fg: "#B91C1C", tip: "Logged 3h 30m of 1h estimated · 2h 30m over" });
  });
  it("the billable split bar is relative to the largest row", () => {
    expect(row(report(), "Amina").bar).toEqual({ billW: (180 / 210) * 100 + "%", nonW: (30 / 210) * 100 + "%", tip: "3h billable · 30m non-billable" });
  });
  it("sub-rows: logged then estimate descending; project path or 'No project'", () => {
    expect(row(report(), "Omar").tasks.map((k) => [k.name, k.sub, k.logged, k.est.label])).toEqual([
      ["Home page", "Studio / Website", "1h 30m", "2h"],
      ["Loose", "No project", "45m", "—"],
    ]);
    expect(row(report(), "Amina").tasks.map((k) => k.name)).toEqual(["Checkout", "Home page"]);
    // A tie on logged time: the bigger estimate first.
    const m = report({ mode: "month" });
    expect(row(m, "Omar").tasks.map((k) => [k.name, k.logged, k.loggedFg, k.billable, k.billFg, k.est.label])).toEqual([
      ["Loose", "45m", "#111827", "—", "#C4C9D0", "—"],
      ["Logo", "—", "#C4C9D0", "—", "#C4C9D0", "3h"],
      ["Home page", "—", "#C4C9D0", "—", "#C4C9D0", "2h"],
    ]);
  });
  it("billable filter: 'bill' keeps billable entries, 'non' the rest; no estimate column", () => {
    const b = report({ bill: "bill" });
    expect(b.rows.map((x) => x.logged)).toEqual(["1h 30m", "3h"]);
    expect(b.withEst).toBe(false);
    expect(b.summary.map((s) => s.label)).toEqual(["Total logged", "Billable", "Non-billable"]);
    expect(b.cols).toBe("minmax(180px, 2fr) repeat(3, minmax(72px, 1fr)) minmax(88px, 1.2fr)");
    expect(b.note).toBe("Totals add up each time entry, break time included. Click a row to see its tasks.");
    expect(report({ bill: "non" }).rows.map((x) => x.logged)).toEqual(["45m", "30m"]);
    expect(report().cols).toBe("minmax(180px, 2fr) repeat(4, minmax(72px, 1fr)) minmax(88px, 1.2fr)");
  });
  it("by project: projects with time, most logged first; who logged; 'Not logged yet'", () => {
    const r = report({ group: "project" });
    expect(r.rows.map((x) => [x.name, x.title, x.logged])).toEqual([
      ["Studio / Store", "1 task", "3h"],
      ["Studio / Website", "1 task", "2h"],
      ["No project", "1 task", "45m"],
    ]);
    expect(r.firstHead).toBe("Projects (3)");
    expect(row(r, "Studio / Website").tasks[0].sub).toBe("Omar, Amina");
    const m = report({ group: "project", mode: "month" });
    expect(row(m, "Studio / Website").tasks.find((k) => k.name === "Logo")!.sub).toBe("Not logged yet");
  });
  it("person and project filters count only when valid", () => {
    expect(report({ person: "u2" }).rows.map((x) => x.name)).toEqual(["Amina"]);
    expect(report({ person: "u2" }).personLabel).toBe("Amina");
    expect(report({ person: "u3" })).toMatchObject({ person: null, personLabel: "Everyone" });
    const p = report({ project: "p2" });
    expect(p).toMatchObject({ project: "p2", projectLabel: "Store" });
    expect(p.rows.map((x) => x.logged)).toEqual(["0h", "3h"]);
    expect(p.projectSpaces[0].projects.map((x) => [x.name, x.checked, x.rowBg])).toEqual([["Website", false, "transparent"], ["Store", true, "#F0F7FF"]]);
    expect(report({ project: "p9" })).toMatchObject({ project: null, projectLabel: "All projects" });
  });
  it("empty titles and texts", () => {
    expect(report({}, { offset: 5 })).toMatchObject({ empty: true, emptyTitle: "No time logged this week", emptyText: "Try another period." });
    expect(report({ bill: "bill", person: "u1" }, { offset: 5 })).toMatchObject({ emptyTitle: "No billable time logged this week", emptyText: "Try another period or clear the filters." });
    expect(report({ bill: "non", mode: "month" }, { offset: 5 })).toMatchObject({ emptyTitle: "No non-billable time logged this month" });
  });
  it("period controls and segments", () => {
    const r = report({ mode: "month" }, { offset: -1 });
    expect(r).toMatchObject({ label: "November 2026", notCurrent: true, resetLabel: "This month", prevLabel: "Previous month", nextLabel: "Next month" });
    expect(r.modes.map((m) => [m.label, m.onStr, m.weight])).toEqual([["Week", "false", 500], ["Month", "true", 600]]);
    expect(report()).toMatchObject({ notCurrent: false, resetLabel: "This week" });
  });
  it("rows open only with tasks", () => {
    const r = report({}, { open: { u1: true }, people: [...people, { key: "u9", name: "Zed", title: "", ini: "Z", avBg: "", avFg: "" }] });
    expect(row(r, "Omar")).toMatchObject({ expanded: true, expandedStr: "true", chev: "rotate(90deg)" });
    expect(row(r, "Amina").expanded).toBe(false);
    expect(buildTimeReport(input({ open: { u9: true }, people: [{ key: "u9", name: "Zed", title: "", ini: "Z", avBg: "", avFg: "" }] })).rows[0].expanded).toBe(false);
  });

  // The prototype on the same data: tasks carry their logs, projects are names.
  const projName: Record<string, string> = { p1: "Website", p2: "Store" };
  const protoTasks = Object.fromEntries(
    Object.values(tasks).map((t) => [
      t.id,
      { name: t.name, project: projName[t.projectId] ?? "", assignee: t.assignee, due: t.due, start: t.start, ...t.estimate, logs: entries.filter((e) => e.taskId === t.id).map((e) => ({ who: e.who, date: e.date, mins: e.mins, billable: e.billable })) },
    ]),
  );
  const pick = (r: Record<string, unknown>) => {
    const omit = (o: Record<string, unknown>, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k, v]) => !keys.includes(k) && typeof v !== "function"));
    const rows = (r.rows as Record<string, unknown>[]).map((x) => ({ ...omit(x, ["key", "tasks"]), tasks: (x.tasks as Record<string, unknown>[]).map((k) => omit(k, ["id"])) }));
    const keep = ["label", "summary", "firstHead", "emptyTitle", "emptyText", "note", "cols", "colVars", "projectLabel", "personLabel", "withEst", "empty", "notCurrent", "resetLabel", "prevLabel", "nextLabel"];
    return { rows, ...Object.fromEntries(keep.map((k) => [k, r[k]])) };
  };
  const cases: [Record<string, unknown>, number][] = [
    [{}, 0],
    [{ mode: "month" }, 0],
    [{ group: "project" }, 0],
    [{ group: "project", mode: "month", bill: "bill" }, 0],
    [{ bill: "non", person: "u2" }, 0],
    [{ project: "p2" }, 0],
    [{}, -2],
    [{ mode: "month" }, -1],
  ];
  it.each(cases)("matches the prototype: %j offset %i", (prefs, offset) => {
    const ours = report(prefs as ReportInput["prefs"], { offset, open: { u1: true, p1: true } });
    const theirs = proto.buildTimeReport({
      tasks: protoTasks,
      me: "u1",
      today,
      prefs: { ...prefs, ...(prefs.project ? { project: projName[prefs.project as string] } : {}) },
      offset,
      people,
      spaces: spaces.map((s) => ({ name: s.name, projects: s.projects.map((p) => ({ name: p.name })) })),
      spaceOf: { Website: "Studio", Store: "Studio" },
      canSeeTask: () => true,
      openTask: () => () => {},
      open: { u1: true, Website: true },
      setPrefs: () => {},
      setOffset: () => {},
      toggle: () => {},
      fmtMD: (m: number, d: number) => `${m}/${d}`,
      fmtRange,
      dur: durLabel,
    });
    expect(pick(ours as unknown as Record<string, unknown>)).toEqual(pick(theirs));
  });
});
