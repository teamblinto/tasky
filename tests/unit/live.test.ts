// Client live updates (lib/live.ts): a burst of events within 100 ms is one
// refetch, our own tab's events are skipped, and a refetch waits while a
// drag or a focused field is active, then runs once it ends.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { latestReads, liveQueue, type LiveEvent, type Refetch } from "@/lib/live";

const ev = (type: string, tab: string | null = "them"): LiveEvent => ({ type, id: "p8w4n1zr6t", op: "upd", tab });

function setup() {
  const calls: Refetch[] = [];
  let busy = false;
  const live = liveQueue({ tab: "mine", busy: () => busy, refetch: async (what) => void calls.push(what) });
  return { calls, live, setBusy: (b: boolean) => (busy = b) };
}

describe("liveQueue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("coalesces a burst into one refetch after 100 ms", async () => {
    const { calls, live } = setup();
    live.push(ev("project"));
    await vi.advanceTimersByTimeAsync(60);
    live.push(ev("space"));
    live.push(ev("folder"));
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(40);
    expect(calls).toEqual(["places"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual(["places"]);
  });

  it("an access event, a reconnect or an unknown type makes the burst a full snapshot", async () => {
    const { calls, live } = setup();
    live.push(ev("project"));
    live.push(ev("access"));
    live.push(ev("project"));
    await vi.advanceTimersByTimeAsync(100);
    live.resync();
    await vi.advanceTimersByTimeAsync(100);
    live.push(ev("sprint"));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["snapshot", "snapshot", "snapshot"]);
  });

  it("task events refetch the changed tasks by id, after the places part; a snapshot covers both", async () => {
    const { calls, live } = setup();
    live.push({ type: "task", id: "a", op: "upd", tab: "them" });
    live.push({ type: "task", id: "b", op: "new", tab: "them" });
    live.push({ type: "task", id: "a", op: "upd", tab: "them" });
    live.push(ev("project"));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["places", { tasks: ["a", "b"] }, { details: ["a", "b"] }]);
    live.push({ type: "task", id: "c", op: "del", tab: "them" });
    live.push(ev("access"));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls.slice(3)).toEqual(["snapshot", { details: ["c"] }]);
    live.push({ type: "task", id: "d", op: "upd", tab: "mine" });
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(5);
  });

  it("reads tasks it is asked to in turn with the events' refetches, so an older answer can't land last", async () => {
    const calls: Refetch[] = [];
    const answers: (() => void)[] = [];
    const live = liveQueue({ tab: "mine", busy: () => false, refetch: (what) => new Promise((resolve) => (calls.push(what), answers.push(resolve))) });
    live.reread(["a", "b"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([{ tasks: ["a", "b"] }]);
    live.push({ type: "task", id: "a", op: "upd", tab: "them" });
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(1);
    answers[0]();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.slice(1)).toEqual([{ details: ["a", "b"] }]);
    answers[1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.slice(2)).toEqual([{ tasks: ["a"] }]);
  });

  it("skips events our own tab caused", async () => {
    const { calls, live } = setup();
    live.push(ev("project", "mine"));
    live.push(ev("access", "mine"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
    live.push(ev("project", null));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["places"]);
  });

  it("holds the refetch while busy (drag, focused field), then flushes once", async () => {
    const { calls, live, setBusy } = setup();
    setBusy(true);
    live.push(ev("project"));
    await vi.advanceTimersByTimeAsync(100);
    live.push(ev("access"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toEqual([]);
    setBusy(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["snapshot"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual(["snapshot"]);
  });

  it("runs refetches one at a time, in order", async () => {
    const order: string[] = [];
    let release!: () => void;
    const live = liveQueue({
      tab: "mine",
      busy: () => false,
      refetch: async (what) => {
        order.push(`start ${what}`);
        if (what === "places") await new Promise<void>((r) => (release = r));
        order.push(`end ${what}`);
      },
    });
    live.push(ev("project"));
    await vi.advanceTimersByTimeAsync(100);
    live.resync();
    await vi.advanceTimersByTimeAsync(100);
    expect(order).toEqual(["start places"]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["start places", "end places", "start snapshot", "end snapshot"]);
  });

  it("stop() drops what's queued", async () => {
    const { calls, live } = setup();
    live.push(ev("project"));
    live.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
  });

  it("comment events (carrying the task id) refetch only that task's detail", async () => {
    const { calls, live } = setup();
    live.push({ type: "comment", id: "a", op: "new", tab: "them" });
    live.push({ type: "comment", id: "a", op: "upd", tab: "them" });
    live.push({ type: "comment", id: "b", op: "del", tab: "mine" });
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual([{ details: ["a"] }]);
  });
});

describe("liveQueue: inbox events (Phase 10)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("an inbox event re-reads the Inbox only; with a full snapshot in the burst, the snapshot covers it", async () => {
    const { calls, live } = setup();
    live.push(ev("inbox"));
    live.push(ev("inbox"));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["inbox"]);
    live.push(ev("inbox"));
    live.push(ev("access"));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["inbox", "snapshot"]);
  });
});

