// A change from its code run to the live site, with every part of the runner in
// it as main.ts joins them. Only GitHub, Tasky and Claude are stand-ins.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { createId } from "../../lib/ids.ts";
import { finishBody, repoReport, type FinishBody, type RunJob, type TaskForRun } from "../../lib/runner.ts";
import type { Job, WorkflowRun } from "../src/github.ts";
import { launchClaude } from "../src/launch.ts";
import { createRedactor } from "../src/redact.ts";
import { openRepoAt } from "../src/repo.ts";
import { createRuns } from "../src/run.ts";
import { createShips } from "../src/ship.ts";
import { createSpool } from "../src/spool.ts";
import { createTasky } from "../src/tasky.ts";
import { BOB, NAME, SECRET, TASK, world, type World } from "./fake-github.ts";
import { fakeTasky } from "./fake-tasky.ts";

const B1 = `tasky/${TASK}-1`;
const DEPLOY = ".github/workflows/deploy.yml";
const SLICE = `tasky-test-${createId()}.slice`;
// A review has a shell, and a shell needs a scope.
const systemd = (command: string, ...args: string[]) => spawnSync(command, ["--user", ...args], { env: { ...process.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.()}` }, timeout: 10_000 });
const works = systemd("systemd-run", "--scope", "--quiet", `--slice=${SLICE}`, "true").status === 0;
if (process.env.REQUIRE_SYSTEMD && !works) throw new Error("systemd-run --user does not work here");
if (!works) console.log("Skipped: systemd-run --user does not work here. CI runs these tests.");

let w: World;
const cleanups: (() => unknown)[] = [];
beforeEach(() => void (w = world()));
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  w.close();
});
afterAll(() => {
  if (works) systemd("systemctl", "stop", SLICE);
});

/** `deploys`: how the deploy of each merge ends. */
async function runner(deploys: ("success" | "failure")[]) {
  const runs: WorkflowRun[] = [];
  const deploy = (conclusion: string) => {
    const at = new Date().toISOString();
    runs.push({ id: 1000 + runs.length, name: "Deploy", path: DEPLOY, head_sha: w.headOf("main"), head_branch: "main", event: "push", status: "completed", conclusion, run_attempt: 1, created_at: at, run_started_at: at });
  };
  // What main was before is live.
  deploy("success");
  const github: World["github"] = {
    ...w.github,
    merge: async (repo, number, p) => {
      const answer = await w.github.merge(repo, number, p);
      Object.assign(w.pulls[number - 1], { merged_at: new Date().toISOString() });
      deploy(deploys.shift()!);
      return answer;
    },
    workflowRuns: async (repo, by) => (by.branch === "main" ? runs.filter((run) => !by.head_sha || run.head_sha === by.head_sha) : w.github.workflowRuns(repo, by)),
    jobs: async (_, id) => {
      const { conclusion } = runs.find((run) => run.id === id)!;
      return [{ id, name: "Deploy (test)", status: "completed", conclusion, started_at: null, completed_at: null, steps: [{ conclusion }] } satisfies Job];
    },
  };

  const finishes: FinishBody[] = [];
  const server = await fakeTasky(async ({ url, body }) => {
    const json = () => JSON.parse(body.toString()) as unknown;
    if (url.endsWith("/events")) return { json: { cancel: false } };
    if (url.includes("/task")) return { json: { name: "Two", description: "", blockedReason: "", priority: "", due: "", project: "Site", links: [], comments: [], subtasks: [], earlier: [], files: [], repo: w.saved.get(TASK) } satisfies TaskForRun };
    if (url.endsWith("/finish")) return finishes.push(finishBody.parse(json())), { json: { state: "succeeded" } };
    return w.report(repoReport.parse(json())).then((reply) => ({ json: reply }), () => ({ status: 409, json: { error: { code: "bad_state" } } }));
  });
  cleanups.push(server.close);

  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  const redactor = createRedactor({ token: SECRET, home: w.home });
  const tasky = createTasky({ url: server.url, token: SECRET });
  const open = (at: Parameters<typeof openRepoAt>[1]) => openRepoAt(path.join(w.root, "remote.git"), at);
  const dir = path.join(w.home, "runner");
  const ships = createShips({ dir, home: w.home, github, tasky, redactor, isRunning: (id) => all.isRunning(id), log, open, times: { look: 5 } });
  let steps: unknown[] = [];
  const told = path.join(w.root, "claude.log");
  const all = createRuns({
    redactor, log, home: w.home, webDomains: [],
    limits: { memoryMax: "500M", slice: SLICE },
    spool: createSpool({ dir: path.join(dir, "spool"), log }),
    repository: { github, repos: [NAME], open, review: { github, approvers: [BOB], ships, poll: 5 } },
    scope: (job) => `tasky-test-${job.id}-${job.attempt}`,
    // Never the Claude Code that is installed.
    launch: (options, ...rest) => launchClaude({ ...options, command: "/usr/bin/env", args: [`FAKE_CLAUDE=${JSON.stringify(steps)}`, `FAKE_LOG=${told}`, process.execPath, path.join(import.meta.dirname, "fake-claude.mjs"), ...options.args] }, ...rest),
    statfs: () => ({ bavail: 1e15, bsize: 1, files: 5e6, ffree: 1e6 }),
    times: { check: 20, interrupt: 400, exit: 400, gather: 30, silence: 60, pace: 0 },
  });
  const stop = new AbortController();
  const following = ships.follow(stop.signal);
  cleanups.push(() => (stop.abort(), following));

  /** One run, as Tasky gives it. */
  async function run(id: string, step: "code" | "review", claude: unknown[]) {
    steps = claude;
    const job: RunJob = {
      id, lease: "the-lease", attempt: 1, nextSeq: 1, workspaceId: "space12345", projectId: "project123", taskId: TASK, name: "Two", sessionId: null, remoteSessionId: null,
      config: { stage: { id: "stage12345", name: step }, projectInstruction: "", stageInstruction: "", model: "haiku", limits: { turns: 60, minutes: 30, usd: 5 }, approveAfter: false, network: "restricted", shell: step === "review", repo: { url: `https://github.com/${NAME}`, step } },
      used: { turns: 0, seconds: 0, usd: 0 }, next: { kind: "start", text: "" },
    };
    await all.execute(job, tasky, stop.signal).finally(() => ships.over(job));
    return finishes.at(-1)!;
  }
  return {
    run, lines,
    told: () => readFileSync(told, "utf8"),
    /** Until the loop has ended the change. */
    ended: () => vi.waitFor(() => expect([existsSync(path.join(dir, "ship.json")), w.saved.get(TASK)!.state]).toEqual([false, expect.stringMatching(/^(live|reverted|stopped|open)$/)]), 20_000),
  };
}
const CODE = [["say", "Hm"], ["write", "ui/a.ts", "export const a = 2;\nexport const b = 2;\n"], ["done", { title: "feat: two", summary: "Makes it two." }]];
const REVIEW = [["say", "Hm"], ["done", { review: "ready", summary: "It looks right." }]];
const merges = () => w.calls.filter((call) => call.startsWith("merge "));
const states = () => w.reports.map((r) => r.state);

