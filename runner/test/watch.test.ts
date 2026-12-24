// The look once a minute, with a real git for the approvals.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoChange, RepoList, RepoReply, RepoReport } from "../../lib/runner.ts";
import { GitHubError } from "../src/github.ts";
import { createRedactor } from "../src/redact.ts";
import { TaskyError } from "../src/tasky.ts";
import { watchPulls, type WatchDeps } from "../src/watch.ts";
import { BOB, EVE, NAME, SECRET, TASK, world, type World } from "./fake-github.ts";

const B1 = `tasky/${TASK}-1`;
let w: World;
let reports: RepoReport[];
beforeEach(() => {
  w = world();
  reports = [];
  w.open({ "server/x.ts": "x\n" });
});
afterEach(() => w.close());

const item = (more: Partial<RepoChange> = {}): RepoChange => ({ taskId: TASK, runId: "run1234567", number: 1, url: `https://github.com/${NAME}/pull/1`, state: "waiting", n: 1, commit: w.headOf(B1), ready: w.headOf(B1), ...more });
/** One look. `answer`: Tasky's to each report. */
async function look(list: Partial<RepoList>, o: Partial<WatchDeps> & { answer?: () => Promise<RepoReply> } = {}) {
  const stop = new AbortController();
  const lines: string[] = [];
  const open = vi.fn(({ taskId }: { taskId: string }) => w.clone(taskId));
  let looks = 0;
  await watchPulls(
    {
      tasky: {
        changes: async () => {
          if (looks++) stop.abort();
          return looks > 1 ? { watch: [], close: [] } : { watch: [], close: [], ...list };
        },
        report: async (body) => {
          reports.push(body);
          return (await o.answer?.()) ?? { answer: "taken" };
        },
      },
      github: w.github, repos: [NAME], approvers: [BOB], ships: w.ships, redactor: createRedactor({ token: SECRET, home: w.home }), log: (line) => lines.push(line), home: w.home, open, every: 1, ...o,
    },
    stop.signal,
  );
  return { lines, open };
}
const closes = () => w.calls.filter((c) => c.startsWith("update"));

