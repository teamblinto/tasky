// For the review stage, the gate and the watch: a real git with a folder as its
// remote, and stand-ins for GitHub, Tasky and the change on its way.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { repoReport, type RepoReply, type RepoReport, type RunJob, type TaskChange, type TaskForRun } from "../../lib/runner.ts";
import type { RepoDeps } from "../src/change.ts";
import { clean, codeOf, GitHubError, type BranchPolicy, type CheckRun, type Pull, type Review, type ReviewComment, type Rule, type WorkflowRun } from "../src/github.ts";
import { createRedactor } from "../src/redact.ts";
import { openRepoAt, type Repo } from "../src/repo.ts";
import { openReview, type ReviewDeps } from "../src/review.ts";
import { REQUIRED_CHECKS, type Ship, type Ships } from "../src/ship.ts";
import { TaskyError } from "../src/tasky.ts";

export const TASK = "task123456";
export const NAME = "acme/app";
export const SECRET = `tskr_${"a1".repeat(21)}b`;
export const BOB = { id: 7, login: "bob" };
export const EVE = { id: 8, login: "eve" };
export const rulesOfMain = (): Rule[] => [
  { type: "pull_request", ruleset_id: 5 },
  { type: "required_status_checks", ruleset_id: 5, parameters: { strict_required_status_checks_policy: true, required_status_checks: REQUIRED_CHECKS.map((context) => ({ context, integration_id: 15368 })) } },
];
export const never = () => new AbortController().signal;

