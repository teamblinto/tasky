// What the AI runner does with runs (docs/ai-workflow-implementation-plan.md
// P2-2): it claims the next one under a lease, and a run whose lease ran out
// comes back to the queue. Also what Tasky knows about the runner itself.
//
// Lock order: server/runState.ts. A claim takes a workflow and a run, and the
// `run-requeue` job a run, all with SKIP LOCKED: neither ever waits for a lock
// another change holds, so neither can be part of a deadlock.
import { randomBytes } from "node:crypto";
import { and, desc, eq, exists, gte, inArray, isNotNull, isNull, lt, lte, max, or, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import type { ClaimBody, ClaimReply, RunConfig, RunJob, UsageWindow } from "../lib/runner.ts";
import { ACTIVE_STATES, DEFAULT_LIMITS, DEFAULT_MODEL, type AiRunner } from "../lib/workflow.ts";
import { publish } from "./events.ts";
import type { Tx } from "./mutation.ts";
import { dayStart, todayIn } from "./tasks.ts";

const r = schema.aiRuns;
const t = schema.tasks;
const p = schema.projectWorkflows;
const g = schema.workflowStages;
const s = schema.aiRunnerStatus;

const DAY = 86_400_000;
const LEASE_MS = 60_000;
/** A run lost or failed this many times isn't tried again. */
const MAX_ATTEMPTS = 3;
/** How full a usage window may get before no run starts. */
const FULL_PERCENT = 85;
/** Without a call for this long, the runner is offline. */
const OFFLINE_MS = 2 * 60_000;

const taskChanged = (workspaceId: string, taskId: string, projectId: string) =>
  publish(workspaceId, [{ event: { type: "task", id: taskId, op: "upd" }, to: { places: [{ type: "project", id: projectId }] } }], null);

type RunnerStatus = typeof s.$inferSelect;
type StatusChange = Partial<RunnerStatus> & { state: AiRunner["state"] };

/**
 * Saves what `next` makes of the runner's status, if anything, and returns it.
 * Emits, when the state changed: settings upd to every workspace with a
 * workflow that is on.
 */
async function setRunnerState(next: (old: RunnerStatus | undefined) => StatusChange | null): Promise<StatusChange | null> {
  const db = getDb();
  const { set, changed } = await db.transaction(async (tx) => {
    const [old] = await tx.select().from(s).for("no key update");
    const set = next(old);
    if (set) await tx.insert(s).values({ lastSeen: new Date(), ...set }).onConflictDoUpdate({ target: s.id, set });
    // Never heard of is offline too, as the snapshot says.
    return { set, changed: !!set && set.state !== (old?.state ?? "offline") };
  });
  if (changed) {
    const workspaces = await db
      .selectDistinct({ id: p.workspaceId })
      .from(p)
      .innerJoin(schema.workspaces, and(eq(schema.workspaces.id, p.workspaceId), isNull(schema.workspaces.deletedAt)))
      .where(eq(p.enabled, true));
    for (const { id } of workspaces) publish(id, [{ event: { type: "settings", id, op: "upd" }, to: "workspace" }], null);
  }
  return set;
}

/** The runner's call for work: saves its report, and gives it the next run unless it can't take one. */
export async function claimRun(body: ClaimBody, now = new Date()): Promise<ClaimReply> {
  const status = (await setRunnerState((old) => {
    const usage = body.usage ?? ((old?.usage ?? []) as UsageWindow[]);
    const resets = usage.filter((w) => (w.percent ?? 0) >= FULL_PERCENT && w.resetsAt && Date.parse(w.resetsAt) > now.getTime()).map((w) => Date.parse(w.resetsAt!));
    const state = !body.login.ok ? "login" : resets.length ? "limit" : "ok";
    return { state, pausedUntil: state === "limit" ? new Date(Math.max(...resets)) : null, usage, lastSeen: now, version: body.version, login: body.login };
  }))!;
  return {
    run: body.want > 0 && status.state === "ok" ? await nextRun(now) : null,
    pausedUntil: status.pausedUntil?.toISOString() ?? null,
    // After the claim, so the claimed task's folder stays.
    remove: body.folders?.length ? await unusedFolders(body.folders, now) : [],
  };
}

async function nextRun(now: Date): Promise<RunJob | null> {
  for (;;) {
    const took = await getDb().transaction((tx) => takeRun(tx, now));
    if (!took) return null;
    // Emits: task upd, for the claimed run and for each one the daily limit holds back.
    taskChanged(took.workspaceId, took.taskId, took.projectId);
    if (took.job) return took.job;
  }
}

/** Takes the next due run: claims it, or puts it off when its project is at its daily limit (`job` null). Null when none is due. */
async function takeRun(tx: Tx, now: Date): Promise<{ workspaceId: string; projectId: string; taskId: string; job: RunJob | null } | null> {
  const at = sql`${now.toISOString()}::timestamptz`;
  // The workflow is held too: the settings read below stay as they are, and a
  // save that raises the limit doesn't miss a run that is just being put off.
  const { rows } = await tx.execute<{ id: string }>(sql`
    select r.id from ai_runs r
      join tasks t on t.id = r.task_id and t.deleted_at is null and t.status = r.status_id
      join workspaces w on w.id = r.workspace_id and w.deleted_at is null
      join project_workflows p on p.project_id = r.project_id and p.enabled
      join workflow_stages g on g.project_id = r.project_id and g.status_id = r.status_id and g.mode = 'ai'
    where r.state = 'queued' and r.next_at <= ${at}
      and not exists (select 1 from ai_runs o where o.task_id = r.task_id and o.id <> r.id and o.lease_until > ${at})
    order by array_position(array['Urgent','High','Medium','Normal','Low'], t.priority) nulls last, r.created_at
    limit 1 for no key update of r skip locked for key share of p skip locked`);
  if (!rows.length) return null;
  const [{ run, task, timezone, workflow, stage, statuses }] = await tx
    .select({ run: r, task: { name: t.name, projectId: t.projectId }, timezone: schema.workspaces.timezone, workflow: p, stage: g, statuses: schema.projects.statuses })
    .from(r)
    .innerJoin(t, eq(t.id, r.taskId))
    .innerJoin(schema.workspaces, eq(schema.workspaces.id, r.workspaceId))
    .innerJoin(schema.projects, eq(schema.projects.id, r.projectId))
    .innerJoin(p, eq(p.projectId, r.projectId))
    .innerJoin(g, and(eq(g.projectId, r.projectId), eq(g.statusId, r.statusId)))
    .where(eq(r.id, rows[0].id));
  const took = { workspaceId: run.workspaceId, projectId: task.projectId, taskId: run.taskId };

  if (!run.startedAt) {
    // shortcut: two claims at the same moment may pass the limit by one. Lock the workflow `for no key update` if it must be exact.
    const today = todayIn(timezone, now);
    const started = await tx.$count(r, and(eq(r.projectId, run.projectId), gte(r.startedAt, dayStart(today, timezone))));
    if (started >= workflow.dailyRunLimit) {
      const tomorrow = dayStart(new Date(Date.parse(today) + DAY).toISOString().slice(0, 10), timezone).getTime();
      // At least a minute ahead, whatever the time zone does: a run due now would be picked again at once.
      await tx.update(r).set({ waitReason: "daily_limit", nextAt: new Date(Math.max(tomorrow, now.getTime() + 60_000)) }).where(eq(r.id, run.id));
      return { ...took, job: null };
    }
  }

  const config: RunConfig = (run.config as RunConfig | null) ?? {
    // A project with a workflow has a status list of its own.
    stage: { id: run.statusId, name: ((statuses ?? []) as { id: string; name: string }[]).find((x) => x.id === run.statusId)?.name ?? run.statusId },
    projectInstruction: workflow.instruction,
    stageInstruction: stage.instruction,
    model: stage.model ?? workflow.model ?? DEFAULT_MODEL,
    limits: { ...DEFAULT_LIMITS, ...(stage.limits as Partial<RunConfig["limits"]>) },
    approveAfter: stage.approveAfter,
    network: workflow.network as RunConfig["network"],
    shell: false,
  };
  const lease = randomBytes(32).toString("base64url");
  const attempt = run.attempt + 1;
  await tx
    .update(r)
    .set({ state: "running", attempt, leaseToken: lease, leaseUntil: new Date(now.getTime() + LEASE_MS), startedAt: run.startedAt ?? now, config, waitReason: null })
    .where(eq(r.id, run.id));
  const [{ seq }] = await tx.select({ seq: max(schema.aiRunEvents.seq) }).from(schema.aiRunEvents).where(eq(schema.aiRunEvents.runId, run.id));
  const job: RunJob = {
    id: run.id,
    lease,
    attempt,
    nextSeq: (seq ?? 0) + 1,
    ...took,
    name: `${task.name} · ${config.stage.name}`,
    sessionId: run.sessionId,
    remoteSessionId: run.remoteSessionId,
    config,
    next: await nextMessage(tx, run),
  };
  return { ...took, job };
}

/** What Claude is told first: a person's decision it hasn't had yet, else to go on or to start. */
async function nextMessage(tx: Tx, run: typeof r.$inferSelect): Promise<RunJob["next"]> {
  const q = schema.aiRunRequests;
  const e = schema.aiRunEvents;
  const [last] = await tx
    .select({
      state: q.state,
      payload: q.payload,
      response: q.response,
      // An attempt that saved something since then has had it.
      heard: sql<boolean>`${exists(tx.select({ seq: e.seq }).from(e).where(and(eq(e.runId, q.runId), sql`${e.createdAt} > ${q.decidedAt}`)))}`,
    })
    .from(q)
    .where(and(eq(q.runId, run.id), isNotNull(q.decidedAt)))
    .orderBy(desc(q.decidedAt))
    .limit(1);
  if (last && !last.heard) {
    if (last.state === "changes") return { kind: "changes", text: last.response ?? "" };
    if (last.state === "answered") {
      const questions = ((last.payload as { questions?: string[] }).questions ?? []).map((x, i) => `${i + 1}. ${x}`).join("\n");
      return { kind: "answer", text: `${questions}\n\nAnswer:\n${last.response ?? ""}` };
    }
  }
  return run.sessionId ? { kind: "resume", text: "Continue from where you left off." } : { kind: "start", text: "" };
}

/** Of these task ids, the ones whose folder nobody needs: no such task, or deleted or completed over 30 days ago without an active run. */
async function unusedFolders(ids: string[], now: Date): Promise<string[]> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - 30 * DAY);
  const over = or(lt(t.deletedAt, cutoff), and(eq(t.status, "done"), isNotNull(t.completedAt), lt(t.completedAt, cutoff.toISOString().slice(0, 10))));
  const active = exists(db.select({ id: r.id }).from(r).where(and(eq(r.taskId, t.id), inArray(r.state, [...ACTIVE_STATES]))));
  const kept = await db.select({ id: t.id }).from(t).where(and(inArray(t.id, ids), or(sql`${over} is not true`, active)));
  const keep = new Set(kept.map((x) => x.id));
  return ids.filter((id) => !keep.has(id));
}

