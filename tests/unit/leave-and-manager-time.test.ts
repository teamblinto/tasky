// A manager's estimate per day (task detail → Time estimate) and leave days
// (Sprints → Team): the stored shape, sprint capacity, Workload and
// Timesheet. The DB-backed rules are tests/db/leave.test.ts.
import { describe, expect, it } from "vitest";
import { pmEstimateByDay, pmDaysOf } from "@/lib/estimates";
import { managerEstimate } from "@/lib/sprints";
import { canSetLeave, mergeSprintResult, sprintApply, withLeave } from "@/lib/sprintMutations";
import { DETAIL_SCHEMAS, detailApply, pmEstimateInput } from "@/lib/taskDetail";
import { selectSprints } from "@/lib/selectors/sprints";
import { selectTimesheet } from "@/lib/selectors/timesheet";
import { capacityOf, TIME_VIEWS_UI } from "@/lib/selectors/timeViews";
import { selectWorkload, wlEstimate } from "@/lib/selectors/workload";
import type { Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";

const task = (id: string, over: Partial<Task>): Task => ({
  id,
  projectId: "p1",
  parent: "",
  name: id,
  status: "todo",
  priority: "Normal",
  assignee: "me",
  pm: "",
  dept: "",
  due: "",
  start: "",
  startTime: "",
  time: "",
  estimate: {},
  repeat: null,
  sprintId: "",
  outOfSprint: "",
  outcome: null,
  completedAt: "",
  ...over,
});

// 9:00–18:00 with a 1h break: 8h of work is a 9h day (break share 9/8).
const WORK = { workStart: "09:00", workEnd: "18:00", breakDuration: "1h" };

function snap(over: Partial<Snapshot> = {}): Snapshot {
  return {
    me: { id: "me", name: "Me", email: "me@x.test", image: null },
    membership: { role: "member", title: "", dept: "", profile: {}, prefs: {}, priorityOrder: [], timer: null },
    workspace: { id: "w", slug: "w", name: "W", company: "", statuses: null, ownerId: "o", logo: "" },
    settings: { defPrio: "Normal", depts: [], subtaskLevels: null, work: WORK },
    wsSettings: { workDays: [1, 2, 3, 4, 5], ...WORK },
    people: [
      { id: "me", name: "Me", email: "me@x.test", image: null, role: "member" },
      { id: "boss", name: "Boss", email: "b@x.test", image: null, role: "manager" },
    ],
    spaces: [{ id: "s1", name: "Studio", position: 0, statuses: null }],
    folders: [],
    projects: [{ id: "p1", spaceId: "s1", folderId: null, name: "Website", position: 0, statuses: null }],
    tasks: {},
    sprints: [],
    sprintTime: { daysOff: {}, ownMinutes: {} },
    time: { entries: {}, pmEstimates: {} },
    details: {},
    ...over,
  } as unknown as Snapshot;
}

describe("a manager's estimate per day", () => {
  it("the input: days give the label and drop zeros; no days keep the label as typed", () => {
    expect(pmEstimateInput({ pmEstimate: "x", pmEstimateDays: { "2026-12-02": 90, "2026-12-01": 60, "2026-12-03": 0 } })).toEqual({
      pmEstimate: "2h 30m",
      pmEstimateDays: { "2026-12-01": 60, "2026-12-02": 90 },
    });
    expect(pmEstimateInput({ pmEstimate: "", pmEstimateDays: {} })).toEqual({ pmEstimate: null, pmEstimateDays: null });
    expect(pmEstimateInput({ pmEstimate: " 2h " })).toEqual({ pmEstimate: "2h", pmEstimateDays: null });
  });

  it("the schema takes real dates and whole minutes only", () => {
    const schema = DETAIL_SCHEMAS["task.setPmEstimate"];
    expect(schema.safeParse({ id: "t", pmEstimate: "1h", pmEstimateDays: { "2026-12-01": 60 } }).success).toBe(true);
    expect(schema.safeParse({ id: "t", pmEstimate: "1h", pmEstimateDays: { "2026-13-01": 60 } }).success).toBe(false);
    expect(schema.safeParse({ id: "t", pmEstimate: "1h", pmEstimateDays: { "2026-12-01": 1.5 } }).success).toBe(false);
    expect(schema.safeParse({ id: "t", pmEstimate: "1h", pmEstimateDays: { "2026-12-01": 999 * 60 + 1 } }).success).toBe(false);
  });

  it("days stay within the task's dates (a day outside goes to the due date); no days: all on the due date", () => {
    const t = { start: "2026-12-01", due: "2026-12-03" };
    expect(pmEstimateByDay({ ...t, pmEstimate: "3h", pmEstimateDays: { "2026-12-01": 60, "2026-12-02": 60, "2026-12-09": 60 } })).toEqual({ "2026-12-01": 60, "2026-12-02": 60, "2026-12-03": 60 });
    expect(pmEstimateByDay({ ...t, pmEstimate: "2h" })).toEqual({ "2026-12-03": 120 });
    expect(pmDaysOf({ "2026-12-01": 60, bad: 5, "2026-12-02": -1 })).toEqual({ "2026-12-01": 60 });
  });

  it("sprint load adds each day's break share", () => {
    const w = WORK as never;
    const t = task("a", { start: "2026-11-30", due: "2026-12-01", pmEstimate: "16h", pmEstimateDays: { "2026-11-30": 480, "2026-12-01": 480 } });
    expect(managerEstimate(t, w, "2026-11-30")).toBe(2 * 540);
    expect(managerEstimate({ ...t, pmEstimateDays: undefined }, w, "2026-11-30")).toBe(1080);
  });

  it("Workload places my manager estimate on my days", () => {
    const t = task("a", { assignee: "other", pm: "me", start: "2026-11-30", due: "2026-12-02", pmEstimate: "3h", pmEstimateDays: { "2026-11-30": 120, "2026-12-02": 60 } });
    const s = snap({ tasks: { a: t }, time: { entries: {}, pmEstimates: { a: "3h" } } });
    expect(wlEstimate(s, "me", t)).toMatchObject({ estimate: "3h", estimateDays: { "2026-11-30": 120, "2026-12-02": 60 } });
    const wl = selectWorkload(s, { ...TIME_VIEWS_UI }, "2026-12-02");
    expect(wl.rows[0].cells.slice(0, 3).map((c) => c.label)).toEqual(["2h", "—", "1h"]);
  });

  it("the optimistic apply updates the detail, the task row and the time slice", () => {
    const s = snap({
      tasks: { a: task("a", { assignee: "other", pm: "me", due: "2026-12-02" }) },
      details: { a: { id: "a", pmEstimate: "" } } as never,
    });
    const next = detailApply("me")["task.setPmEstimate"](s, { id: "a", pmEstimate: "", pmEstimateDays: { "2026-12-01": 30, "2026-12-02": 30 } });
    expect(next.tasks.a).toMatchObject({ pmEstimate: "1h", pmEstimateDays: { "2026-12-01": 30, "2026-12-02": 30 } });
    expect(next.details!.a).toMatchObject({ pmEstimate: "1h" });
    expect(next.time.pmEstimates.a).toBe("1h");
    const cleared = detailApply("me")["task.setPmEstimate"](next, { id: "a", pmEstimate: "" });
    expect(cleared.time.pmEstimates.a).toBeUndefined();
    expect(cleared.tasks.a.pmEstimate).toBe("");
  });
});

describe("leave", () => {
  it("who may change it: themselves, owners and managers", () => {
    expect(canSetLeave("member", "me", "me")).toBe(true);
    expect(canSetLeave("member", "me", "boss")).toBe(false);
    expect(canSetLeave("guest", "me", "boss")).toBe(false);
    expect(canSetLeave("manager", "boss", "me")).toBe(true);
    expect(canSetLeave("owner", "o", "me")).toBe(true);
  });

  it("withLeave adds and removes, sorted and unique", () => {
    expect(withLeave(["2026-12-03"], ["2026-12-01", "2026-12-03"], true)).toEqual(["2026-12-01", "2026-12-03"]);
    expect(withLeave(["2026-12-01", "2026-12-03"], ["2026-12-03"], false)).toEqual(["2026-12-01"]);
  });

  it("the apply and the committed result", () => {
    const s = snap();
    const apply = sprintApply()["leave.set"];
    const mine = apply(s, { userId: "me", days: ["2026-12-03"], leave: true });
    expect(mine.sprintTime.daysOff.me).toEqual(["2026-12-03"]);
    // A member can't change someone else's.
    expect(apply(s, { userId: "boss", days: ["2026-12-03"], leave: true })).toBe(s);
    expect(mergeSprintResult(s, { userId: "boss", days: ["2026-12-04"] }).sprintTime.daysOff.boss).toEqual(["2026-12-04"]);
  });

  it("sprint capacity: 10 working days of 8h 30m = 85h; 1 day of leave = 9 days, 76h 30m", () => {
    // 09:00–17:30 with no break: 8h 30m a day.
    const w = { workStart: "09:00", workEnd: "17:30" };
    const base = snap({
      membership: { role: "manager", profile: {} } as never,
      me: { id: "boss", name: "Boss", email: "b@x.test", image: null },
      settings: { defPrio: "Normal", depts: [], subtaskLevels: null, work: w } as never,
      wsSettings: { workDays: [1, 2, 3, 4, 5], ...w } as never,
      sprintTime: { daysOff: { me: ["2026-12-03"] }, ownMinutes: { me: null, boss: null } },
      sprints: [{ id: "s5", name: "Sprint 5", goal: "", status: "active", start: "2026-11-30", end: "2026-12-11", excludedDays: [], createdAt: 1 }],
    });
    const load = selectSprints(base, "2026-11-30").sprints[0].load;
    expect(load.find((p) => p.uid === "boss")).toMatchObject({ days: 10, capLabel: "85h", leave: [], canSetLeave: true });
    expect(load.find((p) => p.uid === "me")).toMatchObject({ days: 9, capacity: 9 * 510, capLabel: "76h 30m", leave: ["2026-12-03"], canSetLeave: true });
    expect(load.find((p) => p.uid === "me")!.dates).toHaveLength(10);
  });

  it("a leave day has no capacity; a day off in the schedule isn't leave", () => {
    const cap = capacityOf(snap({ sprintTime: { daysOff: { me: ["2026-12-02", "2026-12-05"] }, ownMinutes: {} } }), "me");
    expect(cap.leave("2026-12-02")).toBe(true);
    expect(cap.dayCap("2026-12-02")).toBe(0);
    expect(cap.leave("2026-12-05")).toBe(false); // a Saturday
    expect(cap.capIn(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"])).toBe(4 * 540);
  });

  const leaveSnap = (over: Partial<Snapshot> = {}) => snap({ sprintTime: { daysOff: { me: ["2026-12-02"] }, ownMinutes: {} }, ...over });

  it("Workload shows Leave (not 0h) and the week's capacity without it", () => {
    const wl = selectWorkload(leaveSnap(), { ...TIME_VIEWS_UI }, "2026-12-02");
    const wed = wl.days[2];
    expect(wed).toMatchObject({ leave: true, total: "Leave", capText: "" });
    expect(wl.days[1]).toMatchObject({ leave: false, total: "0h", capText: " / 9h" });
    expect(wl.weekCap).toBe("36h");
  });

  it("Workload: work planned on a leave day shows with Leave under it, over capacity", () => {
    const s = leaveSnap({ tasks: { a: task("a", { due: "2026-12-02", estimate: { estimate: "2h" } }) } });
    expect(selectWorkload(s, { ...TIME_VIEWS_UI }, "2026-12-02").days[2]).toMatchObject({ total: "2h", capText: "Leave", totalFg: "#B91C1C", overW: "100%" });
  });

  it("Timesheet shows Leave (not 0h); time logged anyway shows with Leave under it", () => {
    const ts = selectTimesheet(leaveSnap(), { ...TIME_VIEWS_UI }, "2026-12-02");
    expect(ts.days[2]).toMatchObject({ leave: true, total: "Leave" });
    expect(ts.days[1]).toMatchObject({ leave: false, total: "0h" });
    const logged = leaveSnap({
      tasks: { a: task("a", {}) },
      time: { entries: { e: { id: "e", taskId: "a", who: "me", date: "2026-12-02", time: "", mins: 60, workMins: 60, note: "", billable: false } }, pmEstimates: {} },
    });
    expect(selectTimesheet(logged, { ...TIME_VIEWS_UI }, "2026-12-02").days[2]).toMatchObject({ total: "1h", note: "Leave" });
  });
});
