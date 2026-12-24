// The rehearsal of docs/ai-workflow-phase3-plan.md (P3-14): the finished runner, with
// the real GitHub, in a throwaway repository made by rehearsal-repo.sh. Tasky and Claude
// are stand-ins. As a user with systemd, in runner/:
//
//   REHEARSAL_REPO=<owner>/tasky-rehearsal REHEARSAL_APP_ID=<id> REHEARSAL_KEY_FILE=<path> \
//   REHEARSAL_APPROVER=<login>:<id> node scripts/check-ship.ts            all items
//                                   node scripts/check-ship.ts lease risky   only these
//
// It writes to no repository of another name, nor to one without the file REHEARSAL that
// names it. It reads nothing of the runner that is in service: not its folder, its spool
// or its settings.
//
// A line says PASS, FAIL or NOT RUN (nothing is proven: run that item again). Lines with
// DO NOW are for a person, who has 15 minutes for each. Exit 0 if every line says PASS.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createId } from "../../lib/ids.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { approval, mayBypass } from "../src/gate.ts";
import { createGitHub, GitHubError, type Job, type Pull, type Review, type Rule, type WorkflowRun } from "../src/github.ts";
import { launchClaude } from "../src/launch.ts";
import { start } from "../src/main.ts";
import { createRedactor } from "../src/redact.ts";
import { openRepo, PushRefused, type Repo } from "../src/repo.ts";
import { checkSystemd, runtimeDir, stopLeftovers, withoutScope } from "../src/scope.ts";
import { checksOf, REQUIRED_CHECKS } from "../src/ship.ts";
import { sleep } from "../src/tasky.ts";
import { counter, verdict } from "./sandbox-verdict.ts";
import { standIn, turns, type Files, type Task } from "./ship-tasky.ts";

const MINUTE = 60_000;
/** For a person, for GitHub to run a workflow, and for a change that may have to wait for all others. */
const [PERSON, ACTIONS, CHANGE] = [15 * MINUTE, 10 * MINUTE, 90 * MINUTE];
const LOOK = 5_000;
const MAIN = "refs/remotes/origin/main";
const WHO = { name: "rehearsal", email: "rehearsal@example.com" };
/** GitHub has two pages for a review: the new one, and the old one for who switched back. */
const PANEL = "Press Submit review (on GitHub's older page: Review changes), and a panel opens";
const SEED = path.join(import.meta.dirname, "rehearsal");

/** The settings, checked by the runner's own rules. Only from variables of its own: the runner's may be in this environment too. */
export function readSettings(env: NodeJS.ProcessEnv, system?: Parameters<typeof loadConfig>[1]): Config {
  const { REHEARSAL_REPO: repo = "", REHEARSAL_APP_ID: appId, REHEARSAL_KEY_FILE: keyFile, REHEARSAL_APPROVER: approver } = env;
  if (/[^\w./-]/.test(repo) || !/^[a-z0-9-]+\/tasky-rehearsal$/i.test(repo)) throw new Error("REHEARSAL_REPO must be <owner>/tasky-rehearsal: this check writes to no other repository.");
  if (!appId) throw new Error("Set REHEARSAL_APP_ID to the App's id.");
  if (!keyFile) throw new Error("Set REHEARSAL_KEY_FILE to the file with the App's private key.");
  if (!approver || approver.includes(",")) throw new Error("Set REHEARSAL_APPROVER to login:id of the person who presses the buttons.");
  const inService = path.join(system?.home ?? homedir(), "runner") + path.sep;
  let real = path.resolve(keyFile);
  try {
    real = realpathSync(keyFile);
  } catch {}
  if ([real, path.resolve(keyFile)].some((file) => file.startsWith(inService))) throw new Error("REHEARSAL_KEY_FILE must not be in ~/runner, the folder of the runner in service.");
  try {
    return loadConfig(
      {
        ...{ GITHUB_APP_ID: appId, GITHUB_APP_KEY_FILE: keyFile, REPO_ALLOWLIST: repo, REPO_APPROVERS: approver },
        ...{ TASKY_URL: "http://127.0.0.1", RUNNER_TOKEN: `tskr_${randomBytes(32).toString("base64url")}`, MAX_RUNS: "4", RUN_MEMORY_MAX: "500M" },
      },
      system,
    );
  } catch (error) {
    // By the name the person set: the other one belongs to the runner in service.
    const { message } = error as Error;
    throw new Error(message.replace("GITHUB_APP_ID", "REHEARSAL_APP_ID").replace("GITHUB_APP_KEY_FILE", "REHEARSAL_KEY_FILE").replace("REPO_APPROVERS", "REHEARSAL_APPROVER"));
  }
}

/** What was waited for did not come. `person`: nobody did it, so nothing is proven. */
class Late extends Error {
  readonly person: boolean;
  constructor(message: string, person: boolean) {
    super(message);
    this.person = person;
  }
}

export const ITEMS = ["settings", "lease", "workflow", "cancelled", "refusals", "dispatch", "ordinary", "flaky", "reverted", "restarted", "risky", "oldpage", "oldapp", "bypass"] as const;
type Item = (typeof ITEMS)[number];

