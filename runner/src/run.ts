// Carries out a claimed run, from its folder to its finish. Every ending goes
// the same way: Claude's scope is stopped, all events are sent, and then exactly
// one finish, or none if the run isn't ours any more. Tasky may start the next
// stage in the same folder right after that finish. What an earlier runner
// didn't get to send is sent by `recover`.
import { statfsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { query, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunJob, TaskForRun, UsageReport, UsedReport } from "../../lib/runner.ts";
import { openChange, type Begun, type Change, type RepoDeps } from "./change.ts";
import { hasShell, queryOptions } from "./claude.ts";
import { deliver } from "./deliver.ts";
import { createGate } from "./guard.ts";
import { beginCommand, claudeEnv, clearNestedGit, launchClaude, type ScopeLimits } from "./launch.ts";
import type { Meter } from "./limits.ts";
import { createOutbox } from "./outbox.ts";
import { nextMessage } from "./prompt.ts";
import { cleaner, createReader } from "./reader.ts";
import type { Redactor } from "./redact.ts";
import { bridgeState, connectRemote, type REMOTE_TIMES } from "./remote.ts";
import { classify, fail, isSessionGone, repoAnswer, stoppedOutcome, usageReport, type Ended, type Outcome, type Stopped } from "./result.ts";
import { openReview } from "./review.ts";
import { scopeName, stopScope, wasKilledForMemory } from "./scope.ts";
import type { Claim, Spool } from "./spool.ts";
import { BadToken, fitFinish, LeaseLost, RunCanceled, sleep, TaskyError, type NewEvent, type Tasky } from "./tasky.ts";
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
  /** For Tasky to take the next of the last events, or the finish, while it answers other calls. */
  deliver: 10 * 60_000,
  /** The same once the runner stops. The rest waits in the file for the next start. */
  deliverInStop: 5_000,
  /** For an earlier run of the same task to be gone. */
  earlier: 5 * 60_000,
  memoryAgain: 1_000,
  /** Between two readings of the usage windows while Claude works. */
  usage: 5 * 60_000,
  /** For the files of a result. */
  save: 15 * 60_000,
  /** The same once the runner stops: the process ends 45 s after the signal. */
  saveInStop: 20_000,
  /** Without an answer to a run's calls for this long, its lease may be gone. */
  unheard: 30_000,
};
/** In bytes, where projects/ is. With less no command starts, and one that runs is ended with its run. */
const DISK_FLOOR = 10 * 1024 ** 3;
/** The same for how many files can still be made. An install of this repository makes some 50,000. */
const FILES_FLOOR = 200_000;
/** How many runs of an earlier runner are brought to their end at once: the most that `MAX_RUNS` allows. The lease of one that waits could run out. */
const RECOVER_AT_ONCE = 10;

export type RunDeps = {
  redactor: Redactor;
  /** `WEB_ALLOWED_DOMAINS`. */
  webDomains: string[];
  limits: ScopeLimits;
  /** Where events and ends wait until Tasky has them. */
  spool: Spool;
  /** Ids, codes and names of errors only. */
  log: (line: string) => void;
  /** Takes what Claude says about its usage windows and the login. */
  meter?: Pick<Meter, "event" | "read" | "refused">;
  /** Where projects/ is. */
  home?: string;
  /** With the GitHub App's settings only. Without it no run with a repository is carried out. */
  repository?: RepoDeps;
  /** The rest is for tests. */
  times?: Partial<typeof TIMES> & { gather?: number; silence?: number; pace?: number; remote?: typeof REMOTE_TIMES };
  scope?: (job: RunJob) => string;
  launch?: typeof launchClaude;
  openChange?: (o: Parameters<typeof openChange>[0]) => Change;
  beginCommand?: typeof beginCommand;
  statfs?: (dir: string) => Record<"bavail" | "bsize" | "files" | "ffree", number>;
  stopScope?: typeof stopScope;
  wasKilledForMemory?: typeof wasKilledForMemory;
};

