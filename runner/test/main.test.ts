import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimBody, type ClaimBody, type ClaimReply, type RunJob } from "../../lib/runner.ts";
import { serve, stopOnSignals, type Execute, type Folders } from "../src/main.ts";
import { BadToken, type Tasky } from "../src/tasky.ts";
import { fakeTasky } from "./fake-tasky.ts";

afterEach(() => vi.useRealTimers());

const job = { id: "run1234567" } as RunJob;
const idle: ClaimReply = { run: null, pausedUntil: null, remove: [] };

function fake(answer: (body: ClaimBody) => ClaimReply = () => idle) {
  const claims: { at: number; want: number }[] = [];
  const claim = vi.fn(async (body: ClaimBody) => {
    claimBody.parse(body);
    claims.push({ at: Date.now(), want: body.want });
    return answer(body);
  });
  return { tasky: { claim } as unknown as Tasky, claims, claim };
}
const none: Folders = { list: () => [], remove: async () => {} };
const start = (tasky: Tasky, execute: Execute, maxRuns = 2, folders = none) => {
  const stop = new AbortController();
  const lines: string[] = [];
  const done = serve({ tasky, maxRuns, execute, folders, stop: stop.signal, log: (line) => lines.push(line) });
  return { stop, done, lines };
};

describe("serve", () => {
  it("sends the login and the usage the meter has, asked anew for each claim", async () => {
    vi.useFakeTimers({ now: 0 });
    const bodies: ClaimBody[] = [];
    const f = fake((body) => (bodies.push(body), idle));
    let ok = false;
    const usage = [{ window: "five_hour", percent: 12, resetsAt: null }];
    const stop = new AbortController();
    const meter = { login: async () => ({ ok, endsAt: null }), usage: () => usage };
    const done = serve({ tasky: f.tasky, maxRuns: 1, execute: async () => {}, folders: none, meter, stop: stop.signal, log: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    ok = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(bodies.map((b) => [b.login.ok, b.usage])).toEqual([[false, usage], [true, usage]]);
    stop.abort();
    await done;
  });

  it("names its repositories in a claim only if it has some to work on", async () => {
    vi.useFakeTimers({ now: 0 });
    const f = fake(() => idle);
    const without = start(f.tasky, async () => {});
    const stop = new AbortController();
    const done = serve({ tasky: f.tasky, maxRuns: 1, repos: ["acme/app"], execute: async () => {}, folders: none, stop: stop.signal, log: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    without.stop.abort();
    stop.abort();
    await Promise.all([without.done, done]);
    const [a, b] = f.claim.mock.calls.map(([body]) => body);
    expect(a).not.toHaveProperty("repos");
    expect(b.repos).toEqual(["acme/app"]);
  });

  it("tells which tasks have a folder at the start and every hour, and removes the ones that may go", async () => {
    vi.useFakeTimers({ now: 0 });
    const told: [number, string[]][] = [];
    const order: string[] = [];
    let fails = true;
    const f = fake((body) => {
      if (fails) {
        fails = false;
        throw new BadToken();
      }
      if (!body.folders) return idle;
      told.push([Date.now(), body.folders]);
      return { ...idle, run: told.length === 1 ? job : null, remove: ["task123456"] };
    });
    const remove = vi.fn(async (ids: string[]) => {
      order.push(`remove ${ids}`);
      throw new Error("no such folder in /home/x");
    });
    const s = start(f.tasky, async () => void order.push("run"), 2, { list: () => ["task123456"], remove });
    await vi.advanceTimersByTimeAsync(3_610_000);
    // The first claim failed, so the second one tells it.
    expect(told).toEqual([[2_000, ["task123456"]], [3_602_000, ["task123456"]]]);
    // A run that has just come counts as running already.
    expect(order).toEqual(["run", "remove task123456", "remove task123456"]);
    expect(s.lines.join()).not.toContain("/home/x");
    s.stop.abort();
    await s.done;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("claims every 2 s while a place is free, every 10 s when full", async () => {
    vi.useFakeTimers({ now: 0 });
    let given = 0;
    const ends: (() => void)[] = [];
    const f = fake((body) => (body.want > 0 && given++ < 2 ? { ...idle, run: job } : idle));
    const s = start(f.tasky, () => new Promise<void>((end) => ends.push(end)));
    await vi.advanceTimersByTimeAsync(22_000);
    expect(f.claims.map((c) => [c.at / 1000, c.want])).toEqual([[0, 2], [2, 1], [12, 0], [22, 0]]);
    ends[0]();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(f.claims.slice(4).map((c) => [c.at / 1000, c.want])).toEqual([[24, 1], [26, 1]]);
    s.stop.abort();
    ends[1]();
    await s.done;
  });

  it("on stop claims no more, and waits until the runs have paused", async () => {
    vi.useFakeTimers({ now: 0 });
    let paused = false;
    const f = fake((body) => (body.want > 0 && f.claims.length === 1 ? { ...idle, run: job } : idle));
    const s = start(f.tasky, async (_, __, stop) => {
      await new Promise((done) => stop.addEventListener("abort", done));
      await new Promise((done) => setTimeout(done, 5_000));
      paused = true;
    });
    await vi.advanceTimersByTimeAsync(3_000);
    const claims = f.claims.length;
    s.stop.abort();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(paused).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await s.done;
    expect([paused, f.claims.length]).toEqual([true, claims]);
  });

  it("hands over a run that arrives after the stop, so it can be paused", async () => {
    const stop = new AbortController();
    const got: boolean[] = [];
    const f = fake(() => {
      stop.abort();
      return { ...idle, run: job };
    });
    await serve({ tasky: f.tasky, maxRuns: 1, folders: none, stop: stop.signal, log: () => {}, execute: async (_, __, signal) => void got.push(signal.aborted) });
    expect(got).toEqual([true]);
  });

  it("goes on after a refused token or a failed run, saying so once", async () => {
    vi.useFakeTimers({ now: 0 });
    let n = 0;
    const f = fake((body) => {
      if (n++ < 3) throw new BadToken();
      return body.want > 0 && n === 4 ? { ...idle, run: job } : idle;
    });
    const s = start(f.tasky, async () => {
      throw new Error("the token is tskr_secret");
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.claims.length).toBeGreaterThan(4);
    expect(s.lines.filter((l) => l.includes("token"))).toEqual(["claim failed: Tasky refused the token"]);
    expect(s.lines.join()).toContain("run run1234567 failed: Error");
    expect(s.lines.join()).not.toContain("tskr_");
    s.stop.abort();
    await s.done;
  });
});

describe("serve, while Tasky hasn't answered for a run", () => {
  const go = (tasky: Tasky, unheard: () => boolean) => {
    const stop = new AbortController();
    const done = serve({ tasky, maxRuns: 2, execute: async () => {}, folders: none, unheard, stop: stop.signal, log: () => {} });
    return { stop, done };
  };

  it("only reports its health, until it has", async () => {
    vi.useFakeTimers({ now: 0 });
    let unheard = true;
    const f = fake();
    const s = go(f.tasky, () => unheard);
    await vi.advanceTimersByTimeAsync(11_000);
    unheard = false;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(f.claims.map((c) => [c.at / 1000, c.want])).toEqual([[0, 0], [10, 0], [12, 2]]);
    s.stop.abort();
    await s.done;
  });

  it("claims all the same after 2 minutes in which claims were answered", async () => {
    vi.useFakeTimers({ now: 0 });
    const f = fake();
    const s = go(f.tasky, () => true);
    await vi.advanceTimersByTimeAsync(125_000);
    expect(f.claims.find((c) => c.want)!.at).toBe(120_000);
    s.stop.abort();
    await s.done;
  });

  it("takes back a claim that is still being tried", async () => {
    vi.useFakeTimers({ now: 0 });
    let unheard = false;
    const wants: number[] = [];
    const claim = (body: ClaimBody, signal?: AbortSignal) => {
      wants.push(body.want);
      return new Promise<ClaimReply>((_, fail) => signal!.addEventListener("abort", () => fail(signal!.reason)));
    };
    const s = go({ claim } as unknown as Tasky, () => unheard);
    await vi.advanceTimersByTimeAsync(30_000);
    unheard = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(wants).toEqual([2, 0]);
    s.stop.abort();
    await s.done;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("stopOnSignals", () => {
  const setup = () => {
    vi.useFakeTimers();
    const proc = new EventEmitter();
    const exit = vi.fn();
    const lines: string[] = [];
    return { proc, exit, lines, stop: stopOnSignals(proc, exit, (line) => lines.push(line)) };
  };

  it.each(["SIGTERM", "SIGINT"])("stops on %s and ends the process 45 s later, whatever is still going", async (signal) => {
    const t = setup();
    t.proc.emit(signal);
    expect(t.stop.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(t.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.exit.mock.calls).toEqual([[0]]);
  });

  it("is not hurried or put off by a second signal", async () => {
    const t = setup();
    t.proc.emit("SIGTERM");
    await vi.advanceTimersByTimeAsync(30_000);
    t.proc.emit("SIGTERM");
    t.proc.emit("SIGINT");
    expect(t.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_000);
    expect([t.exit.mock.calls.length, t.lines]).toEqual([1, ["SIGTERM: stopping"]]);
  });
});

// Its home is empty, so it is signed out, and looks twice before its first claim.
describe("the program", { timeout: 30_000 }, () => {
  const TOKEN = `tskr_${"b".repeat(43)}`;
  // Never the home of whoever runs the tests: the runner reads its login there and deletes folders.
  let home: string;
  let group: number | undefined;
  beforeEach(() => void (home = mkdtempSync(path.join(tmpdir(), "tasky-main-"))));
  afterEach(async () => {
    // After a crash, the `claude auth status` that the program started goes on for seconds and writes to this home.
    const signal = (name: "SIGKILL" | 0) => process.kill(-group!, name);
    if (group && process.platform !== "win32") {
      try {
        signal("SIGKILL");
      } catch {} // Nothing was left.
      await vi.waitFor(() => expect(() => signal(0)).toThrow("ESRCH"), 5_000);
    }
    rmSync(home, { recursive: true, force: true });
  });

  function program(env: Record<string, string>, args: string[] = []) {
    const child = spawn(process.execPath, [...args, path.join(import.meta.dirname, "../src/main.ts")], { detached: process.platform !== "win32", env: { PATH: process.env.PATH, HOME: home, XDG_RUNTIME_DIR: "/no/such/folder", RUNNER_ALLOW_NO_SCOPE: "1", ...env } });
    group = child.pid;
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const exit = new Promise<number | null>((done) => child.on("exit", done));
    return { child, exit, output: () => output };
  }

  it("refuses to start with a clear message", async () => {
    const p = program({ TASKY_URL: "https://tasky.example", RUNNER_TOKEN: TOKEN, ANTHROPIC_API_KEY: "" });
    expect(await p.exit).toBe(1);
    expect(p.output()).toContain("ANTHROPIC_API_KEY");
    expect(p.output()).not.toContain(TOKEN);
  });

  it("refuses to start without a systemd user manager, before it calls Tasky", async () => {
    const t = await fakeTasky(() => ({ json: idle }));
    const p = program({ TASKY_URL: t.url, RUNNER_TOKEN: TOKEN, RUNNER_ALLOW_NO_SCOPE: "" });
    try {
      expect(await p.exit).toBe(1);
      expect(p.output()).toContain("systemd user manager");
      expect(t.calls).toEqual([]);
    } finally {
      p.child.kill("SIGKILL");
      await t.close();
    }
  });

  it("warns when it starts without one", async () => {
    const t = await fakeTasky(() => ({ json: idle }));
    const p = program({ TASKY_URL: t.url, RUNNER_TOKEN: TOKEN });
    try {
      await vi.waitFor(() => expect(t.calls.length).toBeGreaterThan(0), { timeout: 10_000 });
      expect(p.output()).toContain("UNSAFE");
    } finally {
      p.child.kill("SIGKILL");
      await t.close();
    }
  });

  it.each([
    ["a thrown error", 'throw new TypeError(secret)', "TypeError"],
    ["a rejected promise", 'Promise.reject(new RangeError(secret))', "RangeError"],
    ["something that is no error", 'Promise.reject(secret)', "Error"],
  ])("exits 1 on %s, naming it without its message", async (_, crash, name) => {
    const t = await fakeTasky(() => ({ json: idle }));
    // Loaded before the program: it fails once the program runs.
    const preload = `const secret = "${TOKEN} https://user:hunter2@tasky.example"; setTimeout(() => { ${crash} }, 500);`;
    const p = program({ TASKY_URL: t.url, RUNNER_TOKEN: TOKEN }, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`]);
    try {
      expect(await p.exit).toBe(1);
      expect(p.output()).toContain(`crashed: ${name}`);
      expect(p.output()).not.toMatch(/tskr_|hunter2/);
    } finally {
      p.child.kill("SIGKILL");
      await t.close();
    }
  });

  it.each([
    ["reports its health and ends on SIGTERM", 200],
    ["ends on SIGTERM while it retries", 503],
  ])("%s", async (_, status) => {
    const t = await fakeTasky(() => ({ status, json: idle }));
    const p = program({ TASKY_URL: t.url, RUNNER_TOKEN: TOKEN });
    try {
      await vi.waitFor(() => expect(t.calls.length).toBeGreaterThan(0), { timeout: 10_000 });
      expect(claimBody.parse(JSON.parse(t.calls[0].body.toString())).want).toBe(2);
      const at = Date.now();
      p.child.kill("SIGTERM");
      expect(await p.exit).toBe(0);
      expect(Date.now() - at).toBeLessThan(5_000);
      expect(p.output()).not.toContain(TOKEN);
    } finally {
      p.child.kill("SIGKILL");
      await t.close();
    }
  });

  it("tells Tasky its repositories once it has the App's settings", async () => {
    const key = path.join(home, "app.pem");
    writeFileSync(key, generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    const t = await fakeTasky(() => ({ json: idle }));
    const p = program({ TASKY_URL: t.url, RUNNER_TOKEN: TOKEN, GITHUB_APP_ID: "1", GITHUB_APP_KEY_FILE: key, REPO_ALLOWLIST: "Acme/App", REPO_APPROVERS: "someone:1" });
    try {
      // The look at the waiting changes may come first.
      const claim = () => t.calls.find((c) => c.url.endsWith("/claim"));
      await vi.waitFor(() => expect(claim()).toBeDefined(), { timeout: 10_000 });
      expect(claimBody.parse(JSON.parse(claim()!.body.toString())).repos).toEqual(["acme/app"]);
    } finally {
      p.child.kill("SIGKILL");
      await t.close();
    }
  });

  it("carries out a run, and removes a folder that may go", async () => {
    mkdirSync(path.join(home, "projects/project123/tasks/oldtask123"), { recursive: true });
    const claimed = { id: "run1234567", lease: "lease", attempt: 1, nextSeq: 1, projectId: "project123", taskId: "task123456", sessionId: null, config: { limits: { turns: 1, minutes: 1, usd: 1 } }, used: { turns: 1, seconds: 0, usd: 0 }, next: { kind: "start", text: "" } };
    let given = false;
    const t = await fakeTasky((call) => {
      if (!call.url.endsWith("/claim")) return { json: { state: "failed", cancel: false } };
      const run = given ? null : claimed;
      given = true;
      return { json: { ...idle, run, remove: run ? ["oldtask123"] : [] } };
    });
    const p = program({ TASKY_URL: t.url, RUNNER_TOKEN: TOKEN });
    try {
      await vi.waitFor(() => expect(t.calls.some((c) => c.url.endsWith("/runs/run1234567/finish"))).toBe(true), 10_000);
      expect(JSON.parse(t.calls[0].body.toString()).folders).toEqual(["oldtask123"]);
      expect(JSON.parse(t.calls[0].body.toString())).not.toHaveProperty("repos");
      expect(JSON.parse(t.calls.find((c) => c.url.endsWith("/finish"))!.body.toString())).toMatchObject({ outcome: "failed", code: "turn_limit" });
      await vi.waitFor(() => expect(existsSync(path.join(home, "projects/project123/tasks/oldtask123"))).toBe(false));
    } finally {
      p.child.kill("SIGKILL");
      await t.close();
    }
  });
});
