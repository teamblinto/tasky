// Phase 16 scheduled jobs against real Postgres (and the bucket, when
// S3_ENDPOINT is set) and the parity seed, with a fake clock (Date only):
// - each job does nothing new on a second run, and two overlapping runs
//   (two processes: the advisory lock; two workers: SKIP LOCKED) don't run it twice
// - a repeating task due yesterday makes its next copy exactly once, quietly,
//   with its events routed to the project (SEC-16); catch-up and "reopen"
// - trash-purge removes 30-day-old trash with its rows, files and bucket
//   objects, and old batch-deleted comments and time entries
// - run-events-purge removes 30-day-old events of AI runs, never the result
// - inbox-cap keeps the newest 200 and every unread one
// - doc-size-log logs ids and sizes only; expired sessions and verifications go
// - run-requeue brings lost AI runs back, and ends them at the third loss;
//   runner-status reports a runner that went quiet
// - daily jobs write one job_runs row per workspace-local day
import { readFileSync } from "node:fs";
import { and, eq, inArray, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import type { Routed } from "@/server/events";

const hasDb = !!process.env.DATABASE_URL;
const hasS3 = !!process.env.S3_ENDPOINT;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

const { setPublisher } = await import("@/server/events");
const { JOBS, runJob } = await import("@/server/jobs/runner");
const { requeueRuns } = await import("@/server/runs");
const { runRepeats } = await import("@/server/jobs/repeats");
const { fileKey, getObject, putObject } = await import("@/server/bucket");

const WS = SEED_WORKSPACE_ID;
const WEBSITE = "r4x8b3nf6a";
const OWNER = "demo-omar";
const MEMBER = "demo-yusuf";
const SEED_ENTRY = "demo-trash-1";
/** The seed's time zone is UTC, so "today" is NOW's UTC date. */
const NOW = new Date("2026-12-10T10:00:00.000Z");
const TODAY = "2026-12-10";
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const isoDaysFrom = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

const db = () => getDb();
const job = (name: string) => JOBS.find((j) => j.name === name)!;
let n = 0;
const nid = (prefix = "zj") => `${prefix}${(n++).toString(36).padStart(10 - prefix.length, "0")}`;

const WEEKLY = { every: 1, unit: "week", when: "schedule", mode: "copy", ends: "never", count: 4, done: 0, skipWk: false };
async function repeating(name: string, due: string, repeat: Record<string, unknown> = WEEKLY, assignee: string | null = MEMBER): Promise<string> {
  const id = nid();
  await db().insert(schema.tasks).values({ id, workspaceId: WS, projectId: WEBSITE, name, status: "todo", priority: "Normal", assigneeId: assignee, due, repeat, descHtml: "<p>Steps</p>", descText: "Steps" });
  return id;
}
const named = (name: string) => db().select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, WS), eq(schema.tasks.name, name))).orderBy(schema.tasks.seq);

