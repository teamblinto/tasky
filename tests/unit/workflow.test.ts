import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RUN_STATES, type UsageReport } from "../../lib/runner.ts";
import { applyTemplate, BUILTIN_TEMPLATES } from "../../lib/statusEditor.ts";
import { DEFAULT_STATUSES, normalizeStatusList } from "../../lib/tasks.ts";
import { ACTIVE_STATES, addUsage, defaultStages, nextStage, repoName, validRepoStages, WORKFLOW_SCHEMAS, type StageMode, type WorkflowStage } from "../../lib/workflow.ts";
import type { Snapshot } from "@/server/snapshot";
import { ProjectSettings, StageLine } from "@/ui/places/StageSettings";
import { loadWorkflow, openStatusEditor, sedDirty, statusEditorValues } from "@/ui/places/statusEditorValues";
import type { UiState } from "@/ui/shell/viewModel";
import { DEFAULT_TASK_UI, LIST_FILTERS } from "@/lib/selectors/tasks";
import { taskValues } from "@/ui/tasks/taskValues";

const template = BUILTIN_TEMPLATES.find((t) => t.id === "tpl-workflow")!;
const list = () => applyTemplate(template.statuses, DEFAULT_STATUSES);
const modes: Record<string, StageMode> = { blocked: "off_path" };

