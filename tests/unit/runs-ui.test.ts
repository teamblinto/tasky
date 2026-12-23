// What a card says about its AI run (ui/runs/runValues.ts), and which task
// changes ask before they cancel Claude's work (ui/tasks/taskActs.ts).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { formatDateTime, formatTime } from "@/lib/dateFormat";
import { markdownToHtml, onlyRepoLinks } from "@/lib/richText";
import { Store } from "@/lib/store";
import type { Task } from "@/lib/tasks";
import type { AiRunner, TaskRun } from "@/lib/workflow";
import type { Snapshot } from "@/server/snapshot";
import type { RunEventsPage } from "@/lib/workflow";
import { addToFeed, changeView, EMPTY_FEED, feedStart, limitLine, movingTask, ownMove, panelTarget, runnerNotice, runOffers, runLabel, usageLine } from "@/ui/runs/runValues";
import { ChangeBox } from "@/ui/runs/ChangeBox";
import type { DetailRepo } from "@/lib/taskDetail";
import { Decision } from "@/ui/runs/RunPanel";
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

type Ev = RunEventsPage["events"][number];
const tool = (seq: number, toolId: string, state: "started" | "done" | "failed", label = "Read a file", detail = "notes.md"): Ev => ({ seq, at: 0, kind: "tool", payload: { toolId, label, detail, state } });
const said = (seq: number, kind: "message" | "thinking" | "note" | "human" | "progress", text: string): Ev => ({ seq, at: 0, kind, payload: { text } });

describe("the feed", () => {
  it("shows one row for a tool, where it started, with its latest state", () => {
    const { items } = addToFeed(EMPTY_FEED, [tool(1, "a", "started"), said(2, "message", "Reading"), tool(3, "b", "started", "Search"), tool(4, "a", "done", "", "")]);
    expect(items).toEqual([
      { key: 1, kind: "tool", label: "Read a file", detail: "notes.md", state: "done" },
      { key: 2, kind: "message", text: "Reading" },
      { key: 3, kind: "tool", label: "Search", detail: "notes.md", state: "started" },
    ]);
  });

  it("takes later batches into the rows it has, leaving the others as they were", () => {
    const first = [tool(1, "a", "started"), said(2, "note", "Reading")];
    const before = addToFeed(EMPTY_FEED, first);
    const after = addToFeed(before, [...first, tool(3, "a", "failed"), said(4, "progress", "Half way")]);
    expect(after.count).toBe(4);
    expect(after.items.map((i) => i.key)).toEqual([1, 2, 4]);
    expect(after.items[0]).toMatchObject({ state: "failed" });
    expect(after.items[1]).toBe(before.items[1]);
    // The feed it was made from is as it was.
    expect(before.items[0]).toMatchObject({ state: "started" });
    expect(before.items).toHaveLength(2);
  });

  it("shows a tool whose start never came, and keeps files and every kind of text", () => {
    const { items } = addToFeed(EMPTY_FEED, [
      tool(1, "a", "done"),
      said(2, "thinking", "Hm"),
      said(3, "human", "Add rain"),
      said(4, "note", "Restarted"),
      { seq: 5, at: 0, kind: "file", payload: { name: "plan.md", fileId: null, reason: "Too large" } },
    ]);
    expect(items.map((i) => i.kind)).toEqual(["tool", "thinking", "human", "note", "file"]);
    expect(items[0]).toMatchObject({ state: "done" });
    expect(items[4]).toEqual({ key: 5, kind: "file", name: "plan.md", fileId: null, reason: "Too large" });
  });

  it("gives an id used again after its call ended a row of its own", () => {
    const { items } = addToFeed(EMPTY_FEED, [tool(1, "a", "started"), tool(2, "a", "done"), tool(3, "a", "started", "Write a file"), tool(4, "a", "failed", "", "")]);
    expect(items).toEqual([
      { key: 1, kind: "tool", label: "Read a file", detail: "notes.md", state: "done" },
      { key: 3, kind: "tool", label: "Write a file", detail: "notes.md", state: "failed" },
    ]);
  });

  it("takes an unfinished tool as stopped once Claude says something after it", () => {
    const first = [tool(1, "a", "started"), tool(2, "b", "started"), said(3, "progress", "Working"), said(4, "human", "Hello")];
    const before = addToFeed(EMPTY_FEED, first);
    expect(before.items.slice(0, 2)).toMatchObject([{ state: "started" }, { state: "started" }]);
    const after = addToFeed(before, [...first, said(5, "thinking", "Again"), tool(6, "b", "done")]);
    expect(after.items.slice(0, 2)).toMatchObject([{ state: "stopped" }, { state: "done" }]);
    expect(addToFeed(EMPTY_FEED, [tool(1, "a", "started"), said(2, "message", "Back"), tool(3, "a", "started")]).items).toMatchObject([{ state: "started" }, { kind: "message" }]);
  });

  it("gives a kind it doesn't know no row", () => {
    const unknown = { seq: 1, at: 0, kind: "plan", payload: {} } as unknown as Ev;
    const feed = addToFeed(EMPTY_FEED, [unknown, said(2, "message", "a")]);
    expect(feed.items.map((i) => i.key)).toEqual([2]);
    expect(feed.count).toBe(2);
  });

  it("shows the newest 50 rows, or all from the row that is held", () => {
    const rows = (n: number) => addToFeed(EMPTY_FEED, Array.from({ length: n }, (_, i) => said(i + 1, "message", "x"))).items;
    expect(feedStart(rows(50), null)).toBe(0);
    expect(feedStart(rows(120), null)).toBe(70);
    expect(feedStart(rows(130), 71)).toBe(70);
    expect(feedStart(rows(10), 71)).toBe(0);
  });

  it("starts over when what was read is gone", () => {
    const feed = addToFeed(EMPTY_FEED, [said(1, "message", "a"), said(2, "message", "b")]);
    expect(addToFeed(feed, [said(1, "message", "c")]).items).toEqual([{ key: 1, kind: "message", text: "c" }]);
  });
});

