// A run from its claim to its finish, with real processes: a stand-in for Claude
// Code, and one for Tasky. All that counts is what Tasky received.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "../../lib/ids.ts";
import { eventsBody, finishBody, type EventsBody, type FinishBody, type RunEvent, type RunJob, type TaskForRun } from "../../lib/runner.ts";
import type { Change } from "../src/change.ts";
import { openRepoAt } from "../src/repo.ts";
import { openReview } from "../src/review.ts";
import { launchClaude } from "../src/launch.ts";
import { createRedactor } from "../src/redact.ts";
import { createRuns, type RunDeps } from "../src/run.ts";
import { stopScope } from "../src/scope.ts";
import { createSpool, type Claim } from "../src/spool.ts";
import { createTasky } from "../src/tasky.ts";
import { BOB, NAME, world } from "./fake-github.ts";
import { fakeTasky, type Answer, type Call } from "./fake-tasky.ts";

const SLICE = `tasky-test-${createId()}.slice`;
const RUNTIME = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid!()}`;
const systemd = (command: string, ...args: string[]) => spawnSync(command, ["--user", ...args], { env: { ...process.env, XDG_RUNTIME_DIR: RUNTIME }, encoding: "utf8", timeout: 10_000 });
const works = systemd("systemd-run", "--scope", "--quiet", `--slice=${SLICE}`, "true").status === 0;
if (process.env.REQUIRE_SYSTEMD && !works) throw new Error("systemd-run --user does not work here");

const TOKEN = `tskr_${"a1".repeat(21)}b`;
const TASK: TaskForRun = { name: "Homepage copy", description: "Write it", blockedReason: "", priority: "", due: "", project: "Site", links: [], comments: [], subtasks: [], earlier: [], files: [] };

let home: string;
const cleanups: (() => unknown)[] = [];
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-run-")));
  if (!works) {
    vi.stubEnv("RUNNER_ALLOW_NO_SCOPE", "1");
    vi.stubEnv("XDG_RUNTIME_DIR", home);
  }
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});
afterAll(() => {
  if (works) systemd("systemctl", "stop", SLICE);
});

const newJob = (more: Partial<RunJob> = {}): RunJob => ({
  id: createId(),
  lease: "the-lease",
  attempt: 1,
  nextSeq: 1,
  workspaceId: "space12345",
  projectId: "project123",
  taskId: "task123456",
  name: "Homepage copy · Plan",
  sessionId: null,
  remoteSessionId: null,
  config: { stage: { id: "stage12345", name: "Plan" }, projectInstruction: "", stageInstruction: "", model: "haiku", limits: { turns: 60, minutes: 30, usd: 5 }, approveAfter: false, network: "restricted", shell: false },
  used: { turns: 0, seconds: 0, usd: 0 },
  next: { kind: "start", text: "" },
  ...more,
});
const limits = (more: object) => ({ config: { ...newJob().config, limits: { turns: 60, minutes: 30, usd: 5, ...more } } });

type Step = [string, ...unknown[]];
type Note = { call?: string; decision?: string; cwd?: string; env?: Record<string, string>; start?: number; args?: string[]; session_id?: string; message?: string; tool?: string; answer?: { content: { text: string }[]; isError?: boolean }; remote?: { name: string; keep_session_on_exit: boolean; reattach_session_id?: string } } | string;
const alive = (pid: number) => {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
};

/** With so many bytes free, and room for files. */
const disk = (free: number, ffree = 1e6) => ({ bavail: free, bsize: 1, files: 5e6, ffree });

/** `answer` may answer a call to Tasky itself. */
async function setup(o: { answer?: (call: Call, what: string) => Answer | Promise<Answer | undefined> | undefined; task?: Partial<TaskForRun>; deps?: Partial<RunDeps>; times?: RunDeps["times"]; launching?: () => void } = {}) {
  type Seen = { run: string; at: number } & ({ what: "events"; body: EventsBody } | { what: "finish"; body: FinishBody; alive: boolean } | { what: "other" });
  const seen: Seen[] = [];
  const logs = new Map<string, string>();
  const notes = (id: string): Note[] => (existsSync(logs.get(id)!) ? readFileSync(logs.get(id)!, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Note) : []);
  const pids = (id: string) => notes(id).flatMap((n) => (typeof n === "object" && n.start ? [n.start] : []));

  const server = await fakeTasky(async (call) => {
    const [, run, what] = /^\/api\/runner\/runs\/([^/]+)\/(\w+)/.exec(call.url)!;
    const at = performance.now();
    if (what === "events") seen.push({ run, at, what, body: eventsBody.parse(JSON.parse(call.body.toString())) });
    else if (what === "finish") seen.push({ run, at, what, body: finishBody.parse(JSON.parse(call.body.toString())), alive: pids(run).some(alive) });
    else seen.push({ run, at, what: "other" });
    const own = await o.answer?.(call, what);
    if (own) return own;
    if (what === "events") return { json: { cancel: false } };
    if (what === "finish") return { json: { state: "succeeded" } };
    if (what === "task") return { json: { ...TASK, ...o.task } };
    return { json: { id: new URL(call.url, "http://x").searchParams.get("id") } };
  });
  cleanups.push(server.close);

  const lines: string[] = [];
  const plays = new Map<string, Step[]>();
  const jobs = new Map<string, RunJob>();
  const spoolDir = path.join(home, "spool");
  /** As when the runner starts: it reads what is in the folder. */
  const newRunner = () => createRuns({
    redactor: createRedactor({ token: TOKEN, home }),
    webDomains: [],
    limits: { memoryMax: "500M", slice: SLICE },
    home,
    spool: createSpool({ dir: spoolDir, log: (line) => lines.push(line) }),
    log: (line) => lines.push(line),
    scope: (job) => `tasky-test-${job.id}-${job.attempt}`,
    launch: (options, scope, ...rest) => {
      o.launching?.();
      const id = scope.split("-")[2];
      const env = [`FAKE_CLAUDE=${JSON.stringify(plays.get(id))}`, `FAKE_LOG=${logs.get(id)}`];
      return launchClaude({ ...options, command: "/usr/bin/env", args: [...env, process.execPath, path.join(import.meta.dirname, "fake-claude.mjs"), ...options.args] }, scope, ...rest);
    },
    // The disk of the computer that runs the tests has no say.
    statfs: () => disk(Infinity),
    ...o.deps,
    times: { check: 20, interrupt: 400, exit: 400, stopAgain: 20, stopFor: 200, memoryAgain: 10, gather: 30, silence: 60, pace: 0, ...o.times },
  });
  let runs = newRunner();
  const tasky = createTasky({ url: server.url, token: TOKEN });

  function start(steps: Step[], job = newJob()) {
    logs.set(job.id, path.join(home, `${job.id}.log`));
    plays.set(job.id, steps);
    jobs.set(job.id, job);
    const stop = new AbortController();
    cleanups.push(() => stopScope(`tasky-test-${job.id}-${job.attempt}`));
    const mine = () => seen.filter((s) => s.run === job.id);
    return {
      job,
      stop,
      done: runs.execute(job, tasky, stop.signal),
      notes: () => notes(job.id),
      pids: () => pids(job.id),
      seen: mine,
      calls: () => mine().flatMap((s) => (s.what === "events" ? [s.body] : [])),
      events: (): RunEvent[] => mine().flatMap((s) => (s.what === "events" ? s.body.events : [])),
      finishes: () => mine().flatMap((s) => (s.what === "finish" ? [s] : [])),
      /** Claude has begun. */
      begun: () => vi.waitFor(() => expect(notes(job.id).some((n) => typeof n === "object" && n.message)).toBe(true), 10_000),
    };
  }
  /** Runs it and gives its one finish. */
  async function run(steps: Step[], job?: RunJob) {
    const r = start(steps, job);
    await r.done;
    expect(r.finishes().length).toBe(1);
    const [{ body, alive: left }] = r.finishes();
    // Tasky may start the next stage from here on.
    expect(left).toBe(false);
    expect(r.seen().at(-1)!.what).toBe("finish");
    expect(r.events().map((e) => e.seq)).toEqual(r.events().map((_, n) => r.job.nextSeq + n));
    return { ...r, body };
  }
  /** Another runner takes over, and sends what the one before left. */
  function restart() {
    runs = newRunner();
    const stop = new AbortController();
    return { stop, done: runs.recover(tasky, stop.signal), runs };
  }
  /** What waits for Tasky, as it is on disk. */
  const files = () => (existsSync(spoolDir) ? readdirSync(spoolDir) : []);
  return { start, run, restart, files, spoolDir, isRunning: (id: string) => runs.isRunning(id), unheard: () => runs.unheard(), lines, server };
}

const HANG: Step[] = [["say", "Working"], ["hang"]];
const cancel = { answer: (_: Call, what: string) => (what === "events" ? { json: { cancel: true } } : undefined) };

describe("a run that Claude ends", () => {
  it("is carried out from the folder to the finish", async () => {
    const t = await setup();
    const r = await t.run([
      ["think", "Hm."],
      ["say", `I write ${home}/projects/project123/tasks/task123456/outputs/plan.md`],
      ["write", "outputs/plan.md", "# Plan"],
      ["tasky", "save_output", { path: "outputs/plan.md" }],
      ["use", "t1", "Read", { file_path: "notes.md" }],
      ["answer", "t1", true],
      ["done", { summary: `Done, with ${TOKEN}.`, files: ["outputs/plan.md"] }],
    ]);
    const [file] = r.events().flatMap((e) => (e.kind === "file" ? [e.payload] : []));
    expect(file).toEqual({ name: "plan.md", fileId: expect.stringMatching(/^[a-z0-9]{10}$/) });
    expect(r.body).toMatchObject({ outcome: "completed", files: [file.fileId], used: { turns: 4 }, usage: { usd: 0.5, input: 10, output: 20, cacheRead: 30, cacheWrite: 40 } });
    expect((r.body as { summary: string }).summary).toMatch(/^Done, with \[.*\]\.$/);
    expect(r.body.sessionId).toBe(r.body.usage!.sessionId);
    expect(r.events().map((e) => (e.kind === "tool" ? [e.payload.label, e.payload.state] : e.kind === "file" ? "file" : (e.payload as { text: string }).text))).toEqual([
      "Hm.",
      "I write outputs/plan.md",
      ["Save outputs/plan.md", "started"],
      "file",
      ["", "done"],
      ["Read notes.md", "started"],
      ["", "failed"],
    ]);
    expect(t.lines.join()).not.toMatch(/tskr_|Plan|Homepage/);
  });

  it("gives Claude the task, its limits and an environment without the token", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hello"], ["done"]], newJob({ ...limits({ turns: 10, usd: 3 }), used: { turns: 4, seconds: 60, usd: 1 } }));
    const notes = r.notes() as Exclude<Note, string>[];
    expect(notes[0].args!.join(" ")).toMatch(/--max-turns[= ]6 .*--max-budget-usd[= ]2 /);
    expect(JSON.stringify(notes)).not.toContain("tskr_");
    expect(notes[2].message).toContain("Homepage copy");
    expect(r.body.used).toMatchObject({ turns: 5, seconds: expect.toSatisfy((s: number) => s >= 60 && s < 70) });
  });

  it("gives the session with the first call after Claude started, and no event before Claude answered", async () => {
    const t = await setup();
    const r = await t.run([["sleep", 200], ["say", "Hello"], ["done"]]);
    const calls = r.calls();
    const at = calls.findIndex((c) => c.sessionId);
    expect(calls[at]).toMatchObject({ events: [], sessionId: r.body.sessionId });
    expect(calls.slice(at + 1).some((c) => c.events.length)).toBe(true);
  });

  it("tells what it has used while it works, not only at the end", async () => {
    const t = await setup();
    const r = await t.run([["say", "one"], ["sleep", 150], ["say", "two"], ["sleep", 150], ["done"]], newJob({ used: { turns: 4, seconds: 60, usd: 1 } }));
    expect([...new Set(r.calls().flatMap((c) => c.used?.turns ?? []))]).toEqual([5, 6]);
    expect(r.body.used!.turns).toBe(6);
  });

  it("asks its questions", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hm"], ["done", { outcome: "needs_input", summary: "Stuck", questions: ["Which colour?", " "] }]]);
    expect(r.body).toMatchObject({ outcome: "needs_input", summary: "Stuck", questions: ["Which colour?"] });
  });

  it("goes on in its session with the answer", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hm"], ["done"]], newJob({ sessionId: "11111111-1111-4111-8111-111111111111", next: { kind: "answer", text: "Blue" } }));
    const notes = r.notes() as Exclude<Note, string>[];
    expect(notes[0].args!.join(" ")).toMatch(/--resume[= ]11111111/);
    expect(notes[2].message).toBe("Answers to your questions:\n\nBlue");
  });

  it("starts anew once if the session is gone, with the task and the answer", async () => {
    const t = await setup();
    const r = await t.run([["gone"], ["say", "Hm"], ["done"]], newJob({ sessionId: "11111111-1111-4111-8111-111111111111", next: { kind: "answer", text: "Blue" } }));
    const messages = r.notes().flatMap((n) => (typeof n === "object" && n.message ? [n.message] : []));
    expect(messages.length).toBe(2);
    expect(messages[1]).toContain("Homepage copy");
    expect(messages[1]).toContain("Blue");
    expect(r.body.outcome).toBe("completed");
    expect(r.body.sessionId).not.toContain("11111111");
    expect(r.calls().flatMap((c) => c.sessionId ?? [])).toEqual([r.body.sessionId]);
  });

  it("still keeps to its times after it started anew", async () => {
    const t = await setup({ times: { stalled: 300 } });
    const r = await t.run([["gone"], ...HANG], newJob({ sessionId: "11111111-1111-4111-8111-111111111111" }));
    expect(r.body).toMatchObject({ outcome: "failed", code: "stalled" });
  });

  // The session's error is a result too, but not the run's.
  describe.each(["the scope is stopped", "the memory question"])("while a session that is gone is cleaned up, during %s", (when) => {
    const gone = { sessionId: "11111111-1111-4111-8111-111111111111" };
    const hooked = (during: () => Promise<unknown>) => ({
      stopScope: async (name: string) => {
        if (when.startsWith("the scope")) await during();
        await stopScope(name);
      },
      wasKilledForMemory: async () => {
        if (when.startsWith("the memory")) await during();
        return false;
      },
    });

    it.each([
      ["a stop of the runner", "paused", ["paused"]],
      ["a cancel", "cancel", ["canceled"]],
      ["a lost lease", "lost", []],
    ])("%s is heeded", async (_, what, finishes) => {
      let on = false;
      let stopRunner = () => {};
      const t = await setup({
        answer: (_call, call) => (call !== "events" || !on || what === "paused" ? undefined : what === "cancel" ? { json: { cancel: true } } : { status: 409, json: { error: "lease_lost" } }),
        deps: hooked(async () => {
          on = true;
          if (what === "paused") stopRunner();
          await new Promise((done) => setTimeout(done, 300));
        }),
      });
      const r = t.start([["gone"], ["say", "Hm"], ["done"]], newJob(gone));
      stopRunner = () => r.stop.abort();
      await r.done;
      expect(r.finishes().map((f) => f.body.outcome)).toEqual(finishes);
      expect(r.pids().length).toBe(1);
    });
  });

  it("starts no new session when the gone one used up the time", async () => {
    const t = await setup({ times: { check: 60_000 } });
    const r = await t.run([["gone"], ["say", "Hm"], ["done"]], newJob({ sessionId: "11111111-1111-4111-8111-111111111111", used: { turns: 0, seconds: 30 * 60 - 0.01, usd: 0 } }));
    expect(r.body).toMatchObject({ outcome: "failed", code: "time_limit" });
    expect(r.pids().length).toBe(1);
  });

  it("says which files could not be saved", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hm"], ["write", "outputs/a.md", "a"], ["done", { files: ["outputs/a.md", "outputs/b.md"] }]]);
    expect(r.body).toMatchObject({ outcome: "completed", files: [expect.any(String)] });
    expect((r.body as { summary: string }).summary).toContain("could not be saved:\n- b.md: There is no such file");
  });

  const failed = (code: string, retryable = false) => ({ outcome: "failed", code, retryable });
  it.each<[string, Step[], object]>([
    ["its own failure", [["done", { outcome: "failed", summary: "I can't." }]], { ...failed("claude_error"), message: "I can't." }],
    ["the turn limit", [["failed", { subtype: "error_max_turns" }]], failed("turn_limit")],
    ["the cost limit", [["failed", { subtype: "error_max_budget_usd" }]], failed("size_limit")],
    ["no valid result", [["failed", { subtype: "error_max_structured_output_retries" }]], failed("bad_result")],
    ["a success without a result", [["result", {}]], failed("bad_result")],
    ["an overloaded API", [["refused", "overloaded"], ["result", { is_error: true, api_error_status: 529 }]], failed("network", true)],
    ["a lost connection", [["retry", null], ["exit", 1]], failed("network", true)],
    ["a login that is refused", [["refused", "authentication_failed", "Run /login in /home/x"], ["result", { is_error: true, api_error_status: 401, result: "Run /login in /home/x" }]], failed("login", true)],
    ["any other error", [["stderr", "Error in /home/x"], ["failed", { errors: ["Error in /home/x"] }]], failed("claude_error")],
    ["a process that ends without a word", [["stderr", "Error in /home/x"], ["exit", 1]], failed("claude_error", true)],
  ])("reports %s", async (_, steps, body) => {
    const t = await setup();
    const r = await t.run([["say", "Working"], ...steps]);
    expect(r.body).toMatchObject(body);
    expect(JSON.stringify([r.body, r.events()])).not.toContain("/home/x");
  });

  it("tells the meter the usage, and of a refused login", async () => {
    const meter = { event: vi.fn(), read: vi.fn(async () => {}), refused: vi.fn() };
    const t = await setup({ deps: { meter } });
    await t.run([["limit", { status: "allowed", rateLimitType: "five_hour", utilization: 0.5 }], ["sleep", 100], ["done"]]);
    expect(meter.event).toHaveBeenCalledWith(expect.objectContaining({ rateLimitType: "five_hour", utilization: 0.5 }));
    // At the start and at the end.
    expect(meter.read).toHaveBeenCalledTimes(2);
    expect(meter.refused).not.toHaveBeenCalled();
    await t.run([["refused", "authentication_failed"], ["result", { is_error: true, api_error_status: 401 }]]);
    expect(meter.refused).toHaveBeenCalledTimes(1);
  });

  it("does not let the last reading of the usage hold up a stop", async () => {
    let stop = () => {};
    let reads = 0;
    // The second one, at the end, never answers, and the runner is stopped while it waits.
    const read = () => (++reads < 2 ? Promise.resolve() : new Promise<void>(() => stop()));
    const t = await setup({ deps: { meter: { event: () => {}, read, refused: () => {} } } });
    const r = t.start([["say", "Working"], ["sleep", 100], ["done"]]);
    stop = () => r.stop.abort();
    await r.done;
    expect(reads).toBe(2);
    expect(r.finishes()[0].body.outcome).toBe("completed");
  });

  it("reads the usage again while a run goes on", async () => {
    const meter = { event: () => {}, read: vi.fn(async () => {}), refused: () => {} };
    const t = await setup({ deps: { meter }, times: { usage: 50 } });
    await t.run([["say", "Working"], ["sleep", 400], ["done"]]);
    expect(meter.read.mock.calls.length).toBeGreaterThan(3);
  });

  it("waits for a usage limit, and names its end in no text", async () => {
    const resetsAt = Math.round(Date.now() / 1000) + 3600;
    const t = await setup();
    const steps = (at?: number): Step[] => [["say", "Working"], ["limit", { status: "rejected", resetsAt: at }], ["refused", "rate_limit", "resets 3pm"], ["result", { is_error: true, api_error_status: 429, result: "resets 3pm" }]];
    const r = await t.run(steps(resetsAt));
    expect(r.body).toMatchObject({ outcome: "waiting", resumesAt: new Date(resetsAt * 1000).toISOString() });
    expect(JSON.stringify([r.body, r.events()])).not.toContain("3pm");
    for (const past of [undefined, 1000]) {
      const { body } = await t.run(steps(past));
      const wait = Date.parse((body as { resumesAt: string }).resumesAt) - Date.now();
      expect(wait).toBeGreaterThan(14 * 60_000);
      expect(wait).toBeLessThanOrEqual(15 * 60_000);
    }
  });
});

describe("a run in the Claude app", () => {
  type Run = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["run"]>>;
  const remotes = (r: Pick<Run, "calls">) => r.calls().flatMap((c) => c.remote ?? []);
  const asked = (r: Pick<Run, "notes">) => r.notes().flatMap((n) => (typeof n === "object" && n.remote ? [n.remote] : []));
  const link = (id: string) => ({ state: "connected", sessionId: `cse_${id}`, url: `https://claude.ai/code/session_${id}` });
  const texts = (r: Pick<Run, "events">) => r.events().map((e) => [e.kind, (e.payload as { text: string }).text]);

  it("has a link there from its start, and is off at its end", async () => {
    const t = await setup();
    const r = await t.run([["sleep", 200], ["say", "Hello"], ["bridge", "ready"], ["bridge", "connected"], ["sleep", 200], ["done"]]);
    expect(asked(r)).toMatchObject([{ name: "Homepage copy · Plan", keep_session_on_exit: true }]);
    expect(remotes(r)).toEqual([link("1"), { state: "off" }]);
    // Before Claude said anything.
    expect(r.calls().findIndex((c) => c.remote)).toBeLessThan(r.calls().findIndex((c) => c.events.length));
  });

  it("is the same one after a pause or an answer", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hello"], ["sleep", 100], ["done"]], newJob({ sessionId: "11111111-1111-4111-8111-111111111111", remoteSessionId: "cse_7", next: { kind: "answer", text: "Blue" } }));
    expect(asked(r).map((a) => a.reattach_session_id)).toEqual(["cse_7"]);
    expect(remotes(r)[0]).toEqual(link("7"));
  });

  it("shows what a person typed there, but not what Claude was told from here", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hello"], ["human", `Make it blue, ${TOKEN}`], ["say", "Blue"], ["done"]]);
    expect(texts(r)).toEqual([["message", "Hello"], ["human", expect.stringMatching(/^Make it blue, \[/)], ["message", "Blue"]]);
  });

  it.each([["silent"], ["fail"]])("goes on as always when the app gives no connection: %s", async (how) => {
    const t = await setup({ times: { remote: { answer: 50, again: [] } } });
    const r = await t.run([["remote", how], ["say", "Hello"], ["sleep", 200], ["done"]]);
    expect(r.body.outcome).toBe("completed");
    expect(remotes(r)).toEqual([{ state: "unavailable" }, { state: "off" }]);
    expect(t.lines.join()).not.toContain("/home/x");
  });

  it("connects later, also after a drop", async () => {
    const t = await setup({ times: { remote: { answer: 50, again: [50] } } });
    const r = await t.run([["remote", "fail", "ok"], ["say", "Hello"], ["sleep", 250], ["bridge", "connected"], ["bridge", "failed"], ["sleep", 250], ["done"]]);
    expect(remotes(r).map((x) => x.state)).toEqual(["unavailable", "connected", "unavailable", "connected", "off"]);
    expect(asked(r).map((a) => a.reattach_session_id)).toEqual([undefined, undefined, "cse_2"]);
  });

  it("ends for good when a person stops it there, also while Claude was trying again", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hello"], ["retry", null], ["failed", { terminal_reason: "aborted_streaming" }]]);
    expect(r.body).toMatchObject({ outcome: "failed", code: "claude_error", message: "Claude was stopped in the Claude app.", retryable: false });
  });

  it("isn't taken for alive because its connection comes and goes", async () => {
    const t = await setup({ times: { stalled: 300 } });
    const r = await t.run([["say", "Hello"], ...Array.from({ length: 20 }, (): Step[] => [["bridge", "connected"], ["sleep", 100]]).flat(), ["done"]]);
    expect(r.body).toMatchObject({ outcome: "failed", code: "stalled" });
  });
});