describe("addUsage", () => {
  const none = { usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const report = (over: Partial<UsageReport> = {}): UsageReport => ({ sessionId: "a", usd: 1, input: 10, output: 20, cacheRead: 30, cacheWrite: 40, ...over });
  const add = (...reports: UsageReport[]) => reports.reduce(addUsage, { total: none, last: null });

  it("adds everything of a new session and the difference within one", () => {
    expect(add(report())).toEqual({ total: { usd: 1, input: 10, output: 20, cacheRead: 30, cacheWrite: 40 }, last: report() });
    expect(add(report(), report({ usd: 1.5, output: 25 }))).toEqual({ total: { usd: 1.5, input: 10, output: 25, cacheRead: 30, cacheWrite: 40 }, last: report({ usd: 1.5, output: 25 }) });
    expect(add(report(), report({ sessionId: "b" })).total).toEqual({ usd: 2, input: 20, output: 40, cacheRead: 60, cacheWrite: 80 });
    expect(addUsage({ total: none, last: report() }, report({ usd: 3 })).total).toEqual({ ...none, usd: 2 });
  });

  it("changes nothing for the same report twice", () => {
    const once = add(report());
    expect(addUsage(once, report())).toEqual(once);
  });

  it("counts a lower number as zero, and only what is new after it", () => {
    const lower = add(report(), report({ usd: 0.5, input: 12 }));
    expect(lower.total).toEqual({ usd: 1, input: 12, output: 20, cacheRead: 30, cacheWrite: 40 });
    // An old report that came late isn't counted again by the next one.
    expect(addUsage(lower, report({ usd: 1.25, input: 12 })).total).toMatchObject({ usd: 1.25, input: 12 });
  });
});

describe("nextStage", () => {
  it("walks the workflow, skipping Blocked", () => {
    const l = list();
    const seen = ["todo"];
    for (let s = nextStage(l, modes, "todo"); s; s = nextStage(l, modes, s)) seen.push(s);
    expect(seen).toEqual(["todo", "tpl-plan", "progress", "review", "done"]);
  });

  it("has none after done, from an unknown status, from off the path, or with only off-path stages left", () => {
    expect(nextStage(list(), modes, "done")).toBeNull();
    expect(nextStage(list(), modes, "nope")).toBeNull();
    expect(nextStage(list(), modes, "blocked")).toBeNull();
    expect(nextStage(list().slice(0, -1), modes, "review")).toBeNull();
  });

  it("skips two off-path stages in a row", () => {
    expect(nextStage(list(), { review: "off_path", blocked: "off_path" }, "progress")).toBe("done");
  });
});

describe("the Workflow template", () => {
  it("follows Development and keeps its order", () => {
    expect(BUILTIN_TEMPLATES.map((t) => t.name).slice(-2)).toEqual(["Development", "Workflow"]);
    expect(normalizeStatusList([...template.statuses]).map((s) => s.name)).toEqual(["To Do", "Plan", "In Progress", "In Review", "Blocked", "Complete"]);
  });
});

describe("defaultStages", () => {
  it("fits the list when the project has a Plan status under another id", () => {
    const l = applyTemplate(template.statuses, [...DEFAULT_STATUSES, { id: "mine", name: "plan", color: "#9CA3AF", group: "active" }]);
    const stages = defaultStages(l, true);
    expect(stages.map((s) => [s.statusId, s.mode, s.approveBefore, s.approveAfter])).toEqual([
      ["todo", "manual", false, false],
      ["mine", "ai", false, true],
      ["progress", "ai", false, false],
      ["review", "ai", false, true],
      ["blocked", "off_path", false, false],
      ["done", "manual", false, false],
    ]);
    expect(stages.map((s) => s.instruction)).toEqual([
      "",
      'Restate the goal. List the steps, assumptions and what "finished" means',
      "Do the work in the approved plan. Save the outputs",
      "Check the outputs against the goal. Fix small problems and list the rest",
      "",
      "",
    ]);
  });

  it("makes AI stages manual without a runner, keeping instruction and approval", () => {
    const ready = defaultStages(list(), true);
    expect(defaultStages(list(), false)).toEqual(ready.map((s) => (s.mode === "ai" ? { ...s, mode: "manual" } : s)));
  });
});

describe("workflow.save", () => {
  const body = () => ({
    projectId: "r4x8b3nf6a",
    enabled: true,
    statuses: list(),
    project: { instruction: "", model: null, dailyRunLimit: 20, shell: false, network: "restricted", repoUrl: null },
    stages: defaultStages(list(), true),
  });
  const ok = (b: unknown) => WORKFLOW_SCHEMAS["workflow.save"].safeParse(b).success;

  it("holds every limit at both ends", () => {
    const b = body();
    const stage = b.stages[1];
    const project = (over: object) => ok({ ...b, project: { ...b.project, ...over } });
    const staged = (over: object) => ok({ ...b, stages: [{ ...stage, ...over }] });
    const statusList = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `S${i}`, color: "#9CA3AF" }));
    const many = (n: number) => Array.from({ length: n }, () => stage);
    const text = (n: number) => "x".repeat(n);

    expect([2, 50, 1, 51].map((n) => ok({ ...b, statuses: statusList(n) }))).toEqual([true, true, false, false]);
    expect([50, 51].map((n) => ok({ ...b, stages: many(n) }))).toEqual([true, false]);
    expect([20_000, 20_001].map((n) => [project({ instruction: text(n) }), staged({ instruction: text(n) })])).toEqual([[true, true], [false, false]]);
    expect([1, 500, 0, 501, 1.5].map((n) => project({ dailyRunLimit: n }))).toEqual([true, true, false, false, false]);
    expect(["restricted", "open", "off"].map((network) => project({ network }))).toEqual([true, true, false]);
    expect([1, 500, 0, 501, 1.5].map((turns) => staged({ limits: { turns } }))).toEqual([true, true, false, false, false]);
    expect([1, 240, 0, 241].map((minutes) => staged({ limits: { minutes } }))).toEqual([true, true, false, false]);
    expect([0.1, 100, 0.09, 101].map((usd) => staged({ limits: { usd } }))).toEqual([true, true, false, false]);
    expect(staged({ limits: { other: 1 } })).toBe(false);
  });

  it("takes a GitHub address only, and a shell or a repository step only with one", () => {
    const b = body();
    const repo = (repoUrl: string | null, over: object = {}) => ok({ ...b, project: { ...b.project, repoUrl, ...over } });
    expect(["https://github.com/acme/site", "https://github.com/Acme-1/a.b_c-d"].map((x) => repo(x, { shell: true }))).toEqual([true, true]);
    const bad = ["http://github.com/a/b", "https://github.com/a", "https://github.com/a/b/", "https://github.com/a/b.git", "https://github.com/a/..", "https://github.com/a/b?x=1", "https://github.com.evil.com/a/b", "https://u@github.com/a/b", `https://github.com/a/${"b".repeat(200)}`];
    expect(bad.map((x) => repo(x))).toEqual(bad.map(() => false));
    expect(repoName("https://github.com/Acme/Site")).toBe("acme/site");
    const step = { ...b.stages[2], repoStep: "code" };
    expect(ok({ ...b, stages: [step] })).toBe(false);
    expect(ok({ ...b, project: { ...b.project, repoUrl: "https://github.com/a/b" }, stages: [step] })).toBe(true);
    expect(ok({ ...b, project: { ...b.project, repoUrl: "https://github.com/a/b" }, stages: [{ ...step, repoStep: "ship" }] })).toBe(false);
  });

  it("takes the default workflow, and refuses a shell without a repository, unknown models and keys", () => {
    const b = body();
    expect(ok(b)).toBe(true);
    expect(ok({ ...b, project: { ...b.project, shell: true } })).toBe(false);
    expect(ok({ ...b, project: { ...b.project, repoUrl: "https://example.com/r.git" } })).toBe(false);
    expect(ok({ ...b, stages: [{ ...b.stages[1], model: "gpt" }] })).toBe(false);
    expect(ok({ ...b, stages: [{ ...b.stages[1], limits: { turns: 0 } }] })).toBe(false);
    expect(ok({ ...b, extra: 1 })).toBe(false);
  });
});