describe("usageLine", () => {
  const used = { usd: 0.42, input: 1000, output: 200, cacheRead: 30_000, cacheWrite: 34 };
  it("counts every token and says the money is an estimate", () => {
    expect(usageLine(used)).toBe("31,234 tokens · about $0.42 of work (an estimate)");
  });
  it("leaves out what is missing", () => {
    expect(usageLine({ ...used, usd: 0 })).toBe("31,234 tokens");
    expect(usageLine({ usd: 1.5, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe("about $1.50 of work (an estimate)");
    expect(usageLine({ usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
    expect(usageLine(undefined)).toBeNull();
  });
});

describe("limitLine", () => {
  const window = (percent: number | null, resetsAt: Date | null, name = "w") => ({ window: name, percent, resetsAt: resetsAt?.toISOString() ?? null });
  const line = (...usage: ReturnType<typeof window>[]) => limitLine({ ...runner("ok"), usage }, now, prefs);
  const later = new Date(2026, 11, 24, 9, 0);

  it("is about the fullest window", () => {
    expect(line(window(10, later, "week"), window(62.4, at, "five_hour"))).toBe("Claude limit: 62% used, resets at 14:00");
    expect(line(window(70, later))).toBe(`Claude limit: 70% used, resets at ${formatDateTime(later, prefs, { style: "short", weekday: false, today: "2026-12-22" })}`);
  });
  it("leaves out what is missing", () => {
    expect(line(window(62, null))).toBe("Claude limit: 62% used");
    expect(line(window(null, at))).toBe("Claude limit: resets at 14:00");
    expect(line(window(null, at), window(5, null))).toBe("Claude limit: 5% used");
    expect(line(window(null, null))).toBeNull();
    expect(line()).toBeNull();
    expect(limitLine(null, now, prefs)).toBeNull();
  });
  it("says nothing of a window that has reset since it was read", () => {
    expect(line(window(90, now), window(20, at))).toBe("Claude limit: 20% used, resets at 14:00");
    expect(line(window(90, now))).toBeNull();
  });
});

describe("movingTask", () => {
  const saved = task("t", { status: "todo" });
  it("is a change of status, parent or project that the server hasn't answered", () => {
    expect(movingTask(saved, saved)).toBe(false);
    expect(movingTask(saved, { ...saved, name: "other" })).toBe(false);
    expect(movingTask(saved, { ...saved, status: "progress" })).toBe(true);
    expect(movingTask(saved, { ...saved, parent: "x" })).toBe(true);
    expect(movingTask(saved, { ...saved, projectId: "p2" })).toBe(true);
    expect(movingTask(undefined, saved)).toBe(true);
  });
});

describe("ownMove", () => {
  it("remembers where the task was when the person moved it, unless the move fails", () => {
    expect(ownMove(undefined, false, "a")).toBeUndefined();
    expect(ownMove(undefined, true, "a")).toBe("a");
    expect(ownMove("a", true, "a")).toBe("a");
    // Saved: the task is elsewhere now.
    expect(ownMove("a", false, "b")).toBe("a");
    // Refused or failed: it is where it was.
    expect(ownMove("a", false, "a")).toBeUndefined();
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

describe("what a member may do to a run of a project with a repository", () => {
  const html = (kind: "start" | "result" | "input", over: { managersOnly?: boolean; text?: string } = {}) =>
    renderToStaticMarkup(createElement(Decision, { kind, changesLeft: 5, busy: false, text: "", managersOnly: true, onText: () => {}, decide: () => {}, ...over }));
  const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((x) => x[1]);

  it("offers only what the server takes, and says who can do the rest", () => {
    expect(buttons(html("start"))).toEqual(["Stop"]);
    expect(buttons(html("result"))).toEqual(["Approve", "Stop"]);
    expect(buttons(html("input"))).toEqual(["Stop"]);
    for (const kind of ["start", "result", "input"] as const) {
      expect(html(kind)).toContain("Only the owner or a manager can");
      expect(html(kind)).not.toContain("<textarea");
    }
    expect(buttons(html("result", { managersOnly: false }))).toEqual(["Approve", "Request changes", "Stop"]);
  });

  it("keeps what was typed, to copy", () => {
    expect(html("input", { text: "Blue" })).toMatch(/<textarea[^>]*readOnly=""[^>]*>Blue<\/textarea>/);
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

describe("how a run of a repository ended", () => {
  it("isn't called done when it asked for changes or needs a person", () => {
    expect(runLabel(run("succeeded", { outcome: "changes" }), null, now)).toEqual({ text: "Asked for changes", tone: "amber" });
    expect(runLabel(run("succeeded", { outcome: "blocked" }), null, now)).toEqual({ text: "Needs a person", tone: "amber" });
    expect(runLabel(run("succeeded"), null, now)).toEqual({ text: "Done", tone: "grey" });
  });
});

describe("changeView: the task's pull request", () => {
  const url = "https://github.com/acme/site/pull/7";
  const change = (over: Partial<DetailRepo> = {}): DetailRepo => ({ state: "open", number: 7, url, reason: "", reasons: [], ...over });

  it("links to it and says its state in one line", () => {
    expect(changeView(change(), "review")).toEqual({ link: { href: url, text: "Pull request #7" }, line: "Not live yet", reason: "", risky: null });
    expect(changeView(change({ state: "merging" }), "review").line).toBe("Going to the live site now");
    expect(changeView(change({ state: "live" }), "done").line).toBe("Live");
    expect(changeView(change({ state: "waiting" }), "blocked").line).toBe("Waiting for someone to approve it, or ask for changes, on GitHub");
    expect(changeView(change({ state: "stopped" }), "blocked").line).toBe("It may not be live. Look at the pull request on GitHub. Nothing else is merged until the owner or a manager has pressed Resume in the project’s workflow.");
  });

  it.each(["https://evil.example/acme/site/pull/7", "http://github.com/acme/site/pull/7", "https://github.com.evil.example/pull/7", "javascript:alert(1)", ""])("shows no link to %s", (bad) => {
    expect(changeView(change({ url: bad }), "review").link).toBeNull();
  });

  it("gives the reason once: in Blocked the Blocked reason has it", () => {
    const gone = change({ state: "reverted", reason: "The deploy failed" });
    expect(changeView(gone, "blocked").reason).toBe("");
    expect(changeView(gone, "todo").reason).toBe("The deploy failed");
  });

  it("asks for a review of a risky change, and says when it can't be undone", () => {
    const reasons = [{ file: "server/auth.ts", reason: "Sign-in" }];
    expect(changeView(change({ state: "waiting", reasons }), "blocked").risky).toEqual({ reasons, permanent: false });
    expect(changeView(change({ state: "waiting", reasons: [{ file: "db/schema.ts", reason: "The database" }] }), "blocked").risky?.permanent).toBe(true);
    expect(changeView(change({ reasons }), "review").risky).toBeNull();
  });

  it("shows the runner's text as text, with the warnings and one link to review", () => {
    const html = renderToStaticMarkup(createElement(ChangeBox, { v: changeView(change({ state: "waiting", reasons: [{ file: "db/<i>x</i>.sql", reason: "<b>New table</b>" }] }), "blocked") }));
    expect(html).toContain("db/&lt;i&gt;x&lt;/i&gt;.sql");
    expect(html).toContain("&lt;b&gt;New table&lt;/b&gt;");
    expect(html).toContain("This goes to the live site");
    expect(html).toContain("This can’t be undone automatically");
    expect(html).toMatch(new RegExp(`<a href="${url}" target="_blank" rel="noopener noreferrer"[^>]*>Review on GitHub</a>`));
    expect(renderToStaticMarkup(createElement(ChangeBox, { v: changeView(change({ state: "waiting", url: "https://evil.example/pull/7" }), "blocked") }))).not.toContain("evil.example");
  });
});

describe("links in what Claude wrote about a repository's task", () => {
  const repo = "https://github.com/acme/site";
  const linked = (markdown: string) => onlyRepoLinks(markdownToHtml(markdown), repo);

  it("can't pose as a button: another address is written out, not linked", () => {
    expect(linked("[Review on GitHub](https://evil.example/login)")).toBe("<p>Review on GitHub (https://evil.example/login)</p>");
    expect(linked("See https://evil.example/a")).toBe("<p>See https://evil.example/a</p>");
  });

  it.each([`${repo}-evil/pull/1`, `${repo}/../../evil/site`, `${repo}/%2e%2e/%2e%2e/evil`, "https://github.com.evil.example/acme/site/x", "mailto:a@evil.example"])("drops the link to %s", (url) => {
    expect(linked(`[x](${url})`)).not.toContain("<a");
  });

  it("links nothing for a guest, who isn't told the address", () => {
    expect(onlyRepoLinks(markdownToHtml(`[a](${repo}/pull/7) [b](/x)`), "")).not.toContain("<a");
  });

  it("keeps a link into the project's repository, in any letter case", () => {
    expect(linked(`[the change](https://github.com/Acme/Site/pull/7)`)).toContain('<a href="https://github.com/Acme/Site/pull/7"');
  });
});