describe("a run that the runner ends", () => {
  it("when it takes too long, also with a tool running", async () => {
    const t = await setup();
    const r = await t.run([["say", "Working"], ["use", "t1", "Read", {}], ["hang"]], newJob({ used: { turns: 0, seconds: 30 * 60 - 1, usd: 0 } }));
    expect(r.body).toMatchObject({ outcome: "failed", code: "time_limit", retryable: false });
    expect(r.notes()).toContain("interrupt");
  });

  it.each([
    ["turns", { turns: 60, seconds: 0, usd: 0 }, "turn_limit"],
    ["dollars", { turns: 0, seconds: 0, usd: 5 }, "size_limit"],
    ["minutes", { turns: 0, seconds: 1800, usd: 0 }, "time_limit"],
  ])("before it starts, with no %s left", async (_, used, code) => {
    const t = await setup();
    const r = await t.run([["done"]], newJob({ used }));
    expect(r.body).toMatchObject({ outcome: "failed", code, retryable: false, used: { turns: used.turns, seconds: used.seconds } });
    expect(r.notes()).toEqual([]);
  });

  it("when Claude falls silent, but not while a tool runs", async () => {
    const t = await setup({ times: { stalled: 300 } });
    const r = await t.run([["use", "t1", "Read", {}], ["sleep", 900], ["answer", "t1"], ["hang"]]);
    expect(r.body).toMatchObject({ outcome: "failed", code: "stalled", retryable: true });
    expect(r.events().map((e) => e.kind === "tool" && e.payload.state)).toEqual(["started", "done"]);
  });

  it("when no first message comes", async () => {
    const t = await setup({ times: { start: 700 } });
    const r = await t.run([["silent"]]);
    expect(r.body).toMatchObject({ outcome: "failed", code: "start_failed", retryable: true });
    expect(r.events()).toEqual([]);
  });

  it("when Tasky's tools don't come", async () => {
    const t = await setup({ times: { tools: 300 } });
    const r = await t.run([["noTools"], ...HANG]);
    expect(r.body).toMatchObject({ outcome: "failed", code: "start_failed", retryable: true });
  });

  it("when Claude can't be launched, without asking for an older memory kill", async () => {
    const wasKilledForMemory = vi.fn(async () => true);
    const t = await setup({ deps: { wasKilledForMemory, launch: () => { throw new Error("no systemd in /home/x"); } } });
    const r = await t.run([["done"]]);
    expect(r.body).toMatchObject({ outcome: "failed", code: "start_failed", retryable: true });
    expect(wasKilledForMemory).not.toHaveBeenCalled();
    expect(t.lines.join()).not.toContain("/home/x");
  });

  it("because of its memory, even after a success", async () => {
    const t = await setup({ deps: { wasKilledForMemory: async () => true } });
    expect((await t.run([["say", "Hm"], ["done"]])).body).toMatchObject({ outcome: "failed", code: "memory", retryable: false });
  });

  it("never as completed while systemd doesn't say how it ended", async () => {
    const wasKilledForMemory = vi.fn(async () => Promise.reject(new Error("no answer")));
    const t = await setup({ deps: { wasKilledForMemory } });
    expect((await t.run([["say", "Hm"], ["done"]])).body).toMatchObject({ outcome: "failed", code: "claude_error", retryable: true });
    expect(wasKilledForMemory).toHaveBeenCalledTimes(3);
  });

  it("when its folder can't be prepared", async () => {
    const t = await setup({ answer: (_, what) => (what === "task" ? { status: 400, json: { error: "bad_request" } } : undefined) });
    const r = await t.run([["done"]]);
    expect(r.body).toMatchObject({ outcome: "failed", code: "start_failed", retryable: true });
  });

  it("pauses it when the runner stops, also one that has just come", async () => {
    const t = await setup();
    const r = t.start(HANG);
    await r.begun();
    r.stop.abort();
    await r.done;
    expect(r.finishes().map((f) => [f.body.outcome, f.alive])).toEqual([["paused", false]]);
    expect(r.finishes()[0].body.sessionId).toBeTruthy();

    const late = t.start(HANG);
    late.stop.abort();
    await late.done;
    expect([late.finishes().map((f) => f.body.outcome), late.notes()]).toEqual([["paused"], []]);
  });

  it("delivers a result that is in when the runner stops, or pauses if the files take too long", async () => {
    let slow = false;
    const t = await setup({ times: { saveInStop: 300 }, answer: (_, what) => (slow && what === "files" ? new Promise(() => {}) : undefined) });
    const steps: Step[] = [["say", "Hm"], ["write", "outputs/a.md", "a"], ["done", { files: ["outputs/a.md"] }]];
    for (const outcome of ["completed", "paused"]) {
      const r = t.start(steps);
      await vi.waitFor(() => expect(r.notes()).toContain("stdin closed"), 10_000);
      r.stop.abort();
      await r.done;
      expect(r.finishes().map((f) => f.body.outcome)).toEqual([outcome]);
      slow = true;
    }
  });
});

