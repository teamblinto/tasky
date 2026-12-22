// Task domain rules (lib/tasks.ts, lib/repeat.ts) and the optimistic applies
// that use them (lib/taskMutations.ts). The server runs the same functions
// (server/tasks.ts); tests/db/tasks.test.ts checks it against Postgres.
import { describe, expect, it } from "vitest";
import { nextOccurrence, nextRepeat, normalizeRepeat } from "@/lib/repeat";
import { mergeTaskResult, TASK_APPLY, TASK_SCHEMAS, validStatusList } from "@/lib/taskMutations";
import {
  canNestUnder,
  DEFAULT_STATUSES,
  normalizeStatusList,
  projectStatuses,
  sortStatuses,
  statusForPlacement,
  statusGroupOf,
  subtaskLevelLimit,
  subtreeIds,
  taskLevel,
  withOpenSprint,
  withOutOfSprint,
  withParentSprint,
  type Status,
  type Task,
} from "@/lib/tasks";
import type { Snapshot } from "@/server/snapshot";
import { wsSettingsOf } from "@/lib/settings";
import { Store } from "@/lib/store";
import { taskActs } from "@/ui/tasks/taskActs";

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  projectId: "p1",
  parent: "",
  name: id,
  status: "todo",
  priority: "Normal",
  assignee: "me",
  pm: "me",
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

const CUSTOM: Status[] = [
  { id: "todo", name: "To Do", color: "#9CA3AF" },
  { id: "qa", name: "QA", color: "#0091FF", group: "active" },
  { id: "done", name: "Complete", color: "#22C55E" },
];

function snap(tasks: Task[], over: Partial<Snapshot> = {}): Snapshot {
  return {
    me: { id: "me", name: "Me", email: "me@x", image: null },
    membership: { role: "member", title: "", dept: "", profile: {}, prefs: {}, priorityOrder: [], timer: null },
    workspace: { id: "w", slug: "w", name: "W", company: "W", statuses: null, ownerId: "owner", logo: "" },
    wsSettings: wsSettingsOf({}),
    invites: [],
    settings: { defPrio: "Normal", depts: [], subtaskLevels: 3, work: {} },
    myWorkspaces: [],
    canCreateWorkspace: false,
    pushKey: null,
    aiRunner: null,
    people: [],
    spaces: [{ id: "s1", name: "S", position: 0, statuses: null }],
    folders: [{ id: "f1", spaceId: "s1", name: "F", position: 0, statuses: CUSTOM }],
    projects: [
      { id: "p1", spaceId: "s1", folderId: null, name: "P1", position: 0, statuses: null, workflow: null },
      { id: "p2", spaceId: "s1", folderId: "f1", name: "P2", position: 1, statuses: null, workflow: null },
    ],
    placeAccess: [],
    favorites: [],
    projectStats: { p1: { tasks: 0, notes: 0 }, p2: { tasks: 0, notes: 0 } },
    projectMembers: {},
    tasks: Object.fromEntries(tasks.map((t) => [t.id, t])),
    sprints: [],
    sprintTime: { daysOff: {}, ownMinutes: {} },
    notes: {},
    time: { entries: {}, pmEstimates: {} },
    ...over,
  };
}

