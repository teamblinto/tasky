// The `repeats` job (Phase 16; architecture.md §10; feature-inventory A §2.5):
// "on schedule, even if not done" repeats (TM.catchUpRepeats, TM:427-481).
// Once a task's due date has passed in the workspace's time zone, its next
// occurrence is made without anyone completing it, catching up missed
// periods. The overdue task stops repeating (or, "reopen", moves on), so a
// second run finds nothing: the WHERE clause is the idempotency.
// Quiet (TM:725): no notifications, and history lines with no actor.
// One transaction per task, `FOR UPDATE SKIP LOCKED`, so a task someone is
// completing right now, or another process holds, is left for next time.
import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";
import { getDb } from "../../db/client.ts";
import * as schema from "../../db/schema.ts";
import { createId } from "../../lib/ids.ts";
import { nextOccurrence } from "../../lib/repeat.ts";
import { taskFromRow, withOpenSprint, type Task } from "../../lib/tasks.ts";
import { publish, type Routed } from "../events.ts";
import { isProjectMember } from "../policy.ts";
import { cancelRuns } from "../runState.ts";
import { TASK_COLUMNS } from "../snapshot.ts";
import { columns, diff, insertRepeatCopy, loadWorld, record, type World } from "../tasks.ts";

const t = schema.tasks;
const due = (today: string) =>
  and(isNull(t.deletedAt), ne(t.status, "done"), lt(t.due, today), sql`${t.repeat}->>'when' = 'schedule'`);

/** Catches up every on-schedule repeat due before `today` in workspace `workspaceId`. */
export async function runRepeats(workspaceId: string, today: string, now: Date): Promise<{ repeated: number }> {
  const db = getDb();
  const ids = await db
    .select({ id: t.id })
    .from(t)
    .innerJoin(schema.projects, and(eq(schema.projects.id, t.projectId), isNull(schema.projects.deletedAt)))
    .where(and(eq(t.workspaceId, workspaceId), due(today)))
    .orderBy(t.seq);
  if (!ids.length) return { repeated: 0 };
  const w = await db.transaction((tx) => loadWorld(tx, { workspaceId }));
  let repeated = 0;
  for (const { id } of ids) if (await repeatOne(workspaceId, w, id, today, now)) repeated++;
  return { repeated };
}

async function repeatOne(workspaceId: string, w: World, id: string, today: string, now: Date): Promise<boolean> {
  const events: Routed[] = [];
  const by = { workspaceId, userId: "" };
  const at = (projectId: string) => ({ places: [{ type: "project" as const, id: projectId }] });
  const done = await getDb().transaction(async (tx) => {
    const [row] = await tx
      .select(TASK_COLUMNS)
      .from(t)
      .where(and(eq(t.id, id), eq(t.workspaceId, workspaceId), due(today)))
      .for("update", { of: t, skipLocked: true });
    if (!row) return false;
    const before = taskFromRow(row);
    const rp = nextOccurrence(before, today, true);
    if (!rp) return false;
    // Catching up never sets lastDone (nobody completed it).
    const after: Task = rp.task;
    const changed = diff(before, after);
    if (Object.keys(changed).length) await tx.update(t).set(columns(changed)).where(eq(t.id, id));
    // A repeat catching up: one line, not every field it moved on (history.js:252-257).
    if (JSON.stringify(after.repeat) !== JSON.stringify(before.repeat) || after.due !== before.due) {
      await record(tx, by, [{ taskId: id, type: "repeat", to: after.repeat ? after.due : "", at: now }]);
    }
    events.push({ event: { type: "task", id, op: "upd" }, to: at(before.projectId) });
    if (rp.copy) {
      // Someone who left the project can't be on the copy. The prototype gives
      // it to whoever's tab ran the catch-up; here nobody did, so it is unassigned.
      const copy: Task = { ...withOpenSprint(rp.copy, w.sprints), id: createId() };
      for (const k of ["assignee", "pm"] as const) {
        if (copy[k] && !isProjectMember(w.roles.get(copy[k]), copy[k], copy.projectId, w.data)) copy[k] = "";
      }
      await insertRepeatCopy(tx, by, id, copy, now);
      events.push({ event: { type: "task", id: copy.id, op: "new" }, to: at(copy.projectId) });
    }
    // The time it was working on is over; a repeat never starts a run.
    await cancelRuns(tx, (event, to) => void events.push({ event, to }), eq(schema.aiRuns.taskId, id));
    return true;
  });
  // After commit, routed like a request's events (SEC-16).
  if (events.length) publish(workspaceId, events, null);
  return done;
}