describe("cancel", () => {
  it("ends Claude and says so once", async () => {
    const t = await setup(cancel);
    const r = await t.run(HANG);
    expect(r.body.outcome).toBe("canceled");
  });

  it("ends a process that ignores the interrupt", async () => {
    let on = false;
    const t = await setup({ answer: (_, what) => (what === "events" ? { json: { cancel: on } } : undefined) });
    const r = t.start([["stubborn"], ...HANG]);
    await r.begun();
    on = true;
    await r.done;
    expect(r.notes()).toContain("interrupt");
    expect(r.finishes().map((f) => [f.body.outcome, f.alive])).toEqual([["canceled", false]]);
    expect(r.pids().some(alive)).toBe(false);
  });

  it("wins over a result, also when it comes with the last events or files", async () => {
    const t = await setup({ answer: (call, what) => (what === "events" ? { json: { cancel: call.body.includes("last words") } } : undefined) });
    expect((await t.run([["say", "last words"], ["done"]])).body.outcome).toBe("canceled");

    let refused = false;
    const files = await setup({
      times: { silence: 60_000 },
      answer: (_, what) => {
        if (what === "files") refused = true;
        return what === "files" ? { status: 409, json: { error: "lease_lost" } } : what === "events" ? { json: { cancel: refused } } : undefined;
      },
    });
    expect((await files.run([["say", "Hm"], ["write", "outputs/a.md", "a"], ["done", { files: ["outputs/a.md"] }]])).body.outcome).toBe("canceled");
  });

  it("reaches a run whose files are still being prepared", async () => {
    const t = await setup({ answer: (call, what) => (what === "task" ? new Promise(() => {}) : cancel.answer(call, what)) });
    const r = await t.run([["done"]]);
    expect([r.body.outcome, r.notes()]).toEqual(["canceled", []]);
  });
});

