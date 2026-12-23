import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { finishBody } from "../../lib/runner.ts";
import { toolLabel } from "../src/labels.ts";
import { classify, isSessionGone, repoAnswer, usageReport, type Ended } from "../src/result.ts";

const NOW = Date.parse("2027-01-01T12:00:00Z");
const good = { outcome: "completed", summary: "Done", questions: [], files: ["a.md"] };
const base = { type: "result", session_id: "s1", num_turns: 99, total_cost_usd: 0, modelUsage: {}, terminal_reason: "completed" };
const success = (over: object = {}) => ({ ...base, subtype: "success", is_error: false, result: "", structured_output: good, ...over }) as unknown as SDKResultMessage;
const apiError = (status: number | null, over: object = {}) => success({ is_error: true, structured_output: undefined, api_error_status: status, terminal_reason: "api_error", result: "API Error at /home/x, resets 3pm", ...over });
const broken = (subtype: string, over: object = {}) => ({ ...base, subtype, is_error: true, errors: ["[ede_diagnostic] /home/x"], ...over }) as unknown as SDKResultMessage;
const ended = (over: Partial<Ended> = {}): Ended => ({ memory: false, began: true, now: NOW, ...over });
const of = (result: SDKResultMessage, over: Partial<Ended> = {}) => classify(ended({ result, ...over }));

const failed = (code: string, retryable: boolean) => ({ outcome: "failed", code, retryable });
const aborted = (reason = "aborted_streaming") => broken("error_during_execution", { terminal_reason: reason });
const stoppedInApp = { ...failed("claude_error", false), message: "Claude was stopped in the Claude app." };
const waiting = (minutes: number) => ({ outcome: "waiting", resumesAt: new Date(NOW + minutes * 60_000).toISOString() });
const inSeconds = (minutes: number) => (NOW + minutes * 60_000) / 1000;

