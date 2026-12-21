// Phase 12: the sprint domain rules (lib/sprints.ts): new-sprint drafts, the
// load formulas, completing a sprint, and the SEC-1 sprint rows of the policy. The DB-backed refusals
// are tests/db/sprints.test.ts.
import { describe, expect, it } from "vitest";
import { canSeeSprintStats, sprintChangesAllowed, type Role } from "@/server/policy";
import {
  completeSprint,
  endAfterWorkDays,
  firstWorkDay,
  newSprintDraft,
  nextSprintName,
  normalizeExcluded,
  personTime,
  plannedLevel,
  sprintDraftError,
  sprintField,
  workDates,
  workDaysBetween,
  type Sprint,
} from "@/lib/sprints";
import { sprintApply } from "@/lib/sprintMutations";
import { selectSprints } from "@/lib/selectors/sprints";
import type { Snapshot } from "@/server/snapshot";
import type { Task } from "@/lib/tasks";

const ROLES: Role[] = ["owner", "manager", "member", "guest"];

describe("SEC-1: sprint rows (security.md §5)", () => {
  it("owners and managers change sprints", () => {
    for (const role of ROLES) {
      expect(sprintChangesAllowed(role), role).toBe(role === "owner" || role === "manager");
    }
  });
  it("the completed sprint's record is the owner's (F21)", () => {
    for (const role of ROLES) expect(canSeeSprintStats(role), role).toBe(role === "owner");
  });
});

describe("drafts", () => {
  it("newSprintDraft: after the last open sprint, else today; Sprint N", () => {
    const list = [
      { id: "a", name: "Sprint 1", status: "done", end: "2026-11-27" },
      { id: "b", name: "Sprint 2", status: "active", end: "2026-12-11" },
    ] as Sprint[];
    const settings = { workDays: [1, 2, 3, 4, 5], sprintDays: 10 };
    const ours = newSprintDraft(list, settings, "2026-11-30");
    expect(ours).toMatchObject({ name: "Sprint 3", start: "2026-12-14", days: 10 });
    expect(newSprintDraft([], settings, "2026-12-05").start).toBe("2026-12-07"); // a Saturday → Monday
  });
});

describe("load formulas", () => {
  const w = { workStart: "09:00", workEnd: "17:00", breaks: [] } as never;
  const dates = workDates("2026-11-30", "2026-12-11", [1, 2, 3, 4, 5]);
  it("working dates skip the weekend", () => expect(dates).toHaveLength(10));
  it("personTime: own hours a day over the dates, days off taken out", () => {
    expect(personTime(w, 240, ["2026-12-03"], dates)).toEqual({ days: 9, mins: 9 * 240 });
    expect(personTime(w, 0, [], dates)).toEqual({ days: 10, mins: 0 });
  });
  it("plannedLevel by the whole percentage", () => {
    const limits = { min: 70, max: 100 };
    expect(plannedLevel(limits, 100, 100)).toBe("");
    // 100.4% shows as 100% (rounded); 100.6% shows as 101%.
    expect(plannedLevel(limits, 1004, 1000)).toBe("");
    expect(plannedLevel(limits, 1006, 1000)).toBe("over");
    expect(plannedLevel(limits, 101, 100)).toBe("over");
    expect(plannedLevel(limits, 69, 100)).toBe("under");
    expect(plannedLevel(limits, 30, 0)).toBe("over");
    expect(plannedLevel(limits, 0, 0)).toBe("");
  });
});

