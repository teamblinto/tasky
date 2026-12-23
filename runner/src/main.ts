// The AI runner: `node src/main.ts`. It checks its settings, tells Tasky how it
// is and claims runs while it has a place free (src/run.ts carries them out).
import { homedir } from "node:os";
import path from "node:path";
import type { ClaimBody, RunJob } from "../../lib/runner.ts";
import pkg from "../package.json" with { type: "json" };
import { loadConfig, type Config } from "./config.ts";
import { createGitHub } from "./github.ts";
import { createMeter, type Meter, type readLogin } from "./limits.ts";
import { createRedactor } from "./redact.ts";
import { createRuns, type RunDeps } from "./run.ts";
import { checkSystemd, RUNS_SLICE, stopLeftovers, withoutScope } from "./scope.ts";
import { createShips } from "./ship.ts";
import { createSpool } from "./spool.ts";
import { BadToken, createTasky, sleep, TaskyError, type Tasky } from "./tasky.ts";
import { watchPulls } from "./watch.ts";
import { removeFolders, taskFolders } from "./workspace.ts";

/**
 * Carries out a claimed run. When `stop` aborts (it may have already), it must
 * pause the run: the process ends 45 s later, whatever is still going.
 */
export type Execute = (job: RunJob, tasky: Tasky, stop: AbortSignal) => Promise<void>;

/** The tasks that have a folder here, and the removal of the ones that Tasky says may go. */
export type Folders = { list: () => string[]; remove: (ids: string[]) => Promise<unknown> };

const BETWEEN_CLAIMS = 2_000;
const BETWEEN_REPORTS = 10_000;
const BETWEEN_FOLDERS = 3_600_000;
/** For so long at most runs that Tasky can't be reached for keep others from being claimed, once it answers again. */
const MAX_HOLD = 120_000;
/** The service must be down within 50 s of SIGTERM. */
const HARD_STOP = 45_000;

/** `unheard`: no new run while it is true (`createRuns`). `meter`: the login and the usage that each claim reports. `repos`: without it Tasky gives no run with a repository. */
export async function serve(o: { tasky: Tasky; maxRuns: number; repos?: string[]; execute: Execute; folders: Folders; unheard?: () => boolean; meter?: Pick<Meter, "login" | "usage">; stop: AbortSignal; log: (line: string) => void }): Promise<void> {
  const { tasky, maxRuns, repos, execute, folders, unheard = () => false, meter, stop, log } = o;
  const running = new Set<Promise<void>>();
  /** Since when Tasky answers claims though a run is still unheard. */
  let heldSince: number | undefined;
  const places = () => (unheard() && !(heldSince !== undefined && performance.now() - heldSince >= MAX_HOLD) ? 0 : maxRuns - running.size);
  // Only the name of an unknown error: its message may quote what Claude or a task said.
  const why = (error: unknown) => (error instanceof BadToken || error instanceof TaskyError ? error.message : ((error as Error)?.name ?? "Error"));
  let trouble = "";
  let foldersAt = -Infinity;

  while (!stop.aborted) {
    const login = meter ? await meter.login() : { ok: true, endsAt: null };
    // The check can take a moment.
    if (stop.aborted) break;
    const body: ClaimBody = { version: pkg.version, want: places(), login, usage: meter?.usage() ?? null, ...(repos && { repos }) };
    // A claim is tried until it works, and what it asks for may be out of date by then.
    const quit = new AbortController();
    const watch = setInterval(() => {
      if (body.want > 0 && places() === 0) quit.abort();
    }, 1_000);
    const onStop = () => quit.abort();
    stop.addEventListener("abort", onStop);
    const tellsFolders = performance.now() - foldersAt >= BETWEEN_FOLDERS;
    try {
      if (tellsFolders) body.folders = folders.list();
      const { run, remove } = await tasky.claim(body, quit.signal);
      heldSince = unheard() ? (heldSince ?? performance.now()) : undefined;
      if (tellsFolders) foldersAt = performance.now();
      if (trouble) log("claim works again");
      trouble = "";
      // Also after a stop: the run is claimed, so it has to be paused.
      if (run) {
        const done: Promise<void> = execute(run, tasky, stop)
          .catch((error) => log(`run ${run.id} failed: ${why(error)}`))
          .finally(() => running.delete(done));
        running.add(done);
      }
      // After that: the run that has just come may need its folder. Nothing waits for this.
      if (remove.length) folders.remove(remove).catch((error) => log(`folders were not removed: ${why(error)}`));
    } catch (error) {
      heldSince = undefined;
      if (!quit.signal.aborted && why(error) !== trouble) log(`claim failed: ${(trouble = why(error))}`);
    } finally {
      clearInterval(watch);
      stop.removeEventListener("abort", onStop);
    }
    // 2 s while a place is free, else 10 s, and sooner when a place gets free.
    let waited = 0;
    do {
      await sleep(BETWEEN_CLAIMS, stop);
      waited += BETWEEN_CLAIMS;
    } while (!stop.aborted && places() === 0 && waited < BETWEEN_REPORTS);
  }
  await Promise.allSettled(running);
}