describe("statuses (model/statuses.js)", () => {
  it("orders by category with To Do first, keeping relative order", () => {
    const list = sortStatuses([{ id: "done" }, { id: "x", group: "notstarted" }, { id: "todo" }, { id: "progress" }]);
    expect(list.map((s) => s.id)).toEqual(["todo", "x", "progress", "done"]);
  });
  it("unknown categories are Active; only Complete is Done", () => {
    expect(statusGroupOf({ id: "x", group: "closed" })).toBe("active");
    expect(statusGroupOf({ id: "x", group: "weird" })).toBe("active");
    expect(statusGroupOf({ id: "done" })).toBe("closed");
  });
  it("renames an old Done to Complete and marks built-ins and locks", () => {
    const [done] = normalizeStatusList([{ id: "done", name: "Done", color: "#9CA3AF" }]);
    expect(done).toMatchObject({ name: "Complete", builtin: true, locked: true, group: "closed" });
  });
  it("inherits project → folder → space → workspace → defaults", () => {
    const s = snap([]);
    const places = { workspaceStatuses: s.workspace.statuses, spaces: s.spaces, folders: s.folders, projects: s.projects };
    expect(projectStatuses(places, "p1")).toBe(DEFAULT_STATUSES);
    expect(projectStatuses(places, "p2")).toBe(CUSTOM);
    const own: Status[] = [CUSTOM[0], CUSTOM[2]];
    expect(projectStatuses({ ...places, projects: places.projects.map((p) => (p.id === "p2" ? { ...p, statuses: own } : p)) }, "p2")).toBe(own);
    expect(projectStatuses({ ...places, workspaceStatuses: own }, "p1")).toBe(own);
  });
  it("a new or moved task with an unknown status starts in To Do", () => {
    expect(statusForPlacement("review", CUSTOM)).toBe("todo");
    expect(statusForPlacement("qa", CUSTOM)).toBe("qa");
  });
  it("a valid list has To Do and Complete, unique ids, nothing else in Done", () => {
    expect(validStatusList(DEFAULT_STATUSES)).toBe(true);
    expect(validStatusList(DEFAULT_STATUSES.filter((s) => s.id !== "todo"))).toBe(false);
    expect(validStatusList([...DEFAULT_STATUSES, DEFAULT_STATUSES[1]])).toBe(false);
    expect(validStatusList([...DEFAULT_STATUSES, { id: "x", name: "X", color: "#9CA3AF", group: "closed" }])).toBe(false);
  });
});

describe("subtask depth (links.js:172-256, TM:916-935)", () => {
  // a → b → c (c is level 2).
  const tasks = { a: task("a"), b: task("b", { parent: "a" }), c: task("c", { parent: "b" }), d: task("d"), e: task("e", { parent: "d" }) };
  it("clamps the limit to 1–5, default 3", () => {
    expect([subtaskLevelLimit(undefined), subtaskLevelLimit(0), subtaskLevelLimit(9), subtaskLevelLimit("2")]).toEqual([3, 1, 5, 2]);
  });
  it("counts levels and subtrees", () => {
    expect(taskLevel(tasks, "c")).toBe(2);
    expect(subtreeIds(tasks, "a").sort()).toEqual(["a", "b", "c"]);
  });
  it("a new subtask fits under level < limit only", () => {
    expect(canNestUnder({ ...tasks, n: task("n") }, "n", "c", 3)).toBe(true);
    expect(canNestUnder({ ...tasks, n: task("n") }, "n", "c", 2)).toBe(false);
  });
  it("a task with its own subtasks counts them", () => {
    expect(canNestUnder(tasks, "d", "b", 3)).toBe(true); // d at 2, e at 3
    expect(canNestUnder(tasks, "d", "c", 3)).toBe(false); // e would be at 4
  });
  it("never under itself or its own subtree", () => {
    expect(canNestUnder(tasks, "a", "c", 5)).toBe(false);
    expect(canNestUnder(tasks, "a", "a", 5)).toBe(false);
  });
});

