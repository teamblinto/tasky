// The review stage of a run in a repository (docs/ai-workflow-phase3-plan.md
// §2): take main in, wait for CI, let Claude review exactly that commit, pass
// the gate, merge. Whatever moves the head starts all of it again. The run ends
// with the merge: what follows is ship.ts's, from the moment a question to Tasky
// or to GitHub has no certain answer.
import { FEEDBACK_MAX, repoName, type RepoReply, type RepoReport, type RiskReason } from "../../lib/runner.ts";
import { blocked, botWho, judge, keepTrying, unfit, type Begun, type Change, type Completed } from "./change.ts";
import type { openChange } from "./change.ts";
import { EMPTY, gate, isDatabase, isEmpty, isOurs, type GateGitHub } from "./gate.ts";
import { GitHubError, type GitHub, type Pull, type WorkflowRun } from "./github.ts";
import { GitError, openRepo, PushRefused, type Repo, type Who } from "./repo.ts";
import { fail, stoppedOutcome, type Outcome } from "./result.ts";
import { checksOf, type Ship, type Ships } from "./ship.ts";
import { sleep, TaskyError } from "./tasky.ts";
import { limited } from "./workspace.ts";

const MAIN = "refs/remotes/origin/main";
/** How often main or the branch may move before a person has to look. */
const MAX_MOVES = 5;
/** All in ms. For CI, from when the run begins to wait for it. */
const CI_TIME = 60 * 60_000;
const POLL = 15_000;
const TIME = 10 * 60_000;
/** For "may I merge?": what the gate read must still be fresh when the answer comes. */
const ASK_TIME = 60_000;
const LOG_TIME = 30_000;
/** For so long at most nobody may know whether another change is on its way. */
const UNSURE_TIME = 30 * 60_000;

export type ReviewDeps = {
  github: GateGitHub & Pick<GitHub, "token" | "merge" | "comment" | "workflowRuns" | "jobs" | "jobLog" | "rerunFailedJobs" | "comments">;
  /** `REPO_APPROVERS`. */
  approvers: { id: number }[];
  ships: Ships;
  /** The rest is for tests. */
  ciTime?: number;
  unsureTime?: number;
  poll?: number;
};

const FINE = ["success", "skipped", "neutral"];
const failed = (it: { status: string; conclusion: string | null }) => it.status === "completed" && !FINE.includes(it.conclusion ?? "");

