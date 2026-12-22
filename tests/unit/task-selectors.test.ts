// The task-screen selectors' pieces: AppRoot's guestNothing (not a
// renderVals field), the filter helpers, and nesting.
import { describe, expect, it } from "vitest";
import { DASH_FILTERS, DEFAULT_TASK_UI, dueFilterPasses, filterActive, LIST_FILTERS, nestTaskSelection, selectDashboard, selectTaskList, taskStats } from "@/lib/selectors/tasks";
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