/** The place of a run among the runs of its task. */
type Turn = {
  /** When the earlier ones are gone, their processes too. */
  before: Promise<void>;
  /** Keeps the task until this ends. */
  hold: (until: Promise<void>) => void;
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
  const { spool, log } = deps;
  const times: typeof TIMES & RunDeps["times"] = { ...TIMES, ...deps.times };
  const busy = new Map<string, Promise<void>>();
  /** Of each claim that isn't over: when Tasky last answered a call for it. */
  const open = new Map<Claim, () => number>();

  /** Never rejects. */
  async function inTurn(claim: Claim, work: (turn: Turn) => Promise<void>): Promise<void> {
    const { taskId } = claim;
    const before = busy.get(taskId) ?? Promise.resolve();
    const holds: Promise<void>[] = [];
    let done = () => {};
    const mine = new Promise<void>((resolve) => (done = resolve));
    const all = before.then(() => mine);
    busy.set(taskId, all);
    void all.then(() => {
      if (busy.get(taskId) === all) busy.delete(taskId);
    });
    try {
      await work({ before, hold: (until) => void holds.push(until) });
    } catch (error) {
      log(`run ${claim.id} failed: ${nameOf(error)}`);
    } finally {
      open.delete(claim);
      void Promise.allSettled(holds).then(done);
    }
  }

  /** Brings a run of an earlier runner to its end: nothing of it runs any more. */
  async function resend(claim: Claim, tasky: Tasky, stop: AbortSignal, { before }: Turn): Promise<void> {
    await before;
    if (stop.aborted) return claim.release();
    const line = (text: string) => log(`run ${claim.id}: ${text}`);
    const { state } = claim;
    line(`${claim.waiting()} events ${state.finish ? "and its end " : ""}left by the runner before`);
    if (!state.finish) {
      // A stop is nobody's fault, and one that hadn't begun can't have caused a crash. Neither costs an attempt.
      const outcome = state.stopping || !state.begun ? stoppedOutcome("paused") : fail("runner_lost", "The AI runner stopped while it worked on this.", true);
      claim.end(fitFinish({ ...outcome, sessionId: state.session, used: state.used }));
    }
    let told: "canceled" | "lost" | undefined;
    const outbox = createOutbox({ claim, tasky, used: () => state.used ?? { turns: 0, seconds: 0 }, onCancel: () => void (told ??= "canceled"), onLost: () => void (told = "lost"), log, ...times });
    open.set(claim, outbox.answeredAt);
    await deliver({ claim, outbox, tasky, stop, times, told: () => told, log: line });
  }

  return {
    /** From the claim until no process of the run is left. */
    isRunning: (taskId: string) => busy.has(taskId),
    /**
     * Whether Tasky hasn't answered a run's calls for a while. Its lease may
     * have run out, so a claim now could bring the same run once more, before
     * this one has sent what it did.
     */
    unheard: () => [...open.values()].some((answeredAt) => performance.now() - answeredAt() > times.unheard),
    /** Never rejects. */
    async execute(job: RunJob, tasky: Tasky, stop: AbortSignal): Promise<void> {
      const claim = spool.claim(job);
      const began = performance.now();
      open.set(claim, () => began);
      await inTurn(claim, (turn) => executeRun(job, claim, tasky, stop, { ...deps, times }, turn, (answeredAt) => open.set(claim, () => Math.max(began, answeredAt()))));
    },
    /** Sends what an earlier runner left. Call it before the first claim: `unheard` is true from then on until Tasky has answered for each run. Never rejects. */
    async recover(tasky: Tasky, stop: AbortSignal): Promise<void> {
      const left = spool.left();
      for (const claim of left) open.set(claim, () => -Infinity);
      const next = left.values();
      await Promise.all(
        Array.from({ length: RECOVER_AT_ONCE }, async () => {
          for (const claim of next) await inTurn(claim, (turn) => resend(claim, tasky, stop, turn));
        }),
      );
    },
  };
}

