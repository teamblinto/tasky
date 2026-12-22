// What a card says about its AI run (ui/runs/runValues.ts), and which task
// changes ask before they cancel Claude's work (ui/tasks/taskActs.ts).
import { describe, expect, it, vi } from "vitest";
import { formatDateTime, formatTime } from "@/lib/dateFormat";
import { Store } from "@/lib/store";
import type { Task } from "@/lib/tasks";
import type { AiRunner, TaskRun } from "@/lib/workflow";
import type { Snapshot } from "@/server/snapshot";
import { panelTarget, runnerNotice, runOffers, runLabel } from "@/ui/runs/runValues";
import { taskActs } from "@/ui/tasks/taskActs";

const now = new Date(2026, 11, 22, 10, 0);
const at = new Date(2026, 11, 22, 14, 0);
const prefs = { time24: true };
const run = (state: TaskRun["state"], over: Partial<TaskRun> = {}): TaskRun => ({ id: "r1", state, wait: null, until: null, ...over });
const runner = (state: AiRunner["state"], until: Date | null = null): AiRunner => ({ state, until: until?.toISOString() ?? null, usage: [] });

describe("runLabel", () => {
  const limit = run("queued", { wait: "usage_limit", until: at.toISOString() });
  it.each<[string, TaskRun, AiRunner | null, string, string]>([
    ["awaiting a start", run("awaiting_start"), null, "Waiting for approval to start", "amber"],
    ["queued", run("queued"), runner("ok"), "Queued", "grey"],
    ["queued for the limit", limit, runner("ok"), "Waiting for Claude limit, resumes at 14:00", "grey"],
    ["queued while the runner is at its limit", run("queued"), runner("limit", at), "Waiting for Claude limit, resumes at 14:00", "grey"],
    ["a guest's run waiting for the limit", { ...limit, until: null }, null, "Waiting for Claude limit", "grey"],
    ["a runner at its limit without a time", run("queued"), runner("limit"), "Waiting for Claude limit", "grey"],
    ["a reset time that has passed", { ...limit, until: now.toISOString() }, null, "Waiting for Claude limit", "grey"],
    ["the daily limit", run("queued", { wait: "daily_limit", until: at.toISOString() }), runner("ok"), "Daily limit reached, starts tomorrow", "grey"],
    ["a retry", run("queued", { wait: "retry", until: at.toISOString() }), runner("ok"), "Trying again soon", "grey"],
    ["queued with the runner offline", run("queued"), runner("offline"), "Waiting for the AI runner", "grey"],
    ["queued with the runner signed out", run("queued"), runner("login"), "Waiting for the AI runner", "grey"],
    ["running", run("running"), runner("ok"), "Claude is working", "blue"],
    ["a question", run("awaiting_input"), null, "Claude has a question", "amber"],
    ["a result to approve", run("awaiting_approval"), null, "Needs approval", "amber"],
    ["failed", run("failed"), null, "Failed", "red"],
    ["cancelled", run("canceled"), null, "Cancelled", "grey"],
  ])("%s", (_name, r, ai, text, tone) => {
    expect(runLabel(r, ai, now, prefs)).toEqual({ text, tone });
  });

  it("writes the time in the person's format, with the date on another day", () => {
    expect(runLabel(limit, null, now).text).toBe(`Waiting for Claude limit, resumes at ${formatTime(at)}`);
    const later = new Date(2026, 11, 24, 9, 0);
    expect(runLabel({ ...limit, until: later.toISOString() }, null, now, prefs).text).toBe(
      `Waiting for Claude limit, resumes at ${formatDateTime(later, prefs, { style: "short", weekday: false, today: "2026-12-22" })}`,
    );
  });
});

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, projectId: "p1", parent: "", name: id, status: "progress", priority: "Normal", assignee: "", pm: "", dept: "",
  due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, sprintId: "", outOfSprint: "", outcome: null, completedAt: "", ...over,
});

