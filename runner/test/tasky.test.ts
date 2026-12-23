import { afterEach, describe, expect, it, vi } from "vitest";
import { claimBody, eventsBody, finishBody, repoReport, type FinishBody, type RunEvent } from "../../lib/runner.ts";
import { BadToken, createTasky, LeaseLost, RunCanceled, TaskyError, Unreachable, type Tasky } from "../src/tasky.ts";
import { fakeTasky, type Answer, type Call } from "./fake-tasky.ts";

const TOKEN = `tskr_${"a".repeat(43)}`;
const LEASE = "lease-one";
const RUN = "run1234567";
const CLAIM = { version: "0.1.0", want: 0, login: { ok: true, endsAt: null }, usage: null };
const IDLE = { run: null, pausedUntil: null, remove: [] };

const servers: { close(): Promise<void> }[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function serving(answer: (call: Call) => Answer | Promise<Answer>) {
  const server = await fakeTasky(answer);
  servers.push(server);
  return { ...server, tasky: createTasky({ url: server.url, token: TOKEN }) };
}

const json = (call: Call) => JSON.parse(call.body.toString("utf8"));

/** A client whose fetch gives these answers in turn, then the last one again. */
function stubbed(...answers: (Response | Error | (() => Response))[]) {
  const times: number[] = [];
  const retries: string[] = [];
  let i = 0;
  const fetch = vi.fn(async () => {
    times.push(Date.now());
    const next = answers[Math.min(i++, answers.length - 1)];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next() : next.clone();
  });
  const tasky = createTasky({ url: "https://tasky.example", token: TOKEN, fetch: fetch as unknown as typeof globalThis.fetch, onRetry: (call, why) => retries.push(`${call}: ${why}`) });
  const gaps = () => times.slice(1).map((t, n) => t - times[n]);
  return { tasky, fetch, gaps, retries };
}
const reply = (status: number, body: unknown = {}, headers?: Record<string, string>) => Response.json(body, { status, headers });

describe("calls", () => {
  it("claims with the token and a body Tasky takes", async () => {
    const t = await serving(() => ({ json: IDLE }));
    await expect(t.tasky.claim(CLAIM)).resolves.toEqual(IDLE);
    const [call] = t.calls;
    expect([call.method, call.url]).toEqual(["POST", "/api/runner/claim"]);
    expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(call.headers["content-type"]).toBe("application/json");
    expect(claimBody.parse(json(call))).toEqual(CLAIM);
  });

  it("cuts a claim's lists to what Tasky takes", async () => {
    const t = await serving(() => ({ json: IDLE }));
    const window = (name: string) => ({ window: name, percent: 1, resetsAt: null });
    await t.tasky.claim({ ...CLAIM, usage: [window(""), ...Array.from({ length: 25 }, (_, n) => window(`w${n}`))], folders: Array.from({ length: 1001 }, () => "abcdefghij") });
    const sent = claimBody.parse(json(t.calls[0]));
    expect([sent.usage!.length, sent.folders!.length]).toEqual([20, 1000]);
  });

  it("sends a run's events and finish with the lease", async () => {
    const t = await serving((call) => ({ json: call.url.endsWith("events") ? { cancel: false } : { state: "succeeded" } }));
    await expect(t.tasky.sendEvents(RUN, LEASE, { events: [] })).resolves.toEqual({ cancel: false });
    await expect(t.tasky.finish(RUN, LEASE, { outcome: "paused" })).resolves.toEqual({ state: "succeeded" });
    expect(t.calls.map((c) => [c.url, c.headers["x-lease-token"]])).toEqual([
      [`/api/runner/runs/${RUN}/events`, LEASE],
      [`/api/runner/runs/${RUN}/finish`, LEASE],
    ]);
  });

  it("reads the task and a file, and saves one", async () => {
    const t = await serving((call) => {
      if (call.url.endsWith("/task")) return { json: { name: "A task" } };
      return call.method === "GET" ? { bytes: new Uint8Array([0, 1, 255]) } : { status: 201, json: { id: "file123456" } };
    });
    await expect(t.tasky.getTask(RUN, LEASE)).resolves.toEqual({ name: "A task" });
    await expect(t.tasky.getFile(RUN, LEASE, "file123456")).resolves.toEqual(new Uint8Array([0, 1, 255]));
    await expect(t.tasky.putFile(RUN, LEASE, { id: "file123456", name: "a b&c.txt", data: new Uint8Array([7, 8]) })).resolves.toBe(false);
    const put = t.calls[2];
    expect(t.calls[1].url).toBe(`/api/runner/runs/${RUN}/files?id=file123456`);
    expect(new URL(put.url, t.url).searchParams.get("name")).toBe("a b&c.txt");
    expect(put.headers["content-length"]).toBe("2");
    expect([...put.body]).toEqual([7, 8]);
  });

  it("reports a change without a lease, and again until Tasky answers", async () => {
    let asked = 0;
    const t = await serving(() => (asked++ ? { json: { answer: "taken" } } : { status: 503, json: {} }));
    const body = { taskId: "task123456", runId: RUN, number: 7, state: "open" as const, url: "https://github.com/acme/app/pull/7", n: 1, commit: "a".repeat(40) };
    await expect(t.tasky.report(body)).resolves.toEqual({ answer: "taken" });
    expect(t.calls.map((c) => [c.method, c.url, c.headers["x-lease-token"]])).toEqual(Array(2).fill(["POST", "/api/runner/repo", undefined]));
    expect(repoReport.parse(json(t.calls[1]))).toEqual(body);
  });

  it("lists the changes to look at, and takes nothing else for an answer", async () => {
    const list = { watch: [], close: [] };
    const t = await serving(() => ({ json: list }));
    await expect(t.tasky.changes()).resolves.toEqual(list);
    expect(t.calls.map((c) => [c.method, c.url, c.headers["x-lease-token"]])).toEqual([["GET", "/api/runner/repo", undefined]]);
    const stop = new AbortController();
    const other = await serving(() => (stop.abort(), { json: { watch: [] } }));
    await expect(other.tasky.changes(stop.signal)).rejects.toThrow();
  });

  it("takes a file that is already saved as saved", async () => {
    const t = await serving(() => ({ status: 409, json: { error: "id_conflict" } }));
    await expect(t.tasky.putFile(RUN, LEASE, { id: "file123456", name: "a.txt", data: new Uint8Array([1]) })).resolves.toBe(true);
    await t.tasky.sendEvents(RUN, LEASE, { events: [] }).catch(() => undefined);
    expect(t.calls).toHaveLength(2);
  });
});

describe("refusals", () => {
  it.each([
    [401, "invalid_token", BadToken],
    [404, "not_found", TaskyError],
    [409, "too_many_files", TaskyError],
    [413, "too_large", TaskyError],
  ])("does not retry %i %s", async (status, error, type) => {
    const t = await serving(() => ({ status, json: { error } }));
    await expect(t.tasky.getTask(RUN, LEASE)).rejects.toBeInstanceOf(type);
    expect(t.calls).toHaveLength(1);
  });

  it("does not retry a finish after 409 lease_lost", async () => {
    const t = await serving(() => ({ status: 409, json: { error: "lease_lost" } }));
    await expect(t.tasky.finish(RUN, LEASE, { outcome: "paused" })).rejects.toBeInstanceOf(LeaseLost);
    expect(t.calls).toHaveLength(1);
  });

  describe("409 lease_lost for the task or a file", () => {
    const FILE = { id: "file123456", name: "a.txt", data: new Uint8Array([1]) };
    const calls: [string, (t: Tasky) => Promise<unknown>][] = [
      ["getTask", (t) => t.getTask(RUN, LEASE)],
      ["getFile", (t) => t.getFile(RUN, LEASE, FILE.id)],
      ["putFile", (t) => t.putFile(RUN, LEASE, FILE)],
    ];
    const isEvents = (call: Call) => call.url.endsWith("/events");
    const lost = { status: 409, json: { error: "lease_lost" } };

    it.each(calls)("%s takes a requeued run back with empty events and tries once more", async (_, go) => {
      let back = false;
      const t = await serving((call) => (isEvents(call) ? ((back = true), { json: { cancel: false } }) : back ? { json: { name: "x", id: "y" } } : lost));
      await go(t.tasky);
      expect(t.calls.map(isEvents)).toEqual([false, true, false]);
      expect(json(t.calls[1])).toEqual({ events: [] });
    });

    it.each(calls)("%s gives up when the run is someone else's", async (_, go) => {
      const t = await serving(() => lost);
      await expect(go(t.tasky)).rejects.toBeInstanceOf(LeaseLost);
      await expect(go(t.tasky)).rejects.toBeInstanceOf(LeaseLost);
      expect(t.calls.map(isEvents)).toEqual([false, true]);
    });

    it.each(calls)("%s of a cancelled run fails in its own way, and the run can still be finished", async (_, go) => {
      const t = await serving((call) => (isEvents(call) ? { json: { cancel: true } } : call.url.endsWith("/finish") ? { json: { state: "canceled" } } : lost));
      const error = await go(t.tasky).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RunCanceled);
      expect(error).not.toBeInstanceOf(LeaseLost);
      expect(t.calls).toHaveLength(2);
      await expect(t.tasky.finish(RUN, LEASE, { outcome: "canceled" })).resolves.toEqual({ state: "canceled" });
    });
  });

  it("sees a cancel that comes between the events and the second try", async () => {
    let asked = 0;
    const t = await serving((call) => (call.url.endsWith("/events") ? { json: { cancel: asked++ > 0 } } : { status: 409, json: { error: "lease_lost" } }));
    await expect(t.tasky.getTask(RUN, LEASE)).rejects.toBeInstanceOf(RunCanceled);
    expect(t.calls).toHaveLength(4);
  });

  it("gives a file up when Tasky keeps failing: a download after 2 minutes, an upload after 10", async () => {
    vi.useFakeTimers();
    const s = stubbed(() => reply(500));
    const results: unknown[] = [];
    void s.tasky.getFile(RUN, LEASE, "file123456").catch((e: unknown) => results.push(e));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(results).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(results[0]).toBeInstanceOf(Unreachable);
    void s.tasky.putFile(RUN, LEASE, { id: "file123456", name: "a", data: new Uint8Array([1]) }).catch((e: unknown) => results.push(e));
    await vi.advanceTimersByTimeAsync(540_000);
    expect(results).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(results[1]).toBeInstanceOf(Unreachable);
    // Nothing of the kind for a finish.
    void s.tasky.finish(RUN, LEASE, { outcome: "paused" }).catch((e: unknown) => results.push(e));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(results).toHaveLength(2);
  });

  it("says nothing of the address, the token or the body in an error or a retry", async () => {
    vi.useFakeTimers();
    const s = stubbed(reply(403, { error: `Bearer ${TOKEN} https://tasky.example` }), reply(403, { error: "forbidden" }));
    const failed = s.tasky.getTask(RUN, LEASE).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(((await failed) as TaskyError).message).toBe("Tasky answered 403 (forbidden)");
    expect(s.retries).toEqual(["task: HTTP 403"]);
  });

  it("does not follow a redirect", async () => {
    const t = await serving(() => ({ status: 302, headers: { location: "http://127.0.0.1:9/" } }));
    await expect(t.tasky.getTask(RUN, LEASE)).rejects.toMatchObject({ status: 302 });
  });

  it("sends nothing more with a lost lease, not even a call that was waiting to try again", async () => {
    vi.useFakeTimers();
    const s = stubbed(reply(500), reply(409, { error: "lease_lost" }));
    const waiting = expect(s.tasky.finish(RUN, LEASE, { outcome: "paused" })).rejects.toBeInstanceOf(LeaseLost);
    await expect(s.tasky.sendEvents(RUN, LEASE, { events: [] })).rejects.toBeInstanceOf(LeaseLost);
    await vi.advanceTimersByTimeAsync(60_000);
    await waiting;
    await expect(s.tasky.getTask(RUN, LEASE)).rejects.toBeInstanceOf(LeaseLost);
    expect(s.fetch).toHaveBeenCalledTimes(2);
  });
});

