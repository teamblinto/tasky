// Member administration (Phase 9, Settings → Team → Members and roles):
// invite, change a role, remove. This is how real people get in: an invite
// is a membership row with no user (security.md §3), bound to the Google
// account with that email on its first sign-in (server/auth.ts linkInvites).
//
// One transaction per change (security.md §8.4): the membership row, the
// share-list reset (clearProjectAccess, P:342-394: a new guest starts with
// no projects, a new member or manager with all of them), API tokens
// revoked on removal and on demotion to guest, sessions deleted on removal
// when the person belongs to no other workspace (§4.4), and the audit row
// (§8.5). After commit runMutation publishes the events and calls revoke(),
// which re-checks the workspace's collaboration sockets and closes the
// person's with 4403 (SEC-13); the event bus ends a removed person's stream.
//
// Audit rows name a person by user id, or by a hash of an invite's email:
// emails are never logged (security.md §8.12).
import { createHash } from "node:crypto";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { disconnectApps } from "./oauth.ts";
import { normalizeEmail, SETTINGS_SCHEMAS } from "../lib/settings.ts";
import type { AppEvent } from "./events.ts";
import { defineMutation, type MutationDef, type Tx } from "./mutation.ts";
import { canMember, HttpError, type MemberCtx, type Role } from "./policy.ts";
import { audit } from "./settings.ts";

const forbidden = () => new HttpError(403, "forbidden");
const ev = (type: AppEvent["type"], id: string, op: AppEvent["op"]): AppEvent => ({ type, id, op });

/** A stable, non-reversible handle for an email (audit rows and event ids carry no email). */
export const emailKey = (email: string) => createHash("sha256").update(normalizeEmail(email)).digest("hex").slice(0, 16);

type Row = { email: string; userId: string | null; role: Role; status: "invited" | "active" };

/** The membership with this email in the caller's workspace, locked for the change. */
async function rowOf(tx: Tx, ctx: MemberCtx, email: string): Promise<Row | null> {
  const [row] = await tx
    .select({ email: schema.memberships.email, userId: schema.memberships.userId, role: schema.memberships.role, status: schema.memberships.status })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), sql`lower(${schema.memberships.email}) = ${normalizeEmail(email)}`))
    .for("update");
  return row ?? null;
}

const actorOf = (ctx: MemberCtx) => ({ role: ctx.role, userId: ctx.userId });
const targetId = (row: Row) => row.userId ?? `email:${emailKey(row.email)}`;

/** Their place_access rows in this workspace (clearProjectAccess). */
async function clearAccess(tx: Tx, ctx: MemberCtx, userId: string) {
  return (
    await tx
      .delete(schema.placeAccess)
      .where(and(eq(schema.placeAccess.workspaceId, ctx.workspaceId), eq(schema.placeAccess.userId, userId)))
      .returning({ placeId: schema.placeAccess.placeId })
  ).length;
}

/** Their live API tokens for this workspace (security.md §8.6: removal, demotion to guest). */
async function revokeTokens(tx: Tx, ctx: MemberCtx, userId: string) {
  return (
    await tx
      .update(schema.apiTokens)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(schema.apiTokens.workspaceId, ctx.workspaceId), eq(schema.apiTokens.userId, userId), isNull(schema.apiTokens.revokedAt)))
      .returning({ id: schema.apiTokens.id })
  ).length;
}

/**
 * Invite an email with a role (the invite row, Base:8794-8832). Someone
 * removed earlier is invited again the same way. Emits: member new.
 */
const memberInvite = defineMutation({
  name: "member.invite",
  scope: "workspace",
  schema: SETTINGS_SCHEMAS["member.invite"],
  run: async ({ ctx, input, tx, emit }) => {
    if (!canMember(actorOf(ctx), "invite", null)) throw forbidden();
    if (await rowOf(tx, ctx, input.email)) throw new HttpError(409, "already_listed");
    await tx.insert(schema.memberships).values({ workspaceId: ctx.workspaceId, email: input.email, userId: null, role: input.role, status: "invited", invitedBy: ctx.userId });
    const key = `email:${emailKey(input.email)}`;
    await audit(tx, ctx, "member.invite", "membership", key, { role: input.role });
    emit(ev("member", key, "new"), "workspace");
  },
});

/**
 * Change someone's role (RolePickerMenu). Never the owner's, never to
 * owner. Their share lists reset; demotion to guest revokes their API
 * tokens. Emits: member upd (workspace), access upd (them).
 */
const memberSetRole = defineMutation({
  name: "member.setRole",
  scope: "workspace",
  schema: SETTINGS_SCHEMAS["member.setRole"],
  run: async ({ ctx, input, tx, emit }) => {
    const row = await rowOf(tx, ctx, input.email);
    if (!row) throw new HttpError(404, "not_found");
    if (!canMember(actorOf(ctx), "role", row)) throw forbidden();
    if (row.role === input.role) return;
    await tx
      .update(schema.memberships)
      .set({ role: input.role })
      .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.email, row.email)));
    const cleared = row.userId ? await clearAccess(tx, ctx, row.userId) : 0;
    const tokens = row.userId && input.role === "guest" ? await revokeTokens(tx, ctx, row.userId) : 0;
    await audit(tx, ctx, "member.role", "membership", targetId(row), { from: row.role, to: input.role, accessCleared: cleared, tokensRevoked: tokens });
    emit(ev("member", targetId(row), "upd"), "workspace");
    if (row.userId) emit(ev("access", row.userId, "upd"), { userId: row.userId });
  },
});

/**
 * Remove someone from the workspace (MemberMenu → Remove). Never the
 * owner. Their membership, share lists and this workspace's tokens go; their
 * sessions and connected AI apps go too unless they belong to another workspace (§4.4). Their
 * tasks and time stay. Emits: member del (workspace), access upd (them).
 */
const memberRemove = defineMutation({
  name: "member.remove",
  scope: "workspace",
  schema: SETTINGS_SCHEMAS["member.remove"],
  run: async ({ ctx, input, tx, emit }) => {
    const row = await rowOf(tx, ctx, input.email);
    if (!row) throw new HttpError(404, "not_found");
    if (!canMember(actorOf(ctx), "remove", row)) throw forbidden();
    await tx.delete(schema.memberships).where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.email, row.email)));
    let cleared = 0;
    let tokens = 0;
    let sessions = 0;
    let apps = 0;
    if (row.userId) {
      cleared = await clearAccess(tx, ctx, row.userId);
      tokens = await revokeTokens(tx, ctx, row.userId);
      const [other] = await tx
        .select({ one: sql`1` })
        .from(schema.memberships)
        .where(and(eq(schema.memberships.userId, row.userId), ne(schema.memberships.workspaceId, ctx.workspaceId)))
        .limit(1);
      if (!other) {
        sessions = (await tx.delete(schema.session).where(eq(schema.session.userId, row.userId)).returning({ id: schema.session.id })).length;
        apps = await disconnectApps(tx, row.userId);
      }
    }
    await audit(tx, ctx, "member.remove", "membership", targetId(row), { role: row.role, status: row.status, accessCleared: cleared, tokensRevoked: tokens, sessionsDeleted: sessions, appsDisconnected: apps });
    emit(ev("member", targetId(row), "del"), "workspace");
    if (row.userId) emit(ev("access", row.userId, "upd"), { userId: row.userId });
  },
});

export const MEMBER_MUTATIONS: MutationDef[] = [memberInvite, memberSetRole, memberRemove].map((m) => m as unknown as MutationDef);
