// The task-screen selectors' pieces: AppRoot's guestNothing (not a
// renderVals field), the filter helpers, and nesting.
import { describe, expect, it } from "vitest";
import { DASH_FILTERS, DEFAULT_TASK_UI, dueFilterPasses, filterActive, LIST_FILTERS, nestTaskSelection, selectDashboard, selectTaskList, taskStats, projectView, workflowAccess } from "@/lib/selectors/tasks";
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
    aiRunner: null,
  settings: { defPrio: "Normal", depts: [], subtaskLevels: 3, work: {} },
  myWorkspaces: [], canCreateWorkspace: false,
    pushKey: null, people: [], spaces: [], folders: [], projects: [], placeAccess: [], favorites: [], projectStats: {}, projectMembers: {}, tasks: {}, sprints: [], sprintTime: { daysOff: {}, ownMinutes: {} }, notes: {}, time: { entries: {}, pmEstimates: {} },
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
  it("My Tasks and Managed by Me show only the statuses their tasks are in; a project keeps its empty ones", () => {
    const tasks = { a: t("a", { status: "progress" }), b: t("b", { status: "review", assignee: "you" }), c: t("c", { status: "blocked", assignee: "you", pm: "you" }) };
    const list = (page: string, over: Partial<typeof DEFAULT_TASK_UI> = {}) => selectTaskList({ ...empty("member"), tasks }, { ...DEFAULT_TASK_UI, page, projectId: page === "project" ? "p1" : null, ...over }, "2026-11-30")!;
    for (const [page, status] of [["mytasks", "progress"], ["managing", "review"]]) {
      const l = list(page);
      expect(l.groups.map((g) => g.key)).toEqual([`st-${status}`]);
      expect(l.boardGroups.map((g) => g.key)).toEqual([`st-${status}`]);
      expect(l.usedStatuses).toEqual([status]);
    }
    expect(list("mytasks", { mtQuery: "nothing" })).toMatchObject({ groups: [], empty: true, usedStatuses: ["progress"] });
    expect(list("project").groups.map((g) => g.key)).toEqual(expect.arrayContaining(["st-todo", "st-progress", "st-review", "st-blocked"]));
  });
  it("same-named statuses of different projects are one, except on a project's own page", () => {
    const st = (id: string, name: string) => ({ id, name, color: "#0091FF", group: "active" as const });
    const project = (id: string, statuses: ReturnType<typeof st>[]) => ({ id, spaceId: "s", folderId: null, name: id, position: 0, statuses });
    const snap = {
      ...empty("member"),
      spaces: [{ id: "s", name: "S", position: 0, statuses: null }],
      projects: [project("p1", [st("d1", "Design"), st("w1", "Writing")]), project("p2", [st("d2", " design")])],
      tasks: { a: t("a", { status: "d1" }), b: t("b", { status: "d2", projectId: "p2" }) },
    } as unknown as Snapshot;
    const list = selectTaskList(snap, { ...DEFAULT_TASK_UI, page: "mytasks" }, "2026-11-30")!;
    expect(list.groups.map((g) => [g.label, g.count, g.statusIds])).toEqual([["Design", 2, ["d1", "d2"]]]);
    expect(list.usedStatuses).toEqual(["d1"]);
    const only1 = { ...LIST_FILTERS, status: { ...LIST_FILTERS.status, d2: false } };
    expect(selectTaskList(snap, { ...DEFAULT_TASK_UI, page: "mytasks", mtFilters: only1 }, "2026-11-30")!.groups.map((g) => g.count)).toEqual([1]);
    expect(selectTaskList(snap, { ...DEFAULT_TASK_UI, page: "project", projectId: "p2" }, "2026-11-30")!.groups.map((g) => g.statusIds)).toEqual([["d2"]]);
    const dash = selectDashboard(snap, DEFAULT_TASK_UI, "2026-11-30");
    expect(dash.groups.map((g) => [g.label, g.count])).toEqual([["Design", 2]]);
    expect(dash.usedStatuses).toEqual(["d1"]);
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

describe("workflow view", () => {
  const st = (id: string, name: string, group: "notstarted" | "active" | "closed" = "active") => ({ id, name, color: "#0091FF", group });
  const statuses = [st("todo", "To Do", "notstarted"), st("plan", "Plan"), st("progress", "In Progress"), st("blocked", "Blocked"), st("done", "Complete", "closed")];
  const snap = (role: "owner" | "manager" | "member" | "guest", workflow: Snapshot["projects"][number]["workflow"], tasks: Record<string, Task> = {}): Snapshot => {
    const base = empty("member");
    return {
      ...base,
      membership: { ...base.membership, role },
      spaces: [{ id: "s", name: "S", position: 0, statuses: null }],
      projects: [{ id: "p1", spaceId: "s", folderId: null, name: "P", position: 0, statuses, workflow }],
      tasks,
    };
  };
  const on = { enabled: true, stages: { plan: "ai" as const, blocked: "off_path" as const } };
  const ui = { ...DEFAULT_TASK_UI, page: "project", projectId: "p1", mtView: { project: "workflow" as const, mytasks: "workflow" as const } };
  const select = (s: Snapshot, over: Partial<typeof DEFAULT_TASK_UI> = {}) => selectTaskList(s, { ...ui, ...over }, "2026-11-30")!;
  const tasks = { a: t("a", { status: "plan", priority: "High" }), d: t("d", { status: "done" }) };

  it("shows every stage in list order, also empty ones, grouped by status whatever the group setting is", () => {
    for (const group of ["status", "priority", "assignee", "due"]) {
      const l = select(snap("member", on, tasks), { mtGroupBy: { project: group } });
      expect(l).toMatchObject({ view: "workflow", isBoard: true, isList: false, workflowSetup: false, groupBy: "status", groupActive: false, boardByStatus: true, boardDrag: true });
      expect(l.boardGroups.map((g) => [g.label, g.modeLabel, g.count])).toEqual([
        ["To Do", "Manual", 0],
        ["Plan", "AI", 1],
        ["In Progress", "Manual", 0],
        ["Blocked", "Off path", 0],
        ["Complete", "Manual", 0],
      ]);
    }
  });

  it("keeps every column when a status is filtered out; Complete's tasks follow show completed", () => {
    const status = { ...LIST_FILTERS.status, plan: false };
    const l = select(snap("member", on, tasks), { pjFilters: { ...LIST_FILTERS, status } });
    expect(l.boardGroups.map((g) => g.key)).toEqual(["st-todo", "st-plan", "st-progress", "st-blocked", "st-done"]);
    expect(l).toMatchObject({ empty: true, emptyTitle: "No tasks found" });
    const done = select(snap("member", on, tasks), { pjFilters: { ...LIST_FILTERS, status: { ...LIST_FILTERS.status, done: true } } });
    expect(done.boardGroups.at(-1)!.rows.map((r) => r.id)).toEqual(["d"]);
  });

  it("with no tasks, shows all columns and the Board's empty text", () => {
    const l = select(snap("member", on));
    expect(l.boardGroups).toHaveLength(5);
    expect(l).toMatchObject({ empty: true, emptyTitle: "No tasks in this project yet" });
  });

  it("without a workflow, a member or guest sees the Board and a manager or owner the setup; the choice stays stored", () => {
    for (const workflow of [null, { enabled: false, stages: {} }]) {
      for (const role of ["member", "guest"] as const) {
        const l = select(snap(role, workflow, tasks));
        expect(l).toMatchObject({ view: "board", isBoard: true, workflowSetup: false });
        expect(l.boardGroups.map((g) => g.modeLabel)).toEqual(["", "", "", ""]);
      }
      for (const role of ["manager", "owner"] as const) {
        expect(select(snap(role, workflow, tasks))).toMatchObject({ view: "workflow", workflowSetup: true, isBoard: false, isList: false });
      }
    }
  });

  it("is never a My Tasks or Managed by Me view", () => {
    for (const page of ["mytasks", "managing"]) {
      const l = select(snap("owner", on, tasks), { page, mtView: { mytasks: "workflow", managing: "workflow" } });
      expect(l).toMatchObject({ view: "list", isList: true, workflowSetup: false });
    }
  });

  it("a project's view is the stored one, the Board for a workflow view that isn't offered, else the List", () => {
    expect(projectView("workflow", { offered: true })).toBe("workflow");
    expect(projectView("workflow", { offered: false })).toBe("board");
    expect(projectView("board", { offered: false })).toBe("board");
    expect(projectView(undefined, { offered: true })).toBe("list");
  });

  it("offers the view when the workflow is on, or to someone who can edit the statuses", () => {
    expect(workflowAccess(snap("member", on), "p1")).toEqual({ on: true, canSetUp: false, offered: true });
    expect(workflowAccess(snap("member", null), "p1")).toEqual({ on: false, canSetUp: false, offered: false });
    expect(workflowAccess(snap("manager", null), "p1")).toEqual({ on: false, canSetUp: true, offered: true });
    expect(workflowAccess(snap("owner", null), "gone")).toEqual({ on: false, canSetUp: false, offered: false });
  });
});
