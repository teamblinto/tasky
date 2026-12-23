// The code stage around Claude: a real git with a folder as its remote, and a
// stand-in for GitHub's pull requests. `work` is what Claude would leave.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repoReport, type RepoReport, type RunJob, type TaskChange, type TaskForRun } from "../../lib/runner.ts";
import { openChange, type RepoDeps } from "../src/change.ts";
import { GitHubError, type Pull } from "../src/github.ts";
import { createRedactor } from "../src/redact.ts";
import { GitError, openRepoAt, type Repo } from "../src/repo.ts";
import type { Outcome } from "../src/result.ts";
import { TaskyError } from "../src/tasky.ts";

const TASK = "task123456";
const NAME = "acme/app";
const B1 = `tasky/${TASK}-1`;
const B2 = `tasky/${TASK}-2`;
const SECRET = `tskr_${"a1".repeat(21)}b`;
// Git that reads or writes the files runs in bwrap, which is Linux only.
const windows = process.platform === "win32";
if (windows) console.log("Skipped on Windows: the code stage writes files with git in bwrap (Linux). CI runs these tests.");

let root: string;
let home: string;
let dir: string;
let remote: string;
let seed: string;
let saved: NodeJS.ProcessEnv;

/** The test's own git. It never leaves the temporary folder. */
function git(cwd: string, ...args: string[]): string {
  if (!realpathSync(cwd).startsWith(root + path.sep)) throw new Error("outside the temporary folder");
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@example.com" };
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
const inRemote = (...args: string[]) => git(remote, ...args);
const branches = () => inRemote("for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");

/** A person's commit on a branch of the remote. */
function push(branch: string, files: Record<string, string>): string {
  git(seed, "fetch", "--quiet", "origin");
  git(seed, "checkout", "--quiet", "-B", "work", `origin/${branch}`);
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
  saved = { ...process.env };
  delete process.env.GIT_DIR;
  delete process.env.GIT_WORK_TREE;
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-change-")));
  home = path.join(root, "home");
  dir = path.join(home, "projects/project123/tasks", TASK);
  remote = path.join(root, "remote.git");
  seed = path.join(root, "seed");
  for (const folder of [path.join(dir, "outputs"), remote, seed]) mkdirSync(folder, { recursive: true });
  git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  git(seed, "init", "--quiet", "--initial-branch=main");
  git(seed, "remote", "add", "origin", remote);
  for (const [name, text] of Object.entries({ "a.txt": "one\ntwo\n", "AGENTS.md": "Be kind.\n", ".github/workflows/ci.yml": "on: push\n" })) {
    mkdirSync(path.dirname(path.join(seed, name)), { recursive: true });
    writeFileSync(path.join(seed, name), text);
  }
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "first");
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
});
afterEach(() => {
  process.env = saved;
  rmSync(root, { recursive: true, force: true });
});

const change = (more: Partial<TaskChange>): TaskChange => ({ state: "open", n: 1, number: 1, url: `https://github.com/${NAME}/pull/1`, commit: null, ready: null, feedback: "", ...more });
const jobWith = (o: { id?: string; step?: "code" | "review" | null; url?: string; sessionId?: string } = {}) =>
  ({ id: o.id ?? "run1234567", taskId: TASK, projectId: "project123", sessionId: o.sessionId ?? null, config: { repo: { url: o.url ?? `https://github.com/${NAME}`, step: o.step === undefined ? "code" : o.step } } }) as RunJob;

/** GitHub's pull requests and Tasky's memory of the task's change. Both outlive a run. */
function world() {
  const pulls: Pull[] = [];
  const reports: RepoReport[] = [];
  const state: { repo?: TaskChange; runId?: string } = {};
  const calls: string[] = [];
  const open = (branch: string, more: Partial<Pull> = {}): Pull => {
    const number = pulls.length + 1;
    const pull = { number, html_url: `https://github.com/${NAME}/pull/${number}`, state: "open", title: "", body: "", user: { id: 1, login: "app[bot]" }, head: { ref: branch, sha: inRemote("rev-parse", branch), repo: { full_name: "Acme/App" } }, base: { ref: "main", sha: "" }, merged_at: null, merge_commit_sha: null, ...more } as Pull;
    pulls.push(pull);
    return pull;
  };
  const github: RepoDeps["github"] = {
    token: async () => "github-token",
    botLogin: async () => "app[bot]",
    pulls: async (_, branch) => pulls.filter((p) => p.head.ref === branch),
    createPull: async (_, { head, title, body }) => {
      calls.push("create");
      if (pulls.some((p) => p.head.ref === head && p.state === "open" && p.head.repo?.full_name === "Acme/App")) throw new GitHubError(422, false, "GitHub answered 422 to create pull: A pull request already exists for acme:x.");
      return open(head, { title, body });
    },
    updatePull: async (_, number, more) => {
      calls.push("update");
      return Object.assign(pulls.find((p) => p.number === number)!, more);
    },
  };
  /** As server/repo.ts takes them. */
  const report = async (body: RepoReport) => {
    const r = repoReport.parse(body);
    const { repo } = state;
    if (r.state === "open") {
      if (repo?.number !== r.number) {
        if (repo && ["open", "waiting", "merging"].includes(repo.state)) throw new TaskyError(409, "bad_state");
        if (r.n <= (repo?.n ?? 0)) return { answer: "taken" as const };
      }
      state.repo = { state: "open", n: r.n, number: r.number, url: r.url, commit: r.commit, ready: null, feedback: "" };
      state.runId = r.runId;
    } else if (r.state === "none" && repo) repo.state = "none";
    reports.push(r);
    return { answer: "taken" as const };
  };
  return { pulls, reports, state, calls, open, github, report };
}
type World = ReturnType<typeof world>;

