// Scheduled jobs (Phase 16; architecture.md §10). One 60 s setInterval in
// server.ts runs every job in turn. Each job holds a session-level
// pg_try_advisory_lock of its own for its whole run, so two processes (a
// deploy overlap) never run the same job at once; the loser just skips.
// Daily jobs record a `job_runs` row per workspace-local day ("today" is
// `workspaces.timezone`, O12) and skip a day already done. Logs carry ids
// and counts only.
import { and, eq, isNull } from "drizzle-orm";
import { getDb, getPool } from "../../db/client.ts";
import * as schema from "../../db/schema.ts";
import { logLine } from "../log.ts";
import { todayIn } from "../tasks.ts";
import { runAuthCleanup, runDocSizeLog, runEventsPurge, runInboxCap, runTrashPurge } from "./daily.ts";
import { runDueReminders } from "./due.ts";
import { runRepeats } from "./repeats.ts";
import { markRunnerOffline, requeueRuns } from "../runs.ts";
import { watchChanges } from "../repo.ts";
import { sweepRuns } from "../runState.ts";
import { kickPush } from "../pushSend.ts";
import { dateParts } from "../../lib/dateFormat.ts";
import { runWorkspacePurge } from "../workspaces.ts";

type Counts = Record<string, number>;
export type Job = {
  name: string;
  /** Once per workspace-local day (or, `global`, once per UTC day) instead of every tick. */
  daily: boolean;
  global?: boolean;
  /** Daily jobs: not before this hour, workspace time. */
  fromHour?: number;
  run: (workspaceId: string, today: string, now: Date) => Promise<Counts>;
};

export const JOBS: Job[] = [
  { name: "repeats", daily: false, run: (ws, today, now) => runRepeats(ws, today, now) },
  { name: "run-sweep", daily: false, run: (ws) => sweepRuns(ws) },
  { name: "run-requeue", daily: false, run: (ws, _today, now) => requeueRuns(ws, now) },
  { name: "repo-watch", daily: false, run: (ws, _today, now) => watchChanges(ws, now) },
  { name: "runner-status", daily: false, run: (_ws, _today, now) => markRunnerOffline(now) },
  // After `repeats`, which may have moved a missed task on.
  { name: "due-reminders", daily: true, fromHour: 8, run: (ws, today) => runDueReminders(ws, today) },
  { name: "trash-purge", daily: true, run: (ws, _today, now) => runTrashPurge(ws, now) },
  { name: "run-events-purge", daily: true, run: (ws, _today, now) => runEventsPurge(ws, now) },
  { name: "inbox-cap", daily: true, run: (ws, _today, now) => runInboxCap(ws, now) },
  { name: "doc-size-log", daily: true, run: (ws) => runDocSizeLog(ws) },
  { name: "auth-cleanup", daily: true, global: true, run: (_ws, _today, now) => runAuthCleanup(now) },
  { name: "workspace-purge", daily: true, global: true, run: (_ws, _today, now) => runWorkspacePurge(now) },
];

const errorName = (error: unknown) => (error as Error)?.name ?? "Error";

/** Runs `fn` unless `job_runs` already has (key, day); records the day after it succeeds. */
async function once(key: string, day: string, fn: () => Promise<Counts>): Promise<Counts | null> {
  const db = getDb();
  const [done] = await db.select({ job: schema.jobRuns.job }).from(schema.jobRuns).where(and(eq(schema.jobRuns.job, key), eq(schema.jobRuns.day, day)));
  if (done) return null;
  const counts = await fn();
  await db.insert(schema.jobRuns).values({ job: key, day }).onConflictDoNothing();
  return counts;
}

/** One job over every workspace; a workspace that fails is logged and the rest go on. */
async function work(job: Job, now: Date): Promise<void> {
  const report = (workspace: string | null, counts: Counts | null, started: number) => {
    if (counts && (job.daily || Object.values(counts).some(Boolean))) logLine({ level: "info", msg: "job", job: job.name, workspace, ...counts, ms: Date.now() - started });
  };
  if (job.global) {
    const started = Date.now();
    const day = now.toISOString().slice(0, 10);
    report(null, await once(job.name, day, () => job.run("", day, now)), started);
    return;
  }
  // A deleted workspace is frozen until it is restored or purged (workspace-purge, a global job).
  const workspaces = await getDb().select({ id: schema.workspaces.id, timezone: schema.workspaces.timezone }).from(schema.workspaces).where(isNull(schema.workspaces.deletedAt));
  for (const ws of workspaces) {
    const started = Date.now();
    const today = todayIn(ws.timezone, now);
    try {
      if (job.fromHour && dateParts(now, { timeZone: ws.timezone })!.h < job.fromHour) continue;
      const counts = job.daily ? await once(`${job.name}:${ws.id}`, today, () => job.run(ws.id, today, now)) : await job.run(ws.id, today, now);
      report(ws.id, counts, started);
    } catch (error) {
      logLine({ level: "error", msg: "job failed", job: job.name, workspace: ws.id, error: errorName(error) });
    }
  }
}

/**
 * Runs `job` once if no other session holds its lock. Resolves to whether it
 * ran. The lock is session-level, so it lives on one pooled connection that
 * is held for the run (the job's own queries use other connections).
 */
export async function runJob(job: Job, now = new Date()): Promise<boolean> {
  const pool = getPool();
  if (!pool) return false;
  const client = await pool.connect();
  const key = `tasky-job:${job.name}`;
  let broken = false;
  try {
    const { rows } = await client.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext($1)) as ok", [key]);
    if (!rows[0]?.ok) return false;
    try {
      await work(job, now);
    } finally {
      // A connection that can't unlock is dropped, which releases the lock too.
      await client.query("select pg_advisory_unlock(hashtext($1))", [key]).catch(() => (broken = true));
    }
    return true;
  } catch (error) {
    broken = true;
    throw error;
  } finally {
    client.release(broken);
  }
}

// A test build runs only the jobs that aren't daily, every 5 s, so the live
// E2E sees a copy quickly and the daily jobs never purge or trim the frozen seed.
const TEST_BUILD = process.env.TASKY_TEST_BUILD === "1";
const EVERY_MS = TEST_BUILD ? 5_000 : 60_000;
const activeJobs = () => (TEST_BUILD ? JOBS.filter((j) => !j.daily) : JOBS);

/** Every job once, in order. */
export async function runJobs(now = new Date(), jobs: readonly Job[] = activeJobs()): Promise<void> {
  for (const job of jobs) {
    await runJob(job, now).catch((error: unknown) => logLine({ level: "error", msg: "job failed", job: job.name, error: errorName(error) }));
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
let running: Promise<void> | null = null;

/** Starts the ticker (now, then every minute). A tick still running when the next is due is not doubled. */
export function startJobs(): void {
  // TASKY_JOBS=off: a process sharing another's database (the E2E harness's production build) leaves the jobs to it.
  // A deployed host ignores it: purges and caps must not stop silently.
  const off = process.env.TASKY_JOBS === "off" && process.env.TASKY_DEPLOYED !== "1";
  if (timer || !getPool() || off) return;
  const tick = () => {
    if (!running) running = runJobs().finally(() => (running = null));
    kickPush();
  };
  timer = setInterval(tick, EVERY_MS);
  tick();
}

/** Stops the ticker and waits for a run in progress (SIGTERM, before the pool closes). */
export async function stopJobs(): Promise<void> {
  clearInterval(timer);
  timer = undefined;
  await running;
}