describe("a change that waits", () => {
  it("goes on once approved", async () => {
    w.review(BOB, "APPROVED");
    const { open } = await look({ watch: [item()] });
    expect(reports).toEqual([{ taskId: TASK, runId: "run1234567", number: 1, state: "open", url: `https://github.com/${NAME}/pull/1`, n: 1, commit: w.headOf(B1) }]);
    // Never the task's own clone.
    expect(open.mock.calls[0][0].taskId).not.toBe(TASK);
  });

  it("goes back with what the approver asked for: the text and the comments on lines, without secrets", async () => {
    const { id } = w.review(BOB, "CHANGES_REQUESTED", { body: `Please rename it. ${SECRET}` });
    const line = { user: BOB, path: "server/x.ts", id: 1 };
    w.lines.push({ ...line, pull_request_review_id: id, line: 3, body: "Not this" }, { ...line, pull_request_review_id: 99, line: 4, body: "Another review's" }, { ...line, pull_request_review_id: null, line: 5, body: "Nobody's" });
    await look({ watch: [item()] });
    expect(reports).toMatchObject([{ state: "open", feedback: expect.stringMatching(/Please rename it\.[^]*server\/x\.ts:3: Not this$/) }]);
    expect(JSON.stringify(reports)).not.toMatch(new RegExp(`${SECRET}|Another|Nobody`));
  });

  it("goes back also when the review has no text", async () => {
    w.review(BOB, "CHANGES_REQUESTED");
    await look({ watch: [item()] });
    expect(reports).toMatchObject([{ state: "open", feedback: expect.any(String) }]);
  });

  it.each<[string, () => unknown]>([
    ["nothing", () => {}],
    ["a comment", () => w.review(BOB, "COMMENTED")],
    ["a dismissed review", () => w.review(BOB, "DISMISSED")],
    ["someone else's approval", () => w.review(EVE, "APPROVED")],
    ["someone else's refusal", () => w.review(EVE, "CHANGES_REQUESTED")],
    ["an approval of an older change", () => (w.review(BOB, "APPROVED"), w.push(B1, { "server/x.ts": "y\n" }))],
    ["a refusal of an older change", () => (w.review(BOB, "CHANGES_REQUESTED"), w.push(B1, { "server/x.ts": "y\n" }))],
    ["a pull request that isn't ours", () => (w.review(BOB, "APPROVED"), (w.pulls[0].user = EVE))],
  ])("stays after %s", async (_, act) => {
    act();
    await look({ watch: [item()] });
    expect([reports, w.calls]).toEqual([[], []]);
  });

  describe("whose approval lacks the code", () => {
    const told = () => w.comments.map((c) => c.text);
    beforeEach(() => void w.review(BOB, "APPROVED", { body: "Fine." }));

    it("stays, and the approvers are told once, with the code, also after a restart", async () => {
      await look({ watch: [item()] });
      await look({ watch: [item()] });
      expect(w.comments).toEqual([{ approvers: true, text: expect.stringContaining(`\`\`\`\n${w.codeAt()}\n\`\`\``) }]);
      expect(told()[0]).toContain(`(https://github.com/${NAME}/pull/1#pullrequestreview-1)`);
      expect(reports).toEqual([]);
      w.review(BOB, "APPROVED");
      await look({ watch: [item()] });
      expect([told().length, reports]).toMatchObject([1, [{ state: "open" }]]);
    });

    it("tells of each such review, also when the number of one begins like another's", async () => {
      w.reviews[0].id = 12;
      await look({ watch: [item()] });
      w.review(BOB, "APPROVED", { id: 1, body: "Please!" });
      await look({ watch: [item()] });
      expect(told()).toEqual([expect.stringContaining("pullrequestreview-12)"), expect.stringContaining("pullrequestreview-1)")]);
    });

    it("tells of one with the code of an older change", async () => {
      w.reviews.length = 0;
      const body = w.codeAt();
      w.push(B1, { "package.json": "{}\n" });
      w.review(BOB, "APPROVED", { body });
      await look({ watch: [item()] });
      expect(told()).toEqual([expect.stringContaining(w.codeAt())]);
      expect(told()[0]).not.toContain(body);
      expect(reports).toEqual([]);
    });

    it("tells again after a comment that didn't reach GitHub, and heeds only its own", async () => {
      const { lines } = await look({ watch: [item()] }, { github: { ...w.github, comment: async () => Promise.reject(new GitHubError(502, true, "no")) } });
      expect([told(), lines.length]).toEqual([[], 1]);
      const others: World["github"]["comments"] = async () => [{ id: 1, user: EVE, body: "#pullrequestreview-1)" }];
      await look({ watch: [item()] }, { github: { ...w.github, comments: others } });
      expect(told()).toHaveLength(1);
    });

    it.each<[string, () => unknown]>([
      ["someone else's", () => (w.reviews[0].user = EVE)],
      ["one that was dismissed", () => (w.reviews[0].state = "DISMISSED")],
      ["one of an older change", () => w.push(B1, { "package.json": "{}\n" })],
      ["a comment", () => (w.reviews[0].state = "COMMENTED")],
    ])("doesn't tell of %s", async (_, act) => {
      act();
      await look({ watch: [item()] });
      expect([told(), reports]).toEqual([[], []]);
    });

    it("goes back without a word about it when it is refused after all", async () => {
      w.review(BOB, "CHANGES_REQUESTED", { body: "No." });
      await look({ watch: [item()] });
      expect([told(), reports]).toMatchObject([[], [{ state: "open", feedback: expect.stringContaining("No.") }]]);
    });

    it("says nothing while a run has it", async () => {
      await look({ watch: [item({ state: "open" })] });
      expect([told(), reports]).toEqual([[], []]);
    });
  });

  it("is over once closed on GitHub", async () => {
    w.pulls[0].state = "closed";
    await look({ watch: [item()] });
    expect(reports).toMatchObject([{ state: "none", number: 1, reason: expect.stringContaining("closed") }]);
  });
});

