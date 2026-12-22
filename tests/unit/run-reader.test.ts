// How the run panel reads a run (ui/runs/useRun.ts): the run, then its events
// after the last one it has, one request at a time, until it is closed.
import { describe, expect, it, vi } from "vitest";
import { runSignals } from "@/lib/live";
import { runReader, type RunData } from "@/ui/runs/useRun";

const event = (seq: number) => ({ seq, kind: "message", payload: { text: `${seq}` }, at: 1 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A server with one run. `hold` keeps each request open until `release`. */
function setup({ events = true, hold = false } = {}) {
  const server = { state: "running", events: [event(1)], status: 200, page: 500 };
  const paths: string[] = [];
  const seen: RunData[] = [];
  const waiting: (() => void)[] = [];
  const reader = runReader({
    url: "/api/w/ws/runs/r1",
    events,
    onChange: (data) => void seen.push(data),
    fetch: async (path) => {
      paths.push(path);
      if (hold) await new Promise<void>((r) => waiting.push(r));
      if (server.status !== 200) return json({ error: "x" }, server.status);
      const [, after] = /after=(\d+)$/.exec(path) ?? [];
      if (after === undefined) return json({ run: { id: "r1", state: server.state } });
      const rest = server.events.filter((e) => e.seq > Number(after));
      return json({ events: rest.slice(0, server.page), more: rest.length > server.page });
    },
  });
  const release = async () => {
    waiting.shift()?.();
    await new Promise((r) => setTimeout(r));
  };
  return { server, paths, seen, reader, release, last: () => seen[seen.length - 1] };
}

describe("runReader", () => {
  it("reads the run again each time, and only the events after the last one, until there are no more", async () => {
    const { server, paths, reader, last } = setup();
    await reader.refresh();
    expect(last()).toMatchObject({ run: { state: "running" }, events: [{ seq: 1 }], failed: false });
    server.state = "awaiting_input";
    server.events.push(event(2), event(3));
    server.page = 1;
    paths.length = 0;
    await reader.refresh();
    expect(paths).toEqual(["/api/w/ws/runs/r1", "/api/w/ws/runs/r1/events?after=1", "/api/w/ws/runs/r1/events?after=2"]);
    expect(last()).toMatchObject({ run: { state: "awaiting_input" }, events: [{ seq: 1 }, { seq: 2 }, { seq: 3 }] });
  });

  it("asks for no events for someone who can't read them", async () => {
    const { paths, reader, last } = setup({ events: false });
    await reader.refresh();
    expect(paths).toEqual(["/api/w/ws/runs/r1"]);
    expect(last()).toMatchObject({ events: null, failed: false });
  });

  it("sends one request at a time, and reads once more for what came meanwhile", async () => {
    const { paths, reader, release } = setup({ events: false, hold: true });
    void reader.refresh();
    void reader.refresh();
    const done = reader.refresh();
    expect(paths).toHaveLength(1);
    await release();
    expect(paths).toHaveLength(2);
    await release();
    await done;
    expect(paths).toHaveLength(2);
  });

  it("keeps what it has when a read fails, and drops it when the run can't be read any more", async () => {
    const { server, reader, last } = setup();
    await reader.refresh();
    server.status = 500;
    await reader.refresh();
    expect(last()).toMatchObject({ run: { state: "running" }, events: [{ seq: 1 }], failed: true });
    server.status = 404;
    await reader.refresh();
    expect(last()).toMatchObject({ run: null, failed: true });
  });

  it("tries a failed read again, waiting longer each time, until it works, is gone or is stopped", async () => {
    vi.useFakeTimers();
    try {
      const { server, paths, reader, last } = setup({ events: false });
      server.status = 500;
      await reader.refresh();
      let n = 1;
      for (const wait of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(paths).toHaveLength(n);
        await vi.advanceTimersByTimeAsync(1);
        expect(paths).toHaveLength(++n);
      }
      // A read asked for meanwhile takes the place of the retry.
      await reader.refresh();
      expect(vi.getTimerCount()).toBe(1);
      server.status = 200;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(last()).toMatchObject({ failed: false });
      expect(vi.getTimerCount()).toBe(0);
      server.status = 404;
      await reader.refresh();
      expect(vi.getTimerCount()).toBe(0);
      server.status = 500;
      await reader.refresh();
      reader.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes a request that never got there as failed", async () => {
    const seen: RunData[] = [];
    const reader = runReader({ url: "/x", events: true, onChange: (d) => void seen.push(d), fetch: async () => Promise.reject(new TypeError("offline")) });
    await reader.refresh();
    expect(seen).toEqual([{ run: null, events: null, failed: true }]);
  });

  it("says nothing and asks no more once stopped", async () => {
    const { paths, seen, reader, release } = setup({ hold: true });
    const done = reader.refresh();
    void reader.refresh();
    reader.stop();
    await release();
    await done;
    await reader.refresh();
    expect([paths.length, seen.length]).toEqual([1, 0]);
  });
});

describe("runSignals", () => {
  it("tells who listens of a run, or of a reconnect, until they stop", () => {
    const signals = runSignals();
    const heard: (string | null)[] = [];
    const off = signals.subscribe((id) => void heard.push(id));
    signals.emit("r1");
    signals.emit(null);
    off();
    signals.emit("r2");
    expect(heard).toEqual(["r1", null]);
  });
});
