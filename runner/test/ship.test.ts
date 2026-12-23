// After the merge: a real git with a folder as its remote, and a stand-in for
// GitHub that merges, deploys and checks as it is told. Its clock is `w.t`.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FEEDBACK_MAX, repoReport, type RepoReply, type RepoReport } from "../../lib/runner.ts";
import { GitHubError, type CheckRun, type Job, type Pull, type WorkflowRun } from "../src/github.ts";
import { createRedactor } from "../src/redact.ts";
import { openRepoAt, type Repo } from "../src/repo.ts";
import { checksOf, createShips, REQUIRED_CHECKS, type Ship } from "../src/ship.ts";
import { BadToken, createTasky, TaskyError } from "../src/tasky.ts";
import { fakeTasky } from "./fake-tasky.ts";

const TASK = "task123456";
const NAME = "acme/app";
const BRANCH = `tasky/${TASK}-1`;
const REVERT = `${BRANCH}-revert`;
const BOT = "app[bot]";
const SECRET = `tskr_${"a1".repeat(21)}b`;
const MIN = 60_000;
// The lock and the folders of a task need Linux.
const windows = process.platform === "win32";
if (windows) console.log("Skipped on Windows: ship.json's lock is an abstract socket (Linux). CI runs these tests.");

let root: string;
let home: string;
let dir: string;
let remote: string;
let seed: string;
let saved: NodeJS.ProcessEnv;

/** The test's own git. It never leaves the temporary folder. */
function git(cwd: string, ...args: string[]): string {
  if (!realpathSync(cwd).startsWith(root + path.sep)) throw new Error("outside the temporary folder");
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@example.com" };
  return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
const at = (ref: string) => git(remote, "rev-parse", ref);
const show = (what: string) => git(remote, "show", what);

/** A commit on a branch of the remote. */
function push(branch: string, files: Record<string, string>, from = branch): string {
  git(seed, "fetch", "--quiet", "origin");
  git(seed, "checkout", "--quiet", "-B", "work", `origin/${from}`);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(seed, name)), { recursive: true });
    writeFileSync(path.join(seed, name), text);
  }
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "person");
  git(seed, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
  return git(seed, "rev-parse", "HEAD");
}

beforeEach(() => {
  if (windows) return;
  saved = { ...process.env };
  delete process.env.GIT_DIR;
  delete process.env.GIT_WORK_TREE;
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-ship-")));
  home = path.join(root, "home");
  dir = path.join(home, "runner");
  remote = path.join(root, "remote.git");
  seed = path.join(root, "seed");
  for (const folder of [dir, remote, seed]) mkdirSync(folder, { recursive: true });
  git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  git(seed, "init", "--quiet", "--initial-branch=main");
  git(seed, "remote", "add", "origin", remote);
  writeFileSync(path.join(seed, "a.txt"), "one\ntwo\n");
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "first");
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
});
afterEach(() => {
  if (windows) return;
  process.env = saved;
  rmSync(root, { recursive: true, force: true });
});

/** What a Deploy run, or CI, comes to. */
type Result = "ok" | "ci" | "deploy" | "lost runner" | "waiting" | "cancelled early" | "cancelled late" | "cancelled after a fault" | "timed out";
const DONE: Record<Exclude<Result, "waiting">, [string, Partial<Job>]> = {
  ok: ["success", { conclusion: "success", steps: [{ conclusion: "success" }] }],
  ci: ["failure", { conclusion: "skipped", steps: [] }],
  deploy: ["failure", { conclusion: "failure", steps: [{ conclusion: "success" }, { conclusion: "failure" }] }],
  "lost runner": ["failure", { conclusion: "failure", steps: [{ conclusion: "success" }, { conclusion: null }] }],
  "cancelled early": ["cancelled", { conclusion: "cancelled", steps: [] }],
  "cancelled late": ["cancelled", { conclusion: "cancelled", steps: [{ conclusion: "cancelled" }] }],
  "cancelled after a fault": ["cancelled", { conclusion: "cancelled", steps: [{ conclusion: "failure" }] }],
  "timed out": ["failure", { conclusion: "timed_out", steps: [{ conclusion: "cancelled" }] }],
};
const DEPLOY = ".github/workflows/deploy.yml";
const CI = ".github/workflows/ci.yml";

