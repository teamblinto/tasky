// Once a minute: what people did on GitHub to the changes that wait for them or
// have no run, and the pull requests nobody wants any more
// (docs/ai-workflow-phase3-plan.md §2, "Waiting for an approval"). It only
// reports: whether an approval lets a change merge is decided by the gate again.
import { createHash } from "node:crypto";
import path from "node:path";
import { homedir } from "node:os";
import { idFrom } from "../../lib/ids.ts";
import { FEEDBACK_MAX, repoName, type RepoChange, type RepoReport } from "../../lib/runner.ts";
import { approval, isOurs } from "./gate.ts";
import { GitHubError, type GitHub, type Pull } from "./github.ts";
import type { Redactor } from "./redact.ts";
import { openRepo, type Repo } from "./repo.ts";
import type { Ship, Ships } from "./ship.ts";
import { sleep, TaskyError, type Tasky } from "./tasky.ts";
import { limited } from "./workspace.ts";

const EVERY = 60_000;
/** For one report. The next look makes it again. */
const REPORT_TIME = 60_000;

export type WatchDeps = {
  tasky: Pick<Tasky, "changes" | "report">;
  github: Pick<GitHub, "token" | "botLogin" | "pull" | "updatePull" | "reviews" | "reviewComments" | "code" | "comments" | "comment">;
  /** `REPO_ALLOWLIST`, in lower case. */
  repos: string[];
  approvers: { id: number }[];
  ships: Ships;
  redactor: Pick<Redactor, "redact">;
  log: (line: string) => void;
  home?: string;
  /** The rest is for tests. */
  open?: (o: Parameters<typeof openRepo>[0]) => Repo;
  every?: number;
};

const CLOSED = "The pull request was closed on GitHub.";
const nameOf = (error: unknown) => (error instanceof GitHubError ? `GitHub ${error.status}` : error instanceof TaskyError ? error.message : ((error as Error | null)?.name ?? "Error"));

