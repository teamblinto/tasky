// The way of a run's events to Tasky: in order, one call at a time, and an empty
// call when nothing happens, which keeps the lease. The finish comes after
// `close`. Events wait in memory only.
import type { RunEvent, RunJob, UsedReport } from "../../lib/runner.ts";
import { BadToken, LeaseLost, TaskyError, type Tasky } from "./tasky.ts";

type Unnumbered<E> = E extends RunEvent ? Omit<E, "seq"> : never;
/** Without secrets: they are removed before a text is cut, and Tasky's client cuts. */
export type NewEvent = Unnumbered<RunEvent>;

// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its ProviderCommitBatch.ts, at 2d4fe89052.
const MAX_EVENTS = 64;
const MAX_BYTES = 1024 * 1024;
/** In ms. */
const GATHER = 1_000;
export const SILENCE = 5_000;
/**
 * As many may wait before Claude's messages are no longer taken from the SDK.
 * That doesn't pause Claude: the SDK keeps on reading into a queue without a limit.
 */
const MAX_WAITING = 256;
/** A refused token may be a mistake that someone is just correcting. */
export const TOKEN_RETRY = 30_000;
const TOKEN_PATIENCE = 600_000;

export type Outbox = ReturnType<typeof createOutbox>;

export function createOutbox(o: {
  job: Pick<RunJob, "id" | "lease" | "nextSeq">;
  tasky: Pick<Tasky, "sendEvents">;
  used: () => UsedReport;
  /** Tasky says so with every answer. */
  onCancel: () => void;
  /** Nothing may be sent for the run any more. */
  onLost: () => void;
  log: (line: string) => void;
  /** For tests. */
  gather?: number;
  silence?: number;
}) {
  const { job, tasky, gather = GATHER, silence = SILENCE } = o;
  const over = new AbortController();
  let waiting: { event: RunEvent; size: number }[] = [];
  let bytes = 0;
  let seq = job.nextSeq;
  let accepted = false;
  let closing = false;
  let session: string | undefined;
  let gatherUntil = 0;
  let nextCall = performance.now() + silence;

  let wake = () => {};
  /** Waits `ms`, or until something changed. */
  const pause = (ms: number) =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      wake = () => {
        clearTimeout(timer);
        done();
      };
    });
  let forRoom: (() => void)[] = [];
  const full = () => !over.signal.aborted && waiting.length >= MAX_WAITING;
  const tellRoom = () => {
    if (full()) return;
    forRoom.forEach((done) => done());
    forRoom = [];
  };

  /** What waited when it ended early. */
  let unsent: RunEvent[] = [];
  const abandon = () => {
    if (accepted && !over.signal.aborted) unsent = waiting.map((w) => w.event);
    over.abort();
    waiting = [];
    wake();
    tellRoom();
  };
  const lost = () => {
    abandon();
    o.onLost();
  };

  /** How long until the next call. */
  function due(): number {
    const now = performance.now();
    if (session !== undefined) return 0;
    if (!accepted || !waiting.length) return nextCall - now;
    return closing || waiting.length >= MAX_EVENTS || bytes >= MAX_BYTES ? 0 : gatherUntil - now;
  }

  async function send(): Promise<void> {
    const batch = accepted ? waiting.slice(0, MAX_EVENTS) : [];
    const sessionId = session;
    let tokenUntil = 0;
    for (;;) {
      try {
        const body = { events: batch.map((w) => w.event), sessionId, ...(accepted ? { used: o.used() } : {}) };
        if ((await tasky.sendEvents(job.id, job.lease, body, over.signal)).cancel) o.onCancel();
        break;
      } catch (error) {
        if (over.signal.aborted) return;
        if (error instanceof LeaseLost || (error instanceof TaskyError && error.status === 404)) return lost();
        if (error instanceof BadToken) {
          tokenUntil ||= performance.now() + TOKEN_PATIENCE;
          if (performance.now() >= tokenUntil) return lost();
          const again = performance.now() + TOKEN_RETRY;
          while (!over.signal.aborted && performance.now() < again) await pause(again - performance.now());
          if (over.signal.aborted) return;
          continue;
        }
        o.log(`run ${job.id}: ${batch.length} events were not sent: ${error instanceof TaskyError ? error.message : ((error as Error | null)?.name ?? "Error")}`);
        break;
      }
    }
    if (session === sessionId) session = undefined;
    waiting = waiting.slice(batch.length);
    bytes = waiting.reduce((sum, w) => sum + w.size, 0);
    // Those that came meanwhile have waited already.
    gatherUntil = performance.now() + gather;
    nextCall = performance.now() + silence;
    tellRoom();
  }

  const loop = (async () => {
    while (!over.signal.aborted && !(closing && (!accepted || !waiting.length))) {
      const wait = due();
      await (wait > 0 ? pause(wait) : send());
    }
    abandon();
  })();

  return {
    add(event: NewEvent): void {
      if (closing || over.signal.aborted) return;
      const size = JSON.stringify(event).length;
      if (!waiting.length) gatherUntil = performance.now() + gather;
      waiting.push({ event: { ...event, seq: seq++ } as RunEvent, size });
      bytes += size;
      wake();
    },
    /** Goes with the next call, at once: without it a quick retry would begin a new session. */
    session(id: string): void {
      session = id;
      wake();
    },
    /**
     * Claude has accepted the message it was given. Not one event is sent before:
     * Tasky takes one as the sign that a person's answer has arrived.
     */
    open(): void {
      if (accepted) return;
      accepted = true;
      gatherUntil = performance.now() + gather;
      wake();
    },
    full,
    /** Until fewer than 256 events wait, or nothing is sent any more. */
    room: () => (full() ? new Promise<void>((done) => void forRoom.push(done)) : Promise.resolve()),
    /** Sends all that waits. Takes no more events. */
    close(): Promise<void> {
      closing = true;
      wake();
      return loop;
    },
    unsent: () => unsent,
    /** Ends at once, also a call on its way. */
    abandon,
  };
}
