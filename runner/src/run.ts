// Carries out a claimed run, from its folder to its finish. Every ending goes
// the same way: Claude's scope is stopped, all events are sent, and then exactly
// one finish, or none if the run isn't ours any more. Tasky may start the next
// stage in the same folder right after that finish.
import { homedir } from "node:os";
import { query, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { FinishBody, RunEvent, RunJob, TaskForRun, UsageReport, UsedReport } from "../../lib/runner.ts";
import { queryOptions } from "./claude.ts";
import { claudeEnv, launchClaude, type ScopeLimits } from "./launch.ts";
import { createOutbox, SILENCE, TOKEN_RETRY, type NewEvent } from "./outbox.ts";
import { nextMessage } from "./prompt.ts";
import { cleaner, createReader } from "./reader.ts";
import type { Redactor } from "./redact.ts";
import { classify, fail, isSessionGone, stoppedOutcome, usageReport, type Ended, type Outcome, type Stopped } from "./result.ts";
import { scopeName, stopScope, wasKilledForMemory } from "./scope.ts";
import { BadToken, LeaseLost, RunCanceled, sleep, TaskyError, type Tasky } from "./tasky.ts";
import { taskyTools } from "./tools.ts";
import { missingInputs, prepareFolder } from "./workspace.ts";

/** In ms. */
export const TIMES = {
  check: 1_000,
  /** From the launch to the first message. */
  start: 5 * 60_000,
  /** From then until Tasky's tools are there. */
  tools: 90_000,
  /** Without a message, while no tool runs. */
  stalled: 10 * 60_000,
  /** For Claude to end its turn after an interrupt. */
  interrupt: 10_000,
  /** For its process to end after its turn. */
  exit: 5_000,
  /** Between two tries to stop a scope, and for how long. */
  stopAgain: 5_000,
  stopFor: 5 * 60_000,
  /** For Tasky to take the last events and the finish. */
  deliver: 10 * 60_000,
  /** For an earlier run of the same task to be gone. */
  earlier: 5 * 60_000,
  memoryAgain: 1_000,
  /** For the files of a result. */
  save: 15 * 60_000,
  /** The same once the runner stops: the process ends 45 s after the signal. */
  saveInStop: 20_000,
};

export type RunDeps = {
  redactor: Redactor;
  /** `WEB_ALLOWED_DOMAINS`. */
  webDomains: string[];
  limits: ScopeLimits;
  /** Ids, codes and names of errors only. */
  log: (line: string) => void;
  /** Where projects/ is. */
  home?: string;
  /** The rest is for tests. */
  times?: Partial<typeof TIMES> & { gather?: number; silence?: number };
  scope?: (job: RunJob) => string;
  launch?: typeof launchClaude;
  stopScope?: typeof stopScope;
  wasKilledForMemory?: typeof wasKilledForMemory;
};

/** A run that is done, but whose end Tasky never took from this attempt, and the events before it. */
type Undelivered = { runId: string; attempt: number; body: FinishBody; events: RunEvent[] };

/** The place of a run among the runs of its task. */
type Turn = {
  /** When the earlier ones are gone, their processes too. */
  before: Promise<void>;
  /** Keeps the task until this ends. */
  hold: (until: Promise<void>) => void;
  /** For when this runner is given the run again. */
  keep: (end: Undelivered) => void;
  /** What an earlier attempt of the run kept. Ask once, after `before`. */
  kept: () => Undelivered | undefined;
};

const nameOf = (error: unknown) => (error instanceof TaskyError || error instanceof BadToken ? error.message : ((error as Error | null)?.name ?? "Error"));

/** Whether one of `these` ended within `ms`. None may reject. */
async function within(ms: number, ...these: Promise<unknown>[]): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((done) => void (timer = setTimeout(done, ms, false)));
  const ended = await Promise.race([late, ...these.map((p) => p.then(() => true))]);
  clearTimeout(timer);
  return ended;
}