/** Until `stop`. Never rejects. */
export async function watchPulls(o: WatchDeps, stop: AbortSignal): Promise<void> {
  const { tasky, github, repos, approvers, ships, log, home = homedir(), every = EVERY } = o;
  /** The last trouble with each task, so that it is logged once. */
  const trouble = new Map<string, string>();

  type State<R> = R extends RepoReport ? Omit<R, "taskId" | "runId" | "number"> : never;
  async function report({ taskId, runId, number }: RepoChange, state: State<RepoReport>) {
    const limit = limited(REPORT_TIME, stop);
    try {
      return await tasky.report({ taskId, runId, number, ...state } as RepoReport, limit.signal);
    } finally {
      limit.end();
    }
  }

  /** A clone of the watch's own: the tasks' may be in use by a run or by the change on its way. */
  async function cloneOf(name: string): Promise<Repo> {
    const taskId = idFrom(createHash("sha256").update(`watch ${name}`).digest());
    const repo = (o.open ?? openRepo)({ home, dir: path.join(home, "git", "watch"), taskId, repo: name });
    await repo.fetch(await github.token(name));
    return repo;
  }

  /** A person merged it. Its deploy is followed like any other, but never taken back. */
  async function follow(change: RepoChange, pull: Pull): Promise<void> {
    if (ships.any()) return;
    const { taskId, runId, number, url, n } = change;
    const ship: Ship = { taskId, runId, attempt: 0, url, number, n, branch: pull.head.ref, commit: pull.head.sha, byPerson: true };
    await ships.begin(ship);
    let refused = false;
    try {
      refused = (await report(change, { state: "merging", commit: pull.head.sha, byPerson: true })).answer === "no";
    } catch (error) {
      if (!(error instanceof TaskyError)) throw error;
      refused = true;
    } finally {
      // Without an answer Tasky may have saved it.
      if (!refused) ships.handOver(ship);
      else {
        await ships.drop(ship).catch((error: unknown) => {
          ships.handOver(ship);
          throw error;
        });
      }
    }
  }

  /** Says once that an approval didn't count. The link to the review in it is how the runner knows, also after a restart. */
  async function tell(name: string, pull: Pull, review: number, code: string): Promise<void> {
    // With its first words: a comment can also hold the name of a file.
    const link = `[An approval](${pull.html_url}#pullrequestreview-${review})`;
    const bot = await github.botLogin();
    if ((await github.comments(name, pull.number)).some((c) => c.user?.login === bot && c.body.includes(link))) return;
    await github.comment(name, pull.number, `${link} didn't count: its text doesn't hold the code of this change. Look at the change as it is now, then approve it once more, with this code in the text of the review:\n\n\`\`\`\n${code}\n\`\`\``, { approvers: true });
  }

  async function look(change: RepoChange, name: string): Promise<void> {
    const pull = await github.pull(name, change.number);
    if (!(await isOurs(github, name, pull))) return;
    if (pull.merged_at) return follow(change, pull);
    if (pull.state !== "open") return void (await report(change, { state: "none", reason: CLOSED }));
    if (change.state !== "waiting") return;

    const people = new Set(approvers.map((a) => a.id));
    // Without a word of theirs there is nothing to compare, so nothing to fetch.
    if (!(await github.reviews(name, change.number)).some((r) => r.user && people.has(r.user.id) && (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED"))) return;
    const { approved, asked, ignored, code } = await approval({ github, repo: await cloneOf(name), name, number: change.number, approvers }, pull.head.sha);
    if (!approved && !asked.length) {
      for (const { id } of ignored) await tell(name, pull, id, code);
      return;
    }
    let feedback: string | undefined;
    if (asked.length) {
      const ids = new Set(asked.map((r) => r.id));
      const onLines = (await github.reviewComments(name, change.number)).filter((c) => c.pull_request_review_id !== null && ids.has(c.pull_request_review_id));
      const texts = [...asked.map((r) => r.body), ...onLines.map((c) => `${c.path}${c.line ? `:${c.line}` : ""}: ${c.body}`)];
      feedback = o.redactor.redact(`A reviewer asked for changes on GitHub:\n\n${texts.filter((text) => text?.trim()).join("\n\n")}`).slice(0, FEEDBACK_MAX);
    }
    await report(change, { state: "open", url: change.url, n: change.n, commit: pull.head.sha, ...(feedback !== undefined && { feedback }) });
  }

  /** Closes only what our App opened. Whatever else is there, Tasky no longer has to list it. */
  async function close(change: RepoChange, name: string | null): Promise<void> {
    if (name && repos.includes(name)) {
      const pull = await github.pull(name, change.number).catch((error: unknown) => {
        if (error instanceof GitHubError && (error.status === 404 || error.status === 410)) return null;
        throw error;
      });
      if (pull?.state === "open" && (await isOurs(github, name, pull))) await github.updatePull(name, change.number, { state: "closed" });
    }
    await report(change, { state: "none", reason: CLOSED });
  }

  async function each(changes: RepoChange[], go: (change: RepoChange, name: string | null) => Promise<void>): Promise<void> {
    for (const change of changes) {
      if (stop.aborted) return;
      try {
        await go(change, repoName(change.url.replace(/\/pull\/\d+$/, "")));
        trouble.delete(change.taskId);
      } catch (error) {
        const why = nameOf(error);
        if (!stop.aborted && trouble.get(change.taskId) !== why) log(`task ${change.taskId}: its pull request could not be looked at (${why})`);
        trouble.set(change.taskId, why);
      }
    }
  }

  while (!stop.aborted) {
    try {
      const { watch, close: unwanted } = await tasky.changes(stop);
      await each(watch, async (change, name) => {
        if (name && repos.includes(name)) await look(change, name);
      });
      await each(unwanted, close);
      trouble.delete("");
    } catch (error) {
      const why = nameOf(error);
      if (!stop.aborted && trouble.get("") !== why) log(`the waiting changes could not be read (${why})`);
      trouble.set("", why);
    }
    await sleep(every, stop);
  }
}
