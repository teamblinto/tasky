import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventsBody, EventsReply, RunJob } from "../../lib/runner.ts";
import { createOutbox } from "../src/outbox.ts";
import { createSpool, type Claim } from "../src/spool.ts";
import { BadToken, LeaseLost, TaskyError, type NewEvent } from "../src/tasky.ts";

let dir: string;
const claims: Claim[] = [];
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tasky-outbox-"));
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  for (const claim of claims.splice(0)) claim.release();
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const say = (text: string): NewEvent => ({ kind: "message", payload: { text } });
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function setup(answer: (body: EventsBody, n: number) => EventsReply | Promise<EventsReply> = () => ({ cancel: false })) {
  const sent: { at: number; seqs: number[]; body: EventsBody }[] = [];
  let going = 0;
  const log: string[] = [];
  const onCancel = vi.fn();
  const onLost = vi.fn();
  const sendEvents = vi.fn(async (_run: string, _lease: string, body: EventsBody, signal?: AbortSignal) => {
    expect(++going).toBe(1);
    sent.push({ at: performance.now(), seqs: body.events.map((e) => e.seq), body });
    try {
      return await Promise.race([
        answer(body, sent.length),
        new Promise<never>((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason))),
      ]);
    } finally {
      going--;
    }
  });
  const claim = createSpool({ dir, log: (line) => log.push(line) }).claim({ id: "run1234567", taskId: "task123456", lease: "lease", attempt: 1, nextSeq: 7, next: { kind: "start", text: "" } } as RunJob);
  claims.push(claim);
  const box = createOutbox({ claim, tasky: { sendEvents }, used: () => ({ turns: 3, seconds: 4 }), onCancel, onLost, log: (line) => log.push(line) });
  return { box, claim, sent, log, onCancel, onLost };
}