describe.skipIf(!hasDb)("Phase 16: scheduled jobs", () => {
  const events: Routed[] = [];
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    await db().delete(schema.jobRuns);
    events.length = 0;
  });
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  describe("repeats", () => {
    it("a repeating task due yesterday makes its next copy exactly once, quietly", async () => {
      const yesterday = isoDaysFrom(TODAY, -1);
      const id = await repeating("Weekly report", yesterday);
      expect(await runJob(job("repeats"))).toBe(true);
      expect(await runJob(job("repeats"))).toBe(true);
      const rows = await named("Weekly report");
      expect(rows).toHaveLength(2);
      const [orig, copy] = rows;
      expect(orig.id).toBe(id);
      // The overdue task stays as it is but stops repeating.
      expect(orig).toMatchObject({ status: "todo", due: yesterday, repeat: null });
      expect(copy).toMatchObject({ status: "todo", due: isoDaysFrom(yesterday, 7), assigneeId: MEMBER, descHtml: "<p>Steps</p>", createdBy: null });
      expect(copy.repeat).toMatchObject({ when: "schedule", done: 1 });
      // History with no actor ("Repeated"), and no notifications (quiet).
      const lines = await db().select().from(schema.activity).where(inArray(schema.activity.taskId, [orig.id, copy.id]));
      expect(lines.map((l) => [l.taskId, l.type, l.actorId])).toEqual(expect.arrayContaining([[orig.id, "repeat", null], [copy.id, "created", null]]));
      expect(await db().select().from(schema.notifications).where(inArray(schema.notifications.taskId, [orig.id, copy.id]))).toEqual([]);
      // SEC-16: ids only, routed to the task's project like a request's events.
      const at = { places: [{ type: "project", id: WEBSITE }] };
      expect(events).toEqual([
        { event: { type: "task", id: orig.id, op: "upd" }, to: at },
        { event: { type: "task", id: copy.id, op: "new" }, to: at },
      ]);
    });

    it("catches up missed periods: only the first occurrence from today on is made", async () => {
      const due = isoDaysFrom(TODAY, -15);
      await repeating("Catch-up", due);
      await runJob(job("repeats"));
      const [, copy] = await named("Catch-up");
      // -15 → -8 → -1 (missed, counted as done) → +6.
      expect(copy.due).toBe(isoDaysFrom(TODAY, 6));
      expect(copy.repeat).toMatchObject({ done: 3 });
    });

    it('"reopen" moves the task itself on, keeping its status; nothing on a second run', async () => {
      const id = await repeating("Reopener", isoDaysFrom(TODAY, -2), { ...WEEKLY, mode: "reopen" });
      await runJob(job("repeats"));
      await runJob(job("repeats"));
      const rows = await named("Reopener");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id, status: "todo", due: isoDaysFrom(TODAY, 5), lastDone: null });
    });

    it("leaves tasks due today, done, on-completion repeats and finished repeats alone", async () => {
      await repeating("Due today", TODAY);
      await repeating("On completion", isoDaysFrom(TODAY, -1), { ...WEEKLY, when: "done" });
      const done = await repeating("Already done", isoDaysFrom(TODAY, -1));
      await db().update(schema.tasks).set({ status: "done" }).where(eq(schema.tasks.id, done));
      const last = await repeating("Last time", isoDaysFrom(TODAY, -1), { ...WEEKLY, ends: "count", count: 1, done: 1 });
      await runJob(job("repeats"));
      for (const name of ["Due today", "On completion", "Already done", "Last time"]) expect(await named(name)).toHaveLength(1);
      // A finished repeat just stops (no copy), so it isn't picked up again.
      expect((await named("Last time"))[0]).toMatchObject({ id: last, repeat: null });
    });

    it("a copy's assignee who can no longer open the project is left unassigned", async () => {
      await repeating("Former member's task", isoDaysFrom(TODAY, -1), WEEKLY, MEMBER);
      await db().delete(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)));
      await runJob(job("repeats"));
      const [, copy] = await named("Former member's task");
      expect(copy.assigneeId).toBeNull();
    });

    it("two processes: the second can't take the lock while the first holds it", async () => {
      await repeating("Locked", isoDaysFrom(TODAY, -1));
      const other = new pg.Client({ connectionString: process.env.DATABASE_URL });
      await other.connect();
      try {
        await other.query("select pg_advisory_lock(hashtext('tasky-job:repeats'))");
        expect(await runJob(job("repeats"))).toBe(false);
        expect(await named("Locked")).toHaveLength(1);
        await other.query("select pg_advisory_unlock(hashtext('tasky-job:repeats'))");
        expect(await runJob(job("repeats"))).toBe(true);
        expect(await named("Locked")).toHaveLength(2);
      } finally {
        await other.end();
      }
    });

    it("two overlapping runs make each copy once (the lock, then SKIP LOCKED and the WHERE clause)", async () => {
      for (let i = 0; i < 5; i++) await repeating(`Overlap ${i}`, isoDaysFrom(TODAY, -1));
      await Promise.all([runJob(job("repeats")), runJob(job("repeats"))]);
      // Past the lock: two workers on the same rows at once.
      for (let i = 5; i < 10; i++) await repeating(`Overlap ${i}`, isoDaysFrom(TODAY, -1));
      await Promise.all([runRepeats(WS, TODAY, NOW), runRepeats(WS, TODAY, NOW)]);
      for (let i = 0; i < 10; i++) expect(await named(`Overlap ${i}`)).toHaveLength(2);
    });
  });

  describe("run-requeue", () => {
    const lost = async (over: Partial<typeof schema.aiRuns.$inferInsert> = {}) => {
      const id = nid();
      const taskId = nid();
      await db().insert(schema.tasks).values({ id: taskId, workspaceId: WS, projectId: WEBSITE, name: "AI task", status: "progress", priority: "Normal" });
      await db().insert(schema.aiRuns).values({ id, workspaceId: WS, projectId: WEBSITE, taskId, statusId: "progress", state: "running", attempt: 1, leaseToken: "lease", leaseUntil: new Date(NOW.getTime() - 1), ...over });
      return { id, taskId };
    };
    const run = async (id: string) => (await db().select().from(schema.aiRuns).where(eq(schema.aiRuns.id, id)))[0];
    const at = { places: [{ type: "project", id: WEBSITE }] };

    it("queues a lost run again after a growing wait, keeping its token, and ends it at the third loss", async () => {
      const [first, second, third] = [await lost(), await lost({ attempt: 2 }), await lost({ attempt: 3 })];
      expect(await requeueRuns(WS, NOW, 90)).toEqual({ requeued: 2, lost: 1 });
      const queued = { state: "queued", waitReason: "retry", leaseToken: "lease", leaseUntil: null, finishedAt: null };
      expect(await run(first.id)).toMatchObject({ ...queued, attempt: 1, nextAt: new Date(NOW.getTime() + 60_000) });
      expect(await run(second.id)).toMatchObject({ ...queued, attempt: 2, nextAt: new Date(NOW.getTime() + 120_000) });
      expect(await run(third.id)).toMatchObject({ state: "failed", attempt: 3, leaseToken: "lease", leaseUntil: null, finishedAt: NOW, error: { code: "runner_lost", message: expect.any(String), retryable: true } });
      // An open panel reloads on the run's event: nothing else follows the third loss.
      expect(events).toHaveLength(6);
      for (const { id, taskId } of [first, second, third]) {
        expect(events).toContainEqual({ event: { type: "task", id: taskId, op: "upd" }, to: at });
        expect(events).toContainEqual({ event: { type: "run", id, op: "upd" }, to: at });
      }
      events.length = 0;
      expect(await requeueRuns(WS, NOW, 90)).toEqual({ requeued: 0, lost: 0 });
      expect(events).toEqual([]);
    });

    it("leaves live leases, and only ends the lease of a run that is over", async () => {
      const live = await lost({ leaseUntil: new Date(NOW.getTime() + 1) });
      const canceled = await lost({ state: "canceled" });
      expect(await requeueRuns(WS, NOW, 90)).toEqual({ requeued: 0, lost: 0 });
      expect(await run(live.id)).toMatchObject({ state: "running", leaseUntil: new Date(NOW.getTime() + 1) });
      expect(await run(canceled.id)).toMatchObject({ state: "canceled", leaseToken: "lease", leaseUntil: null });
      expect(events).toEqual([]);
    });

    it("does nothing until the app has been up for 90 seconds", async () => {
      const { id } = await lost();
      expect(await requeueRuns(WS, NOW, 89.9)).toEqual({ requeued: 0, lost: 0 });
      expect((await run(id)).state).toBe("running");
    });

    it("leaves a run someone else is changing for the next time", async () => {
      const { id } = await lost();
      await db().transaction(async (tx) => {
        await tx.update(schema.aiRuns).set({ leaseUntil: new Date(NOW.getTime() + 60_000) }).where(eq(schema.aiRuns.id, id));
        expect(await requeueRuns(WS, NOW, 90)).toEqual({ requeued: 0, lost: 0 });
      });
      await requeueRuns(WS, NOW, 90);
      expect((await run(id)).state).toBe("running");
    });

    it("two at once count a loss once", async () => {
      const { id } = await lost();
      const both = await Promise.all([requeueRuns(WS, NOW, 90), requeueRuns(WS, NOW, 90)]);
      expect(both.reduce((n, c) => n + c.requeued, 0)).toBe(1);
      expect((await run(id)).state).toBe("queued");
    });

    it("runs every minute", () => expect(job("run-requeue").daily).toBe(false));
  });

  describe("runner-status", () => {
    afterEach(() => db().delete(schema.aiRunnerStatus));

    it("reports a runner not seen for over two minutes as offline, once", async () => {
      await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: WS, enabled: true });
      expect(job("runner-status").daily).toBe(false);
      await runJob(job("runner-status"));
      expect(await db().select().from(schema.aiRunnerStatus)).toEqual([]);
      await db().insert(schema.aiRunnerStatus).values({ lastSeen: new Date(NOW.getTime() - 120_000), state: "limit", pausedUntil: new Date(NOW.getTime() + DAY), usage: [] });
      await runJob(job("runner-status"));
      expect(events).toEqual([]);
      vi.setSystemTime(new Date(NOW.getTime() + 1));
      await runJob(job("runner-status"));
      await runJob(job("runner-status"));
      expect(await db().select().from(schema.aiRunnerStatus)).toMatchObject([{ state: "offline", pausedUntil: null }]);
      expect(events).toEqual([{ event: { type: "settings", id: WS, op: "upd" }, to: "workspace" }]);
    });
  });

  describe("trash-purge", () => {
    async function trashedTask(name: string, deletedAt: Date) {
      const id = nid();
      const trashId = nid("zr");
      await db().insert(schema.trash).values({ id: trashId, workspaceId: WS, type: "task", rootId: id, name, projectId: WEBSITE, ownerId: OWNER, deletedBy: OWNER, deletedAt, deletedBatch: nid("zb") });
      await db().insert(schema.tasks).values({ id, workspaceId: WS, projectId: WEBSITE, name, status: "todo", priority: "Normal", deletedAt, deletedBatch: nid("zb"), trashId });
      return { id, trashId };
    }

    it("removes trash older than 30 days with its rows, and old batch-deleted comments and time entries; nothing new on a second run", async () => {
      const old = await trashedTask("Old trash", daysAgo(31));
      const fresh = await trashedTask("Fresh trash", daysAgo(29));
      const live = await repeating("Live task", TODAY, { ...WEEKLY, when: "done" });
      const oldComment = nid("zc");
      const newComment = nid("zc");
      await db().insert(schema.comments).values([
        { id: oldComment, workspaceId: WS, taskId: live, authorId: OWNER, html: "<p>old</p>", deletedAt: daysAgo(31), deletedBatch: nid("zb") },
        { id: newComment, workspaceId: WS, taskId: live, authorId: OWNER, html: "<p>new</p>", deletedAt: daysAgo(2), deletedBatch: nid("zb") },
      ]);
      const oldEntry = nid("ze");
      const newEntry = nid("ze");
      await db().insert(schema.timeEntries).values([
        { id: oldEntry, workspaceId: WS, taskId: live, userId: OWNER, date: "2026-11-01", mins: 30, deletedAt: daysAgo(40), deletedBatch: nid("zb") },
        { id: newEntry, workspaceId: WS, taskId: live, userId: OWNER, date: "2026-12-01", mins: 30, deletedAt: daysAgo(1), deletedBatch: nid("zb") },
      ]);

      expect(await runJob(job("trash-purge"))).toBe(true);
      expect(await db().select().from(schema.tasks).where(eq(schema.tasks.id, old.id))).toEqual([]);
      expect(await db().select().from(schema.trash).where(eq(schema.trash.id, old.trashId))).toEqual([]);
      expect(await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.id, fresh.id))).toHaveLength(1);
      expect((await db().select({ id: schema.trash.id }).from(schema.trash).where(eq(schema.trash.workspaceId, WS))).map((r) => r.id).sort()).toEqual([fresh.trashId, SEED_ENTRY].sort());
      expect((await db().select({ id: schema.comments.id }).from(schema.comments).where(inArray(schema.comments.id, [oldComment, newComment]))).map((r) => r.id)).toEqual([newComment]);
      expect((await db().select({ id: schema.timeEntries.id }).from(schema.timeEntries).where(inArray(schema.timeEntries.id, [oldEntry, newEntry]))).map((r) => r.id)).toEqual([newEntry]);
      // job_runs: one row per workspace-local day; the same day is skipped.
      expect(await db().select().from(schema.jobRuns).where(eq(schema.jobRuns.job, `trash-purge:${WS}`))).toEqual([expect.objectContaining({ day: TODAY })]);

      // The next day: nothing new to remove (the WHERE clause), and Fresh is still 29+1 = 30 days, not older.
      vi.setSystemTime(new Date(NOW.getTime() + DAY - 60_000));
      const before = await db().select({ n: sql<number>`count(*)::int` }).from(schema.tasks).where(eq(schema.tasks.workspaceId, WS));
      expect(await runJob(job("trash-purge"))).toBe(true);
      expect(await db().select({ n: sql<number>`count(*)::int` }).from(schema.tasks).where(eq(schema.tasks.workspaceId, WS))).toEqual(before);
      expect(await db().select().from(schema.jobRuns).where(eq(schema.jobRuns.job, `trash-purge:${WS}`))).toHaveLength(2);
    });

    it.skipIf(!hasS3)("removes the bucket objects of purged files, and of files batch-deleted over 30 days ago", async () => {
      // The bucket checks request signatures against its own clock: sign with the real one, and hand the job NOW.
      vi.useRealTimers();
      const old = await trashedTask("Old with file", daysAgo(31));
      const put = async (ownerId: string, deletedAt: Date | null, deletedBatch: string | null) => {
        const id = nid("zf");
        const key = fileKey(WS, id);
        const bytes = new TextEncoder().encode(`file ${id}`);
        await putObject(key, bytes, bytes.length, "text/plain");
        await db().insert(schema.files).values({ id, workspaceId: WS, key, name: `${id}.txt`, size: bytes.length, mime: "text/plain", uploadedBy: OWNER, ownerType: "task", ownerId, deletedAt, deletedBatch });
        return { id, key };
      };
      const live = await repeating("Has files", TODAY, { ...WEEKLY, when: "done" });
      const purged = await put(old.id, null, null);
      const oldRemoved = await put(live, daysAgo(31), nid("zb"));
      const recentRemoved = await put(live, daysAgo(3), nid("zb"));
      const kept = await put(live, null, null);

      await job("trash-purge").run(WS, TODAY, NOW);
      for (const f of [purged, oldRemoved]) {
        expect(await db().select().from(schema.files).where(eq(schema.files.id, f.id))).toEqual([]);
        expect(await getObject(f.key)).toBeNull();
      }
      for (const f of [recentRemoved, kept]) {
        expect(await db().select({ id: schema.files.id }).from(schema.files).where(eq(schema.files.id, f.id))).toHaveLength(1);
        expect(await getObject(f.key)).not.toBeNull();
      }
    });
  });

  describe("run-events-purge", () => {
    it("removes events older than 30 days, keeps the run and its result, and leaves other workspaces to their own turn", async () => {
      const taskId = nid();
      const id = nid();
      await db().insert(schema.tasks).values({ id: taskId, workspaceId: WS, projectId: WEBSITE, name: "AI task", status: "progress", priority: "Normal" });
      await db().insert(schema.aiRuns).values({ id, workspaceId: WS, projectId: WEBSITE, taskId, statusId: "progress", state: "succeeded", result: { summary: "Done", files: [] } });
      const event = (seq: number, createdAt: Date) => ({ runId: id, seq, kind: "message", payload: { text: "x" }, createdAt });
      await db().insert(schema.aiRunEvents).values([event(1, daysAgo(31)), event(2, new Date(daysAgo(30).getTime() - 1)), event(3, daysAgo(30)), event(4, NOW)]);
      const before = await db().select().from(schema.aiRuns);
      expect(await job("run-events-purge").run("another", TODAY, NOW)).toEqual({ events: 0 });
      expect(await job("run-events-purge").run(WS, TODAY, NOW)).toEqual({ events: 2 });
      expect(await job("run-events-purge").run(WS, TODAY, NOW)).toEqual({ events: 0 });
      expect((await db().select().from(schema.aiRunEvents)).map((e) => e.seq).sort()).toEqual([3, 4]);
      expect(await db().select().from(schema.aiRuns)).toEqual(before);
      expect(events).toEqual([]);
    });

    it("passes over an event someone else is deleting, without waiting", async () => {
      const taskId = nid();
      const id = nid();
      await db().insert(schema.tasks).values({ id: taskId, workspaceId: WS, projectId: WEBSITE, name: "AI task", status: "progress", priority: "Normal" });
      await db().insert(schema.aiRuns).values({ id, workspaceId: WS, projectId: WEBSITE, taskId, statusId: "progress", state: "succeeded" });
      await db().insert(schema.aiRunEvents).values([1, 2].map((seq) => ({ runId: id, seq, kind: "message", payload: { text: "x" }, createdAt: daysAgo(31) })));
      await db().transaction(async (tx) => {
        await tx.delete(schema.aiRunEvents).where(eq(schema.aiRunEvents.seq, 1));
        expect(await job("run-events-purge").run(WS, TODAY, NOW)).toEqual({ events: 1 });
      });
    });

    it("runs once a day", () => expect(job("run-events-purge")).toMatchObject({ daily: true }));
  });

  describe("inbox-cap", () => {
    it("keeps each person's newest 200 and every unread one; nothing new on a second run", async () => {
      await db().delete(schema.notifications).where(and(eq(schema.notifications.workspaceId, WS), eq(schema.notifications.recipientId, MEMBER)));
      const rows: (typeof schema.notifications.$inferInsert)[] = [];
      // 210 read ones, newest first by created_at, then 5 older unread ones and 1 older cleared one.
      for (let i = 0; i < 210; i++) rows.push({ id: `zn-read-${i}`, workspaceId: WS, recipientId: MEMBER, kind: "task", createdAt: new Date(NOW.getTime() - i * 60_000), readAt: NOW });
      for (let i = 0; i < 5; i++) rows.push({ id: `zn-unread-${i}`, workspaceId: WS, recipientId: MEMBER, kind: "task", createdAt: daysAgo(10 + i) });
      rows.push({ id: "zn-cleared", workspaceId: WS, recipientId: MEMBER, kind: "task", createdAt: daysAgo(20), clearedAt: NOW });
      await db().insert(schema.notifications).values(rows);

      await runJob(job("inbox-cap"));
      const left = (await db().select({ id: schema.notifications.id }).from(schema.notifications).where(and(eq(schema.notifications.workspaceId, WS), eq(schema.notifications.recipientId, MEMBER)))).map((r) => r.id);
      expect(left).toHaveLength(205);
      for (let i = 0; i < 200; i++) expect(left).toContain(`zn-read-${i}`);
      for (let i = 0; i < 5; i++) expect(left).toContain(`zn-unread-${i}`);
      expect(left).not.toContain("zn-read-200");
      expect(left).not.toContain("zn-cleared");

      // A second run, even on another day: the unread ones still stay.
      vi.setSystemTime(new Date(NOW.getTime() + DAY));
      await runJob(job("inbox-cap"));
      expect(await db().select({ id: schema.notifications.id }).from(schema.notifications).where(and(eq(schema.notifications.workspaceId, WS), eq(schema.notifications.recipientId, MEMBER)))).toHaveLength(205);
    });
  });

  describe("inbox-cap and the runner's notes", () => {
    // A deleted row is sent again: its dedupe key is what says it was sent.
    it("keeps those of the last 8 days, however many notes are newer", async () => {
      await db().delete(schema.notifications).where(and(eq(schema.notifications.workspaceId, WS), eq(schema.notifications.recipientId, MEMBER)));
      const rows: (typeof schema.notifications.$inferInsert)[] = [];
      for (let i = 0; i < 200; i++) rows.push({ id: `zn-new-${i}`, workspaceId: WS, recipientId: MEMBER, kind: "task", createdAt: new Date(NOW.getTime() - i * 60_000), readAt: NOW });
      rows.push({ id: "zn-run-new", workspaceId: WS, recipientId: MEMBER, kind: "runner", createdAt: daysAgo(7), clearedAt: NOW });
      rows.push({ id: "zn-run-old", workspaceId: WS, recipientId: MEMBER, kind: "runner", createdAt: daysAgo(9), readAt: NOW });
      await db().insert(schema.notifications).values(rows);
      await runJob(job("inbox-cap"));
      const left = (await db().select({ id: schema.notifications.id }).from(schema.notifications).where(and(eq(schema.notifications.workspaceId, WS), eq(schema.notifications.recipientId, MEMBER), eq(schema.notifications.kind, "runner")))).map((r) => r.id);
      expect(left).toEqual(["zn-run-new"]);
    });
  });

  describe("doc-size-log and auth cleanup", () => {
    it("logs a doc over 1 MiB by id and size only", async () => {
      const id = nid("zd");
      await db().insert(schema.notes).values({ id, workspaceId: WS, ownerId: OWNER, kind: "personal", color: "yellow", title: "Huge secret title", bodyYdoc: Buffer.alloc(1024 * 1024 + 1), bodyText: "secret body" });
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      try {
        await runJob(job("doc-size-log"));
        const lines = log.mock.calls.map((c) => String(c[0]));
        const line = lines.find((l) => l.includes('"large doc"') && l.includes(id));
        expect(line).toBeDefined();
        expect(JSON.parse(line!)).toMatchObject({ type: "note", id, bytes: 1024 * 1024 + 1 });
        expect(lines.join("\n")).not.toMatch(/secret/);
      } finally {
        log.mockRestore();
      }
    });

    it("removes expired sessions and verifications once a day", async () => {
      const expired = nid("zs");
      const valid = nid("zs");
      await db().insert(schema.session).values([
        { id: expired, token: `${expired}-t`, userId: OWNER, expiresAt: daysAgo(1), updatedAt: NOW },
        { id: valid, token: `${valid}-t`, userId: OWNER, expiresAt: new Date(NOW.getTime() + DAY), updatedAt: NOW },
      ]);
      const v = nid("zv");
      await db().insert(schema.verification).values({ id: v, identifier: "x", value: "y", expiresAt: daysAgo(1) });
      await runJob(job("auth-cleanup"));
      expect((await db().select({ id: schema.session.id }).from(schema.session).where(inArray(schema.session.id, [expired, valid]))).map((r) => r.id)).toEqual([valid]);
      expect(await db().select().from(schema.verification).where(eq(schema.verification.id, v))).toEqual([]);
      // The same UTC day: skipped (job_runs), so a session that expired since stays until tomorrow.
      await db().update(schema.session).set({ expiresAt: daysAgo(1) }).where(eq(schema.session.id, valid));
      await runJob(job("auth-cleanup"));
      expect(await db().select({ id: schema.session.id }).from(schema.session).where(eq(schema.session.id, valid))).toHaveLength(1);
      await db().delete(schema.session).where(eq(schema.session.id, valid));
    });
  });
});