type Setup = { job?: RunJob; task?: Partial<TaskForRun>; deps?: Partial<RepoDeps>; wrap?: (repo: Repo) => Repo; report?: World["report"] };
function stage(w: World, o: Setup = {}) {
  const redactor = createRedactor({ token: SECRET, home });
  const opened = vi.fn(({ dir, taskId, home }: { dir: string; taskId: string; home?: string; repo: string }) => (o.wrap ?? ((r) => r))(openRepoAt(remote, { dir, taskId, home })));
  const task = { name: "Secret client project", description: "", repo: w.state.repo, ...o.task } as TaskForRun;
  const deps: RepoDeps = { github: w.github, repos: [NAME], open: opened, time: 300, again: 5, ...o.deps };
  const lines: string[] = [];
  const it = openChange({ job: o.job ?? jobWith(), task, dir, home, tasky: { report: o.report ?? w.report }, redactor, clean: (text) => redactor.redact(text).replaceAll(`${dir}/`, ""), deps, log: (line) => lines.push(line) });
  return { ...it, opened, lines };
}
const at = (name: string) => path.join(dir, "repo", name);
const work = (files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(at(name)), { recursive: true });
    writeFileSync(at(name), text);
  }
};
const never = () => new AbortController().signal;
const done = (more: object = {}) => ({ outcome: "completed" as const, summary: "I changed a.", files: [], ...more });
/** One whole run. */
async function run(w: World, files: Record<string, string>, o: Setup & { title?: string; summary?: string } = {}) {
  const s = stage(w, o);
  const begun = await s.begin(never());
  if ("outcome" in begun) return { begun, end: begun as Outcome, s };
  work(files);
  return { begun, end: await s.end(done(o.summary ? { summary: o.summary } : {}), o.title ?? "feat: a", never()), s };
}
const feedback = (begun: object) => (begun as { task: TaskForRun }).task.repo?.feedback ?? "";

describe("before anything is opened", () => {
  it.each([
    ["a repository that isn't allowed", { job: jobWith({ url: "https://github.com/acme/other" }) }],
    ["another host", { job: jobWith({ url: `https://example.com/${NAME}` }) }],
    ["a longer address", { job: jobWith({ url: `https://github.com/${NAME}/x` }) }],
    ["a runner without the App", { deps: { repos: [] } }],
  ])("refuses %s", async (_, o) => {
    const w = world();
    const s = stage(w, o);
    expect(await s.begin(never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("REPO_ALLOWLIST") });
    expect(s.opened).not.toHaveBeenCalled();
    expect(existsSync(path.join(home, "git"))).toBe(false);
  });

  it("takes the address in any case, and leaves a review to a later runner", async () => {
    const s = stage(world(), { job: jobWith({ url: "https://github.com/Acme/App", step: "review" }) });
    expect(await s.begin(never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("review") });
    expect(s.opened).not.toHaveBeenCalled();
  });

  it("waits while the task's change is being merged", async () => {
    const w = world();
    w.state.repo = change({ state: "merging" });
    expect(await stage(w).begin(never())).toEqual({ outcome: "paused" });
  });
});

describe.skipIf(windows)("the Plan stage", () => {
  it("has the files of main and its AGENTS.md, and commits nothing", async () => {
    const w = world();
    const { begun, end } = await run(w, { "a.txt": "changed\n" }, { job: jobWith({ step: null }) });
    expect(begun).toMatchObject({ agents: "Be kind.\n" });
    expect(end).toEqual(done());
    expect(branches()).toEqual(["main"]);
    expect([w.pulls, w.reports]).toEqual([[], []]);
    await stage(w, { job: jobWith({ step: null }) }).begin(never());
    expect(readFileSync(at("a.txt"), "utf8")).toBe("one\ntwo\n");
  });
});