describe("memory", () => {
  // AbortSignal.any keeps a little of every composite of a signal that lives as long as the process (Node 22).
  it("builds no composite signal, so a long-lived one keeps nothing of a call", async () => {
    const any = vi.spyOn(AbortSignal, "any");
    const s = stubbed(reply(200, IDLE), reply(200, { cancel: false }));
    const process = new AbortController();
    await s.tasky.claim(CLAIM, process.signal);
    await s.tasky.sendEvents(RUN, LEASE, { events: [] }, process.signal);
    expect(any).not.toHaveBeenCalled();
    any.mockRestore();
  });

  it("leaves no listener on the caller's signal", async () => {
    const s = stubbed(reply(200, { name: "A task" }));
    const process = new AbortController();
    const added = vi.spyOn(process.signal, "addEventListener");
    const removed = vi.spyOn(process.signal, "removeEventListener");
    await s.tasky.getTask(RUN, LEASE, process.signal);
    expect(removed.mock.calls.length).toBe(added.mock.calls.length);
  });

  it("still ends a request on its way when the caller's signal aborts", async () => {
    const stop = new AbortController();
    const t = await serving(() => {
      stop.abort(new Error("enough"));
      return new Promise<Answer>(() => {});
    });
    await expect(t.tasky.finish(RUN, LEASE, { outcome: "paused" }, stop.signal)).rejects.toThrow("enough");
  });
});

