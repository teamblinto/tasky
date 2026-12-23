// A run's part of the task's change (docs/ai-workflow-phase3-plan.md §2 and §4):
// what the runner does in the repository before Claude starts and after it is
// done. Claude only edits files; the commit, the push and the pull request are
// made here. A run can be killed after any step and comes back as the same run,
// so each step first asks what is there.
import path from "node:path";
import { repoName, type RepoReport, type RunJob, type TaskChange, type TaskForRun } from "../../lib/runner.ts";
import { clean, cleanTitle, GitHubError, type GitHub, type Pull } from "./github.ts";
import type { Redactor } from "./redact.ts";
import { GitError, openRepo, PushRefused, type Repo, type Who } from "./repo.ts";
import { fail, stoppedOutcome, type Outcome } from "./result.ts";
import type { ReviewDeps } from "./review.ts";
import { sleep, TaskyError, type Tasky } from "./tasky.ts";
import { limited, writeOutput } from "./workspace.ts";

const MAIN = "refs/remotes/origin/main";
const WORKFLOWS = ".github/workflows/";
const PATCH = "change.patch";
/** How long GitHub, or Tasky for a report, may be out of reach in one step, and the first pause between two tries, in ms. */
const TIME = 10 * 60_000;
const AGAIN = 2_000;
const MAX_AGAIN = 60_000;
/** Of what goes out in one push. More is a mistake, such as packages that git doesn't ignore. */
const MAX_FILES = 2_000;
const MAX_FILE = 10 * 1024 ** 2;

export type RepoDeps = {
  github: Pick<GitHub, "token" | "botLogin" | "pulls" | "createPull" | "updatePull">;
  /** `REPO_ALLOWLIST`: `owner/name` in lower case. */
  repos: string[];
  /** What a review needs besides. Without it no change is reviewed or merged. */
  review?: ReviewDeps;
  /** The rest is for tests. */
  open?: (o: Parameters<typeof openRepo>[0]) => Repo;
  time?: number;
  again?: number;
};

/** What the stages have in common. `begin`: `fresh` if Claude must not go on with an earlier session. `answer`: the title of a code run, or a review's "ready" or "changes". `end` can ask for Claude once more. */
export type Begun = { task: TaskForRun; agents: string; fresh?: boolean };
export type Change = {
  begin: (signal: AbortSignal) => Promise<Begun | Outcome>;
  end: (said: Completed, answer: string, signal: AbortSignal) => Promise<Begun | Outcome>;
};

type Blocked = Extract<Outcome, { outcome: "blocked" }>;
export type Completed = Extract<Outcome, { outcome: "completed" }>;

export const blocked = (reason: string, { summary, files }: Pick<Blocked, "summary" | "files"> = { summary: reason, files: [] }): Blocked => ({ outcome: "blocked", summary, reason, files });

/** Tries `go` again while GitHub is out of reach. What it refuses for good is thrown at once. */
export async function keepTrying<T>(go: () => Promise<T>, { signal, time = TIME, again = AGAIN }: { signal: AbortSignal; time?: number; again?: number }): Promise<T> {
  const until = performance.now() + time;
  for (let wait = again; ; wait = Math.min(2 * wait, MAX_AGAIN)) {
    signal.throwIfAborted();
    try {
      return await go();
    } catch (error) {
      const passing = error instanceof GitHubError ? error.passing : error instanceof GitError && !(error instanceof PushRefused);
      const pause = Math.max(wait, (error as GitHubError).retryAfter ?? 0);
      if (!passing || performance.now() + pause > until) throw error;
      await sleep(pause, signal);
    }
  }
}

/** The end of a run after an error that doesn't come from its signal. */
export function judge(error: unknown, words: string, o: { clean: (text: string) => string; log: (line: string) => void }, said?: Completed): Outcome {
  // Without its line breaks, git's text can't pass for lines of the log.
  o.log(`${words} (${error instanceof GitHubError ? `GitHub ${error.status}` : error instanceof TaskyError ? error.message : error instanceof GitError ? o.clean(error.message).replace(/\s+/g, " ") : ((error as Error | null)?.name ?? "Error")})`);
  if (error instanceof GitHubError && !error.passing) return blocked(`GitHub refused what the runner asked for. ${o.clean(error.message)}`, said);
  if (error instanceof TaskyError) return blocked("Tasky did not take the runner's report about the pull request.", said);
  return fail("network", words, true);
}