describe("a lost lease", () => {
  const lost = (_: Call, what: string) => (what === "events" ? { status: 409, json: { error: "lease_lost" } } : undefined);

  it("ends Claude, and nothing more is sent", async () => {
    let on = false;
    const t = await setup({ answer: (call, what) => (on ? lost(call, what) : undefined) });
    const r = t.start([["stubborn"], ...HANG]);
    await r.begun();
    on = true;
    await r.done;
    const calls = r.seen().length;
    await new Promise((done) => setTimeout(done, 200));
    expect([r.finishes(), r.seen().length, r.pids().some(alive)]).toEqual([[], calls, false]);
    expect(t.isRunning(r.job.taskId)).toBe(false);
  });

  it("is noticed by the finish too", async () => {
    const t = await setup({ answer: (_, what) => (what === "finish" ? { status: 409, json: { error: "lease_lost" } } : undefined) });
    const r = t.start([["say", "Hm"], ["done"]]);
    await r.done;
    expect(r.finishes().length).toBe(1);
  });
});

describe("sending", () => {
  it("lets Claude go on while Tasky is away, keeps all of it on disk, and loses nothing", async () => {
    let away = true;
    const t = await setup({ answer: (_, what) => (away && what !== "task" ? { status: 503 } : undefined) });
    const words = Array.from({ length: 600 }, (_, n): Step => ["say", `word ${n}`]);
    const r = t.start([...words, ["done"]]);
    // Claude is done though nothing was taken.
    await vi.waitFor(() => expect(r.notes()).toContain("stdin closed"), 10_000);
    const [file] = t.files();
    await vi.waitFor(() => expect(readFileSync(path.join(t.spoolDir, file), "utf8")).toContain('"finish"'), 10_000);
    away = false;
    await r.done;
    expect(r.finishes().map((f) => f.body.outcome)).toEqual(["completed"]);
    // Whatever Tasky refused came again, in order.
    const got = [...new Map(r.events().map((e) => [e.seq, e])).values()];
    expect(got.map((e) => (e.payload as { text: string }).text)).toEqual(words.map(([, text]) => text));
    expect(r.seen().at(-1)!.what).toBe("finish");
    expect(Math.max(...r.calls().map((c) => c.events.length))).toBe(64);
    expect([r.notes().includes("interrupt"), t.files()]).toEqual([false, []]);
  }, 20_000);

  it("goes on after errors of Tasky, with one finish that it takes", async () => {
    let n = 0;
    const t = await setup({ answer: (_, what) => (what !== "task" && n++ < 2 ? { status: 503 } : undefined) });
    const r = t.start([["say", "Hm"], ["done"]]);
    await r.done;
    expect(r.finishes().map((f) => f.body.outcome)).toEqual(["completed"]);
    expect(new Set(r.events().map((e) => e.seq))).toEqual(new Set([1]));
  });
});