export function openReview(o: Parameters<typeof openChange>[0]): Change {
  const { job, task, dir, tasky, redactor, deps, clean, log } = o;
  const name = repoName(job.config.repo!.url) ?? "";
  const review = deps?.review as ReviewDeps;
  const github = review?.github;
  const { time = TIME, again } = deps ?? {};
  const { ciTime = CI_TIME, poll = POLL, unsureTime = UNSURE_TIME } = review ?? {};

  /** The task's change as Tasky knows it. */
  const known = { ...task.repo! };
  const { number: saved, n } = known;
  const number = saved!;
  const branch = `tasky/${job.taskId}-${n}`;
  let ready = known.ready;
  let repo: Repo;
  let who: Who;
  /** Claude's last answer, and the commit it is about. */
  let said: Completed | undefined;
  let reviewed = "";
  /** The head of the last round, and whether something moved that the head doesn't show. */
  let last: string | undefined;
  let moved = false;
  let moves = 0;
  /** What GitHub said when it last refused the merge. */
  let refused = "";
  /** For how long, without a break, ship.json gave no answer: it can't be read, or this run's change can't be put in it. */
  let unsure = 0;

  const tries = <T>(signal: AbortSignal, go: () => Promise<T>, ms = time) => keepTrying(go, { signal, time: ms, again });
  const block = (reason: string) => blocked(clean(reason), said);
  const change = (cause: "review" | "ci" | "conflict", summary: string, feedback: string): Outcome => ({ outcome: "changes", number, cause, summary: clean(summary), feedback: feedback.slice(0, FEEDBACK_MAX) });
  const merged = (): Outcome => said ?? { outcome: "completed", summary: `Pull request #${number} was merged.`, files: [] };

  type State<R> = R extends RepoReport ? Omit<R, "taskId" | "runId" | "number"> : never;
  async function report(state: State<RepoReport>, signal: AbortSignal, ms = time): Promise<RepoReply> {
    const limit = limited(ms, signal);
    try {
      return await tasky.report({ taskId: job.taskId, runId: job.id, number, ...state } as RepoReport, limit.signal);
    } finally {
      limit.end();
    }
  }
  /** Tasky knows that this commit is ready. */
  async function reportReady(commit: string, signal: AbortSignal): Promise<void> {
    await report({ state: "open", url: `https://github.com/${name}/pull/${number}`, n, commit, ready: commit }, signal);
    Object.assign(known, { state: "open", commit, ready: commit });
  }

  const fetch = async () => repo.fetch(await github.token(name));
  const isTheOne = async (pull: Pull) => pull.head.ref === branch && (await isOurs(github, name, pull));

  /** The pull request, and GitHub's branches as they are. Right after a push one of the two can lag behind. */
  const look = (signal: AbortSignal) =>
    tries(signal, async () => {
      const pull = await github.pull(name, number);
      if (pull.state !== "open" || !(await isTheOne(pull))) return pull;
      await fetch();
      if ((await repo.rev(`refs/remotes/origin/${branch}`)) !== pull.head.sha) throw new GitHubError(0, true, "GitHub names two heads for the branch");
      return pull;
    });

  /** The change on its way. If that can't be read there may be one, so nothing merges until it can. */
  function onItsWay(): Ship | "unknown" | null {
    try {
      return review.ships.any();
    } catch {
      return "unknown";
    }
  }
  /** Waits without an answer from ship.json. Gives the end of the run once that took too long. */
  async function waitUnsure(ms: number, signal: AbortSignal, why = ""): Promise<Outcome | null> {
    if (!unsure) log(`run ${job.id}: its change can't be merged yet, because ship.json gives no answer${why && ` (${why})`}`);
    await sleep(ms, signal);
    signal.throwIfAborted();
    unsure += ms;
    return unsure < unsureTime ? null : block("The runner can't tell whether another change is on its way, so nothing was merged. See the runner's log about ship.json, then move the task back to In Review.");
  }
  /** Rule 7: waits until no change is on its way. `own`: one of them was this run's own. */
  async function clearWay(signal: AbortSignal): Promise<{ own: boolean } | Outcome> {
    let own = false;
    let blind = false;
    for (;;) {
      const ship = onItsWay();
      if (ship === "unknown") {
        blind = true;
        const end = await waitUnsure(poll, signal);
        if (end) return end;
        continue;
      }
      // It can be read again, or it is another change that keeps this one out. Null alone doesn't say that `begin` will work.
      if (blind || ship) unsure = 0;
      if (!ship) return { own };
      blind = false;
      own ||= ship.runId === job.id;
      await sleep(poll, signal);
      signal.throwIfAborted();
    }
  }

  /** The end of each failed job's log. It is what a program printed: data for the next code run. */
  async function ciFeedback(runs: WorkflowRun[], signal: AbortSignal): Promise<Outcome> {
    const jobs = (await Promise.all(runs.map((run) => github.jobs(name, run.id)))).flat().filter(failed);
    const room = Math.floor((FEEDBACK_MAX - 500) / Math.max(jobs.length, 1));
    const parts: string[] = [];
    for (const { id, name: title } of jobs) {
      const raw = await tries(signal, () => github.jobLog(name, id), Math.min(time, LOG_TIME)).catch(() => "(The log could not be read.)");
      signal.throwIfAborted();
      // Colours and times first: they could split a secret. Secrets before the cut, which could halve one.
      const text = clean(raw.replace(/\u001b\[[\d;]*[A-Za-z]/g, "").replace(/^\ufeff?\d{4}-\d\d-\d\dT[\d:.]+Z /gm, ""));
      const head = `\nThe end of the log of "${clean(title).slice(0, 200)}":\n`;
      parts.push(head + text.slice(-Math.max(room - head.length, 1)));
    }
    return change("ci", `CI failed: ${jobs.map((job) => job.name).join(", ") || runs.map((run) => run.name).join(", ")}.`, `CI failed twice on this change.\n${parts.join("\n")}`);
  }

  /** Runs what failed again once per commit: GitHub counts the tries, also over a restart. */
  async function waitForCi(head: string, signal: AbortSignal): Promise<"green" | "moved" | "late" | Outcome> {
    const until = performance.now() + ciTime;
    const asked = new Set<number>();
    const refused = new Set<number>();
    const now = async () => {
      const pull = await github.pull(name, number);
      if (pull.state !== "open" || pull.head.sha !== head) return "moved";
      const checks = checksOf(await github.checkRuns(name, head));
      if (checks === "green") return "green";
      if (checks === "waiting") return null;
      const runs = (await github.workflowRuns(name, { head_sha: head })).filter((run) => run.event === "pull_request");
      // Only a run that is over can go again. Without a failed one the lists don't agree yet.
      if (runs.some((run) => run.status !== "completed")) return null;
      const bad = runs.filter(failed);
      const first = bad.filter((run) => run.run_attempt < 2 && !refused.has(run.id));
      if (!first.length) return bad.length ? ciFeedback(bad, signal) : null;
      for (const { id } of first) {
        if (asked.has(id)) continue;
        try {
          await github.rerunFailedJobs(name, id);
          asked.add(id);
        } catch (error) {
          // Without a clear answer the next look shows whether it runs.
          if (!(error instanceof GitHubError) || error.passing) throw error;
          refused.add(id);
        }
      }
      return null;
    };
    for (;;) {
      const left = until - performance.now();
      if (left <= 0) return "late";
      const found = await tries(signal, now, left);
      if (found) return found;
      await sleep(Math.min(poll, left), signal);
      signal.throwIfAborted();
    }
  }

  /** The change waits for a person. They are asked on GitHub once per change. */
  async function askForReview(head: string, risks: RiskReason[], signal: AbortSignal): Promise<Outcome> {
    await report({ state: "waiting", commit: head, reasons: risks.slice(0, 100) }, signal);
    const database = risks.some(isDatabase) ? " It changes the database, and that can't be undone automatically." : "";
    const text = `This change needs an approving review before it is merged. It goes to the live site.${database}`;
    try {
      // By this the runner knows its own comment again. Before the list: GitHub's limit cuts the end.
      const mark = `Change \`${(await repo.changeHash(head).catch(() => head)).slice(0, 12)}\`.`;
      const bot = await github.botLogin();
      if (!(await github.comments(name, number)).some((c) => c.user?.login === bot && c.body.includes(mark))) {
        const list = risks.slice(0, 100).map(({ file, reason }) => `- ${file ? `\`${file.replace(/[`\s]+/g, " ")}\`: ` : ""}${reason}`);
        await github.comment(name, number, clean(`${text} Approve it, or request changes, with a review. ${mark}\n\n${list.join("\n")}`), { approvers: true });
      }
    } catch (error) {
      log(`the approvers were not asked on GitHub (${(error as Error | null)?.name ?? "Error"})`);
    }
    return block(text);
  }

  /**
   * Rules 7 and 8, then the merge. Null: start again. After `begin` every way
   * out gives the file away: `drop` only where certainly nothing was merged and
   * Tasky knows it, else the loop finds out.
   */
  async function ship(head: string, pull: Pull, signal: AbortSignal): Promise<Outcome | null> {
    const { ships } = review;
    const mine: Ship = { taskId: job.taskId, runId: job.id, attempt: job.attempt, url: pull.html_url, number, n, branch, commit: head };
    if (onItsWay()) return null;
    signal.throwIfAborted();
    try {
      await ships.begin(mine);
      unsure = 0;
    } catch (error) {
      // Another run was quicker, another runner has the lock, or the file can't be written. Not now, then.
      const { code, message } = error as NodeJS.ErrnoException;
      return waitUnsure(4 * poll, signal, code ?? message);
    }

    let done = false;
    const drop = async () => {
      await ships.drop(mine);
      done = true;
    };
    try {
      const reply = await report({ state: "merging", commit: head }, signal, Math.min(time, ASK_TIME));
      if (reply.answer !== "go") {
        await drop();
        if (reply.answer === "taken") return block("The task has a newer pull request, so this one was not merged.");
        return reply.when === "later" ? stoppedOutcome("paused") : block(reply.reason);
      }

      // From here on a cancel comes too late.
      let refusal: GitHubError | undefined;
      try {
        const { merged: yes } = await github.merge(name, number, { sha: head, title: `${pull.title.slice(0, 180)} (#${number})`, message: pull.body ?? "" });
        if (yes) return merged();
      } catch (error) {
        if (error instanceof GitHubError && !error.passing) refusal = error;
      }
      if (!refusal) {
        // Maybe merged. Nobody asks a second time: the loop follows it, or reports it open again for this run.
        const now = await github.pull(name, number).catch(() => null);
        return now?.merged ? merged() : stoppedOutcome("paused");
      }
      await reportReady(head, signal);
      await drop();
      if (![405, 409].includes(refusal.status)) return block(`GitHub refused the merge. ${refusal.message}`);
      refused = refusal.message;
      log(`run ${job.id}: GitHub refused the merge (${refusal.status})`);
      await sleep(poll, signal);
      moved = true;
      return null;
    } catch (error) {
      if (signal.aborted) throw error;
      log(`its merge has no clear answer (${error instanceof TaskyError ? error.message : ((error as Error | null)?.name ?? "Error")})`);
      return error instanceof TaskyError ? block("Tasky did not take what the runner said about the merge.") : stoppedOutcome("paused");
    } finally {
      if (!done) ships.handOver(mine);
    }
  }

  /** Steps 1 to 5, as far as they go without Claude. */
  async function proceed(signal: AbortSignal): Promise<Begun | Outcome> {
    for (;;) {
      const way = await clearWay(signal);
      if ("outcome" in way) return way;
      const pull = await look(signal);
      if (pull.merged_at) return way.own ? merged() : block("A person merged the pull request on GitHub.");
      if (pull.state !== "open") {
        await report({ state: "none", reason: "The pull request was closed on GitHub." }, signal);
        return block("The pull request was closed on GitHub.");
      }
      if (!(await tries(signal, () => isTheOne(pull)))) return block("The task's pull request isn't one that the runner opened, so it is not merged.");

      const there = pull.head.sha;
      const { head, conflicts } = await repo.mergeMain(branch, who);
      if (conflicts.length) return change("conflict", "The change conflicts with main.", clean(`main can't be merged in, because these files conflict: ${conflicts.join(", ")}`));
      if (moved || (last && head !== last)) moves++;
      [last, moved] = [head, false];
      if (moves > MAX_MOVES) {
        const again = "Move the task back to In Review to try again.";
        if (refused) return block(`The change could not be merged in ${moves} tries: GitHub refused the merge, or main or the branch moved. GitHub's last answer: ${refused} If a setting of the repository stops the merge, change that first. ${again}`);
        return block(`main or the branch moved more than ${MAX_MOVES} times while the change was reviewed. ${again}`);
      }

      if (await isEmpty(repo, head)) return block(EMPTY);

      if (head !== there) {
        const bad = await unfit(repo, branch, redactor);
        if (bad) {
          await repo.undo(branch, there);
          return block(`Nothing was pushed. ${bad.reason}`);
        }
        try {
          await tries(signal, async () => repo.push(branch, await github.token(name)));
        } catch (error) {
          if (!(error instanceof PushRefused)) throw error;
          if (error.newer) {
            // Someone else pushed: that is reviewed with the rest.
            repo.release();
            moved = true;
            continue;
          }
          await repo.undo(branch, there);
          return block(`Nothing was pushed. ${error.message}`);
        }
        await look(signal);
      }

      const ci = await waitForCi(head, signal);
      if (ci === "late") return block(`CI did not finish within ${Math.round(ciTime / 60_000)} minutes.`);
      if (ci === "moved") {
        moved = true;
        continue;
      }
      if (ci !== "green") return ci;

      if (ready !== head) {
        if (!job.config.shell) return block("The review needs the shell, to see the change. Turn it on in the project's workflow.");
        reviewed = head;
        await repo.checkout(head);
        // A session goes on only with the commit it began with: its answer is about that one.
        const mark = `refs/tasky/review/${job.id}`;
        const fresh = (await repo.rev(mark).catch(() => null)) !== head;
        // An earlier session can come back until the new one has an id, so there must be no note then that it knows this commit.
        if (fresh && (job.sessionId || said)) await repo.git("update-ref", "-d", mark);
        else await repo.git("update-ref", mark, head);
        const agents = (await repo.git("cat-file", "blob", `${MAIN}:AGENTS.md`).catch(() => "")).toString();
        return { task, agents, fresh };
      }
      if (known.state !== "open" || known.commit !== head || known.ready !== head) await reportReady(head, signal);

      const verdict = await tries(signal, () => gate({ github, repo, name, number, approvers: review.approvers, branch, ready: head, fetch }));
      if (verdict.is === "refused") return block(verdict.reason);
      if (verdict.is === "risky") return askForReview(head, verdict.risks, signal);
      if (verdict.is === "again") {
        moved = true;
        continue;
      }
      const end = await ship(head, verdict.pull, signal);
      if (end) return end;
    }
  }

  async function judged(signal: AbortSignal, go: () => Promise<Begun | Outcome>): Promise<Begun | Outcome> {
    try {
      return await go();
    } catch (error) {
      if (signal.aborted) throw error;
      return judge(error, "The change could not be reviewed and merged.", o, said);
    }
  }

  return {
    async begin(signal) {
      // Tasky answered the claim, but the list on this server decides.
      if (!deps?.repos.includes(name)) return blocked("This runner may not work on the project's repository. REPO_ALLOWLIST on its server must name it.");
      if (!review) return blocked("This runner can't review a change yet.");
      if (known.state === "merging") return stoppedOutcome("paused");
      if (!saved || (known.state !== "open" && known.state !== "waiting")) return blocked("There is no open pull request to review. Move the task to In Progress to make one.");
      return judged(signal, async () => {
        repo = (deps.open ?? openRepo)({ home: o.home, dir, taskId: job.taskId, repo: name });
        who = await tries(signal, () => botWho(github));
        try {
          // Before the branch or the files change. The next code run is told of it, and starts from the branch.
          await repo.setAside(who);
          repo.release();
        } catch (error) {
          if (error instanceof GitError) return block(`The unfinished files of an earlier run could not be kept, so nothing was done. ${error.message}`);
          throw error;
        }
        return proceed(signal);
      });
    },
    end(result, answer, signal) {
      said = result;
      return judged(signal, async () => {
        // Whatever Claude changed goes: the commit counts, not the files.
        await repo.checkout(reviewed);
        if (answer === "changes") return change("review", result.summary, clean(result.summary));
        if (answer !== "ready") return fail("bad_result", "Claude did not say whether the change is ready.");
        ready = reviewed;
        // At once: a wait can follow, and the run may end in it.
        await reportReady(ready, signal);
        return proceed(signal);
      });
    },
  };
}