/** The App, on the runner's commits. */
export async function botWho(github: Pick<GitHub, "botLogin">): Promise<Who> {
  const name = await github.botLogin();
  return { name, email: `${name}@users.noreply.github.com` };
}

/** Work an earlier run left in the files must outlast their next use. `next`: the branch that goes on with them, if one does. */
export async function setAside(repo: Repo, who: Who, o: { clean: (text: string) => string; log: (line: string) => void }, next?: string): Promise<void> {
  const lost = await repo.setAside(who, next);
  if (lost.length) o.log(o.clean(`git could not keep ${lost.length} unfinished files of an earlier run: ${lost.slice(0, 20).join(", ")}`));
}

/**
 * Why the branch must not be pushed, or null. After a `fetch` and before every
 * `push`: it looks at each commit that GitHub doesn't have, since a later one
 * takes nothing back out of the history. Lines that main has in the same file
 * are public already and are no secrets. `workflows`: only for these files,
 * which GitHub takes from no App without that permission. `conflicts`: the
 * files that had conflict markers.
 */
export async function unfit(repo: Repo, branch: string, redactor: Pick<Redactor, "isIn">, conflicts: string[] = []): Promise<{ reason: string; workflows?: true } | null> {
  const { commits, files } = await repo.unpushed(branch);
  const workflows = new Set<string>();
  const changed = async (head: string) => (await repo.git("diff", "--name-only", "-z", "--no-renames", `${MAIN}...${head}`, "--", `:(icase)${WORKFLOWS}`)).toString().split("\0").filter(Boolean);
  for (const commit of commits) {
    if (await redactor.isIn(await repo.git("show", "--no-patch", "--format=%B", commit))) return { reason: "The commit message holds what looks like a secret." };
    // Of their own: `files` leaves out what was removed.
    const names = await repo.git("diff-tree", "-r", "-c", "-z", "--name-only", "--no-renames", "--no-commit-id", commit, "--", `:(icase)${WORKFLOWS}`);
    for (const name of names.toString().split("\0")) if (name) workflows.add(name);
  }
  if (commits.length) {
    // Taken back in a merge: no commit has it as a change of its own. What a person pushed to the branch may stay.
    const theirs = await changed(`refs/remotes/origin/${branch}`).catch((): string[] => []);
    for (const name of await changed(`refs/heads/${branch}`)) if (!theirs.includes(name)) workflows.add(name);
  }
  if (files.length > MAX_FILES) return { reason: `The change has ${files.length} files, more than the ${MAX_FILES} that may go out at once. Files that are made by a tool belong in .gitignore.` };
  const seen = new Set<string>();
  const own = [path.dirname(repo.files), repo.gitDir];
  for (const { commit, path: name, blob } of files) {
    if (await redactor.isIn(name)) return { reason: "The name of a file holds what looks like a secret." };
    // Main's lines are other ones for another name.
    if (seen.has(`${blob} ${name}`)) continue;
    seen.add(`${blob} ${name}`);
    if (Number(await repo.git("cat-file", "-s", blob)) > MAX_FILE) return { reason: `The file ${name} is larger than 10 MB.` };
    const data = await repo.git("cat-file", "blob", blob);
    const added = await newIn(repo, data, commit, name);
    if (await redactor.isIn(added)) return { reason: `The file ${name} holds what looks like a secret, such as a key or a token.` };
    if (own.some((folder) => added.includes(folder))) return { reason: `The file ${name} holds a path of this server. Use a path in the repository.` };
    if (conflicts.includes(name) && /^<{7} /m.test(data.toString()) && /^>{7} /m.test(data.toString())) return { reason: `The file ${name} still has conflict markers.` };
  }
  if (workflows.size) return { workflows: true, reason: `The change touches ${[...workflows].join(", ")}. Files in ${WORKFLOWS} can only be changed by a person.` };
  return null;
}

const KEY_START = /(?=-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----)/;
const KEY_END = /-----END [A-Z ]{0,30}PRIVATE KEY/;
/** Where the end is missing, this is what tells a line of a key from others. */
const KEY_LINE = /[A-Za-z0-9+/=]{60}/;

/** A key in PEM in `text` that `olds` don't have as it is, whatever stands around its lines, such as quotes. */
function newKey(text: string, olds: string[]): string | undefined {
  // Without its zeros, UTF-16 reads like the rest.
  const [plain, ...before] = [text, ...olds].map((t) => t.replaceAll("\0", ""));
  const known = new Set(before.flatMap((old) => old.split("\n")));
  return plain.split(KEY_START).find((part) => {
    if (part.search(KEY_START)) return false;
    const end = part.search(KEY_END);
    return end < 0 ? part.split("\n").some((line) => KEY_LINE.test(line) && !known.has(line)) : !before.some((old) => old.includes(part.slice(0, end)));
  });
}