describe("retries", () => {
  it("retries 503, waiting longer each time, up to 30 s", async () => {
    vi.useFakeTimers();
    const s = stubbed(...Array.from({ length: 7 }, () => reply(503)), reply(200, { state: "queued" }));
    const done = s.tasky.finish(RUN, LEASE, { outcome: "paused" });
    await vi.advanceTimersByTimeAsync(200_000);
    await expect(done).resolves.toEqual({ state: "queued" });
    expect(s.gaps()).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(s.retries[0]).toBe("finish: HTTP 503");
  });

  it("keeps a finish through an hour without Tasky", async () => {
    vi.useFakeTimers();
    let back = false;
    const s = stubbed(() => {
      if (!back) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      return reply(200, { state: "succeeded" });
    });
    const done = s.tasky.finish(RUN, LEASE, { outcome: "completed", summary: "Done", files: [] });
    await vi.advanceTimersByTimeAsync(3_600_000);
    back = true;
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(done).resolves.toEqual({ state: "succeeded" });
    expect(s.retries[0]).toBe("finish: ECONNREFUSED");
  });

  it.each([
    ["seconds", () => "45"],
    ["a date", () => new Date(Date.now() + 45_000).toUTCString()],
  ])("waits as long as retry-after says, in %s", async (_, value) => {
    vi.useFakeTimers({ now: new Date("2027-01-01T00:00:00Z") });
    const s = stubbed(reply(429, { error: "rate_limited" }, { "retry-after": value() }), reply(200, IDLE));
    const done = s.tasky.claim(CLAIM);
    await vi.advanceTimersByTimeAsync(45_000);
    await done;
    expect(s.gaps()).toEqual([45_000]);
  });

  it("gives up on an answer after 30 s and tries again", async () => {
    vi.useFakeTimers();
    let hung = 0;
    const fetch = async (_: unknown, init?: RequestInit) => {
      if (hung++) return reply(200, IDLE);
      return new Promise<Response>((_, fail) => init!.signal!.addEventListener("abort", () => fail(init!.signal!.reason)));
    };
    const tasky = createTasky({ url: "https://tasky.example", token: TOKEN, fetch: fetch as typeof globalThis.fetch });
    const done = tasky.claim(CLAIM);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(hung).toBe(1);
    await vi.advanceTimersByTimeAsync(1_001);
    await expect(done).resolves.toEqual(IDLE);
  });

  it.each<[string, (t: Tasky) => Promise<unknown>, () => Response]>([
    ["download", (t) => t.getFile(RUN, LEASE, "file123456"), () => new Response("bytes")],
    ["upload", (t) => t.putFile(RUN, LEASE, { id: "file123456", name: "a.bin", data: new Uint8Array([1]) }), () => reply(201, { id: "file123456" })],
  ])("gives a file %s 5 minutes: 25 MiB at under 1 Mbit/s", async (_, call, ok) => {
    vi.useFakeTimers();
    let aborted = 0;
    const fetch = async (_: unknown, init?: RequestInit) =>
      new Promise<Response>((done, fail) => {
        setTimeout(() => done(ok()), 240_000);
        init!.signal!.addEventListener("abort", () => (aborted++, fail(init!.signal!.reason)));
      });
    const done = call(createTasky({ url: "https://tasky.example", token: TOKEN, fetch: fetch as typeof globalThis.fetch }));
    await vi.advanceTimersByTimeAsync(240_000);
    await done;
    expect(aborted).toBe(0);
  });

  it("stops retrying when the caller's signal aborts", async () => {
    vi.useFakeTimers();
    const s = stubbed(reply(503));
    const stop = new AbortController();
    const done = expect(s.tasky.finish(RUN, LEASE, { outcome: "paused" }, stop.signal)).rejects.toThrow("enough");
    await vi.advanceTimersByTimeAsync(10_000);
    stop.abort(new Error("enough"));
    await done;
    const calls = s.fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(s.fetch).toHaveBeenCalledTimes(calls);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("lets a claim that is on its way finish when told to stop, since it may carry a run", async () => {
    const stop = new AbortController();
    const t = await serving(() => {
      stop.abort();
      return { json: IDLE };
    });
    await expect(t.tasky.claim(CLAIM, stop.signal)).resolves.toEqual(IDLE);
  });

  it("does not try a claim again once told to stop", async () => {
    vi.useFakeTimers();
    const s = stubbed(reply(503));
    const stop = new AbortController();
    const done = expect(s.tasky.claim(CLAIM, stop.signal)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    await done;
    expect(s.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("answers that are not Tasky's", () => {
  const page = (status: number) => new Response("<html>Sign in to the network</html>", { status });

  it.each([401, 403, 404, 408, 409, 413, 400])("keeps a finish through a proxy's %i", async (status) => {
    vi.useFakeTimers();
    const s = stubbed(page(status), page(status), reply(200, { state: "succeeded" }));
    const done = s.tasky.finish(RUN, LEASE, { outcome: "paused" });
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(done).resolves.toEqual({ state: "succeeded" });
    expect(s.gaps()).toEqual([1000, 2000]);
  });

  it("retries a 408 whatever its body", async () => {
    vi.useFakeTimers();
    const s = stubbed(reply(408, { error: "timeout" }), reply(200, { state: "succeeded" }));
    const done = s.tasky.finish(RUN, LEASE, { outcome: "paused" });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(done).resolves.toEqual({ state: "succeeded" });
  });

  it.each([
    ["a page", () => page(200)],
    ["someone else's JSON", () => reply(200, {})],
    ["null", () => reply(200, null)],
  ])("does not take %s with status 200 for an answer, and keeps the finish until Tasky is back", async (_, wrong) => {
    vi.useFakeTimers();
    let back = false;
    const s = stubbed(() => (back ? reply(200, { state: "succeeded" }) : wrong()));
    const done = s.tasky.finish(RUN, LEASE, { outcome: "paused" });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(s.gaps().slice(0, 7)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(s.gaps().at(-1)).toBe(30_000);
    expect(s.retries[0]).toBe("finish: bad answer");
    back = true;
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(done).resolves.toEqual({ state: "succeeded" });
  });

  it.each<[string, (t: Tasky, signal: AbortSignal) => Promise<unknown>]>([
    ["claim", (t, signal) => t.claim(CLAIM, signal)],
    ["events", (t, signal) => t.sendEvents(RUN, LEASE, { events: [] }, signal)],
    ["task", (t, signal) => t.getTask(RUN, LEASE, signal)],
    ["upload", (t, signal) => t.putFile(RUN, LEASE, { id: "file123456", name: "a.txt", data: new Uint8Array([1]) }, signal)],
  ])("checks the answer to %s", async (name, call) => {
    vi.useFakeTimers();
    const s = stubbed(page(200));
    // A claim is stopped, the other calls end with their signal.
    const stop = new AbortController();
    const ended = expect(call(s.tasky, stop.signal)).rejects.toThrow("enough");
    await vi.advanceTimersByTimeAsync(1_000);
    stop.abort(new Error("enough"));
    await ended;
    expect(s.retries[0]).toBe(`${name}: bad answer`);
  });
});

describe("sizes", () => {
  const events = async (list: RunEvent[], extra = {}) => {
    const t = await serving(() => ({ json: { cancel: false } }));
    await t.tasky.sendEvents(RUN, LEASE, { events: list, ...extra });
    for (const call of t.calls) expect(call.body.length).toBeLessThanOrEqual(1024 * 1024);
    return t.calls.map((c) => eventsBody.parse(json(c)));
  };

  it("splits events over calls of at most 64 and 1 MiB", async () => {
    const small = await events(Array.from({ length: 130 }, (_, n) => ({ seq: n + 1, kind: "note", payload: { text: "hi" } })));
    expect(small.map((b) => b.events.length)).toEqual([64, 64, 2]);
    const big = await events(Array.from({ length: 64 }, (_, n) => ({ seq: n + 1, kind: "message", payload: { text: "é".repeat(20_000) } })));
    expect(big.length).toBeGreaterThan(1);
    expect(big.flatMap((b) => b.events.map((e) => e.seq))).toEqual(Array.from({ length: 64 }, (_, n) => n + 1));
  });

  it("cancels when any of the calls says so", async () => {
    let n = 0;
    const t = await serving(() => ({ json: { cancel: n++ === 0 } }));
    const many = Array.from({ length: 65 }, (_, i): RunEvent => ({ seq: i + 1, kind: "note", payload: { text: "x" } }));
    await expect(t.tasky.sendEvents(RUN, LEASE, { events: many })).resolves.toEqual({ cancel: true });
  });

  it("brings what Tasky would refuse within its limit", async () => {
    const [body] = await events(
      [
        { seq: 1, kind: "tool", payload: { toolId: "é".repeat(300), label: "l".repeat(300), detail: "d".repeat(3000), state: "done" } },
        { seq: 2, kind: "file", payload: { name: "n".repeat(600), fileId: "", reason: "r".repeat(600) } },
        { seq: 3, kind: "message", payload: { text: "t".repeat(30_000) } },
      ],
      { sessionId: "s".repeat(201), remote: { state: "connected", sessionId: "", url: "http://claude.ai/x" }, usage: { sessionId: "é", usd: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } },
    );
    expect(body.events).toHaveLength(3);
    expect(body).toMatchObject({ remote: { state: "connected" } });
    expect(Object.keys(body).sort()).toEqual(["events", "remote"]);
    expect(body.remote).toEqual({ state: "connected" });
  });

  const finished = async (body: FinishBody) => {
    const t = await serving(() => ({ json: { state: "succeeded" } }));
    await t.tasky.finish(RUN, LEASE, body);
    return finishBody.parse(json(t.calls[0]));
  };

  it("sends what the run used, in whole numbers", async () => {
    const used = { turns: 3, seconds: 12.6 };
    expect(await finished({ outcome: "paused", used })).toMatchObject({ used: { turns: 3, seconds: 13 } });
    expect((await events([], { used }))[0]).toMatchObject({ used: { turns: 3, seconds: 13 } });
  });

  it("sends the first 50 files and 10 questions, and the end of an error", async () => {
    const files = Array.from({ length: 51 }, (_, n) => `f${n}`);
    expect(await finished({ outcome: "completed", summary: "s", files })).toMatchObject({ files: files.slice(0, 50) });
    const questions = Array.from({ length: 11 }, (_, n) => `q${n}`);
    expect(await finished({ outcome: "needs_input", summary: "s", questions })).toMatchObject({ questions: questions.slice(0, 10) });
    const failed = await finished({ outcome: "failed", code: "claude_error", message: `${"x".repeat(3000)}the end`, retryable: false });
    expect(failed.outcome === "failed" && failed.message.endsWith("the end") && failed.message.length).toBe(2000);
  });

  it("cuts the ends of a repository run to size", async () => {
    const x = "x".repeat(30_000);
    expect(await finished({ outcome: "changes", number: 7, summary: x, cause: "ci", feedback: x })).toMatchObject({ summary: x.slice(0, 20_000), feedback: x.slice(0, 20_000) });
    const files = ["a\0", ...Array.from({ length: 51 }, (_, n) => `f${n}`)];
    expect(await finished({ outcome: "blocked", summary: x, reason: x, files })).toMatchObject({ reason: x.slice(0, 2000), files: files.slice(1, 51) });
  });

  it("sends only the repositories Tasky takes", async () => {
    const t = await serving(() => ({ json: { run: null, pausedUntil: null, remove: [] } }));
    const repos = ["a b\0", ...Array.from({ length: 21 }, (_, n) => `o/r${n}`)];
    await t.tasky.claim({ version: "1", want: 0, login: { ok: true, endsAt: null }, usage: null, repos });
    expect(claimBody.parse(json(t.calls[0])).repos).toEqual(repos.slice(1, 21));
  });

  it("sends needs_input without a question as a bad result", async () => {
    expect(await finished({ outcome: "needs_input", summary: "s", questions: [], sessionId: "abc" })).toMatchObject({ outcome: "failed", code: "bad_result", retryable: false, sessionId: "abc" });
  });
});

describe("after a 400", () => {
  const usage = { sessionId: "abc", usd: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
  const done: FinishBody = { used: { turns: 1, seconds: 2 }, outcome: "completed", summary: "Done", files: ["file123456"], usage, sessionId: "abc" };

  it("sends a finish again without usage, session and files", async () => {
    let n = 0;
    const t = await serving(() => (n++ ? { json: { state: "succeeded" } } : { status: 400, json: { error: "invalid" } }));
    await expect(t.tasky.finish(RUN, LEASE, done)).resolves.toEqual({ state: "succeeded" });
    expect(json(t.calls[1])).toEqual({ outcome: "completed", summary: "Done", files: [] });
  });

  it("then fails the run as a bad result, never sending a body twice", async () => {
    let n = 0;
    const t = await serving(() => (n++ < 2 ? { status: 400, json: { error: "invalid" } } : { json: { state: "failed" } }));
    await expect(t.tasky.finish(RUN, LEASE, done)).resolves.toEqual({ state: "failed" });
    expect(t.calls).toHaveLength(3);
    expect(finishBody.parse(json(t.calls[2]))).toMatchObject({ outcome: "failed", code: "bad_result", retryable: false });
  });

  it("skips the second try when there is nothing to leave out, and gives up in the end", async () => {
    const t = await serving(() => ({ status: 400, json: { error: "invalid" } }));
    await expect(t.tasky.finish(RUN, LEASE, { outcome: "paused" })).rejects.toMatchObject({ status: 400 });
    expect(t.calls.map((c) => json(c).outcome)).toEqual(["paused", "failed"]);
  });

  it("drops a refused batch of events and says so in a note", async () => {
    let n = 0;
    const t = await serving(() => (n++ ? { json: { cancel: true } } : { status: 400, json: { error: "invalid" } }));
    const batch: RunEvent[] = [5, 6].map((seq) => ({ seq, kind: "message", payload: { text: "secret plan" } }));
    await expect(t.tasky.sendEvents(RUN, LEASE, { events: batch, usage })).resolves.toEqual({ cancel: true });
    const note = eventsBody.parse(json(t.calls[1]));
    expect(note).toEqual({ events: [{ seq: 5, kind: "note", payload: { text: "Tasky refused 2 events, so they are missing here." } }] });
  });

  it("sends the other batches when a note is refused too", async () => {
    let n = 0;
    const t = await serving(() => (n++ < 2 ? { status: 400, json: { error: "invalid" } } : { json: { cancel: true } }));
    const many = Array.from({ length: 65 }, (_, i): RunEvent => ({ seq: i + 1, kind: "note", payload: { text: "x" } }));
    await expect(t.tasky.sendEvents(RUN, LEASE, { events: many })).resolves.toEqual({ cancel: true });
    expect(t.calls).toHaveLength(3);
    expect(json(t.calls[2]).events).toEqual([many[64]]);
  });

  it("says so when even an empty renewal is refused", async () => {
    const t = await serving(() => ({ status: 400, json: { error: "invalid" } }));
    await expect(t.tasky.sendEvents(RUN, LEASE, { events: [] })).rejects.toMatchObject({ status: 400 });
    expect(t.calls).toHaveLength(1);
  });

  it("renews the lease without what was refused", async () => {
    let n = 0;
    const t = await serving(() => (n++ ? { json: { cancel: false } } : { status: 400, json: { error: "invalid" } }));
    await expect(t.tasky.sendEvents(RUN, LEASE, { events: [], usage })).resolves.toEqual({ cancel: false });
    expect(json(t.calls[1])).toEqual({ events: [] });
  });
});
