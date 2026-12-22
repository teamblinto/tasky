import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimBody, type ClaimBody, type ClaimReply, type RunJob } from "../../lib/runner.ts";
import { serve, stopOnSignals, type Execute } from "../src/main.ts";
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
const start = (tasky: Tasky, execute: Execute | null, maxRuns = 2) => {
  const stop = new AbortController();
  const lines: string[] = [];
  const done = serve({ tasky, maxRuns, execute, stop: stop.signal, log: (line) => lines.push(line) });
  return { stop, done, lines };
};

describe("serve", () => {
  it("asks for no run while it cannot carry one out", async () => {
    vi.useFakeTimers({ now: 0 });
    const f = fake();
    const s = start(f.tasky, null);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.claims).toEqual([0, 10_000, 20_000].map((at) => ({ at, want: 0 })));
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
    await serve({ tasky: f.tasky, maxRuns: 1, stop: stop.signal, log: () => {}, execute: async (_, __, signal) => void got.push(signal.aborted) });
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

describe("the program", () => {
  const TOKEN = `tskr_${"b".repeat(43)}`;
  function program(env: Record<string, string>, args: string[] = []) {
    const child = spawn(process.execPath, [...args, path.join(import.meta.dirname, "../src/main.ts")], { env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: "/no/such/folder", RUNNER_ALLOW_NO_SCOPE: "1", ...env } });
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
      expect(claimBody.parse(JSON.parse(t.calls[0].body.toString())).want).toBe(0);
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
});