describe("a finish that Tasky doesn't take at once", () => {
  it("keeps its lease meanwhile", async () => {
    let tries = 0;
    const t = await setup({ answer: (_, what) => (what === "finish" && ++tries < 3 ? { status: 503 } : undefined) });
    const r = t.start([["say", "Hm"], ["done"]]);
    await r.done;
    const seen = r.seen();
    const between = seen.slice(seen.findIndex((s) => s.what === "finish"));
    expect(between.filter((s) => s.what === "events").length).toBeGreaterThan(5);
    expect(between.every((s) => s.what !== "events" || !s.body.events.length)).toBe(true);
    expect(r.finishes().length).toBe(3);
    // An empty call that was on its way can still arrive after the finish.
    await new Promise((done) => setTimeout(done, 100));
    const calls = r.seen().length;
    await new Promise((done) => setTimeout(done, 300));
    expect(r.seen().length).toBe(calls);
  });

  /** The first attempt ends with `steps`, but its lease is lost with its finish. Then this runner claims the run again. */
  async function claimedAgain(steps: Step[], next: Partial<RunJob>, lostWith = "finish", was: Partial<RunJob> = {}) {
    const job = newJob(was);
    const refuse = (call: Call, what: string) => call.headers["x-lease-token"] === job.lease && (what === "finish" || (what === lostWith && call.body.includes("last words")));
    let tries = 0;
    // Events are refused at the second try only, a second later: Claude is done by then.
    const t = await setup({ answer: (call, what) => (!refuse(call, what) ? undefined : what === "events" && !tries++ ? { status: 503 } : { status: 409, json: { error: "lease_lost" } }) });
    const first = t.start(steps, job);
    if (lostWith === "finish") await vi.waitFor(() => expect(first.finishes().length).toBe(1), 10_000);
    else await first.done;
    const before = first.seen().length;
    const again = t.start([["say", "Again"], ["done", { summary: "Twice" }]], { ...job, lease: "new-lease", attempt: 2, nextSeq: 1 + first.events().length, ...next });
    await Promise.all([first.done, again.done]);
    const seen = again.seen().slice(before);
    return { finish: seen.flatMap((s) => (s.what === "finish" ? [s.body] : [])), events: seen.flatMap((s) => (s.what === "events" ? s.body.events : [])), said: first.notes().filter((n) => typeof n === "object" && n.message).length };
  }

  it.each<[string, Step[], object]>([
    ["a result", [["say", "Hm"], ["done"]], { outcome: "completed", summary: "All done.", used: { turns: 1 }, usage: { usd: 0.5 }, sessionId: expect.any(String) }],
    ["questions", [["say", "Hm"], ["done", { outcome: "needs_input", questions: ["Which?"] }]], { outcome: "needs_input", questions: ["Which?"] }],
    ["a failure for good", [["say", "Hm"], ["failed", { subtype: "error_max_turns" }]], { outcome: "failed", code: "turn_limit" }],
  ])("is given with the new lease when the run comes back, without doing %s twice", async (_, steps, body) => {
    const r = await claimedAgain(steps, { next: { kind: "resume", text: "" } });
    expect(r.finish).toMatchObject([body]);
    expect([r.events, r.said]).toEqual([[], 1]);
  });

  it("comes after the events that were lost with the lease", async () => {
    const r = await claimedAgain([["say", "Hm"], ["sleep", 200], ["say", "last words"], ["done"]], { nextSeq: 2 }, "events");
    expect(r.events).toEqual([{ seq: 2, kind: "message", payload: { text: "last words" } }]);
    expect(r.finish).toMatchObject([{ outcome: "completed", summary: "All done." }]);
    expect(r.said).toBe(1);
    // Tasky had it after all, only its answer was lost.
    expect((await claimedAgain([["say", "Hm"], ["sleep", 200], ["say", "last words"], ["done"]], { nextSeq: 3 }, "events")).events).toEqual([]);
  });

  it.each<[string, Step[], Partial<RunJob>]>([
    ["it was taken after all, and a person asked for changes", [["say", "Hm"], ["done"]], { attempt: 1, next: { kind: "changes", text: "More" } }],
    ["it only asked for another try", [["say", "Hm"], ["exit", 1]], {}],
    // The first claim after the decision never got here, so this is the second.
    ["a person asked for changes and a claim was lost", [["say", "Hm"], ["done"]], { next: { kind: "changes", text: "Make it blue" } }],
    ["a person answered and a claim was lost", [["say", "Hm"], ["done", { outcome: "needs_input", questions: ["Which?"] }]], { next: { kind: "answer", text: "Blue" } }],
    ["a person asked for the same changes once more", [["say", "Hm"], ["done"]], { next: { kind: "changes", text: "Shorter" } }],
  ])("is dropped when %s", async (_, steps, next) => {
    const r = await claimedAgain(steps, next, "finish", { next: { kind: "changes", text: "Shorter" } });
    expect(r.finish).toMatchObject([{ outcome: "completed", summary: "Twice" }]);
    expect(r.said).toBe(2);
  });
});

describe("an end that Tasky can never take", () => {
  it.each([
    ["the finish", (_: Call, what: string) => what === "finish"],
    ["the last events", (call: Call, what: string) => what === "events" && call.body.includes("last words")],
  ])("is given up after a while with %s, and tried once more by the next attempt", async (what, refuse) => {
    let on = true;
    const t = await setup({ times: { deliver: 1500 }, answer: (call, name) => (on && refuse(call, name) ? { status: 500 } : undefined) });
    const r = t.start([["say", "last words"], ["done"]]);
    await r.done;
    await vi.waitFor(() => expect(t.isRunning(r.job.taskId)).toBe(false));
    const calls = r.seen().length;
    await new Promise((done) => setTimeout(done, 1200));
    // No call that would renew the lease.
    expect(r.seen().length).toBe(calls);

    on = false;
    const again = t.start([["done", { summary: "Twice" }]], { ...r.job, lease: "new-lease", attempt: 2, nextSeq: what === "the finish" ? 2 : 1, next: { kind: "resume", text: "" } });
    await again.done;
    const seen = again.seen().slice(calls);
    expect(seen.flatMap((s) => (s.what === "finish" ? [s.body] : []))).toMatchObject([{ outcome: "completed", summary: "All done." }]);
    expect(seen.flatMap((s) => (s.what === "events" ? s.body.events : [])).map((e) => e.seq)).toEqual(what === "the finish" ? [] : [1]);
  }, 10_000);
});

describe("a stop of the runner", () => {
  const hold = (what: string, calls: { on: boolean }) => ({ times: { deliverInStop: 300 }, answer: (_: Call, name: string) => (calls.on && name === what ? { status: 503 } : undefined) });

  it("leaves a finish that waits, and the next runner sends it with the old lease", async () => {
    const away = { on: true };
    const t = await setup(hold("finish", away));
    const r = t.start([["say", "Hm"], ["done"]]);
    await vi.waitFor(() => expect(r.finishes().length).toBe(1), 10_000);
    const at = performance.now();
    r.stop.abort();
    await r.done;
    expect(performance.now() - at).toBeLessThan(1000);
    expect(t.files().length).toBe(1);

    away.on = false;
    await t.restart().done;
    expect(r.finishes().length).toBe(2);
    expect(r.finishes()[1].body).toEqual(r.finishes()[0].body);
    expect([r.events().length, t.files()]).toEqual([1, []]);
  });

  it("leaves a backlog too, which then comes before the finish", async () => {
    const away = { on: true };
    const t = await setup(hold("events", away));
    const words = Array.from({ length: 300 }, (_, n): Step => ["say", `word ${n}`]);
    const r = t.start([...words, ["say", "last"], ["hang"]]);
    await vi.waitFor(() => expect(readFileSync(path.join(t.spoolDir, t.files()[0]), "utf8")).toContain('"last"'), 10_000);
    r.stop.abort();
    await r.done;
    expect(r.finishes()).toEqual([]);

    away.on = false;
    const before = r.seen().length;
    await t.restart().done;
    const seen = r.seen().slice(before);
    expect(seen.flatMap((s) => (s.what === "events" ? s.body.events.map((e) => e.seq) : []))).toEqual(Array.from({ length: 301 }, (_, n) => n + 1));
    expect(seen.at(-1)).toMatchObject({ what: "finish", body: { outcome: "paused", used: { turns: 301 }, sessionId: expect.any(String) } });
    expect(t.files()).toEqual([]);
  });
});

