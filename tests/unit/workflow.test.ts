import { describe, expect, it } from "vitest";
import { RUN_STATES } from "../../lib/runner.ts";
import { applyTemplate, BUILTIN_TEMPLATES } from "../../lib/statusEditor.ts";
import { DEFAULT_STATUSES, normalizeStatusList } from "../../lib/tasks.ts";
import { ACTIVE_STATES, defaultStages, nextStage, WORKFLOW_SCHEMAS, type StageMode } from "../../lib/workflow.ts";

const template = BUILTIN_TEMPLATES.find((t) => t.id === "tpl-workflow")!;
const list = () => applyTemplate(template.statuses, DEFAULT_STATUSES);
const modes: Record<string, StageMode> = { blocked: "off_path" };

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

  it("takes the default workflow, and refuses shell, a repository, unknown models and keys", () => {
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
