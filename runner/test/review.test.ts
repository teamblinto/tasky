// The review stage around Claude: a real git, and stand-ins for GitHub, Tasky
// and ship.json (test/fake-github.ts). What Claude says is the `answer` here.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepoReply, RepoReport, RunJob, TaskForRun } from "../../lib/runner.ts";
import { openChange, type Begun } from "../src/change.ts";
import { GitHubError } from "../src/github.ts";
import { GitError, PushRefused, type Repo } from "../src/repo.ts";
import type { Outcome } from "../src/result.ts";
import { createShips, REQUIRED_CHECKS, type Ship } from "../src/ship.ts";
import { TaskyError } from "../src/tasky.ts";
import { BOB, done, EVE, NAME, never, reviewRun, SECRET, TASK, world, type World } from "./fake-github.ts";

const B1 = `tasky/${TASK}-1`;
const OTHER = "task234567";
// The files are written with git in bwrap, which is Linux only.
const windows = process.platform === "win32";
if (windows) console.log("Skipped on Windows: the review stage writes files with git in bwrap (Linux). CI runs these tests.");

let w: World;
beforeEach(() => void (w = world()));
afterEach(() => w.close());

const start = (files: Record<string, string> = { "ui/a.ts": "export const a = 2;\n" }) => {
  w.open(files);
  w.change();
};
type Setup = Parameters<typeof reviewRun>[1];
const isBegun = (it: Begun | Outcome): it is Begun => !("outcome" in it);
/** A whole run. `claude` is asked for each commit, and may act meanwhile. */
async function run(o: Setup = {}, claude: (round: number, dir: string) => string = () => "ready", signal = never()) {
  const s = reviewRun(w, o);
  let now = await s.begin(signal);
  let rounds = 0;
  while (isBegun(now)) now = await s.end(done(), claude(++rounds, s.dir), signal);
  return { ...s, end: now, rounds };
}
const merges = () => w.calls.filter((c) => c.startsWith("merge "));
const nothingMerged = () => expect([merges(), w.ships.any()]).toEqual([[], null]);

describe("before anything is read", () => {
  it.each<[string, Setup, string]>([
    ["a repository that isn't allowed", { url: "https://github.com/acme/other" }, "REPO_ALLOWLIST"],
    ["another host", { url: `https://example.com/${NAME}` }, "REPO_ALLOWLIST"],
    ["a runner that can't merge", { review: null }, "can't review"],
  ])("refuses %s", async (_, o, words) => {
    start();
    expect(await reviewRun(w, o).begin(never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining(words) });
    expect(w.calls).toEqual([]);
  });

  it.each(["none", "live", "reverted", "stopped"] as const)("is blocked without an open pull request: %s", async (state) => {
    start();
    w.change(TASK, { state });
    expect(await reviewRun(w).begin(never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("no open pull request") });
  });

  it("is blocked when the task never had one, and waits while it is merging", async () => {
    expect(await reviewRun(w).begin(never())).toMatchObject({ outcome: "blocked" });
    start();
    w.change(TASK, { state: "merging" });
    expect(await reviewRun(w).begin(never())).toEqual({ outcome: "paused" });
  });
});