describe("what an earlier runner left", () => {
  const next = { kind: "resume" as const, text: "" };
  /** A file as a killed runner leaves it. */
  function left(t: Awaited<ReturnType<typeof setup>>, change: (claim: Claim) => void = () => {}, more: Partial<RunJob> = {}) {
    const job = newJob(more);
    job.lease = `old-${job.id}`;
    const claim = createSpool({ dir: t.spoolDir, log: () => {} }).claim(job);
    claim.begin();
    claim.accept();
    claim.session("s1");
    claim.add({ kind: "message", payload: { text: "one" } }, { turns: 7, seconds: 80 });
    change(claim);
    claim.release();
    return job;
  }
  const sent = (t: Awaited<ReturnType<typeof setup>>, job: RunJob) =>
    t.server.calls.filter((c) => c.url.includes(job.id)).map((c) => ({ what: c.url.split("/").at(-1), lease: c.headers["x-lease-token"], body: JSON.parse(c.body.toString()) as EventsBody & FinishBody }));
  const ends = (t: Awaited<ReturnType<typeof setup>>, job: RunJob) => sent(t, job).flatMap((c) => (c.what === "finish" ? [c.body] : []));

  it.each<[string, (claim: Claim) => void, object]>([
    ["a crash counts as an attempt", () => {}, { outcome: "failed", code: "runner_lost", retryable: true }],
    ["a stop that took too long doesn't", (claim) => claim.stop(), { outcome: "paused" }],
    ["an end is sent as it was", (claim) => (claim.stop(), claim.end({ outcome: "needs_input", summary: "Hm", questions: ["Which?"], used: { turns: 7, seconds: 80 }, sessionId: "s1" })), { outcome: "needs_input", questions: ["Which?"] }],
  ])("is sent before the finish, and %s", async (_, change, body) => {
    const t = await setup();
    const job = left(t, change);
    await t.restart().done;
    const calls = sent(t, job);
    expect(calls.map((c) => [c.what, c.lease])).toEqual([["events", job.lease], ["finish", job.lease]]);
    expect(calls[0].body.events).toEqual([{ seq: 1, kind: "message", payload: { text: "one" } }]);
    expect(finishBody.parse(calls[1].body)).toMatchObject({ ...body, sessionId: "s1", used: { turns: 7, seconds: 80 } });
    expect(t.files()).toEqual([]);
    expect(t.lines.join()).not.toContain(job.lease);
  });

  it("costs a run no attempt that was only waiting for its turn", async () => {
    const t = await setup();
    const job = newJob();
    createSpool({ dir: t.spoolDir, log: () => {} }).claim(job).release();
    await t.restart().done;
    expect(ends(t, job)).toMatchObject([{ outcome: "paused" }]);
  });

  it("ends as cancelled if it was cancelled meanwhile", async () => {
    const t = await setup(cancel);
    const job = left(t, (claim) => claim.end({ outcome: "completed", summary: "Done", files: [] }));
    await t.restart().done;
    expect(ends(t, job).map((body) => finishBody.parse(body).outcome)).toEqual(["canceled"]);
  });

  it("goes when its lease is lost, but an end waits for the next attempt, also after one more restart", async () => {
    const old = new Set<unknown>();
    const t = await setup({ answer: (call) => (old.has(call.headers["x-lease-token"]) ? { status: 409, json: { error: "lease_lost" } } : undefined) });
    const crashed = left(t);
    const done = left(t, (claim) => claim.end({ outcome: "completed", summary: "Done before", files: [] }), { taskId: "other12345" });
    old.add(crashed.lease).add(done.lease);
    await t.restart().done;
    expect([ends(t, crashed), t.files()]).toEqual([[], [`${done.id}.1.jsonl`]]);

    const calls = t.server.calls.length;
    await t.restart().done;
    expect(t.server.calls.length).toBe(calls);
    const again = t.start([["say", "Again"], ["done"]], { ...done, lease: "new-lease", attempt: 2, next });
    await again.done;
    expect(again.notes()).toEqual([]);
    expect(again.events().at(-1)).toEqual({ seq: 1, kind: "message", payload: { text: "one" } });
    expect(again.finishes().at(-1)!.body).toMatchObject({ outcome: "completed", summary: "Done before" });
    expect(t.files()).toEqual([]);
  });

  it("still waits if the runner stops just when the run comes back, also at a limit", async () => {
    const t = await setup({ answer: (call) => (String(call.headers["x-lease-token"]).startsWith("old-") ? { status: 409, json: { error: "lease_lost" } } : undefined) });
    const job = left(t, (claim) => claim.end({ outcome: "completed", summary: "Done before", files: [] }), { used: { turns: 60, seconds: 0, usd: 0 } });
    await t.restart().done;
    const again = { ...job, lease: "new", attempt: 2, next };
    const stopped = t.start([], again);
    stopped.stop.abort();
    await stopped.done;
    expect(stopped.finishes().at(-1)!.body.outcome).toBe("paused");
    const last = t.start([], again);
    await last.done;
    expect(last.finishes().at(-1)!.body).toMatchObject({ outcome: "completed", summary: "Done before" });
    expect(t.files()).toEqual([]);
  });

  it("is never sent for a new decision", async () => {
    const t = await setup({ answer: (call) => (String(call.headers["x-lease-token"]).startsWith("old-") ? { status: 409, json: { error: "lease_lost" } } : undefined) });
    const job = left(t, (claim) => claim.end({ outcome: "completed", summary: "Done before", files: [] }));
    await t.restart().done;
    expect(t.files().length).toBe(1);
    const again = t.start([["say", "Again"], ["done", { summary: "New" }]], { ...job, lease: "new", attempt: 2, next: { kind: "changes", text: "Shorter" } });
    await again.done;
    expect(again.finishes().at(-1)!.body).toMatchObject({ summary: "New" });
    expect(t.files()).toEqual([]);
  });

  it("isn't claimed again before Tasky has answered for it", async () => {
    let away = true;
    const t = await setup({ answer: () => (away ? { status: 503 } : undefined) });
    left(t);
    const r = t.restart();
    expect(t.unheard()).toBe(true);
    away = false;
    await r.done;
    expect(t.unheard()).toBe(false);
  });

  it("waits for as long as Tasky answers nothing at all, and a stop still ends that soon", async () => {
    const t = await setup({ times: { deliver: 200, deliverInStop: 200 }, answer: () => ({ status: 503 }) });
    const job = left(t, (claim) => claim.end({ outcome: "completed", summary: "Done", files: [] }));
    const r = t.restart();
    await new Promise((done) => setTimeout(done, 1000));
    expect([t.isRunning(job.taskId), t.files().length]).toEqual([true, 1]);
    const at = performance.now();
    r.stop.abort();
    await r.done;
    expect(performance.now() - at).toBeLessThan(1000);
    expect(t.files().length).toBe(1);
  });

  it("is sent for 10 runs at once at most, and those of one task one after another", async () => {
    const now = new Set<string>();
    const ended = new Set<string>();
    let most = 0;
    const t = await setup({ answer: async (call) => {
      const id = call.url.split("/")[4];
      // An empty call can still arrive after the finish.
      if (!ended.has(id)) now.add(id);
      most = Math.max(most, now.size);
      await new Promise((done) => setTimeout(done, 20));
      if (call.url.endsWith("/finish")) {
        ended.add(id);
        now.delete(id);
      }
      return undefined;
    } });
    const jobs = Array.from({ length: 20 }, () => left(t, undefined, { taskId: createId() }));
    await t.restart().done;
    expect(most).toBe(10);
    expect(jobs.map((job) => ends(t, job).length)).toEqual(jobs.map(() => 1));

    most = 0;
    for (let n = 0; n < 4; n++) left(t);
    await t.restart().done;
    expect(most).toBe(1);
  });
});

