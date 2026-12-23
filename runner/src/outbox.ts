// The way of a run's events to Tasky: through the run's file (src/spool.ts), in
// order, one call at a time, and an empty call when nothing happens, which keeps
// the lease. The finish comes after `close` (src/deliver.ts). Only the batch on
// its way is in memory, so it doesn't matter how long Tasky is away.
import type { UsedReport } from "../../lib/runner.ts";
import type { Remote } from "./remote.ts";
import { MAX_BYTES, MAX_EVENTS, type Claim } from "./spool.ts";
import { BadToken, fitEvent, LeaseLost, TaskyError, type NewEvent, type Tasky } from "./tasky.ts";

/** In ms. */
const GATHER = 1_000;
export const SILENCE = 5_000;
/** Between two calls with events, so that a backlog leaves other runs their share of Tasky's 600 calls a minute. */
const PACE = 250;
/** Between two tries to read events that wait. */
const READ_AGAIN = 1_000;
/** A refused token may be a mistake that someone is just correcting. */
export const TOKEN_RETRY = 30_000;
const TOKEN_PATIENCE = 600_000;

export type Outbox = ReturnType<typeof createOutbox>;

export function createOutbox(o: {
  claim: Claim;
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
  pace?: number;
}) {
  const { claim, tasky, gather = GATHER, silence = SILENCE, pace = PACE } = o;
  const over = new AbortController();
  let closing = false;
  let session: string | undefined;
  let remote: Remote | undefined;
  let gatherUntil = 0;
  let nextCall = performance.now() + silence;
  let notBefore = 0;
  let answeredAt = -Infinity;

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

  const abandon = () => {
    over.abort();
    wake();
  };
  const lost = () => {
    abandon();
    o.onLost();
  };

  /** How long until the next call. */
  function due(): number {
    const now = performance.now();
    if (session !== undefined || remote) return 0;
    if (!claim.state.accepted || !claim.waiting()) return nextCall - now;
    return Math.max(notBefore - now, closing || claim.waiting() >= MAX_EVENTS || claim.bytes() >= MAX_BYTES ? 0 : gatherUntil - now);
  }

  async function send(): Promise<void> {
    const accepted = claim.state.accepted;
    const events = accepted ? claim.batch() : [];
    const sessionId = session;
    const link = remote;
    if (events.length) notBefore = performance.now() + pace;
    else if (accepted && claim.waiting()) notBefore = performance.now() + READ_AGAIN;
    let tokenUntil = 0;
    for (;;) {
      try {
        const body = { events, sessionId, remote: link, ...(accepted ? { used: o.used() } : {}) };
        const { cancel } = await tasky.sendEvents(claim.id, claim.lease, body, over.signal);
        // Whoever ended this may have closed the file.
        if (over.signal.aborted) return;
        answeredAt = performance.now();
        if (cancel) o.onCancel();
        break;
      } catch (error) {
        if (over.signal.aborted) return;
        if (error instanceof LeaseLost || (error instanceof TaskyError && error.status === 404)) {
          claim.lose();
          return lost();
        }
        if (error instanceof BadToken) {
          tokenUntil ||= performance.now() + TOKEN_PATIENCE;
          // Once Claude is done, waiting costs nothing.
          if (!closing && performance.now() >= tokenUntil) return lost();
          const again = performance.now() + TOKEN_RETRY;
          while (!over.signal.aborted && performance.now() < again) await pause(again - performance.now());
          if (over.signal.aborted) return;
          continue;
        }
        answeredAt = performance.now();
        o.log(`run ${claim.id}: ${events.length} events were not sent: ${error instanceof TaskyError ? error.message : ((error as Error | null)?.name ?? "Error")}`);
        break;
      }
    }
    if (session === sessionId) session = undefined;
    if (remote === link) remote = undefined;
    if (events.length) claim.sent();
    // Those that came meanwhile have waited already.
    gatherUntil = performance.now() + gather;
    nextCall = performance.now() + silence;
  }

  const loop = (async () => {
    // What the caller says right away goes with the first call.
    await Promise.resolve();
    while (!over.signal.aborted && !(closing && !remote && (!claim.state.accepted || !claim.waiting()))) {
      const wait = due();
      await (wait > 0 ? pause(wait) : send());
    }
    abandon();
  })();

  return {
    /** Too long is cut here, so secrets must be gone before. */
    add(event: NewEvent): void {
      if (closing || over.signal.aborted) return;
      if (!claim.waiting()) gatherUntil = performance.now() + gather;
      claim.add(fitEvent(event), o.used());
      wake();
    },
    /** Goes with the next call, at once: without it a quick retry would begin a new session. */
    session(id: string): void {
      claim.session(id);
      session = id;
      wake();
    },
    /** The connection to the Claude app, at once. A link that isn't sent yet stays when only the state changes. */
    remote(now: Remote): void {
      remote = { ...remote, ...now };
      wake();
    },
    /**
     * Claude has accepted the message it was given. Not one event is sent before:
     * Tasky takes one as the sign that a person's answer has arrived.
     */
    open(): void {
      if (claim.state.accepted) return;
      claim.accept();
      gatherUntil = performance.now() + gather;
      wake();
    },
    /** Sends all that waits. Takes no more events. */
    close(): Promise<void> {
      closing = true;
      wake();
      return loop;
    },
    /** When Tasky last answered a call, by performance.now(). */
    answeredAt: () => answeredAt,
    /** It just answered a call that wasn't made here. */
    answered: () => void (answeredAt = performance.now()),
    /** Ends at once, also a call on its way. */
    abandon,
  };
}