it("counts the first five run states as active", () => {
  expect(ACTIVE_STATES).toEqual(["awaiting_start", "queued", "running", "awaiting_input", "awaiting_approval"]);
  expect(RUN_STATES.slice(5)).toEqual(["succeeded", "failed", "canceled"]);
});

describe("validRepoStages", () => {
  const ids = (...x: string[]) => x.map((id) => ({ id }));
  const stage = (statusId: string, repoStep: "code" | "review" | null = null, mode: StageMode = "ai") => ({ statusId, mode, repoStep });
  const stages = [stage("progress", "code"), stage("review", "review"), stage("blocked", null, "off_path")];

  it("refuses a list that lost the review stage or has a status between it and Complete", () => {
    expect(validRepoStages(ids("todo", "progress", "review", "blocked", "done"), stages)).toBe(true);
    expect(validRepoStages(ids("todo", "progress", "blocked", "done"), [stages[0], stages[2]])).toBe(false);
    expect(validRepoStages(ids("todo", "progress", "review", "blocked", "qa", "done"), stages)).toBe(false);
  });
});

// The status editor's workflow part (ui/places/statusEditorValues.ts).
describe("status editor: workflow", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stage = (statusId: string, patch: object = {}) => ({ statusId, mode: "manual", instruction: "", approveBefore: false, approveAfter: false, model: null, limits: {}, ...patch });
  const project = { instruction: "Be brief", model: "opus", dailyRunLimit: 7, shell: false, network: "open", repoUrl: null };

  function editor({ aiRunner = null as object | null, saved = {} as Record<string, object | null>, own = null as object[] | null, tasks = {} as object } = {}) {
    const snapshot = {
      workspace: { statuses: null },
      spaces: [{ id: "s", name: "Space", statuses: null }],
      folders: [],
      projects: ["a", "b"].map((id) => ({ id, spaceId: "s", folderId: null, name: id, statuses: own, workflow: saved[id] ? { enabled: true, stages: {} } : null })),
      wsSettings: { statusTemplates: [] },
      tasks,
      aiRunner,
    } as unknown as Snapshot;
    let ui = { sed: null } as unknown as UiState;
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const mutate = vi.fn();
    const act = { workspaceSlug: "w", getUi: () => ui, setUi: (patch: Partial<UiState>) => void (ui = { ...ui, ...patch }), mutate };
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      if (init?.body) {
        sent.push({ url, body: JSON.parse(init.body) });
        return Response.json({ result: {} });
      }
      const found = saved[url.split("/").at(-2)!] as { guest?: boolean } | undefined;
      if (!found) return Response.json({ workflow: null });
      const { guest, ...workflow } = found;
      return Response.json({ workflow, guest });
    });
    const v = () => {
      const vals = statusEditorValues(snapshot, ui, act);
      if (!vals.open) throw new Error("closed");
      return vals;
    };
    const open = async (id = "a") => {
      act.setUi({ sed: openStatusEditor(snapshot, { type: "project", id }) });
      await loadWorkflow(act, id);
    };
    return { v, open, sent, mutate, ui: () => ui, act, snapshot };
  }

  it("a project without a workflow starts with the open web, and a saved choice stays", async () => {
    const e = editor({ own: list(), saved: { b: { enabled: true, project: { ...project, network: "restricted" }, stages: [] } } });
    await e.open("a");
    expect(e.v().wf!.project.network).toBe("open");
    await e.open("b");
    expect(e.v().wf!.project.network).toBe("restricted");
  });

  const row = (vals: ReturnType<ReturnType<typeof editor>["v"]>, name: string) => vals.groups.flatMap((g) => g.rows).find((r) => r.name === name)!;

  it("is not dirty after loading, and not after the switch is turned on and off again", async () => {
    const e = editor();
    await e.open();
    expect(sedDirty(e.ui().sed)).toBe(false);
    e.v().wf!.toggle();
    expect(sedDirty(e.ui().sed)).toBe(true);
    e.v().wf!.toggle();
    // Off again, and it inherits as before.
    expect(e.ui().sed!.custom).toBe(false);
    expect(sedDirty(e.ui().sed)).toBe(false);
  });

  it("opened by Set up workflow, turns the switch on once loaded", async () => {
    const e = editor();
    e.act.setUi({ sed: openStatusEditor(e.snapshot, { type: "project", id: "a" }, { turnOn: true }) });
    await loadWorkflow(e.act, "a");
    expect(e.v().wf!.on).toBe(true);
    expect(e.v().inherit).toBe(false);
    expect(sedDirty(e.ui().sed)).toBe(true);
    // As the switch clicked by hand: off again, and it inherits as before.
    e.v().wf!.toggle();
    expect(e.ui().sed!.custom).toBe(false);
    expect(sedDirty(e.ui().sed)).toBe(false);
    e.v().wf!.toggle();
    expect(await e.v().save()).toBe(true);
    expect(e.sent[0].body).toMatchObject({ projectId: "a", enabled: true });
  });

  it("still turns the switch on when Try again starts over on a list that has caught up", async () => {
    const e = editor({ saved: { a: { enabled: true, project, stages: [] } } });
    e.act.setUi({ sed: openStatusEditor(e.snapshot, { type: "project", id: "a" }, { turnOn: true }) });
    await loadWorkflow(e.act, "a");
    expect(e.v().wf!.load).toBe("error");
    // Meanwhile the list has arrived, and the workflow was turned off again.
    e.snapshot.projects[0].statuses = [...DEFAULT_STATUSES];
    vi.stubGlobal("fetch", async () => Response.json({ workflow: null }));
    e.v().wf!.retry();
    await vi.waitFor(() => expect(e.v().wf!.load).toBe("ready"));
    expect(e.v().wf!.on).toBe(true);
  });

  it("sends statuses.set for a project whose workflow stays off", async () => {
    const e = editor();
    await e.open();
    await e.v().save();
    expect(e.mutate).toHaveBeenCalledOnce();
    expect(e.mutate.mock.calls[0][0].name).toBe("statuses.set");
    expect(e.sent).toEqual([]);
    expect(e.ui().sed).toBeNull();
  });

  it("sends workflow.save when the workflow is on, or was on when opened", async () => {
    for (const enabled of [true, false]) {
      const e = editor(enabled ? {} : { own: [...DEFAULT_STATUSES], saved: { a: { enabled: true, project, stages: [] } } });
      await e.open();
      e.v().wf!.toggle();
      expect(await e.v().save()).toBe(true);
      expect(e.sent.map((x) => x.url)[0]).toBe("/api/w/w/m/workflow.save");
      expect(e.sent[0].body).toMatchObject({ projectId: "a", enabled, project: { shell: false, repoUrl: null } });
      expect(WORKFLOW_SCHEMAS["workflow.save"].safeParse(e.sent[0].body).success).toBe(true);
      expect(e.mutate).not.toHaveBeenCalled();
    }
  });

  const repoUrl = "https://github.com/acme/site";
  const withRepo = { enabled: true, project: { ...project, shell: true, repoUrl }, stages: [stage("progress", { mode: "ai", repoStep: "code", approveAfter: true }), stage("review", { mode: "ai", repoStep: "review" })] };

  it("saves the repository, the shell and the steps, and none of them without a repository", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo } });
    await e.open();
    expect(sedDirty(e.ui().sed)).toBe(false);
    await e.v().save();
    const sent = () => e.sent.at(-1)!.body as { project: object; stages: { statusId: string; repoStep: string | null }[] };
    expect(sent().project).toMatchObject({ shell: true, repoUrl });
    expect(sent().stages.map((s) => s.repoStep)).toEqual([null, "code", "review", null, null]);
    expect(WORKFLOW_SCHEMAS["workflow.save"].safeParse(sent()).success).toBe(true);
    await e.open();
    e.v().wf!.setProject({ repoUrl: "" });
    await e.v().save();
    expect(sent().project).toMatchObject({ shell: false, repoUrl: null });
    expect(sent().stages.map((s) => s.repoStep)).toEqual([null, null, null, null, null]);
    expect(WORKFLOW_SCHEMAS["workflow.save"].safeParse(sent()).success).toBe(true);
  });

  it("says what is wrong with an address before it sends anything", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo } });
    await e.open();
    e.v().wf!.setProject({ repoUrl: "github.com/acme/site" });
    expect(await e.v().save()).toBe(false);
    expect(e.v().wf!.error).toContain("https://github.com/owner/name");
    expect(e.sent).toEqual([]);
  });

  it("copying another workflow keeps this project's repository and shell", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo, b: { enabled: true, project, stages: [] } } });
    await e.open();
    await e.v().wf!.sources[0].pick();
    expect(e.v().wf!.project).toMatchObject({ shell: true, repoUrl, instruction: "Be brief" });
  });

  it("shows why the queue is stopped and resumes it, and says when a guest is in the way", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: { ...withRepo, repoStopped: "A deploy failed", guest: true } } });
    await e.open();
    expect(e.v().wf!).toMatchObject({ stopped: "A deploy failed", guest: true });
    expect(renderToStaticMarkup(createElement(ProjectSettings, { wf: e.v().wf! }))).toContain("A guest can open this project");
    await e.v().wf!.resume();
    expect(e.sent[0]).toEqual({ url: "/api/w/w/m/workflow.resume", body: { projectId: "a" } });
    expect(e.v().wf!.stopped).toBeNull();
    expect(sedDirty(e.ui().sed)).toBe(false);
  });

  it("says what open web with a shell means", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo } });
    await e.open();
    const html = () => renderToStaticMarkup(createElement(ProjectSettings, { wf: e.v().wf! }));
    expect(html()).toContain("commands can reach only the package registry");
    e.v().wf!.setProject({ shell: false });
    expect(html()).not.toContain("commands can reach only the package registry");
  });

  it("warns where a stage of a repository still has approval after, without opening it", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo } });
    await e.open();
    const line = (name: string) => renderToStaticMarkup(createElement(StageLine, { name, aiOff: false, stage: row(e.v(), name).stage! }));
    expect(line("In Progress")).toContain("Turn off approval after");
    expect(line("In Review")).not.toContain("Turn off approval after");
    e.v().wf!.setProject({ repoUrl: null });
    expect(line("In Progress")).not.toContain("Turn off approval after");
  });

  it("says before Save that a changed address or repository step cancels Claude's work", async () => {
    const SAID = "Claude's unfinished work in the changed stages will be cancelled.";
    const tasks = { t: { id: "t", projectId: "a", status: "progress", run: { state: "running" } } };
    const changes: [string, boolean, (e: ReturnType<typeof editor>) => void][] = [
      ["nothing", false, () => {}],
      ["the address in other letters", false, (e) => e.v().wf!.setProject({ repoUrl: "https://github.com/Acme/Site" })],
      ["another address", true, (e) => e.v().wf!.setProject({ repoUrl: "https://github.com/acme/other" })],
      ["no repository", true, (e) => e.v().wf!.setProject({ repoUrl: null })],
      ["another step", true, (e) => row(e.v(), "In Progress").stage!.set({ repoStep: null })],
      ["another stage's step", false, (e) => row(e.v(), "In Review").stage!.set({ repoStep: null })],
    ];
    for (const [name, said, change] of changes) {
      const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo }, tasks });
      await e.open();
      change(e);
      expect(e.v().movedNote.includes(SAID), name).toBe(said);
    }
  });

  it("says before Save that a changed or removed address closes the open pull requests", async () => {
    const SAID = "The pull requests Claude opened for this project's tasks will be closed.";
    const changes: [string, boolean, string | null][] = [
      ["the address in other letters", false, "https://github.com/Acme/Site"],
      ["another address", true, "https://github.com/acme/other"],
      ["no repository", true, null],
    ];
    for (const [name, said, repoUrl] of changes) {
      const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo } });
      await e.open();
      expect(e.v().movedNote.includes(SAID), "before a change").toBe(false);
      e.v().wf!.setProject({ repoUrl });
      expect(e.v().movedNote.includes(SAID), name).toBe(said);
    }
  });

  it("drops the repository step of a stage that isn't Claude's, whose field is hidden", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo } });
    await e.open();
    row(e.v(), "In Progress").stage!.set({ mode: "manual" });
    expect(row(e.v(), "In Progress").stage!.value.repoStep).toBeNull();
    await e.v().save();
    const body = e.sent.at(-1)!.body as { stages: { statusId: string; repoStep: string | null }[] };
    expect(body.stages.find((s) => s.statusId === "progress")!.repoStep).toBeNull();
  });

  it("says where to look when the address is taken", async () => {
    const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: withRepo } });
    await e.open();
    vi.stubGlobal("fetch", async () => Response.json({ error: "repo_in_use" }, { status: 409 }));
    await e.v().save();
    expect(e.v().wf!.error).toContain("in the trash or in another workspace");
  });

  it("without a runner, a stage can't be set to AI, and says why", () => {
    const stageLine = (aiOff: boolean) =>
      renderToStaticMarkup(createElement(StageLine, { name: "Plan", aiOff, stage: { value: stage("progress") as WorkflowStage, repo: false, canOpen: true, open: true, toggle: () => {}, set: () => {} } }));
    expect(stageLine(true)).toMatch(/<option value="ai" disabled="">AI<\/option>/);
    expect(stageLine(true)).toContain("Available once the AI runner is connected");
    expect(stageLine(false)).toContain('<option value="ai">AI</option>');
    expect(stageLine(false)).not.toContain("Available once the AI runner is connected");
  });

  it("with AI disabled, the Workflow template and a copy make AI stages manual and keep their instruction", async () => {
    const source = { enabled: true, project, stages: [stage("progress", { mode: "ai", instruction: "Write it", approveAfter: true, limits: { turns: 9 } })] };
    for (const aiRunner of [null, { state: "ok", until: null, usage: [] }]) {
      const mode = aiRunner ? "ai" : "manual";
      const e = editor({ aiRunner, saved: { b: source } });
      await e.open();
      e.v().wf!.toggle();
      expect(e.v().wf!.aiOff).toBe(!aiRunner);
      e.v().wf!.useTemplate!();
      expect(row(e.v(), "Plan").stage!.value).toMatchObject({ mode, approveAfter: true });
      expect(row(e.v(), "Plan").stage!.value.instruction).toContain("Restate the goal");
      await e.v().wf!.sources[0].pick();
      expect(row(e.v(), "In Progress").stage!.value).toMatchObject({ mode, instruction: "Write it", approveAfter: true, limits: { turns: 9 } });
      expect(e.v().wf!.project).toMatchObject({ instruction: "Be brief", dailyRunLimit: 7 });
    }
  });

  it("keeps the dialog open with a message when the save is refused", async () => {
    const e = editor();
    await e.open();
    e.v().wf!.toggle();
    vi.stubGlobal("fetch", async () => Response.json({ error: "runner_off" }, { status: 409 }));
    expect(await e.v().save()).toBe(false);
    expect(e.v().wf!.error).toContain("AI runner");
  });

  const own = DEFAULT_STATUSES.map((x) => (x.id === "review" ? { ...x, name: "Our review" } : x));
  const on = { enabled: true, project, stages: [stage("progress", { instruction: "Keep me" })] };

  it("keeps the project's own list when the workflow arrives after a click on Inherit", async () => {
    const e = editor({ own, saved: { a: on } });
    e.act.setUi({ sed: openStatusEditor(e.snapshot, { type: "project", id: "a" }) });
    const loading = loadWorkflow(e.act, "a");
    e.v().useInherited();
    expect(e.v().inherit).toBe(true);
    await loading;
    expect(e.v().inherit).toBe(false);
    expect(sedDirty(e.ui().sed)).toBe(false);
    await e.v().save();
    expect(e.sent.map((x) => x.url)).toEqual(["/api/w/w/m/workflow.save"]);
    expect(e.sent[0].body.statuses).toMatchObject(own.map((x) => ({ name: x.name })));
  });

  it("applies nothing while the list still says the project inherits, and Try again reads it anew", async () => {
    const e = editor({ saved: { a: on } });
    await e.open();
    expect(e.v().wf!.load).toBe("error");
    expect(e.v().saveOff).toBe(true);
    expect(await e.v().save()).toBe(false);
    expect(e.sent).toEqual([]);
    e.snapshot.projects[0].statuses = own as never;
    e.v().wf!.retry();
    await vi.waitFor(() => expect(e.v().wf!.load).toBe("ready"));
    expect(e.v().inherit).toBe(false);
    expect(row(e.v(), "Our review")).toBeDefined();
  });

  it("never sends an inherited list with the workflow on", async () => {
    const e = editor({ own, saved: { a: on } });
    await e.open();
    e.act.setUi({ sed: { ...e.ui().sed!, custom: false } });
    expect(await e.v().save()).toBe(false);
    expect(e.sent).toEqual([]);
  });

  it("turns the workflow off and inherits with two requests, and says what was saved when the second fails", async () => {
    const e = editor({ own, saved: { a: on } });
    await e.open();
    e.v().wf!.toggle();
    e.v().useInherited();
    const urls: string[] = [];
    let refuse = true;
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url.split("/").at(-1)!);
      return refuse && url.endsWith("statuses.set") ? Response.json({ error: "internal" }, { status: 500 }) : Response.json({ result: {} });
    });
    expect(await e.v().save()).toBe(false);
    expect(urls).toEqual(["workflow.save", "statuses.set"]);
    expect(e.v().wf!.error).toContain("turned off and saved");
    refuse = false;
    expect(await e.v().save()).toBe(true);
  });

  it("holds Apply while a copy loads, and drops it when the switch is turned off", async () => {
    const e = editor({ saved: { b: on } });
    await e.open();
    e.v().wf!.toggle();
    const answers: ((r: Response) => void)[] = [];
    vi.stubGlobal("fetch", () => new Promise<Response>((r) => answers.push(r)));
    const pick = e.v().wf!.sources[0].pick;
    const done = pick();
    expect(e.v().wf!.copying).toBe(true);
    expect(e.v().saveOff).toBe(true);
    expect(await e.v().save()).toBe(false);
    // Turned off while it loads: the answer is dropped.
    e.v().wf!.toggle();
    answers[0](Response.json({ workflow: on }));
    await done;
    expect(e.v().wf!.on).toBe(false);
    expect(e.v().wf!.project.instruction).toBe("");
    expect(e.v().saveOff).toBe(false);
  });

  it("gives up on a save that hangs", async () => {
    const e = editor();
    await e.open();
    e.v().wf!.toggle();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    vi.stubGlobal("fetch", (_: string, init: RequestInit) => (init.signal?.aborted ? Promise.reject(new Error("aborted")) : new Promise(() => {})));
    expect(await e.v().save()).toBe(false);
    expect(e.v().wf).toMatchObject({ saving: false, error: expect.stringContaining("Press Apply changes again") });
    vi.restoreAllMocks();
  });

  it("is dirty after a change to a stage field or a project setting", async () => {
    const e = editor({ own, saved: { a: on } });
    for (const change of [() => row(e.v(), "In Progress").stage!.set({ instruction: "New" }), () => e.v().wf!.setProject({ network: "restricted" })]) {
      await e.open();
      expect(sedDirty(e.ui().sed)).toBe(false);
      change();
      expect(sedDirty(e.ui().sed)).toBe(true);
    }
  });

  it("says Claude's work will be cancelled when a removed status has an active run", async () => {
    for (const [state, said] of [["running", true], ["failed", false]] as const) {
      const e = editor({ tasks: { t: { id: "t", projectId: "a", status: "x", run: { state } } }, own: [...own, { id: "x", name: "Extra", color: "#9CA3AF", group: "active" }] });
      await e.open();
      row(e.v(), "Extra").remove();
      expect(e.v().movedNote).toContain("will move to To Do");
      expect(e.v().movedNote.includes("Claude's unfinished work in the changed stages will be cancelled.")).toBe(said);
    }
  });

  it("says so before Save when a stage stops being Claude's or the workflow is turned off under an active run", async () => {
    const SAID = "Claude's unfinished work in the changed stages will be cancelled.";
    const stages = [stage("progress", { mode: "ai" })];
    const at = (projectId: string, state: string) => ({ t: { id: "t", projectId, status: "progress", run: { state } } });
    const changes: Record<string, (e: ReturnType<typeof editor>) => void> = {
      manual: (e) => row(e.v(), "In Progress").stage!.set({ mode: "manual" }),
      off: (e) => e.v().wf!.toggle(),
      stays: (e) => e.v().wf!.setProject({ instruction: "New" }),
    };
    const cases = [
      ["manual", "a", "running", SAID],
      ["off", "a", "awaiting_input", SAID],
      ["stays", "a", "running", ""],
      ["manual", "a", "failed", ""],
      ["off", "b", "running", ""],
    ] as const;
    for (const [change, projectId, state, note] of cases) {
      const e = editor({ own: [...DEFAULT_STATUSES], saved: { a: { enabled: true, project, stages } }, tasks: at(projectId, state) });
      await e.open();
      expect(e.v().movedNote).toBe("");
      changes[change](e);
      expect(e.v().movedNote).toBe(note);
    }
  });

  it("says it once when a status is removed and the workflow turned off", async () => {
    const e = editor({
      own: [...DEFAULT_STATUSES, { id: "x", name: "Extra", color: "#9CA3AF", group: "active" }],
      saved: { a: { enabled: true, project, stages: [stage("x", { mode: "ai" }), stage("progress", { mode: "ai" })] } },
      tasks: { t: { id: "t", projectId: "a", status: "x", run: { state: "running" } }, u: { id: "u", projectId: "a", status: "progress", run: { state: "queued" } } },
    });
    await e.open();
    row(e.v(), "Extra").remove();
    e.v().wf!.toggle();
    expect(e.v().movedNote).toContain("will move to To Do");
    expect(e.v().movedNote.split("Claude's unfinished work").length).toBe(2);
  });

  it("drops a late copy when a field, the list or the template changed while it loaded", async () => {
    const changes: ((e: ReturnType<typeof editor>) => void)[] = [
      (e) => e.v().wf!.setProject({ instruction: "Typed meanwhile" }),
      (e) => row(e.v(), "Our review").rename({ target: { value: "Renamed meanwhile" } } as never),
      (e) => e.v().wf!.useTemplate!(),
    ];
    for (const change of changes) {
      const e = editor({ own, saved: { b: on } });
      await e.open();
      e.v().wf!.toggle();
      let answer!: (r: Response) => void;
      vi.stubGlobal("fetch", () => new Promise<Response>((r) => (answer = r)));
      const done = e.v().wf!.sources[0].pick();
      change(e);
      const kept = JSON.stringify([e.ui().sed!.list, e.ui().sed!.wf!.project, e.ui().sed!.wf!.stages]);
      answer(Response.json({ workflow: on }));
      await done;
      expect(JSON.stringify([e.ui().sed!.list, e.ui().sed!.wf!.project, e.ui().sed!.wf!.stages])).toBe(kept);
      expect(e.v().wf!.copying).toBe(false);
      expect(e.v().saveOff).toBe(false);
    }
  });

  it("warns that Try again reloads the list when the editor's list is behind", async () => {
    const e = editor({ saved: { a: on } });
    await e.open();
    expect(e.v().wf!.reloads).toBe(true);
    // A failed read of an inheriting project loses nothing on Try again.
    const other = editor();
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
    await other.open();
    expect(other.v().wf).toMatchObject({ load: "error", reloads: false });
  });
});