/** GitHub and Tasky. Both outlive a runner. */
function world() {
  const w = {
    t: Date.parse("2026-01-01T12:00:00Z"),
    pulls: [] as Pull[],
    runs: [] as WorkflowRun[],
    jobs: new Map<number, Job[]>(),
    comments: [] as { id: number; user: { id: number; login: string }; body: string }[],
    reports: [] as RepoReport[],
    /** Done to GitHub, in order. */
    acts: [] as string[],
    /** Each time the runner asked for a merge, also in vain. */
    asked: [] as { holdsMain: boolean; isHead: boolean }[],
    /** The next results of Deploy, of a new run or a new try. Then "ok". */
    deploys: [] as Result[],
    /** The same for the checks of a commit. */
    ci: [] as ("ok" | "red" | "waiting")[],
    /** The CI run of a commit, before anybody sees it. */
    onCheck: (run: WorkflowRun): unknown => run,
    /** Before the runner's merge: true refuses it. */
    onMerge: (): boolean => false,
    tasky: (async () => ({ answer: "taken" })) as (report: RepoReport, signal?: AbortSignal) => Promise<RepoReply>,
  };
  let id = 100;
  const end = (run: WorkflowRun, result: Result) => {
    const [conclusion, job] = result === "waiting" ? [null, {}] : DONE[result];
    Object.assign(run, { status: result === "waiting" ? "in_progress" : "completed", conclusion });
    w.jobs.set(run.id, [{ name: "CI / x", conclusion: "success" }, { name: "Build and push image", conclusion: "success" }, { name: "Deploy (test)", ...job }] as Job[]);
  };
  const deploy = (sha: string, result: Result = w.deploys.shift() ?? "ok") => {
    const iso = new Date(w.t).toISOString();
    const run = { id: ++id, name: "Deploy", path: DEPLOY, head_sha: sha, head_branch: "main", event: "push", status: "", conclusion: null, run_attempt: 1, created_at: iso, run_started_at: iso } as WorkflowRun;
    w.runs.push(run);
    end(run, result);
    return run;
  };
  /** Started with "Run workflow", on main as it is. */
  const dispatch = (result: Result, to = "test") => {
    const run = Object.assign(deploy(at("main"), result), { event: "workflow_dispatch" });
    w.jobs.get(run.id)![2].name = `Deploy (${to})`;
    return run;
  };
  const checks = new Map<string, CheckRun[]>();
  const check = (sha: string, result: "ok" | "red" | "waiting") =>
    void checks.set(sha, REQUIRED_CHECKS.map((name, n) => ({ id: ++id, name, status: result === "waiting" ? "queued" : "completed", conclusion: result === "waiting" ? null : result === "red" && n === 1 ? "failure" : "success", app: { slug: "github-actions" } }) as CheckRun));
  const open = (branch: string, title: string): Pull => {
    const number = w.pulls.length + 1;
    const pull = { number, html_url: `https://github.com/${NAME}/pull/${number}`, state: "open", title, body: "", user: { id: 1, login: BOT }, head: { ref: branch, sha: at(branch), repo: { full_name: "Acme/App" } }, base: { ref: "main", sha: "" }, merged_at: null, merge_commit_sha: null } as Pull;
    w.pulls.push(pull);
    return pull;
  };
  /** Squash, and the push to main that starts Deploy. */
  const merge = (pull: Pull, by = BOT) => {
    git(seed, "fetch", "--quiet", "origin");
    git(seed, "checkout", "--quiet", "-B", "work", "origin/main");
    git(seed, "merge", "--quiet", "--squash", `origin/${pull.head.ref}`);
    git(seed, "commit", "--quiet", "-m", pull.title);
    git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    Object.assign(pull, { state: "closed", merged_at: new Date(w.t).toISOString(), merged_by: { id: 1, login: by }, merge_commit_sha: at("main") });
    return deploy(at("main"));
  };
  const find = (number: number) => {
    const pull = w.pulls.find((p) => p.number === number)!;
    if (pull.state === "open") pull.head.sha = at(pull.head.ref);
    return { ...pull, head: { ...pull.head } };
  };
  const github: Parameters<typeof createShips>[0]["github"] = {
    token: async () => "github-token",
    botLogin: async () => BOT,
    pull: async (_, number) => find(number),
    pulls: async (_, branch) => w.pulls.filter((p) => p.head.ref === branch).map((p) => ({ ...find(p.number), merged_by: undefined })),
    createPull: async (_, { head, title }) => {
      if (w.pulls.some((p) => p.head.ref === head && p.state === "open")) throw new GitHubError(422, false, "A pull request already exists");
      w.acts.push("create");
      return open(head, title);
    },
    updatePull: async (_, number, more) => {
      w.acts.push("close");
      return Object.assign(w.pulls[number - 1], more);
    },
    merge: async (_, number, { sha }) => {
      w.asked.push({ holdsMain: git(remote, "merge-base", sha, "main") === at("main"), isHead: sha === at(w.pulls[number - 1].head.ref) });
      if (w.onMerge()) throw new GitHubError(405, false, "GitHub answered 405 to merge: Base branch was modified");
      const pull = find(number);
      if (pull.head.sha !== sha) throw new GitHubError(409, false, "Head branch was modified");
      if (git(remote, "merge-base", sha, "main") !== at("main")) throw new GitHubError(405, false, "not up to date");
      w.acts.push("merge");
      merge(w.pulls[number - 1]);
      return { sha: at("main"), merged: true };
    },
    comment: async (_, number, body, to) => {
      w.acts.push("comment");
      w.comments.push({ id: number, user: { id: 1, login: BOT }, body: `${to?.approvers ? "@alice " : ""}${body}` });
      return { id: 1 };
    },
    comments: async (_, number) => w.comments.filter((c) => c.id === number),
    checkRuns: async (_, sha) => {
      if (!checks.has(sha)) {
        check(sha, w.ci.shift() ?? "ok");
        const run = { id: ++id, path: CI, head_sha: sha, head_branch: REVERT, event: "pull_request", status: "completed", conclusion: "", run_attempt: 1 } as WorkflowRun;
        w.onCheck(run);
        w.runs.push(run);
      }
      return checks.get(sha)!;
    },
    workflowRuns: async (_, by) => w.runs.filter((r) => (!by.head_sha || r.head_sha === by.head_sha) && (!by.branch || r.head_branch === by.branch) && (!by.event || r.event === by.event) && (!by.created || Date.parse(r.created_at) >= Date.parse(by.created.slice(2)))).map((r) => ({ ...r })),
    jobs: async (_, id) => w.jobs.get(id)!,
    rerunFailedJobs: async (_, id) => {
      const run = w.runs.find((r) => r.id === id)!;
      w.acts.push(`rerun ${run.path === CI ? "ci" : "deploy"}`);
      run.run_attempt++;
      run.run_started_at = new Date(w.t).toISOString();
      if (run.path === CI) check(run.head_sha, w.ci.shift() ?? "ok");
      else end(run, w.deploys.shift() ?? "ok");
    },
  };
  // What main was before is live.
  deploy(at("main"), "ok");
  w.runs[0].created_at = "2025-12-01T00:00:00Z";
  const tasky = {
    report: async (body: RepoReport, signal?: AbortSignal) => {
      const answer = await w.tasky(repoReport.parse(body), signal);
      w.reports.push(body);
      return answer;
    },
  };
  return Object.assign(w, { github, taskyApi: tasky, open, merge, deploy, dispatch, end, find });
}
type World = ReturnType<typeof world>;

/** The task's change, pushed and with its pull request. */
function change(w: World, files: Record<string, string> = { "a.txt": "one\nTWO\n" }, more: Partial<Ship> = {}): Ship {
  const commit = push(BRANCH, files, "main");
  const pull = w.open(BRANCH, "feat: two");
  return { taskId: TASK, runId: "run1234567", attempt: 1, url: pull.html_url, number: pull.number, n: 1, branch: BRANCH, commit, ...more };
}

type Options = Partial<Parameters<typeof createShips>[0]>;
const made: ReturnType<typeof createShips>[] = [];
function runner(w: World, o: Options = {}) {
  const lines: string[] = [];
  const ships = createShips({
    dir, home, github: w.github, tasky: w.taskyApi, redactor: createRedactor({ token: SECRET, home }), isRunning: () => false, log: (line) => lines.push(line),
    now: () => w.t, open: (p) => openRepoAt(remote, p), times: { look: 2, token: 5 }, ...o,
  });
  made.push(ships);
  const stop = new AbortController();
  let done: Promise<void> | undefined;
  return {
    ships, lines, stop,
    go: () => void (done = ships.follow(stop.signal)),
    /** As a killed process: the lock is free, the file stays. */
    kill: async () => {
      stop.abort();
      await done;
      ships.handOver({} as Ship);
      await ships.follow(stop.signal);
    },
  };
}
afterEach(async () => {
  for (const ships of made.splice(0)) {
    ships.handOver({} as Ship);
    await ships.follow(AbortSignal.abort());
  }
});
const file = () => path.join(dir, "ship.json");
const until = (is: () => unknown) => vi.waitFor(() => { if (!is()) throw new Error("not yet"); }, { timeout: 20_000, interval: 5 });
const ends = (w: World) => w.reports.filter((r) => r.state !== "merging");
/** GitHub, with `act` right after its answer to the call `name`. */
const after = (w: World, name: keyof World["github"], act: (answer: never, ...args: never[]) => unknown): World["github"] => {
  const call = w.github[name] as (...args: unknown[]) => Promise<unknown>;
  return { ...w.github, [name]: async (...args: unknown[]) => {
    const answer = await call(...args);
    await (act as (...args: unknown[]) => unknown)(answer, ...args);
    return answer;
  } };
};
/** Until the runner has had time for several whole looks. */
const looks = async (w: World) => {
  let calls = 0;
  w.github = Object.assign(w.github, { workflowRuns: after(w, "workflowRuns", () => calls++).workflowRuns });
  await until(() => calls > 8);
};
const later = () => new Promise((done) => setTimeout(done, 60));

/** Merged by the runner, then followed until the file is gone. */
async function ship(w: World, o: Options & { files?: Record<string, string>; by?: string; more?: Partial<Ship>; before?: (r: ReturnType<typeof runner>) => unknown } = {}) {
  const s = change(w, o.files, o.more);
  const r = runner(w, o);
  await r.ships.begin(s);
  w.merge(w.pulls[0], o.by);
  r.ships.handOver(s);
  r.go();
  await o.before?.(r);
  await until(() => !existsSync(file()));
  await r.kill();
  return { s, r, end: ends(w).at(-1) as RepoReport & { reason: string; feedback?: string } };
}