describe("sprints (sprints.js withParentSprints / withOutOfSprint)", () => {
  const sprints = [
    { id: "s-active", status: "active", start: "2026-11-23", end: "2026-12-04" },
    { id: "s-done", status: "done", start: "2026-11-01", end: "2026-11-20" },
  ];
  it("a new subtask joins its parent's open sprint", () => {
    expect(withParentSprint(task("n", { parent: "a" }), { sprintId: "s-active" }, sprints).sprintId).toBe("s-active");
    expect(withParentSprint(task("n", { parent: "a" }), { sprintId: "s-done" }, sprints).sprintId).toBe("");
    expect(withParentSprint(task("n", { parent: "a", sprintId: "own" }), { sprintId: "s-active" }, sprints).sprintId).toBe("own");
  });
  it("an open task in no sprint inside the active sprint's dates is unplanned work", () => {
    expect(withOutOfSprint(task("n", { due: "2026-12-01" }), undefined, sprints).outOfSprint).toBe("s-active");
    expect(withOutOfSprint(task("n", { due: "2026-12-10" }), undefined, sprints).outOfSprint).toBe("");
    expect(withOutOfSprint(task("n", { due: "2026-12-01", status: "done" }), undefined, sprints).outOfSprint).toBe("");
  });
  it("joining a sprint clears the mark; moving the dates out clears it", () => {
    expect(withOutOfSprint(task("n", { sprintId: "s-active", outOfSprint: "s-active" }), undefined, sprints).outOfSprint).toBe("");
    const before = task("n", { due: "2026-12-01", outOfSprint: "s-active" });
    expect(withOutOfSprint({ ...before, due: "2026-12-20" }, before, sprints).outOfSprint).toBe("");
  });
  it("a completed sprint's mark stays when the dates move", () => {
    const before = task("n", { due: "2026-11-10", outOfSprint: "s-done" });
    expect(withOutOfSprint({ ...before, due: "2026-12-20" }, before, sprints).outOfSprint).toBe("s-done");
  });
  it("a repeat's next copy keeps an open sprint, never a completed one's record", () => {
    const sprintsOf = [{ id: "s-done", out: true, status: "done" }];
    expect(withOpenSprint(task("n", { sprintId: "s-active" }), sprints).sprintId).toBe("s-active");
    expect(withOpenSprint(task("n", { sprintId: "s-done", sprints: sprintsOf }), sprints)).toMatchObject({ sprintId: "", outOfSprint: "", sprints: undefined });
    expect(withOpenSprint(task("n", { outOfSprint: "s-done" }), sprints).outOfSprint).toBe("");
  });
  it("nothing without an active sprint, or when restoring", () => {
    expect(withOutOfSprint(task("n", { due: "2026-12-01" }), undefined, [sprints[1]]).outOfSprint).toBe("");
    expect(withOutOfSprint(task("n", { due: "2026-12-01" }), undefined, sprints, true).outOfSprint).toBe("");
  });
});

describe("repeats (TM.nextOccurrence, lib/tasks.js nextRepeat)", () => {
  it("normalises legacy strings", () => {
    expect(normalizeRepeat("weekdays")).toMatchObject({ unit: "day", skipWk: true, every: 1 });
    expect(normalizeRepeat("")).toBeNull();
  });
  it("months keep the day of the month (Jan 31 → Feb 28 → Mar 31)", () => {
    const rule = normalizeRepeat({ unit: "month", every: 1 })!;
    const feb = nextRepeat("2027-01-31", rule);
    expect(feb).toEqual({ date: "2027-02-28", day: 31, at: "2027-02-28" });
    expect(nextRepeat(feb.date, { ...rule, day: feb.day, at: feb.at }).date).toBe("2027-03-31");
  });
  it("skip weekends moves to Monday", () => {
    expect(nextRepeat("2026-12-04", normalizeRepeat({ unit: "day", every: 1, skipWk: true })!).date).toBe("2026-12-07");
  });
  it("copy mode: the task stops repeating and a To Do copy moves on", () => {
    const t = task("t", { status: "done", due: "2026-12-01", start: "2026-11-30", repeat: { unit: "week", every: 1 }, completedAt: "2026-12-01" });
    const rp = nextOccurrence(t, "2026-12-01")!;
    expect(rp.task.repeat).toBeNull();
    expect(rp.copy).toMatchObject({ status: "todo", due: "2026-12-08", start: "2026-12-07", completedAt: "", repeat: { done: 1 } });
  });
  it("reopen mode: the same task moves on, with lastDone", () => {
    const t = task("t", { status: "done", due: "2026-12-01", repeat: { unit: "day", every: 2, mode: "reopen" } });
    const rp = nextOccurrence(t, "2026-12-01")!;
    expect(rp.copy).toBeNull();
    expect(rp.task).toMatchObject({ status: "todo", due: "2026-12-03", lastDone: "2026-12-01" });
  });
  it("a count that is used up ends the repeat", () => {
    const t = task("t", { status: "done", due: "2026-12-01", repeat: { unit: "day", every: 1, ends: "count", count: 2, done: 2 } });
    expect(nextOccurrence(t, "2026-12-01")).toEqual({ task: { ...t, repeat: null }, copy: null });
  });
});

