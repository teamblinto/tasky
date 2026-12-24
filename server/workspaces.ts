// A workspace's lifecycle (Settings → General → Danger zone; Settings → Team
// and roles → Transfer ownership): soft delete, restore, the purge 30 days
// later, and handing ownership to another member. All three changes are the
// owner's alone, need a sign-in in the last 10 minutes (REAUTH_MS, as API
// tokens) and the workspace's link name typed back, run in one transaction
// with the workspace row locked, and are audited (security.md §8.5).
//
// A deleted workspace keeps every row; membershipFor / activeRoles treat it
// as having no members, so pages, mutations, streams, documents, files and
// API tokens all refuse it until it is restored. Deleting emits `access`, so
// the bus ends every open stream and the collaboration sockets close.
import { and, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { normalizeEmail } from "../lib/settingsAccess.ts";
import { canBecomeOwner, confirmMatches, FORMER_OWNER_ROLE, purgeAt, restorable, WORKSPACE_RESTORE_DAYS, WORKSPACE_SCHEMAS } from "../lib/workspaceLifecycle.ts";
import { deleteObject, storage } from "./bucket.ts";
import type { AppEvent } from "./events.ts";
import { logLine } from "./log.ts";
import { defineMutation, type MutationDef, type Tx } from "./mutation.ts";
import { HttpError, type MemberCtx } from "./policy.ts";
import { cancelRuns } from "./runState.ts";
import { audit } from "./settings.ts";
import { requireRecentSignIn } from "./tokens.ts";

const forbidden = () => new HttpError(403, "forbidden");
const ev = (type: AppEvent["type"], id: string, op: AppEvent["op"]): AppEvent => ({ type, id, op });
const DAY = 86_400_000;

/** The caller's workspace row, locked: only its recorded owner, with the owner role, gets past this. */
async function lockOwned(tx: Tx, ctx: MemberCtx) {
  if (ctx.role !== "owner") throw forbidden();
  const [ws] = await tx.select().from(schema.workspaces).where(eq(schema.workspaces.id, ctx.workspaceId)).for("update");
  if (!ws || ws.ownerId !== ctx.userId || ws.deletedAt) throw forbidden();
  return ws;
}

/**
 * Danger zone → Delete workspace: a soft delete. Nothing is removed; the
 * workspace disappears for everyone until the owner restores it, or the
 * `workspace-purge` job removes it after WORKSPACE_RESTORE_DAYS. Emits:
 * access upd (ends every stream and document socket), settings upd.
 */
const workspaceDelete = defineMutation({
  name: "workspace.delete",
  scope: "workspace",
  schema: WORKSPACE_SCHEMAS["workspace.delete"],
  run: async ({ ctx, input, tx, emit, headers }) => {
    const ws = await lockOwned(tx, ctx);
    if (!confirmMatches(input.confirm, ws.slug)) throw new HttpError(400, "confirm_mismatch");
    await requireRecentSignIn(headers);
    const now = new Date();
    await tx.update(schema.workspaces).set({ deletedAt: now, deletedBy: ctx.userId }).where(eq(schema.workspaces.id, ws.id));
    await audit(tx, ctx, "workspace.delete", "workspace", ws.id, { purgeAt: purgeAt(now).toISOString() });
    await cancelRuns(tx, emit, eq(schema.aiRuns.workspaceId, ws.id));
    emit(ev("access", ws.id, "upd"), "workspace");
    emit(ev("settings", ws.id, "upd"), "workspace");
    return { purgeAt: purgeAt(now).toISOString() };
  },
});

/**
 * Restore a deleted workspace: its owner only, within the restore window.
 * Account scope, since nobody is a member of a deleted workspace. Everything
 * comes back as it was. Emits nothing (nobody has it open).
 */
const workspaceRestore = defineMutation({
  name: "workspace.restore",
  scope: "account",
  schema: WORKSPACE_SCHEMAS["workspace.restore"],
  run: async ({ ctx, input, tx }) => {
    const [ws] = await tx
      .select()
      .from(schema.workspaces)
      .where(and(eq(schema.workspaces.id, input.id), eq(schema.workspaces.ownerId, ctx.userId), isNotNull(schema.workspaces.deletedAt)))
      .for("update");
    // Someone else's, live, or unknown: the same answer (no probing).
    if (!ws?.deletedAt) throw new HttpError(404, "not_found");
    if (!restorable(ws.deletedAt, new Date())) throw new HttpError(410, "expired");
    // The owner's membership must still say so (it always does: the owner can't be removed or demoted).
    const [own] = await tx
      .select({ role: schema.memberships.role })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.workspaceId, ws.id), eq(schema.memberships.userId, ctx.userId), eq(schema.memberships.status, "active")));
    if (own?.role !== "owner") throw new HttpError(404, "not_found");
    await tx.update(schema.workspaces).set({ deletedAt: null, deletedBy: null }).where(eq(schema.workspaces.id, ws.id));
    await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ws.id, actorId: ctx.userId, via: "session", action: "workspace.restore", targetType: "workspace", targetId: ws.id, details: { deletedAt: ws.deletedAt.toISOString() } });
    return { slug: ws.slug };
  },
});

/**
 * Team and roles → Transfer ownership: to an active member or manager
 * (canBecomeOwner). They become the owner, with every project (their share
 * list is cleared, as on any role change); the caller becomes a manager
 * (FORMER_OWNER_ROLE). `workspaces.owner_id` follows. Emits: member upd for
 * both, access upd to each of them, settings upd.
 */