describe("completeSprint", () => {
  const sprints: Sprint[] = [
    { id: "s2", name: "Sprint 2", goal: "", status: "active", start: "2026-11-30", end: "2026-12-11", createdAt: 1 },
    { id: "s3", name: "Sprint 3", goal: "", status: "planned", start: "2026-12-14", end: "2026-12-25", createdAt: 2 },
  ];
  const task = (id: string, status: string, extra: Partial<Task> = {}) => ({ id, name: id, status, sprintId: "s2", projectId: "p", ...extra }) as unknown as Task;
  const tasks = { a: task("a", "done"), b: task("b", "progress"), c: task("c", "todo", { sprintId: "" }) };
  const opts = { today: "2026-12-11", settings: { workDays: [1, 2, 3, 4, 5], sprintDays: 10 }, newId: "s9", now: 5 };
  it("moves the unfinished ones to the picked sprint and records the counts", () => {
    const r = completeSprint(sprints, tasks, "s2", "s3", opts)!;
    expect(r.target).toBe("s3");
    expect(r.moved).toEqual(["b"]);
    expect(r.fresh).toBeNull();
    expect(r.doneStats).toMatchObject({ total: 2, done: 1 });
    expect(r.list.find((s) => s.id === "s2")?.status).toBe("done");
  });
  it("into a new sprint: created after this one, as long as it", () => {
    const r = completeSprint(sprints, tasks, "s2", "new", opts)!;
    expect(r.fresh).toMatchObject({ id: "s9", status: "planned", start: "2026-12-14", end: "2026-12-25" });
    expect(r.target).toBe("s9");
  });
  it("into the backlog; not when the sprint isn't active", () => {
    expect(completeSprint(sprints, tasks, "s2", "", opts)!.target).toBe("");
    expect(completeSprint(sprints, tasks, "s3", "", opts)).toBeNull();
  });
});

describe("a task's sprint after sprints complete", () => {
  const s = (n: number, status: string, start: string, end: string) => ({ id: "s" + n, name: "Sprint " + n, goal: "", status, start, end, createdAt: n }) as Sprint;
  const s5 = s(5, "done", "2026-12-04", "2026-12-18");
  const s6 = s(6, "active", "2026-12-21", "2027-01-05");
  const t = (over: Partial<Task> = {}) => ({ id: "t", name: "t", status: "todo", projectId: "p", sprintId: "", outOfSprint: "", start: "", due: "", ...over }) as Task;
  const was = (id: string, out = false) => ({ id, out, status: "todo" });
  it.each([
    ["finished in it", t({ sprintId: "s5", status: "done", sprints: [was("s5")] }), "Sprint 5"],
    ["unfinished, back in the backlog", t({ sprints: [was("s5")] }), "Sprint 5"],
    ["… with dates in the next sprint", t({ due: "2026-12-22", sprints: [was("s5")] }), "Sprint 5"],
    ["moved into the next sprint", t({ sprintId: "s6", sprints: [was("s5")] }), "Sprint 6"],
    ["marked out of the next sprint", t({ outOfSprint: "s6", sprints: [was("s5")] }), "Sprint 5 · Out of sprint (Sprint 6)"],
    ["out of it", t({ outOfSprint: "s5", sprints: [was("s5", true)] }), "Out of sprint (Sprint 5)"],
    ["out of it, the record gone from the mark", t({ sprints: [was("s5", true)] }), "Out of sprint (Sprint 5)"],
    ["out of it by its mark alone", t({ outOfSprint: "s5" }), "Out of sprint (Sprint 5)"],
    ["unplanned in the active sprint", t({ due: "2026-12-22" }), "Out of sprint (Sprint 6)"],
    ["never in one", t(), "Empty"],
    ["a deleted sprint's record", t({ sprints: [was("gone")] }), "Empty"],
  ])("%s", (_, task, label) => expect(sprintField(task, [s5, s6])?.label).toBe(label));
  it("shows with no sprint active, and is hidden only when there is nothing to show", () => {
    expect(sprintField(t({ outOfSprint: "s5" }), [s5])).toEqual({ value: "", label: "Out of sprint (Sprint 5)", filled: true });
    expect(sprintField(t(), [s5])).toBeNull();
  });
  it("the optimistic complete records them, and the completed sprint keeps showing them as they were", () => {
    const active5 = { ...s5, status: "active" as const };
    const snap = {
      me: { id: "me" },
      membership: { role: "manager", profile: {} },
      wsSettings: { workDays: [1, 2, 3, 4, 5] },
      sprints: [active5],
      workspace: { statuses: null },
      spaces: [],
      folders: [],
      projects: [{ id: "p", name: "P" }],
      people: [],
      sprintTime: { daysOff: {}, ownMinutes: {} },
      tasks: { a: t({ id: "a", sprintId: "s5", status: "done" }), b: t({ id: "b", sprintId: "s5" }), c: t({ id: "c", due: "2026-12-10" }), d: t({ id: "d" }) },
    } as unknown as Snapshot;
    const after = sprintApply(() => 1, () => "2026-12-18")["sprint.complete"](snap, { id: "s5", moveTo: "", newId: "abcdefghij" });
    expect(after.tasks.b).toMatchObject({ sprintId: "", sprints: [{ id: "s5", out: false, status: "todo" }] });
    expect(after.tasks.c.sprints).toEqual([{ id: "s5", out: true, status: "todo" }]);
    expect(after.tasks.d.sprints).toBeUndefined();
    // Later: b is finished in Sprint 6, c is marked out of it.
    const later = { ...after, sprints: [...after.sprints, s6], tasks: { ...after.tasks, b: { ...after.tasks.b, sprintId: "s6", status: "done" }, c: { ...after.tasks.c, outOfSprint: "s6" } } };
    const row = selectSprints(later, "2026-12-22").sprints.find((x) => x.id === "s5")!;
    expect(row).toMatchObject({ total: 2, doneCount: 1 });
    expect(row.tasks.map((x) => [x.id, x.done])).toEqual([["b", false], ["a", true]]);
    expect(row.outOfSprint.map((x) => x.id)).toEqual(["c"]);
  });
  it("numbers a new sprint after the highest in use", () => {
    expect(nextSprintName([s5, s6])).toBe("Sprint 7");
    expect(nextSprintName([])).toBe("Sprint 1");
    expect(nextSprintName([{ name: "Kickoff" }])).toBe("Sprint 2");
  });
});

