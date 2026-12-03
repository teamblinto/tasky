// The task-screen selectors' pieces that selector parity can't reach:
// AppRoot's guestNothing (not a renderVals field), the filter helpers, and
// nesting. The views themselves are checked against the prototype in
// parity/selectors/cases.ts (pnpm parity:selectors).
import { describe, expect, it } from "vitest";
import { DASH_FILTERS, DEFAULT_TASK_UI, dueFilterPasses, filterActive, LIST_FILTERS, nestTaskSelection, selectDashboard, taskStats } from "@/lib/selectors/tasks";
import type { Task } from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import { wsSettingsOf } from "@/lib/settings";

const t = (id: string, over: Partial<Task> = {}): Task => ({
  id, projectId: "p1", parent: "", name: id, status: "todo", priority: "Normal", assignee: "me", pm: "me", dept: "", due: "", start: "",
  startTime: "", time: "", estimate: {}, repeat: null, sprintId: "", outOfSprint: "", outcome: null, completedAt: "", ...over,
});

const empty = (role: "guest" | "member"): Snapshot => ({
  me: { id: "me", name: "Me", email: "", image: null },
  membership: { role, title: "", dept: "", profile: {}, prefs: {}, priorityOrder: [], timer: null },
  workspace: { id: "w", slug: "w", name: "W", company: "W", statuses: null, ownerId: "owner", logo: "" },
    wsSettings: wsSettingsOf({}),
    invites: [],
  settings: { defPrio: "Normal", depts: [], subtaskLevels: 3, work: {} },
  myWorkspaces: [], canCreateWorkspace: false, people: [], spaces: [], folders: [], projects: [], placeAccess: [], favorites: [], projectStats: {}, projectMembers: {}, tasks: {}, sprints: [], sprintTime: { daysOff: {}, ownMinutes: {} }, notes: {}, time: { entries: {}, pmEstimates: {} },
});

describe("task selectors", () => {
  it("guestNothing: a guest with no space, folder or project (AppRoot.jsx:77-81)", () => {
    expect(selectDashboard(empty("guest"), DEFAULT_TASK_UI, "2026-11-30").guestNothing).toBe(true);
    expect(selectDashboard(empty("member"), DEFAULT_TASK_UI, "2026-11-30").guestNothing).toBe(false);
  });
  it("due filters: overdue skips done; a custom range of one day; the hidden week option", () => {
    const today = "2026-11-30";
    expect(dueFilterPasses({ ...LIST_FILTERS, due: "overdue" }, { due: "2026-11-29", status: "done" }, today)).toBe(false);
    expect(dueFilterPasses({ ...LIST_FILTERS, due: "custom", from: "2026-12-01", to: "" }, { due: "2026-12-01", status: "todo" }, today)).toBe(true);
    expect(dueFilterPasses({ ...LIST_FILTERS, due: "week" }, { due: "2026-12-05", status: "todo" }, today)).toBe(true);
    expect(dueFilterPasses({ ...LIST_FILTERS, due: "none" }, { due: "", status: "todo" }, today)).toBe(true);
  });
  it("an active filter: due, a status turned off, a priority off; show-completed doesn't count on lists", () => {
    expect(filterActive(LIST_FILTERS, true, false)).toBe(false);
    expect(filterActive({ ...LIST_FILTERS, status: { ...LIST_FILTERS.status, done: true } }, true, false)).toBe(false);
    expect(filterActive({ ...LIST_FILTERS, sprint: "backlog" }, true, true)).toBe(true);
    expect(filterActive({ ...DASH_FILTERS, prio: { ...DASH_FILTERS.prio, Low: false } }, false, false)).toBe(true);
  });
  it("nests subtasks under a selected parent in the same project only", () => {
    const tasks = { a: t("a"), b: t("b", { parent: "a" }), c: t("c", { parent: "a", projectId: "p2" }), d: t("d", { parent: "b" }) };
    expect(nestTaskSelection(tasks, ["a", "b", "c", "d"]).map((x) => `${x.id}:${x.rootId}:${x.depth}`)).toEqual(["a:a:0", "b:a:1", "d:a:2", "c:c:0"]);
  });
  it("stats count top-level tasks assigned to me; done this week by completion day", () => {
    const tasks = {
      a: t("a", { due: "2026-11-30" }),
      b: t("b", { due: "2026-11-20" }),
      c: t("c", { status: "done", completedAt: "2026-11-30" }),
      d: t("d", { status: "done", completedAt: "2026-11-20" }),
      e: t("e", { parent: "a" }),
      f: t("f", { assignee: "" }),
    };
    expect(taskStats(tasks, "me", "2026-11-30")).toEqual({ open: 2, today: 1, overdue: 1, done: 1 });
  });
});