const workspaceTransfer = defineMutation({
  name: "workspace.transferOwnership",
  scope: "workspace",
  schema: WORKSPACE_SCHEMAS["workspace.transferOwnership"],
  run: async ({ ctx, input, tx, emit, headers }) => {
    const ws = await lockOwned(tx, ctx);
    if (!confirmMatches(input.confirm, ws.slug)) throw new HttpError(400, "confirm_mismatch");
    const [target] = await tx
      .select({ email: schema.memberships.email, userId: schema.memberships.userId, role: schema.memberships.role, status: schema.memberships.status })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.workspaceId, ws.id), sql`lower(${schema.memberships.email}) = ${normalizeEmail(input.email)}`))
      .for("update");
    if (!target) throw new HttpError(404, "not_found");
    if (target.userId === ctx.userId || !canBecomeOwner(target)) throw new HttpError(409, "not_eligible");
    await requireRecentSignIn(headers);
    const newOwner = target.userId!;
    const inWs = (userId: string) => and(eq(schema.memberships.workspaceId, ws.id), eq(schema.memberships.userId, userId));
    await tx.update(schema.memberships).set({ role: FORMER_OWNER_ROLE }).where(inWs(ctx.userId));
    await tx.update(schema.memberships).set({ role: "owner" }).where(inWs(newOwner));
    await tx.update(schema.workspaces).set({ ownerId: newOwner }).where(eq(schema.workspaces.id, ws.id));
    // The owner sees everything; leftover grants or revokes would only matter if they were demoted later.
    const cleared = (
      await tx
        .delete(schema.placeAccess)
        .where(and(eq(schema.placeAccess.workspaceId, ws.id), inArray(schema.placeAccess.userId, [newOwner, ctx.userId])))
        .returning({ placeId: schema.placeAccess.placeId })
    ).length;
    await audit(tx, ctx, "workspace.transfer", "workspace", ws.id, { from: ctx.userId, to: newOwner, toRoleBefore: target.role, formerOwnerRole: FORMER_OWNER_ROLE, accessCleared: cleared });
    for (const id of [newOwner, ctx.userId]) {
      emit(ev("member", id, "upd"), "workspace");
      emit(ev("access", id, "upd"), { userId: id });
    }
    emit(ev("settings", ws.id, "upd"), "workspace");
    return { ownerId: newOwner, role: FORMER_OWNER_ROLE };
  },
});

export const WORKSPACE_MUTATIONS: MutationDef[] = [workspaceDelete, workspaceRestore, workspaceTransfer].map((m) => m as unknown as MutationDef);

/** The caller's deleted workspaces that can still be restored, newest first (the /deleted-workspaces page). */
export async function deletedWorkspacesOf(userId: string, now = new Date()) {
  const rows = await getDb()
    .select({ id: schema.workspaces.id, slug: schema.workspaces.slug, name: schema.workspaces.name, settings: schema.workspaces.settings, deletedAt: schema.workspaces.deletedAt })
    .from(schema.workspaces)
    .where(and(eq(schema.workspaces.ownerId, userId), isNotNull(schema.workspaces.deletedAt)))
    .orderBy(sql`${schema.workspaces.deletedAt} desc`);
  return rows
    .filter((r) => restorable(r.deletedAt!, now))
    .map((r) => {
      const company = (r.settings as { company?: unknown } | null)?.company;
      return { id: r.id, slug: r.slug, name: typeof company === "string" && company.trim() ? company.trim() : r.name, deletedAt: r.deletedAt!.toISOString(), purgeAt: purgeAt(r.deletedAt!).toISOString() };
    });
}

/**
 * `workspace-purge` (global, daily): workspaces deleted more than
 * WORKSPACE_RESTORE_DAYS ago go for good. Their bucket objects first (a
 * missing key is fine), then the workspace row, which cascades to every row
 * in it. One workspace per transaction; a failure leaves it for the next run.
 */
export async function runWorkspacePurge(now: Date): Promise<Record<string, number>> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - WORKSPACE_RESTORE_DAYS * DAY);
  const due = await db.select({ id: schema.workspaces.id }).from(schema.workspaces).where(and(isNotNull(schema.workspaces.deletedAt), lt(schema.workspaces.deletedAt, cutoff)));
  let workspaces = 0;
  let objects = 0;
  for (const { id } of due) {
    const keys = await db.select({ key: schema.files.key }).from(schema.files).where(eq(schema.files.workspaceId, id));
    // shortcut: without a bucket configured no upload could have stored an object, so only rows go.
    if (keys.length && storage()) {
      for (const f of keys) {
        await deleteObject(f.key);
        objects++;
      }
    }
    const gone = await db.transaction(async (tx) => {
      // Re-checked under the lock (restore refuses once the window has passed, so this only guards a second runner).
      const [ws] = await tx.select({ deletedAt: schema.workspaces.deletedAt }).from(schema.workspaces).where(eq(schema.workspaces.id, id)).for("update");
      if (!ws?.deletedAt || ws.deletedAt >= cutoff) return false;
      await tx.delete(schema.workspaces).where(eq(schema.workspaces.id, id));
      return true;
    });
    if (gone) {
      workspaces++;
      logLine({ level: "info", msg: "workspace purged", workspace: id });
    }
  }
  return { workspaces, objects };
}
