// The one change on its way to production: from just before "go" until the end
// is reported (docs/ai-workflow-phase3-plan.md §2). It is in ship.json, and the
// loop here brings every such file to its end, beside the claims and without
// Tasky's help. A runner can be killed after any step, so each look asks GitHub
// what is there and then does one thing. The file only holds what GitHub can't
// tell: that a revert began, and an end that Tasky may not have yet.
import { createHash } from "node:crypto";
import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import path from "node:path";
import { z } from "zod";
import { FEEDBACK_MAX, repoReport, type RepoReport } from "../../lib/runner.ts";
import { botWho } from "./change.ts";
import { cleanTitle, GitHubError, type CheckRun, type GitHub, type Pull, type WorkflowRun } from "./github.ts";
import type { Redactor } from "./redact.ts";
import { GitError, openRepo, PushRefused, type Repo } from "./repo.ts";
import { BadToken, sleep, TaskyError, type Tasky } from "./tasky.ts";
import { limited, removePackages } from "./workspace.ts";

export type Ship = { taskId: string; runId: string; attempt: number; url: string; number: number; n: number; branch: string; commit: string; byPerson?: boolean };
export type Ships = {
  /** Any change on its way, of any task: gate rule 7. Throws if the file can't be read: then nobody knows, and nothing may merge. */
  any(): Ship | null;
  /** Written and synced to disk before "go" is asked. Throws if there is one already. */
  begin(ship: Ship): Promise<void>;
  /** "No", or a merge that certainly didn't happen: the file goes. */
  drop(ship: Ship): Promise<void>;
  /** The merge was asked for, whatever GitHub answered: the loop owns it from here. */
  handOver(ship: Ship): void;
};

/** The names of the jobs in .github/workflows/ci.yml that `main` asks for. */
export const REQUIRED_CHECKS = ["typecheck, lint, unit + DB/bucket tests, audit", "runner typecheck, tests, audit", "Playwright (guards, spikes, live)"];
const CI = ".github/workflows/ci.yml";
const DEPLOY = ".github/workflows/deploy.yml";
const MAIN = "refs/remotes/origin/main";
/** How often a revert is made again because `main` moved, and how often GitHub may refuse to merge it. */
const AGAIN = 5;
/** How often the comment is tried. */
const TELLINGS = 20;
/** By this, right after the mentions, the runner knows its own comment again. A review's comment can have it further down, as the name of a file. */
const NOTE = "This change was merged, but its deploy did not succeed.";

/** In ms. */
export const SHIP_TIMES = {
  look: 15_000,
  /** For a merge that was asked for to show on GitHub. */
  merge: 2 * 60_000,
  /** After the last try began. Also for how long GitHub may be out of reach. */
  deploy: 90 * 60_000,
  ci: 60 * 60_000,
  /** For a new try to show on GitHub. */
  rerun: 5 * 60_000,
  /** Between two words to Tasky that the change is still on its way, which it wants within 6 hours, and for one of them. */
  beat: 60 * 60_000,
  beatFor: 5 * 60_000,
  token: 30_000,
};

type State<R> = R extends RepoReport ? Omit<R, "taskId" | "runId" | "number"> : never;
type End = State<RepoReport>;
const SAVED = z
  .object({
    taskId: z.string(),
    runId: z.string(),
    attempt: z.number(),
    url: z.string(),
    number: z.number(),
    n: z.number(),
    branch: z.string(),
    commit: z.string(),
    byPerson: z.boolean().optional(),
    revert: z.literal(true).optional(),
    end: z.custom<End>((end) => typeof end === "object" && end !== null && "state" in end).optional(),
  })
  // An end that can't be reported would be tried forever.
  .refine((s) => !s.end || repoReport.safeParse({ taskId: s.taskId, runId: s.runId, number: s.number, ...s.end }).success);
type Saved = z.infer<typeof SAVED>;

/** The newest check of each required name counts, and only from GitHub Actions. */
export function checksOf(runs: CheckRun[]): "green" | "red" | "waiting" {
  const newest = REQUIRED_CHECKS.map((name) => runs.filter((r) => r.name === name).sort((a, b) => b.id - a.id)[0] as CheckRun | undefined);
  if (newest.some((r) => r && (r.app?.slug !== "github-actions" || (r.status === "completed" && r.conclusion !== "success")))) return "red";
  return newest.every((r) => r?.status === "completed") ? "green" : "waiting";
}