/**
 * The `run-requeue` job: queues a run whose lease ran out again, or ends it at
 * its third loss, and ends the lease of a run that is over. The token stays,
 * so the old runner can still go on with it until someone else claims it.
 * Emits: task upd.
 *
 * Nothing until the app has been up for 90 seconds: a deploy can outlast the
 * leases, and the runner needs a moment to renew them.
 */
export async function requeueRuns(workspaceId: string, now: Date, uptime = process.uptime()): Promise<{ requeued: number; lost: number }> {
  const counts = { requeued: 0, lost: 0 };
  if (uptime < 90) return counts;
  const db = getDb();
  const expired = and(eq(r.workspaceId, workspaceId), lte(r.leaseUntil, now));
  const runs = await db.select({ id: r.id }).from(r).where(expired);
  for (const { id } of runs) {
    const changed = await db.transaction(async (tx) => {
      // Checked again with the row held: it may have been renewed, claimed or cancelled meanwhile.
      const [run] = await tx.select({ state: r.state, attempt: r.attempt, taskId: r.taskId }).from(r).where(and(eq(r.id, id), expired)).for("no key update", { skipLocked: true });
      if (!run) return null;
      const lost = run.attempt >= MAX_ATTEMPTS;
      await tx
        .update(r)
        .set({
          leaseUntil: null,
          ...(run.state !== "running"
            ? {}
            : lost
              ? { state: "failed", finishedAt: now, error: { code: "runner_lost", message: "The AI runner stopped responding.", retryable: true } }
              : { state: "queued", waitReason: "retry", nextAt: new Date(now.getTime() + 30_000 * 2 ** run.attempt) }),
        })
        .where(eq(r.id, id));
      if (run.state !== "running") return null;
      const [task] = await tx.select({ projectId: t.projectId }).from(t).where(eq(t.id, run.taskId));
      return { lost, taskId: run.taskId, projectId: task.projectId };
    });
    if (!changed) continue;
    counts[changed.lost ? "lost" : "requeued"]++;
    taskChanged(workspaceId, changed.taskId, changed.projectId);
  }
  return counts;
}

/** The `runner-status` job: a runner that went quiet is offline. One row for all workspaces, so only the first one's turn changes it. */
export async function markRunnerOffline(now: Date): Promise<{ offline: number }> {
  const set = await setRunnerState((old) => (old && old.state !== "offline" && old.lastSeen.getTime() < now.getTime() - OFFLINE_MS ? { state: "offline", pausedUntil: null } : null));
  return { offline: set ? 1 : 0 };
}