describe.skipIf(windows)("the code stage", () => {
  it("commits, pushes, opens the pull request and reports it", async () => {
    const w = world();
    const { begun, end } = await run(w, { "a.txt": "changed\n" }, { title: "feat: a better a" });
    expect(begun).toMatchObject({ agents: "Be kind.\n" });
    expect(feedback(begun)).toBe("");
    expect(end).toEqual(done());
    const head = inRemote("rev-parse", B1);
    expect(inRemote("log", "-1", "--format=%an <%ae>|%B", B1)).toBe("app[bot] <app[bot]@users.noreply.github.com>|feat: a better a");
    expect(w.pulls).toMatchObject([{ head: { ref: B1 }, title: "feat: a better a", body: "I changed a." }]);
    expect(w.reports).toEqual([{ taskId: TASK, runId: "run1234567", number: 1, state: "open", url: `https://github.com/${NAME}/pull/1`, n: 1, commit: head }]);
  });

  it("goes on with the open pull request, with main in it", async () => {
    const w = world();
    await run(w, { "a.txt": "changed\n" });
    const main = push("main", { "c.txt": "c\n" });
    const { end } = await run(w, { "b.txt": "b\n" }, { job: jobWith({ id: "run2345678" }), title: "feat: a and b" });
    expect(end.outcome).toBe("completed");
    expect(w.pulls).toMatchObject([{ title: "feat: a and b" }]);
    expect(inRemote("merge-base", B1, "main")).toBe(main);
    expect(w.reports.at(-1)).toMatchObject({ runId: "run2345678", number: 1, commit: inRemote("rev-parse", B1) });
  });

  it("makes everything public clean, and names neither the task nor a path of the server", async () => {
    const w = world();
    await run(w, { "a.txt": "x\n" }, { title: "feat: a [skip ci] @bob\nfixes #3", summary: `Asked @alice. Closes #12. See ${dir}/repo/a.txt <!-- hidden` });
    const [pull] = w.pulls;
    const all = `${pull.title}\n${pull.body}\n${inRemote("log", "--format=%B", `main..${B1}`)}`;
    expect(all).not.toMatch(/\[skip ci\]|@bob|@alice|#12|#3|<!--|Secret client|\/home/);
    expect(pull.title).not.toContain("\n");
    expect(pull.body).toContain("See repo/a.txt");
  });

  it.each([
    ["nothing at all", {}],
    ["what main has already", { "a.txt": "one\ntwo\n" }],
  ])("is blocked when Claude changed %s", async (_, files) => {
    const w = world();
    const { end } = await run(w, files);
    expect(end).toMatchObject({ outcome: "blocked", summary: "I changed a.", reason: expect.stringContaining("no change") });
    expect(branches()).toEqual(["main"]);
    expect(w.reports).toEqual([]);
  });

  it("is blocked when a further run changed nothing, though the branch differs from main", async () => {
    const w = world();
    await run(w, { "a.txt": "changed\n" });
    const { end } = await run(w, {}, { job: jobWith({ id: "run2345678" }) });
    expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("no change") });
    expect(w.reports).toHaveLength(1);
  });

  it.each([
    ["by an edit", false],
    ["by main's side of a conflict", true],
  ])("sends a change that is taken back %s to the open pull request", async (_, conflict) => {
    const w = world();
    await run(w, { "a.txt": "changed\n" });
    if (conflict) push("main", { "a.txt": "theirs\n" });
    const back = { "a.txt": conflict ? "theirs\n" : "one\ntwo\n" };
    const { end } = await run(w, back, { job: jobWith({ id: "run2345678" }) });
    expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("pull request is empty") });
    expect(inRemote("diff", "--name-only", `main...${B1}`)).toBe("");
    expect(w.reports.at(-1)).toMatchObject({ state: "open", number: 1, runId: "run2345678", commit: inRemote("rev-parse", B1) });
  });

  it("keeps the unfinished files of a code run through the Plan stage, and tells the next one", async () => {
    const w = world();
    await stage(w).begin(never());
    work({ "a.txt": "half\n", "new.txt": "new\n" });
    await run(w, {}, { job: jobWith({ id: "run2345678", step: null }) });
    expect(existsSync(at("new.txt"))).toBe(false);
    const { begun, end } = await run(w, { "a.txt": "whole\n" }, { job: jobWith({ id: "run3456789" }) });
    const [lost] = /[0-9a-f]{40}/.exec(feedback(begun))!;
    expect(git(path.join(home, "git", `${TASK}.git`), "show", `${lost}:new.txt`)).toBe("new");
    expect(end.outcome).toBe("completed");
    expect(inRemote("log", "--format=%s", `main..${B1}`)).toBe("feat: a");
  });

  it("goes on through the Plan stage when git can't keep a file, and tells the next code run", async () => {
    const w = world();
    await stage(w).begin(never());
    work({ "new.txt": "new\n" });
    rmSync(at("a.txt"));
    execFileSync("mkfifo", [at("a.txt")]);
    const plan = await run(w, {}, { job: jobWith({ id: "run2345678", step: null }) });
    expect(plan.end.outcome).toBe("completed");
    expect(plan.s.lines).toContainEqual(expect.stringContaining('"a.txt"'));
    const told = feedback(await stage(w, { job: jobWith({ id: "run3456789" }) }).begin(never()));
    expect(told).toContain('are gone: "a.txt"');
    expect(git(path.join(home, "git", `${TASK}.git`), "show", `${/[0-9a-f]{40}/.exec(told)![0]}:new.txt`)).toBe("new");
  });

  describe("after a command was killed", () => {
    const leave = () => {
      work({ ".bashrc": "", ".vscode": "", ".claude/skills": "" });
      for (const name of [".bashrc", ".vscode", ".claude/skills"]) chmodSync(at(name), 0o444);
    };

    it.each(["run1234567", "run2345678"])("commits nothing of its sandbox, in run %s", async (id) => {
      const w = world();
      await stage(w).begin(never());
      leave();
      expect((await run(w, { "b.txt": "b\n" }, { job: jobWith({ id }) })).end.outcome).toBe("completed");
      expect(inRemote("diff", "--name-only", "main", B1)).toBe("b.txt");
    });

    it("sees no change, and sets nothing aside, where there is nothing else", async () => {
      const w = world();
      const s = stage(w);
      await s.begin(never());
      leave();
      await run(w, {}, { job: jobWith({ id: "run2345678", step: null }) });
      const next = stage(w, { job: jobWith({ id: "run3456789" }) });
      expect(feedback(await next.begin(never()))).toBe("");
      leave();
      expect(await next.end(done(), "feat: a", never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("no change") });
      expect(w.pulls).toEqual([]);
    });
  });

  it("no longer asks for a repair that is done when only the push fails", async () => {
    const w = world();
    await run(w, { "b.txt": SECRET });
    const down = (r: Repo) => ({ ...r, push: async () => Promise.reject(new GitError("git push failed: down")) });
    expect((await run(w, { "b.txt": "fine\n" }, { job: jobWith({ id: "run2345678" }), wrap: down })).end.outcome).toBe("failed");
    expect(feedback(await stage(w, { job: jobWith({ id: "run3456789" }) }).begin(never()))).not.toContain("Repair this first");
  });

  it("is blocked, without a try again, when a rule refuses what is only main's", async () => {
    const w = world();
    await run(w, { "a.txt": "1\n" });
    push("main", { "c.txt": "c\n" });
    writeFileSync(path.join(remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect((await run(w, {}, { job: jobWith({ id: "run2345678" }) })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("declined") });
  });

  it("judges by what GitHub has, not by where a resumed run began", async () => {
    const w = world();
    const s = stage(w, { wrap: (r) => ({ ...r, push: async () => Promise.reject(new GitError("git push failed: down")) }) });
    await s.begin(never());
    work({ "a.txt": "changed\n" });
    expect(await s.end(done(), "feat: a", never())).toMatchObject({ outcome: "failed", code: "network", retryable: true });
    // Committed already, so the next run finds nothing to commit.
    expect((await run(w, {}, { job: jobWith({ id: "run2345678" }) })).end.outcome).toBe("completed");
    expect(w.pulls).toHaveLength(1);
  });

  it("reports what a run before pushed but couldn't report", async () => {
    const w = world();
    await run(w, { "a.txt": "1\n" });
    const down = async () => Promise.reject(new Error("down"));
    expect((await run(w, { "a.txt": "2\n" }, { job: jobWith({ id: "run2345678" }), report: down })).end).toMatchObject({ outcome: "failed", retryable: true });
    expect((await run(w, {}, { job: jobWith({ id: "run3456789" }) })).end.outcome).toBe("completed");
    expect(w.reports.at(-1)).toMatchObject({ runId: "run3456789", commit: inRemote("rev-parse", B1) });
  });

  describe("what must not go out", () => {
    const nothingOut = (w: World) => {
      expect(branches()).toEqual(["main"]);
      expect([w.pulls, w.reports]).toEqual([[], []]);
    };

    it.each<[string, Record<string, string>, { title?: string; summary?: string }]>([
      ["a file", { "b.txt": `key ${SECRET}\n` }, {}],
      ["a file's name", { [`${SECRET}.txt`]: "b\n" }, {}],
      ["the title", { "b.txt": "b\n" }, { title: `feat: ${SECRET}` }],
      ["the title, in pieces that cleaning joins", { "b.txt": "b\n" }, { title: `feat: ${SECRET.slice(0, 20)}\u200b${SECRET.slice(20)}` }],
      ["the summary", { "b.txt": "b\n" }, { summary: `It is ${SECRET}` }],
    ])("a secret in %s: nothing is pushed, and the next run repairs it", async (_, files, words) => {
      const w = world();
      const { end } = await run(w, files, words);
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("secret") });
      expect((end as { reason: string }).reason).not.toContain(SECRET);
      nothingOut(w);

      const s = stage(w, { job: jobWith({ id: "run2345678" }) });
      const begun = await s.begin(never());
      expect(feedback(begun)).toContain("secret");
      for (const name of Object.keys(files)) {
        expect(existsSync(at(name))).toBe(true);
        rmSync(at(name));
      }
      work({ "b.txt": "fine\n" });
      expect((await s.end(done(), "feat: b", never())).outcome).toBe("completed");
      expect(inRemote("log", "-p", "--format=%B", B1)).not.toContain(SECRET);
    });

    it("a secret that a later commit takes out again", async () => {
      const w = world();
      const down = (r: Repo) => ({ ...r, unpushed: async () => Promise.reject(new GitError("killed")) });
      await run(w, { "b.txt": SECRET }, { wrap: down });
      const { end } = await run(w, { "b.txt": "fine\n" });
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("secret") });
      nothingOut(w);
    });

    it.each<[string, () => void]>([
      ["changed", () => work({ ".github/workflows/ci.yml": "on: never\n" })],
      ["added", () => work({ ".github/workflows/new.yml": "on: never\n" })],
      ["removed", () => rmSync(at(".github/workflows/ci.yml"))],
    ])("a workflow file that is %s: the patch goes with the task", async (_, act) => {
      const w = world();
      const s = stage(w);
      await s.begin(never());
      work({ "b.txt": "b\n" });
      act();
      const end = await s.end(done({ files: ["outputs/x.md"] }), "ci: x", never());
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining(".github/workflows/"), files: ["outputs/change.patch", "outputs/x.md"] });
      nothingOut(w);
      // A person can use it as it is.
      git(seed, "apply", "--check", path.join(dir, "outputs/change.patch"));
      expect(readFileSync(path.join(dir, "outputs/change.patch"), "utf8")).toContain("b.txt");
      expect(feedback(await stage(w, { job: jobWith({ id: "run2345678" }) }).begin(never()))).toContain(".github/workflows/");
    });

    describe("a line that looks like a secret", () => {
      const OTHER = `tskr_${"b2".repeat(21)}c`;
      const PEM = (body: string) => `-----BEGIN ${"PRIVATE"} KEY-----\nMIIEvQIBADAN\n${body}\n-----END ${"PRIVATE"} KEY-----\n`;

      const START = `-----BEGIN ${"PRIVATE"} KEY-----`;
      const QUOTED = (body: string) => PEM(body).trim().split("\n").map((line) => `  "${line}",\n`).join("");

      it("is no reason beside main's fake key, or in a very long file", async () => {
        const w = world();
        const text = `${PEM("main")}words\n${START}\nmore words\n`;
        push("main", { "p.txt": text });
        expect((await run(w, { "p.txt": `${text.replace("words", "other words")}and more\n${"a\n".repeat(4 * 1024 ** 2)}` })).end.outcome).toBe("completed");
      });

      it("is no reason if main has it in the same file, in this and in every later run", async () => {
        const w = world();
        push("main", { "t.txt": `fake ${SECRET}\nx\n` });
        expect((await run(w, { "t.txt": `fake ${SECRET}\ny\n` })).end.outcome).toBe("completed");
      });

      it.each<[string, Record<string, string>]>([
        ["a new one beside it", { "t.txt": `fake ${SECRET}\n${OTHER}\n` }],
        ["the same line in another file", { "u.txt": `fake ${SECRET}\n` }],
        ["a private key", { "k.pem": PEM("abcd") }],
        ["another key where main has one", { "p.txt": PEM("efgh") }],
        ["another key in quotes where main has one", { "q.ts": QUOTED("efgh") }],
        ["another key that has no end", { "e.txt": `${START}\n"${"Ab1/".repeat(16)}"\n` }],
      ])("is one: %s", async (_, files) => {
        const w = world();
        push("main", { "t.txt": `fake ${SECRET}\n`, "p.txt": PEM("main"), "q.ts": QUOTED("main"), "e.txt": `${START}\n` });
        expect((await run(w, files)).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("secret") });
        nothingOut(w);
      });

      it("is one in a file that was renamed", async () => {
        const w = world();
        push("main", { "t.txt": `fake ${SECRET}\n` });
        const s = stage(w);
        await s.begin(never());
        rmSync(at("t.txt"));
        work({ "renamed.txt": `fake ${SECRET}\n` });
        expect(await s.end(done(), "feat: t", never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("secret") });
        nothingOut(w);
      });

      it.each([
        ["also after main took it out again", true],
        ["with main as it was merged", false],
      ])("is none when it came with main into a file of the branch: %s", async (_, out) => {
        const w = world();
        const lines = Array.from({ length: 20 }, (_, n) => `line ${n}\n`);
        push("main", { "t.txt": lines.join("") });
        await run(w, { "t.txt": ["mine\n", ...lines].join("") });
        push("main", { "t.txt": [...lines, `fake ${SECRET}\n`].join("") });
        const s = stage(w, { job: jobWith({ id: "run2345678" }) });
        await s.begin(never());
        if (out) push("main", { "t.txt": lines.join("") });
        work({ "b.txt": "b\n" });
        expect((await s.end(done(), "feat: b", never())).outcome).toBe("completed");
      });

      it("knows main as it is at the push", async () => {
        const w = world();
        const s = stage(w);
        await s.begin(never());
        push("main", { "a.txt": `fake ${SECRET}\n` });
        work({ "a.txt": `fake ${SECRET}\n`, "b.txt": "b\n" });
        expect((await s.end(done(), "feat: a", never())).outcome).toBe("completed");
      });
    });

    it("a path of the server", async () => {
      const w = world();
      expect((await run(w, { "b.txt": `see ${dir}/repo/a.txt\n` })).end).toMatchObject({ outcome: "blocked", reason: "Nothing was pushed. The file b.txt holds a path of this server. Use a path in the repository." });
      nothingOut(w);
    });

    it("a workflow file that a conflict's solution takes back, but not one that a person pushed", async () => {
      const w = world();
      await run(w, { "a.txt": "mine\n" });
      const theirs = push(B1, { ".github/workflows/theirs.yml": "on: push\n" });
      push("main", { "a.txt": "theirs\n", ".github/workflows/ci.yml": "on: pull_request\n" });
      const s = stage(w, { job: jobWith({ id: "run2345678" }) });
      await s.begin(never());
      work({ "a.txt": "both\n", ".github/workflows/ci.yml": "on: push\n" });
      const end = await s.end(done(), "feat: a", never());
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("touches .github/workflows/ci.yml.") });
      expect(inRemote("rev-parse", B1)).toBe(theirs);
      const again = stage(w, { job: jobWith({ id: "run3456789" }) });
      await again.begin(never());
      work({ ".github/workflows/ci.yml": "on: pull_request\n" });
      expect((await again.end(done(), "feat: a", never())).outcome).toBe("completed");
    });

    it("lets a changed workflow file of main through", async () => {
      const w = world();
      await run(w, { "a.txt": "changed\n" });
      push("main", { ".github/workflows/ci.yml": "on: pull_request\n" });
      expect((await run(w, { "b.txt": "b\n" }, { job: jobWith({ id: "run2345678" }) })).end.outcome).toBe("completed");
    });

    it("a file that is too large, or too many", async () => {
      const w = world();
      expect((await run(w, { "b.txt": "x".repeat(10 * 1024 ** 2 + 1) })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("b.txt") });
      rmSync(at("b.txt"));
      const many = Object.fromEntries(Array.from({ length: 2_001 }, (_, n) => [`many/${n}`, "x"]));
      expect((await run(w, many, { job: jobWith({ id: "run2345678" }) })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("2001") });
      nothingOut(w);
    });

    it("what git can't commit", async () => {
      const w = world();
      const { end } = await run(w, { "b.txt": "b\n" }, { wrap: (r) => ({ ...r, commit: async () => Promise.reject(new GitError(`git add failed: ${dir}/repo/pipe`)) }) });
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("git add failed: repo/pipe") });
      expect(feedback(await stage(w).begin(never()))).toContain("git add failed");
    });
  });

  describe("when main conflicts", () => {
    async function conflicting() {
      const w = world();
      await run(w, { "a.txt": "mine\n" });
      push("main", { "a.txt": "theirs\n" });
      const s = stage(w, { job: jobWith({ id: "run2345678" }), task: { repo: { ...w.state.repo!, feedback: "The merge failed." } } });
      return { w, s, begun: await s.begin(never()) };
    }

    it("gives Claude the files with markers and says which", async () => {
      const { w, s, begun } = await conflicting();
      expect(readFileSync(at("a.txt"), "utf8")).toMatch(/^<{7} [^]*mine[^]*theirs[^]*>{7} /);
      expect(feedback(begun)).toMatch(/a\.txt[^]*The merge failed\./);
      work({ "a.txt": "both\n" });
      expect((await s.end(done(), "feat: a", never())).outcome).toBe("completed");
      expect(inRemote("show", `${B1}:a.txt`)).toBe("both");
      expect(inRemote("merge-base", B1, "main")).toBe(inRemote("rev-parse", "main"));
      expect(w.pulls).toHaveLength(1);
    });

    it("pushes no file that still has them", async () => {
      const { s } = await conflicting();
      const before = inRemote("rev-parse", B1);
      expect(await s.end(done(), "feat: a", never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("conflict markers") });
      expect(inRemote("rev-parse", B1)).toBe(before);
    });
  });

  it("is blocked when someone else pushed meanwhile, and the next run goes on from theirs", async () => {
    const w = world();
    await run(w, { "a.txt": "1\n" });
    const s = stage(w, { job: jobWith({ id: "run2345678" }) });
    await s.begin(never());
    work({ "b.txt": "b\n" });
    const theirs = push(B1, { "p.txt": "person\n" });
    expect(await s.end(done(), "feat: b", never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("Someone else pushed") });
    expect(inRemote("rev-parse", B1)).toBe(theirs);

    const { begun, end } = await run(w, { "c.txt": "c\n" }, { job: jobWith({ id: "run3456789" }) });
    const lost = /[0-9a-f]{40}/.exec(feedback(begun))![0];
    expect(git(path.join(home, "git", `${TASK}.git`), "show", `${lost}:b.txt`)).toBe("b");
    expect(end.outcome).toBe("completed");
    expect(inRemote("merge-base", B1, theirs)).toBe(theirs);
    // Told once.
    expect(feedback(await stage(w, { job: jobWith({ id: "run4567890" }) }).begin(never()))).toBe("");
  });

  it.each([
    ["closed", null],
    ["merged", "2026-01-01T00:00:00Z"],
  ])("tells of the commit that someone else's push kept out, also after the pull request was %s", async (_, merged_at) => {
    const w = world();
    await run(w, { "a.txt": "1\n" });
    const s = stage(w, { job: jobWith({ id: "run2345678" }) });
    await s.begin(never());
    work({ "b.txt": "b\n" });
    push(B1, { "p.txt": "person\n" });
    expect(await s.end(done(), "feat: b", never())).toMatchObject({ reason: expect.stringContaining("Someone else pushed") });
    Object.assign(w.pulls[0], { state: "closed", merged_at });
    const next = await stage(w, { job: jobWith({ id: "run3456789" }), task: { repo: change({ state: "none" }) } }).begin(never());
    const [lost] = /[0-9a-f]{40}/.exec(feedback(next))!;
    expect(git(path.join(home, "git", `${TASK}.git`), "show", `${lost}:b.txt`)).toBe("b");
    expect(feedback(next)).toContain("Some may hold what was refused");
  });

  it("tells of a push that came after the merge, though the run was killed right then", async () => {
    const w = world();
    await run(w, { "a.txt": "1\n" });
    const s = stage(w, { job: jobWith({ id: "run2345678" }), wrap: (r) => ({ ...r, release: () => { r.release(); throw new Error("killed"); } }) });
    await s.begin(never());
    work({ "b.txt": "b\n" });
    await s.end(done(), "feat: b", never());
    Object.assign(w.pulls[0], { state: "closed", merged_at: "2026-01-01T00:00:00Z" });
    expect(await stage(w, { job: jobWith({ id: "run2345678" }) }).begin(never())).toMatchObject({ outcome: "blocked" });
    const next = await stage(w, { job: jobWith({ id: "run3456789" }), task: { repo: change({ state: "live" }) } }).begin(never());
    expect(feedback(next)).toContain(inRemote("rev-parse", B1));
  });

  it("keeps the files when a rule of GitHub refuses the push", async () => {
    const w = world();
    writeFileSync(path.join(remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const { end } = await run(w, { "b.txt": "b\n" });
    expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("declined") });
    rmSync(path.join(remote, "hooks/pre-receive"));
    const again = await run(w, {}, { job: jobWith({ id: "run2345678" }) });
    expect(feedback(again.begun)).toContain("declined");
    expect(again.end.outcome).toBe("completed");
    expect(inRemote("show", `${B1}:b.txt`)).toBe("b");
  });

  describe("which pull request", () => {
    it.each(["live", "reverted", "stopped", "none"] as const)("is a new one from main after %s", async (state) => {
      const w = world();
      await run(w, { "a.txt": "old\n" });
      Object.assign(w.state.repo!, { state });
      w.pulls[0].state = "closed";
      if (state !== "none") w.pulls[0].merged_at = "2026-01-01T00:00:00Z";
      const { end } = await run(w, { "b.txt": "b\n" }, { job: jobWith({ id: "run2345678" }) });
      expect(end.outcome).toBe("completed");
      expect(inRemote("diff", "--name-only", "main", B2)).toBe("b.txt");
      expect(w.reports.at(-1)).toMatchObject({ state: "open", n: 2, number: 2 });
      expect(w.reports).toHaveLength(2);
    });

    it("is a new one after a person closed it, which Tasky is told first", async () => {
      const w = world();
      await run(w, { "a.txt": "old\n" });
      w.pulls[0].state = "closed";
      const { end } = await run(w, { "b.txt": "b\n" }, { job: jobWith({ id: "run2345678" }) });
      expect(end.outcome).toBe("completed");
      expect(w.reports.slice(1)).toMatchObject([{ state: "none", number: 1 }, { state: "open", n: 2, number: 2 }]);
    });

    it("skips one that was closed before Tasky heard of it", async () => {
      const w = world();
      const down = async () => Promise.reject(new Error("down"));
      await run(w, { "a.txt": "old\n" }, { report: down });
      w.pulls[0].state = "closed";
      await run(w, { "b.txt": "b\n" }, { job: jobWith({ id: "run2345678" }) });
      expect(w.reports).toMatchObject([{ state: "open", n: 2, number: 2 }]);
    });

    it("is none when a person merged it", async () => {
      const w = world();
      await run(w, { "a.txt": "old\n" });
      Object.assign(w.pulls[0], { state: "closed", merged_at: "2026-01-01T00:00:00Z" });
      expect((await run(w, { "b.txt": "b\n" }, { job: jobWith({ id: "run2345678" }) })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("merged") });
      expect(branches()).not.toContain(B2);
    });

    it.each([
      ["closed", null, 2],
      ["merged", "2026-01-01T00:00:00Z", 1],
    ])("gets no push once a person %s it while Claude worked", async (word, merged_at, reports) => {
      const w = world();
      await run(w, { "a.txt": "old\n" });
      const before = inRemote("rev-parse", B1);
      const s = stage(w, { job: jobWith({ id: "run2345678" }) });
      await s.begin(never());
      work({ "b.txt": "b\n" });
      Object.assign(w.pulls[0], { state: "closed", merged_at });
      expect(await s.end(done(), "feat: b", never())).toMatchObject({ outcome: "blocked", reason: expect.stringContaining(word) });
      expect(inRemote("rev-parse", B1)).toBe(before);
      expect(w.reports).toHaveLength(reports);
      const next = await stage(w, { job: jobWith({ id: "run3456789" }), task: { repo: change({ state: "none" }) } }).begin(never());
      const [lost] = /[0-9a-f]{40}/.exec(feedback(next))!;
      expect(git(path.join(home, "git", `${TASK}.git`), "show", `${lost}:b.txt`)).toBe("b");
    });

    it.each([
      ["closed", null],
      ["merged", "2026-01-01T00:00:00Z"],
    ])("doesn't tell of a commit GitHub had when a person added one, %s it and deleted the branch", async (_, merged_at) => {
      const w = world();
      await run(w, { "a.txt": "old\n" });
      const theirs = push(B1, { "p.txt": "person\n" });
      Object.assign(w.pulls[0], { state: "closed", merged_at, head: { ...w.pulls[0].head, sha: theirs } });
      inRemote("branch", "-D", B1);
      const begun = await stage(w, { job: jobWith({ id: "run2345678" }) }).begin(never());
      const next = merged_at ? await stage(w, { job: jobWith({ id: "run3456789" }), task: { repo: change({ state: "live" }) } }).begin(never()) : begun;
      expect(next).toMatchObject({ agents: "Be kind.\n" });
      expect(feedback(next)).toBe("");
    });

    it.each([
      ["closed", null, ["open", "none"]],
      ["merged", "2026-01-01T00:00:00Z", ["open"]],
    ])("says so when a person %s it right before the push", async (word, merged_at, states) => {
      const w = world();
      await run(w, { "a.txt": "old\n" });
      const push: (r: Repo) => Repo = (r) => ({ ...r, push: async (...args) => (Object.assign(w.pulls[0], { state: "closed", merged_at }), r.push(...args)) });
      const { end } = await run(w, { "b.txt": "b\n" }, { job: jobWith({ id: "run2345678" }), wrap: push });
      expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining(`${word} the pull request`) });
      expect(w.reports.map((r) => r.state)).toEqual(states);
      const next = await stage(w, { job: jobWith({ id: "run3456789" }), task: { repo: change({ state: "none" }) } }).begin(never());
      expect(feedback(next)).toContain(inRemote("rev-parse", B1));
    });

    it("isn't one of a fork with the same branch name", async () => {
      const w = world();
      push("main", { "x.txt": "x\n" });
      inRemote("branch", "other", "main");
      const theirs = w.open("other");
      theirs.head = { ...theirs.head, ref: B1, repo: { full_name: "someone/app" } };
      expect((await run(w, { "b.txt": "b\n" })).end.outcome).toBe("completed");
      expect(w.reports).toMatchObject([{ number: 2, n: 1 }]);
    });
  });

  describe("when GitHub or Tasky has trouble", () => {
    it("tries again what can pass, and looks before it opens a second pull request", async () => {
      const w = world();
      let tries = 0;
      const createPull: RepoDeps["github"]["createPull"] = async (...args) => {
        const made = await w.github.createPull(...args);
        if (!tries++) throw new GitHubError(502, true, "GitHub answered 502 to create pull");
        return made;
      };
      const { end } = await run(w, { "a.txt": "x\n" }, { deps: { github: { ...w.github, createPull } } });
      expect(end.outcome).toBe("completed");
      expect(w.pulls).toHaveLength(1);
      expect(w.calls).toEqual(["create", "update"]);
    });

    it("tries again when the list is behind and GitHub says there is one already", async () => {
      const w = world();
      let looks = 0;
      const pulls: RepoDeps["github"]["pulls"] = async (...args) => (++looks <= 3 ? [] : w.github.pulls(...args));
      push("main", { "x.txt": "x\n" });
      inRemote("branch", B1, "main");
      w.open(B1);
      const { end } = await run(w, { "a.txt": "x\n" }, { deps: { github: { ...w.github, pulls } } });
      expect(end.outcome).toBe("completed");
      expect(w.pulls).toHaveLength(1);
    });

    it("gives up after a while, to be tried again, with the work kept", async () => {
      const w = world();
      const token = vi.fn(async () => Promise.reject(new GitHubError(503, true, "GitHub answered 503")));
      expect(await stage(w, { deps: { github: { ...w.github, token } } }).begin(never())).toMatchObject({ outcome: "failed", retryable: true });
      expect(token.mock.calls.length).toBeGreaterThan(2);
    });

    it("is blocked when GitHub refuses for good", async () => {
      const w = world();
      const createPull = async () => Promise.reject(new GitHubError(403, false, "GitHub answered 403 to create pull: Resource not accessible"));
      expect((await run(w, { "a.txt": "x\n" }, { deps: { github: { ...w.github, createPull } } })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("Resource not accessible") });
    });

    it("never says completed without a report", async () => {
      const w = world();
      const report = async () => Promise.reject(new TaskyError(409, "bad_state"));
      expect((await run(w, { "a.txt": "x\n" }, { report })).end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("Tasky") });
    });

    it("pushes nothing once the run is cancelled", async () => {
      const w = world();
      const s = stage(w);
      await s.begin(never());
      work({ "a.txt": "x\n" });
      const cancel = new AbortController();
      cancel.abort();
      await expect(s.end(done(), "feat: a", cancel.signal)).rejects.toThrow();
      expect(branches()).toEqual(["main"]);
    });
  });

  it("opens one pull request whichever step it is killed after", async () => {
    /** Every call from the `n`th on fails; that one still does its work. Gives the calls that were made. */
    const killed = (w: World, n: number) => {
      const names: string[] = [];
      const wrap = <T extends object>(it: T): T =>
        Object.fromEntries(
          Object.entries(it).map(([name, f]) =>
            typeof f !== "function"
              ? [name, f]
              : [name, (...args: unknown[]) => {
                  if (names.length >= n) throw new Error("killed");
                  names.push(name);
                  const last = names.length === n;
                  const made = f(...args);
                  if (!last) return made;
                  if (made instanceof Promise) return made.then(() => Promise.reject(new Error("killed")));
                  throw new Error("killed");
                }],
          ),
        ) as T;
      return { names, setup: { wrap, deps: { github: wrap(w.github) }, report: wrap({ report: w.report }).report } };
    };
    const all = world();
    const whole = killed(all, Infinity);
    expect((await run(all, { "a.txt": "changed\n" }, whole.setup)).end).toEqual(done());
    const steps = whole.names.length;
    expect(whole.names).toEqual(expect.arrayContaining(["prepare", "commit", "push", "release"]));

    for (let n = 1; n <= steps; n++) {
      // A folder and a remote of its own for each.
      rmSync(path.join(home, "git"), { recursive: true, force: true });
      rmSync(path.join(dir, "repo"), { recursive: true, force: true });
      for (const branch of branches()) if (branch !== "main") inRemote("branch", "-D", branch);
      const w = world();
      const first = killed(w, n);
      const s = stage(w, first.setup);
      const begun = await s.begin(never()).catch(() => ({ outcome: "failed" }));
      const worked = !("outcome" in begun);
      if (worked) {
        work({ "a.txt": "changed\n" });
        await s.end(done(), "feat: a", never()).catch(() => {});
      }
      // The same run once more. Claude's session has its result already, if it came so far.
      const second = await run(w, worked ? {} : { "a.txt": "changed\n" });
      const where = `killed after ${n}: ${first.names.at(-1)}`;
      expect([where, second.end]).toEqual([where, done()]);
      expect([where, w.pulls.length, w.state.repo?.commit, w.state.runId]).toEqual([where, 1, inRemote("rev-parse", B1), "run1234567"]);
      expect(inRemote("show", `${B1}:a.txt`)).toBe("changed");
      expect(inRemote("rev-list", "--count", `main..${B1}`)).toBe("1");
    }
  }, 120_000);
});
