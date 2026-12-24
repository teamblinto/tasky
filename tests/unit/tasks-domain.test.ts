// Task domain rules (lib/tasks.ts, lib/repeat.ts) and the optimistic applies
// that use them (lib/taskMutations.ts). The server runs the same functions
// (server/tasks.ts); tests/db/tasks.test.ts checks it against Postgres.
import { describe, expect, it, vi } from "vitest";
import { nextOccurrence, nextRepeat, normalizeRepeat } from "@/lib/repeat";
import { mergeTaskResult, TASK_APPLY, TASK_SCHEMAS, taskMutation, validStatusList } from "@/lib/taskMutations";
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
  // Own events are skipped: the card must get the run from the answer, or the next move doesn't ask.
  it("a status change, a new task and a move keep the run the server answers with", () => {
    const run = { id: "r", state: "queued" as const, wait: null, until: null };
    const before = snap([task("a", { run: { ...run, id: "old" } })]);
    for (const [m, after] of [
      [taskMutation("task.update", { id: "a", patch: { status: "progress" } }), task("a", { status: "progress", run })],
      [taskMutation("task.create", { id: "b", projectId: "p1", parent: "", name: "New", status: "progress", priority: "Normal", assignee: "me", pm: "me", dept: "", due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, descHtml: "", links: [] }), task("b", { status: "progress", run })],
      [taskMutation("task.move", { id: "a", projectId: "p2" }), task("a", { projectId: "p2", run })],
    ] as const) {
      expect(m.commit!(before, { tasks: [after], removed: [] }).tasks[after.id].run, m.name).toEqual(run);
    }
  });
  describe("duplicate", () => {
    const SPRINTS = [
      { id: "open", status: "planned", start: "2027-01-01", end: "2027-01-14" },
      { id: "old", status: "done", start: "2026-01-01", end: "2026-01-14" },
    ] as unknown as Snapshot["sprints"];
    const world = (over: Partial<Task> = {}, more: Task[] = []) =>
      snap([task("a", over), ...more], { sprints: SPRINTS, projectMembers: { p1: ["me", "you"] } });
    const copyOf = (s: Snapshot) => TASK_APPLY["task.duplicate"](s, { id: "a", newId: "copy000001" }).tasks.copy000001;
    const details = { priority: "High", assignee: "you", pm: "me", dept: "Design", due: "2027-02-03", start: "2027-02-01", startTime: "09:00", time: "17:30", estimate: { estimate: "2h" } };

    it("copies the details into a To Do task of its own, and nothing else", () => {
      const s = world({
        ...details, name: "Plan", sprintId: "open", status: "done", completedAt: "2027-02-02", outcome: true, repeat: { every: 1, unit: "week", ends: "never" },
        pmEstimate: "9h", pmEstimateDays: { "2027-02-01": 60 }, sprints: [{ id: "old", out: false, status: "done" }], run: { id: "r", state: "failed", wait: null, until: null } as Task["run"],
      }, [task("sub", { parent: "a" })]);
      const next = TASK_APPLY["task.duplicate"](s, { id: "a", newId: "copy000001" });
      expect(next.tasks.copy000001).toEqual(task("copy000001", { ...details, name: "Copy of Plan", sprintId: "open" }));
      expect(next.tasks.a).toBe(s.tasks.a);
      expect(Object.keys(next.tasks)).toEqual(["a", "sub", "copy000001"]);
      expect(next.projectStats.p1.tasks).toBe(3);
      expect(copyOf(world({ status: "blocked" })).status).toBe("todo");
    });
    it("keeps the name within 500 characters, without half an emoji at the end", () => {
      expect(copyOf(world({ name: "x".repeat(500) })).name).toBe("Copy of " + "x".repeat(492));
      expect(copyOf(world({ name: "x".repeat(491) + "😀" })).name).toBe("Copy of " + "x".repeat(491));
    });
    it("leaves out a completed sprint, a parent that is gone and people who can't open the project", () => {
      expect(copyOf(world({ sprintId: "old", parent: "gone", assignee: "left", pm: "left" }))).toEqual(task("copy000001", { name: "Copy of a", assignee: "", pm: "" }));
    });
    it("stays under its parent, and joins the parent's open sprint when it has none", () => {
      expect(copyOf(world({ parent: "p" }, [task("p", { sprintId: "open" })]))).toMatchObject({ parent: "p", sprintId: "open" });
    });
    it("does nothing the second time, or when the task is gone", () => {
      const once = TASK_APPLY["task.duplicate"](world(), { id: "a", newId: "copy000001" });
      expect(TASK_APPLY["task.duplicate"](once, { id: "a", newId: "copy000001" })).toBe(once);
      const s = world();
      expect(TASK_APPLY["task.duplicate"](s, { id: "gone", newId: "copy000001" })).toBe(s);
    });
    it("the task screens send it once with a new id, and say when it is saved", async () => {
      const mutate = vi.fn(() => Promise.resolve(true));
      const { id, saved } = taskActs(() => world(), mutate, (go) => go()).duplicate("a");
      expect(id).toMatch(/^[a-z0-9]{10}$/);
      expect(mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "task.duplicate", args: { id: "a", newId: id } }));
      expect(await saved).toBe(true);
    });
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
    const acts = taskActs(() => snap([task("a", { status: "review" })]), (m) => void sent.push(m.args), (go) => go());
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
    const acts = taskActs(() => store.getView().server, (m) => store.mutate(m), (go) => go());
    acts.setStatus("a", "review");
    await expect.poll(() => store.getView().sync.error).toBeTruthy();
    // Meanwhile somebody moved it on.
    store.hydrate(snap([task("a", { status: "done" })]));
    expect(await store.retry()).toBe(false);
    expect(sent).toEqual([1, 2].map(() => ({ id: "a", patch: { status: "review" }, from: "todo" })));
    expect(store.getView().server.tasks.a.status).toBe("done");
    expect(store.getView().sync).toMatchObject({ errorSource: "save", moved: true, pending: 1 });
    store.discard();
    expect(store.getView().sync).toMatchObject({ error: null, pending: 0 });
  });

  /** A store whose sends are answered by hand; the server refuses a status change as server/tasks.ts does in a workflow. */
  const board = (status = "todo") => {
    const server = { status };
    const sent: { args: { patch: { status: string }; from?: string | string[] }; answer: (how: "saved" | "lost" | "arrived" | "offline" | "refused") => void }[] = [];
    const store = new Store<Snapshot, object>(snap([task("a", { status })]), {}, (_name, args) => new Promise((resolve) => {
      const a = args as (typeof sent)[number]["args"];
      sent.push({
        args: a,
        answer: (how) => {
          if (how === "offline") return resolve({ ok: false, status: 0, error: "offline" });
          if (how === "lost") return resolve({ ok: false, status: 0, error: "network" });
          if (how === "refused") return resolve({ ok: false, status: 500, error: "server_error" });
          if (![a.from, a.patch.status].flat().includes(server.status)) return resolve({ ok: false, status: 409, error: "conflict" });
          server.status = a.patch.status;
          resolve(how === "arrived" ? { ok: false, status: 0, error: "network" } : { ok: true, result: null });
        },
      });
    }));
    const moves: Promise<boolean>[] = [];
    const acts = taskActs(() => store.getView().server, (m) => { const saved = store.mutate(m); moves.push(saved); return saved; }, (go) => go());
    /** Sends the kept changes again; the server gets each. */
    const retry = async () => {
      const n = sent.length;
      const done = store.retry();
      await expect.poll(() => sent.length).toBeGreaterThan(n);
      sent.slice(n).forEach((x) => x.answer("saved"));
      return done;
    };
    return { server, sent, store, moves, retry, move: (to: string) => acts.setStatus("a", to), shown: () => store.getView().server.tasks.a.status };
  };

  it("two quick moves that both got lost: Retry saves the last one", async () => {
    const b = board();
    b.move("progress");
    b.move("review");
    b.sent.forEach((x) => x.answer("lost"));
    await Promise.all(b.moves);
    expect(b.shown()).toBe("todo");
    expect(await b.retry()).toBe(true);
    expect(b.sent).toHaveLength(3);
    expect([b.server.status, b.shown()]).toEqual(["review", "review"]);
  });

  it("the first arrived without an answer and the second got lost: Retry saves the last one", async () => {
    const b = board();
    b.move("progress");
    b.move("review");
    b.sent[0].answer("arrived");
    b.sent[1].answer("lost");
    await Promise.all(b.moves);
    expect(b.server.status).toBe("progress");
    expect(await b.retry()).toBe(true);
    expect(b.server.status).toBe("review");
  });

  it("a move after one that got no answer is saved, whether that one had arrived or not", async () => {
    for (const how of ["arrived", "lost"] as const) {
      const b = board();
      b.move("progress");
      b.sent[0].answer(how);
      await b.moves[0];
      b.move("blocked");
      b.sent[1].answer("offline");
      await b.moves[1];
      b.move("review");
      b.sent[2].answer("saved");
      expect(await b.moves[2], how).toBe(true);
      expect(b.server.status).toBe("review");
      expect(b.store.hasUnsaved()).toBe(false);
    }
  });

  it("the second overtakes the first: it is saved, and the first doesn't undo it", async () => {
    const b = board();
    b.move("progress");
    b.move("review");
    b.sent[1].answer("saved");
    b.sent[0].answer("saved");
    await Promise.all(b.moves);
    expect([b.server.status, b.shown(), b.store.hasUnsaved()]).toEqual(["review", "review", false]);
  });

  it("a real conflict is still refused after two moves", async () => {
    const b = board();
    b.move("progress");
    b.move("review");
    b.sent.forEach((x) => x.answer("lost"));
    await Promise.all(b.moves);
    b.server.status = "done";
    expect(await b.retry()).toBe(false);
    expect(b.server.status).toBe("done");
  });

  it("takes over nothing from a change that surely didn't arrive, or once the task was seen elsewhere", async () => {
    // Never left the browser: the task can't be in "progress" because of it.
    const off = board();
    off.move("progress");
    off.sent[0].answer("offline");
    await off.moves[0];
    off.move("review");
    expect(off.sent[1].args.from).toBe("todo");
    // Refused.
    const no = board();
    no.move("progress");
    no.sent[0].answer("refused");
    await no.moves[0];
    no.move("review");
    expect(no.sent[1].args.from).toBe("todo");
    // Refused, but an earlier try may have arrived.
    const maybe = board();
    maybe.move("progress");
    maybe.sent[0].answer("lost");
    await maybe.moves[0];
    const again = maybe.store.retry();
    maybe.sent[1].answer("refused");
    await again;
    maybe.move("review");
    expect(maybe.sent[2].args.from).toEqual(["todo", "progress"]);
    // Somebody moved it, and the person saw that before moving it again.
    const seen = board();
    seen.move("progress");
    seen.sent[0].answer("lost");
    await seen.moves[0];
    seen.store.hydrate(snap([task("a", { status: "blocked" })]));
    seen.move("review");
    expect(seen.sent[1].args.from).toBe("blocked");
  });

  it("takes nothing over from a failed move when it starts where that one was going, as somebody else moved it there", async () => {
    const b = board();
    const lose = async (to: string) => {
      b.move(to);
      b.sent.at(-1)!.answer("lost");
      await b.moves.at(-1);
    };
    const others = (status: string) => {
      b.server.status = status;
      b.store.hydrate(snap([task("a", { status })]));
    };
    await lose("progress");
    others("progress");
    await lose("review");
    expect(b.sent[1].args.from).toBe("progress");
    // Back where the first move started: the person moved it from In Progress, so Retry is refused.
    others("todo");
    expect(await b.retry()).toBe(false);
    expect(b.server.status).toBe("todo");
  });

  it("another task's unsaved move, or another field, plays no part", async () => {
    const sent: Record<string, unknown>[] = [];
    const store = new Store<Snapshot, object>(snap([task("a"), task("b")]), {}, async (_n, args) => (sent.push(args), { ok: false, status: 0, error: "network" }));
    const acts = taskActs(() => store.getView().server, (m) => store.mutate(m), (go) => go());
    acts.setStatus("b", "progress");
    acts.rename("a", "Other");
    acts.setStatus("a", "review");
    expect(sent[2]).toMatchObject({ id: "a", from: "todo" });
  });

  it("from may be a status or a list of up to 50", () => {
    const ok = (from: unknown) => TASK_SCHEMAS["task.update"].safeParse({ id: "a", patch: { status: "done" }, from }).success;
    expect([undefined, "todo", ["todo"], Array(50).fill("x")].map(ok)).toEqual([true, true, true, true]);
    expect([[], "", [""], Array(51).fill("x"), ["x".repeat(41)], [1], null].map(ok)).toEqual(Array(7).fill(false));
  });
});
