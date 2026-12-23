import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventsBody, EventsReply } from "../../lib/runner.ts";
import { createOutbox, type NewEvent } from "../src/outbox.ts";
import { BadToken, LeaseLost, TaskyError } from "../src/tasky.ts";

beforeEach(() => void vi.useFakeTimers({ now: 0 }));
afterEach(() => void vi.useRealTimers());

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
  const box = createOutbox({ job: { id: "run1234567", lease: "lease", nextSeq: 7 }, tasky: { sendEvents }, used: () => ({ turns: 3, seconds: 4 }), onCancel, onLost, log: (line) => log.push(line) });
  return { box, sent, log, onCancel, onLost };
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
    box.add(say("x".repeat(1024 * 1024)));
    await pass(0);
    expect(sent.length).toBe(3);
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

  it("says when there is room again", async () => {
    let answer: (reply: EventsReply) => void = () => {};
    const { box } = setup(() => new Promise((done) => (answer = done)));
    box.open();
    for (let n = 0; n < 255; n++) box.add(say("a"));
    await box.room();
    box.add(say("a"));
    let room = false;
    void box.room().then(() => (room = true));
    await pass(60_000);
    expect([room, box.full()]).toEqual([false, true]);
    answer({ cancel: false });
    await pass(0);
    expect([room, box.full()]).toEqual([true, false]);
    box.abandon();
  });

  it("lets nobody wait for room any more once it is over", async () => {
    const { box } = setup(() => new Promise(() => {}));
    box.open();
    for (let n = 0; n < 300; n++) box.add(say("a"));
    const room = box.room();
    await pass(1000);
    box.abandon();
    await room;
    await box.close();
    expect(vi.getTimerCount()).toBe(0);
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
    const { box, sent, onLost } = setup(() => Promise.reject(error));
    await pass(60_000);
    expect(onLost).toHaveBeenCalledOnce();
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
});