describe("excluded days", () => {
  const wd = [1, 2, 3, 4, 5];
  // 2026-11-30 is a Monday; Dec 3 a Thursday; Dec 5–6 a weekend.
  it("never count as working days: length, dates and end", () => {
    expect(workDates("2026-11-30", "2026-12-11", wd, ["2026-12-03", "2026-12-04"])).toHaveLength(8);
    expect(workDates("2026-11-30", "2026-12-11", wd, ["2026-12-03"])).not.toContain("2026-12-03");
    expect(workDaysBetween("2026-11-30", "2026-12-11", wd, ["2026-12-05"])).toBe(10); // a weekend day changes nothing
    // 10 working days from Monday Nov 30, with Thursday Dec 3 off: one day later.
    expect(endAfterWorkDays("2026-11-30", 10, wd)).toBe("2026-12-11");
    expect(endAfterWorkDays("2026-11-30", 10, wd, ["2026-12-03"])).toBe("2026-12-14");
    // An excluded first day moves the start on.
    expect(firstWorkDay("2026-11-30", wd, ["2026-11-30"])).toBe("2026-12-01");
  });
  it("normalizeExcluded: inside the sprint, working days only, unique and sorted", () => {
    expect(normalizeExcluded(["2026-12-04", "2026-12-03", "2026-12-03", "2026-12-05", "2026-12-20", "nope"], "2026-11-30", "2026-12-11", wd)).toEqual(["2026-12-03", "2026-12-04"]);
    expect(normalizeExcluded(undefined, "2026-11-30", "2026-12-11", wd)).toEqual([]);
  });
  it("a draft must keep at least one working day", () => {
    const draft = { name: "S", start: "2026-12-01", end: "2026-12-02" };
    expect(sprintDraftError({ ...draft, excludedDays: ["2026-12-01"] }, wd)).toBe("");
    expect(sprintDraftError({ ...draft, excludedDays: ["2026-12-01", "2026-12-02"] }, wd)).toMatch(/at least one working day/);
  });
  it("capacity: a person's time leaves the excluded days out", () => {
    const w = { workStart: "09:00", workEnd: "17:00", breaks: [] } as never;
    const dates = workDates("2026-11-30", "2026-12-11", wd, ["2026-12-03"]);
    expect(personTime(w, 240, [], dates)).toEqual({ days: 9, mins: 9 * 240 });
    // A day off on an excluded day isn't taken off twice.
    expect(personTime(w, 240, ["2026-12-03"], dates)).toEqual({ days: 9, mins: 9 * 240 });
  });
  it("completing into a new sprint keeps the working-day count, not the excluded days", () => {
    const list: Sprint[] = [{ id: "s2", name: "Sprint 2", goal: "", status: "active", start: "2026-11-30", end: "2026-12-11", excludedDays: ["2026-12-03", "2026-12-04"], createdAt: 1 }];
    const r = completeSprint(list, {}, "s2", "new", { today: "2026-12-11", settings: { workDays: wd, sprintDays: 10 }, newId: "s9", now: 5 })!;
    // 8 working days from Monday Dec 14.
    expect(r.fresh).toMatchObject({ start: "2026-12-14", end: "2026-12-23", excludedDays: [] });
  });
  it("the optimistic create and edit store them as the server does", () => {
    const apply = sprintApply(() => 1, () => "2026-11-30");
    const s0 = { membership: { role: "manager" }, wsSettings: { workDays: wd }, sprints: [], tasks: {} } as unknown as Snapshot;
    const s1 = apply["sprint.create"](s0, { id: "abcdefghij", name: "S", start: "2026-11-30", end: "2026-12-11", excludedDays: ["2026-12-06", "2026-12-03"] });
    expect(s1.sprints[0].excludedDays).toEqual(["2026-12-03"]);
    // An edit without excludedDays keeps them, trimmed to the new dates.
    const s2 = apply["sprint.update"](s1, { id: "abcdefghij", name: "S", start: "2026-12-04", end: "2026-12-11" });
    expect(s2.sprints[0].excludedDays).toEqual([]);
    const s3 = apply["sprint.update"](s1, { id: "abcdefghij", name: "S", start: "2026-11-30", end: "2026-12-11" });
    expect(s3.sprints[0].excludedDays).toEqual(["2026-12-03"]);
    // Refused when nothing would be left to work on.
    expect(apply["sprint.create"](s0, { id: "bbbbbbbbbb", name: "S", start: "2026-12-01", end: "2026-12-01", excludedDays: ["2026-12-01"] })).toBe(s0);
  });
  it("the Sprints page: days and capacity without the excluded days", () => {
    const snap = {
      me: { id: "u1" },
      membership: { role: "owner", profile: {} },
      wsSettings: { workDays: wd, workStart: "09:00", workEnd: "17:00", breaks: [] },
      workspace: { statuses: null },
      spaces: [],
      folders: [],
      projects: [{ id: "p", name: "P", spaceId: "s", folderId: null }],
      people: [{ id: "u1", name: "Omar", image: null, role: "owner" }],
      sprintTime: { daysOff: {}, ownMinutes: { u1: 480 } },
      tasks: {},
      sprints: [{ id: "s2", name: "Sprint 2", goal: "", status: "active", start: "2026-11-30", end: "2026-12-11", excludedDays: ["2026-12-03"], createdAt: 1 }],
    } as unknown as Snapshot;
    const data = selectSprints(snap, "2026-11-30");
    const row = data.sprints[0];
    expect(row.days).toBe(9);
    expect(row.excludedDays).toEqual(["2026-12-03"]);
    expect(row.load.find((p) => p.uid === "u1")).toMatchObject({ days: 9, totalDays: 9, capacity: 9 * 480 });
    expect(data.daysFor("2026-11-30", "2026-12-11", ["2026-12-03"])).toBe(9);
    expect(data.endFor("2026-11-30", 10, ["2026-12-03"])).toBe("2026-12-14");
    expect(data.isWorkDay("2026-12-05")).toBe(false);
  });
});