describe("checksOf", () => {
  const run = (name: string, more: Partial<CheckRun> = {}) => ({ id: 1, name, status: "completed", conclusion: "success", app: { slug: "github-actions" }, ...more }) as CheckRun;
  const all = REQUIRED_CHECKS.map((name) => run(name));
  it.each<[string, CheckRun[], string]>([
    ["all green", all, "green"],
    ["none", [], "waiting"],
    ["one missing", all.slice(1), "waiting"],
    ["one at work", [...all.slice(1), run(REQUIRED_CHECKS[0], { status: "in_progress", conclusion: null })], "waiting"],
    ["one red", [...all.slice(1), run(REQUIRED_CHECKS[0], { conclusion: "failure" })], "red"],
    ["one skipped", [...all.slice(1), run(REQUIRED_CHECKS[0], { conclusion: "skipped" })], "red"],
    ["a newer red one", [...all, run(REQUIRED_CHECKS[0], { id: 2, conclusion: "failure" })], "red"],
    ["a newer green one", [run(REQUIRED_CHECKS[0], { conclusion: "failure" }), ...all.map((r) => ({ ...r, id: 2 }))], "green"],
    ["one of another app", [...all.slice(1), run(REQUIRED_CHECKS[0], { app: { slug: "other" } })], "red"],
    ["another red check that isn't asked for", [...all, run("lint", { conclusion: "failure" })], "green"],
  ])("%s", (_, runs, is) => expect(checksOf(runs)).toBe(is));

  it("names the jobs of ci.yml", () => {
    const yml = readFileSync(path.join(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8");
    for (const name of REQUIRED_CHECKS) expect(yml).toContain(`    name: ${name}\n`);
  });
});

describe.skipIf(windows)("ship.json", () => {
  const s: Ship = { taskId: TASK, runId: "run1234567", attempt: 1, url: `https://github.com/${NAME}/pull/1`, number: 1, n: 1, branch: BRANCH, commit: "a".repeat(40) };

  it("is there once begun, only once, and goes with a no", async () => {
    const { ships } = runner(world());
    expect(ships.any()).toBeNull();
    await ships.begin(s);
    expect(ships.any()).toEqual(s);
    await expect(ships.begin({ ...s, runId: "run2345678" })).rejects.toThrow("Another change");
    expect(ships.any()).toEqual(s);
    await ships.drop({ ...s, attempt: 2 });
    expect(ships.any()).toEqual(s);
    await ships.drop(s);
    expect(ships.any()).toBeNull();
    await ships.begin({ ...s, runId: "run2345678" });
  });

  it("lets nothing merge while it can't be read, and stays", async () => {
    const r = runner(world());
    writeFileSync(file(), "{");
    expect(() => r.ships.any()).toThrow("can't be read");
    await expect(r.ships.begin(s)).rejects.toThrow("Another change");
    r.go();
    await until(() => r.lines.length);
    expect(r.lines).toEqual([expect.stringContaining("delete the file")]);
    expect(readFileSync(file(), "utf8")).toBe("{");
  });

  it("says what to do when its end can't be read", async () => {
    const r = runner(world());
    writeFileSync(file(), JSON.stringify({ ...s, end: { state: "nonsense" } }));
    r.go();
    await until(() => r.lines.length);
    expect(r.lines).toEqual([expect.stringContaining("delete the file")]);
  });

  it("goes on when the file breaks while GitHub is out of reach", async () => {
    const w = world();
    const r = runner(w);
    await r.ships.begin(s);
    r.ships.handOver(s);
    w.github.pull = async () => {
      writeFileSync(file(), "{");
      w.t += 91 * MIN;
      throw new GitHubError(0, true, "GitHub gave no answer");
    };
    r.go();
    await until(() => ends(w).length);
    expect(ends(w)).toMatchObject([{ state: "stopped", reason: expect.stringContaining("90 minutes") }]);
  });

  it("keeps an end that was saved, however long its report took", async () => {
    const w = world();
    const r = runner(w);
    let first = true;
    const mine = change(w);
    await r.ships.begin(mine);
    r.ships.handOver(mine);
    w.tasky = async () => {
      if (!first) return { answer: "taken" };
      first = false;
      w.t += 91 * MIN;
      throw new Error("not Tasky's");
    };
    r.go();
    await later();
    w.t += 3 * MIN;
    await until(() => ends(w).length);
    expect(ends(w)).toMatchObject([{ state: "open" }]);
  });

  it("keeps its lock after a stop while a run still decides", async () => {
    const w = world();
    const a = runner(w);
    a.go();
    await a.ships.begin(s);
    a.stop.abort();
    await a.ships.follow(a.stop.signal);
    const b = runner(w);
    await expect(b.ships.begin({ ...s, runId: "run2345678" })).rejects.toThrow("lock");
    await a.ships.drop(s);
    await until(() => b.ships.begin({ ...s, runId: "run2345678" }));
  });

  it("belongs to one process: a second one neither follows it nor begins one", async () => {
    const w = world();
    const mine = change(w);
    const a = runner(w);
    await a.ships.begin(mine);
    w.merge(w.pulls[0]);
    const b = runner(w);
    b.go();
    await until(() => b.lines.some((line) => line.includes("lock")));
    await later();
    expect(w.reports).toEqual([]);
    await expect(b.ships.begin(s)).rejects.toThrow("lock");
    await a.kill();
    await until(() => !existsSync(file()));
    expect(ends(w)).toMatchObject([{ state: "live" }]);
  });

  it("isn't touched while its run is at work, and is followed once the attempt has ended", async () => {
    const w = world();
    const mine = change(w);
    const r = runner(w);
    r.go();
    await r.ships.begin(mine);
    w.t += 10 * MIN;
    await later();
    r.ships.over({ id: mine.runId, attempt: 2 });
    await later();
    expect(w.reports).toEqual([]);
    r.ships.over({ id: mine.runId, attempt: 1 });
    await later();
    // A merge that was asked for may still come.
    expect(w.reports).toEqual([]);
    w.t += 3 * MIN;
    await until(() => !existsSync(file()));
    expect(w.reports).toEqual([{ taskId: TASK, runId: mine.runId, number: 1, state: "open", url: mine.url, n: 1, commit: mine.commit }]);
  });

  it("holds a run that is claimed again before the 2 minutes are over", async () => {
    const w = world();
    const mine = change(w);
    const before = runner(w);
    await before.ships.begin(mine);
    await before.kill();
    const r = runner(w);
    r.go();
    w.t += MIN;
    await later();
    expect(r.ships.any()).toEqual(mine);
    await expect(r.ships.begin({ ...mine, attempt: 2 })).rejects.toThrow("Another change");
    w.t += 2 * MIN;
    await until(() => !r.ships.any());
    await r.ships.begin({ ...mine, attempt: 2 });
    await later();
    expect(w.reports).toMatchObject([{ state: "open" }]);
    expect(r.ships.any()).toMatchObject({ attempt: 2 });
  });

  it("is reported again, at once, after a kill between the report and the deletion", async () => {
    const w = world();
    const mine = change(w);
    const killed = runner(w);
    w.tasky = async () => {
      killed.stop.abort();
      throw new Error("killed");
    };
    await killed.ships.begin(mine);
    killed.ships.handOver(mine);
    killed.go();
    await later();
    w.t += 3 * MIN;
    await until(() => killed.stop.signal.aborted);
    await killed.kill();
    expect(existsSync(file())).toBe(true);
    w.tasky = async () => ({ answer: "taken" });
    const r = runner(w);
    r.go();
    await until(() => !existsSync(file()));
    expect(w.reports).toMatchObject([{ state: "open" }]);
  });
});

describe.skipIf(windows)("the deploy", () => {
  it("is live, and Tasky heard of it", async () => {
    const w = world();
    const { s, end } = await ship(w);
    expect(end).toEqual({ taskId: TASK, runId: s.runId, number: 1, state: "live" });
    expect(w.reports[0]).toMatchObject({ state: "merging", commit: s.commit });
    expect(w.acts).toEqual([]);
    expect(existsSync(path.join(dir, "ship"))).toBe(false);
  });

  it("is run again once when CI or the build failed, and when a person stopped it early", async () => {
    for (const first of ["ci", "cancelled early"] as const) {
      const w = world();
      w.deploys = [first, "ok"];
      git(remote, "update-ref", "-d", `refs/heads/${BRANCH}`);
      const { end } = await ship(w, { files: { "a.txt": `one\n${first}\n` } });
      expect(end.state).toBe("live");
      expect(w.acts).toEqual(["rerun deploy"]);
    }
  });

  it.each<[string, Result[], string, string[]]>([
    ["CI failed twice", ["ci", "ci"], "Nothing was deployed", ["rerun deploy", "comment"]],
    ["it was cut off", ["cancelled late"], "isn't known", ["comment"]],
    ["its runner was lost", ["lost runner"], "isn't known", ["comment"]],
    ["it was cut off after a step failed", ["cancelled after a fault"], "isn't known", ["comment"]],
    ["it ran out of time", ["timed out"], "isn't known", ["comment"]],
  ])("is stopped without a revert when %s", async (_, deploys, reason, acts) => {
    const w = world();
    w.deploys = [...deploys];
    const { end } = await ship(w);
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining(reason) });
    expect(w.acts).toEqual(acts);
    expect(w.comments[0].body).toMatch(/^@alice .*did not succeed/);
  });

  it("is stopped 90 minutes after its last try began, not before", async () => {
    const w = world();
    w.deploys = ["ci", "waiting"];
    const { end } = await ship(w, {
      before: async () => {
        await until(() => w.acts.includes("rerun deploy"));
        w.t += 89 * MIN;
        await later();
        expect(ends(w)).toEqual([]);
        w.t += 2 * MIN;
      },
    });
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining("90 minutes") });
    expect(w.acts).toEqual(["rerun deploy", "comment"]);
  });

  it("is stopped when GitHub starts none", async () => {
    const w = world();
    const { end } = await ship(w, {
      before: async () => {
        w.runs.length = 1;
        await until(() => w.reports.length);
        await later();
        w.t += 91 * MIN;
      },
      files: { "a.txt": "x\n" },
      github: { ...w.github, workflowRuns: async (n, by) => (await w.github.workflowRuns(n, by)).filter((r) => r.id === w.runs[0].id) },
    });
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining("no deploy") });
  });

  it("follows a newer push that holds the commit, and never runs the older one again", async () => {
    const w = world();
    w.deploys = ["cancelled early"];
    const s = change(w);
    const r = runner(w);
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    const newer = w.deploy(push("main", { "b.txt": "b\n" }), "waiting");
    r.ships.handOver(s);
    r.go();
    await until(() => w.reports.length);
    await later();
    expect(ends(w)).toEqual([]);
    w.end(newer, "ok");
    await until(() => ends(w).length);
    expect(ends(w)).toMatchObject([{ state: "live" }]);
    expect(w.acts).toEqual([]);
  });

  it("isn't taken for live by a run of an older commit", async () => {
    const w = world();
    w.deploys = ["waiting"];
    const s = change(w);
    const r = runner(w);
    await r.ships.begin(s);
    const before = at("main");
    w.merge(w.pulls[0]);
    w.deploy(before, "ok");
    r.ships.handOver(s);
    r.go();
    await until(() => w.reports.length);
    await later();
    expect(ends(w)).toEqual([]);
  });

  it.each<[string, Parameters<typeof ship>[1], (w: World) => void, string]>([
    ["a person merged it", { by: "alice" }, () => {}, "A person merged it"],
    ["it is said that a person merged it", { more: { byPerson: true } }, () => {}, "A person merged it"],
    ["it changes db/", { files: { "db/migrations/1.sql": "select 1;\n" } }, () => {}, "db/"],
    ["what was before it isn't live", {}, (w) => void (w.runs[0].conclusion = "failure"), "Other commits"],
  ])("is never reverted when %s", async (_, o, act, reason) => {
    const w = world();
    w.deploys = ["deploy"];
    act(w);
    const { end } = await ship(w, o);
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining(reason) });
    expect(w.pulls).toHaveLength(1);
    expect(w.acts).toEqual(["comment"]);
  });

  it("is never reverted when a newer push failed with it", async () => {
    const w = world();
    w.deploys = ["cancelled early"];
    const s = change(w);
    const r = runner(w);
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    w.deploy(push("main", { "b.txt": "b\n" }), "deploy");
    r.ships.handOver(s);
    r.go();
    await until(() => ends(w).length);
    expect(ends(w)).toMatchObject([{ state: "stopped", reason: expect.stringContaining("Other commits") }]);
    expect(w.acts).toEqual(["comment"]);
  });

  it.each<[string, Result, string]>([
    ["succeeds", "ok", "live"],
    ["fails", "deploy", "reverted"],
    ["is cut off", "cancelled late", "stopped"],
  ])("is followed to its end when the runner stopped meanwhile and it %s", async (_, result, state) => {
    const w = world();
    w.deploys = ["waiting"];
    const s = change(w);
    const first = runner(w);
    await first.ships.begin(s);
    w.merge(w.pulls[0]);
    first.ships.handOver(s);
    first.go();
    await until(() => w.reports.length);
    await first.kill();
    expect(ends(w)).toEqual([]);
    w.end(w.runs[1], result);
    const r = runner(w);
    r.go();
    await until(() => !existsSync(file()));
    expect(ends(w)).toMatchObject([{ state }]);
  });

  it("isn't given up at the first empty list, however late the runner is back", async () => {
    const w = world();
    let empty = true;
    const { workflowRuns } = w.github;
    w.github.workflowRuns = async (...a) => (empty ? [] : workflowRuns(...a));
    const { end } = await ship(w, {
      more: {},
      before: async () => {
        await later();
        expect(ends(w)).toEqual([]);
        empty = false;
      },
      now: () => w.t + 100 * MIN,
    });
    expect(end.state).toBe("live");
  });

  it("isn't run again while a newer push has no deploy yet", async () => {
    const w = world();
    w.deploys = ["ci"];
    const s = change(w);
    const r = runner(w);
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    const newer = push("main", { "b.txt": "b\n" });
    r.ships.handOver(s);
    r.go();
    await until(() => w.reports.length);
    await later();
    expect(w.acts).toEqual([]);
    w.deploy(newer, "ok");
    await until(() => ends(w).length);
    expect(ends(w)).toMatchObject([{ state: "live" }]);
    expect(w.acts).toEqual([]);
  });

  it("is never reverted when what was merged isn't the runner's commit", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const { end } = await ship(w, { more: { commit: "b".repeat(40) } });
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining("A person merged it") });
  });

  it("is told to the approvers also when someone else wrote the same words", async () => {
    const w = world();
    w.deploys = ["cancelled late"];
    w.comments.push({ id: 1, user: { id: 9, login: "mallory" }, body: "This change was merged, but its deploy did not succeed." });
    await ship(w);
    expect(w.comments).toHaveLength(2);
  });

  it("is told to them also when the review's comment names a file like these words", async () => {
    const w = world();
    w.deploys = ["cancelled late"];
    w.comments.push({ id: 1, user: { id: 1, login: BOT }, body: "@alice\n\nThis change needs an approving review.\n\n- `This change was merged, but its deploy did not succeed.`: it is new" });
    await ship(w);
    expect(w.comments).toHaveLength(2);
  });

  it("waits as long as GitHub asks before it tries the comment again", async () => {
    const w = world();
    w.deploys = ["cancelled late"];
    let tries = 0;
    w.github.comment = async () => {
      tries++;
      throw new GitHubError(403, true, "GitHub answered 403 to comment: rate limit", 60_000);
    };
    const s = change(w);
    const r = runner(w);
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    r.ships.handOver(s);
    r.go();
    await until(() => tries);
    await later();
    expect(tries).toBe(1);
  });

  it("ends without the comment after 20 tries", async () => {
    const w = world();
    w.deploys = ["cancelled late"];
    let tries = 0;
    w.github.comment = async () => {
      tries++;
      throw new GitHubError(502, true, "GitHub answered 502 to comment");
    };
    const { end } = await ship(w);
    expect(end.state).toBe("stopped");
    expect(tries).toBe(20);
  });

  it("is taken back while GitHub limits comments, and told once it doesn't", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const { comment } = w.github;
    const from = w.t;
    let tries = 0;
    w.github.comment = async (...a) => {
      tries++;
      if (w.t === from) throw new GitHubError(403, true, "GitHub answered 403 to comment: rate limit", MIN);
      return comment(...a);
    };
    const { end } = await ship(w, {
      before: async () => {
        await until(() => w.acts.includes("merge"));
        await later();
        expect(tries).toBe(1);
        w.t += MIN;
      },
    });
    expect(end.state).toBe("reverted");
    expect(tries).toBe(2);
    expect(w.acts).toEqual(["create", "merge", "comment"]);
    expect(w.comments[0].body).toContain("so it was taken back with pull request #2");
  });

  it("still ends as reverted when GitHub is out of reach before the comment could be sent", async () => {
    const w = world();
    w.deploys = ["deploy"];
    w.github.comment = async () => {
      throw new GitHubError(403, true, "GitHub answered 403 to comment: rate limit", MIN);
    };
    const { end } = await ship(w, {
      before: async () => {
        await until(() => w.acts.includes("merge"));
        await later();
        await later();
        w.github.pull = async () => {
          throw new GitHubError(0, true, "GitHub gave no answer");
        };
        w.t += 91 * MIN;
      },
    });
    expect(end.state).toBe("reverted");
  });

  it("ends without the comment when GitHub limits it for 90 minutes", async () => {
    const w = world();
    w.deploys = ["deploy"];
    let tries = 0;
    w.github.comment = async () => {
      tries++;
      w.t += 31 * MIN;
      throw new GitHubError(403, true, "GitHub answered 403 to comment: rate limit", 1);
    };
    const { end } = await ship(w, { now: () => w.t++ });
    expect(end.state).toBe("reverted");
    expect(w.comments).toEqual([]);
    expect(tries).toBe(4);
  });

  it("takes nothing from GitHub for a commit that isn't one", async () => {
    const w = world();
    const opened = vi.fn();
    const s = change(w);
    const r = runner(w, { open: opened });
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    w.deploy("--output=x", "ok");
    r.ships.handOver(s);
    r.go();
    await until(() => r.lines.length);
    expect(opened).not.toHaveBeenCalled();
    expect(ends(w)).toEqual([]);
  });

  it("tells Tasky every hour that it is still at it, by whom it was merged too", async () => {
    const w = world();
    w.deploys = ["waiting"];
    await ship(w, {
      by: "alice",
      before: async () => {
        await until(() => w.reports.length === 1);
        await later();
        expect(w.reports).toHaveLength(1);
        w.t += 61 * MIN;
        await until(() => w.reports.length === 2);
        w.end(w.runs[1], "ok");
      },
    });
    expect(w.reports).toMatchObject([{ state: "merging", byPerson: true }, { state: "merging", byPerson: true }, { state: "live" }]);
  });

  it("is given up after 90 minutes without an answer from GitHub, not sooner", async () => {
    const w = world();
    const down = async () => Promise.reject(new GitHubError(0, true, "GitHub gave no answer to pull"));
    const { end, r } = await ship(w, {
      github: { ...w.github, pull: down },
      before: async (r) => {
        await until(() => r.lines.length);
        w.t += 89 * MIN;
        await later();
        expect(w.reports).toEqual([]);
        w.t += 2 * MIN;
      },
    });
    expect(end.state).toBe("stopped");
    expect(r.lines.filter((line) => line.includes("can't be followed"))).toHaveLength(1);
  });
});