describe("optimistic applies (lib/taskMutations.ts)", () => {
  it("every schema is strict", () => {
    for (const schema of Object.values(TASK_SCHEMAS)) expect(schema.safeParse({ ...({} as object), extra: 1 }).success).toBe(false);
  });
  it("create puts an unknown status in To Do and counts the task", () => {
    const s = TASK_APPLY["task.create"](snap([]), {
      id: "abcdefghij", projectId: "p2", parent: "", name: "  New ", status: "review", priority: "High", assignee: "me", pm: "me",
      dept: "", due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, descHtml: "", links: [],
    });
    expect(s.tasks.abcdefghij).toMatchObject({ name: "New", status: "todo", projectId: "p2" });
    expect(s.projectStats.p2.tasks).toBe(1);
  });
  it("create can put the task in an open sprint, never a done or unknown one", () => {
    const sprints = [
      { id: "s-open", name: "Open", goal: "", status: "planned", start: "2026-12-07", end: "2026-12-18", createdAt: 1 },
      { id: "s-done", name: "Done", goal: "", status: "done", start: "2026-11-01", end: "2026-11-14", createdAt: 0 },
    ] as Snapshot["sprints"];
    const base = snap([], { sprints });
    const args = {
      id: "abcdefghij", projectId: "p1", parent: "", name: "New", status: "todo", priority: "Normal" as const, assignee: "me", pm: "me",
      dept: "", due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, descHtml: "", links: [],
    };
    expect(TASK_APPLY["task.create"](base, { ...args, sprintId: "s-open" }).tasks.abcdefghij).toMatchObject({ sprintId: "s-open", outOfSprint: "" });
    expect(TASK_APPLY["task.create"](base, { ...args, sprintId: "" }).tasks.abcdefghij.sprintId).toBe("");
    expect(TASK_APPLY["task.create"](base, args).tasks.abcdefghij.sprintId).toBe("");
    expect(TASK_APPLY["task.create"](base, { ...args, sprintId: "s-done" })).toBe(base);
    expect(TASK_APPLY["task.create"](base, { ...args, sprintId: "nosuchspr1" })).toBe(base);
    expect(TASK_SCHEMAS["task.create"].safeParse({ ...args, sprintId: "s-open" }).success).toBe(true);
  });
  it("update undoes a status the project doesn't have", () => {
    const s = TASK_APPLY["task.update"](snap([task("a", { projectId: "p2" })]), { id: "a", patch: { status: "review" } });
    expect(s.tasks.a.status).toBe("todo");
  });
  it("completing sets the day and, for a repeat, adds the copy under copyId", () => {
    const s = TASK_APPLY["task.update"](snap([task("a", { due: "2026-12-01", repeat: { unit: "week", every: 1 } })]), { id: "a", patch: { status: "done" }, copyId: "copy000001" });
    expect(s.tasks.a.status).toBe("done");
    expect(s.tasks.a.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(s.tasks.a.repeat).toBeNull();
    expect(s.tasks.copy000001).toMatchObject({ id: "copy000001", status: "todo", due: "2026-12-08" });
  });
  it("move takes subtasks along, makes the task top-level and resets unknown statuses", () => {
    const s = TASK_APPLY["task.move"](snap([task("a", { parent: "x", status: "review" }), task("b", { parent: "a", status: "progress" }), task("x")]), { id: "a", projectId: "p2" });
    expect(s.tasks.a).toMatchObject({ projectId: "p2", parent: "", status: "todo" });
    expect(s.tasks.b).toMatchObject({ projectId: "p2", parent: "a", status: "todo" });
    expect(s.tasks.x.projectId).toBe("p1");
  });
  it("delete removes the subtree and drops it from the Priority List", () => {
    const base = snap([task("a"), task("b", { parent: "a" }), task("c")]);
    const s = TASK_APPLY["task.delete"]({ ...base, membership: { ...base.membership, priorityOrder: ["b", "c"] } }, { id: "a" });
    expect(Object.keys(s.tasks)).toEqual(["c"]);
    expect(s.membership.priorityOrder).toEqual(["c"]);
  });
  it("setParent refuses another project's task and a too-deep nest", () => {
    const base = snap([task("a"), task("b", { projectId: "p2" }), task("c")]);
    expect(TASK_APPLY["task.setParent"](base, { id: "a", parent: "b" })).toBe(base);
    const deep = snap([task("a"), task("b", { parent: "a" }), task("c", { parent: "b" }), task("d")], { settings: { defPrio: "Normal", depts: [], subtaskLevels: 2, work: {} } });
    expect(TASK_APPLY["task.setParent"](deep, { id: "d", parent: "c" })).toBe(deep);
    expect(TASK_APPLY["task.setParent"](base, { id: "a", parent: "c" }).tasks.a.parent).toBe("c");
  });
  it("a new status list sends tasks whose status left it to To Do", () => {
    const s = TASK_APPLY["statuses.set"](snap([task("a", { status: "review" }), task("b", { status: "progress", projectId: "p2" })]), {
      placeType: "space",
      placeId: "s1",
      statuses: DEFAULT_STATUSES.filter((x) => x.id !== "review"),
    });
    expect(s.tasks.a.status).toBe("todo");
    expect(s.spaces[0].statuses?.map((x) => x.id)).not.toContain("review");
  });
  it("the committed rows replace the optimistic ones", () => {
    const s = mergeTaskResult(snap([task("a"), task("b")]), { tasks: [task("a", { name: "server" })], removed: ["b"] });
    expect(s.tasks.a.name).toBe("server");
    expect(s.tasks.b).toBeUndefined();
  });
});

describe("a status change says where the task was (Retry saving)", () => {
  it("sends the status shown before it, and nothing for other fields", () => {
    const sent: Record<string, unknown>[] = [];
    const acts = taskActs(() => snap([task("a", { status: "review" })]), (m) => void sent.push(m.args));
    acts.setStatus("a", "done");
    acts.rename("a", "Other");
    expect(sent).toEqual([{ id: "a", patch: { status: "done" }, from: "review" }, { id: "a", patch: { name: "Other" } }]);
    for (const args of sent) expect(TASK_SCHEMAS["task.update"].safeParse(args).success).toBe(true);
  });

  it("Retry sends the same change, also after a refusal, and Discard ends it", async () => {
    const sent: unknown[] = [];
    const store = new Store<Snapshot, object>(snap([task("a", { status: "todo" })]), {}, async (_name, args) => {
      sent.push(args);
      return sent.length === 1 ? { ok: false, status: 0, error: "network" } : { ok: false, status: 409, error: "conflict" };
    });
    const acts = taskActs(() => store.getView().server, (m) => store.mutate(m));
    acts.setStatus("a", "review");
    await expect.poll(() => store.getView().sync.error).toBeTruthy();
    // Meanwhile somebody moved it on.
    store.hydrate(snap([task("a", { status: "done" })]));
    expect(await store.retry()).toBe(false);
    expect(sent).toEqual([1, 2].map(() => ({ id: "a", patch: { status: "review" }, from: "todo" })));
    expect(store.getView().server.tasks.a.status).toBe("done");
    expect(store.getView().sync).toMatchObject({ errorSource: "save", pending: 1 });
    store.discard();
    expect(store.getView().sync).toMatchObject({ error: null, pending: 0 });
  });
});