/** Runs of different tasks go on side by side, those of one task one after another. */
export function createRuns(deps: RunDeps) {
  const busy = new Map<string, Promise<void>>();
  // ponytail: one per task whose finish failed, until its next run or the runner's end.
  const undelivered = new Map<string, Undelivered>();
  return {
    /** From the claim until no process of the run is left. */
    isRunning: (taskId: string) => busy.has(taskId),
    /** Never rejects. */
    async execute(job: RunJob, tasky: Tasky, stop: AbortSignal): Promise<void> {
      const before = busy.get(job.taskId) ?? Promise.resolve();
      const holds: Promise<void>[] = [];
      let done = () => {};
      const mine = new Promise<void>((resolve) => (done = resolve));
      const all = before.then(() => mine);
      busy.set(job.taskId, all);
      void all.then(() => {
        if (busy.get(job.taskId) === all) busy.delete(job.taskId);
      });
      try {
        await executeRun(job, tasky, stop, deps, {
          before,
          hold: (until) => void holds.push(until),
          keep: (end) => void undelivered.set(job.taskId, end),
          kept: () => {
            const end = undelivered.get(job.taskId);
            undelivered.delete(job.taskId);
            // It must belong to this very piece of work. Had Tasky taken it, the run could only come back
            // after a person's decision, with its attempts counted from 0 again. One attempt later can
            // still be after a decision, if the first claim since then got lost. Then `next` still has
            // the decision, since Claude never heard it. It may read like the one before, so nothing is
            // compared: the work is done again, and never is an old result taken for the new one.
            const decided = job.next.kind === "answer" || job.next.kind === "changes";
            return end?.runId === job.id && end.attempt + 1 === job.attempt && !decided ? end : undefined;
          },
        });
      } catch (error) {
        deps.log(`run ${job.id} failed: ${nameOf(error)}`);
      } finally {
        void Promise.allSettled(holds).then(done);
      }
    },
  };
}