// A card moved on a project's board or Workflow view (ui/tasks/taskValues.ts).
describe("moving a card", () => {
  /** Drops task "a" on each column in turn and returns the ids kept shown. */
  const move = (view: "board" | "workflow", { keys = ["st-progress"], mtNew = [] as string[], hidden = [] as string[], refused = false } = {}) => {
    const snapshot = {
      me: { id: "me", name: "Me", email: "", image: null },
      membership: { role: "owner", profile: {}, prefs: {}, priorityOrder: [] },
      workspace: { statuses: null },
      wsSettings: { statusTemplates: [], teams: [] },
      settings: { defPrio: "Normal", depts: [], subtaskLevels: 3, work: {} },
      spaces: [{ id: "s", name: "S", position: 0, statuses: null }],
      folders: [],
      projects: [{ id: "p1", spaceId: "s", folderId: null, name: "P", position: 0, statuses: null, workflow: { enabled: true, stages: {} } }],
      projectMembers: { p1: ["me"] },
      people: [],
      sprints: [],
      tasks: { a: { id: "a", projectId: "p1", parent: "", name: "a", status: "todo", priority: "Normal", assignee: "me", pm: "me", dept: "", due: "", time: "", estimate: {} } },
    } as unknown as Snapshot;
    const pjFilters = { ...LIST_FILTERS, status: { ...LIST_FILTERS.status, ...Object.fromEntries(hidden.map((id) => [id, false])) } };
    let ui = { ...DEFAULT_TASK_UI, mtNew, pjFilters, page: "project", projectId: "p1", mtView: { project: view }, menu: null, mtDraft: "", mtDraftTask: { priority: "Normal", assignee: "me", due: "", time: "", start: "", startTime: "" }, tv: {} } as unknown as UiState;
    // The follow-up runs only when the change is made: not when "Keep working" is picked.
    const update = vi.fn((_id: string, _patch: object, then: () => void) => void (refused || then()));
    const deps = { getUi: () => ui, setUi: (patch: Partial<UiState>) => void (ui = { ...ui, ...patch }), getServer: () => snapshot, acts: { update }, today: "2026-11-30" } as unknown as Parameters<typeof taskValues>[2];
    for (const key of keys) {
      taskValues(snapshot, ui, deps).mt.moveTask("a", key);
      expect(update).toHaveBeenLastCalledWith("a", { status: key.slice(3) }, expect.any(Function));
    }
    expect(update).toHaveBeenCalledTimes(keys.length);
    return ui.mtNew;
  };

  it("keeps a card dropped on a column the filter hides shown, once, as a task added there", () => {
    expect(move("workflow")).toEqual([]);
    expect(move("workflow", { hidden: ["progress"] })).toEqual(["a"]);
    expect(move("workflow", { hidden: ["progress"], keys: ["st-progress", "st-progress"] })).toEqual(["a"]);
    expect(move("board")).toEqual([]);
  });

  it("lets the filter hide a card completed by a drop, also one kept shown before", () => {
    expect(move("workflow", { keys: ["st-done"] })).toEqual([]);
    expect(move("workflow", { keys: ["st-done"], mtNew: ["b", "a"] })).toEqual(["b"]);
  });

  it("leaves what is kept shown as it was when the drop isn't made", () => {
    expect(move("workflow", { hidden: ["progress"], refused: true })).toEqual([]);
    expect(move("workflow", { keys: ["st-done"], mtNew: ["a"], refused: true })).toEqual(["a"]);
  });
});