describe.skipIf(windows)("what Tasky answers", () => {
  it.each<[string, () => Error]>([
    ["no longer knows the task", () => new TaskyError(404, "not_found")],
    ["has no such step", () => new TaskyError(409, "bad_state")],
  ])("is definite when it %s: the file goes", async (_, error) => {
    const w = world();
    w.tasky = async () => Promise.reject(error());
    const s = change(w);
    const r = runner(w);
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    r.ships.handOver(s);
    r.go();
    await until(() => !existsSync(file()));
  });

  it("keeps the file while it refuses the token", async () => {
    const w = world();
    let refused = 0;
    w.tasky = async () => {
      if (refused < 5) throw (refused++, new BadToken());
      expect(existsSync(file())).toBe(true);
      return { answer: "taken" };
    };
    expect((await ship(w)).end.state).toBe("live");
    expect(refused).toBe(5);
  });

  it("keeps the file after no answer and after a server error, over a restart too", async () => {
    let status = 503;
    const server = await fakeTasky(() => (status ? { status, json: { error: "internal" } } : { json: { answer: "taken" } }));
    try {
      const w = world();
      const s = change(w);
      for (const [url, code] of [["http://127.0.0.1:9", 0], [server.url, 503]] as const) {
        const r = runner(w, { tasky: createTasky({ url, token: SECRET }) });
        if (!existsSync(file())) {
          await r.ships.begin(s);
          w.merge(w.pulls[0]);
          r.ships.handOver(s);
        }
        r.go();
        await until(() => readFileSync(file(), "utf8").includes('"end"'));
        if (code) await until(() => server.calls.length);
        await r.kill();
        expect(existsSync(file())).toBe(true);
      }
      status = 0;
      runner(w, { tasky: createTasky({ url: server.url, token: SECRET }) }).go();
      await until(() => !existsSync(file()));
      expect(JSON.parse(server.calls.at(-1)!.body.toString())).toMatchObject({ state: "live", number: 1 });
    } finally {
      await server.close();
    }
  });
});