async function executeRun(job: RunJob, claim: Claim, tasky: Tasky, stop: AbortSignal, deps: RunDeps & { times: typeof TIMES & RunDeps["times"] }, turn: Turn, onOutbox: (answeredAt: () => number) => void): Promise<void> {
  const { redactor, log, spool, times } = deps;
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
  /** The runner stops. Unlike `halted`, also once Claude is done. */
  let stopping = () => {};
  const isStopping = new Promise<void>((done) => (stopping = done));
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
  let earlier: Claim | undefined;
  const used = (): UsedReport => earlier?.state.finish?.used ?? ({ turns: job.used.turns + turns + live.turns(), seconds: job.used.seconds + (worked + live.ms()) / 1000 });
  let usage: UsageReport | undefined;
  let sessionId: string | undefined;

  const outbox = createOutbox({ claim, tasky, used, onCancel: () => halt("canceled"), onLost: () => halt("lost"), log, ...times });
  onOutbox(outbox.answeredAt);
  const pause = () => {
    // At once: the process may be ended before the run is.
    claim.stop();
    halt("paused");
    stopping();
  };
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

  /** The task's change, for a run with a repository, and the AGENTS.md of its `main`. */
  let change: Change | undefined;
  let agents = "";

  /** Claude, once, until no process of it is left. */
  async function session(now: RunJob, dir: string, task: TaskForRun, seconds: number) {
    const repo = now.config.repo && { gitDir: path.join(dir, "../../../../git", `${job.taskId}.git`), agents };
    const diskFull = () => {
      try {
        const { bavail, bsize, files, ffree } = (deps.statfs ?? statfsSync)(dir);
        // Some file systems have no such limit, and say 0.
        return bavail * bsize < DISK_FLOOR || (files > 0 && ffree < FILES_FLOOR);
      } catch {
        return true;
      }
    };
    /** At once: an interrupt would leave the command to go on. */
    const cutOff = (reason: "disk_full" | "stuck_command") => {
      halt(reason);
      (deps.stopScope ?? stopScope)(scope).catch(() => {});
    };
    const begin = () => {
      if (!diskFull()) return (deps.beginCommand ?? beginCommand)(scope, path.join(dir, "repo"));
      cutOff("disk_full");
      throw new Error("the disk is nearly full");
    };
    const gate = hasShell(now) ? createGate(begin, () => cutOff("stuck_command")) : undefined;
    const shell = !!gate;

    const tools = taskyTools({ job, dir, tasky, redactor, emit, signal: work.signal, log: line });
    const message = nextMessage(now, task, missingInputs(dir, task.files));
    const reader = createReader({ dir, clean, outbox, own: message.uuid });
    const { state } = reader;
    answered = false;
    let errors = "";
    const note = (text: string) => void (errors = (errors + text).slice(-4_096));

    let resultIn = () => {};
    const hasResult = new Promise<void>((done) => (resultIn = done));
    let closePrompt = () => {};
    const promptClosed = new Promise<void>((done) => (closePrompt = done));
    // Open until the result: at its end Claude Code ends, with whatever it is doing.
    async function* prompt(): AsyncGenerator<SDKUserMessage> {
      yield message;
      await promptClosed;
    }

    let q: Query | undefined;
    let remote: ReturnType<typeof connectRemote> | undefined;
    let cannotStart = false;
    let asking = false;
    const began = performance.now();
    live = { turns: () => state.turns, ms: () => performance.now() - began };

    const check = () => {
      const time = performance.now();
      if (state.result) return;
      if (gate?.busy() && !halted.signal.aborted && diskFull()) cutOff("disk_full");
      if (time - began >= seconds * 1000) halt("time_limit");
      else if (state.began === undefined) {
        if (time - began >= times.start) halt("no_start");
      } else if (state.initialised !== undefined && !state.tools && time - state.initialised >= times.tools) halt("no_tools");
      else if (!state.open.size && time - state.last >= times.stalled) halt("stalled");

      if (q && state.initialised !== undefined && !state.tools && !asking && !halted.signal.aborted) {
        asking = true;
        q.mcpServerStatus()
          .then((all) => void (state.tools ||= all.some((s) => s.name === "tasky" && s.status === "connected")))
          .catch(() => {})
          .finally(() => (asking = false));
      }
    };
    const timer = setInterval(check, times.check);
    const readUsage = () => (q && state.initialised !== undefined ? deps.meter?.read(q) : undefined);
    const usageTimer = setInterval(() => void readUsage(), times.usage);

    try {
      const options = queryOptions(now, dir, {
        env: claudeEnv(process.env, dir, repo && { ...repo, shell }),
        spawnClaudeCodeProcess: (o) => {
          try {
            return (deps.launch ?? launchClaude)(o, scope, deps.limits, note, repo && { dir, ...repo, shell });
          } catch (error) {
            cannotStart = true;
            throw error;
          }
        },
        stderr: () => {},
        tasky: tools.server,
        webDomains: deps.webDomains,
        repo,
        gate,
      });
      const claude = (q = query({ prompt: prompt(), options }));
      // Never rejects: `query` throws at the end of a session that failed or was interrupted.
      const reading = (async () => {
        try {
          // Each one at once, however slow Tasky is: the SDK would only keep them in memory.
          for await (const message of claude) {
            const bridge = bridgeState(message);
            if (bridge !== undefined) {
              // No sign of life of Claude itself.
              remote?.changed(bridge);
              continue;
            }
            // No hook tells the end of a call that was interrupted.
            if (gate && message.type === "user" && typeof message.message.content !== "string") {
              for (const block of message.message.content) if (block.type === "tool_result") gate.release(block.tool_use_id);
            }
            const started = state.initialised !== undefined;
            reader.read(message);
            if (!started) void readUsage();
            if (message.type === "rate_limit_event") deps.meter?.event(message.rate_limit_info);
            if (state.initialised !== undefined) {
              remote ??= connectRemote(claude, job, (now) => {
                line(`${now.state} in the Claude app`);
                outbox.remote(now);
              }, times.remote);
            }
            if (state.result) {
              // A session that is gone answers with an error. That is no end of the run: a stop still counts.
              answered = !(now.sessionId && isSessionGone(state));
              resultIn();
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
      // Only an open session answers. A run that is being ended doesn't wait for it.
      if (state.result && !halted.signal.aborted && !stop.aborted) await Promise.race([readUsage(), isStopping]);
      closePrompt();
      await within(times.exit, reading);
      claude.close();
      await within(times.exit, reading);
    } catch (error) {
      cannotStart ||= state.began === undefined;
      line(`Claude could not be started (${nameOf(error)})`);
    } finally {
      clearInterval(timer);
      clearInterval(usageTimer);
      remote?.stop();
      closePrompt();
      try {
        q?.close();
      } catch {}
    }

    turns += live.turns();
    worked += live.ms();
    live = { turns: () => 0, ms: () => 0 };
    const gone = await stopped();
    // The last command had no next call. The runner's own git comes after this.
    const cleared = !gone || !shell || (await clearNestedGit(path.join(dir, "repo")).then(() => true, () => false));
    // An older memory kill may still be on record if nothing was launched.
    const memory = gone && !cannotStart ? await ranOutOfMemory() : false;
    sessionId = state.sessionId ?? sessionId;
    usage = (state.result && usageReport(state.result)) ?? usage;

    const ended: Ended = {
      repo: now.config.repo,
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
    return { ended, tools, gone, cleared };
  }

  /** What Claude leaves: the change in the repository, then the result's files. Claude is done by now, and its scope is gone. */
  async function delivered(result: Extract<Outcome, { outcome: "completed" | "blocked" }>, answer: string | undefined, tools: ReturnType<typeof taskyTools>): Promise<Begun | Outcome> {
    let timer: NodeJS.Timeout | undefined;
    const hurry = () => void (timer = setTimeout(() => work.abort(), times.saveInStop));
    if (stop.aborted) hurry();
    else stop.addEventListener("abort", hurry);
    unsaved = [];
    try {
      const outcome = change && result.outcome === "completed" ? await change.end(result, answer ?? "", work.signal) : result;
      if (!("outcome" in outcome)) return outcome;
      if (outcome.outcome !== "completed" && outcome.outcome !== "blocked") return outcome;
      const files = await tools.saveListed(outcome.files, times.save);
      // Tasky cuts it at 20,000: the note must still be there.
      const summary = clean(outcome.summary);
      const note = unsaved.length ? `\n\nThese files could not be saved:\n${unsaved.join("\n").slice(0, 5_000)}` : "";
      return { ...outcome, summary: note ? summary.slice(0, 19_900 - note.length) + note : summary, files };
    } catch (error) {
      heed(error);
      // Claude's session has the result: a resumed run only delivers it.
      if (stop.aborted) return stoppedOutcome("paused");
      line(`its result could not be saved (${nameOf(error)})`);
      return fail("claude_error", "The files of this run could not be saved.", true);
    } finally {
      clearTimeout(timer);
      stop.removeEventListener("abort", hurry);
    }
  }

  async function carryOut(): Promise<Outcome> {
    const ending = () => stoppedOutcome(why === "lost" || !why ? "canceled" : why);
    const free = await within(times.earlier, turn.before, isHalted);
    if (free && !why) {
      earlier = spool.earlier(claim);
      if (earlier) {
        const { sessionId: session, usage: cost, ...end } = earlier.state.finish!;
        line("its end was not delivered, so that is all there is to do");
        usage = cost;
        sessionId = session;
        if (earlier.state.accepted) for (const { seq, ...event } of earlier.unsent()) if (seq >= job.nextSeq) outbox.add(event);
        outbox.open();
        return end;
      }
      claim.begin();
    }
    // Before the limits: an earlier end may still wait here, and a failure for good would replace it.
    if (why) return ending();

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
    const step = job.config.repo?.step;
    let from = job.sessionId;
    if (job.config.repo) {
      change = (deps.openChange ?? (step === "review" ? openReview : openChange))({ job, task, dir, home: deps.home, tasky, redactor, clean, deps: deps.repository, log: line });
      try {
        const begun = await change.begin(halted.signal);
        if (why) return ending();
        if ("outcome" in begun) return begun;
        ({ task, agents } = begun);
        if (begun.fresh) from = null;
      } catch (error) {
        if (why) return ending();
        throw error;
      }
    }

    /** What the sessions before this one cost, if there are several. */
    let spent = 0;
    for (let resume = from; ; resume = null) {
      const seconds = job.config.limits.minutes * 60 - used().seconds;
      if (seconds <= 0) return stoppedOutcome("time_limit");
      const now = { ...job, sessionId: resume, config: { ...job.config, limits: { ...job.config.limits, turns: left.turns - turns, usd: left.usd - spent } } };
      const { ended, tools, gone, cleared } = await session(now, dir, task, seconds);
      if (!gone) return why === "canceled" ? ending() : fail("claude_error", "Claude could not be stopped.");
      if (resume && !why && cleared && isSessionGone(ended)) {
        line("its session is gone, so it starts a new one");
        continue;
      }
      const outcome = resume && !why && isSessionGone(ended) ? stoppedOutcome("stuck_command") : classify(ended);
      if (outcome.outcome === "failed" && outcome.code === "login") deps.meter?.refused();
      // The runner's own git comes after these. Any other end, such as a usage limit, says more than this.
      if (!cleared && ["completed", "blocked", "needs_input"].includes(outcome.outcome)) return why ? ending() : stoppedOutcome("stuck_command");
      if (outcome.outcome === "completed" || outcome.outcome === "blocked") {
        const said = repoAnswer(ended.result, step ?? "code");
        const next = await delivered(outcome.outcome === "blocked" ? { ...outcome, reason: clean(outcome.reason) } : outcome, step === "review" ? said?.review : said?.title, tools);
        if ("outcome" in next) return next;
        // The change moved while Claude reviewed it, so it is reviewed once more, by a new session.
        if (why || stop.aborted) return why ? ending() : stoppedOutcome("paused");
        ({ task, agents } = next);
        spent += ended.result?.total_cost_usd ?? 0;
        if (left.turns - turns < 1) return fail("turn_limit", "Claude reached the turn limit of this stage.");
        if (left.usd - spent <= 0) return fail("size_limit", "Claude reached the cost limit of this stage.");
        // The finish tells the last session's only.
        if (usage) await tasky.sendEvents(job.id, job.lease, { events: [], usage }, work.signal).catch(heed);
        if (why) return ending();
        continue;
      }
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
  if (why === "canceled") outcome = stoppedOutcome("canceled");
  // Nobody cancelled it. If only the token was refused, the next start can still give it back.
  if (why === "lost" && outcome.outcome === "canceled") outcome = stoppedOutcome("paused");
  claim.end(fitFinish({ ...outcome, usage, sessionId, used: used() }));
  if (earlier) claim.replace();
  await deliver({ claim, outbox, tasky, stop, times, told: () => (why === "canceled" || why === "lost" ? why : undefined), log: line });
}