describe("asking before Claude's work is cancelled", () => {
  /** `work` is being worked on, `idle` isn't, `top` has a worked-on subtask. */
  function setup(state: TaskRun["state"] = "running") {
    const snapshot = {
      workspace: { statuses: null },
      spaces: [], folders: [], sprints: [], projectStats: {},
      projects: [{ id: "p1", statuses: null }, { id: "p2", statuses: null }],
      tasks: {
        work: task("work", { run: run(state) }),
        idle: task("idle"),
        top: task("top"),
        sub: task("sub", { parent: "top", run: run(state) }),
      },
      membership: { priorityOrder: [], prefs: {} },
      settings: { subtaskLevels: null },
    } as unknown as Snapshot;
    const sent: { name: string; args: Record<string, unknown> }[] = [];
    const store = new Store<Snapshot, object>(snapshot, {}, async (name, args) => {
      sent.push({ name, args });
      return { ok: true, result: { tasks: [], removed: [] } };
    });
    const asked: (() => void)[] = [];
    const acts = taskActs(() => store.getView().server, (m) => store.mutate(m), (go) => void asked.push(go));
    return { acts, sent, asked, store };
  }
  type Acts = ReturnType<typeof setup>["acts"];

  it.each<[string, (acts: Acts, then: () => void) => void]>([
    ["a status change", (a, then) => a.update("work", { status: "review" }, then)],
    ["setStatus", (a, then) => a.setStatus("work", "done", then)],
    ["a move to another project", (a) => a.move("work", "p2")],
    ["a move of a task with a worked-on subtask", (a) => a.move("top", "p2")],
    ["becoming a subtask", (a) => a.setParent("work", "idle")],
    ["delete", (a) => a.remove("work")],
    ["delete of a task with a worked-on subtask", (a) => a.remove("top")],
  ])("asks before %s, and does it only when told to", (_name, change) => {
    const { acts, sent, asked, store } = setup();
    const before = store.getView().server;
    const then = vi.fn();
    change(acts, then);
    expect(asked).toHaveLength(1);
    expect(sent).toEqual([]);
    expect(store.getView().server).toBe(before);
    expect(then).not.toHaveBeenCalled();
    asked[0]();
    expect(sent).toHaveLength(1);
  });

  it.each<[string, (acts: Acts) => void]>([
    ["a field that isn't the status", (a) => a.update("work", { priority: "High" })],
    ["a rename", (a) => a.rename("work", "New name")],
    ["a subtask's status, seen from its parent", (a) => a.setStatus("top", "review")],
    ["a status change of a task nobody works on", (a) => a.setStatus("idle", "review")],
    ["a move of a task nobody works on", (a) => a.move("idle", "p2")],
    ["delete of a task nobody works on", (a) => a.remove("idle")],
  ])("doesn't ask for %s", (_name, change) => {
    const { acts, sent, asked } = setup();
    change(acts);
    expect(asked).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it.each<[string, (acts: Acts) => void]>([
    ["the same status", (a) => a.setStatus("work", "progress")],
    ["a status its project doesn't have", (a) => a.setStatus("work", "nope")],
    ["the same project", (a) => a.move("work", "p1")],
    ["the same parent", (a) => a.setParent("sub", "top")],
  ])("doesn't ask for %s, which changes nothing", (_name, change) => {
    const { acts, asked } = setup();
    change(acts);
    expect(asked).toEqual([]);
  });

  it.each<TaskRun["state"]>(["awaiting_start", "queued", "running", "awaiting_input", "awaiting_approval"])("asks while the run is %s", (state) => {
    const { acts, asked } = setup(state);
    acts.remove("work");
    expect(asked).toHaveLength(1);
  });

  it.each<TaskRun["state"]>(["failed", "canceled"])("doesn't ask once the run is %s", (state) => {
    const { acts, asked } = setup(state);
    acts.remove("work");
    expect(asked).toEqual([]);
  });

  it("sends the status the task had when the person moved it, so a move by Claude meanwhile is refused", () => {
    const { acts, sent, asked, store } = setup();
    acts.setStatus("work", "done");
    store.hydrate((s) => ({ ...s, tasks: { ...s.tasks, work: task("work", { status: "review" }) } }));
    asked[0]();
    expect(sent[0].args).toEqual({ id: "work", patch: { status: "done" }, from: "progress" });
  });
});

describe("panelTarget: which run the task's panel shows", () => {
  const old = (id: string, statusId: string) => ({ id, statusId, state: "succeeded" as const, startedBy: "u", createdAt: 1 });
  const target = (over: Partial<Parameters<typeof panelTarget>[0]>) => panelTarget({ topLevel: true, aiStage: false, status: "progress", run: undefined, runs: [], ...over });

  it("shows nothing without runs and outside an AI stage, and never on a subtask", () => {
    expect(target({})).toBeNull();
    expect(target({ runs: null })).toBeNull();
    expect(target({ topLevel: false, aiStage: true, run: run("running"), runs: [old("r1", "progress")] })).toBeNull();
  });

  it("waits for the detail before saying that there is no run", () => {
    expect(target({ aiStage: true, runs: null })).toBeNull();
    expect(target({ aiStage: true })).toEqual({ runId: null, runs: [] });
  });

  it("shows the card's run at once, before the detail has it", () => {
    expect(target({ run: run("running"), runs: null })).toEqual({ runId: "r1", runs: [] });
    expect(target({ run: run("running", { id: "new" }), runs: [old("r2", "review")] })?.runId).toBe("new");
  });

  it("in an AI stage shows that stage's newest run, else none", () => {
    const runs = [old("r3", "review"), old("r2", "progress"), old("r1", "progress")];
    expect(target({ aiStage: true, runs })?.runId).toBe("r2");
    expect(target({ aiStage: true, status: "plan", runs })?.runId).toBeNull();
    expect(target({ aiStage: true, run: run("failed", { id: "r2" }), runs })?.runId).toBe("r2");
  });

  it("outside an AI stage shows the newest run of all", () => {
    const runs = [old("r3", "review"), old("r2", "progress")];
    expect(target({ runs })?.runId).toBe("r3");
    // The card's run is an older one of the status the task is back in.
    expect(target({ run: run("failed", { id: "r2" }), runs })?.runId).toBe("r3");
  });
});

describe("runOffers: the buttons by state", () => {
  const request = (kind: "start" | "result" | "input") => ({ id: "q", kind, questions: [], changesLeft: 5 });
  const member = { member: true, retry: true };
  const none = { decide: null, cancel: false, retry: false };

  it.each<[TaskRun["state"], ReturnType<typeof request> | null, Partial<ReturnType<typeof runOffers>>]>([
    ["awaiting_start", request("start"), { decide: "start" }],
    ["awaiting_approval", request("result"), { decide: "result" }],
    ["awaiting_input", request("input"), { decide: "input" }],
    ["queued", null, { cancel: true }],
    ["running", null, { cancel: true }],
    ["succeeded", null, {}],
    ["failed", null, { retry: true }],
    ["canceled", null, { retry: true }],
  ])("%s", (state, req, offers) => {
    expect(runOffers({ state, request: req }, member)).toEqual({ ...none, ...offers });
  });

  it("offers a guest nothing, and no retry where the task can't start a run", () => {
    expect(runOffers({ state: "awaiting_approval", request: request("result") }, { member: false, retry: true })).toEqual(none);
    expect(runOffers({ state: "running", request: null }, { member: false, retry: true })).toEqual(none);
    expect(runOffers({ state: "failed", request: null }, { member: true, retry: false })).toEqual(none);
  });
});

describe("runnerNotice", () => {
  it("says that the runner is offline or signed out while a run waits for it", () => {
    for (const state of [null, "queued", "running"] as const) {
      expect(runnerNotice(runner("offline"), state)).toBe("The AI runner is offline");
      expect(runnerNotice(runner("login"), state)).toBe("Claude needs to be signed in again. Runs will continue after that.");
    }
    expect(runnerNotice(runner("offline"), "awaiting_input")).toBeNull();
    expect(runnerNotice(runner("offline"), "failed")).toBeNull();
    expect(runnerNotice(runner("ok"), "queued")).toBeNull();
    expect(runnerNotice(null, "queued")).toBeNull();
  });
});