describe.skipIf(windows)("the revert", () => {
  it("takes exactly the change back, in a pull request of its own", async () => {
    const w = world();
    w.deploys = ["deploy", "ok"];
    const before = at("main^{tree}");
    const { end } = await ship(w);
    expect(end).toMatchObject({ state: "reverted", reason: expect.stringContaining("#2"), feedback: expect.stringContaining("+TWO") });
    expect(at("main^{tree}")).toBe(before);
    expect(w.pulls[1]).toMatchObject({ title: "revert: feat: two", head: { ref: REVERT } });
    expect(w.acts).toEqual(["comment", "create", "merge"]);
    expect(w.comments).toMatchObject([{ id: 1, body: expect.stringContaining("takes it back now") }]);
  });

  it("goes through while Tasky never answers", async () => {
    const w = world();
    w.deploys = ["deploy", "ok"];
    w.tasky = (_, signal) => new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("aborted"))));
    const s = change(w);
    const r = runner(w);
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    r.ships.handOver(s);
    r.go();
    await until(() => readFileSync(file(), "utf8").includes('"reverted"'));
    expect(show("main:a.txt")).toBe("one\ntwo");
  });

  it("isn't followed by another when its own deploy fails", async () => {
    const w = world();
    w.deploys = ["deploy", "deploy"];
    const { end } = await ship(w);
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining("isn't live either") });
    expect(w.acts).toEqual(["comment", "create", "merge"]);
  });

  it.each([[5, "reverted"], [99, "stopped"]] as const)("is made again when main moves %i times, 5 times at most", { timeout: 20_000 }, async (moves, state) => {
    const w = world();
    w.deploys = ["deploy"];
    let moved = 0;
    w.onMerge = () => moved < moves && !!push("main", { "b.txt": `${++moved}\n` });
    const { end } = await ship(w, { times: { look: 2, rerun: 0 } });
    expect(end.state).toBe(state);
    if (state === "reverted") expect([show("main:a.txt"), show("main:b.txt")]).toEqual(["one\ntwo", "5"]);
    else expect(moved).toBeLessThanOrEqual(6);
  });

  it("is stopped when it conflicts with what came after", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const s = change(w);
    const r = runner(w, { times: { look: 2, rerun: 0 } });
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    push("main", { "a.txt": "one\nthree\n" });
    r.ships.handOver(s);
    r.go();
    await until(() => ends(w).length);
    expect(ends(w)).toMatchObject([{ state: "stopped", reason: expect.stringContaining("could not be taken back") }]);
    expect(w.pulls).toHaveLength(1);
  });

  describe("when the change goes live again", () => {
    /** Until the revert waits for its checks. */
    const waiting = async (w: World) => {
      w.deploys = ["deploy"];
      w.ci = ["waiting"];
      const s = change(w);
      const r = runner(w);
      await r.ships.begin(s);
      w.merge(w.pulls[0]);
      r.ships.handOver(s);
      r.go();
      await until(() => w.runs.some((run) => run.path === CI));
      return r;
    };
    const untouched = (w: World) => {
      expect(w.asked).toEqual([]);
      expect(show("main:a.txt")).toBe("one\nTWO");
      expect(w.pulls[1].state).toBe("closed");
      expect(w.acts).toEqual(["comment", "create", "close"]);
    };

    it.each<[string, Result, string]>([
      ["with a person's fix", "ok", "live"],
      ["not even with a person's fix", "deploy", "stopped"],
    ])("%s, that deploy decides, and the revert is closed", async (_, result, state) => {
      const w = world();
      await waiting(w);
      w.ci = [];
      const fix = w.deploy(push("main", { "fix.txt": "x\n" }), "waiting");
      await looks(w);
      expect(ends(w)).toEqual([]);
      w.end(fix, result);
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state }]);
      untouched(w);
    });

    it("waits for the deploy of a push that GitHub doesn't list yet", async () => {
      const w = world();
      const r = await waiting(w);
      const fix = push("main", { "fix.txt": "x\n" });
      await looks(w);
      expect(w.runs.filter((run) => run.path === CI)).toHaveLength(1);
      w.deploy(fix, "ok");
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "live" }]);
      untouched(w);
      await r.kill();
    });

    it("sees it also right before the merge", async () => {
      const w = world();
      w.deploys = ["deploy"];
      w.github = after(w, "checkRuns", () => w.end(w.runs[1], "ok"));
      const { end } = await ship(w);
      expect(end.state).toBe("live");
      untouched(w);
    });

    it("is live also after a kill between closing the revert and the end", async () => {
      const w = world();
      const r = await waiting(w);
      const { updatePull } = w.github;
      w.github.updatePull = async (...a) => {
        await updatePull(...a);
        r.stop.abort();
        throw new Error("killed");
      };
      w.end(w.runs[1], "ok");
      await until(() => r.stop.signal.aborted);
      await r.kill();
      runner(w).go();
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "live" }]);
      untouched(w);
    });

    it("closes nothing that isn't the runner's", async () => {
      const w = world();
      await waiting(w);
      w.pulls[1].user.login = "alice";
      w.end(w.runs[1], "ok");
      await until(() => !existsSync(file()));
      expect(w.pulls[1].state).toBe("open");
    });

    it.each([["GitHub answers that it", false], ["GitHub refuses that since it", true]])("isn't closed when %s was merged", async (_, refused) => {
      const w = world();
      await waiting(w);
      w.github.updatePull = async () => {
        if (!w.pulls[1].merged_at) w.merge(w.pulls[1], "alice");
        if (refused) throw new GitHubError(422, false, "GitHub answered 422");
        return w.find(2);
      };
      w.end(w.runs[1], "ok");
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "reverted" }]);
    });

    it("ends also when GitHub refuses to close it", async () => {
      const w = world();
      await waiting(w);
      w.github.updatePull = async () => {
        throw new GitHubError(403, false, "GitHub answered 403");
      };
      w.end(w.runs[1], "ok");
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "live" }]);
    });

    it("doesn't speak of newer commits when a person ran the same deploy again", async () => {
      const w = world();
      await waiting(w);
      w.end(w.runs[1], "cancelled late");
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "stopped", reason: expect.not.stringMatching(/newer/i) }]);
    });

    it("isn't mixed up with the deploy of the revert, merged in that moment", async () => {
      const w = world();
      w.deploys = ["deploy"];
      let merged = false;
      const { pull } = w.github;
      w.github.pull = async (repo, number) => {
        const answer = await pull(repo, number);
        // Right after the runner read that it is open.
        if (number === 2 && !merged) {
          merged = true;
          w.merge(w.pulls[1], "alice");
        }
        return answer;
      };
      const { end } = await ship(w);
      expect(end.state).toBe("reverted");
      expect(w.acts).not.toContain("close");
    });
  });

  describe("a newer push that took the change back", () => {
    const back = { "a.txt": "one\ntwo\n" };

    it.each<[string, () => string]>([
      ["by hand", () => push("main", back)],
      ["after another push to the same file", () => (push("main", { "a.txt": "zero\none\nTWO\n" }), push("main", { "a.txt": "zero\none\ntwo\n" }))],
    ])("ends it as stopped before the first look, %s", async (_, act) => {
      const w = world();
      w.deploys = ["deploy"];
      const s = change(w, { "a.txt": "one\nTWO\n" });
      const r = runner(w);
      await r.ships.begin(s);
      w.merge(w.pulls[0]);
      w.deploy(act(), "ok");
      r.ships.handOver(s);
      r.go();
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "stopped", reason: expect.stringContaining("took it back") }]);
      expect(w.acts).toEqual(["comment"]);
    });

    it.each(["while the revert waits for CI", "right before its merge"])("ends it as stopped %s", async (when) => {
      const w = world();
      w.deploys = ["deploy"];
      const waits = when.includes("waits");
      if (waits) w.ci = ["waiting"];
      let done = false;
      const act = () => done || (done = !!w.deploy(push("main", back), "ok"));
      if (!waits) w.github = after(w, "checkRuns", act);
      const { end } = await ship(w, { before: async () => waits && (await until(() => w.runs.some((r) => r.path === CI)), act()) });
      expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining("took it back") });
      expect(end.reason).not.toContain("known");
      expect(w.acts).toEqual(["comment", "create", "close"]);
      expect(w.asked).toEqual([]);
    });

    it("decides also when the change was live before", async () => {
      const w = world();
      const s = change(w);
      const r = runner(w);
      await r.ships.begin(s);
      w.merge(w.pulls[0]);
      w.deploy(push("main", back), "ok");
      r.ships.handOver(s);
      r.go();
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "stopped", reason: expect.stringContaining("took it back") }]);
    });

    it("isn't the last word while a newer one that brings it again is being deployed", async () => {
      const w = world();
      w.deploys = ["deploy"];
      const s = change(w);
      const r = runner(w);
      await r.ships.begin(s);
      w.merge(w.pulls[0]);
      w.deploy(push("main", back), "ok");
      const again = w.deploy(push("main", { "a.txt": "one\nTWO\n" }), "waiting");
      r.ships.handOver(s);
      r.go();
      await until(() => w.reports.length);
      await later();
      expect(ends(w)).toEqual([]);
      w.end(again, "ok");
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "live" }]);
    });

    it("counts for the revert too: one that is undone is no revert", async () => {
      const w = world();
      w.deploys = ["deploy", "waiting"];
      const { end } = await ship(w, {
        before: async () => {
          await until(() => w.acts.includes("merge"));
          w.end(w.runs.filter((r) => r.path === DEPLOY).at(-1)!, "cancelled late");
          w.deploy(push("main", { "a.txt": "one\nTWO\n" }), "ok");
        },
      });
      expect(end.state).toBe("stopped");
    });
  });

  describe("a deploy started with Run workflow", () => {
    it.each(["before the revert", "while the revert waits for CI", "right before its merge"])("makes the change live %s", async (when) => {
      const w = world();
      w.deploys = ["deploy"];
      if (when.includes("waits")) w.ci = ["waiting"];
      if (when.includes("right")) w.github = after(w, "checkRuns", () => w.runs.some((r) => r.event === "workflow_dispatch") || w.dispatch("ok"));
      const s = change(w);
      const r = runner(w);
      await r.ships.begin(s);
      w.merge(w.pulls[0]);
      if (when.startsWith("before")) w.dispatch("ok");
      r.ships.handOver(s);
      r.go();
      if (when.includes("waits")) {
        await until(() => w.runs.some((run) => run.path === CI));
        w.dispatch("ok");
      }
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "live" }]);
      expect(w.asked).toEqual([]);
      expect(w.acts).toEqual(when.startsWith("before") ? [] : ["comment", "create", "close"]);
    });

    it("makes the revert live too", async () => {
      const w = world();
      w.deploys = ["deploy", "waiting"];
      const { end } = await ship(w, {
        before: async () => {
          await until(() => w.acts.includes("merge"));
          const own = w.runs.filter((r) => r.path === DEPLOY).at(-1)!;
          const second = w.dispatch("waiting");
          w.end(own, "deploy");
          await later();
          expect(ends(w)).toEqual([]);
          w.end(second, "ok");
        },
      });
      expect(end.state).toBe("reverted");
    });

    it.each<Result>(["ok", "waiting"])("doesn't count for another environment: %s", async (result) => {
      const w = world();
      w.deploys = ["deploy"];
      const s = change(w);
      const r = runner(w);
      await r.ships.begin(s);
      w.merge(w.pulls[0]);
      w.dispatch(result, "production");
      r.ships.handOver(s);
      r.go();
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "reverted" }]);
    });

    it.each(["production", "${{ inputs.environment || 'test' }}"])("isn't run again when it ended before its job began: Deploy (%s)", async (to) => {
      const w = world();
      w.deploys = ["deploy"];
      const s = change(w);
      const r = runner(w);
      await r.ships.begin(s);
      w.merge(w.pulls[0]);
      w.dispatch("ci", to);
      r.ships.handOver(s);
      r.go();
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "reverted" }]);
      expect(w.acts).toEqual(["comment", "create", "merge"]);
    });

    it("that failed waits for an older one that a person runs again", async () => {
      const w = world();
      w.deploys = ["waiting"];
      const s = change(w);
      const r = runner(w);
      await r.ships.begin(s);
      const own = w.merge(w.pulls[0]);
      w.dispatch("deploy");
      r.ships.handOver(s);
      r.go();
      await until(() => w.reports.length);
      await looks(w);
      expect(w.acts).toEqual([]);
      w.end(own, "ok");
      await until(() => !existsSync(file()));
      expect(ends(w)).toMatchObject([{ state: "live" }]);
    });
  });

  it("is followed though the list still has it open, and GitHub merged it late", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const { pulls, merge } = w.github;
    w.github.pulls = async (...a) => (await pulls(...a)).map((p) => ({ ...p, state: "open", merged_at: null, merge_commit_sha: null }) as Pull);
    w.github.merge = async (...a) => {
      await merge(...a);
      throw new GitHubError(0, true, "GitHub gave no answer to merge");
    };
    const { end } = await ship(w);
    expect(end).toMatchObject({ state: "reverted", feedback: expect.stringContaining("+TWO") });
  });

  it("is seen as merged also when that comes between two calls", async () => {
    const w = world();
    w.deploys = ["deploy", "waiting"];
    w.ci = ["waiting"];
    let armed = false;
    const token = w.github.token;
    // The last call before the fetch that brings the merge.
    w.github.token = async (...a) => {
      if (armed) {
        armed = false;
        w.merge(w.pulls[1], "alice");
      }
      return token(...a);
    };
    const { end } = await ship(w, {
      before: async () => {
        await until(() => w.runs.some((run) => run.path === CI));
        armed = true;
        await until(() => w.pulls[1].merged_at);
        await later();
        expect(ends(w)).toEqual([]);
        w.end(w.runs.at(-1)!, "ok");
      },
    });
    expect(end.state).toBe("reverted");
  });

  it("brings back a line that looks like a secret, since main had it before", async () => {
    push("main", { "test.txt": `${SECRET}\n` });
    const w = world();
    w.deploys = ["deploy"];
    const { end } = await ship(w, { files: { "test.txt": "none\n" } });
    expect(end.state).toBe("reverted");
    expect(show("main:test.txt")).toBe(SECRET);
    expect(JSON.stringify([w.reports, w.comments])).not.toContain(SECRET);
  });

  it("has a clean title in git too", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const s = change(w);
    w.pulls[0].title = "feat: two [skip ci] @bob closes #3";
    const r = runner(w);
    await r.ships.begin(s);
    w.merge(w.pulls[0]);
    r.ships.handOver(s);
    r.go();
    await until(() => !existsSync(file()));
    expect(git(remote, "log", "-1", "--format=%B", REVERT)).not.toMatch(/\[skip ci\]|@bob|#3/);
    expect(git(remote, "log", "-1", "--format=%B", REVERT)).toContain("revert: feat: two");
  });

  it("is pushed only as the exact inverse", async () => {
    const w = world();
    w.deploys = ["deploy"];
    w.ci = ["waiting"];
    let other = false;
    const { end } = await ship(w, {
      times: { look: 2, rerun: 0 },
      open: (p) => {
        const repo = openRepoAt(remote, p);
        return { ...repo, mergeMain: async (...a) => {
          const merged = await repo.mergeMain(...a);
          return other ? { ...merged, head: await repo.rev("refs/remotes/origin/main") } : merged;
        } };
      },
      before: async () => {
        await until(() => w.runs.some((run) => run.path === CI));
        other = true;
      },
    });
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining("something else") });
    expect(w.asked).toEqual([]);
  });

  it("is merged only with main's newest commit in it", async () => {
    const w = world();
    w.deploys = ["deploy"];
    let moved = false;
    w.github = after(w, "checkRuns", () => moved || (moved = !!push("main", { "b.txt": "b\n" })));
    const { end } = await ship(w, { times: { look: 2, rerun: 0 } });
    expect(end.state).toBe("reverted");
    expect(w.asked).toEqual([{ holdsMain: true, isHead: true }]);
    expect([show("main:a.txt"), show("main:b.txt")]).toEqual(["one\ntwo", "b"]);
  });

  it("is merged only while its head is the runner's commit", async () => {
    const w = world();
    w.deploys = ["deploy"];
    w.github = after(w, "checkRuns", () => push(REVERT, { "x.txt": "x\n" }));
    const { end } = await ship(w);
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining("Someone else pushed") });
    expect(w.asked).toEqual([]);
  });

  it("isn't mistaken for a fork's pull request, or for a later one of its branch", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const { pulls } = w.github;
    const like = (more: object) => ({ number: 9, state: "closed", merged_at: null, user: { login: "mallory" }, head: { ref: REVERT, sha: "c".repeat(40), repo: { full_name: "mallory/app" } }, base: { ref: "main" }, ...more }) as Pull;
    w.github.pulls = async (...a) => [like({ state: "closed", merged_at: "2026-01-01T12:00:00Z", merge_commit_sha: "c".repeat(40) }), ...(w.pulls[1]?.merged_at ? [like({ head: { ref: REVERT, sha: "c".repeat(40), repo: { full_name: "acme/app" } } })] : []), ...(await pulls(...a))];
    const { end } = await ship(w);
    expect(end).toMatchObject({ state: "reverted", reason: expect.stringContaining("#2") });
  });

  it("runs red checks again once", async () => {
    const flaky = world();
    flaky.deploys = ["deploy"];
    flaky.ci = ["red", "ok"];
    expect((await ship(flaky)).end.state).toBe("reverted");
    expect(flaky.acts).toEqual(["comment", "create", "rerun ci", "merge"]);
  });

  it.each<[string, (w: World) => unknown, string]>([
    ["checks that stay red", (w) => (w.ci = ["red", "red"]), "CI is red"],
    ["checks without an end", async (w) => { w.ci = ["waiting"]; await until(() => w.runs.some((r) => r.path === CI)); await later(); w.t += 61 * MIN; }, "60 minutes"],
    ["a red check beside one without an end", async (w) => { w.ci = ["red"]; w.onCheck = (run) => (run.status = "in_progress"); await until(() => w.runs.some((r) => r.path === CI)); await later(); w.t += 61 * MIN; }, "60 minutes"],
    ["another commit on its branch", async (w) => { w.ci = ["waiting"]; await until(() => w.runs.some((r) => r.path === CI)); push(REVERT, { "x.txt": "x\n" }); }, "Someone else pushed"],
    ["a pull request that isn't the App's", async (w) => { w.ci = ["waiting", "waiting"]; await until(() => w.pulls[1]); w.pulls[1].user.login = "alice"; w.ci = []; w.github.checkRuns = async () => REQUIRED_CHECKS.map((name) => ({ id: 1, name, status: "completed", conclusion: "success", app: { slug: "github-actions" } }) as CheckRun); }, "not the runner's own"],
    ["a pull request to another branch", async (w) => { w.ci = ["waiting"]; await until(() => w.pulls[1]); w.pulls[1].base.ref = "next"; w.github.checkRuns = async () => REQUIRED_CHECKS.map((name) => ({ id: 1, name, status: "completed", conclusion: "success", app: { slug: "github-actions" } }) as CheckRun); }, "not the runner's own"],
    ["a pull request that was closed", async (w) => { w.ci = ["waiting"]; await until(() => w.pulls[1]); w.pulls[1].state = "closed"; }, "was closed"],
    ["a merge that GitHub refuses", (w) => (w.onMerge = () => true), "did not merge"],
  ])("doesn't merge with %s", async (_, act, reason) => {
    const w = world();
    w.deploys = ["deploy"];
    const { end } = await ship(w, { before: () => act(w) });
    expect(end).toMatchObject({ state: "stopped", reason: expect.stringContaining(reason) });
    expect(w.acts).not.toContain("merge");
  });

  it("merges once when GitHub merged but its answer was lost", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const { merge } = w.github;
    w.github.merge = async (...a) => {
      await merge(...a);
      throw new GitHubError(502, true, "GitHub answered 502 to merge");
    };
    expect((await ship(w)).end.state).toBe("reverted");
    expect(w.acts.filter((act) => act === "merge")).toHaveLength(1);
  });

  it("gives the next run the patch cut and without secrets", async () => {
    const w = world();
    w.deploys = ["deploy"];
    const { end } = await ship(w, { files: { "a.txt": `${SECRET}\n${"long line\n".repeat(5_000)}` }, redactor: { ...createRedactor({ token: SECRET, home }), isIn: async () => false } });
    expect(end.state).toBe("reverted");
    expect(end.feedback).not.toContain(SECRET);
    expect(end.feedback!.length).toBeLessThanOrEqual(FEEDBACK_MAX);
    expect(end.feedback).toContain("left out");
  });

  it("goes on after a kill at any step, and does everything once", async () => {
    const w = world();
    w.deploys = ["deploy", "ok"];
    const s = change(w);
    const first = runner(w);
    await first.ships.begin(s);
    w.merge(w.pulls[0]);
    await first.kill();
    const before = at("main~1^{tree}");
    let kills = 0;
    // Each runner gets one call further than the one before: what it did stays done, but it never learns so.
    for (let calls = 1; existsSync(file()); calls++) {
      expect(calls).toBeLessThan(200);
      let left = calls;
      const box: { r?: ReturnType<typeof runner> } = {};
      const wrap = <T extends object>(api: T): T =>
        Object.fromEntries(Object.entries(api).map(([name, value]) => [name, typeof value !== "function" || name === "release" ? value : async (...args: unknown[]) => {
          if (box.r!.stop.signal.aborted) throw new Error("killed");
          const answer: unknown = await (value as (...args: unknown[]) => unknown)(...args);
          if (--left > 0) return answer;
          kills++;
          box.r!.stop.abort();
          throw new Error("killed");
        }])) as T;
      const r = (box.r = runner(w, { github: wrap(w.github), tasky: wrap(w.taskyApi), open: (p) => wrap(openRepoAt(remote, p) as Repo) }));
      r.go();
      await until(() => r.stop.signal.aborted || !existsSync(file()));
      await r.kill();
    }
    expect(kills).toBeGreaterThan(20);
    expect(w.acts).toEqual(["comment", "create", "merge"]);
    expect(at("main^{tree}")).toBe(before);
    expect(new Set(ends(w).map((r) => r.state))).toEqual(new Set(["reverted"]));
  }, 60_000);
});