/** The signal that aborts on SIGTERM or SIGINT. The process is ended 45 s later. */
export function stopOnSignals(proc: Pick<NodeJS.EventEmitter, "on">, exit: (code: number) => void, log: (line: string) => void): AbortSignal {
  const stop = new AbortController();
  // `on`, not `once`: a second signal must not kill it halfway through a pause.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    proc.on(signal, () => {
      if (stop.signal.aborted) return;
      log(`${signal}: stopping`);
      stop.abort();
      setTimeout(() => exit(0), HARD_STOP).unref();
    });
  }
  return stop.signal;
}

/** An error nobody caught. Node would print it whole, and its message may quote a task, an address or the token. */
function crashed(error: unknown): void {
  console.error(`crashed: ${error instanceof Error ? error.name : "Error"}`);
  process.exit(1);
}

/**
 * Runs until `stop`. `home` is where the folders are, `slice` where the runs'
 * processes go, `spool` where events wait for Tasky: a trial beside a real
 * runner needs its own of all three, since every process in the slice is ended
 * first, and every file sent. `deps` is for tests.
 */
export async function start(config: Config, o: { stop: AbortSignal; log: (line: string) => void; home?: string; slice?: string; spool?: string; deps?: Partial<RunDeps>; readLogin?: typeof readLogin }): Promise<void> {
  const { stop, log, home, slice = RUNS_SLICE, spool = path.join(home ?? homedir(), "runner", "spool") } = o;
  try {
    await stopLeftovers(slice);
  } catch (error) {
    // Two runs would share a folder.
    log("What an earlier runner left could not be stopped, so this one doesn't start.");
    throw error;
  }

  // One line when calls start to fail, not one a try.
  let failing = "";
  const tasky = createTasky({
    url: config.url,
    token: config.token,
    onRetry: (call, why) => {
      if (why !== failing) log(`${call}: ${(failing = why)}, trying again`);
    },
  });
  const answered = <T>(reply: T): T => {
    if (failing) log("Tasky answers again");
    failing = "";
    return reply;
  };

  const meter = createMeter({ log, readLogin: o.readLogin });
  const redactor = createRedactor({ token: config.token, secrets: config.github && [config.github.keyPem], log });
  const github = config.github && createGitHub({ settings: config.github, redactor });
  // Beside the spool: a trial has its own.
  const ships = github && createShips({ dir: path.dirname(spool), home, github, tasky, redactor, isRunning: (taskId) => runs.isRunning(taskId), log });
  const runs = createRuns({
    meter,
    redactor,
    repository: config.github && github && ships && { github, repos: config.github.repos, review: { github, approvers: config.github.approvers, ships } },
    webDomains: config.webDomains,
    limits: { memoryMax: config.runMemoryMax, slice },
    spool: createSpool({ dir: spool, log }),
    home,
    log,
    ...o.deps,
  });
  log(`runner ${pkg.version} started, up to ${config.maxRuns} runs`);
  // Before the first claim, which could bring one of these runs again.
  const recovered = runs.recover(tasky, stop);
  const following = ships?.follow(stop);
  const watching = config.github && github && ships && watchPulls({ tasky, github, repos: config.github.repos, approvers: config.github.approvers, ships, redactor, log, home }, stop);
  await serve({
    tasky: { ...tasky, claim: (body, signal) => tasky.claim(body, signal).then(answered) },
    maxRuns: config.maxRuns,
    repos: config.github?.repos,
    execute: (job, ...rest) => runs.execute(job, ...rest).finally(() => ships?.over(job)),
    folders: { list: () => taskFolders({ home, log }), remove: (ids) => removeFolders(ids, { home, isRunning: (id) => runs.isRunning(id) || ships?.any()?.taskId === id, log }) },
    unheard: runs.unheard,
    meter,
    stop,
    log,
  });
  await Promise.all([recovered, following, watching]);
}

async function main(): Promise<void> {
  process.on("uncaughtException", crashed);
  process.on("unhandledRejection", crashed);

  let config: Config;
  try {
    config = loadConfig(process.env);
    await checkSystemd();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }

  if (withoutScope()) console.warn("UNSAFE: no systemd user manager, and RUNNER_ALLOW_NO_SCOPE=1. Runs have no memory, CPU or process limit, and a stop can miss processes.");

  await start(config, { stop: stopOnSignals(process, process.exit, console.log), log: (line) => console.log(line) });
  process.exit(0);
}

if (import.meta.main) await main();