export type World = ReturnType<typeof world>;
export function world() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-review-")));
  const home = path.join(root, "home");
  const remote = path.join(root, "remote.git");
  const seed = path.join(root, "seed");
  for (const folder of [home, remote, seed]) mkdirSync(folder, { recursive: true });

  /** The test's own git. It never leaves the temporary folder. */
  function git(cwd: string, ...args: string[]): string {
    if (!realpathSync(cwd).startsWith(root + path.sep)) throw new Error("outside the temporary folder");
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@example.com" };
    return execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }
  const inRemote = (...args: string[]) => git(remote, ...args);
  const headOf = (branch: string) => inRemote("rev-parse", `refs/heads/${branch}`);
  /** A commit on top of `from`, pushed to `branch`. Null takes a file away. */
  function push(branch: string, files: Record<string, string | null>, from = branch): string {
    git(seed, "fetch", "--quiet", "origin");
    git(seed, "checkout", "--quiet", "--force", "-B", "work", `origin/${from}`);
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(seed, name);
      mkdirSync(path.dirname(file), { recursive: true });
      if (text === null) rmSync(file);
      else writeFileSync(file, text);
    }
    git(seed, "add", "-A");
    git(seed, "commit", "--quiet", "-m", "person");
    git(seed, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    return git(seed, "rev-parse", "HEAD");
  }

  /** As `push`, with a submodule at `commit` in lib/, which .gitmodules asks git to pass over. */
  function pushSubmodule(branch: string, commit: string, from = branch): string {
    git(seed, "fetch", "--quiet", "origin");
    git(seed, "checkout", "--quiet", "--force", "-B", "work", `origin/${from}`);
    writeFileSync(path.join(seed, ".gitmodules"), '[submodule "lib"]\n\tpath = lib\n\turl = https://example.com/lib\n\tignore = all\n');
    git(seed, "add", ".gitmodules");
    git(seed, "update-index", "--add", "--cacheinfo", `160000,${commit},lib`);
    git(seed, "commit", "--quiet", "-m", "submodule");
    git(seed, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    return git(seed, "rev-parse", "HEAD");
  }

  git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  git(seed, "init", "--quiet", "--initial-branch=main");
  git(seed, "remote", "add", "origin", remote);
  mkdirSync(path.join(seed, "ui"));
  writeFileSync(path.join(seed, "ui/a.ts"), "export const a = 1;\nexport const b = 2;\n");
  writeFileSync(path.join(seed, "AGENTS.md"), "Be kind.\n");
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "first");
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");

  const calls: string[] = [];
  const pulls: Pull[] = [];
  const reviews: Review[] = [];
  const lines: ReviewComment[] = [];
  const comments: { text: string; approvers?: boolean }[] = [];
  /** What tests change. `ci`: how a try of a commit ends; null: it doesn't. `answer`: to "may I merge?". */
  const set = {
    rules: rulesOfMain(),
    /** What GitHub says of each ruleset: whether the App may pass over it. */
    bypass: { 5: "never" } as Record<number, unknown>,
    policy: { protected_branches: false, custom_branch_policies: true } as { protected_branches: boolean; custom_branch_policies: boolean } | null,
    branches: [{ name: "main", type: "branch" }] as BranchPolicy[],
    ci: (() => "success") as (sha: string, attempt: number) => string | null,
    checks: (all: CheckRun[]) => all,
    log: "the log",
    merge: undefined as (() => Promise<{ sha: string; merged: boolean }>) | undefined,
    answer: async (): Promise<RepoReply> => ({ answer: "go" }),
  };
  const tries = new Map<string, number>();
  const tried = (sha: string) => tries.get(sha) ?? 1;
  const find = (number: number): Pull => {
    const pull = pulls.find((p) => p.number === number);
    if (!pull) throw new GitHubError(404, false, "GitHub answered 404 to pull");
    if (pull.state === "open") pull.head.sha = headOf(pull.head.ref);
    return structuredClone(pull);
  };
  /** The task's change, as a code run left it. */
  function open(files: Record<string, string | null>, { task = TASK, ...more }: Partial<Pull> & { task?: string } = {}): Pull {
    const ref = `tasky/${task}-1`;
    push(ref, files, "main");
    return create(ref, more);
  }
  function create(ref: string, more: Partial<Pull>): Pull {
    const number = pulls.length + 1;
    pulls.push({ number, html_url: `https://github.com/${NAME}/pull/${number}`, state: "open", title: "feat: a", body: "What it does.", user: { id: 1, login: "app[bot]" }, head: { ref, sha: headOf(ref), repo: { full_name: "Acme/App" } }, base: { ref: "main", sha: "" }, merged: false, merged_at: null, merge_commit_sha: null, ...more });
    return pulls.at(-1)!;
  }
  /** As GitHub's squash. */
  function squash(number: number): string {
    const pull = pulls.find((p) => p.number === number)!;
    git(seed, "fetch", "--quiet", "origin");
    git(seed, "checkout", "--quiet", "--force", "-B", "work", "origin/main");
    git(seed, "merge", "--quiet", "--squash", `origin/${pull.head.ref}`);
    git(seed, "commit", "--quiet", "--allow-empty", "-m", pull.title);
    git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    Object.assign(pull, { state: "closed", merged: true, merged_at: "2026-01-01T00:00:00Z", merge_commit_sha: headOf("main") });
    return headOf("main");
  }
  const code = (change: string) => codeOf("key", change);
  /** The code of what a commit changes, as the runner's comment shows it. */
  const codeAt = (commit = headOf(pulls[0].head.ref)) => {
    const diff = execFileSync("git", ["diff", "--no-renames", "--full-index", "--ignore-submodules=none", `main...${commit}`], { cwd: remote });
    return code(createHash("sha256").update(diff).digest("hex"));
  };
  /** An approval holds the code unless `more` says otherwise. */
  const review = (user: { id: number; login: string } | null, state: Review["state"], more: Partial<Review> = {}): Review => {
    const id = reviews.length + 1;
    reviews.push({ id, user, state, body: state === "APPROVED" ? codeAt() : "", commit_id: headOf(pulls[0].head.ref), submitted_at: new Date(Date.UTC(2026, 0, 1, 0, id)).toISOString(), ...more });
    return reviews.at(-1)!;
  };

  const github: ReviewDeps["github"] & RepoDeps["github"] & { reviewComments: (repo: string, number: number) => Promise<ReviewComment[]> } = {
    token: async () => "github-token",
    botLogin: async () => "app[bot]",
    pulls: async (_, branch) => pulls.filter((p) => p.head.ref === branch),
    createPull: async (_, { head, title, body }) => {
      calls.push("create");
      return structuredClone(create(head, { title, body }));
    },
    updatePull: async (_, number, more) => {
      calls.push(`update ${number} ${JSON.stringify(more)}`);
      return Object.assign(pulls.find((p) => p.number === number)!, more);
    },
    pull: async (_, number) => find(number),
    checkRuns: async (_, sha) => {
      const all: CheckRun[] = [];
      for (let attempt = 1; attempt <= tried(sha); attempt++) {
        const conclusion = set.ci(sha, attempt);
        for (const [i, name] of REQUIRED_CHECKS.entries()) all.push({ id: 10 * attempt + i, name, status: conclusion ? "completed" : "in_progress", conclusion: i === 1 ? conclusion : conclusion && "success", started_at: null, app: { slug: "github-actions" } });
      }
      return set.checks(all);
    },
    workflowRuns: async (_, { head_sha: sha = "" }) => {
      const conclusion = set.ci(sha, tried(sha));
      return [{ id: 100, name: "CI", path: ".github/workflows/ci.yml", head_sha: sha, head_branch: null, event: "pull_request", status: conclusion ? "completed" : "in_progress", conclusion, run_attempt: tried(sha), created_at: "", run_started_at: "" } satisfies WorkflowRun];
    },
    jobs: async () => [{ id: 1, name: "fine", status: "completed", conclusion: "success", started_at: null, completed_at: null }, { id: 2, name: REQUIRED_CHECKS[1], status: "completed", conclusion: "failure", started_at: null, completed_at: null }],
    jobLog: async () => set.log,
    rerunFailedJobs: async () => {
      const sha = headOf(pulls[0].head.ref);
      calls.push("rerun");
      tries.set(sha, tried(sha) + 1);
    },
    reviews: async () => structuredClone(reviews),
    code,
    reviewComments: async () => structuredClone(lines),
    comment: async (_, __, text, to) => {
      comments.push({ text: clean(text), ...to });
      return { id: comments.length };
    },
    comments: async () => comments.map(({ text }, i) => ({ id: i + 1, user: { id: 1, login: "app[bot]" }, body: `@bob\n\n${text}` })),
    rules: async () => set.rules,
    ruleset: async (_, id) => ({ current_user_can_bypass: set.bypass[id] }),
    environment: async () => ({ deployment_branch_policy: set.policy }),
    environmentBranches: async () => set.branches,
    merge: async (_, number, p) => {
      calls.push(`merge ${number}`);
      if (set.merge) return set.merge();
      const pull = find(number);
      if (pull.head.sha !== p.sha) throw new GitHubError(409, false, "GitHub answered 409 to merge: Head branch was modified");
      // The ruleset: branches must be up to date.
      if (inRemote("rev-list", "main", `^${p.sha}`)) throw new GitHubError(405, false, "GitHub answered 405 to merge: not up to date");
      const sha = squash(number);
      Object.assign(pulls.find((p) => p.number === number)!, { merged_by: { id: 1, login: "app[bot]" } });
      return { sha, merged: true };
    },
  };

  /** Tasky's memory of each task's change, with the steps of server/repo.ts that matter here. */
  const saved = new Map<string, TaskChange>();
  const reports: RepoReport[] = [];
  const report = async (body: RepoReport, signal?: AbortSignal): Promise<RepoReply> => {
    signal?.throwIfAborted();
    const r = repoReport.parse(body);
    const change = saved.get(r.taskId) ?? { state: "none", n: 0, number: null, url: null, commit: null, ready: null, feedback: "" };
    saved.set(r.taskId, change);
    calls.push(r.state);
    if (r.state === "merging") {
      if (change.state !== "open" && !r.byPerson) throw new TaskyError(409, "bad_state");
      const reply = await set.answer();
      if (reply.answer === "go") change.state = "merging";
      reports.push(r);
      return reply;
    }
    change.state = r.state;
    if (r.state === "open") Object.assign(change, { n: r.n, number: r.number, url: r.url, commit: r.commit, ready: r.ready ?? change.ready });
    if (r.state === "reverted") change.feedback = r.feedback ?? "";
    reports.push(r);
    return { answer: "taken" };
  };
  const change = (task = TASK, more: Partial<TaskChange> = {}): TaskChange => {
    const pull = pulls.find((p) => p.head.ref === `tasky/${task}-1`)!;
    const now = saved.get(task) ?? { state: "open", n: 1, number: pull.number, url: pull.html_url, commit: headOf(pull.head.ref), ready: null, feedback: "" };
    saved.set(task, Object.assign(now, more));
    return now;
  };

  /** ship.json and its loop, which here only sees whether GitHub merged. */
  let file: Ship | null = null;
  const shipped: string[] = [];
  const loop = { on: true };
  const ships: Ships = {
    any: () => file,
    begin: async (ship) => {
      if (file) throw new Error("there is one");
      calls.push("begin");
      file = ship;
    },
    drop: async (ship) => {
      if (file?.runId !== ship.runId) throw new Error("not this one");
      calls.push("drop");
      file = null;
    },
    handOver: (ship) => {
      calls.push("hand over");
      shipped.push(ship.taskId);
      if (loop.on) setTimeout(() => (file = null), 20);
    },
  };

  return {
    root, home, git, inRemote, headOf, push, pushSubmodule, open, squash, review, codeAt, pulls, reviews, lines, comments, calls, set, github, saved, change, reports, report, ships, shipped, loop,
    setFile: (ship: Ship | null) => void (file = ship),
    close: () => rmSync(root, { recursive: true, force: true }),
    clone: (taskId = TASK): Repo => openRepoAt(remote, { home, dir: path.join(home, "projects/project123/tasks", taskId), taskId }),
  };
}

