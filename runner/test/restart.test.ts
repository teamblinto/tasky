// The runner as a process of its own, killed and started again. Tasky is a
// stand-in that knows leases and attempts, as server/runs.ts does.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createId } from "../../lib/ids.ts";
import { claimBody, eventsBody, finishBody, type FinishBody, type RunEvent } from "../../lib/runner.ts";
import { fakeTasky } from "./fake-tasky.ts";

const TOKEN = `tskr_${"b".repeat(43)}`;
const TASK = { name: "Copy", description: "", blockedReason: "", priority: "", due: "", project: "Site", links: [], comments: [], subtasks: [], earlier: [], files: [] };
const SLICE = `tasky-test-${createId()}.slice`;
const RUNTIME = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid!()}`;
const systemctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { env: { ...process.env, XDG_RUNTIME_DIR: RUNTIME }, encoding: "utf8", timeout: 10_000 });
const works = systemctl("show", "--property=Version").status === 0;
if (process.env.REQUIRE_SYSTEMD && !works) throw new Error("systemd does not work here");

let home: string;
const children: ChildProcess[] = [];
const cleanups: (() => unknown)[] = [];
beforeEach(() => void (home = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-restart-")))));
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  if (works) systemctl("stop", SLICE);
  for (const clean of cleanups.splice(0)) await clean();
  rmSync(home, { recursive: true, force: true });
});

async function setup(steps: unknown[]) {
  const run = { id: createId(), state: "queued", attempt: 0, lease: "", sessionId: null as string | null, code: "" };
  const events = new Map<number, RunEvent>();
  const finishes: FinishBody[] = [];
  const wants: number[] = [];
  let away = false;
  const tasky = await fakeTasky((call) => {
    if (away) return { status: 503 };
    const body = call.method === "POST" ? JSON.parse(call.body.toString()) : null;
    if (call.url.endsWith("/claim")) {
      const { want } = claimBody.parse(body);
      wants.push(want);
      if (!want || run.state !== "queued") return { json: { run: null, pausedUntil: null, remove: [] } };
      Object.assign(run, { state: "running", attempt: run.attempt + 1, lease: createId() });
      const limits = { turns: 60, minutes: 30, usd: 5 };
      const config = { stage: { id: "stage12345", name: "Plan" }, projectInstruction: "", stageInstruction: "", model: "haiku", limits, approveAfter: false, network: "restricted", shell: false };
      const next = run.sessionId ? { kind: "resume", text: "Go on" } : { kind: "start", text: "" };
      return { json: { run: { id: run.id, lease: run.lease, attempt: run.attempt, nextSeq: Math.max(0, ...events.keys()) + 1, workspaceId: "space12345", projectId: "project123", taskId: "task123456", name: "Copy", sessionId: run.sessionId, remoteSessionId: null, config, used: { turns: 0, seconds: 0, usd: 0 }, next }, pausedUntil: null, remove: [] } };
    }
    if (call.headers["x-lease-token"] !== run.lease) return { status: 409, json: { error: "lease_lost" } };
    if (call.url.endsWith("/task")) return { json: TASK };
    if (call.url.endsWith("/events")) {
      const { events: more, sessionId } = eventsBody.parse(body);
      for (const e of more) if (!events.has(e.seq)) events.set(e.seq, e);
      run.sessionId = sessionId ?? run.sessionId;
      return { json: { cancel: false } };
    }
    const end = finishBody.parse(body);
    finishes.push(end);
    run.sessionId = end.sessionId ?? run.sessionId;
    if (end.outcome === "paused") Object.assign(run, { state: "queued", attempt: run.attempt - 1, lease: "" });
    else if (end.outcome === "failed" && end.retryable && run.attempt < 3) Object.assign(run, { state: "queued", lease: "" });
    else Object.assign(run, { state: end.outcome, code: end.outcome === "failed" ? end.code : "" });
    return { json: { state: run.state } };
  });
  cleanups.push(tasky.close);

  let output = "";
  function runner(play = steps) {
    const env = { PATH: process.env.PATH, HOME: home, TEST_SLICE: SLICE, XDG_RUNTIME_DIR: works ? RUNTIME : home, RUNNER_ALLOW_NO_SCOPE: "1", TASKY_URL: tasky.url, RUNNER_TOKEN: TOKEN, FAKE_CLAUDE: JSON.stringify(play), FAKE_LOG: path.join(home, "claude.log") };
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "fake-runner.ts")], { env });
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    children.push(child);
    const exit = new Promise<number | null>((done) => child.on("exit", done));
    return { kill: async (signal: NodeJS.Signals) => (child.kill(signal), exit) };
  }
  const spool = path.join(home, "runner/spool");
  return {
    run, finishes, wants, runner,
    away: (now: boolean) => void (away = now),
    texts: () => [...events.values()].map((e) => (e.payload as { text: string }).text),
    files: () => (existsSync(spool) ? readdirSync(spool) : []),
    /** Of the newest file, whether Tasky has it or not. */
    onDisk: () => readFileSync(path.join(spool, readdirSync(spool).at(-1)!), "utf8"),
    starts: () => readFileSync(path.join(home, "claude.log"), "utf8").split("\n").filter((l) => l.startsWith('{"start"')).map((l) => (JSON.parse(l) as { session_id: string }).session_id),
    output: () => output,
  };
}
const until = (check: () => void) => vi.waitFor(check, { timeout: 20_000, interval: 50 });

describe("a runner that is started again", () => {
  it("loses nothing that Claude did before kill -9, and goes on in the same session", async () => {
    const t = await setup([["say", "one"], ["say", "two"], ["hang"]]);
    const first = t.runner();
    await until(() => expect(t.texts()).toEqual(["one", "two"]));
    await first.kill("SIGKILL");
    t.runner([["say", "three"], ["done"]]);
    await until(() => expect(t.run.state).toBe("completed"));
    expect(t.texts()).toEqual(["one", "two", "three"]);
    expect(t.finishes.map((f) => [f.outcome, f.sessionId])).toEqual([["failed", t.starts()[0]], ["completed", t.starts()[0]]]);
    expect(new Set(t.starts()).size).toBe(1);
    await until(() => expect(t.files()).toEqual([]));
    expect(t.output()).not.toMatch(new RegExp(`${TOKEN}|${t.run.lease}`));
  }, 40_000);

  it("sends what was done while Tasky was away, though killed before Tasky came back", async () => {
    const t = await setup([["say", "one"], ["sleep", 1500], ["say", "two"], ["say", "three"], ["done"]]);
    const first = t.runner();
    await until(() => expect(t.texts()).toEqual(["one"]));
    t.away(true);
    await until(() => expect(t.onDisk()).toContain('"finish"'));
    await first.kill("SIGKILL");
    t.runner();
    await new Promise((done) => setTimeout(done, 1000));
    t.away(false);
    await until(() => expect(t.run.state).toBe("completed"));
    expect([t.texts(), t.starts().length, t.finishes.length]).toEqual([["one", "two", "three"], 1, 1]);
  }, 40_000);

  it("lets a run fail that was cut short by a crash three times", async () => {
    const t = await setup([["say", "one"], ["hang"]]);
    for (let n = 1; n <= 3; n++) {
      const runner = t.runner();
      await until(() => expect(t.texts().length).toBe(n));
      await runner.kill("SIGKILL");
    }
    t.runner();
    await until(() => expect(t.run).toMatchObject({ state: "failed", code: "runner_lost", attempt: 3 }));
    expect([t.finishes.length, t.starts().length]).toEqual([3, 3]);
    await until(() => expect(t.wants.at(-1)).toBe(2));
  }, 60_000);

  it("takes no attempt for a stop that is cut short either", async () => {
    const t = await setup([["stubborn"], ["say", "one"], ["hang"]]);
    const first = t.runner();
    await until(() => expect(t.texts()).toEqual(["one"]));
    void first.kill("SIGTERM");
    // Claude ignores the interrupt, so this takes a while.
    await until(() => expect(t.onDisk()).toContain('"stopping"'));
    await first.kill("SIGKILL");
    t.runner([["done"]]);
    await until(() => expect(t.run).toMatchObject({ state: "completed", attempt: 1 }));
    expect(t.finishes.map((f) => f.outcome)).toEqual(["paused", "completed"]);
  }, 40_000);

  it("takes no attempt from a run for a stop, however often", async () => {
    const t = await setup([["say", "one"], ["hang"]]);
    for (let n = 1; n <= 4; n++) {
      const runner = t.runner();
      await until(() => expect(t.texts().length).toBe(n));
      expect(t.run.attempt).toBe(1);
      expect(await runner.kill("SIGTERM")).toBe(0);
      expect(t.run).toMatchObject({ state: "queued", attempt: 0 });
    }
    // Also when Tasky hears of it only later.
    const last = t.runner();
    await until(() => expect(t.texts().length).toBe(5));
    t.away(true);
    const at = Date.now();
    await last.kill("SIGTERM");
    expect(Date.now() - at).toBeLessThan(20_000);
    expect(t.run.state).toBe("running");
    t.away(false);
    t.runner([["done"]]);
    await until(() => expect(t.run).toMatchObject({ state: "completed", attempt: 1 }));
  }, 90_000);
});