describe("liveQueue: run events", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("calls `run` at once, even while busy, and refetches nothing", async () => {
    const calls: Refetch[] = [];
    const runs: string[] = [];
    const live = liveQueue({ tab: "mine", busy: () => true, refetch: async (what) => void calls.push(what), run: (id) => void runs.push(id) });
    live.push(ev("run"));
    live.push(ev("run", "mine"));
    expect(runs).toEqual(["p8w4n1zr6t"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
  });

  it("without a `run` callback the event is ignored, not turned into a snapshot", async () => {
    const { calls, live } = setup();
    live.push(ev("run"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toEqual([]);
  });
});

describe("latestReads", () => {
  it("knows a key still being read, and only the newest read of it wins", () => {
    const reads = latestReads();
    expect(reads.has("t1")).toBe(false);
    const first = reads.start("t1");
    expect(reads.has("t1")).toBe(true);
    const second = reads.start("t1");
    reads.start("t2");
    expect([first(), second()]).toEqual([false, true]);
    expect(reads.keys()).toEqual(["t1", "t2"]);
  });

  it("a forgotten read never counts again, even once the key is read anew", () => {
    const reads = latestReads();
    const old = reads.start("t1");
    reads.forget("t1");
    expect([reads.has("t1"), old()]).toEqual([false, false]);
    const next = reads.start("t1");
    expect([old(), next()]).toEqual([false, true]);
  });
});

describe("liveQueue: a refetch that didn't get through", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** `answer` says what each try leaves to do; it throws for a request that never got there. */
  function setup(answer: (what: Refetch, n: number) => Refetch | void) {
    const calls: Refetch[] = [];
    const live = liveQueue({
      tab: "mine",
      busy: () => false,
      refetch: async (what) => {
        calls.push(what);
        return answer(what, calls.length);
      },
    });
    return { calls, live };
  }

  it("tries what is left again, waiting longer each time, at most a minute", async () => {
    const { calls, live } = setup((what, n) => (n < 8 ? what : undefined));
    live.resync();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["snapshot"]);
    let n = 1;
    for (const wait of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(calls).toHaveLength(n);
      await vi.advanceTimersByTimeAsync(101);
      expect(calls).toHaveLength(++n);
    }
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toHaveLength(8);
  });

  it("keeps one retry however many reads fail while events keep coming", async () => {
    const { calls, live } = setup((what) => what);
    const windows: number[] = [];
    for (let w = 0; w < 5; w++) {
      const before = calls.length;
      // A task event every 7 s for 5 minutes: 43 reads without any retry.
      for (let i = 0; i < 43; i++) {
        live.push({ type: "task", id: `t${i % 3}`, op: "upd", tab: null });
        await vi.advanceTimersByTimeAsync(7_000);
        expect(vi.getTimerCount()).toBeLessThanOrEqual(1);
      }
      windows.push(calls.length - before);
    }
    // At most the events' own reads (tasks and details) and as many again, the same in every window.
    for (const n of windows) expect(n).toBeLessThanOrEqual(172);
    expect(windows[4]).toBeLessThanOrEqual(windows[0] + 4);
  });

  it("retries everything left together, once per wait", async () => {
    const { calls, live } = setup((what, n) => (n <= 6 ? what : undefined));
    live.push(ev("project"));
    live.push(ev("comment"));
    live.push(ev("note"));
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(5_100);
    expect(calls).toHaveLength(6);
    // The second wait, not the fourth: one step per failed round.
    await vi.advanceTimersByTimeAsync(10_100);
    expect(calls).toHaveLength(9);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toHaveLength(9);
  });

  it.each<[string, Refetch]>([
    ["the snapshot", "snapshot"],
    ["places", "places"],
    ["tasks", { tasks: ["a"] }],
    ["details", { details: ["a"] }],
    ["notes", { notes: ["a"] }],
  ])("tries %s again as it was", async (_name, left) => {
    const { calls, live } = setup((_what, n) => (n === 1 ? left : undefined));
    live.resync();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(calls).toEqual(["snapshot", left]);
  });

  it("takes a request that threw as not done, and starts over with the wait after a success", async () => {
    const { calls, live } = setup((_what, n) => {
      if (n === 1 || n === 3) throw new Error("offline");
    });
    live.push(ev("project"));
    await vi.advanceTimersByTimeAsync(5_200);
    expect(calls).toEqual(["places", "places"]);
    live.push(ev("comment"));
    await vi.advanceTimersByTimeAsync(5_200);
    expect(calls.slice(2)).toEqual([{ details: ["p8w4n1zr6t"] }, { details: ["p8w4n1zr6t"] }]);
  });

  it("stop() drops a retry, also of a read still on its way", async () => {
    let release!: () => void;
    const calls: Refetch[] = [];
    const live = liveQueue({
      tab: "mine",
      busy: () => false,
      refetch: async (what) => {
        calls.push(what);
        if (calls.length > 1) await new Promise<void>((r) => (release = r));
        return what;
      },
    });
    live.resync();
    await vi.advanceTimersByTimeAsync(5_200);
    expect(calls).toHaveLength(2);
    live.stop();
    release();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toHaveLength(2);
  });
});