export async function executeRun(job: RunJob, tasky: Tasky, stop: AbortSignal, deps: RunDeps, turn: Turn): Promise<void> {
  const { redactor, log } = deps;
  const times: typeof TIMES & RunDeps["times"] = { ...TIMES, ...deps.times };
  const line = (text: string) => log(`run ${job.id}: ${text}`);
  let clean = (text: string) => redactor.redact(text);

  /** Why the run has to end before Claude is done. */
  let why: Stopped | "lost" | undefined;
  /** Claude is done, so its time or the runner's own end change nothing any more. */
  let answered = false;
  const halted = new AbortController();
  /** For Tasky's tools: they may go on while Claude ends its turn. */
  const work = new AbortController();
  const halt = (reason: Stopped | "lost") => {
    const gone = reason === "canceled" || reason === "lost";
    if (why === "lost" || (!gone && (why || answered))) return;
    why = reason;
    halted.abort();
    if (gone) work.abort();
  };
  const isHalted = new Promise<void>((done) => halted.signal.addEventListener("abort", () => done()));
  /** What an error of a call to Tasky means for the whole run. */
  const heed = (error: unknown) => {
    if (error instanceof RunCanceled) halt("canceled");
    if (error instanceof LeaseLost) halt("lost");
  };

  /** Of the sessions that are over, and of the one that goes on. */
  let turns = 0;
  let worked = 0;
  let live = { turns: () => 0, ms: () => 0 };
  /** Set when only the end of an earlier attempt is to be delivered. */
  let earlier: Undelivered | undefined;
  const used = (): UsedReport => earlier?.body.used ?? ({ turns: job.used.turns + turns + live.turns(), seconds: job.used.seconds + (worked + live.ms()) / 1000 });
  let usage: UsageReport | undefined;
  let sessionId: string | undefined;

  const outbox = createOutbox({ job, tasky, used, onCancel: () => halt("canceled"), onLost: () => halt("lost"), log, gather: times.gather, silence: times.silence });
  const pause = () => halt("paused");
  stop.addEventListener("abort", pause);
  if (stop.aborted) pause();

  /** The files that a result lists and Tasky doesn't have. */
  let unsaved: string[] | undefined;
  const emit = (event: NewEvent) => {
    if (event.kind === "file" && event.payload.fileId === null) unsaved?.push(`- ${event.payload.name}: ${event.payload.reason ?? ""}`);
    outbox.add(event);
  };

  const scope = (deps.scope ?? ((j: RunJob) => scopeName(j.id, j.attempt)))(job);
  /** False if something may still run. The task then stays taken until it is gone. */
  async function stopped(): Promise<boolean> {
    const once = () =>
      (deps.stopScope ?? stopScope)(scope).then(
        () => true,
        (error: unknown) => {
          line(`its scope did not stop (${nameOf(error)})`);
          return false;
        },
      );
    const until = performance.now() + times.stopFor;
    while (!(await once())) {
      if (performance.now() < until) await sleep(times.stopAgain, new AbortController().signal);
      else {
        turn.hold(
          (async () => {
            while (!(await once())) await new Promise<void>((done) => setTimeout(done, 60_000).unref());
          })(),
        );
        return false;
      }
    }
    return true;
  }

  /** Null if systemd doesn't say. */
  async function ranOutOfMemory(): Promise<boolean | null> {
    for (let tries = 1; ; tries++) {
      try {
        return await (deps.wasKilledForMemory ?? wasKilledForMemory)(scope);
      } catch {
        if (tries === 3) return null;
        await sleep(times.memoryAgain, new AbortController().signal);
      }
    }
  }

  /** Claude, once, until no process of it is left. */
  async function session(now: RunJob, dir: string, task: TaskForRun, seconds: number) {
    const tools = taskyTools({ job, dir, tasky, redactor, emit, signal: work.signal, log: line });
    const reader = createReader({ dir, clean, outbox });
    const { state } = reader;
    answered = false;
    let errors = "";
    const note = (text: string) => void (errors = (errors + text).slice(-4_096));

    let resultIn = () => {};
    const hasResult = new Promise<void>((done) => (resultIn = done));
    let closePrompt = () => {};
    const promptClosed = new Promise<void>((done) => (closePrompt = done));
    // Open until the result: at its end Claude Code ends, with whatever it is doing.
    async function* prompt(message: SDKUserMessage): AsyncGenerator<SDKUserMessage> {
      yield message;
      await promptClosed;
    }

    let q: Query | undefined;
    let cannotStart = false;
    let waiting = false;
    let asking = false;
    const began = performance.now();
    live = { turns: () => state.turns, ms: () => performance.now() - began };

    const check = () => {
      const time = performance.now();
      if (state.result) return;
      if (time - began >= seconds * 1000) halt("time_limit");
      else if (state.began === undefined) {
        if (time - began >= times.start) halt("no_start");
      } else if (state.initialised !== undefined && !state.tools && time - state.initialised >= times.tools) halt("no_tools");
      else if (!waiting && !state.open.size && time - state.last >= times.stalled) halt("stalled");

      if (q && state.initialised !== undefined && !state.tools && !asking && !halted.signal.aborted) {
        asking = true;
        q.mcpServerStatus()
          .then((all) => void (state.tools ||= all.some((s) => s.name === "tasky" && s.status === "connected")))
          .catch(() => {})
          .finally(() => (asking = false));
      }
    };
    const timer = setInterval(check, times.check);

    try {
      const options = queryOptions(now, dir, {
        env: claudeEnv(process.env, dir),
        spawnClaudeCodeProcess: (o) => {
          try {
            return (deps.launch ?? launchClaude)(o, scope, deps.limits, note);
          } catch (error) {
            cannotStart = true;
            throw error;
          }
        },
        stderr: () => {},
        tasky: tools.server,
        webDomains: deps.webDomains,
      });
      const claude = (q = query({ prompt: prompt(nextMessage(now, task, missingInputs(dir, task.files))), options }));
      // Never rejects: `query` throws at the end of a session that failed or was interrupted.
      const reading = (async () => {
        try {
          for await (const message of claude) {
            reader.read(message);
            if (state.result) {
              // A session that is gone answers with an error. That is no end of the run: a stop still counts.
              answered = !(now.sessionId && isSessionGone(state));
              resultIn();
            } else if (outbox.full() && !halted.signal.aborted) {
              waiting = true;
              await Promise.race([outbox.room(), isHalted]);
              waiting = false;
              state.last = performance.now();
            }
          }
        } catch (error) {
          note(`\n${(error as Error | null)?.message ?? ""}`);
        }
      })();

      await Promise.race([reading, hasResult, isHalted]);
      if (halted.signal.aborted && !state.result) {
        claude.interrupt().catch(() => {});
        await within(times.interrupt, reading, hasResult);
      }
      closePrompt();
      await within(times.exit, reading);
      claude.close();
      await within(times.exit, reading);
    } catch (error) {
      cannotStart ||= state.began === undefined;
      line(`Claude could not be started (${nameOf(error)})`);
    } finally {
      clearInterval(timer);
      closePrompt();
      try {
        q?.close();
      } catch {}
    }

    turns += live.turns();
    worked += live.ms();
    live = { turns: () => 0, ms: () => 0 };
    const gone = await stopped();
    // An older memory kill may still be on record if nothing was launched.
    const memory = gone && !cannotStart ? await ranOutOfMemory() : false;
    sessionId = state.sessionId ?? sessionId;
    usage = (state.result && usageReport(state.result)) ?? usage;

    const ended: Ended = {
      result: state.result,
      stopped: why === "lost" ? "canceled" : why,
      memory,
      began: state.began !== undefined,
      refused: state.refused,
      resetsAt: state.resetsAt,
      retrying: state.retrying,
      errors,
      now: Date.now(),
    };
    return { ended, tools, gone };
  }

  /** The result's files. Claude is done by now, and its scope is gone. */
  async function withFiles(outcome: Extract<Outcome, { outcome: "completed" }>, tools: ReturnType<typeof taskyTools>): Promise<Outcome> {
    let timer: NodeJS.Timeout | undefined;
    const hurry = () => void (timer = setTimeout(() => work.abort(), times.saveInStop));
    if (stop.aborted) hurry();
    else stop.addEventListener("abort", hurry);
    unsaved = [];
    try {
      const files = await tools.saveListed(outcome.files, times.save);
      // Tasky cuts it at 20,000: the note must still be there.
      const summary = clean(outcome.summary);
      const note = unsaved.length ? `\n\nThese files could not be saved:\n${unsaved.join("\n").slice(0, 5_000)}` : "";
      return { ...outcome, summary: note ? summary.slice(0, 19_900 - note.length) + note : summary, files };
    } catch (error) {
      heed(error);
      // Claude's session has the result: a resumed run only delivers it.
      if (stop.aborted) return stoppedOutcome("paused");
      line(`its files could not be saved (${nameOf(error)})`);
      return fail("claude_error", "The files of this run could not be saved.", true);
    } finally {
      clearTimeout(timer);
      stop.removeEventListener("abort", hurry);
    }
  }

  async function carryOut(): Promise<Outcome> {
    const ending = () => stoppedOutcome(why === "lost" || !why ? "canceled" : why);
    const free = await within(times.earlier, turn.before, isHalted);
    if (free && (earlier = turn.kept())) {
      line("its end was not delivered, so that is all there is to do");
      usage = earlier.body.usage;
      sessionId = earlier.body.sessionId;
      outbox.open();
      for (const event of earlier.events) if (event.seq >= job.nextSeq) outbox.add(event);
      return earlier.body;
    }

    const left = { turns: job.config.limits.turns - job.used.turns, usd: job.config.limits.usd - job.used.usd };
    if (left.turns < 1) return fail("turn_limit", "Claude reached the turn limit of this stage.");
    if (left.usd <= 0) return fail("size_limit", "Claude reached the cost limit of this stage.");
    if (job.used.seconds >= job.config.limits.minutes * 60) return stoppedOutcome("time_limit");

    if (!free) return fail("start_failed", "An earlier run of this task has not ended yet.", true);

    let dir: string;
    let task: TaskForRun;
    try {
      halted.signal.throwIfAborted();
      task = await tasky.getTask(job.id, job.lease, halted.signal);
      dir = await prepareFolder(job, tasky, { home: deps.home, task, signal: halted.signal });
      halted.signal.throwIfAborted();
    } catch (error) {
      heed(error);
      if (why) return ending();
      line(`its folder could not be prepared (${nameOf(error)})`);
      return fail("start_failed", "The files of this task could not be prepared.", true);
    }
    clean = cleaner(redactor.redact, dir, homedir());

    for (let resume = job.sessionId; ; resume = null) {
      const seconds = job.config.limits.minutes * 60 - used().seconds;
      if (seconds <= 0) return stoppedOutcome("time_limit");
      const now = { ...job, sessionId: resume, config: { ...job.config, limits: { ...job.config.limits, ...left } } };
      const { ended, tools, gone } = await session(now, dir, task, seconds);
      if (!gone) return why === "canceled" ? ending() : fail("claude_error", "Claude could not be stopped.");
      if (resume && !why && isSessionGone(ended)) {
        line("its session is gone, so it starts a new one");
        continue;
      }
      const outcome = classify(ended);
      if (outcome.outcome === "completed") return withFiles(outcome, tools);
      if (outcome.outcome === "needs_input") return { ...outcome, summary: clean(outcome.summary), questions: outcome.questions.map(clean).filter((question) => question.trim()) };
      if (outcome.outcome === "failed") return { ...outcome, message: clean(outcome.message).slice(0, 2_000) };
      return outcome;
    }
  }

  let outcome: Outcome;
  try {
    outcome = await carryOut();
  } catch (error) {
    // Nothing here is expected to throw.
    line(`failed (${nameOf(error)})`);
    outcome = (await stopped()) ? fail("claude_error", "The runner could not carry out this run.", true) : fail("claude_error", "Claude could not be stopped.");
  }
  // Nothing may come after the finish: an upload that still goes on ends here.
  work.abort();
  stop.removeEventListener("abort", pause);
  // Tasky may never take one of the calls. Then its lease must run out and the place here get free:
  // Tasky gives the run to the next attempt, or ends it after the third.
  const late = new AbortController();
  const deadline = setTimeout(() => {
    late.abort();
    outbox.abandon();
  }, times.deliver);
  await outbox.close();
  if (why === "canceled") outcome = stoppedOutcome("canceled");
  const body: FinishBody = { ...outcome, usage, sessionId, used: used() };
  // It may have been cancelled only while the last events were sent, so this comes after them.
  if (why === "lost" || late.signal.aborted) {
    clearTimeout(deadline);
    keep(outbox.unsent());
    return line(why === "lost" ? "lost its lease" : "its last events were not taken");
  }
  // The outbox is closed. While Tasky doesn't take the finish, these keep the run from being given
  // away. They hold nothing, so it doesn't matter which call arrives first.
  let beating = false;
  const heart = setInterval(() => {
    if (beating) return;
    beating = true;
    void tasky
      .sendEvents(job.id, job.lease, { events: [] }, late.signal)
      .catch(() => {})
      .finally(() => (beating = false));
  }, times.silence ?? SILENCE);
  try {
    await finish();
  } finally {
    clearTimeout(deadline);
    clearInterval(heart);
    late.abort();
  }

  /**
   * Work that is done must not be done twice: if the lease ran out and this
   * runner is given the run again, only this is sent. Not an end after which
   * the run is tried again anyway: Tasky may have taken that one, and lost its answer.
   */
  function keep(events: RunEvent[]): void {
    if (body.outcome === "completed" || body.outcome === "needs_input" || (body.outcome === "failed" && !body.retryable)) {
      turn.keep({ runId: job.id, attempt: job.attempt, body, events });
    }
  }

  async function finish(): Promise<void> {
    for (;;) {
      try {
        const { state } = await tasky.finish(job.id, job.lease, body, late.signal);
        return line(`${body.outcome}${body.outcome === "failed" ? ` (${body.code})` : ""}, now ${state}`);
      } catch (error) {
        if (!(error instanceof BadToken) || late.signal.aborted) {
          keep([]);
          return line(`its finish was not taken (${nameOf(error)})`);
        }
        await sleep(TOKEN_RETRY, late.signal);
      }
    }
  }
}