describe("a change that a person merged", () => {
  beforeEach(() => void w.squash(1));

  it.each(["waiting", "open"] as const)("is followed as theirs, when it was %s", async (state) => {
    w.loop.on = false;
    await look({ watch: [item({ state })] });
    expect(reports).toEqual([{ taskId: TASK, runId: "run1234567", number: 1, state: "merging", commit: w.pulls[0].head.sha, byPerson: true }]);
    expect(w.ships.any()).toMatchObject({ taskId: TASK, byPerson: true, number: 1, n: 1, branch: B1, commit: w.pulls[0].head.sha });
    expect(w.calls).toEqual(["begin", "hand over"]);
  });

  it("waits while another change is on its way", async () => {
    w.setFile({ taskId: "task234567", runId: "run2345678", attempt: 1, url: "", number: 2, n: 1, branch: "", commit: "" });
    await look({ watch: [item()] });
    expect([reports, w.calls]).toEqual([[], []]);
  });

  it.each<[string, Partial<typeof w.ships>]>([
    ["ship.json can't be read", { any: () => { throw new Error("no"); } }],
    ["another runner has the lock", { begin: async () => Promise.reject(new Error("no")) }],
  ])("waits, and isn't reported, while %s", async (_, more) => {
    const { lines } = await look({ watch: [item()] }, { ships: { ...w.ships, ...more } });
    expect([reports, w.calls, lines.length]).toEqual([[], [], 1]);
  });

  it.each<[string, () => Promise<RepoReply>, string]>([
    ["says later", async () => ({ answer: "no", when: "later", reason: "" }), "drop"],
    ["refuses", async () => Promise.reject(new TaskyError(409, "bad_state")), "drop"],
    ["gives no answer", async () => Promise.reject(new Error("down")), "hand over"],
  ])("when Tasky %s", async (_, answer, last) => {
    await look({ watch: [item()] }, { answer });
    expect(w.calls).toEqual(["begin", last]);
  });

  it("is left to the loop when Tasky refuses it and ship.json can't be removed", async () => {
    const drop = async () => Promise.reject(new Error("no"));
    const { lines } = await look({ watch: [item()] }, { ships: { ...w.ships, drop }, answer: async () => Promise.reject(new TaskyError(409, "bad_state")) });
    expect([w.calls, lines.length]).toEqual([["begin", "hand over"], 1]);
  });
});

it("looks only for a merge or a close at one that is open without a run", async () => {
  w.review(BOB, "APPROVED");
  await look({ watch: [item({ state: "open" })] });
  expect(reports).toEqual([]);
  w.pulls[0].state = "closed";
  await look({ watch: [item({ state: "open" })] });
  expect(reports).toMatchObject([{ state: "none" }]);
});

describe("a pull request nobody wants", () => {
  it("is closed, then reported", async () => {
    await look({ close: [item({ state: "open" })] });
    expect([closes(), reports]).toMatchObject([['update 1 {"state":"closed"}'], [{ state: "none" }]]);
  });

  it.each<[string, () => unknown, Partial<WatchDeps>]>([
    ["someone else made it", () => (w.pulls[0].user = EVE), {}],
    ["it is of a fork", () => (w.pulls[0].head.repo = { full_name: "eve/app" }), {}],
    ["its branch isn't the runner's", () => { w.push("feature", {"a": "1"}, "main"); w.pulls[0].head.ref = "feature"; }, {}],
    ["it is closed already", () => (w.pulls[0].state = "closed"), {}],
    ["it is gone", () => (w.pulls.length = 0), {}],
    ["the repository is off the list", () => {}, { repos: ["acme/other"] }],
  ])("isn't touched, but reported, when %s", async (_, act, o) => {
    const change = item();
    act();
    await look({ close: [change] }, o);
    expect([closes(), reports]).toMatchObject([[], [{ state: "none" }]]);
  });

  it("isn't reported while GitHub didn't close it", async () => {
    await look({ close: [item()] }, { github: { ...w.github, updatePull: async () => Promise.reject(new GitHubError(502, true, "no")) } });
    expect(reports).toEqual([]);
  });
});

it("asks nothing about a repository off the list", async () => {
  const pull = vi.fn(w.github.pull);
  await look({ watch: [item(), item({ url: "https://example.com/acme/app/pull/1" })] }, { repos: ["acme/other"], github: { ...w.github, pull } });
  expect([pull.mock.calls, reports]).toEqual([[], []]);
});

it("goes on with the others when one fails, and logs no text", async () => {
  w.pulls.unshift({ ...w.pulls[0], number: 2 });
  w.review(BOB, "APPROVED");
  const pull: World["github"]["pull"] = async (name, number) => (number === 2 ? Promise.reject(new GitHubError(500, true, `secret ${SECRET}`)) : w.github.pull(name, number));
  const { lines } = await look({ watch: [item({ taskId: "task234567", number: 2 }), item()] }, { github: { ...w.github, pull } });
  expect(reports).toMatchObject([{ taskId: TASK, state: "open" }]);
  expect(lines).toEqual(["task task234567: its pull request could not be looked at (GitHub 500)"]);
});