/** `failed`: the deploy itself, of the commit `sha`. `nowhere`: nothing was deployed, or nobody knows. */
type Deploy = { state: "wait" } | { state: "live" } | { state: "failed"; reason: string; sha: string } | { state: "nowhere"; reason: string };

/** What this process knows about the ship it follows. Lost with a restart, which only costs time. */
type Following = {
  key: string;
  taskId: string;
  /** The repository, `owner/name` in lower case. */
  name: string;
  /** When GitHub last answered all that was asked. */
  okAt: number;
  unmerged?: number;
  beatAt: number;
  beating?: true;
  /** Ends a word to Tasky that is on its way. */
  quit: AbortController;
  repo?: Repo;
  /** When new tries were asked for, by workflow run. */
  reruns: Map<number, number>;
  /** Since when GitHub lists no deploy at all. */
  noRun?: number;
  /** The newest commit of `main`, while its deploy isn't listed. */
  main?: { sha: string; since: number };
  /** The revert's commit whose checks are awaited. */
  head?: { sha: string; since: number };
  refused: number;
  told: boolean;
  tellings: number;
  /** Since when GitHub limits the comment, and until when. */
  limit?: { since: number; until: number };
  /** What became of the revert, while the comment waits. */
  end?: End;
};

export function createShips(o: {
  /** Of the runner's own, not of a task. */
  dir: string;
  /** Where projects/ is. */
  home?: string;
  github: Pick<GitHub, "token" | "botLogin" | "pull" | "pulls" | "createPull" | "updatePull" | "merge" | "comment" | "comments" | "checkRuns" | "workflowRuns" | "jobs" | "rerunFailedJobs">;
  tasky: Pick<Tasky, "report">;
  redactor: Pick<Redactor, "redact" | "isIn">;
  /** Whether a run of the task is at work here. */
  isRunning: (taskId: string) => boolean;
  log: (line: string) => void;
  /** The rest is for tests. */
  times?: Partial<typeof SHIP_TIMES>;
  now?: () => number;
  open?: (o: Parameters<typeof openRepo>[0]) => Repo;
}) {
  const { dir, github, tasky, redactor, log, now = Date.now } = o;
  const times = { ...SHIP_TIMES, ...o.times };
  const file = path.join(dir, "ship.json");
  /** A clone of the loop's own: a run that waits may be using the task's. */
  const work = path.join(dir, "ship");

  const keyOf = (ship: Ship) => `${ship.runId}.${ship.attempt}.${ship.number}.${ship.commit}`;
  /** The one that a run of this process still decides about. */
  let mine: Ship | undefined;

  // ---- The file ----

  function read(): Saved | null {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      return SAVED.parse(JSON.parse(text));
    } catch {
      throw new Error("ship.json can't be read, so nothing merges. See on GitHub whether its change is live, then delete the file.");
    }
  }
  function readOr(ship: Saved): Saved {
    try {
      return read() ?? ship;
    } catch {
      return ship;
    }
  }
  function syncFolder(): void {
    const fd = openSync(dir, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  /** Whole or not at all. `fresh`: throws if there is one. */
  function write(ship: Saved, fresh = false): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const part = `${file}.part`;
    rmSync(part, { force: true });
    writeFileSync(part, JSON.stringify(ship), { mode: 0o600, flag: "wx", flush: true });
    if (fresh) {
      try {
        linkSync(part, file);
      } catch (error) {
        throw (error as NodeJS.ErrnoException).code === "EEXIST" ? new Error("Another change is on its way") : error;
      } finally {
        rmSync(part, { force: true });
      }
    } else renameSync(part, file);
    syncFolder();
  }
  function remove(): void {
    rmSync(file, { force: true });
    syncFolder();
  }

  // One process at a time: the kernel gives this name once, and takes it back however the process ends.
  let server: Server | undefined;
  let locking: Promise<boolean> | undefined;
  const lock = () =>
    (locking ??= new Promise((done) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const made = createServer((socket) => socket.destroy());
      const failed = () => {
        locking = undefined;
        done(false);
      };
      made.on("error", failed);
      made.listen(`\0tasky-ship-${createHash("sha256").update(realpathSync(dir)).digest("hex").slice(0, 40)}`, () => {
        // Later on it can only be a connection that failed, and those mean nothing here.
        made.off("error", failed).on("error", () => {});
        server = made.unref();
        done(true);
      });
    }));
  function unlock(): void {
    server?.close();
    server = locking = undefined;
  }
  /** The loop has ended, so the lock goes with the last change a run decides about. */
  let ended = false;
  function release(): void {
    mine = undefined;
    if (ended) unlock();
  }

  // ---- GitHub ----

  /** Asks once for a new try of what failed in `run`. False: it had one, so there is no other. */
  async function again(run: WorkflowRun, f: Following): Promise<boolean> {
    if (run.run_attempt > 1) return false;
    if (!f.reruns.has(run.id)) {
      try {
        await github.rerunFailedJobs(f.name, run.id);
      } catch (error) {
        // Refused may also mean that it was asked for already, by a runner that was killed then.
        if (!(error instanceof GitHubError) || error.passing) throw error;
        log(`a new try was refused: ${error.message}`);
      }
      f.reruns.set(run.id, now());
      f.head = undefined;
    }
    return now() - f.reruns.get(run.id)! < times.rerun;
  }

  const isOf = (run: WorkflowRun, file: string) => run.path.split("@")[0] === file;
  const isOurs = (f: Following, pull: Pull, branch: string) => pull.head.ref === branch && pull.head.repo?.full_name.toLowerCase() === f.name;

  async function clone(f: Following): Promise<Repo> {
    if (f.repo) return f.repo;
    mkdirSync(work, { recursive: true, mode: 0o700 });
    const repo = (o.open ?? openRepo)({ home: work, dir: work, taskId: f.taskId, repo: f.name });
    await repo.fetch(await github.token(f.name));
    return (f.repo = repo);
  }
  /** With these commits, which may be newer than the last fetch. */
  async function cloneWith(f: Following, ...commits: string[]): Promise<Repo> {
    const repo = await clone(f);
    const there = await Promise.all(commits.map((commit) => repo.rev(`${commit}^{commit}`).catch(() => null)));
    if (there.includes(null)) await repo.fetch(await github.token(f.name));
    return repo;
  }
  const holds = async (repo: Repo, head: string, commit: string) => !(await repo.git("rev-list", "--max-count=1", commit, "--not", head, "--")).length;

  const deployJob = async (run: WorkflowRun, f: Following) => (await github.jobs(f.name, run.id)).find((job) => /^Deploy \(/.test(job.name));
  /** By a push, or by "Run workflow", which may be for another environment. */
  async function isHere(run: WorkflowRun, f: Following): Promise<boolean> {
    if (run.event !== "workflow_dispatch") return run.event === "push";
    const name = (await deployJob(run, f))?.name ?? "";
    // A job that hasn't begun may be missing, or have its name as it is in the file.
    return /^Deploy \(test\)$/i.test(name) || (run.status !== "completed" && !/^Deploy \([^$]/.test(name));
  }

  /** What became of the Deploy runs that hold this commit of `main`. */
  async function deployOf(merge: string, mergedAt: string, f: Following): Promise<Deploy> {
    const isCommit = (sha: string) => /^[0-9a-f]{40}$/.test(sha);
    const from = Date.parse(mergedAt);
    const all = await github.workflowRuns(f.name, { branch: "main", created: `>=${new Date(from - 60_000).toISOString().slice(0, 19)}Z` });
    const deploys = all.filter((r) => isOf(r, DEPLOY)).sort((a, b) => b.id - a.id);
    // They are given to git.
    if (![merge, ...deploys.map((r) => r.head_sha)].every(isCommit)) throw new GitHubError(0, true, "GitHub gave something that is not a commit");
    const runs: WorkflowRun[] = [];
    for (const run of deploys) {
      if ((run.head_sha === merge || (await holds(await cloneWith(f, run.head_sha, merge), run.head_sha, merge))) && (await isHere(run, f))) runs.push(run);
    }
    const [newest] = runs;
    // A runner that was off for long looks for a while too: one empty list proves nothing.
    f.noRun = newest ? undefined : (f.noRun ?? now());
    if (!newest) return now() - from < times.deploy || now() - f.noRun! < times.rerun ? { state: "wait" } : { state: "nowhere", reason: "GitHub started no deploy for it within 90 minutes." };
    let undone = false;
    for (const run of runs) {
      if (run.status !== "completed" || (await deployJob(run, f))?.conclusion !== "success") continue;
      undone = run.head_sha !== merge && (await (await cloneWith(f, run.head_sha, merge)).undone(merge, run.head_sha));
      if (!undone) return { state: "live" };
      break;
    }
    // Any of them can still bring the change, also an older one that a person runs again.
    if (runs.some((run) => run.status !== "completed" && now() - Date.parse(run.run_started_at) < times.deploy)) return { state: "wait" };
    if (undone) return { state: "nowhere", reason: "A later push took it back." };
    // An older one is followed no further: run again, it would take the newer version off the site.
    if (newest.status !== "completed") return { state: "nowhere", reason: "Its deploy had no result after 90 minutes, so it isn't known whether it is live." };

    const job = await deployJob(newest, f);
    // GitHub lists no steps for a job that never began.
    const began = job && job.conclusion !== "skipped" && job.steps?.length !== 0;
    // A lost runner is a failure too, but one without a step that failed: the deploy may have worked.
    if (began && !(job.conclusion === "failure" && job.steps?.some((s) => s.conclusion === "failure"))) return { state: "nowhere", reason: `Its deploy was cut off (${job.conclusion ?? "no result"}), so it isn't known whether it is live.` };
    if (began) return { state: "failed", reason: "Its deploy failed.", sha: newest.head_sha };
    // Run again, it must not take a newer push off the site.
    if (newest.run_attempt === 1 && !f.reruns.has(newest.id) && (await unsettled(newest.head_sha, f))) return { state: "wait" };
    if (await again(newest, f)) return { state: "wait" };
    return { state: "nowhere", reason: "It is merged, but not live: CI or the build before its deploy did not succeed, also not when it was run again. Nothing was deployed." };
  }

  /** Whether `main` is past this commit and the deploy of its newest one may still be on its way. Not every push gets one. */
  async function unsettled(sha: string, f: Following): Promise<boolean> {
    const repo = await clone(f);
    await repo.fetch(await github.token(f.name));
    const head = await repo.rev(MAIN);
    if (head === sha) return false;
    if (f.main?.sha !== head) f.main = { sha: head, since: now() };
    return now() - f.main.since < times.rerun;
  }

  /** Whether the commit before this one was deployed. Otherwise the deploy brought more than this one. */
  async function isAlone(merge: string, f: Following): Promise<boolean> {
    const sha = await (await cloneWith(f, merge)).rev(`${merge}^`);
    return (await github.workflowRuns(f.name, { head_sha: sha, branch: "main", event: "push" })).some((run) => isOf(run, DEPLOY) && run.conclusion === "success");
  }

  /** One comment for the approvers, since Tasky may be down too. False: not sent yet, and worth another try. Never throws. */
  async function tell(ship: Ship, f: Following, text: string): Promise<boolean> {
    if (f.told) return true;
    if (f.limit && now() < f.limit.until) return false;
    try {
      const bot = await github.botLogin();
      const there = await github.comments(f.name, ship.number);
      if (!there.some((c) => c.user?.login === bot && c.body.replace(/^(?:@\S+\s+)*/, "").startsWith(NOTE))) await github.comment(f.name, ship.number, redactor.redact(`${NOTE} ${text}`), { approvers: true });
      f.told = true;
    } catch (error) {
      log(`the comment on the pull request was not sent: ${nameOf(error)}`);
      const wait = error instanceof GitHubError && error.retryAfter;
      if (wait) f.limit = { since: f.limit?.since ?? now(), until: now() + wait };
      f.told = !(error instanceof GitHubError && error.passing) || ++f.tellings >= TELLINGS || (!!f.limit && now() - f.limit.since >= times.deploy);
    }
    return f.told;
  }

  // ---- One look ----

  const stopped = (reason: string): End => ({ state: "stopped", reason: redactor.redact(reason) });

  /** Does the next thing for the change. Gives its end once that is known. */
  async function step(ship: Saved, f: Following, stop: AbortSignal): Promise<End | undefined> {
    const pull = await github.pull(f.name, ship.number);
    if (!pull.merged_at) {
      f.unmerged ??= now();
      return now() - f.unmerged < times.merge ? undefined : { state: "open", url: ship.url, n: ship.n, commit: ship.commit };
    }
    const merge = pull.merge_commit_sha;
    if (!merge) return undefined;
    const byPerson = ship.byPerson || pull.head.sha !== ship.commit || pull.merged_by?.login !== (await github.botLogin());
    beat(ship, f, { state: "merging", commit: pull.head.sha, ...(byPerson && { byPerson }) });

    if (!ship.revert) {
      const deploy = await deployOf(merge, pull.merged_at, f);
      if (deploy.state === "wait") return undefined;
      if (deploy.state === "live") return { state: "live" };
      const { reason } = deploy;
      const keep = deploy.state === "failed" && (byPerson ? "A person merged it, so it was not taken back." : deploy.sha !== merge || !(await isAlone(merge, f)) ? "Other commits were deployed with it, so it was not taken back." : (await touchesDb(merge, f)) ? "It changes db/, so it was not taken back: a migration that ran is not undone by that." : "");
      if (deploy.state !== "failed" || keep) {
        const why = [reason, keep].filter(Boolean).join(" ");
        return (await tell(ship, f, `${why} Look at it, then press Resume in the project's workflow in Tasky.`)) ? stopped(why) : undefined;
      }
      // From here on a deploy that holds the change may be the revert's own.
      stop.throwIfAborted();
      write((ship = { ...ship, revert: true }));
    }
    // The revert doesn't wait for the comment. A comment that is late says how it ended.
    if (!f.end) await tell(ship, f, "The runner takes it back now, in a pull request of its own. If that doesn't work either, the task in Tasky says so.");
    const end = (f.end ??= await revert(ship, pull, merge, f, stop));
    return !end || !("reason" in end) || (await tell(ship, f, end.reason ?? "")) ? end : undefined;
  }

  const touchesDb = async (merge: string, f: Following) =>
    (await (await cloneWith(f, merge)).git("diff", "--name-only", "-z", "--no-renames", `${merge}^`, merge, "--")).toString().split("\0").some((name) => name.startsWith("db/"));

  /**
   * Whether something newer on `main` decides now, instead of the revert `found`. Null: no. Without an end:
   * not known yet. With one, the runner's open pull request is closed, so that nobody merges it later.
   */
  async function overtaken(pull: Pull, merge: string, found: Pull | undefined, f: Following): Promise<{ end?: End } | null> {
    const deploy = await deployOf(merge, pull.merged_at!, f);
    if (deploy.state === "wait") return {};
    if (deploy.state === "failed" && deploy.sha === merge) return (await unsettled(merge, f)) ? {} : null;
    const last = found && (await github.pull(f.name, found.number));
    // Merged in this moment: then that deploy may be the revert's own.
    if (last?.merged_at) return {};
    if (last?.state === "open" && last.user.login === (await github.botLogin())) {
      try {
        if ((await github.updatePull(f.name, last.number, { state: "closed" })).merged_at) return {};
      } catch (error) {
        if (!(error instanceof GitHubError) || error.passing) throw error;
        log(`the pull request of the revert was not closed: ${error.message}`);
        if ((await github.pull(f.name, last.number)).merged_at) return {};
      }
    }
    return { end: deploy.state === "live" ? { state: "live" } : stopped(`Its deploy failed. There was another deploy meanwhile, so the runner did not take it back. ${deploy.state === "failed" ? "That one failed too." : deploy.reason}`) };
  }

  /** Takes the change back, with a gate of its own. It asks Tasky nothing. */
  async function revert(ship: Saved, pull: Pull, merge: string, f: Following, stop: AbortSignal): Promise<End | undefined> {
    const branch = `${ship.branch}-revert`;
    const all = (await github.pulls(f.name, branch)).filter((p) => isOurs(f, p, branch));
    const listed = all.find((p) => p.merged_at) ?? all.find((p) => p.state === "open") ?? all[0];
    // The list can be behind.
    const found = listed && (await github.pull(f.name, listed.number));
    // It may have been merged since. Then the next look follows its deploy.
    const failed = async (why: string) => (found && (await github.pull(f.name, found.number)).merged_at ? undefined : stopped(`Its deploy failed, and it could not be taken back. ${why}`));
    if (found?.merged_at) {
      if (!found.merge_commit_sha) return undefined;
      const deploy = await deployOf(found.merge_commit_sha, found.merged_at, f);
      if (deploy.state === "wait") return undefined;
      if (deploy.state === "live") return { state: "reverted", reason: `Its deploy failed, so it was taken back with pull request #${found.number}.`, feedback: await patch(merge, f) };
      return stopped(`Its deploy failed. It was taken back with pull request #${found.number}, but that isn't live either. ${deploy.reason}`);
    }
    const newer = await overtaken(pull, merge, found, f);
    if (newer) return newer.end;
    if (found && found.state !== "open") return failed(`Pull request #${found.number}, which does that, was closed.`);

    const repo = await clone(f);
    const token = await github.token(f.name);
    await repo.fetch(token);
    const who = await botWho(github);
    const words = { title: cleanTitle(`revert: ${pull.title}`), message: `Takes back #${ship.number}, because its deploy failed.` };
    const inverse = await repo.revert(merge, `${words.title.slice(0, 200)}\n\n${words.message}`, who);
    if (!inverse) return failed("Later commits touch the same lines, or have taken it back already.");

    const ref = (name: string) => repo.rev(name).catch(() => null);
    const [theirs, own] = [await ref(`refs/remotes/origin/${branch}`), await ref(`refs/heads/${branch}`)];
    let head = inverse;
    if (!theirs) await repo.undo(branch, inverse);
    else {
      if (!own || !(await holds(repo, own, theirs))) return failed("Someone else pushed to its branch.");
      const merged = await repo.mergeMain(branch, who);
      if (merged.conflicts.length) return failed("It conflicts with main.");
      head = merged.head;
    }
    // Exactly the inverse of the change on today's main, whichever way it was made.
    if ((await repo.rev(`${head}^{tree}`)) !== (await repo.rev(`${inverse}^{tree}`))) return failed("Its branch holds something else.");
    if (Number(await repo.git("rev-list", "--count", "--min-parents=2", head, "--not", MAIN, "--")) > AGAIN) return failed(`main moved more than ${AGAIN} times meanwhile.`);
    if (head !== theirs) {
      stop.throwIfAborted();
      try {
        await repo.push(branch, token);
      } catch (error) {
        if (error instanceof PushRefused) return failed(error.message);
        throw error;
      }
    }
    if (!found) {
      stop.throwIfAborted();
      await github.createPull(f.name, { head: branch, title: words.title, body: words.message });
      return undefined;
    }

    if (f.head?.sha !== head) f.head = { sha: head, since: now() };
    const late = now() - f.head.since >= times.ci;
    const unfinished = `CI on pull request #${found.number} did not finish within 60 minutes.`;
    const checks = checksOf(await github.checkRuns(f.name, head));
    if (checks === "red") {
      const [run] = (await github.workflowRuns(f.name, { head_sha: head })).filter((r) => isOf(r, CI)).sort((a, b) => b.id - a.id);
      if (run && run.status !== "completed") return late ? failed(unfinished) : undefined;
      if (run && (await again(run, f))) return undefined;
      return failed(`CI is red on pull request #${found.number}.`);
    }
    if (checks === "waiting") return late ? failed(unfinished) : undefined;

    // The gate: all read fresh, just before the merge.
    const last = await github.pull(f.name, found.number);
    if (last.state !== "open" || last.head.sha !== head) return undefined;
    if (last.user.login !== who.name || !isOurs(f, last, branch) || last.base.ref !== "main") return failed(`Pull request #${found.number} is not the runner's own any more.`);
    await repo.fetch(token);
    if (!(await holds(repo, head, MAIN))) return undefined;
    const sinceThen = await overtaken(pull, merge, found, f);
    if (sinceThen) return sinceThen.end;
    stop.throwIfAborted();
    try {
      await github.merge(f.name, found.number, { sha: head, ...words });
    } catch (error) {
      // Without an answer the next look sees whether it merged. Refused: main moved, or a rule.
      if (!(error instanceof GitHubError) || error.passing) throw error;
      if (++f.refused > AGAIN) return failed(`GitHub did not merge pull request #${found.number}. ${error.message}`);
    }
    return undefined;
  }

  /** The change that was taken back, for the next code run. */
  async function patch(merge: string, f: Following): Promise<string> {
    const intro = "This change was merged and taken back, because its deploy failed. Find out why, and bring it again without that fault. It was this patch:\n\n";
    const diff = await (await cloneWith(f, merge)).git("diff", "--no-ext-diff", "--no-textconv", "--no-color", `${merge}^`, merge, "--").catch(() => Buffer.from("(too large to show)"));
    const all = intro + redactor.redact(diff.subarray(0, 10 * FEEDBACK_MAX).toString());
    return all.length <= FEEDBACK_MAX ? all : `${all.slice(0, FEEDBACK_MAX - 100)}\n(The rest is left out.)`;
  }

  // ---- Tasky ----

  const report = (ship: Ship, state: State<RepoReport>, signal: AbortSignal) => tasky.report(repoReport.parse({ taskId: ship.taskId, runId: ship.runId, number: ship.number, ...state }), signal);

  /** Tells Tasky now and then that the change is still on its way. Nothing waits for it. */
  function beat(ship: Ship, f: Following, state: State<RepoReport>): void {
    if (f.beating || now() - f.beatAt < times.beat) return;
    f.beating = true;
    const limit = limited(times.beatFor, f.quit.signal);
    void report(ship, state, limit.signal)
      .then(
        ({ answer }) => answer !== "no",
        (error: unknown) => error instanceof TaskyError,
      )
      .then((heard) => {
        limit.end();
        f.beating = undefined;
        if (heard) f.beatAt = now();
      });
  }

  /** First the report, then the file goes, after any definite answer. */
  async function finish(ship: Saved, end: End, stop: AbortSignal): Promise<void> {
    if (ship.end) end = ship.end;
    else {
      if (end.state !== "open" && !o.isRunning(ship.taskId)) await removePackages(ship.taskId, { home: o.home, log });
      write({ ...ship, end });
      log(`run ${ship.runId}: the change is ${end.state}`);
    }
    for (;;) {
      try {
        await report(ship, end, stop);
        break;
      } catch (error) {
        stop.throwIfAborted();
        if (error instanceof BadToken) {
          log(`the end of a change was not reported: ${nameOf(error)}`);
          await sleep(times.token, stop);
          stop.throwIfAborted();
          continue;
        }
        if (!(error instanceof TaskyError)) throw error;
        log(`Tasky did not take the end of a change: ${nameOf(error)}`);
        break;
      }
    }
    remove();
    rmSync(work, { recursive: true, force: true });
  }

  const nameOf = (error: unknown) => (error instanceof GitHubError || error instanceof TaskyError || error instanceof BadToken || error instanceof GitError ? redactor.redact(error.message) : ((error as Error | null)?.name ?? "Error"));

  const ships: Ships = {
    any: read,
    async begin(ship) {
      if (!(await lock())) throw new Error("Another runner has the lock on ship.json");
      write(SAVED.parse(ship), true);
      mine = ship;
    },
    async drop(ship) {
      const there = read();
      if (there && keyOf(there) === keyOf(ship)) remove();
      release();
    },
    handOver: release,
  };

  return {
    ...ships,
    /** This attempt of a run has ended here. A file it still had is the loop's now. */
    over(run: { id: string; attempt: number }): void {
      if (mine?.runId === run.id && mine.attempt === run.attempt) release();
    },
    /** The loop beside the claims, until `stop`. Never rejects. */
    async follow(stop: AbortSignal): Promise<void> {
      let f: Following | undefined;
      let trouble = "";
      ended = false;
      const say = (words: string) => {
        if (words && words !== trouble) log(words);
        trouble = words;
      };
      while (!stop.aborted) {
        let wait = times.look;
        let ship: Saved | null = null;
        try {
          if (!(await lock())) say("another runner has the lock on ship.json, so this one follows no change");
          else if (!(ship = read()) || (mine && keyOf(mine) === keyOf(ship))) f = undefined;
          else {
            const key = `${ship.taskId}.${keyOf(ship)}`;
            const name = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+$/i.exec(ship.url)?.[1].toLowerCase() ?? "";
            if (f?.key !== key) f = { key, taskId: ship.taskId, name, quit: new AbortController(), okAt: now(), beatAt: -Infinity, reruns: new Map(), refused: 0, told: false, tellings: 0 };
            const end = ship.end ?? (await step(ship, f, stop));
            f.okAt = now();
            if (end) {
              f.quit.abort();
              await finish(read() ?? ship, end, stop);
              f = undefined;
            }
            say("");
          }
        } catch (error) {
          if (stop.aborted) break;
          say(error instanceof Error && error.message.startsWith("ship.json") ? error.message : `a change on its way can't be followed: ${nameOf(error)}`);
          wait = Math.max(wait, (error as GitHubError | null)?.retryAfter ?? 0);
          if (ship && f && now() - f.okAt >= times.deploy) {
            const unknown = f.end ?? stopped("The runner could not find out for 90 minutes what became of this change.");
            // An end may have been saved since. A file that broke meanwhile is replaced.
            await finish(readOr(ship), unknown, stop).catch(() => {});
          }
        }
        await sleep(wait, stop);
      }
      f?.quit.abort();
      ended = true;
      // A run that still decides keeps its change from other runners.
      if (!mine) unlock();
    },
  };
}