describe("the Sprints page shows estimates with break time, as task lists do", () => {
  // 9:00–18:00 with a 1h break: 20m of work is saved as 22m 30s.
  const wd = [1, 2, 3, 4, 5];
  const settings = { workDays: wd, workStart: "09:00", workEnd: "18:00", breakStart: "13:00", breakEnd: "14:00", breakDuration: "1h" };
  const task = (id: string, over: Partial<Task>): Task =>
    ({ id, projectId: "p", parent: "", name: id, status: "todo", priority: "Normal", assignee: "u1", pm: "", dept: "", due: "2026-12-01", start: "", startTime: "", time: "", estimate: {}, repeat: null, sprintId: "s1", outOfSprint: "", outcome: null, completedAt: "", ...over }) as Task;
  const snapOf = (tasks: Task[], ownMinutes: number | null = null) =>
    ({
      me: { id: "u1" },
      membership: { role: "owner", profile: {} },
      wsSettings: settings,
      workspace: { statuses: null },
      spaces: [],
      folders: [],
      projects: [{ id: "p", name: "P", spaceId: "s", folderId: null }],
      people: [
        { id: "u1", name: "Omar", image: null, role: "owner" },
        { id: "u2", name: "Amina", image: null, role: "manager" },
      ],
      sprintTime: { daysOff: {}, ownMinutes: { u1: ownMinutes, u2: null } },
      tasks: Object.fromEntries(tasks.map((t) => [t.id, t])),
      sprints: [{ id: "s1", name: "Sprint 1", goal: "", status: "active", start: "2026-11-30", end: "2026-12-04", excludedDays: [], createdAt: 1 }],
    }) as unknown as Snapshot;
  const saved20m = { estimate: "22m 30s", estimateDays: { "2026-12-01": 22.5 }, estimateWork: 20, estimateWorkDays: { "2026-12-01": 20 } };

  it("a task's estimate is the break-adjusted one, as in its details", () => {
    const row = selectSprints(snapOf([task("a", { estimate: saved20m })]), "2026-11-30").sprints[0];
    expect(row.tasks[0]).toMatchObject({ estimate: 22.5, estLabel: "22m 30s" });
    expect(row.estLabel).toBe("23m"); // the sprint's total, to the minute
  });

  it("a label-only estimate counts as shown", () => {
    const row = selectSprints(snapOf([task("a", { estimate: { estimate: "2h 15m" } })]), "2026-11-30").sprints[0];
    expect(row.tasks[0]).toMatchObject({ estimate: 135, estLabel: "2h 15m" });
  });

  it("planned is the sum of the task estimates; capacity is the whole schedule day, so the percentage is unchanged", () => {
    // 8h of work a day for 5 days = 40h of work = 45h with breaks; 36h of work planned = 40h 30m with breaks: 90%.
    const est = { estimate: "40h 30m", estimateDays: { "2026-12-01": 2430 }, estimateWork: 2160 };
    const p = selectSprints(snapOf([task("a", { estimate: est })]), "2026-11-30").sprints[0].load.find((x) => x.uid === "u1")!;
    expect(p).toMatchObject({ planned: 2430, plannedLabel: "40h 30m", capacity: 5 * 540, capLabel: "45h", pct: 90 });
  });

  it("own hours a day get the same break share", () => {
    const p = selectSprints(snapOf([], 240), "2026-11-30").sprints[0].load.find((x) => x.uid === "u1")!;
    expect(p.capacity).toBe(5 * 270); // 4h of work = 4h 30m with breaks
  });

  it("a manager's own time gets the break share of the task's due date", () => {
    const data = selectSprints(snapOf([task("a", { pm: "u2", pmEstimate: "2h", estimate: saved20m })]), "2026-11-30");
    expect(data.sprints[0].tasks[0].pmEstimate).toBe(135);
    expect(data.sprints[0].load.find((x) => x.uid === "u2")!.planned).toBe(135);
  });
});