type Setup = { task?: string; id?: string; attempt?: number; sessionId?: string; shell?: boolean; url?: string; review?: Partial<ReviewDeps> | null; repos?: string[]; wrap?: (repo: Repo) => Repo; github?: Partial<World["github"]>; report?: World["report"] };
/** One review run of a task, up to where Claude begins. */
export function reviewRun(w: World, o: Setup = {}) {
  const taskId = o.task ?? TASK;
  const dir = path.join(w.home, "projects/project123/tasks", taskId);
  mkdirSync(path.join(dir, "outputs"), { recursive: true });
  const redactor = createRedactor({ token: SECRET, home: w.home });
  const github = { ...w.github, ...o.github };
  const log: string[] = [];
  const job = { id: o.id ?? `run${taskId}`, attempt: o.attempt ?? 1, taskId, projectId: "project123", sessionId: o.sessionId ?? null, config: { shell: o.shell ?? true, repo: { url: o.url ?? `https://github.com/${NAME}`, step: "review" } } } as RunJob;
  const it = openReview({
    job,
    task: { name: "Secret client project", repo: structuredClone(w.saved.get(taskId)) } as TaskForRun,
    dir,
    home: w.home,
    tasky: { report: o.report ?? w.report },
    redactor,
    clean: (text) => redactor.redact(text),
    log: (line) => log.push(line),
    deps: { github, repos: o.repos ?? [NAME], open: () => (o.wrap ?? ((r) => r))(w.clone(taskId)), time: 400, again: 5, review: o.review === null ? undefined : { github, approvers: [BOB], ships: w.ships, ciTime: 400, poll: 5, ...o.review } },
  });
  return { ...it, dir, log };
}
export const done = (more: object = {}) => ({ outcome: "completed" as const, summary: "It looks right.", files: [], ...more });
