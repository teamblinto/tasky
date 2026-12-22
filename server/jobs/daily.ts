// The once-a-day jobs (Phase 16; architecture.md §10). Each is idempotent by
// its WHERE clause; the runner also records a `job_runs` row per day.
// Nothing here emits events: everything removed was already out of sight
// (trashed, soft-deleted, past the Inbox cap or expired).
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "../../db/client.ts";
import * as schema from "../../db/schema.ts";
import { cleanupOAuth } from "../oauth.ts";
import { MAX_NOTES } from "../../lib/inbox.ts";
import { TRASH_DAYS } from "../../lib/trash.ts";
import { deleteObject, storage } from "../bucket.ts";
import { revoke } from "../collab/revoke.ts";
import { logLine } from "../log.ts";
import { EVENT_DAYS } from "../runs.ts";
import { purgeEntries } from "../trash.ts";

const DAY = 86_400_000;

/**
 * `trash-purge` (lib/trash.js:4-21, A §1.10): Trash entries older than 30
 * days go for good with their rows (purgeEntries, as Delete forever), as do
 * comments and time entries deleted on their own (with Undo) that long ago.
 * Sockets on purged docs close. Then, after commit, the bucket objects of
 * every file that can't come back: purged, or batch-deleted 30 days ago
 * (security.md §8.4; a missing key is fine, so a retry is harmless).
 */
export async function runTrashPurge(workspaceId: string, now: Date): Promise<Record<string, number>> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - TRASH_DAYS * DAY);
  const counts = await db.transaction(async (tx) => {
    const entries = await tx.select().from(schema.trash).where(and(eq(schema.trash.workspaceId, workspaceId), lt(schema.trash.deletedAt, cutoff)));
    const gone = entries.length ? await purgeEntries(tx, workspaceId, entries, now) : { tasks: 0, notes: 0 };
    const comments = await tx
      .delete(schema.comments)
      .where(and(eq(schema.comments.workspaceId, workspaceId), lt(schema.comments.deletedAt, cutoff)))
      .returning({ id: schema.comments.id });
    if (comments.length)
      await tx
        .update(schema.files)
        .set({ deletedAt: now, deletedBatch: null })
        .where(and(eq(schema.files.workspaceId, workspaceId), eq(schema.files.ownerType, "comment"), inArray(schema.files.ownerId, comments.map((c) => c.id))));
    const entriesGone = await tx
      .delete(schema.timeEntries)
      .where(and(eq(schema.timeEntries.workspaceId, workspaceId), lt(schema.timeEntries.deletedAt, cutoff)))
      .returning({ id: schema.timeEntries.id });
    return { entries: entries.length, ...gone, comments: comments.length, timeEntries: entriesGone.length };
  });
  // A purged doc's sockets were closed when it was trashed; this catches any left.
  if (counts.tasks || counts.notes) await revoke({ workspaceId });

  const dead = await db
    .select({ id: schema.files.id, key: schema.files.key })
    .from(schema.files)
    .where(and(eq(schema.files.workspaceId, workspaceId), isNotNull(schema.files.deletedAt), or(isNull(schema.files.deletedBatch), lt(schema.files.deletedAt, cutoff))));
  let objects = 0;
  // shortcut: without a bucket configured the rows wait; they go on the first run that has one.
  if (dead.length && storage()) {
    for (const f of dead) {
      await deleteObject(f.key);
      await db.delete(schema.files).where(eq(schema.files.id, f.id));
      objects++;
    }
  }
  return { ...counts, files: objects };
}

/**
 * `run-events-purge`: what AI runs did more than 30 days ago. The runs stay,
 * with their results. SKIP LOCKED: a task being purged at the same moment
 * takes its runs' events along.
 */
export async function runEventsPurge(workspaceId: string, now: Date): Promise<Record<string, number>> {
  const e = schema.aiRunEvents;
  const cutoff = new Date(now.getTime() - EVENT_DAYS * DAY);
  const res = await getDb().execute(sql`
    delete from ${e} using (
      select e.run_id, e.seq from ai_run_events e join ai_runs r on r.id = e.run_id
      where r.workspace_id = ${workspaceId} and e.created_at < ${cutoff.toISOString()}::timestamptz
      for update of e skip locked
    ) old
    where ${e.runId} = old.run_id and ${e.seq} = old.seq`);
  return { events: res.rowCount ?? 0 };
}

/**
 * `inbox-cap` (DemoStore.js:162-170, A §3.10): each person keeps their newest
 * 200 and every unread one. Also the runner's notes of the last 8 days: a
 * login that ends in 7 days is looked at again until then, and a removed row
 * would be sent again (server/runs.ts).
 */
export async function runInboxCap(workspaceId: string, now: Date): Promise<Record<string, number>> {
  const keptSince = new Date(now.getTime() - 8 * DAY).toISOString();
  const res = await getDb().execute(sql`
    delete from notifications n
    using (
      select recipient_id, id, kind, created_at, read_at, cleared_at,
             row_number() over (partition by recipient_id order by created_at desc, seq asc) as rn
      from notifications where workspace_id = ${workspaceId}
    ) x
    where n.recipient_id = x.recipient_id and n.id = x.id
      and x.rn > ${MAX_NOTES} and (x.read_at is not null or x.cleared_at is not null)
      and not (x.kind = 'runner' and x.created_at >= ${keptSince}::timestamptz)`);
  return { removed: res.rowCount ?? 0 };
}

const BIG_DOC = 1024 * 1024;

/** `doc-size-log` (security.md §6.8): logs each doc whose state is over 1 MiB, by id and size only. */
export async function runDocSizeLog(workspaceId: string): Promise<Record<string, number>> {
  const res = await getDb().execute(sql`
    select 'note' as type, id, octet_length(body_ydoc) as bytes from notes where workspace_id = ${workspaceId} and octet_length(body_ydoc) > ${BIG_DOC}
    union all
    select 'task', id, octet_length(desc_ydoc) from tasks where workspace_id = ${workspaceId} and octet_length(desc_ydoc) > ${BIG_DOC}`);
  for (const r of res.rows as { type: string; id: string; bytes: number | string }[]) {
    logLine({ level: "warn", msg: "large doc", workspace: workspaceId, type: r.type, id: r.id, bytes: Number(r.bytes) });
  }
  return { large: res.rows.length };
}

/** Expired Better Auth sessions and verifications (v2 only; all workspaces). */
export async function runAuthCleanup(now: Date): Promise<Record<string, number>> {
  const db = getDb();
  const sessions = await db.delete(schema.session).where(lt(schema.session.expiresAt, now));
  const verifications = await db.delete(schema.verification).where(lt(schema.verification.expiresAt, now));
  return { sessions: sessions.rowCount ?? 0, verifications: verifications.rowCount ?? 0, ...(await cleanupOAuth(now)) };
}