describe("classify", () => {
  it.each<[string, Partial<Ended>, object]>([
    ["a result", { result: success() }, { outcome: "completed", summary: "Done", files: ["a.md"] }],
    ["questions", { result: success({ structured_output: { ...good, outcome: "needs_input", questions: ["Which?"] } }) }, { outcome: "needs_input", summary: "Done", questions: ["Which?"] }],
    ["Claude giving up", { result: success({ structured_output: { ...good, outcome: "failed" } }) }, { ...failed("claude_error", false), message: "Done" }],
    ["the turn limit", { result: broken("error_max_turns") }, failed("turn_limit", false)],
    ["the cost limit", { result: broken("error_max_budget_usd") }, failed("size_limit", false)],
    ["our time limit", { stopped: "time_limit", result: broken("error_during_execution") }, failed("time_limit", false)],
    ["no valid result after retries", { result: broken("error_max_structured_output_retries") }, failed("bad_result", false)],
    ["success without a result", { result: success({ structured_output: undefined }) }, failed("bad_result", false)],
    ["success with a wrong result", { result: success({ structured_output: { outcome: "completed", summary: 3 } }) }, failed("bad_result", false)],
    ["429 with a reset time", { result: apiError(429), resetsAt: inSeconds(90) }, waiting(90)],
    ["429 without one", { result: apiError(429) }, waiting(15)],
    ["429 with one that has passed", { result: apiError(429), resetsAt: inSeconds(-1) }, waiting(15)],
    ["429 with one that is now", { result: apiError(429), resetsAt: inSeconds(0) }, waiting(15)],
    ["429 with one that makes no sense", { result: apiError(429), resetsAt: inSeconds(90) * 1000 }, waiting(15)],
    ["a usage limit without a status", { result: apiError(null), refused: "rate_limit", resetsAt: inSeconds(30) }, waiting(30)],
    ["a usage limit that only the event names", { result: broken("error_during_execution", { terminal_reason: "blocking_limit" }), resetsAt: inSeconds(30) }, waiting(30)],
    ["a full context, which has the same reason", { result: broken("error_during_execution", { terminal_reason: "blocking_limit" }) }, failed("claude_error", false)],
    ["529", { result: apiError(529) }, failed("network", true)],
    ["500", { result: apiError(500) }, failed("network", true)],
    ["overloaded without a status", { result: apiError(null), refused: "overloaded" }, failed("network", true)],
    ["a lost connection", { result: apiError(null) }, failed("network", true)],
    ["a lost connection and no result", { retrying: true }, failed("network", true)],
    ["401", { result: apiError(401) }, failed("login", true)],
    ["authentication_failed", { result: apiError(null), refused: "authentication_failed" }, failed("login", true)],
    ["a memory kill", { memory: true, stopped: "stalled" }, failed("memory", false)],
    ["a memory kill after a success", { memory: true, result: success() }, failed("memory", false)],
    ["a success when nobody can tell about memory", { memory: null, result: success() }, failed("claude_error", true)],
    ["silence", { stopped: "stalled" }, failed("stalled", true)],
    ["no first message", { stopped: "no_start", began: false }, failed("start_failed", true)],
    ["no Tasky tools", { stopped: "no_tools" }, failed("start_failed", true)],
    ["an end before the first message", { began: false }, failed("start_failed", true)],
    ["a known failure to start", { result: broken("error_during_execution", { startup_failure_reason: "temp_dir_unusable" }) }, failed("start_failed", true)],
    ["an end without a result", {}, failed("claude_error", true)],
    ["any other error", { result: apiError(400) }, failed("claude_error", false)],
    ["an error of the program", { result: broken("error_during_execution") }, failed("claude_error", false)],
    ["Stop in the Claude app", { result: aborted() }, stoppedInApp],
    ["Stop in the Claude app during a tool call", { result: aborted("aborted_tools") }, stoppedInApp],
    ["Stop in the Claude app while the connection was lost", { result: aborted(), retrying: true }, stoppedInApp],
    ["Stop in the Claude app at a usage limit", { result: aborted(), refused: "rate_limit", resetsAt: inSeconds(30) }, stoppedInApp],
    ["the same end when the time was up", { stopped: "time_limit", result: aborted() }, failed("time_limit", false)],
    ["the same end when Claude was silent", { stopped: "stalled", result: aborted() }, failed("stalled", true)],
    ["a cancel", { stopped: "canceled", result: broken("error_during_execution") }, { outcome: "canceled" }],
    ["a cancel after all was done", { stopped: "canceled", result: success() }, { outcome: "canceled" }],
    ["a stop of the runner", { stopped: "paused", result: broken("error_during_execution") }, { outcome: "paused" }],
    ["a result just before the runner stopped", { stopped: "paused", result: success() }, { outcome: "completed" }],
    ["a result just before the time was up", { stopped: "time_limit", result: success() }, { outcome: "completed" }],
  ])("%s", (_, what, expected) => {
    const body = classify(ended(what));
    expect(body).toMatchObject(expected);
    finishBody.parse(body);
    // Guests can read a message: no path, no reset time and nothing of the program.
    expect(JSON.stringify(body)).not.toMatch(/\/home|3pm|ede_diagnostic|API Error/);
    if (body.outcome === "failed") expect(body.message).toMatch(/^[A-Z].*\.$|^Done$/);
  });

  it("never compares num_turns with the limit", () => {
    expect(of(success({ num_turns: 1000 })).outcome).toBe("completed");
  });
});

describe("isSessionGone", () => {
  const text = "No conversation found with session ID: abc";
  it.each<[string, Partial<Ended>, boolean]>([
    ["in the result", { result: broken("error_during_execution", { errors: [text] }) }, true],
    ["as its reason", { result: broken("error_during_execution", { startup_failure_reason: "resume_target_not_found" }) }, true],
    ["on stderr only", { errors: `warning\n${text}` }, true],
    ["nowhere", { result: broken("error_during_execution") }, false],
    ["in what Claude wrote", { result: success({ result: text, structured_output: { ...good, summary: text } }), errors: "" }, false],
  ])("%s", (_, what, gone) => expect(isSessionGone(ended(what))).toBe(gone));
});

describe("usageReport", () => {
  const model = (n: number) => ({ inputTokens: n, outputTokens: 2 * n, cacheReadInputTokens: 3 * n, cacheCreationInputTokens: 4 * n, costUSD: n });
  it("adds up the models, as totals of the session", () => {
    expect(usageReport(success({ total_cost_usd: 1.25, modelUsage: { a: model(1), b: model(10) } }))).toEqual({ sessionId: "s1", usd: 1.25, input: 11, output: 22, cacheRead: 33, cacheWrite: 44 });
  });
  it("reports nothing for a result without numbers: Tasky would take the zeros for a new session", () => {
    expect(usageReport(broken("error_during_execution"))).toBeUndefined();
    expect(usageReport(success({ total_cost_usd: NaN, modelUsage: { a: model(1) } }))).toBeUndefined();
    expect(usageReport(success({ total_cost_usd: 1, modelUsage: { a: { ...model(1), outputTokens: -1 } } }))).toBeUndefined();
  });
});

