// Settings → Tasky API on the server (architecture.md §5.5, security.md
// §8.6, F20; feature-inventory B3 §14): the caller's own tokens. A token is
// "tsk_" + 128 random bits; only its SHA-256 and last4 are stored, and the
// full value is returned once. Creating one needs a session signed in within
// the last 10 minutes; at most 50 live per person per workspace; none for
// guests. Create and revoke are audited (never the token). These are POSTs
// through runMutation: sessions only, never a token (server/apiTokens.ts).
import { randomBytes } from "node:crypto";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import { EXPIRY_OPTS, TOKEN_EXPIRY, TOKEN_LIMIT, type TokenView } from "../lib/integrations.ts";
import { hashToken } from "./apiTokens.ts";
import { getAuth } from "./auth.ts";
import { defineMutation, type Tx } from "./mutation.ts";
import { HttpError, type MemberCtx } from "./policy.ts";

/** How recent the sign-in must be to create a token (security.md §8.6). */
export const REAUTH_MS = 10 * 60_000;
const DAY = 86_400_000;

/** Refuses ("reauth_required") unless this session signed in within REAUTH_MS: token creation, deleting or handing over a workspace. */
export async function requireRecentSignIn(headers: Headers): Promise<void> {
  const session = await getAuth().api.getSession({ headers });
  if (!session || Date.now() - new Date(session.session.createdAt).getTime() > REAUTH_MS) throw new HttpError(403, "reauth_required");
}

async function audit(tx: Tx, ctx: MemberCtx, action: string, targetType: string, targetId: string, details: Record<string, unknown>) {
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ctx.workspaceId, actorId: ctx.userId, via: "session", action, targetType, targetId, details });
}

const tokenView = (t: typeof schema.apiTokens.$inferSelect): TokenView => ({
  id: t.id,
  desc: t.description,
  last4: t.last4,
  createdAt: t.createdAt.toISOString(),
  expiresAt: t.expiresAt?.toISOString() ?? null,
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
});

/** The caller's live tokens, newest first (none for guests). Expired ones stay until revoked. */
export async function listTokens(ctx: MemberCtx, db = getDb()): Promise<TokenView[]> {
  if (ctx.role === "guest") return [];
  const rows = await db
    .select()
    .from(schema.apiTokens)
    .where(and(eq(schema.apiTokens.workspaceId, ctx.workspaceId), eq(schema.apiTokens.userId, ctx.userId), isNull(schema.apiTokens.revokedAt)))
    .orderBy(desc(schema.apiTokens.createdAt));
  return rows.map(tokenView);
}

/** Makes a token for the caller and returns it once. Emits nothing (the list is read again). */
const tokenCreate = defineMutation({
  name: "token.create",
  scope: "workspace",
  schema: z
    .object({
      desc: z.string().max(1000).transform((s) => s.trim().slice(0, 100)),
      expiry: z.enum(EXPIRY_OPTS.map(([k]) => k) as [keyof typeof TOKEN_EXPIRY, ...(keyof typeof TOKEN_EXPIRY)[]]),
    })
    .strict(),
  run: async ({ ctx, input, tx, headers }) => {
    if (ctx.role === "guest") throw new HttpError(403, "forbidden");
    await requireRecentSignIn(headers);
    // One create at a time per person, so two can't both pass the limit.
    await tx
      .select({ one: sql`1` })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)))
      .for("update");
    const [{ n }] = await tx
      .select({ n: count() })
      .from(schema.apiTokens)
      .where(and(eq(schema.apiTokens.workspaceId, ctx.workspaceId), eq(schema.apiTokens.userId, ctx.userId), isNull(schema.apiTokens.revokedAt)));
    if (n >= TOKEN_LIMIT) throw new HttpError(409, "token_limit");
    const token = `tsk_${randomBytes(16).toString("hex")}`;
    const days = TOKEN_EXPIRY[input.expiry];
    const now = new Date();
    const id = createId();
    const [row] = await tx
      .insert(schema.apiTokens)
      .values({
        id,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        description: input.desc,
        tokenHash: hashToken(token),
        last4: token.slice(-4),
        scopes: ["read"],
        expiresAt: days ? new Date(now.getTime() + days * DAY) : null,
        createdAt: now,
      })
      .returning();
    await audit(tx, ctx, "token.create", "api_token", id, { expiry: input.expiry });
    return { token, view: tokenView(row) };
  },
});

/** Revokes one of the caller's own tokens at once (no undo). */
const tokenRevoke = defineMutation({
  name: "token.revoke",
  scope: "workspace",
  schema: z.object({ id: z.string().min(1).max(64) }).strict(),
  run: async ({ ctx, input, tx }) => {
    const [row] = await tx
      .update(schema.apiTokens)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(schema.apiTokens.id, input.id), eq(schema.apiTokens.workspaceId, ctx.workspaceId), eq(schema.apiTokens.userId, ctx.userId), isNull(schema.apiTokens.revokedAt)))
      .returning({ id: schema.apiTokens.id });
    if (!row) throw new HttpError(404, "not_found");
    await audit(tx, ctx, "token.revoke", "api_token", row.id, {});
    return null;
  },
});

export const TOKEN_MUTATIONS = [tokenCreate, tokenRevoke];