describe("the outbox", () => {
  it("gathers events for a second and numbers them from the job's", async () => {
    const { box, sent } = setup();
    box.open();
    box.add(say("a"));
    await pass(400);
    box.add(say("b"));
    await pass(599);
    expect(sent).toEqual([]);
    await pass(1);
    expect(sent.map((s) => [s.at, s.seqs])).toEqual([[1000, [7, 8]]]);
    expect(sent[0].body.used).toEqual({ turns: 3, seconds: 4 });
    box.abandon();
  });

  it("doesn't wait with 64 events, or with a MiB", async () => {
    const { box, sent } = setup();
    box.open();
    for (let n = 0; n < 70; n++) box.add(say("a"));
    await pass(0);
    expect(sent.map((s) => s.seqs.length)).toEqual([64]);
    await pass(1000);
    expect(sent.map((s) => s.seqs.length)).toEqual([64, 6]);
    // A text is cut at 20,000 characters.
    for (let n = 0; n < 55; n++) box.add(say("x".repeat(30_000)));
    await pass(250);
    expect(sent.slice(2).map((s) => s.seqs.length)).toEqual([52]);
    expect(sent[2].body.events[0].payload).toEqual({ text: "x".repeat(20_000) });
    box.abandon();
  });

  it("renews the lease every 5 s of silence", async () => {
    const { box, sent } = setup();
    await pass(15_000);
    expect(sent.map((s) => [s.at, s.seqs])).toEqual([5000, 10_000, 15_000].map((at) => [at, []]));
    box.abandon();
  });

  it("holds events until Claude has accepted the message, but gives the session at once", async () => {
    const { box, sent } = setup();
    box.add(say("a"));
    box.session("s1");
    await pass(0);
    expect(sent.map((s) => [s.seqs, s.body.sessionId])).toEqual([[[], "s1"]]);
    await pass(5000);
    expect(sent[1].seqs).toEqual([]);
    box.open();
    await pass(1000);
    expect(sent[2].seqs).toEqual([7]);
    expect(sent.slice(1).map((s) => s.body.sessionId)).toEqual([undefined, undefined]);
    box.abandon();
  });

  it("tells the link to the Claude app at once, and never loses it to a later state", async () => {
    const answers: ((reply: EventsReply) => void)[] = [];
    const { box, sent } = setup(() => new Promise((done) => answers.push(done)));
    box.remote({ state: "unavailable" });
    await pass(0);
    box.remote({ state: "connected", sessionId: "cse_1", url: "https://claude.ai/code/session_1" });
    box.remote({ state: "off" });
    answers[0]({ cancel: false });
    await pass(0);
    answers[1]({ cancel: false });
    await pass(0);
    expect(sent.map((s) => [s.at, s.body.remote])).toEqual([
      [0, { state: "unavailable" }],
      [0, { state: "off", sessionId: "cse_1", url: "https://claude.ai/code/session_1" }],
    ]);
    box.abandon();
  });

  it("tells the last state also when it closes, with the last events in one call", async () => {
    const { box, sent } = setup();
    box.remote({ state: "off" });
    await box.close();
    expect(sent.map((s) => [s.seqs, s.body.remote])).toEqual([[[], { state: "off" }]]);

    const more = setup();
    more.box.open();
    more.box.add(say("a"));
    more.box.remote({ state: "off" });
    await more.box.close();
    expect(more.sent.map((s) => [s.seqs, s.body.remote])).toEqual([[[7], { state: "off" }]]);
  });

  it("tells what was used with every call once Claude has answered, also in silence", async () => {
    const { box, sent } = setup();
    await pass(5000);
    box.open();
    await pass(5000);
    expect(sent.map((s) => [s.seqs, s.body.used])).toEqual([[[], undefined], [[], { turns: 3, seconds: 4 }]]);
    box.abandon();
  });

  it("never sends what Claude did before it accepted the message, if it never did", async () => {
    const { box, sent } = setup();
    box.add(say("a"));
    await box.close();
    expect(sent).toEqual([]);
  });

  it("sends all that is left when it closes, in order, one call at a time", async () => {
    const { box, sent } = setup(() => new Promise((done) => setTimeout(() => done({ cancel: false }), 3000)));
    box.open();
    for (let n = 0; n < 150; n++) box.add(say("a"));
    let closed = false;
    void box.close().then(() => (closed = true));
    await pass(8999);
    expect(closed).toBe(false);
    await pass(1);
    expect(closed).toBe(true);
    expect(sent.flatMap((s) => s.seqs)).toEqual(Array.from({ length: 150 }, (_, n) => n + 7));
    box.add(say("too late"));
    await pass(60_000);
    expect(sent.length).toBe(3);
  });

  it("sends a backlog bit by bit, so that other runs can still call", async () => {
    const { box, sent } = setup();
    box.open();
    for (let n = 0; n < 200; n++) box.add(say("a"));
    void box.close();
    await pass(1000);
    expect(sent.map((s) => [s.at, s.seqs.length])).toEqual([[0, 64], [250, 64], [500, 64], [750, 8]]);
  });

  it("has every event in the file before it is sent, and Tasky's answer too", async () => {
    const answers: ((reply: EventsReply) => void)[] = [];
    const { box, claim } = setup(() => new Promise((done) => answers.push(done)));
    const onDisk = () => createSpool({ dir, log: () => {} }).left().map((c) => [...c.unsent()].map((e) => e.seq))[0];
    box.open();
    box.add(say("a"));
    expect(onDisk()).toEqual([7]);
    await pass(1000);
    box.add(say("b"));
    answers[0]({ cancel: false });
    await pass(0);
    expect(onDisk()).toEqual([8]);
    // The next call never gets an answer.
    await pass(1000);
    box.abandon();
    await box.close();
    expect([claim.waiting(), onDisk()]).toEqual([1, [8]]);
  });

  it("tells when Tasky last answered", async () => {
    const { box } = setup((_, n) => (n === 1 ? { cancel: false } : new Promise(() => {})));
    expect(box.answeredAt()).toBe(-Infinity);
    await pass(60_000);
    expect(box.answeredAt()).toBe(5000);
    box.abandon();
  });

  it("tells of a cancel, and keeps the lease until the finish", async () => {
    const { box, sent, onCancel } = setup(() => ({ cancel: true }));
    await pass(5000);
    expect(onCancel).toHaveBeenCalled();
    await pass(5000);
    expect(sent.length).toBe(2);
    box.abandon();
  });

  it.each([new LeaseLost(), new TaskyError(404, "not_found")])("sends nothing more after %s", async (error) => {
    const { box, claim, sent, onLost } = setup(() => Promise.reject(error));
    await pass(60_000);
    expect(onLost).toHaveBeenCalledOnce();
    expect(claim.state.lost).toBe(true);
    await box.close();
    expect(sent.length).toBe(1);
  });

  it("keeps the events while the token is refused, for 10 minutes", async () => {
    const { box, sent, onLost } = setup((_, n) => (n < 4 ? Promise.reject(new BadToken()) : { cancel: false }));
    box.open();
    box.add(say("a"));
    await pass(91_000);
    expect(sent.map((s) => [s.at, s.seqs])).toEqual([1000, 31_000, 61_000, 91_000].map((at) => [at, [7]]));
    expect(onLost).not.toHaveBeenCalled();
    box.abandon();

    const never = setup(() => Promise.reject(new BadToken()));
    await pass(620_000);
    expect(never.onLost).toHaveBeenCalledOnce();
    // The run is still this runner's: the next start may have a better token.
    expect(never.claim.state.lost).toBeUndefined();
    never.claim.release();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops what Tasky refuses, says so without its text, and goes on", async () => {
    const { box, sent, log, onLost } = setup((_, n) => (n === 1 ? Promise.reject(new TaskyError(413, "too_large")) : { cancel: false }));
    box.open();
    box.add(say("secret text"));
    await pass(1000);
    box.add(say("b"));
    await pass(1000);
    expect(sent.map((s) => s.seqs)).toEqual([[7], [8]]);
    expect(log.join()).toContain("run1234567");
    expect(log.join()).not.toContain("secret");
    expect(onLost).not.toHaveBeenCalled();
    box.abandon();
  });

  it("waits a second between tries when the events can't be read, also at the end", async () => {
    const { box, claim, sent } = setup((_, n) => {
      if (n > 50) throw new Error("far too many calls");
      return { cancel: false };
    });
    const batch = vi.spyOn(claim, "batch").mockReturnValue([]);
    box.open();
    box.add(say("a"));
    const closed = box.close();
    await pass(4500);
    expect(sent.map((s) => s.at)).toEqual([0, 1000, 2000, 3000, 4000]);
    batch.mockRestore();
    await pass(1000);
    await closed;
    expect(sent.flatMap((s) => s.seqs)).toEqual([7]);
  });
});