describe("toolLabel", () => {
  const dir = "/home/x/projects/p/tasks/t";
  it.each<[string, unknown, string, string?]>([
    ["Read", { file_path: `${dir}/notes.md` }, "Read notes.md"],
    ["Read", { file_path: "inputs/a b.md" }, "Read inputs/a b.md"],
    ["Read", { file_path: "/home/x/.claude/projects/y/s/tool-results/r.txt" }, "Read r.txt"],
    ["Write", { file_path: `${dir}/outputs/plan.md`, content: "long" }, "Write outputs/plan.md"],
    ["Edit", { file_path: `${dir}/outputs/plan.md` }, "Edit outputs/plan.md"],
    ["Glob", { pattern: "**/*.md" }, "Find files **/*.md"],
    ["Grep", { pattern: "colou?r", path: `${dir}/inputs` }, "Search for colou?r in inputs"],
    ["Grep", { pattern: "colour", path: dir, glob: "*.md" }, "Search for colour in *.md"],
    ["WebSearch", { query: "heat pumps" }, "Search the web for heat pumps"],
    ["WebFetch", { url: "https://example.com/a?b=c", prompt: "x" }, "Open example.com", "https://example.com/a?b=c"],
    ["WebFetch", { url: "nonsense" }, "Open a web page", "nonsense"],
    ["StructuredOutput", { outcome: "completed" }, "Write the result"],
    ["mcp__tasky__get_task", {}, "Read the task"],
    ["mcp__tasky__save_output", { path: "outputs/plan.md" }, "Save outputs/plan.md"],
    ["Read", null, "Read a file"],
    ["Read", { file_path: 3 }, "Read a file"],
    ["Something", { file_path: "x" }, "Something"],
  ])("%s %j", (name, input, label, detail = "") => {
    expect(toolLabel(name, input, dir)).toEqual({ label, detail });
  });
});

describe("in a repository", () => {
  const answer = (more: object = {}) => success({ structured_output: { outcome: "completed", summary: "Done", files: ["a.md"], ...more } });
  const repo = (step: "code" | "review" | null) => ({ url: "https://github.com/acme/app", step });

  it("reads what each step answers", () => {
    expect(repoAnswer(answer({ title: "feat: x" }), "code")).toEqual({ outcome: "completed", summary: "Done", files: ["a.md"], title: "feat: x" });
    expect(repoAnswer(answer({ review: "changes" }), "review")).toEqual({ outcome: "completed", summary: "Done", files: ["a.md"], review: "changes" });
    expect(repoAnswer(answer(), null)).toEqual({ outcome: "completed", summary: "Done", files: ["a.md"] });
  });

  it.each([
    ["code", {}],
    ["review", { title: "x" }],
    ["review", { review: "fine" }],
    [null, { outcome: "needs_input", questions: ["Which?"] }],
  ] as const)("takes no answer in a %s step with %j", (step, more) => {
    expect(repoAnswer(answer(more), step)).toBeNull();
    expect(classify(ended({ result: answer(more), repo: repo(step) }))).toMatchObject(failed("bad_result", false));
  });

  it("ends completed, blocked or failed", () => {
    const of = (more: object) => classify(ended({ result: answer({ title: "t", ...more }), repo: repo("code") }));
    expect(of({})).toEqual({ outcome: "completed", summary: "Done", files: ["a.md"] });
    const blocked = of({ outcome: "blocked", summary: "Which key?" });
    expect(blocked).toEqual({ outcome: "blocked", summary: "Which key?", reason: "Which key?", files: ["a.md"] });
    expect(finishBody.parse(blocked)).toEqual(blocked);
    expect(of({ outcome: "failed" })).toMatchObject({ ...failed("claude_error", false), message: "Done" });
  });

  it("names a command that wouldn't end and a full disk", () => {
    expect(classify(ended({ stopped: "stuck_command" }))).toMatchObject(failed("claude_error", true));
    expect(classify(ended({ stopped: "disk_full" }))).toMatchObject({ ...failed("size_limit", false), message: expect.stringContaining("disk") });
  });
});