/** What `commit` has in the file that no version of main's has: its new lines, and a key whole if any line of it is new. */
async function newIn(repo: Repo, data: Buffer, commit: string, name: string): Promise<Buffer> {
  const base = (await repo.git("merge-base", MAIN, commit).catch(() => "")).toString().trim();
  const olds: string[] = [];
  // Also main as the commit knew it: main may have changed the line since.
  for (const at of [MAIN, base]) if (at) olds.push(await repo.git("cat-file", "blob", `${at}:${name}`).then((old) => old.toString("latin1"), () => ""));
  const text = data.toString("latin1");
  const known = new Set(olds.flatMap((old) => old.split("\n")));
  return Buffer.from([...text.split("\n").filter((line) => !known.has(line)), newKey(text, olds) ?? ""].join("\n"), "latin1");
}

/** The Plan and the code stage; review.ts has the review. `clean`: from `cleaner`. `deps`: undefined without the App's settings. */
export function openChange(o: {
  job: RunJob;
  task: TaskForRun;
  dir: string;
  home?: string;
  tasky: Pick<Tasky, "report">;
  redactor: Pick<Redactor, "isIn">;
  clean: (text: string) => string;
  deps: RepoDeps | undefined;
  log: (line: string) => void;
}) {
  const { job, task, dir, tasky, redactor, deps } = o;
  const { url, step } = job.config.repo!;
  const name = repoName(url) ?? "";
  const github = deps?.github as RepoDeps["github"];
  const { time = TIME, again } = deps ?? {};
  const was = task.repo;

  let repo: Repo;
  let who: Who;
  let branch: string;
  let n = was?.n ?? 0;
  /** The task's pull request that Tasky knows and that is open. */
  let known = was && (was.state === "open" || was.state === "waiting") ? was.number : null;
  let conflicts: string[] = [];

  /** For the public: secrets and paths go before the cleaning cuts, and once more, since it can join two halves. */
  const forPublic = (text: string) => o.clean(clean(o.clean(text)));
  const tries = <T>(signal: AbortSignal, go: () => Promise<T>) => keepTrying(go, { signal, time, again });
  const fetch = (signal: AbortSignal) => tries(signal, async () => repo.fetch(await github.token(name)));
  const ref = (at: string) => repo.rev(at).catch(() => null);

  /** The branch's pull request: the known one, else an open one, else the newest. Never a fork's, whose branch can have the same name. */
  const look = (signal: AbortSignal): Promise<Pull | undefined> => tries(signal, find);
  async function find(): Promise<Pull | undefined> {
    const all = (await github.pulls(name, branch)).filter((p) => p.head.ref === branch && p.head.repo?.full_name.toLowerCase() === name);
    return known ? all.find((p) => p.number === known) : (all.find((p) => p.state === "open") ?? all[0]);
  }

  type State<R> = R extends RepoReport ? Omit<R, "taskId" | "runId"> : never;
  async function report(state: State<RepoReport>, signal: AbortSignal): Promise<void> {
    const limit = limited(time, signal);
    try {
      await tasky.report({ taskId: job.taskId, runId: job.id, ...state } as RepoReport, limit.signal);
    } finally {
      limit.end();
    }
  }
  const reportOpen = (pull: Pull, commit: string, signal: AbortSignal) => report({ state: "open", number: pull.number, url: pull.html_url, n, commit }, signal);
  const reportClosed = (number: number, signal: AbortSignal) => report({ state: "none", number, reason: "The pull request was closed on GitHub." }, signal);

  /** A person merged it: the runner's look at waiting changes goes on with it, once Tasky knows it. */
  async function merged(pull: Pull, signal: AbortSignal, said?: Completed): Promise<Outcome> {
    if (!known) await reportOpen(pull, pull.head.sha, signal);
    return blocked("A person merged the pull request on GitHub, so nothing was added to it.", said);
  }

  /** What an error means for the run. One from a run that ends is thrown. */
  async function judged<T>(signal: AbortSignal, words: string, go: () => Promise<T>, said?: Completed): Promise<T | Outcome> {
    try {
      return await go();
    } catch (error) {
      if (signal.aborted) throw error;
      return judge(error, words, o, said);
    }
  }

  /** Refs of the task's commits that no branch goes on with: replaced by what a person pushed, refused, or set aside. */
  const left = async (...only: string[]) => (await repo.git("for-each-ref", "--format=%(refname)", ...only, `refs/tasky/dropped/tasky/${job.taskId}-*/*`)).toString().split("\n").filter(Boolean);
  const keep = (commit: string) => repo.git("update-ref", `refs/tasky/dropped/${branch}/${commit}`, commit);

  /** For a pull request that is over: the next run has another branch. */
  async function keepLate(commit: string | null, pull: Pull): Promise<void> {
    // GitHub had it, and not only from a push that came too late. With the branch deleted, git can't see that.
    if (commit && commit === (await ref(`refs/tasky/seen/${branch}`)) && commit !== (await ref(`refs/tasky/unreported/${branch}`))) return;
    if (commit && !(await repo.git("merge-base", "--is-ancestor", commit, pull.head.sha).then(() => true, () => false))) await keep(commit);
  }

  /** Puts the branch back. A merge of main alone can't be taken back, and stays. */
  async function takeBack(): Promise<void> {
    await repo.undo(branch).catch((error: unknown) => {
      if (!(error instanceof GitError && error.message.startsWith("Nothing to undo"))) throw error;
    });
  }

  async function begin(signal: AbortSignal): Promise<{ task: TaskForRun; agents: string } | Outcome> {
    // Tasky answered the claim, but the list on this server decides.
    if (!deps?.repos.includes(name)) return blocked("This runner may not work on the project's repository. REPO_ALLOWLIST on its server must name it.");
    if (was?.state === "merging") return stoppedOutcome("paused");

    return judged(signal, "The files of the repository could not be prepared.", async () => {
      repo = (deps.open ?? openRepo)({ home: o.home, dir, taskId: job.taskId, repo: name });
      await fetch(signal);
      who = await tries(signal, () => botWho(github));
      const agents = (await repo.git("cat-file", "blob", `${MAIN}:AGENTS.md`).catch(() => "")).toString();
      if (step !== "code") {
        await setAside(repo, who, o);
        await repo.checkout(MAIN);
        return { task, agents };
      }

      // A pull request that is over gets no more commits: the next one has a branch of its own.
      if (!known) n++;
      for (; ; n++) {
        branch = `tasky/${job.taskId}-${n}`;
        const pull = await look(signal);
        if (pull ? pull.state === "open" : !known) break;
        // A run that was killed after its push may not have told of it.
        if (pull) await keepLate(await ref(`refs/heads/${branch}`), pull);
        if (pull?.merged_at) return merged(pull, signal);
        if (known) await reportClosed(known, signal);
        known = null;
      }
      await setAside(repo, who, o, branch);
      signal.throwIfAborted();
      const prepared = await repo.prepare(branch, who);
      conflicts = prepared.conflicts;
      const lost = prepared.refused ? [] : (await left(`--no-merged=${prepared.head}`)).map((ref) => ref.split("/").pop()!);
      const gone: string[] = [];
      for (const commit of lost) {
        const [subject, , ...names] = (await repo.git("show", "--no-patch", "--format=%B", commit)).toString().trim().split("\n");
        if (subject === "Unfinished work" && names.length) gone.push(names.join(" "));
      }
      const notes = [
        prepared.refused && `Your last changes were not pushed. They are still in the files. Repair this first: ${prepared.refused}`,
        !prepared.refused && prepared.resumed && !job.sessionId && "The files hold changes of an earlier run that aren't committed yet. Go on from them.",
        conflicts.length > 0 && `main was merged in, and these files conflict. Solve each and leave no conflict marker: ${conflicts.join(", ")}`,
        lost.length > 0 && `These commits of earlier runs are no longer in the branch, because someone else pushed to it, or because they were refused or not finished: ${lost.join(", ")}. \`git show\` shows them. Do again what is still needed. Some may hold what was refused, or only a merge of main.`,
        gone.length > 0 && `Git could not keep these unfinished files of an earlier run, so they are gone: ${gone.join(", ")}`,
        was?.feedback,
      ].filter(Boolean);
      const none: TaskChange = { state: "none", n: 0, number: null, url: null, commit: null, ready: null, feedback: "" };
      return { task: { ...task, repo: { ...(was ?? none), feedback: notes.join("\n\n") } }, agents };
    });
  }

  /** `title` as Claude gave it. Throws only when `signal` ends the run. */
  async function end(said: Completed, title: string, signal: AbortSignal): Promise<Outcome> {
    if (step !== "code") return said;
    /** The files stay as they are, and the next code run is told why. */
    const refuse = async (reason: string, files = said.files) => {
      const why = o.clean(reason);
      repo.refused(why);
      return blocked(`Nothing was pushed. ${why}`, { ...said, files });
    };

    return judged(
      signal,
      "The change could not be sent to GitHub.",
      async () => {
        for (const text of [title, said.summary]) {
          if ((await redactor.isIn(text)) || (await redactor.isIn(clean(text)))) return refuse("The title or the summary holds what looks like a secret.");
        }
        const words = { title: cleanTitle(forPublic(title)), body: forPublic(said.summary) };

        signal.throwIfAborted();
        let head: string;
        try {
          head = await repo.commit(words.title, who);
        } catch (error) {
          // It won't pass by itself: a name or a path that git can't take.
          if (error instanceof GitError) return refuse(error.message);
          throw error;
        }
        await fetch(signal);
        const pull = await look(signal);
        if (pull && pull.state !== "open") {
          await keepLate(head, pull);
          if (pull.merged_at) return merged(pull, signal, said);
          if (known) await reportClosed(known, signal);
          return blocked("The pull request was closed on GitHub while Claude worked, so nothing was pushed.", said);
        }

        // Pushed, but maybe not reported: by whichever run. And reported by this one, which may have been killed before its end.
        const [unreported, own] = [`refs/tasky/unreported/${branch}`, `refs/tasky/run/${job.id}`];
        const onGitHub = await ref(`refs/remotes/origin/${branch}`);
        const same = !(await repo.git("diff", "--name-only", "--no-renames", `${MAIN}...${head}`, "--")).length;
        // Taken back is a change too, if the pull request still has the old one.
        if ((same && !pull) || (known && head === onGitHub && head !== (await ref(unreported)) && head !== (await ref(own)))) {
          repo.release();
          return blocked("Claude made no change to the repository.", said);
        }

        const bad = await unfit(repo, branch, redactor, conflicts);
        if (bad) {
          if (bad.workflows) await writeOutput(dir, PATCH, await repo.git("diff", "--binary", "--no-ext-diff", "--no-textconv", `${MAIN}...${head}`, "--"));
          const answer = await refuse(bad.reason, bad.workflows ? [`outputs/${PATCH}`, ...said.files] : said.files);
          await takeBack();
          return bad.workflows ? { ...answer, reason: `${answer.reason} The whole change is in outputs/${PATCH}.` } : answer;
        }
        // Repaired, whatever comes now.
        repo.refused("");

        await repo.git("update-ref", unreported, head);
        try {
          await tries(signal, async () => repo.push(branch, await github.token(name)));
        } catch (error) {
          if (!(error instanceof PushRefused)) throw error;
          if (error.newer) {
            // By the next run the pull request may be over, and this branch with it.
            await keep(head);
            repo.release();
            return blocked("Someone else pushed to the pull request's branch while Claude worked, so nothing was pushed. Move the task back to go on from what is there now.", said);
          }
          const answer = await refuse(error.message);
          await takeBack();
          return answer;
        }
        repo.release();
        // This run was told of them. The commits themselves stay in the git folder.
        for (const dropped of await left()) await repo.git("update-ref", "-d", dropped);

        const opened = await tries(signal, async () => {
          const there = await find();
          if (there) return github.updatePull(name, there.number, words);
          try {
            return await github.createPull(name, { head: branch, ...words });
          } catch (error) {
            // The list was behind: the next look finds it.
            if (error instanceof GitHubError && error.status === 422 && /already exists/i.test(error.message)) throw new GitHubError(422, true, error.message);
            throw error;
          }
        });
        // Merged or closed since the look, and without this push.
        if (opened.merged_at ? opened.head.sha !== head : opened.state !== "open") {
          await keep(head);
          if (!opened.merged_at && known) await reportClosed(known, signal);
          if (opened.merged_at && !known) await reportOpen(opened, opened.head.sha, signal);
          return blocked(`A person ${opened.merged_at ? "merged" : "closed"} the pull request on GitHub, without what was pushed last. The next run is told of it.`, said);
        }
        await reportOpen(opened, head, signal);
        await repo.git("update-ref", own, head);
        await repo.git("update-ref", "-d", unreported);
        if (same) return blocked("Nothing in the change differs from main any more. The pull request is empty.", said);
        return said;
      },
      said,
    );
  }

  return { begin, end };
}