/** Gives the exit code. `stop` ends it early, and it still cleans up. */
export async function rehearse(o: { config: Config; names: string[]; print: (line: string) => void; stop: AbortSignal }): Promise<number> {
  const { config, stop } = o;
  if (o.names.some((name) => !ITEMS.includes(name as Item))) throw new Error(`Items: ${ITEMS.join(", ")}`);
  const settings = config.github!;
  const name = settings.repos[0];
  const [approver] = settings.approvers;
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-rehearsal-")));
  const slice = `tasky-test-${createId()}.slice`;
  const redactor = createRedactor({ token: config.token, secrets: [settings.keyPem], home });
  const print = (line: string) => o.print(redactor.redact(line).replaceAll(home, "~"));
  /** GitHub is out of reach for a while. */
  const isPassing = (error: unknown) => (error instanceof GitHubError && error.passing) || (error as Error).name === "TimeoutError" || error instanceof TypeError;
  /** Asks again for a minute, so that one bad moment of GitHub is no result. Only for what may be asked twice. */
  const patient =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      for (const end = performance.now() + MINUTE; ; ) {
        try {
          return await call(...args);
        } catch (error) {
          const wait = Math.max(LOOK, (error as GitHubError).retryAfter ?? 0);
          if (!isPassing(error) || performance.now() + wait > end) throw error;
          await sleep(wait, stop);
        }
      }
    };
  const client = createGitHub({ settings, redactor });
  const github: typeof client = {
    ...client,
    ...{ token: patient(client.token), botLogin: patient(client.botLogin), pull: patient(client.pull), pulls: patient(client.pulls), comments: patient(client.comments), reviews: patient(client.reviews), rules: patient(client.rules), ruleset: patient(client.ruleset) },
    ...{ workflowRuns: patient(client.workflowRuns), jobs: patient(client.jobs), checkRuns: patient(client.checkRuns) },
  };
  const lines = counter(print);
  const check = (item: string, good: boolean, detail: string) => lines.line(verdict(!good, good), item, detail);
  const main = turns();
  /** Of every branch made here: `tasky/<id>-…`. */
  const ids: string[] = [];
  const newId = () => {
    ids.push(createId());
    return ids.at(-1)!;
  };

  // ---- GitHub ----

  type Answer = { status: number; json: Record<string, unknown> | null; said: string };
  /** A call that the runner's client doesn't have, as the App and for this repository only. */
  async function askOnce(method: "GET" | "POST" | "PUT" | "DELETE", at: string, body?: unknown): Promise<Answer> {
    const res = await fetch(`https://api.github.com/repos/${name}${at}`, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
      headers: { accept: "application/vnd.github+json", "user-agent": "tasky-runner", "x-github-api-version": "2022-11-28", authorization: `Bearer ${await github.token(name)}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: Answer["json"] = null;
    try {
      json = JSON.parse(text) as Answer["json"];
    } catch {}
    const said = typeof json?.message === "string" ? json.message : "";
    if (method === "GET" && (res.status === 429 || res.status >= 500 || /rate limit/i.test(said))) throw new GitHubError(res.status, true, `GitHub answered ${res.status} to ${at}: ${said}`);
    return { status: res.status, json, said };
  }
  const ask: typeof askOnce = (method, at, body) => (method === "GET" ? patient(askOnce) : askOnce)(method, at, body);

  /** Looks until there is an answer. GitHub may be out of reach for a while. */
  async function until<T>(what: string, ms: number, look: () => T | Promise<T>, person = false): Promise<NonNullable<Exclude<T, false>>> {
    const end = performance.now() + ms;
    for (;;) {
      stop.throwIfAborted();
      let wait = LOOK;
      try {
        const found = await look();
        if (found) return found as NonNullable<Exclude<T, false>>;
      } catch (error) {
        if (!isPassing(error)) throw error;
        wait = Math.max(wait, (error as GitHubError).retryAfter ?? 0);
      }
      if (performance.now() > end) throw new Late(`${what}: not within ${Math.round(ms / MINUTE)} minutes`, person);
      await sleep(wait, stop);
    }
  }
  /** While nothing else moves `main` or follows a deploy. */
  async function alone(item: string, work: () => Promise<void>): Promise<void> {
    await Promise.race([main.hold(item), new Promise<void>((done) => stop.addEventListener("abort", () => done()))]);
    stop.throwIfAborted();
    try {
      await work();
    } finally {
      main.release(item);
    }
  }
  const person = (item: string, words: string) => print(`DO NOW  ${item}: ${words}`);

  const isFile = (run: WorkflowRun, file: string) => run.path.split("@")[0] === `.github/workflows/${file}`;
  const newest = async (by: Parameters<typeof github.workflowRuns>[1], file: string) => (await github.workflowRuns(name, by)).filter((run) => isFile(run, file)).sort((a, b) => b.id - a.id)[0] as WorkflowRun | undefined;
  const isDeploy = (job: Job) => /^Deploy \(/.test(job.name);
  const steps = (job: Job | undefined) => (job ? `"${job.name}": ${job.conclusion ?? job.status}, ${job.steps ? `${job.steps.length} steps` : "no list of steps"}` : "the job isn't listed");
  /** The runner's own question in deployOf (src/ship.ts). */
  const began = (job: Job | undefined) => !!job && job.conclusion !== "skipped" && job.steps?.length !== 0;

  const green = (sha: string) =>
    until("green checks", ACTIONS, async () => {
      const checks = checksOf(await github.checkRuns(name, sha));
      if (checks === "red") throw new Error("CI is red where it should pass");
      return checks === "green";
    });
  /** Until the deploy of this commit of `main` worked. Until then the next change would not be the only new one. */
  const deployed = (sha: string) =>
    until("the deploy of main", ACTIONS, async () => {
      const run = await newest({ head_sha: sha, branch: "main", event: "push" }, "deploy.yml");
      if (run?.status === "completed" && run.conclusion !== "success") throw new Error("The deploy of main did not succeed, though it should. If a rehearsal was cut off before: delete the repository and make it again");
      return run?.status === "completed";
    });

  // ---- Commits without the runner's stages ----

  /** A clone of its own, as the runner makes one for each task. */
  async function clone(id = newId()): Promise<{ repo: Repo; branch: string }> {
    const repo = openRepo({ home, dir: path.join(home, "probes", id), taskId: createId(), repo: name });
    await repo.fetch(await github.token(name));
    return { repo, branch: `tasky/${id}-1` };
  }
  /** A commit on `from` with these files, as the branch's head here. */
  async function commit(repo: Repo, branch: string, from: string, files: Files): Promise<string> {
    await repo.git("read-tree", from);
    for (const [file, text] of Object.entries(files)) {
      const draft = path.join(home, `draft-${createId()}`);
      writeFileSync(draft, text);
      const blob = (await repo.git("hash-object", "-w", "--no-filters", draft)).toString().trim();
      await repo.git("update-index", "--add", "--cacheinfo", `100644,${blob},${file}`);
    }
    const tree = (await repo.git("write-tree")).toString().trim();
    const head = (await repo.git("-c", `user.name=${WHO.name}`, "-c", `user.email=${WHO.email}`, "commit-tree", tree, "-p", await repo.rev(from), "-m", "test: rehearsal")).toString().trim();
    await repo.git("update-ref", `refs/heads/${branch}`, head);
    return head;
  }
  const push = async ({ repo, branch }: { repo: Repo; branch: string }) => repo.push(branch, await github.token(name));
  /** What GitHub says to a push. Null: it took it. */
  const refusal = (at: { repo: Repo; branch: string }) =>
    push(at).then(
      () => null,
      (error: unknown) => {
        if (error instanceof PushRefused) return error;
        throw error;
      },
    );
  /** The file that rehearse.sh reads. `words`: such as "deploy: fail". */
  const caseFile = (id: string, ...words: string[]): Files => ({ [`docs/cases/${id}.md`]: ["# A rehearsed change", ...words, ""].join("\n") });
  /** Risky, and different each time. */
  const packageJson = (words: string): Files => ({ "package.json": `${JSON.stringify({ ...(JSON.parse(readFileSync(path.join(SEED, "package.json"), "utf8")) as object), description: words }, null, 2)}\n` });
  async function pull(title: string, files: Files, id = newId()) {
    const at = await clone(id);
    const head = await commit(at.repo, at.branch, MAIN, files);
    await push(at);
    return { ...at, id, head, pull: await github.createPull(name, { head: at.branch, title: `test: ${title}`, body: "A rehearsal." }) };
  }

  // ---- The runner ----

  const tasky = await standIn(name, main);
  const launch: typeof launchClaude = (options, scope, ...rest) => {
    const fake = [`FAKE_CLAUDE=${JSON.stringify(tasky.steps(scope.split("-")[2]))}`, `FAKE_LOG=${path.join(home, "claude.log")}`, process.execPath, path.join(import.meta.dirname, "../test/fake-claude.mjs")];
    // Never the Claude Code that is installed.
    return launchClaude({ ...options, command: "/usr/bin/env", args: [...fake, ...options.args] }, scope, ...rest);
  };
  let runner: { stop: AbortController; done: Promise<void> } | undefined;
  function startRunner(): void {
    const quit = new AbortController();
    const done = start(
      { ...config, url: tasky.url },
      { stop: quit.signal, log: (line) => print(`        runner: ${line}`), home, slice, readLogin: async () => ({ ok: true, endsAt: null }), deps: { scope: (job) => `tasky-test-${job.id}-${job.attempt}`, launch } },
    );
    done.catch((error: unknown) => print(`        runner: ended (${(error as Error).name})`));
    runner = { stop: quit, done };
  }
  async function stopRunner(): Promise<void> {
    runner?.stop.abort();
    await runner?.done.catch(() => {});
    runner = undefined;
  }
  let restarting = Promise.resolve();
  const restart = () =>
    (restarting = restarting.then(async () => {
      print("        the runner is stopped and started again");
      await stopRunner();
      if (!stop.aborted) startRunner();
    }));

  const add = (title: string, code: (id: string) => Files[]) => {
    const id = newId();
    return tasky.add(id, title, code(id));
  };
  /** Until the change is in one of these states. Throws if it can't get there any more. */
  const reaches = (task: Task, states: string[], ms = CHANGE) =>
    until(`the change to be ${states.join(" or ")}`, ms, () => {
      if (states.includes(task.change.state) && !task.running) return task.change.state;
      const over = !task.next && !task.running && task.change.state !== "merging" && task.change.state !== "waiting";
      if (over) throw new Error(`it ended as ${task.change.state}: ${why(task)}`);
      return null;
    });
  function why(task: Task): string {
    const [end, last] = [task.finishes.at(-1), task.reports.at(-1)];
    return [last && "reason" in last && last.reason, end && ("reason" in end ? end.reason : "message" in end ? end.message : end.outcome)].filter(Boolean).join(" ");
  }
  const asked = (task: Task) => task.reports.filter((report) => report.state === "waiting").length;
  const pullOf = (task: Task) => github.pull(name, task.change.number!);

  /** The pull requests that took this change back, whatever became of them. */
  const reverts = (task: Task) => github.pulls(name, `tasky/${task.id}-1-revert`);

  async function revertCase(item: string, restarts: boolean): Promise<void> {
    const task = add(item, (id) => [caseFile(id, "deploy: fail")]);
    let during = true;
    if (restarts) {
      await until("the merge", CHANGE, async () => {
        if (task.change.state === "open" && !task.next && !task.running) throw new Error(`it was not merged: ${why(task)}`);
        return task.change.state === "merging" && !!(await pullOf(task)).merged_at;
      });
      await restart();
      await until("the pull request of the revert", 2 * ACTIONS, async () => task.change.state !== "merging" || (await reverts(task)).length > 0);
      during = task.change.state === "merging";
      await restart();
    }
    const state = await reaches(task, ["reverted", "stopped", "live"]);
    const all = await reverts(task);
    const { repo } = await clone();
    const gone = await repo.rev(`${MAIN}:docs/cases/${task.id}.md`).then(() => false, () => true);
    const bot = await github.botLogin();
    const told = (await github.comments(name, task.change.number!)).filter((c) => c.user?.login === bot).length;
    const deploy = async (sha: string | null | undefined) => (sha && (await newest({ head_sha: sha, branch: "main", event: "push" }, "deploy.yml"))?.conclusion) || "none";
    const [bad, back] = [await deploy((await pullOf(task)).merge_commit_sha), await deploy(all[0]?.merge_commit_sha)];
    const once = bad === "failure" && back === "success" && all.length === 1 && !!all[0].merged_at && told === 1;
    const good = state === "reverted" && once && gone;
    // Only a good end proves nothing then. A bad one may come from the first restart.
    if (good && !during) return lines.line("NOT RUN", item, "the change had come to its end before the second restart");
    check(item, good, `${state}; its deploy: ${bad}, the deploy that takes it back: ${back}; ${all.length} pull request(s) to take it back, ${told} comment(s) for the approver, its file is ${gone ? "gone from" : "STILL ON"} main. ${state === "reverted" ? "" : why(task)}`);
  }

  // ---- Items ----

  const approvals = async (number: number) => (await github.reviews(name, number)).filter((r) => r.user?.id === approver.id && r.state === "APPROVED");
  /** An approval sent from a page that was opened before the last push, with the code of what the page shows. False: it was sent before that, so it says nothing. */
  async function oldPage(item: Item, open: string, reload: string): Promise<boolean> {
    const it = await pull(item, packageJson(`${item}, first`));
    const at = it.pull.html_url;
    const code = github.code(await it.repo.changeHash(it.head));
    // There too, so that it can be copied on the phone.
    await github.comment(name, it.pull.number, `The code of this change:\n\n\`\`\`\n${code}\n\`\`\``, { approvers: true });
    person(item, `copy the code ${code} (it is in the comment on ${at} too), then ${open} that pull request. ${PANEL}. Put the code in its text and choose Approve, but DON'T SEND it: don't press the button inside the panel. Leave that page as it is. Then write the comment "open" on the same pull request, from another tab or device.`);
    await until("the comment", PERSON, async () => (await github.comments(name, it.pull.number)).some((c) => c.user?.id === approver.id && /^\W*open\b/i.test(c.body)), true);
    const next = await commit(it.repo, it.branch, it.head, packageJson(`${item}, second`));
    await push(it);
    await until("the new commit on GitHub", ACTIONS, async () => (await github.pull(name, it.pull.number)).head.sha === next);
    // Whatever is there by now may have been sent before the push.
    if ((await approvals(it.pull.number)).length) return false;
    person(item, `a new commit is there now. Go back to the page you left open and send the approval now, with the button inside the panel. ${reload}`);
    const review = await until("the approval", PERSON, async () => (await approvals(it.pull.number))[0], true);
    await it.repo.fetch(await github.token(name));
    const { approved, ignored } = await approval({ github, repo: it.repo, name, number: it.pull.number, approvers: [approver] }, next);
    const noted = review.commit_id === it.head ? "the commit the person saw" : review.commit_id === next ? "the NEW commit, which the person did not see" : "another commit";
    const said = `GitHub noted ${noted}, and the approval with the code of the older change ${approved ? "COUNTS" : "doesn't count"} for the new one`;
    // Otherwise something else than its code held it back.
    const proven = review.body.toUpperCase().includes(code) && ignored.some((r) => r.id === review.id);
    if (approved || proven) check(item, !approved, said);
    else lines.line("NOT RUN", item, `${said}, so the code was not put to the test. The text of the review is ${JSON.stringify(review.body.slice(0, 100))}, and it should hold ${code}`);

    const dismissed = await ask("PUT", `/pulls/${it.pull.number}/reviews/${review.id}/dismissals`, { message: "The rehearsal is over.", event: "DISMISS" });
    if (dismissed.status !== 200) {
      lines.line("NOT RUN", `${item}, dismissed`, `GitHub answered ${dismissed.status}: ${dismissed.said}`);
      return true;
    }
    const after = (await github.reviews(name, it.pull.number)).find((r) => r.id === review.id);
    check(`${item}, dismissed`, after?.state === "DISMISSED" && !Number.isNaN(Date.parse(after.submitted_at ?? "")), `the review is ${after?.state ?? "gone"} and ${after?.submitted_at ? "keeps" : "LOSES"} its time`);
    return true;
  }
  async function oldPages(...how: Parameters<typeof oldPage>): Promise<void> {
    const [item] = how;
    for (let tries = 1; !(await oldPage(...how)); tries++) {
      if (tries === 3) return lines.line("NOT RUN", item, "each approval was sent too early, before the new commit was there");
      print(`        ${item}: not run yet. The approval was sent too early, before the new commit was there, so it proves nothing. Once more, with a new pull request:`);
    }
  }

  /** Two pull requests, green and up to date. The second is merged, so the first is behind. For as long as `main` is held. */
  async function behind(item: string) {
    const first = await pull(`${item}, stays behind`, caseFile(createId()));
    const second = await pull(`${item}, moves main`, caseFile(createId()));
    return { first, second };
  }
  const words = { title: "test: rehearsal", message: "" };
  /** The merge as the runner asks for it. If an answer was lost, the pull request says whether it is merged. */
  const merge = patient(async (it: { pull: Pull }, sha: string): Promise<{ merged?: string; status: number; message: string }> => {
    try {
      return { merged: (await github.merge(name, it.pull.number, { sha, ...words })).sha, status: 200, message: "merged" };
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      const now = await github.pull(name, it.pull.number);
      if (now.merged_at) return { merged: now.merge_commit_sha!, status: 200, message: "merged" };
      if (error.passing) throw error;
      return { status: error.status, message: error.message };
    }
  });
  /** src/review.ts starts over after these two only. */
  const isRefusal = ({ status }: { status: number }) => [405, 409].includes(status);
  const refused = (item: string, answer: Awaited<ReturnType<typeof merge>>) => check(item, isRefusal(answer), answer.message);

  /** The same text for the same value, whatever the order: no list in a rule depends on it. */
  function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).sort().join()}]`;
    if (value && typeof value === "object") return `{${Object.entries(value).map(([key, v]) => `${JSON.stringify(key)}:${canonical(v)}`).sort().join()}}`;
    return JSON.stringify(value);
  }
  const rulesNow = async () => canonical(await github.rules(name));

  const cancel = patient(async (run: WorkflowRun) => {
    const { status, said } = await ask("POST", `/actions/runs/${run.id}/cancel`);
    const words = `the run could not be cancelled: GitHub answered ${status} ${said}`;
    // 409: it is over. Then its conclusion says how.
    if (status !== 202 && status !== 409) throw new GitHubError(status, status >= 500, words);
  });
  /** GitHub refused a new try. Without the permission it would refuse every one. */
  const noNewTry = (error: Error) => error instanceof GitHubError && !error.passing && !/not accessible/i.test(error.message);

  const items: Record<Item, () => Promise<void>> = {
    async settings() {
      /** One thing that the App reads. */
      async function part(title: string, work: () => Promise<{ good: boolean; said: string }>): Promise<void> {
        try {
          const { good, said } = await until(title, MINUTE, work);
          check(`settings, ${title}`, good, said);
        } catch (error) {
          stop.throwIfAborted();
          lines.line(error instanceof Late ? "NOT RUN" : "FAIL", `settings, ${title}`, `the App could not read it: ${(error as Error).message}`);
        }
      }
      await part("the ruleset as the App reads it", async () => {
        const rules = await github.rules(name);
        const has = (type: string) => rules.some((rule) => rule.type === type);
        const strict = rules.filter((rule) => rule.type === "required_status_checks" && rule.parameters?.strict_required_status_checks_policy === true);
        const checks = strict.flatMap((rule) => (rule.parameters!.required_status_checks ?? []) as { context: string; integration_id?: number }[]);
        const all = REQUIRED_CHECKS.every((context) => checks.some((c) => c.context === context && c.integration_id === 15368));
        const approvalsAsked = rules.filter((rule) => rule.type === "pull_request").map((rule) => rule.parameters?.required_approving_review_count);
        const good = all && approvalsAsked.length > 0 && approvalsAsked.every((n) => n === 0) && has("non_fast_forward") && has("deletion") && !has("merge_queue");
        return { good, said: `rules ${rules.map((rule) => rule.type).join(", ")}; ${checks.length} checks with branches up to date; approvals required: ${approvalsAsked.join(", ")}` };
      });
      await part("the environment as the App reads it", async () => {
        const policy = (await github.environment(name, "test")).deployment_branch_policy;
        const branches = policy?.custom_branch_policies ? await github.environmentBranches(name, "test") : [];
        return { good: branches.length === 1 && branches[0].name === "main" && branches[0].type !== "tag", said: `branches: ${branches.map((b) => `${b.type ?? "no type"} ${b.name}`).join(", ") || "none listed"}` };
      });
      const { value, said } = await until("whether the App may bypass the ruleset", MINUTE, async () => mayBypass(github, name, await github.rules(name))).catch((error: unknown) => {
        stop.throwIfAborted();
        return { value: undefined, said: `the App could not read the rules: ${(error as Error).message}` };
      });
      if (value) check("settings, the App may bypass the ruleset", value === "never", said);
      else lines.line("NOT RUN", "settings, the App may bypass the ruleset", `${said}. Look at the ruleset's bypass list by hand: it must be empty`);
    },

    async lease() {
      const id = newId();
      const [ours, theirs] = [await clone(id), await clone(id)];
      const first = await commit(ours.repo, ours.branch, MAIN, caseFile(id));
      await push(ours);
      await theirs.repo.fetch(await github.token(name));
      await commit(theirs.repo, theirs.branch, first, { "docs/theirs.md": "theirs\n" });
      await push(theirs);
      await commit(ours.repo, ours.branch, first, { "docs/ours.md": "ours\n" });
      const no = await refusal(ours);
      check("lease", no?.newer === true, no ? `someone else's push is seen (${no.message})` : "GitHub TOOK a push over someone else's commit");
    },

    async workflow() {
      const file = ".github/workflows/other.yml";
      const task = add("a workflow file", (id) => [{ ...caseFile(id), [file]: "name: Other\non: workflow_dispatch\njobs: {}\n" }]);
      await until("the end of the code run", CHANGE, () => task.finishes.length > 0 && !task.running && !task.next);
      const end = task.finishes.at(-1)!;
      const pulls = await github.pulls(name, `tasky/${task.id}-1`);
      check("workflow, by the runner", end.outcome === "blocked" && end.reason.includes(file) && end.files.length === 1 && !pulls.length, `${end.outcome}, ${"files" in end ? end.files.length : 0} file(s) attached, ${pulls.length} pull requests. ${why(task)}`);

      const at = await clone();
      await commit(at.repo, at.branch, MAIN, { [file]: "name: Other\non: workflow_dispatch\njobs: {}\n" });
      const no = await refusal(at);
      check("workflow, pushed all the same", no?.newer === false, no?.message ?? "GitHub TOOK it: does the App have the permission Workflows?");

      const old = await clone();
      await commit(old.repo, old.branch, "refs/remotes/origin/before", caseFile(createId()));
      const { conflicts } = await old.repo.mergeMain(old.branch, WHO);
      const ofCi = (at: string) => old.repo.rev(`${at}:.github/workflows/ci.yml`);
      const brought = (await ofCi(`refs/heads/${old.branch}`)) !== (await ofCi("refs/remotes/origin/before"));
      const not = await refusal(old);
      check("workflow, main's own taken in", !conflicts.length && brought && !not, !brought ? "the branch brought no other workflow file, so this proves nothing: make the repository again" : not ? `REFUSED, so each branch that is behind such a change ends in Blocked: ${not.message}` : "GitHub takes a branch that merged a main with other workflow files");
    },

    async cancelled() {
      const it = await pull("a cancelled CI", caseFile(createId(), "ci: hang-once"));
      const run = await until("CI to begin", ACTIONS, async () => {
        const found = await newest({ head_sha: it.head }, "ci.yml");
        return found?.status === "in_progress" && found;
      });
      await cancel(run);
      const over = await until("the end of the cancelled CI", ACTIONS, async () => {
        const found = await newest({ head_sha: it.head }, "ci.yml");
        return found?.status === "completed" && found;
      });
      const jobs = (await github.jobs(name, run.id)).map((job) => steps(job)).join("; ");
      const no = await github.rerunFailedJobs(name, run.id).then(() => null, (error: unknown) => error as Error);
      if (no) return check("cancelled", over.conclusion === "cancelled" && noNewTry(no), `${over.conclusion}; it can't go again, so the runner reports it as red: ${no.message}. Jobs: ${jobs}`);
      // Until GitHub shows the new try, the old one's red checks are the newest.
      const end = await until("the second try of CI", ACTIONS, async () => {
        const found = await newest({ head_sha: it.head }, "ci.yml");
        return found?.status === "completed" && found.run_attempt > 1 && found;
      });
      check("cancelled", over.conclusion === "cancelled" && end.conclusion === "success", `${over.conclusion}, and its failed jobs ran again: ${end.conclusion}. Jobs of the first try: ${jobs}`);
    },

    refusals: () =>
      alone("refusals", async () => {
        const { first, second } = await behind("refusals");
        const head = await commit(first.repo, first.branch, first.head, { "docs/more.md": "more\n" });
        await push(first);
        await until("the new commit on GitHub", ACTIONS, async () => (await github.pull(name, first.pull.number)).head.sha === head);
        refused("refusals, checks not finished", await merge(first, head));
        await Promise.all([green(head), green(second.head)]);
        refused("refusals, the head moved", await merge(first, first.head));
        const moved = await until("GitHub to merge", ACTIONS, async () => {
          const answer = await merge(second, second.head);
          // Right after CI its rules can lag behind.
          return answer.merged ? answer : null;
        });
        refused("refusals, main moved", await merge(first, head));
        await deployed(moved.merged!);
      }),

    dispatch: () =>
      alone("dispatch", async () => {
        const since = new Date(Date.now() - 5_000).toISOString().slice(0, 19);
        const answer = await ask("POST", "/actions/workflows/deploy.yml/dispatches", { ref: "main" });
        if (answer.status >= 300) return lines.line("NOT RUN", "dispatch", `GitHub answered ${answer.status}: ${answer.said}`);
        const find = () => newest({ branch: "main", event: "workflow_dispatch", created: `>=${since}Z` }, "deploy.yml");
        const job = async (id: number) => (await github.jobs(name, id)).find((j) => /^Deploy \(|^deploy$/.test(j.name));
        const run = await until("the dispatched run to begin", ACTIONS, async () => {
          const found = await find();
          return found?.status === "in_progress" && found;
        });
        const early = await job(run.id);
        await cancel(run);
        const over = await until("the end of the dispatched run", ACTIONS, async () => {
          const found = await find();
          return found?.status === "completed" && found;
        });
        const late = await job(run.id);
        // isHere in src/ship.ts: it counts while it runs, unless it has another environment's name.
        check("dispatch, before its deploy begins", !early || !/^Deploy \([^$]/.test(early.name) || /^Deploy \(test\)$/i.test(early.name), steps(early));
        check("dispatch, cancelled before its deploy begins", over.conclusion === "cancelled" && !began(late), `${over.conclusion}; ${steps(late)}${began(late) ? ": the runner would take it for a deploy that BEGAN" : ""}`);
        const no = await github.rerunFailedJobs(name, run.id).then(() => null, (error: unknown) => error as Error);
        if (no) return check("dispatch, run again", noNewTry(no), `refused, so the runner ends such a change as stopped: ${no.message}`);
        const end = await until("the second try", ACTIONS, async () => {
          const found = await find();
          return found?.status === "completed" && found.run_attempt > 1 && found;
        });
        check("dispatch, run again", end.conclusion === "success", `a cancelled run goes again: try ${end.run_attempt}, ${end.conclusion}`);
      }),

    async ordinary() {
      const task = add("an ordinary change", (id) => [{ ...caseFile(id), [`ui/case_${id}.ts`]: `export const id = "${id}";\n` }]);
      const state = await reaches(task, ["live", "reverted", "stopped"]);
      check("ordinary", state === "live" && !asked(task), `${state} without a person. ${state === "live" ? "" : why(task)}`);
      const it = await pullOf(task);
      const [ci, deploy] = [await newest({ head_sha: it.head.sha }, "ci.yml"), await newest({ head_sha: it.merge_commit_sha!, event: "push" }, "deploy.yml")];
      check("ordinary, the App's push and merge start workflows", ci?.event === "pull_request" && deploy?.conclusion === "success", `CI: ${ci?.event ?? "none"}, Deploy: ${deploy?.conclusion ?? "none"}`);
      const bot = await github.botLogin();
      check("ordinary, merged_by", it.merged_by?.login === bot, it.merged_by?.login === bot ? "the App" : "NOT the App: its own merges would count as a person's, and no failed deploy would be taken back");
      const closed = await github.updatePull(name, it.number, { state: "closed" }).then((p) => ({ said: `GitHub answers 200, state ${p.state}, ${p.merged_at ? "merged" : "NOT merged"}`, passing: false }), (error: GitHubError) => ({ said: error.message, passing: error.passing }));
      check("ordinary, closing it once it is merged", !closed.passing && !!(await pullOf(task)).merged_at, closed.said);
    },

    async flaky() {
      const task = add("flaky checks", (id) => [caseFile(id, "ci: fail-once", "deploy-ci: fail-once")]);
      const state = await reaches(task, ["live", "reverted", "stopped"]);
      check("flaky", state === "live" && task.codes === 1, `${state} after ${task.codes} code run(s). ${state === "live" ? "" : why(task)}`);
      const ci = (await github.workflowRuns(name, { branch: `tasky/${task.id}-1` })).filter((run) => isFile(run, "ci.yml"));
      check("flaky, CI", ci.some((run) => run.run_attempt === 2 && run.conclusion === "success"), `tries: ${ci.map((run) => `${run.run_attempt} (${run.conclusion})`).join(", ")}`);
      const run = await newest({ head_sha: (await pullOf(task)).merge_commit_sha!, event: "push" }, "deploy.yml");
      const jobs = run && (((await ask("GET", `/actions/runs/${run.id}/attempts/1/jobs?per_page=100`)).json?.jobs ?? []) as Job[]);
      const first = jobs?.find(isDeploy);
      check("flaky, the deploy that never began", run?.run_attempt === 2 && !!jobs?.length && !began(first), `try ${run?.run_attempt ?? 0} is ${run?.conclusion ?? "none"}; in the first ${steps(first)}`);
    },

    reverted: () => revertCase("reverted", false),
    restarted: () => revertCase("restarted", true),

    async risky() {
      const task = add("a risky change", (id) => ["first", "second"].map((words) => ({ ...caseFile(id), ...packageJson(`${id}, ${words}`) })));
      await reaches(task, ["waiting"]);
      const how = `open the tab Files changed of ${task.change.url}. ${PANEL}.`;
      const saidBy = async (state: Review["state"]) => (await github.reviews(name, task.change.number!)).some((r) => r.user?.id === approver.id && r.state === state);
      const bot = await github.botLogin();
      /** That an approval didn't count, in the runner's words of src/watch.ts. */
      const told = async () => (await github.comments(name, task.change.number!)).some((c) => c.user?.login === bot && c.body.includes("#pullrequestreview-"));
      person("risky", `${how} Write any text in it, choose Request changes, and send it with the button inside the panel.`);
      await until("the review that asks for changes", PERSON, async () => task.codes > 1 || task.next === "review" || (await told()), true);
      if (task.codes === 1 && (await saidBy("APPROVED"))) {
        await reaches(task, ["live", "reverted", "stopped", "waiting"]);
        return lines.line("NOT RUN", "risky", "you approved it, but the first answer has to be Request changes");
      }
      const refusedOnce = task.codes === 2 && (await saidBy("CHANGES_REQUESTED"));
      check("risky, refused once", refusedOnce, refusedOnce ? "the task went back to the code stage by itself" : "it went on WITHOUT being sent back by the person");
      await until("the second question", CHANGE, () => asked(task) > 1 && !task.running && task.change.state === "waiting");
      const refusals = async () => (await github.reviews(name, task.change.number!)).filter((r) => r.user?.id === approver.id && r.state === "CHANGES_REQUESTED").length;
      const before = await refusals();
      const refusedAgain = async () => (task.codes > 2 || task.next === "code") && (await refusals()) > before;
      const holdsCode = async () => {
        const code = github.code(await (await clone()).repo.changeHash((await pullOf(task)).head.sha));
        return (await github.reviews(name, task.change.number!)).some((r) => r.user?.id === approver.id && r.state === "APPROVED" && r.body.toUpperCase().includes(code));
      };
      person("risky", `${how} This time choose Approve and send it WITHOUT the code that the runner's comment asks for.`);
      const answer = await until("the approval without the code", PERSON, async () => (task.change.state !== "waiting" ? "moved" : (await told()) && "told"), true);
      if (answer === "moved") {
        if (await refusedAgain()) return lines.line("NOT RUN", "risky, approved without the code", "you asked for changes again, but the second answer has to be Approve");
        if (await holdsCode()) return lines.line("NOT RUN", "risky, approved without the code", "the approval holds the code, but this one has to be without");
      }
      const held = answer === "told" && task.change.state === "waiting" && !(await pullOf(task)).merged_at;
      check("risky, approved without the code", held, held ? "nothing was merged, and the runner says so on the pull request" : "it went on WITHOUT the code");
      if (!held) return;
      person("risky", `copy the code from the runner's newest comment on ${task.change.url}, then ${how} Put the code in its text, choose Approve, and send it.`);
      await until("the approval", PERSON, () => task.change.state !== "waiting", true);
      // The task went back once more, as it should.
      if (await refusedAgain()) {
        return lines.line("NOT RUN", "risky, approved", "you asked for changes again, but the last answer has to be Approve");
      }
      const state = await reaches(task, ["live", "reverted", "stopped", "waiting"]);
      const approved = await saidBy("APPROVED");
      check("risky, approved", state === "live" && approved, `${state}${approved ? "" : " WITHOUT an approval"}; nobody moved the task. ${state === "live" ? "" : why(task)}`);
    },

    oldpage: () => oldPages("oldpage", "in a browser, open the tab Files changed of", "DON'T load the page again, and don't press Refresh."),
    oldapp: () => oldPages("oldapp", "in GitHub's app on a phone (its buttons may have other names), open the changed files of", "DON'T load it again by pulling down, and don't leave it before."),

    bypass: () =>
      alone("bypass", async () => {
        const { first, second } = await behind("bypass");
        await Promise.all([green(first.head), green(second.head)]);
        const moved = await until("GitHub to merge", ACTIONS, async () => {
          const answer = await merge(second, second.head);
          return answer.merged ? answer : null;
        });
        await deployed(moved.merged!);
        const given: Rule[] = await github.rules(name);
        const rules = canonical(given);
        /** By the ruleset as it was, also when its rules are gone. */
        const allowed = () => mayBypass(github, name, given);
        // Otherwise a merge later on says nothing about the bypass.
        const without = await merge(first, first.head);
        refused("bypass, refused before", without);
        if (!isRefusal(without)) return;
        const command = `runner/scripts/rehearsal-repo.sh`;
        person("bypass", `run: ${command} bypass-on ${name} ${settings.appId}`);
        let value: string | undefined;
        let last: Awaited<ReturnType<typeof merge>> | undefined;
        try {
          last = await until("the bypass list", PERSON, async () => {
            const may = (await allowed()).value;
            const answer = await merge(first, first.head);
            return may === "always" || answer.merged ? answer : null;
          }, true);
          // GitHub's rules can lag behind the list.
          for (const end = performance.now() + MINUTE; !last.merged && performance.now() < end; last = await merge(first, first.head)) await sleep(LOOK, stop);
          const told = await until("whether the App may bypass", MINUTE, allowed);
          value = told.value;
          const same = (await rulesNow()) === rules;
          check("bypass, the rules while the App may bypass", same, same ? "all still there" : "they are NOT the same any more, so a merge says nothing about the bypass");
          if (same) {
            check("bypass, seen by the App", value !== "never", value ? told.said : `${told.said}, so the runner can't refuse such a repository`);
            if (last.merged) check("bypass, a branch that is behind", true, "GitHub MERGED it though main had moved. So the App must be on no bypass list");
            else check("bypass, a branch that is behind", isRefusal(last), `still refused: ${last.message}`);
          }
        } finally {
          person("bypass", `run: ${command} bypass-off ${name}`);
        }
        if (last.merged) await deployed(last.merged);
        if (value === undefined) return lines.line("NOT RUN", "bypass, off again", "GitHub doesn't tell. Look at the ruleset by hand: its bypass list must be empty, and its four rules there");
        await until("the empty bypass list", PERSON, async () => (await allowed()).value === "never", true);
        const back = (await rulesNow()) === rules;
        check("bypass, off again", back, back ? "the App may no longer bypass, and the rules are the same as before" : "the App may no longer bypass, but the rules are NOT the same as before: make the repository again");
      }),
  };

  async function one(item: Item): Promise<void> {
    try {
      await items[item]();
    } catch (error) {
      if (stop.aborted) return lines.line("NOT RUN", item, "stopped");
      const { message } = error as Error;
      lines.line(error instanceof Late && error.person ? "NOT RUN" : "FAIL", item, message);
    }
  }

  /** What was made here: open pull requests, branches, folders and processes. What was merged stays in the history. */
  async function cleanUp(): Promise<void> {
    try {
      const listed = await Promise.all(ids.map((id) => ask("GET", `/git/matching-refs/heads/tasky/${id}-`)));
      for (const branch of listed.flatMap(({ json }) => (json ?? []) as unknown as { ref: string }[]).map(({ ref }) => ref.replace("refs/heads/", ""))) {
        for (const p of await github.pulls(name, branch)) if (p.state === "open") await github.updatePull(name, p.number, { state: "closed" });
        const { status, said } = await ask("DELETE", `/git/refs/heads/${branch}`);
        if (status >= 300) throw new Error(`${branch} is still there: GitHub answered ${status} ${said}`);
      }
    } catch (error) {
      lines.line("FAIL", "clean up", (error as Error).message);
    }
  }

  /** Before anything is written: is it the repository that was made for this? */
  async function isTheOne(): Promise<void> {
    const { status, json } = await ask("GET", "");
    if (status !== 200 || String(json?.full_name).toLowerCase() !== name) throw new Error(`GitHub doesn't know ${name} by this name (${status}). Is the App installed on it?`);
    const { repo } = await clone();
    const marker = await repo.git("cat-file", "blob", `${MAIN}:REHEARSAL`).then((text) => text.toString().trim().toLowerCase(), () => "");
    if (marker !== name) throw new Error(`${name} has no file REHEARSAL that names it, so nothing was done there. rehearsal-repo.sh makes the repository.`);
    await deployed(await repo.rev(MAIN));
  }

  // The runner looks for a login there, and it must not find the real one.
  const before = process.env.HOME;
  process.env.HOME = home;
  let begun = false;
  try {
    mkdirSync(path.join(home, "probes"));
    await isTheOne();
    begun = true;
    startRunner();
    const chosen = ITEMS.filter((item) => !o.names.length || o.names.includes(item));
    print(`Rehearsal in https://github.com/${name}: ${chosen.join(", ")}`);
    await Promise.all(chosen.filter((item) => item !== "bypass").map(one));
    // While it lasts no other item means anything.
    if (chosen.includes("bypass")) await one("bypass");
  } finally {
    await restarting;
    await stopRunner();
    if (begun) await cleanUp();
    await tasky.close();
    try {
      await stopLeftovers(slice);
      // That leaves an empty one.
      execFileSync("systemctl", ["--user", "stop", slice], { env: { ...process.env, XDG_RUNTIME_DIR: runtimeDir() }, stdio: "ignore", timeout: 30_000 });
    } catch {
      lines.line("FAIL", "clean up", `${slice} could not be stopped`);
    }
    process.env.HOME = before;
    rmSync(home, { recursive: true, force: true });
  }
  const { text, code } = lines.end();
  print(text);
  return code;
}

if (import.meta.main) {
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stop.abort());
  try {
    const config = readSettings(process.env);
    await checkSystemd();
    if (withoutScope()) throw new Error("Unset RUNNER_ALLOW_NO_SCOPE: the review needs a scope.");
    process.exit(await rehearse({ config, names: process.argv.slice(2), print: console.log, stop: stop.signal }));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