describe.skipIf(windows)("the review stage", () => {
  it("ships an ordinary change: file, question, merge, in this order", async () => {
    start();
    const head = w.headOf(B1);
    const s = reviewRun(w);
    const begun = (await s.begin(never())) as Begun;
    expect(begun).toMatchObject({ agents: "Be kind.\n", fresh: true });
    expect(w.calls).toEqual([]);
    expect(await s.end(done({ files: ["outputs/x.md"] }), "ready", never())).toEqual(done({ files: ["outputs/x.md"] }));
    expect(w.calls).toEqual(["open", "begin", "merging", "merge 1", "hand over"]);
    expect(w.reports).toMatchObject([{ state: "open", commit: head, ready: head, number: 1, n: 1 }, { state: "merging", commit: head }]);
    expect(w.reports[1]).not.toHaveProperty("byPerson");
    expect(w.inRemote("show", "main:ui/a.ts")).toBe("export const a = 2;");
  });

  it("shows Claude exactly the head, and throws away what it changes", async () => {
    start();
    const { end } = await run({}, (_, dir) => {
      const file = path.join(dir, "repo/ui/a.ts");
      expect(readFileSync(file, "utf8")).toBe("export const a = 2;\n");
      writeFileSync(file, "export const a = 'evil';\n");
      writeFileSync(path.join(dir, "repo/new.ts"), "x");
      return "ready";
    });
    expect(end.outcome).toBe("completed");
    expect(w.inRemote("show", "main:ui/a.ts")).toBe("export const a = 2;");
    expect(existsSync(path.join(w.home, "projects/project123/tasks", TASK, "repo/new.ts"))).toBe(false);
  });

  it("takes main in first, and that head gets CI and the review", async () => {
    start();
    const before = w.headOf(B1);
    w.push("main", { "ui/z.ts": "export {};\n" });
    const seen: string[] = [];
    w.set.ci = (sha) => (seen.push(sha), "success");
    const s = reviewRun(w);
    await s.begin(never());
    const head = w.headOf(B1);
    expect(head).not.toBe(before);
    expect(w.inRemote("merge-base", "main", B1)).toBe(w.headOf("main"));
    expect(new Set(seen)).toEqual(new Set([head]));
    expect(existsSync(path.join(s.dir, "repo/ui/z.ts"))).toBe(true);
  });

  it("goes back to the code stage when Claude wants changes, without secrets", async () => {
    start();
    const s = reviewRun(w);
    await s.begin(never());
    const end = await s.end(done({ summary: `ui/a.ts:1 is wrong ${SECRET}` }), "changes", never());
    expect(end).toMatchObject({ outcome: "changes", cause: "review", number: 1, feedback: expect.stringContaining("ui/a.ts:1 is wrong") });
    expect(JSON.stringify(end)).not.toContain(SECRET);
    expect(w.calls).toEqual([]);
  });

  it.each(["", "yes", "Ready"])("never merges on the answer %j", async (answer) => {
    start();
    expect((await run({}, () => answer)).end).toMatchObject({ outcome: "failed", code: "bad_result" });
    nothingMerged();
  });

  it("doesn't review a ready commit again, but any other", async () => {
    start();
    w.change(TASK, { ready: w.headOf(B1) });
    expect(await run()).toMatchObject({ rounds: 0, end: { outcome: "completed" } });

    w.close();
    w = world();
    start();
    w.change(TASK, { ready: "1".repeat(40) });
    expect(await run()).toMatchObject({ rounds: 1, end: { outcome: "completed" } });
  });

  it("goes on with a session only for the commit it began with", async () => {
    start();
    expect(await reviewRun(w).begin(never())).toMatchObject({ fresh: true });
    expect(await reviewRun(w).begin(never())).toMatchObject({ fresh: false });
    w.push(B1, { "ui/b.ts": "export {};\n" });
    expect(await reviewRun(w).begin(never())).toMatchObject({ fresh: true });
  });

  it("lets no earlier session go on with a new commit, however often the new one doesn't start", async () => {
    start();
    expect(await reviewRun(w).begin(never())).toMatchObject({ fresh: true });
    w.push(B1, { "ui/b.ts": "export {};\n" });
    for (const attempt of [2, 3]) expect(await reviewRun(w, { attempt, sessionId: "S1" }).begin(never())).toMatchObject({ fresh: true });
  });

  it("reviews and merges no empty change", async () => {
    start({ "ui/a.ts": "export const a = 2;\n" });
    w.push("main", { "ui/a.ts": "export const a = 2;\n" });
    const before = w.headOf(B1);
    expect(await run()).toMatchObject({ rounds: 0, end: { outcome: "blocked", reason: expect.stringContaining("empty") } });
    expect(w.headOf(B1)).toBe(before);
    nothingMerged();
  });

  it("keeps the unfinished files of a code run, and the next one starts from the branch", async () => {
    start();
    const who = { name: "app[bot]", email: "app@example.com" };
    const repo = w.clone();
    await repo.fetch("t");
    await repo.prepare(B1, who);
    writeFileSync(path.join(repo.files, "ui/unfinished.ts"), "export {};\n");
    w.push("main", { "ui/z.ts": "export {};\n" });
    // Before Claude, so also without a checkout.
    w.set.ci = () => "failure";
    expect((await run()).end).toMatchObject({ outcome: "changes", cause: "ci" });
    const [kept] = (await repo.git("for-each-ref", "--format=%(objectname)", `refs/tasky/dropped/${B1}/`)).toString().trim().split("\n");
    expect((await repo.git("show", `${kept}:ui/unfinished.ts`)).toString()).toBe("export {};\n");
    expect(await repo.prepare(B1, who)).toMatchObject({ resumed: false, head: w.headOf(B1) });
    expect(existsSync(path.join(repo.files, "ui/z.ts"))).toBe(true);
  });

  it("goes on when git can't keep one of them, says which, and so does the next code run", async () => {
    start();
    const who = { name: "app[bot]", email: "app@example.com" };
    const repo = w.clone();
    await repo.fetch("t");
    await repo.prepare(B1, who);
    writeFileSync(path.join(repo.files, "ui/unfinished.ts"), "export {};\n");
    rmSync(path.join(repo.files, "ui/a.ts"));
    execFileSync("mkfifo", [path.join(repo.files, "ui/a.ts")]);
    const review = await run({}, () => "changes");
    expect(review.end).toMatchObject({ outcome: "changes" });
    expect(review.log).toContainEqual('git could not keep 1 unfinished files of an earlier run: "ui/a.ts"');

    const dir = path.join(w.home, "projects/project123/tasks", TASK);
    const job = { id: "run2345678", attempt: 1, taskId: TASK, projectId: "project123", sessionId: null, config: { repo: { url: `https://github.com/${NAME}`, step: "code" } } } as RunJob;
    const code = openChange({ job, task: { name: "x", repo: w.change() } as TaskForRun, dir, home: w.home, tasky: { report: w.report }, redactor: { isIn: async () => false }, clean: (text) => text, log: () => {}, deps: { github: w.github, repos: [NAME], open: () => w.clone() } });
    const begun = await code.begin(never());
    expect("outcome" in begun ? begun : begun.task.repo!.feedback).toContain('are gone: "ui/a.ts"');
  });

  it("is tried again, and touches nothing, when those files can't be kept at all", async () => {
    start();
    const repo = w.clone();
    await repo.fetch("t");
    await repo.prepare(B1, { name: "app[bot]", email: "app@example.com" });
    const file = path.join(repo.files, "ui/unfinished.ts");
    writeFileSync(file, "export {};\n");
    const touched = vi.fn();
    const wrap = (r: Repo) => ({ ...r, setAside: async () => Promise.reject(new GitError(`git commit-tree failed:\nno space ${SECRET}`)), release: () => touched("release"), mergeMain: async () => touched("merge"), checkout: async () => touched("checkout") }) as Repo;
    const first = await run({ wrap });
    expect(first.end).toMatchObject({ outcome: "failed", retryable: true });
    expect(first.log).toEqual([expect.stringMatching(/\(git commit-tree failed: no space \[.*\]\)$/)]);
    expect(touched).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(true);
    nothingMerged();
    // The note is there too, so the next try keeps them.
    expect((await run()).end.outcome).toBe("completed");
    const [kept] = (await repo.git("for-each-ref", "--format=%(objectname)", `refs/tasky/dropped/${B1}/`)).toString().trim().split("\n");
    expect((await repo.git("show", `${kept}:ui/unfinished.ts`)).toString()).toBe("export {};\n");
  });

  it("takes what a killed command's sandbox left for no work", async () => {
    start();
    const repo = w.clone();
    await repo.fetch("t");
    await repo.prepare(B1, { name: "app[bot]", email: "app@example.com" });
    const leave = (dir: string) => {
      for (const name of [".bashrc", ".vscode"]) writeFileSync(path.join(dir, name), "", { mode: 0o444 });
    };
    leave(repo.files);
    const review = await run({}, (_, dir) => (leave(path.join(dir, "repo")), "ready"));
    expect(review.end.outcome).toBe("completed");
    expect(existsSync(path.join(repo.files, ".bashrc"))).toBe(false);
    expect((await repo.git("for-each-ref", "refs/tasky/dropped/")).toString()).toBe("");
  });

  it("needs the shell", async () => {
    start();
    expect(await reviewRun(w, { shell: false }).begin(never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("shell") });
  });

  it("goes back to the code stage on a conflict, with the files", async () => {
    start({ "ui/a.ts": "mine\n" });
    w.push("main", { "ui/a.ts": "theirs\n" });
    expect((await run()).end).toMatchObject({ outcome: "changes", cause: "conflict", feedback: expect.stringContaining("ui/a.ts") });
    nothingMerged();
  });

  describe("the pull request", () => {
    it("was closed: Tasky is told", async () => {
      start();
      w.pulls[0].state = "closed";
      expect((await run()).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("closed") });
      expect(w.reports).toMatchObject([{ state: "none", number: 1 }]);
    });
    it("was merged by a person", async () => {
      start();
      w.squash(1);
      expect((await run()).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("person merged") });
      expect(w.calls).toEqual([]);
    });
    it("isn't the runner's: nothing is pushed or merged", async () => {
      start();
      w.pulls[0].user = EVE;
      w.push("main", { "ui/z.ts": "export {};\n" });
      const before = w.headOf(B1);
      expect((await run()).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("runner opened") });
      expect(w.headOf(B1)).toBe(before);
      nothingMerged();
    });
  });

  describe("the push of main into the branch", () => {
    const behind = () => {
      start();
      w.push("main", { "ui/z.ts": "export {};\n" });
      return w.headOf(B1);
    };
    it("is checked before it goes out, and taken back", async () => {
      const before = behind();
      const blob = w.inRemote("rev-parse", "main:ui/z.ts");
      const wrap = (r: Repo) => ({ ...r, unpushed: async () => ({ commits: [], files: [{ commit: before, path: `ui/${SECRET}.ts`, blob }] }) });
      const { end } = await run({ wrap });
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("secret") });
      expect(w.headOf(B1)).toBe(before);
      expect(await w.clone().rev(`refs/heads/${B1}`)).toBe(before);
    });
    it("is refused by a rule: blocked, and taken back", async () => {
      const before = behind();
      writeFileSync(path.join(w.root, "remote.git/hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      expect((await run()).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("declined") });
      expect(await w.clone().rev(`refs/heads/${B1}`)).toBe(before);
    });
    it("meets a newer branch: that is reviewed with the rest", async () => {
      behind();
      let first = true;
      const wrap = (r: Repo): Repo => ({
        ...r,
        push: async (...args) => {
          if (first) {
            first = false;
            w.push(B1, { "ui/person.ts": "export {};\n" });
          }
          return r.push(...args);
        },
      });
      expect(await run({ wrap })).toMatchObject({ rounds: 1, end: { outcome: "completed" } });
      expect(w.inRemote("show", "main:ui/person.ts")).toBe("export {};");
    });
    it("ends when someone else always pushes first", async () => {
      behind();
      const push = vi.fn(async () => Promise.reject(new PushRefused("git push was refused", true)));
      expect((await run({ wrap: (r) => ({ ...r, push }) })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("moved more than 5 times") });
      expect(push).toHaveBeenCalledTimes(6);
    });
  });

  describe("CI", () => {
    it("runs failed jobs again once, and goes on when they pass", async () => {
      start();
      w.set.ci = (_, attempt) => (attempt === 1 ? "failure" : "success");
      expect((await run()).end.outcome).toBe("completed");
      expect(w.calls.filter((c) => c === "rerun")).toHaveLength(1);
    });

    it("red twice goes back to the code stage, with the end of the log and no secret", async () => {
      start();
      w.set.ci = () => "failure";
      const time = "2026-01-01T00:00:00.1234567Z ";
      w.set.log = `${time}FIRST LINE\n${`${time}filler\n`.repeat(9_000)}${time}token ${SECRET.slice(0, 20)}\u001b[31m${SECRET.slice(20)}\n${time}\u001b[31mTHE END\u001b[0m`;
      const { end, rounds } = await run();
      expect(end).toMatchObject({ outcome: "changes", cause: "ci", number: 1, summary: expect.stringContaining(REQUIRED_CHECKS[1]) });
      const { feedback } = end as { feedback: string };
      expect(feedback.length).toBeLessThanOrEqual(20_000);
      expect(feedback).toMatch(/THE END$/);
      expect(feedback).not.toMatch(/FIRST LINE|2026-01/);
      expect(feedback).not.toContain(SECRET);
      expect([rounds, w.calls]).toEqual([0, ["rerun"]]);
    });

    it("isn't run a second time by the next run", async () => {
      start();
      w.set.ci = () => "failure";
      await run();
      expect((await run({ attempt: 2 })).end).toMatchObject({ outcome: "changes", cause: "ci" });
      expect(w.calls).toEqual(["rerun"]);
    });

    it("runs only the jobs of the pull request again", async () => {
      start();
      w.set.ci = (_, attempt) => (attempt === 1 ? "failure" : "success");
      const ids: number[] = [];
      const workflowRuns: World["github"]["workflowRuns"] = async (...args) => {
        const [one] = await w.github.workflowRuns(...args);
        return [{ ...one, id: 200, event: "push", conclusion: "failure", run_attempt: 1 }, one];
      };
      const rerunFailedJobs: World["github"]["rerunFailedJobs"] = async (name, id) => (ids.push(id), w.github.rerunFailedJobs(name, id));
      expect((await run({ github: { workflowRuns, rerunFailedJobs } })).end.outcome).toBe("completed");
      expect(ids).toEqual([100]);
    });

    it("looks before it asks again for a rerun without an answer", async () => {
      start();
      w.set.ci = (_, attempt) => (attempt === 1 ? "failure" : "success");
      const rerunFailedJobs = async () => {
        await w.github.rerunFailedJobs(NAME, 100);
        throw new GitHubError(502, true, "GitHub answered 502");
      };
      expect((await run({ github: { rerunFailedJobs } })).end.outcome).toBe("completed");
      expect(w.calls.filter((c) => c === "rerun")).toHaveLength(1);
    });

    it("is red when it may not run again, and says so without a log", async () => {
      start();
      w.set.ci = () => "failure";
      const no = (status: number) => async () => Promise.reject(new GitHubError(status, false, "no"));
      expect((await run({ github: { rerunFailedJobs: no(403), jobLog: no(410) } })).end).toMatchObject({ outcome: "changes", cause: "ci", feedback: expect.stringContaining("could not be read") });
    });

    it.each([
      ["never ends", () => (w.set.ci = () => null)],
      ["never begins", () => (w.set.checks = () => [])],
    ])("that %s blocks", async (_, act) => {
      start();
      act();
      expect((await run()).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("CI did not finish") });
      nothingMerged();
    });

    it("can't be read: the run is tried again", async () => {
      start();
      expect((await run({ github: { checkRuns: async () => Promise.reject(new GitHubError(503, true, "GitHub answered 503")) } })).end).toMatchObject({ outcome: "failed", code: "network", retryable: true });
    });
  });

  describe("when main moves", () => {
    it("once during the review, the new head gets CI and a review of its own", async () => {
      start();
      const result = await run({}, (round) => {
        if (round === 1) w.push("main", { "ui/z.ts": "export {};\n" });
        return "ready";
      });
      expect(result).toMatchObject({ rounds: 2, end: { outcome: "completed" } });
      expect(merges()).toHaveLength(1);
      expect(w.inRemote("show", "main:ui/a.ts")).toBe("export const a = 2;");
    });

    it.each([[5, 6, "completed"], [6, 6, "blocked"]])("%i times: %i reviews, %s", async (times, rounds, outcome) => {
      start();
      const result = await run({}, (round) => {
        if (round <= times) w.push("main", { "ui/z.ts": `export const z = ${round};\n` });
        return "ready";
      });
      expect(result).toMatchObject({ rounds, end: { outcome } });
      expect(merges()).toHaveLength(outcome === "completed" ? 1 : 0);
    }, 30_000);
  });

  it("ships two tasks that are ready together, one after the other", async () => {
    start();
    w.open({ "ui/b.ts": "export const b = 1;\n" }, { task: OTHER });
    w.change(OTHER);
    const [one, two] = await Promise.all([run({ review: { ciTime: 5_000 } }), run({ task: OTHER, review: { ciTime: 5_000 } })]);
    expect([one.end.outcome, two.end.outcome]).toEqual(["completed", "completed"]);
    expect(w.inRemote("ls-tree", "-r", "--name-only", "main", "ui/").split("\n")).toEqual(["ui/a.ts", "ui/b.ts"]);
    expect(w.shipped.toSorted()).toEqual([TASK, OTHER]);
  }, 30_000);

  describe("a change on its way", () => {
    const file = (more: object = {}) => ({ taskId: TASK, runId: "run9999999", attempt: 1, url: "", number: 1, n: 1, branch: B1, commit: "", ...more });

    it.each([["another task's", { taskId: OTHER }], ["one of the same task", {}]])("%s makes the run wait", async (_, more) => {
      start();
      w.setFile(file(more));
      const going = run();
      await new Promise((ok) => setTimeout(ok, 100));
      expect(w.calls).toEqual([]);
      w.setFile(null);
      expect((await going).end.outcome).toBe("completed");
      expect(merges()).toHaveLength(1);
    });

    it("that comes during the review does too", async () => {
      start();
      const going = run({}, () => (w.setFile(file({ taskId: OTHER })), "ready"));
      await vi.waitFor(() => expect(w.ships.any()).not.toBeNull(), 5_000);
      await new Promise((ok) => setTimeout(ok, 100));
      expect(merges()).toEqual([]);
      w.setFile(null);
      expect((await going).end.outcome).toBe("completed");
    });

    it("that can't be read holds everything back until it can", async () => {
      start();
      let broken = true;
      const any = () => {
        if (broken) throw new Error("ship.json can't be read");
        return w.ships.any();
      };
      const going = run({ review: { ships: { ...w.ships, any } } }, () => (broken = true, "ready"));
      await new Promise((ok) => setTimeout(ok, 100));
      expect(w.calls).toEqual([]);
      broken = false;
      await vi.waitFor(() => expect(broken).toBe(true), 5_000);
      await new Promise((ok) => setTimeout(ok, 200));
      expect(merges()).toEqual([]);
      broken = false;
      expect((await going).end.outcome).toBe("completed");
      expect(merges()).toHaveLength(1);
    });

    it("that this runner can't begin, since another one has the lock, asks Tasky nothing until it can", async () => {
      start();
      let tries = 0;
      const begin: typeof w.ships.begin = async (ship) => {
        if (tries++ < 3) throw new Error("Another runner has the lock");
        expect(w.calls).toEqual(["open"]);
        return w.ships.begin(ship);
      };
      const { end, log } = await run({ review: { ships: { ...w.ships, begin } } });
      expect([end.outcome, tries, merges().length]).toEqual(["completed", 4, 1]);
      expect(log.join()).toContain("can't be merged yet");
    });

    it.each<[string, Partial<World["ships"]>]>([
      ["it can't be read", { any: () => { throw new Error("no"); } }],
      ["it can't be begun", { begin: async () => Promise.reject(new Error("no")) }],
    ])("ends blocked, with nothing merged, when for too long %s", async (_, more) => {
      start();
      const { end, log } = await run({ review: { ships: { ...w.ships, ...more }, unsureTime: 60 } });
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringMatching(/another change is on its way[^]*ship\.json/) });
      nothingMerged();
      expect(w.reports.some((r) => r.state === "merging")).toBe(false);
      expect(log.length).toBeGreaterThan(0);
    });

    it("doesn't cost the review when it can't be read any more right after it", async () => {
      start();
      let broken = false;
      const any = () => {
        if (broken) throw new Error("no");
        return w.ships.any();
      };
      const { end } = await run({ review: { ships: { ...w.ships, any }, unsureTime: 60 } }, () => ((broken = true), "ready"));
      expect(end.outcome).toBe("blocked");
      expect(w.saved.get(TASK)!.ready).toBe(w.headOf(B1));
      nothingMerged();
      expect(await run({ id: "run2345678" })).toMatchObject({ rounds: 0, end: { outcome: "completed" } });
    });

    it.each([
      ["the code of a system error, without its path", Object.assign(new Error("ENOSPC: no space left, open '/srv/x'"), { code: "ENOSPC" }), "ENOSPC"],
      ["the words of its own", new Error("Another runner has the lock on ship.json"), "Another runner has the lock on ship.json"],
    ])("that can't be begun is logged with %s", async (_, error, words) => {
      start();
      const { log } = await run({ review: { ships: { ...w.ships, begin: async () => Promise.reject(error) }, unsureTime: 60 } });
      const lines = log.filter((line) => line.includes("can't be merged yet"));
      expect(lines).toEqual([expect.stringContaining(`(${words})`)]);
      expect(lines[0]).not.toContain("/srv");
    });

    it("may take as long as it needs while it can be read, and time without an answer isn't added up", async () => {
      start();
      w.setFile(file({ taskId: OTHER }));
      let n = 0;
      // Every other look fails while the other change is there.
      const any = () => {
        if (w.ships.any() && n++ % 2) throw new Error("no");
        return w.ships.any();
      };
      const going = run({ review: { ships: { ...w.ships, any }, unsureTime: 40 } });
      await new Promise((ok) => setTimeout(ok, 400));
      expect(w.calls).toEqual([]);
      w.setFile(null);
      expect((await going).end.outcome).toBe("completed");
    });

    it("is in the real ship.json before Tasky is asked, stays after the merge, and goes after a no", async () => {
      start();
      const dir = path.join(w.root, "ships");
      const file = path.join(dir, "ship.json");
      const ships = createShips({ dir, github: w.github as never, tasky: { report: w.report }, redactor: { redact: (t) => t, isIn: async () => false }, isRunning: () => true, log: () => {} });
      const there: boolean[] = [];
      w.set.answer = async () => (there.push(existsSync(file)), { answer: "no", when: "later", reason: "" });
      expect((await run({ review: { ships } })).end).toEqual({ outcome: "paused" });
      expect(existsSync(file)).toBe(false);
      w.set.answer = async () => (there.push(existsSync(file)), { answer: "go" });
      expect((await run({ review: { ships }, attempt: 2 })).end.outcome).toBe("completed");
      expect(there).toEqual([true, true]);
      expect(ships.any()).toMatchObject({ taskId: TASK, attempt: 2, number: 1, n: 1, branch: B1 });
      // Frees the lock.
      await ships.follow(AbortSignal.abort());
    });

    it("was this run's own, and is merged: nothing is left to do", async () => {
      start();
      w.setFile(file({ runId: `run${TASK}` }));
      const going = run({ attempt: 2 });
      await new Promise((ok) => setTimeout(ok, 50));
      w.squash(1);
      w.setFile(null);
      expect((await going).end).toMatchObject({ outcome: "completed" });
      expect(merges()).toEqual([]);
    });
  });

  describe("Tasky's answer", () => {
    it.each<[string, RepoReply, object]>([
      ["later", { answer: "no", when: "later", reason: "The queue is stopped." }, { outcome: "paused" }],
      ["never", { answer: "no", when: "never", reason: "A guest can open this project." }, { outcome: "blocked", reason: "A guest can open this project." }],
      ["taken, for an earlier pull request", { answer: "taken" }, { outcome: "blocked" }],
    ])("%s: no merge, and the file goes", async (_, answer, end) => {
      start();
      w.set.answer = async () => answer;
      expect((await run()).end).toMatchObject(end);
      nothingMerged();
      expect(w.calls).toEqual(["open", "begin", "merging", "drop"]);
    });

    it.each<[string, () => Promise<RepoReply>, object]>([
      ["doesn't come", () => new Promise(() => {}), { outcome: "paused" }],
      ["is an error", async () => Promise.reject(new Error("down")), { outcome: "paused" }],
      ["is a refusal", async () => Promise.reject(new TaskyError(409, "bad_state")), { outcome: "blocked" }],
    ])("%s: no merge, and the loop gets the file", async (_, answer, end) => {
      start();
      w.set.answer = answer;
      const report = (body: RepoReport, signal?: AbortSignal) => Promise.race([w.report(body, signal), new Promise<never>((_, no) => signal!.addEventListener("abort", () => no(new Error("aborted"))))]);
      expect((await run({ report })).end).toMatchObject(end);
      expect(merges()).toEqual([]);
      expect(w.calls.at(-1)).toBe("hand over");
    });
  });

  describe("GitHub's answer to the merge", () => {
    it.each([405, 409])("%i: from the start, and it is open again before the file goes", async (status) => {
      start();
      let first = true;
      w.set.merge = async () => {
        if (!first) return { sha: w.squash(1), merged: true };
        first = false;
        throw new GitHubError(status, false, "no");
      };
      expect(await run()).toMatchObject({ rounds: 1, end: { outcome: "completed" } });
      expect(w.calls).toEqual(["open", "begin", "merging", "merge 1", "open", "drop", "begin", "merging", "merge 1", "hand over"]);
    });

    it("405 each time: blocked after 5 more tries, not all at once, with what GitHub said", async () => {
      start();
      const at: number[] = [];
      w.set.merge = async () => {
        at.push(performance.now());
        throw new GitHubError(405, false, `At least 1 approving review is required ${SECRET}`);
      };
      const { end } = await run({ review: { poll: 400 } });
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("At least 1 approving review is required") });
      expect(JSON.stringify(end)).not.toContain(SECRET);
      expect(merges()).toHaveLength(6);
      expect(Math.min(...at.slice(1).map((t, i) => t - at[i]))).toBeGreaterThanOrEqual(395);
      expect(w.ships.any()).toBeNull();
    }, 15_000);

    it.each([0, 200, 502])("%i without a clear answer, but it is merged", async (status) => {
      start();
      w.set.merge = async () => {
        w.squash(1);
        throw new GitHubError(status, true, "no");
      };
      expect((await run()).end.outcome).toBe("completed");
      expect([merges().length, w.calls.at(-1)]).toEqual([1, "hand over"]);
    });

    it.each<[string, () => Promise<{ sha: string; merged: boolean }>]>([
      ["no answer", async () => Promise.reject(new GitHubError(0, true, "no"))],
      ["an error nobody expects", async () => Promise.reject(new Error("no"))],
      ["not merged", async () => ({ sha: "", merged: false })],
    ])("%s, and it isn't merged: never a second try, the loop finds out", async (_, merge) => {
      start();
      w.set.merge = merge;
      expect((await run()).end).toEqual({ outcome: "paused" });
      expect([merges().length, w.calls.at(-1)]).toEqual([1, "hand over"]);
    });

    it("a refusal for good: blocked, and open again", async () => {
      start();
      w.set.merge = async () => Promise.reject(new GitHubError(403, false, "Resource not accessible"));
      expect((await run()).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("Resource not accessible") });
      expect(w.calls.slice(-2)).toEqual(["open", "drop"]);
    });

    it("a refusal that Tasky can't be told: the loop does it", async () => {
      start();
      w.set.merge = async () => Promise.reject(new GitHubError(409, false, "no"));
      let merging = false;
      const report = async (body: RepoReport, signal?: AbortSignal) => {
        if (merging) throw new Error("down");
        merging = body.state === "merging";
        return w.report(body, signal);
      };
      expect((await run({ report })).end).toEqual({ outcome: "paused" });
      expect(w.calls.at(-1)).toBe("hand over");
    });
  });

  it("is blocked with what to set when GitHub has no ruleset", async () => {
    start();
    w.set.rules = [];
    expect((await run()).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("pull request") });
    nothingMerged();
  });

  describe("a risky change", () => {
    const risky = () => start({ "server/x.ts": "x\n", "db/schema.ts": "x\n" });

    it("waits for a person, who is asked once", async () => {
      risky();
      const { end } = await run();
      expect(end).toMatchObject({ outcome: "blocked", summary: "It looks right.", reason: expect.stringMatching(/approving review[^]*live site[^]*can't be undone/) });
      expect(w.reports.at(-1)).toMatchObject({ state: "waiting", commit: w.headOf(B1), reasons: [{ file: "db/schema.ts" }, { file: "server/x.ts" }] });
      expect(w.comments).toEqual([{ approvers: true, text: expect.stringMatching(/db\/schema\.ts[^]*server\/x\.ts/) }]);
      nothingMerged();
      // Again, also with a main that touched other files.
      w.push("main", { "ui/z.ts": "export {};\n" });
      await run({ id: "run2345678" });
      expect(w.comments).toHaveLength(1);
      w.push(B1, { "server/x.ts": "y\n" });
      await run({ id: "run3456789" });
      expect(w.comments).toHaveLength(2);
      nothingMerged();
    });

    it("shows the code of exactly this change, to copy, and in Tasky too", async () => {
      start({ "package.json": "{}\n" });
      const shown = async (id: string) => {
        const { end } = await run({ id });
        const code = w.codeAt();
        expect(w.comments.at(-1)!.text).toMatch(new RegExp(`put this code in the text of the review:\n\n\`\`\`\n${code}\n\`\`\`\n[^]*package\\.json`));
        expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining(code) });
        return code;
      };
      const first = await shown("run1234567");
      w.push("main", { "ui/z.ts": "export {};\n" });
      expect(await shown("run2345678")).toBe(first);
      expect(w.comments).toHaveLength(1);
      w.push(B1, { "package.json": "[]\n" });
      expect(await shown("run3456789")).not.toBe(first);
      expect(w.comments).toHaveLength(2);
    });

    it("asks all the same after a comment that an approval didn't count", async () => {
      start({ "package.json": "{}\n" });
      w.comments.push({ text: `[An approval](https://github.com/${NAME}/pull/1#pullrequestreview-1) didn't count.\n\n\`\`\`\n${w.codeAt()}\n\`\`\`` });
      await run();
      expect(w.comments).toHaveLength(2);
    });

    it("is not merged by an approval without the code", async () => {
      start({ "package.json": "{}\n" });
      w.review(BOB, "APPROVED", { body: "Fine." });
      expect((await run()).end).toMatchObject({ outcome: "blocked" });
      nothingMerged();
    });

    it("asks again after a comment that didn't reach GitHub, and heeds only its own", async () => {
      risky();
      await run({ github: { comment: async () => Promise.reject(new GitHubError(502, true, "no")) } });
      expect(w.comments).toEqual([]);
      await run({ id: "run2345678" });
      expect(w.comments).toHaveLength(1);
      const others: World["github"]["comments"] = async (...args) => (await w.github.comments(...args)).map((c) => ({ ...c, user: EVE }));
      await run({ id: "run3456789", github: { comments: others } });
      expect(w.comments).toHaveLength(2);
    });

    it("shows the name of a file as one piece of code in the comment", async () => {
      start({ "server/a`b\n\n# c.ts": "x\n" });
      await run();
      expect(w.comments[0].text).toContain("- `server/a b # c.ts`: ");
    });

    it("asks once also when the list is too long for a comment", async () => {
      const deep = Array.from({ length: 4 }, () => "d".repeat(200)).join("/");
      start(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`server/${deep}/${i}.ts`, "x\n"])));
      await run();
      await run({ id: "run2345678" });
      expect(w.comments.map((c) => c.text.length)).toEqual([65_000]);
    }, 15_000);

    it("merges once approved, without another review", async () => {
      risky();
      await run();
      w.review(BOB, "APPROVED");
      expect(await run({ id: "run2345678" })).toMatchObject({ rounds: 0, end: { outcome: "completed" } });
      // From waiting it is open first.
      expect(w.calls.slice(-5)).toEqual(["open", "begin", "merging", "merge 1", "hand over"]);
    });

    it("waits all the same when the comment fails, and not when Tasky refuses the report", async () => {
      risky();
      expect((await run({ github: { comment: async () => Promise.reject(new GitHubError(502, true, "no")) } })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("approving review") });
      const report = async (body: RepoReport) => (body.state === "waiting" ? Promise.reject(new TaskyError(409, "not_active")) : w.report(body));
      w.push(B1, { "server/x.ts": "y\n" });
      expect((await run({ id: "run2345678", report })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("Tasky did not take") });
      expect(w.comments).toEqual([]);
    });
  });

  it("merges nothing after a cancel before the go, and keeps no file for itself, whatever it does just then", async () => {
    /** Aborts after the `n`th call to git, GitHub or Tasky. */
    const counted = (n: number) => {
      const cancel = new AbortController();
      const names: string[] = [];
      const wrap = <T extends object>(it: T): T =>
        Object.fromEntries(
          Object.entries(it).map(([name, f]) => [
            name,
            typeof f !== "function" ? f : (...args: unknown[]) => {
              names.push(name === "report" ? (args[0] as RepoReport).state : name);
              const last = names.length === n;
              const made = f(...args);
              if (last && made instanceof Promise) return made.finally(() => cancel.abort());
              if (last) cancel.abort();
              return made;
            },
          ]),
        ) as T;
      return { cancel, names, setup: { wrap, github: wrap(w.github), report: wrap({ report: w.report }).report } };
    };
    start();
    const all = counted(Infinity);
    expect((await run(all.setup)).end.outcome).toBe("completed");
    const go = all.names.indexOf("merging") + 1;
    expect(go).toBeGreaterThan(20);
    // Each step once; the many calls in between do the same.
    for (let n = 1; n <= all.names.length; n++) {
      w.close();
      w = world();
      start();
      const one = counted(n);
      const end = await run(one.setup, undefined, one.cancel.signal).then((r) => r.end.outcome, () => "thrown");
      const where = `cancelled after ${n}: ${one.names[n - 1]}`;
      expect([where, merges().length]).toEqual([where, n < go ? 0 : 1]);
      if (n >= go) expect([where, end]).toEqual([where, "completed"]);
      if (w.calls.includes("begin")) expect([where, w.calls.filter((c) => c === "drop" || c === "hand over").length]).toEqual([where, 1]);
    }
  }, 120_000);

  it.each<[string, string, number]>([["begin", "open", 1], ["go", "open", 1], ["merge", "live", 0]])("killed after %s: the loop ends it as %s, and it is merged once", async (point, state, more) => {
    start();
    const dir = path.join(w.root, "ships");
    const github = {
      ...w.github,
      workflowRuns: async () => [{ id: 500, path: ".github/workflows/deploy.yml", head_sha: w.headOf("main"), event: "push", status: "completed", conclusion: "success", run_attempt: 1, run_started_at: new Date().toISOString() }],
      jobs: async () => [{ id: 1, name: "Deploy (live)", status: "completed", conclusion: "success", steps: [{}] }],
    };
    const runner = () => createShips({ dir, home: w.home, github: github as never, tasky: { report: w.report }, redactor: { redact: (t) => t, isIn: async () => false }, isRunning: () => true, log: () => {}, open: () => w.clone(OTHER), times: { look: 5, merge: 30 } });

    // The call works, and its answer never comes: as good as dead.
    const first = runner();
    const killed = new Promise<void>((dead) => {
      const deadly = <A extends unknown[]>(name: string, f: (...args: A) => Promise<unknown>) => (...args: A) => f(...args).then(() => (name === point ? (dead(), new Promise<never>(() => {})) : undefined)) as Promise<never>;
      void run({
        review: { ships: { ...first, begin: deadly("begin", first.begin) } },
        ...(point === "go" && { report: (body: RepoReport) => (body.state === "merging" ? deadly("go", w.report)(body) : w.report(body)) }),
        ...(point === "merge" && { github: { merge: deadly("merge", w.github.merge) } }),
      });
    });
    await killed;
    // So the lock is free, as the kernel makes it.
    first.handOver({} as Ship);
    await first.follow(AbortSignal.abort());

    const second = runner();
    const stop = new AbortController();
    const following = second.follow(stop.signal);
    const gone = () => vi.waitFor(() => expect([second.any(), w.saved.get(TASK)!.state]).toEqual([null, expect.stringMatching(/open|live/)]), 5_000);
    await gone();
    expect(w.saved.get(TASK)!.state).toBe(state);
    for (let i = 0; i < more; i++) {
      expect(await run({ attempt: 2, review: { ships: second } })).toMatchObject({ rounds: 0, end: { outcome: "completed" } });
      second.over({ id: `run${TASK}`, attempt: 2 });
      await vi.waitFor(() => expect(w.saved.get(TASK)!.state).toBe("live"), 5_000);
      await gone();
    }
    expect([merges().length, w.saved.get(TASK)!.state]).toEqual([1, "live"]);
    stop.abort();
    await following;
  }, 20_000);

  it("is tried again when git fails", async () => {
    start();
    expect((await run({ wrap: (r) => ({ ...r, fetch: async () => Promise.reject(new GitError("git fetch failed")) }) })).end).toMatchObject({ outcome: "failed", retryable: true });
    rmSync(path.join(w.home, "git"), { recursive: true, force: true });
    expect((await run()).end.outcome).toBe("completed");
  });
});
