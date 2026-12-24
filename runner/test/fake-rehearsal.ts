// GitHub for the rehearsal's own test, behind `fetch`: a bare repository as
// rehearsal-repo.sh makes it, and the workflows of rehearsal/, whose script
// really runs. It answers as GitHub's documentation says, or as the runner
// expects where that says nothing. So it proves nothing about GitHub.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Job, Pull, Review, Rule } from "../src/github.ts";
import { REQUIRED_CHECKS } from "../src/ship.ts";

const BOT = { id: 99, login: "rehearsal-app[bot]" };
/** How long a job runs, in ms. */
const JOB = 150;
const SCRIPTS = path.join(import.meta.dirname, "../scripts");

type Try = { began: number; jobs: Job[]; hangs: boolean };
type Run = { id: number; file: "ci.yml" | "deploy.yml"; event: string; branch: string; sha: string; pull?: number; created: string; tries: Try[]; cancelled?: true };

export function fakeRehearsal(root: string, name: string) {
  const bare = path.join(root, "remote.git");
  const work = path.join(root, "work");
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "p", GIT_AUTHOR_EMAIL: "p@example.com", GIT_COMMITTER_NAME: "p", GIT_COMMITTER_EMAIL: "p@example.com" };
  /** Never outside the temporary folder. */
  function git(cwd: string, ...args: string[]): string {
    if (!realpathSync(cwd).startsWith(root + path.sep)) throw new Error("outside the temporary folder");
    return execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }
  mkdirSync(bare);
  git(bare, "init", "--quiet", "--bare", "--initial-branch=main");

  // An App without the permission Workflows brings no workflow files but those that are there.
  writeFileSync(path.join(bare, "hooks/update"), '#!/bin/sh\ncase $1 in refs/heads/tasky/*-revert) [ ! -e norevert ] || exit 1 ;; esac\ncase $1 in refs/heads/tasky/*) for b in main before; do git diff --quiet $b "$3" -- .github/workflows && exit 0; done; exit 1 ;; esac\n', { mode: 0o700 });

  // rehearsal-repo.sh itself, with a push that ends here and a `gh` that notes what it is told.
  // It keeps the ruleset, and a PUT leaves nothing of the old one: GitHub doesn't say what becomes of a field that is left out.
  const bin = path.join(root, "bin");
  const told = path.join(root, "gh.log");
  const kept = path.join(root, "ruleset.json");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "gh"),
    `#!${process.execPath}
const fs = require("node:fs");
const [args, kept] = [process.argv.slice(2), ${JSON.stringify(kept)}];
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : "");
const [at, jq, method] = [args.find((a) => a.startsWith("repos/")) ?? "", after("--jq"), after("-X") || "GET"];
const input = args.includes("--input") ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(${JSON.stringify(told)}, args.join(" ") + "\\n" + input);
if (/rulesets/.test(at)) {
  if (method !== "GET") fs.writeFileSync(kept, JSON.stringify({ ...JSON.parse(input), id: 5 }));
  const now = JSON.parse(fs.readFileSync(kept, "utf8"));
  // The filters of rehearsal-repo.sh, and no others.
  const parts = /\\{([a-z, ]+), bypass_actors: (\\[.*\\])\\}/.exec(jq);
  if (parts) console.log(JSON.stringify({ ...Object.fromEntries(parts[1].split(", ").map((key) => [key, now[key]])), bypass_actors: JSON.parse(parts[2]) }));
  else if (/\\.id$/.test(jq)) console.log(now.id);
}
`,
    { mode: 0o700 },
  );
  const make = (...args: string[]) =>
    spawnSync("bash", [path.join(SCRIPTS, "rehearsal-repo.sh"), ...args], {
      env: { ...env, HOME: root, PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${bare}.insteadOf`, GIT_CONFIG_VALUE_0: `https://github.com/${name}.git` },
      encoding: "utf8",
    });

  const pulls: Pull[] = [];
  const reviews: (Review & { pull: number })[] = [];
  const comments: { id: number; pull: number; user: { id: number; login: string }; body: string }[] = [];
  const runs: Run[] = [];
  const writes: string[] = [];
  /** `reviewNotes`: the commit of a review, that of the page or the newest. `late`: how long GitHub goes on showing the old try, in ms. `refuses`: a path that the App may not read. `tells`: whether GitHub says who may bypass. `trips`: a path whose next read gives a 502, once. */
  const set = { reviewNotes: "newest" as "seen" | "newest", late: 0, refuses: "", tells: true, trips: undefined as RegExp | undefined };
  type Ruleset = { rules?: Rule[]; bypass_actors?: { actor_id: number }[] };
  const ruleset = (): Ruleset => (existsSync(kept) ? (JSON.parse(readFileSync(kept, "utf8")) as Ruleset) : {});
  const rules = () => ruleset().rules ?? [];
  const bypass = () => !!ruleset().bypass_actors?.length;
  let nextId = 1000;

  const head = (branch: string) => {
    try {
      return git(bare, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
    } catch {
      return null;
    }
  };
  const holds = (commit: string, other: string) => spawnSync("git", ["merge-base", "--is-ancestor", other, commit], { cwd: bare, env }).status === 0;

  /** What rehearse.sh says to a commit's change. */
  function rehearse(sha: string, pull: number | undefined, job: string, attempt: number): { ok: boolean; hangs: boolean } {
    if (job === "dispatch") return { ok: attempt > 1, hangs: attempt === 1 };
    git(work, "fetch", "--quiet", "origin");
    git(work, "checkout", "--quiet", "--force", "--detach", pull ? "origin/main" : sha);
    // As GitHub's test merge of a pull request.
    if (pull) git(work, "merge", "--quiet", "--no-ff", "-m", "test merge", sha);
    if (spawnSync("grep", ["-rqsx", `${job}: hang-once`, "docs/cases"], { cwd: work }).status === 0 && attempt === 1) return { ok: false, hangs: true };
    return { ok: spawnSync("./rehearse.sh", [job, String(attempt)], { cwd: work, env }).status === 0, hangs: false };
  }

  /** The jobs of one try, as they end. */
  function attempt(run: Run): void {
    const n = run.tries.length + 1;
    const job = (title: string, conclusion: string): Job => ({ id: nextId++, name: title, status: "completed", conclusion, started_at: null, completed_at: null, steps: conclusion === "skipped" ? [] : [{ conclusion }] });
    const word = run.event === "pull_request" ? "ci" : run.event === "push" ? "deploy-ci" : "dispatch";
    const first = rehearse(run.sha, run.pull, word, n);
    const ci = REQUIRED_CHECKS.map((title, i) => job(run.file === "ci.yml" ? title : `CI / ${title}`, i || first.ok ? "success" : "failure"));
    const deploy = () => (first.ok ? job("Deploy (test)", rehearse(run.sha, undefined, "deploy", n).ok ? "success" : "failure") : job("Deploy (${{ inputs.environment || 'test' }})", "skipped"));
    run.tries.push({ began: Date.now(), jobs: run.file === "ci.yml" ? ci : [...ci, job("Build and push image", "success"), deploy()], hangs: first.hangs });
  }
  function begin(more: Pick<Run, "file" | "event" | "branch" | "sha" | "pull">): void {
    const run: Run = { id: nextId++, created: new Date().toISOString(), tries: [], ...more };
    attempt(run);
    runs.push(run);
  }

  /** Pushes come by git, so each call first looks what is new. */
  const known = new Map<string, string>();
  function look(): void {
    const main = head("main");
    if (main && known.get("main") !== main) {
      known.set("main", main);
      begin({ file: "deploy.yml", event: "push", branch: "main", sha: main });
    }
    for (const pull of pulls) {
      const now = pull.state === "open" ? head(pull.head.ref) : null;
      if (!now || known.get(pull.head.ref) === now) continue;
      known.set(pull.head.ref, now);
      pull.head.sha = now;
      // A new push ends the CI of the one before.
      for (const run of runs) if (run.pull === pull.number && !state(run).conclusion) run.cancelled = true;
      if (spawnSync("git", ["merge-tree", "--write-tree", "main", now], { cwd: bare, env }).status === 0) begin({ file: "ci.yml", event: "pull_request", branch: pull.head.ref, sha: now, pull: pull.number });
    }
  }

  function state(run: Run): { status: string; conclusion: string | null } {
    const last = run.tries.at(-1)!;
    if (run.cancelled) return { status: "completed", conclusion: "cancelled" };
    if (last.hangs || Date.now() - last.began < JOB) return { status: "in_progress", conclusion: null };
    return { status: "completed", conclusion: last.jobs.some((job) => job.conclusion === "failure") ? "failure" : "success" };
  }
  function jobsOf(run: Run, n = run.tries.length): Job[] {
    const { jobs } = run.tries[n - 1];
    if (n < run.tries.length) return jobs;
    const now = state(run);
    if (now.conclusion === "cancelled") return jobs.map((job) => ({ ...job, conclusion: /^Deploy/.test(job.name) ? "skipped" : "cancelled", steps: /^Deploy/.test(job.name) ? [] : job.steps }));
    if (now.status === "completed") return jobs;
    return jobs.filter((job) => !/^Deploy/.test(job.name)).map((job) => ({ ...job, status: "in_progress", conclusion: null }));
  }
  const shown = (run: Run) => ({ id: run.id, name: run.file, path: `.github/workflows/${run.file}`, head_sha: run.sha, head_branch: run.branch, event: run.event, ...state(run), run_attempt: run.tries.length, created_at: run.created, run_started_at: run.created });

  const checks = (sha: string) =>
    runs.filter((run) => run.sha === sha && run.file === "ci.yml").flatMap((run) => jobsOf(run).map((job) => ({ ...job, app: { slug: "github-actions" } })));

  type Reply = { status?: number; json?: unknown };
  const no = (status: number, message: string): Reply => ({ status, json: { message } });

  function merge(pull: Pull, sha: string, title: string): Reply {
    if (pull.state !== "open") return no(405, "Pull Request is not mergeable");
    if (pull.head.sha !== sha) return no(409, "Head branch was modified. Review and try the merge again.");
    const all = checks(sha);
    const fine = REQUIRED_CHECKS.every((c) => all.some((job) => job.name === c && job.conclusion === "success"));
    const free = bypass() || !rules().some((rule) => rule.type === "required_status_checks");
    if (!free && !fine) return no(405, "Repository rule violations found: 3 of 3 required status checks are expected.");
    if (!free && !holds(sha, head("main")!)) return no(405, "Repository rule violations found: this branch must be up to date.");
    git(work, "fetch", "--quiet", "origin");
    git(work, "checkout", "--quiet", "--force", "--detach", "origin/main");
    git(work, "merge", "--quiet", "--squash", sha);
    git(work, "commit", "--quiet", "--allow-empty", "-m", title);
    git(work, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    const made = head("main")!;
    Object.assign(pull, { state: "closed", merged: true, merged_at: new Date().toISOString(), merged_by: BOT, merge_commit_sha: made });
    return { json: { sha: made, merged: true } };
  }

  function answer(method: string, url: URL, body: Record<string, string>): Reply {
    if (url.pathname === "/app") return { json: { slug: "rehearsal-app" } };
    if (url.pathname.startsWith("/app/installations/")) return { json: { token: "ghs_fake", expires_at: new Date(Date.now() + 3_600_000).toISOString() } };
    const at = url.pathname.replace(`/repos/${name}`, "");
    if (at === url.pathname) throw new Error(`a call for another repository: ${url.pathname}`);
    if (at === "/installation") return { json: { id: 1 } };
    if (method !== "GET") writes.push(`${method} ${at}`);
    look();
    const [, kind, second = "", third = "", fourth = "", fifth = ""] = at.split("/");
    const q = url.searchParams;
    if (method === "GET" && set.trips?.test(at)) {
      set.trips = undefined;
      return no(502, "Bad Gateway");
    }
    if (set.refuses && at.startsWith(set.refuses)) return no(403, "Resource not accessible by integration");
    if (at === "") return { json: { full_name: name } };
    if (kind === "pulls" && !second) {
      if (method === "GET") return { json: pulls.filter((p) => `${name.split("/")[0]}:${p.head.ref}` === q.get("head")).reverse() };
      const { head: ref, title, body: text } = body;
      const number = pulls.length + 1;
      pulls.push({ number, html_url: `https://github.com/${name}/pull/${number}`, state: "open", title, body: text, user: BOT, head: { ref, sha: head(ref)!, repo: { full_name: name } }, base: { ref: "main", sha: "" }, merged: false, merged_at: null, merge_commit_sha: null });
      look();
      return { status: 201, json: pulls.at(-1) };
    }
    if (kind === "pulls") {
      const pull = pulls[Number(second) - 1];
      if (third === "merge") return merge(pull, body.sha, body.commit_title);
      if (third === "reviews" && !fourth) return { json: reviews.filter((r) => r.pull === pull.number) };
      if (fifth === "dismissals") return { json: Object.assign(reviews.find((r) => r.id === Number(fourth))!, { state: "DISMISSED" }) };
      if (third === "comments") return { json: [] };
      if (method === "PATCH" && !(pull.merged_at && body.state)) Object.assign(pull, body);
      return { json: pull };
    }
    if (kind === "issues") {
      const pull = Number(second);
      if (method === "GET") return { json: comments.filter((c) => c.pull === pull) };
      comments.push({ id: nextId++, pull, user: BOT, body: body.body });
      return { status: 201, json: comments.at(-1) };
    }
    if (kind === "commits") return { json: { check_runs: checks(second) } };
    if (at === "/rules/branches/main") return { json: rules().map((rule) => ({ ...rule, ruleset_id: 5 })) };
    if (at === "/rulesets/5") return { json: { id: 5, ...(set.tells && { current_user_can_bypass: bypass() ? "always" : "never" }) } };
    if (at === "/environments/test") return { json: { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } } };
    if (kind === "environments") return { json: { branch_policies: [{ name: "main", type: "branch" }] } };
    if (at === "/actions/workflows/deploy.yml/dispatches") {
      begin({ file: "deploy.yml", event: "workflow_dispatch", branch: "main", sha: head("main")! });
      return { status: 204 };
    }
    if (kind === "actions" && !third) {
      const [sha, branch, event, created] = ["head_sha", "branch", "event", "created"].map((key) => q.get(key));
      const from = created ? Date.parse(created.replace(">=", "")) : 0;
      return { json: { workflow_runs: runs.filter((r) => (!sha || r.sha === sha) && (!branch || r.branch === branch) && (!event || r.event === event) && Date.parse(r.created) >= from).map(shown) } };
    }
    if (kind === "actions") {
      const run = runs.find((r) => r.id === Number(third))!;
      if (fourth === "jobs") return { json: { jobs: jobsOf(run) } };
      if (fourth === "attempts") return { json: { jobs: jobsOf(run, Number(fifth)) } };
      if (fourth === "cancel") return (run.cancelled = true), { status: 202, json: {} };
      if (fourth === "rerun-failed-jobs") {
        setTimeout(() => {
          delete run.cancelled;
          attempt(run);
        }, set.late);
        return { status: 201, json: {} };
      }
    }
    if (kind === "git" && method === "DELETE") return git(bare, "update-ref", "-d", at.replace("/git/", "")), { status: 204 };
    if (kind === "git") return { json: git(bare, "for-each-ref", "--format=%(refname)", `${at.replace("/git/matching-refs/", "refs/")}*`).split("\n").filter(Boolean).map((ref) => ({ ref })) };
    throw new Error(`the stand-in has no ${method} ${at}`);
  }

  const seen = new Map<number, string>();
  return {
    bare, git, head, pulls, runs, writes, set, make,
    told, ruleset,
    /** From now on GitHub takes no revert. */
    noRevert: () => writeFileSync(path.join(bare, "norevert"), ""),
    keep: (now: Ruleset) => writeFileSync(kept, JSON.stringify(now)),
    /** After `make("create")`. */
    ready: () => void git(bare, "clone", "--quiet", bare, work),
    /** What the person does. */
    open: (number: number) => void seen.set(number, head(pulls[number - 1].head.ref)!),
    /** The code in the App's last comment that has one. */
    codeOn: (number: number) => /```\n(\w+)\n```/.exec(comments.filter((c) => c.pull === number && c.user === BOT && c.body.includes("```")).at(-1)?.body ?? "")?.[1] ?? "",
    said: (number: number) => comments.filter((c) => c.pull === number && c.user === BOT).map((c) => c.body),
    comment: (number: number, user: { id: number; login: string }, body: string) => void comments.push({ id: nextId++, pull: number, user, body }),
    review(number: number, user: { id: number; login: string }, verdict: Review["state"], body = ""): void {
      const now = head(pulls[number - 1].head.ref)!;
      reviews.push({ id: nextId++, pull: number, user, state: verdict, body, commit_id: set.reviewNotes === "seen" ? (seen.get(number) ?? now) : now, submitted_at: new Date().toISOString() });
      seen.delete(number);
    },
    async fetch(url: URL, init: RequestInit = {}): Promise<Response> {
      const { status = 200, json } = answer(init.method ?? "GET", url, init.body ? (JSON.parse(init.body as string) as Record<string, string>) : {});
      return new Response(status === 204 ? null : JSON.stringify(json), { status });
    },
  };
}
