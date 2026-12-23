// The end of a run on its way to Tasky: the events that are left, then one
// finish, or none if the run isn't ours any more. Whatever interrupts this, the
// run's file still has what Tasky didn't take.
import { SILENCE, TOKEN_RETRY, type Outbox } from "./outbox.ts";
import type { Claim } from "./spool.ts";
import { BadToken, LeaseLost, sleep, TaskyError, type Tasky } from "./tasky.ts";

export type Delivery = {
  claim: Claim;
  outbox: Outbox;
  tasky: Tasky;
  stop: AbortSignal;
  /** For Tasky to take the next events or the finish, counted while it answers other calls. And how long the runner still tries when it stops. */
  times: { deliver: number; deliverInStop: number; silence?: number };
  /** What Tasky said about the run, also before this. */
  told: () => "canceled" | "lost" | undefined;
  log: (line: string) => void;
};

const nameOf = (error: unknown) => (error instanceof TaskyError ? error.message : ((error as Error | null)?.name ?? "Error"));

/** Never rejects. `claim.state.finish` is how the run ended. */
export async function deliver({ claim, outbox, tasky, stop, times, told, log }: Delivery): Promise<void> {
  const { silence = SILENCE } = times;
  const over = new AbortController();
  const end = () => {
    over.abort();
    outbox.abandon();
  };

  // While Tasky takes neither events nor the finish, empty calls keep the run
  // from being given away. They hold nothing, so it doesn't matter which call
  // arrives first.
  let beating = false;
  const heart = setInterval(() => {
    if (beating || performance.now() - outbox.answeredAt() < silence / 2) return;
    beating = true;
    void tasky
      .sendEvents(claim.id, claim.lease, { events: [] }, over.signal)
      .then(() => outbox.answered())
      .catch(() => {})
      .finally(() => (beating = false));
  }, silence);

  // Tasky may never take one of the calls, though it answers others. Then the
  // lease must run out and the place here get free: Tasky gives the run to the
  // next attempt, or ends it after the third. While it answers nothing at all,
  // the lease runs out by itself, and this waits.
  const step = Math.min(1_000, times.deliver / 10);
  let stuck = 0;
  let waiting = claim.waiting();
  const watch = setInterval(() => {
    const now = claim.waiting();
    if (now < waiting) stuck = 0;
    else if (performance.now() - outbox.answeredAt() < 3 * silence) stuck += step;
    waiting = now;
    if (stuck >= times.deliver) end();
  }, step);

  // What is left then waits in the file for the next start.
  let left = false;
  let hurry: NodeJS.Timeout | undefined;
  const stopping = () =>
    void (hurry = setTimeout(() => {
      left = true;
      end();
    }, times.deliverInStop));
  if (stop.aborted) stopping();
  else stop.addEventListener("abort", stopping);

  try {
    // Whoever ended the run, also a runner before this one. The link stays: the session can still be read.
    outbox.remote({ state: "off" });
    await outbox.close();
    if (left) return leave();
    if (told() === "lost") {
      log("lost its lease");
      // Not if only the token was refused.
      return claim.state.lost ? claim.settle() : claim.release();
    }
    if (over.signal.aborted) {
      log("its last events were not taken");
      return claim.settle();
    }
    // It may have been cancelled only while the last events were sent.
    if (told() === "canceled") {
      const { usage, used, sessionId } = claim.state.finish!;
      claim.end({ outcome: "canceled", usage, used, sessionId });
    }
    for (;;) {
      const body = claim.state.finish!;
      try {
        const { state } = await tasky.finish(claim.id, claim.lease, body, over.signal);
        log(`${body.outcome}${body.outcome === "failed" ? ` (${body.code})` : ""}, now ${state}`);
        return claim.remove();
      } catch (error) {
        if (left) return leave();
        if (over.signal.aborted || !(error instanceof BadToken)) {
          log(`its finish was not taken (${error instanceof LeaseLost || error instanceof TaskyError ? nameOf(error) : "for too long"})`);
          return claim.settle();
        }
        await sleep(TOKEN_RETRY, over.signal);
      }
    }
  } finally {
    clearInterval(heart);
    clearInterval(watch);
    clearTimeout(hurry);
    stop.removeEventListener("abort", stopping);
    over.abort();
  }

  function leave(): void {
    log(`${claim.waiting()} events and its end wait for the next start`);
    claim.release();
  }
}
