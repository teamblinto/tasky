// Phase 12: the sprint domain rules (lib/sprints.ts) against the prototype's
// own (model/sprints.js) where it exports them, the load formulas, completing
// a sprint, and the SEC-1 sprint rows of the policy. The DB-backed refusals
// are tests/db/sprints.test.ts.
import { describe, expect, it } from "vitest";
import * as proto from "@prototype/model/sprints.js";
import { canSeeSprintStats, sprintChangesAllowed, type Role } from "@/server/policy";
import { completeSprint, newSprintDraft, personTime, plannedLevel, sprintDraftError, workDates, type Sprint } from "@/lib/sprints";
import type { Task } from "@/lib/tasks";

const ROLES: Role[] = ["owner", "manager", "member", "guest"];

describe("SEC-1: sprint rows (security.md §5)", () => {
  it("owners and managers change sprints, as the prototype's sprintChangesAllowed", () => {
    for (const role of ROLES) {
      expect(sprintChangesAllowed(role), role).toBe(role === "owner" || role === "manager");
      // The prototype's: any change to the workspace sprints by this role.
      expect(proto.sprintChangesAllowed({}, { workspace: [] }, [], "u", role), role).toBe(sprintChangesAllowed(role));
    }
  });
  it("the completed sprint's record is the owner's (F21)", () => {
    for (const role of ROLES) expect(canSeeSprintStats(role), role).toBe(role === "owner");
  });
});

describe("drafts match the prototype", () => {
  const drafts = [
    null,
    { name: "", start: "2026-12-01", end: "2026-12-12" },
    { name: "S", start: "", end: "2026-12-12" },
    { name: "S", start: "2026-12-12", end: "2026-12-01" },
    { name: "S", start: "2026-12-01", end: "2027-06-01" },
    { name: "S", start: "2026-12-01", end: "2026-12-12" },
  ];
  it("sprintDraftError", () => {
    for (const d of drafts) expect(sprintDraftError(d), JSON.stringify(d)).toBe(proto.sprintDraftError(d));
  });
  it("newSprintDraft: after the last open sprint, else today; Sprint N", () => {
    const list = [
      { id: "a", status: "done", end: "2026-11-27" },
      { id: "b", status: "active", end: "2026-12-11" },
    ] as Sprint[];
    const settings = { workDays: [1, 2, 3, 4, 5], sprintDays: 10 };
    const ours = newSprintDraft(list, settings, "2026-11-30");
    expect(ours).toMatchObject({ name: "Sprint 3", start: "2026-12-14", days: 10 });
    expect(ours).toMatchObject(proto.newSprintDraft({ sprints: { workspace: list } }, settings, "2026-11-30"));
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
    // 100.4% shows as 100% (sprintRules.js:46 rounds); 100.6% shows as 101%.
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