it.runIf(works)("brings a change from the code run to the live site", async () => {
  const r = await runner(["success"]);
  expect(await r.run(createId(), "code", CODE)).toMatchObject({ outcome: "completed" });
  expect(w.pulls).toMatchObject([{ number: 1, title: "feat: two", state: "open", head: { ref: B1 } }]);
  expect(w.saved.get(TASK)).toMatchObject({ state: "open", n: 1, number: 1, commit: w.headOf(B1), ready: null });
  expect(merges()).toEqual([]);

  const head = w.headOf(B1);
  expect(await r.run(createId(), "review", REVIEW)).toMatchObject({ outcome: "completed", summary: "It looks right." });
  await r.ended();
  expect(states()).toEqual(["open", "open", "merging", "live"]);
  expect(w.reports[1]).toMatchObject({ commit: head, ready: head });
  expect(merges()).toEqual(["merge 1"]);
  expect(w.inRemote("show", "main:ui/a.ts")).toBe("export const a = 2;\nexport const b = 2;");
  expect([w.pulls.length, w.comments]).toEqual([1, []]);
}, 60_000);

it.runIf(works)("takes a change back whose deploy fails, and the next code run brings it again", async () => {
  const r = await runner(["failure", "success"]);
  const before = w.inRemote("rev-parse", "main^{tree}");
  await r.run(createId(), "code", CODE);
  const review = createId();
  expect(await r.run(review, "review", REVIEW)).toMatchObject({ outcome: "completed" });
  await r.ended();
  expect(states()).toEqual(["open", "open", "merging", "reverted"]);
  expect(w.reports.at(-1)).toMatchObject({ number: 1, runId: review, reason: expect.stringContaining("#2"), feedback: expect.stringContaining("+export const a = 2;") });
  expect(merges()).toEqual(["merge 1", "merge 2"]);
  expect(w.pulls).toMatchObject([{ number: 1, merged: true }, { number: 2, merged: true, title: "revert: feat: two", head: { ref: `${B1}-revert` } }]);
  expect(w.inRemote("rev-parse", "main^{tree}")).toBe(before);
  expect(w.comments).toEqual([{ approvers: true, text: expect.stringContaining("takes it back now") }]);

  // The branch of a change that is over gets nothing more.
  expect(await r.run(createId(), "code", CODE)).toMatchObject({ outcome: "completed" });
  expect(r.told()).toContain("was merged and taken back, because its deploy failed");
  expect(w.pulls[2]).toMatchObject({ number: 3, state: "open", head: { ref: `tasky/${TASK}-2` } });
  expect(w.saved.get(TASK)).toMatchObject({ state: "open", n: 2, number: 3 });
}, 60_000);
