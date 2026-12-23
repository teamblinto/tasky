// The states of a task's change (docs/ai-workflow-phase3-plan.md §2): which
// report is a step, which one says nothing new, and which one doesn't fit.
import { describe, expect, it } from "vitest";
import { CHANGE_STATES, repoReport, type ChangeState } from "@/lib/runner";
import { NO_CHANGE, type TaskRepo } from "@/lib/workflow";
import { stepOf } from "@/server/repo";

const URL = "https://github.com/acme/site";
const A = "a".repeat(40);
const B = "b".repeat(40);
const ids = { taskId: "task123456", runId: "run1234567" };
const saved = (state: ChangeState, over: Partial<TaskRepo> = {}): TaskRepo => ({ ...NO_CHANGE, state, n: 2, number: 7, url: `${URL}/pull/7`, commit: A, runId: ids.runId, reason: "Why", ...over });
const report = (state: ChangeState, over: object = {}) => {
  const more = {
    none: { reason: "Closed" }, open: { url: `${URL}/pull/7`, n: 2, commit: B }, waiting: { commit: B, reasons: [] },
    merging: { commit: A }, live: {}, reverted: { reason: "Broke" }, stopped: { reason: "Unknown" },
  }[state];
  return repoReport.parse({ ...ids, number: 7, state, ...more, ...over });
};
const step = (from: TaskRepo | null, to: ReturnType<typeof report>) => stepOf(from, to, `${URL}/pull/${to.number}`);

describe("the steps of a change", () => {
  // Rows: saved. Columns: reported, in the order of CHANGE_STATES.
  const TABLE: Record<ChangeState, string[]> = {
    //         none       open       waiting    merging    live       reverted   stopped
    none: ["same", "refused", "refused", "refused", "refused", "refused", "refused"],
    open: ["step", "step", "step", "step", "refused", "refused", "refused"],
    waiting: ["step", "step", "step", "refused", "refused", "refused", "refused"],
    merging: ["refused", "step", "refused", "again", "step", "step", "step"],
    live: ["step", "refused", "refused", "refused", "same", "refused", "refused"],
    reverted: ["step", "refused", "refused", "refused", "refused", "same", "refused"],
    // Tasky sets it by itself after 6 hours, so a late report corrects it.
    stopped: ["step", "step", "refused", "refused", "step", "step", "step"],
  };
  it.each(CHANGE_STATES)("from %s", (from) => {
    expect(CHANGE_STATES.map((to) => step(saved(from), report(to)))).toEqual(TABLE[from]);
  });

  it("only a person's merge goes from waiting to merging", () => {
    expect(step(saved("waiting"), report("merging", { byPerson: true }))).toBe("step");
  });

  it("does nothing the second time", () => {
    expect(step(saved("open", { commit: B }), report("open"))).toBe("same");
    expect(step(saved("open", { commit: B, ready: B }), report("open", { ready: B }))).toBe("same");
    expect(step(saved("open", { commit: B }), report("open", { ready: B }))).toBe("step");
    // The run of a completed code stage must be the one that reported.
    expect(step(saved("open", { commit: B, runId: "other" }), report("open"))).toBe("step");
    expect(step(saved("waiting", { commit: B }), report("waiting"))).toBe("same");
    expect(step(saved("stopped", { reason: "Unknown" }), report("stopped"))).toBe("same");
    // Without a reason Tasky saves its own.
    expect(step(saved("stopped", { reason: "The change was merged, but it isn't known whether it is live." }), report("stopped", { reason: "" }))).toBe("same");
  });

  it("takes a person's text also when the change is open already, once", () => {
    const open = saved("open", { commit: B, feedback: "Old" });
    expect(step(open, report("open", { feedback: "Rename it" }))).toBe("step");
    expect(step(open, report("open", { feedback: "Old" }))).toBe("same");
  });

  it("takes a new pull request only when the last one is over, with a higher n", () => {
    const next = report("open", { number: 9, n: 3, url: `${URL}/pull/9` });
    expect(step(null, report("open", { n: 1 }))).toBe("new");
    for (const from of ["none", "live", "reverted", "stopped"] as const) expect(step(saved(from), next), from).toBe("new");
    for (const from of ["open", "waiting", "merging"] as const) expect(step(saved(from), next), from).toBe("refused");
    expect(step(saved("live"), report("open", { number: 5, n: 1, url: `${URL}/pull/5` }))).toBe("old");
  });

  it("knows a report about another pull request, also one with the same number elsewhere", () => {
    for (const to of CHANGE_STATES) expect(step(saved("open"), report(to, { number: 3, ...(to === "open" && { url: `${URL}/pull/3` }) })), to).toBe("old");
    expect(stepOf(saved("merging"), report("live"), "https://github.com/acme/other/pull/7")).toBe("old");
    expect(stepOf(saved("merging"), report("live"), "https://github.com/ACME/Site/pull/7")).toBe("step");
    expect(step(null, report("live"))).toBe("old");
  });
});