describe("runs side by side", () => {
  it("never has two of one task at once", async () => {
    const t = await setup();
    const first = t.start([["say", "one"], ["sleep", 500], ["done"]]);
    const second = t.start([["say", "two"], ["done"]]);
    const other = t.start([["say", "three"], ["done"]], newJob({ taskId: "other12345" }));
    expect([t.isRunning("task123456"), t.isRunning("none123456")]).toEqual([true, false]);
    await other.done;
    expect(first.finishes()).toEqual([]);
    await second.begun();
    expect(first.finishes().map((f) => f.alive)).toEqual([false]);
    await Promise.all([first.done, second.done]);
    expect(second.finishes().map((f) => f.body.outcome)).toEqual(["completed"]);
    // It kept its lease while it waited.
    expect(second.calls().length).toBeGreaterThan(3);
    await vi.waitFor(() => expect(t.isRunning("task123456")).toBe(false));
  });

  it("doesn't start while a process of an earlier one may be left, and says so", async () => {
    const stuck = newJob();
    let free = false;
    const t = await setup({ times: { earlier: 300 }, deps: { stopScope: (name) => (name.includes(stuck.id) && !free ? Promise.reject(new Error("did not stop")) : stopScope(name)) } });
    const first = t.start([["say", "one"], ["done"]], stuck);
    await first.done;
    expect(first.finishes().map((f) => f.body)).toMatchObject([{ outcome: "failed", code: "claude_error" }]);
    expect(t.isRunning("task123456")).toBe(true);
    const second = t.start([["done"]]);
    await second.done;
    expect(second.finishes().map((f) => f.body)).toMatchObject([{ outcome: "failed", code: "start_failed", retryable: true }]);
    expect(second.notes()).toEqual([]);
    free = true;
  });

  it.each<[string, Step[]]>([
    ["Claude's process ends", [["exit", 1]]],
    ["the run is stopped", [["hang"]]],
  ])("survives that %s while one of Tasky's tools works for it", async (_, end) => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    process.on("uncaughtException", unhandled);
    cleanups.push(() => void process.off("unhandledRejection", unhandled).off("uncaughtException", unhandled));
    let uploads = 0;
    const t = await setup({ answer: async (_call, what) => {
      if (what !== "files") return undefined;
      uploads++;
      await new Promise((done) => setTimeout(done, 1200));
      return undefined;
    } });
    const r = t.start([["say", "Hm"], ["write", "outputs/a.md", "a"], ["ask", "save_output", { path: "outputs/a.md" }], ["sleep", 300], ...end]);
    await vi.waitFor(() => expect(uploads).toBe(1), 10_000);
    r.stop.abort();
    await r.done;
    const calls = r.seen().length;
    await new Promise((done) => setTimeout(done, 1500));
    expect([r.finishes().length, r.seen().length, r.seen().at(-1)!.what]).toEqual([1, calls, "finish"]);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("is not harmed by another one's crash", async () => {
    const bad = newJob({ taskId: "other12345" });
    const t = await setup({ deps: { wasKilledForMemory: async () => false } });
    const good = t.start([["say", "Hm"], ["sleep", 300], ["done"]]);
    const crash = t.start([["say", "Hm"], ["exit", 7]], bad);
    await Promise.all([good.done, crash.done]);
    expect([good.finishes()[0].body.outcome, crash.finishes()[0].body.outcome]).toEqual(["completed", "failed"]);
  });
});

describe("a run in a repository", () => {
  const TASK_DIR = "projects/project123/tasks/task123456";
  const repoJob = (o: { shell?: boolean; step?: "code" | "review" | null } = {}) => newJob({ config: { ...newJob().config, shell: !!o.shell, repo: { url: "https://github.com/acme/app", step: o.step ?? "code" } } });
  /** In place of the code stage, which change.test.ts tests. `end` gets what Claude left. */
  const stand = (o: Partial<Change> = {}): Partial<RunDeps> => ({
    openChange: ({ task, dir }) => {
      mkdirSync(path.join(dir, "repo"), { recursive: true });
      return { begin: async () => ({ task, agents: "" }), end: async (said) => said, ...o };
    },
  });
  const first = (r: { notes: () => Note[] }) => r.notes()[0] as Exclude<Note, string>;
  const decisions = (r: { notes: () => Note[] }) => r.notes().flatMap((n) => (typeof n === "object" && n.call ? [[n.call, n.decision]] : []));
  const DEAF = (file: string) => `trap '' TERM INT HUP; echo $$ > ${file}; while :; do sleep 0.1; done`;
  const pid = (file: string) => Number(readFileSync(file, "utf8"));

  it("works in repo/, with the task's git folder", async () => {
    const t = await setup({ deps: stand() });
    const r = await t.run([["say", "Hm"], ["done", { title: "feat: x" }]], repoJob());
    const dir = path.join(home, TASK_DIR);
    expect(first(r)).toMatchObject({ cwd: `${dir}/repo`, env: { TMPDIR: `${dir}/run`, GIT_DIR: `${home}/git/task123456.git`, GIT_WORK_TREE: `${dir}/repo`, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "0" } });
    expect(r.body).toMatchObject({ outcome: "completed", summary: "All done." });
  });

  it("can end as blocked, with its files and without a path of the server", async () => {
    const end = vi.fn<Change["end"]>();
    const t = await setup({ deps: stand({ end }) });
    const file = `${home}/${TASK_DIR}/outputs/a.md`;
    const r = await t.run([["say", "Hm"], ["write", file, "a"], ["done", { outcome: "blocked", summary: `Which one in ${home}/${TASK_DIR}/repo/a, ${TOKEN}?`, files: [file], title: "" }]], repoJob());
    expect(r.body).toMatchObject({ outcome: "blocked", files: [expect.any(String)], reason: expect.stringMatching(/^Which one in repo\/a, \[.*\]\?$/), summary: expect.stringMatching(/^Which one in repo\/a, \[/) });
    expect(end).not.toHaveBeenCalled();
  });

  it("starts no Claude without the App's settings, nor when the change can't go on", async () => {
    const t = await setup();
    const r = await t.run([["say", "Hm"], ["done", { title: "t" }]], repoJob());
    expect(r.body).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("REPO_ALLOWLIST") });
    expect(r.pids()).toEqual([]);

    const waits = await setup({ deps: stand({ begin: async () => ({ outcome: "paused" }) }) });
    const w = await waits.run([["say", "Hm"], ["done", { title: "t" }]], repoJob());
    expect([w.body.outcome, w.pids()]).toEqual(["paused", []]);
  });

  it("gives Claude the AGENTS.md of main and what the stage has to say", async () => {
    const t = await setup({ deps: stand({ begin: async () => ({ agents: "Use tabs.", task: { ...TASK, repo: { state: "none", n: 0, number: null, url: null, commit: null, ready: null, feedback: "Repair this first." } } }) }) });
    const r = await t.run([["say", "Hm"], ["done", { title: "t" }]], repoJob());
    expect(r.notes()).toContainEqual({ instructions: expect.stringContaining("Use tabs.") });
    expect(r.notes().map((n) => (typeof n === "object" ? n.message : ""))).toContainEqual(expect.stringContaining("Repair this first."));
  });

  it("sends the change once Claude is gone and before the finish, with the files it leaves", async () => {
    const left: boolean[] = [];
    const titles: string[] = [];
    const end: Change["end"] = async (said, title) => {
      titles.push(title);
      left.push(r.pids().some(alive), r.finishes().length > 0);
      writeFileSync(path.join(home, TASK_DIR, "outputs/change.patch"), "the patch");
      return { outcome: "blocked", summary: said.summary, reason: "Not pushed.", files: ["outputs/change.patch"] };
    };
    const t = await setup({ deps: stand({ end }) });
    const r = t.start([["say", "Hm"], ["done", { title: "feat: x" }]], repoJob());
    await r.done;
    expect([titles, left]).toEqual([["feat: x"], [false, false]]);
    expect(r.finishes().map((f) => f.body)).toMatchObject([{ outcome: "blocked", reason: "Not pushed.", files: [expect.any(String)] }]);
  });

  describe("a review", () => {
    const READY: Step[] = [["say", "Hm"], ["done", { review: "ready" }]];
    const again = { agents: "", task: { ...TASK, name: "The newer change" } };
    const SESSION = "11111111-1111-4111-8111-111111111111";
    const argsOf = (r: { notes: () => Note[] }) => r.notes().flatMap((n) => (typeof n === "object" && n.args ? [n.args.join(" ")] : []));

    it("isn't done by a runner that can't merge", async () => {
      const repository = { repos: ["acme/app"] } as unknown as RunDeps["repository"];
      const r = await (await setup({ deps: { repository } })).run(READY, repoJob({ step: "review" }));
      expect(r.body).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("can't review") });
      expect(r.pids()).toEqual([]);
    });

    it("hands on what Claude answers, and goes on with its session unless the change is another one", async () => {
      const answers: string[] = [];
      const end: Change["end"] = async (said, answer) => (answers.push(answer), said);
      const t = await setup({ deps: stand({ end }) });
      const same = await t.run(READY, { ...repoJob({ step: "review" }), sessionId: SESSION });
      expect(argsOf(same)[0]).toContain(SESSION);
      expect(first(same).env).toMatchObject({ TMPDIR: `${path.join(home, TASK_DIR)}/run` });
      const fresh = await setup({ deps: stand({ end, begin: async () => ({ ...again, fresh: true }) }) });
      const other = await fresh.run([["say", "Hm"], ["done", { review: "changes" }]], { ...repoJob({ step: "review" }), sessionId: SESSION });
      expect(argsOf(other)[0]).not.toContain(SESSION);
      expect(answers).toEqual(["ready", "changes"]);
    });

    it("is done once more by a new session when the change moved, with what is left of the limits", async () => {
      let ends = 0;
      const t = await setup({ deps: stand({ end: async (said) => (ends++ ? said : again) }) });
      const r = await t.run(READY, repoJob({ step: "review" }));
      const args = argsOf(r);
      expect([ends, args.length]).toEqual([2, 2]);
      expect(args[0]).toMatch(/--max-turns[= ]60 .*--max-budget-usd[= ]5 /);
      expect(args[1]).toMatch(/--max-turns[= ]59 .*--max-budget-usd[= ]4.5 /);
      expect(args[1]).not.toMatch(/--resume/);
      expect(r.notes()).toContainEqual(expect.objectContaining({ message: expect.stringContaining("The newer change") }));
      // Both sessions' cost reaches Tasky, each once.
      const told = r.calls().flatMap((c) => (c.usage ? [c.usage] : []));
      expect(told).toMatchObject([{ usd: 0.5 }]);
      expect(r.body).toMatchObject({ outcome: "completed", used: { turns: 2 }, usage: { usd: 0.5 } });
      expect(r.body.usage!.sessionId).not.toBe(told[0].sessionId);
    });

    it("saves a ready only for the commit that this very session was given, also when the next session never starts", async () => {
      const w = world();
      cleanups.push(w.close);
      const branch = `tasky/${newJob().taskId}-1`;
      w.open({ "ui/a.ts": "export const a = 2;\n" });
      const repo = w.change();
      const [A, launches] = [w.headOf(branch), [] as string[]];
      let B = "";
      // Someone pushes just after A's review, and the runner can't start Claude for that.
      const rules: typeof w.github.rules = async (name) => {
        B ||= w.push(branch, { "ui/b.ts": "export const b = 1;\n" });
        return w.github.rules(name);
      };
      const github = { ...w.github, rules };
      const t = await setup({
        task: { repo },
        launching: () => {
          launches.push(w.headOf(branch));
          if (launches.length === 2) throw new Error("no memory");
        },
        deps: {
          openChange: (o) => openReview({ ...o, tasky: { report: w.report } }),
          repository: { github, repos: [NAME], open: (at) => openRepoAt(path.join(w.root, "remote.git"), at), review: { github, approvers: [BOB], ships: w.ships, poll: 5 } },
        },
      });
      const job = repoJob({ step: "review", shell: true });
      const one = t.start(READY, job);
      await one.done;
      const [first] = one.finishes();
      expect(first.body).toMatchObject({ outcome: "failed", code: "start_failed" });
      const S1 = first.body.sessionId!;
      expect(S1).toBeTruthy();
      expect(w.reports.map((r) => "ready" in r && r.ready)).toEqual([A]);

      const two = t.start(READY, { ...job, attempt: 2, sessionId: S1, used: { turns: 1, seconds: 1, usd: 0.5 } });
      await two.done;
      const last = two.finishes().at(-1)!;
      expect(launches).toEqual([A, B, B]);
      const args = argsOf(two);
      expect(args.at(-1)).not.toContain(S1);
      expect(last.body.outcome).toBe("completed");
      expect(last.body.sessionId).not.toBe(S1);
      expect(w.reports.flatMap((r) => ("ready" in r && r.ready ? [r.ready] : [])).at(-1)).toBe(B);
    }, 20_000);

    it.each([[{ turns: 1 }, "turn_limit"], [{ usd: 0.5 }, "size_limit"]])("starts no other session without anything left: %j", async (more, code) => {
      const job = repoJob({ step: "review" });
      job.config.limits = { ...job.config.limits, ...more };
      const t = await setup({ deps: stand({ end: async () => again }) });
      const r = await t.run(READY, job);
      expect([r.pids().length, r.body]).toMatchObject([1, { outcome: "failed", code }]);
    });
  });

  it.each(["begin", "end"] as const)("is paused by a stop during %s, and canceled by Tasky", async (step) => {
    let cancels = false;
    const entered = vi.fn();
    const hang = (signal: AbortSignal) => new Promise<never>((_, no) => {
      entered();
      signal.addEventListener("abort", () => no(new Error("aborted")), { once: true });
    });
    const t = await setup({ deps: stand(step === "begin" ? { begin: hang } : { end: (_, __, signal) => hang(signal) }), times: { saveInStop: 50 }, answer: (_, what) => (what === "events" && cancels ? { json: { cancel: true } } : undefined) });
    const one = t.start([["say", "Hm"], ["done", { title: "t" }]], repoJob());
    await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1), 10_000);
    one.stop.abort();
    await one.done;
    expect(one.finishes().map((f) => f.body.outcome)).toEqual(["paused"]);

    const two = t.start([["say", "Hm"], ["done", { title: "t" }]], repoJob());
    await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(2), 10_000);
    cancels = true;
    await two.done;
    expect(two.finishes().map((f) => f.body.outcome)).toEqual(["canceled"]);
  }, 20_000);

  describe.runIf(works)("with a shell", () => {
    it("starts no command and ends when the disk is nearly full", async () => {
      const t = await setup({ deps: { ...stand(), statfs: () => disk(10 * 1024 ** 3 - 1) } });
      const r = await t.run([["call", "c1", "Bash", { command: "true" }], ["hang"]], repoJob({ shell: true }));
      expect(decisions(r)).toEqual([["c1", "deny"]]);
      expect(r.body).toMatchObject({ outcome: "failed", code: "size_limit", retryable: false, message: expect.stringContaining("disk") });
    });

    it("does the same when there is room for few more files, but not where the disk doesn't count them", async () => {
      const outcome = async (left: object) => {
        const t = await setup({ deps: { ...stand(), statfs: () => ({ ...disk(Infinity), ...left }) } });
        return (await t.run([["call", "c1", "Bash", { command: "true" }], ["done", { title: "t" }]], repoJob({ shell: true }))).notes().find((n) => typeof n === "object" && n.call);
      };
      expect(await outcome({ ffree: 1_000 })).toMatchObject({ decision: "deny" });
      expect(await outcome({ files: 0, ffree: 0 })).toMatchObject({ decision: "allow" });
    });

    it("leaves no .git of its last command", async () => {
      const t = await setup({ deps: stand() });
      const r = await t.run([["call", "c1", "Bash", { command: "mkdir -p sub/.git" }], ["done", { title: "t" }]], repoJob({ shell: true }));
      expect(r.body.outcome).toBe("completed");
      expect(readdirSync(path.join(home, TASK_DIR, "repo"), { recursive: true })).toEqual(["sub"]);
    });

    it("fails, to be tried again, when it can't clear that away", async () => {
      const t = await setup({ deps: stand() });
      const r = await t.run([["call", "c1", "Bash", { command: "rm -r ../repo" }], ["done", { title: "t" }]], repoJob({ shell: true }));
      expect(r.body).toMatchObject({ outcome: "failed", code: "claude_error", retryable: true });
    });

    /** After Claude the folder is gone, so it can't be cleared. */
    const vanish = (): Partial<RunDeps> => ({
      stopScope: async (name) => {
        await stopScope(name);
        rmSync(path.join(home, TASK_DIR, "repo"), { recursive: true, force: true });
      },
    });

    it("starts no new session in place of one that is gone when it can't clear that away", async () => {
      const t = await setup({ deps: { ...stand(), ...vanish() } });
      const r = await t.run([["gone"], ["say", "Hm"], ["done", { title: "t" }]], { ...repoJob({ shell: true }), sessionId: "11111111-1111-4111-8111-111111111111" });
      expect(r.body).toMatchObject({ outcome: "failed", code: "claude_error", retryable: true });
      expect(r.pids().length).toBe(1);
    });

    it("is paused, not failed, when Claude still finishes during a stop and it can't clear that away", async () => {
      const t = await setup({ deps: { ...stand(), ...vanish() }, times: { interrupt: 3_000 } });
      const r = t.start([["stubborn"], ["say", "Hm"], ["sleep", 300], ["done", { title: "t" }]], repoJob({ shell: true }));
      await r.begun();
      r.stop.abort();
      await r.done;
      expect(r.notes()).toContain("interrupt");
      expect(r.finishes().map((f) => f.body.outcome)).toEqual(["paused"]);
    });

    it("hands on no review when it can't clear that away", async () => {
      const end = vi.fn<Change["end"]>();
      const t = await setup({ deps: stand({ end }) });
      const r = await t.run([["call", "c1", "Bash", { command: "rm -r ../repo" }], ["done", { review: "ready" }]], repoJob({ shell: true, step: "review" }));
      expect(r.body).toMatchObject({ outcome: "failed", code: "claude_error", retryable: true });
      expect(end).not.toHaveBeenCalled();
    });

    it.each<[string, Step[], object]>([
      ["a usage limit", [["limit", { status: "rejected" }], ["refused", "rate_limit"], ["result", { is_error: true, api_error_status: 429 }]], { outcome: "waiting" }],
      ["a login that is refused", [["refused", "authentication_failed"], ["result", { is_error: true, api_error_status: 401 }]], { outcome: "failed", code: "login" }],
    ])("still names %s when it can't clear that away", async (_, end, body) => {
      const refused = vi.fn();
      const t = await setup({ deps: { ...stand(), meter: { event: () => {}, read: async () => {}, refused } } });
      const r = await t.run([["call", "c1", "Bash", { command: "rm -r ../repo" }], ...end], repoJob({ shell: true }));
      expect(r.body).toMatchObject(body);
      expect(refused).toHaveBeenCalledTimes("code" in body ? 1 : 0);
    });

    it("ends what a command left before the next call, also when no hook told its end", async () => {
      const t = await setup({ deps: stand() });
      const file = path.join(home, "pid");
      const r = t.start([["call", "c1", "Bash", { command: DEAF(file) }], ["call", "f1", "Read", { file_path: "a.ts" }], ["sleep", 300], ["done", { title: "t" }]], repoJob({ shell: true }));
      await vi.waitFor(() => expect(decisions(r)).toHaveLength(2), 10_000);
      expect(alive(pid(file))).toBe(false);
      await r.done;
      expect(decisions(r)).toEqual([["c1", "allow"], ["f1", "allow"]]);
      expect(r.finishes()[0].body.outcome).toBe("completed");
    });

    it("ends a command that fills the disk, at once", async () => {
      let free = 11 * 1024 ** 3;
      const t = await setup({ deps: { ...stand(), statfs: () => disk(free) }, times: { interrupt: 10_000, exit: 10_000 } });
      const file = path.join(home, "pid");
      const r = t.start([["call", "c1", "Bash", { command: DEAF(file) }, 60_000]], repoJob({ shell: true }));
      await vi.waitFor(() => expect(pid(file)).toBeGreaterThan(0), 10_000);
      await new Promise((done) => setTimeout(done, 100));
      expect(alive(pid(file))).toBe(true);
      free = 9 * 1024 ** 3;
      const at = performance.now();
      await vi.waitFor(() => expect(alive(pid(file))).toBe(false), 5_000);
      await r.done;
      expect(performance.now() - at).toBeLessThan(8_000);
      expect(r.finishes()[0].body).toMatchObject({ outcome: "failed", code: "size_limit" });
    }, 20_000);

    it("fails, to be tried again, when a command won't end", async () => {
      const t = await setup({ deps: { ...stand(), beginCommand: () => async () => Promise.reject(new Error("no")) } });
      const r = await t.run([["call", "c1", "Bash", { command: "true" }], ["call", "f1", "Read", { file_path: "a.ts" }], ["hang"]], repoJob({ shell: true }));
      expect(decisions(r).slice(0, 2)).toEqual([["c1", "allow"], ["f1", "deny"]]);
      expect(r.body).toMatchObject({ outcome: "failed", code: "claude_error", retryable: true });
    });
  });
});