describe.skipIf(windows)("the packages", () => {
  const task = () => path.join(home, "projects/project123/tasks", TASK);
  function fill() {
    for (const folder of ["repo/node_modules/a", "repo/runner/node_modules/b", "repo/src", "tmp/store/v3", "tmp/cache", "outputs"]) {
      mkdirSync(path.join(task(), folder), { recursive: true });
      writeFileSync(path.join(task(), folder, "x"), "x");
    }
    mkdirSync(path.join(root, "outside/node_modules"), { recursive: true });
    symlinkSync(path.join(root, "outside"), path.join(task(), "repo/link"));
    symlinkSync(path.join(root, "outside/node_modules"), path.join(task(), "repo/src/node_modules"));
  }
  const there = (name: string) => existsSync(path.join(task(), name));

  it("are gone before the end is reported, and nothing else", async () => {
    fill();
    const w = world();
    const seen: boolean[] = [];
    w.tasky = async (r) => {
      if (r.state === "live") seen.push(there("repo/node_modules"), there("repo/runner/node_modules"), there("tmp/store"));
      return { answer: "taken" };
    };
    await ship(w);
    expect(seen).toEqual([false, false, false]);
    expect([there("repo/src/x"), there("tmp/cache/x"), there("outputs/x"), there("repo/runner")]).toEqual([true, true, true, true]);
    expect(existsSync(path.join(root, "outside/node_modules"))).toBe(true);
  });

  it("are gone from a closed folder too", async () => {
    fill();
    chmodSync(path.join(task(), "repo/node_modules/a"), 0o500);
    chmodSync(path.join(task(), "tmp/store/v3"), 0o500);
    await ship(world());
    expect([there("repo/node_modules"), there("tmp/store"), there("repo/src/x")]).toEqual([false, false, true]);
  });

  it("stay while a run of the task is at work", async () => {
    fill();
    await ship(world(), { isRunning: (id) => id === TASK });
    expect(there("repo/node_modules/a/x")).toBe(true);
  });
});
