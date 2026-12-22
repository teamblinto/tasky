// The AI runner: `node src/main.ts`. It checks its settings, tells Tasky how it
// is and claims runs while it has a place free.
import type { ClaimBody, RunJob } from "../../lib/runner.ts";
import pkg from "../package.json" with { type: "json" };
import { loadConfig, type Config } from "./config.ts";
import { checkSystemd, withoutScope } from "./scope.ts";
import { BadToken, createTasky, sleep, TaskyError, type Tasky } from "./tasky.ts";

/**
 * Carries out a claimed run. When `stop` aborts (it may have already), it must
 * pause the run: the process ends 45 s later, whatever is still going.
 */
export type Execute = (job: RunJob, tasky: Tasky, stop: AbortSignal) => Promise<void>;

/** Where a claimed run goes. Null while the runner can't carry one out: it then only reports its health. */
const execute: Execute | null = null;

const BETWEEN_CLAIMS = 2_000;
const BETWEEN_REPORTS = 10_000;
/** The service must be down within 50 s of SIGTERM. */
const HARD_STOP = 45_000;

export async function serve(o: { tasky: Tasky; maxRuns: number; execute: Execute | null; stop: AbortSignal; log: (line: string) => void }): Promise<void> {
  const { tasky, maxRuns, execute, stop, log } = o;
  const running = new Set<Promise<void>>();
  const places = () => (execute ? maxRuns - running.size : 0);
  // Only the name of an unknown error: its message may quote what Claude or a task said.
  const why = (error: unknown) => (error instanceof BadToken || error instanceof TaskyError ? error.message : ((error as Error)?.name ?? "Error"));
  let trouble = "";

  while (!stop.aborted) {
    const body: ClaimBody = { version: pkg.version, want: places(), login: { ok: true, endsAt: null }, usage: null };
    try {
      const { run } = await tasky.claim(body, stop);
      if (trouble) log("claim works again");
      trouble = "";
      // Also after a stop: the run is claimed, so it has to be paused.
      if (run && execute) {
        const done: Promise<void> = execute(run, tasky, stop)
          .catch((error) => log(`run ${run.id} failed: ${why(error)}`))
          .finally(() => running.delete(done));
        running.add(done);
      }
    } catch (error) {
      if (!stop.aborted && why(error) !== trouble) log(`claim failed: ${(trouble = why(error))}`);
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

  const stop = stopOnSignals(process, process.exit, console.log);

  // One line when calls start to fail, not one a try.
  let failing = "";
  const tasky = createTasky({
    url: config.url,
    token: config.token,
    onRetry: (call, why) => {
      if (why !== failing) console.log(`${call}: ${(failing = why)}, trying again`);
    },
  });

  const answered = <T>(reply: T): T => {
    if (failing) console.log("Tasky answers again");
    failing = "";
    return reply;
  };

  console.log(`runner ${pkg.version} started${execute ? `, up to ${config.maxRuns} runs` : ". It cannot carry out runs yet, so it claims none"}`);
  await serve({
    tasky: { ...tasky, claim: (body, signal) => tasky.claim(body, signal).then(answered) },
    maxRuns: config.maxRuns,
    execute,
    stop,
    log: (line) => console.log(line),
  });
  process.exit(0);
}

if (import.meta.main) await main();
