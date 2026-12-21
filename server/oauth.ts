// OAuth 2.1 for AI apps that connect over MCP (docs/mcp.md). Better Auth's
// mcp() plugin is the authorization server; this file holds its settings and
// what the app itself decides: which connections are still valid, and ending
// them. An app gets a token only after the person signs in and agrees on
// /oauth/consent, and the token is good for one address only, /api/mcp.
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { jwt } from "better-auth/plugins";
import { and, desc, eq, lt, notExists, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { MCP_PATH, READ_SCOPE, redirectHost, WRITE_SCOPE, type ConnectedApp } from "../lib/mcp.ts";
import type { Tx } from "./mutation.ts";

// No openid, profile or email: connecting shares nothing about the person's Google account.
const SCOPES = ["offline_access", READ_SCOPE, WRITE_SCOPE];
const MINUTE = 60;

/** The address tokens are issued for (RFC 8707). */
export const mcpResource = (baseURL: string) => new URL(baseURL).origin + MCP_PATH;

/** The Better Auth plugins (server/auth.ts). */
export function oauthPlugins(baseURL: string) {
  return [
    // Signs the access tokens. Its own /token endpoint (a JWT for any browser session) is turned off in auth.ts.
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: "/login",
      consentPage: "/oauth/consent",
      resource: mcpResource(baseURL),
      scopes: SCOPES,
      accessTokenExpiresIn: 60 * MINUTE,
      // An app that isn't used for this long has to be connected again.
      refreshTokenExpiresIn: 30 * 24 * 60 * MINUTE,
      grantTypes: ["authorization_code", "refresh_token"],
      // Apps are known by their published metadata address (cimd below); older
      // clients can only register themselves. Neither gives any access.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      clientRegistrationDefaultApplicationType: "infer",
      clientRegistrationDefaultScopes: SCOPES,
      clientRegistrationAllowedScopes: SCOPES,
      // Nobody manages apps by hand through the plugin's API.
      clientPrivileges: () => false,
      resourcePrivileges: () => false,
      // Per address; Claude and ChatGPT connect many people from few addresses.
      rateLimit: { token: { window: MINUTE, max: 120 }, register: { window: MINUTE, max: 20 }, authorize: { window: MINUTE, max: 60 } },
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28", metadataStaleIfError: "24h" }),
  ] as const;
}

/**
 * What a verified access token may do now, or null when the connection has
 * ended. Tokens live for an hour on their own, so every call looks at the
 * consent row: disconnecting takes effect at once.
 */
export async function activeGrant(claims: { sub?: unknown; azp?: unknown; iat?: unknown; scope?: unknown }): Promise<{ user: { id: string; email: string; name: string; image: string | null }; clientId: string; canWrite: boolean } | null> {
  if (typeof claims.sub !== "string" || typeof claims.azp !== "string" || typeof claims.iat !== "number") return null;
  const [row] = await getDb()
    .select({ id: schema.user.id, email: schema.user.email, name: schema.user.name, image: schema.user.image, scopes: schema.oauthConsent.scopes, createdAt: schema.oauthConsent.createdAt, disabled: schema.oauthClient.disabled })
    .from(schema.oauthConsent)
    .innerJoin(schema.user, eq(schema.user.id, schema.oauthConsent.userId))
    .innerJoin(schema.oauthClient, eq(schema.oauthClient.clientId, schema.oauthConsent.clientId))
    .where(and(eq(schema.oauthConsent.userId, claims.sub), eq(schema.oauthConsent.clientId, claims.azp)))
    .orderBy(desc(schema.oauthConsent.createdAt))
    .limit(1);
  // A token from before a disconnect stays dead after the app is connected again.
  if (!row || row.disabled || !row.createdAt || claims.iat < Math.floor(row.createdAt.getTime() / 1000)) return null;
  const token = new Set(String(claims.scope ?? "").split(" "));
  const can = (scope: string) => token.has(scope) && row.scopes.includes(scope);
  if (!can(READ_SCOPE) && !can(WRITE_SCOPE)) return null;
  return { user: { id: row.id, email: row.email, name: row.name, image: row.image }, clientId: claims.azp, canWrite: can(WRITE_SCOPE) };
}

/** The person's connected apps, newest first. */
export async function connectedApps(userId: string): Promise<ConnectedApp[]> {
  const rows = await getDb()
    .select({ clientId: schema.oauthConsent.clientId, name: schema.oauthClient.name, redirectUris: schema.oauthClient.redirectUris, scopes: schema.oauthConsent.scopes, createdAt: schema.oauthConsent.createdAt })
    .from(schema.oauthConsent)
    .innerJoin(schema.oauthClient, eq(schema.oauthClient.clientId, schema.oauthConsent.clientId))
    .where(eq(schema.oauthConsent.userId, userId))
    .orderBy(desc(schema.oauthConsent.createdAt));
  return rows.map((r) => ({
    clientId: r.clientId,
    name: r.name || "Unnamed app",
    host: redirectHost(r.redirectUris[0]),
    canWrite: r.scopes.includes(WRITE_SCOPE),
    connectedAt: (r.createdAt ?? new Date(0)).toISOString(),
  }));
}

/** Ends the person's connection to one app, or to all of them. Returns how many ended. */
export async function disconnectApps(tx: Tx, userId: string, clientId?: string): Promise<number> {
  const mine = (t: typeof schema.oauthConsent | typeof schema.oauthRefreshToken | typeof schema.oauthAccessToken) =>
    and(eq(t.userId, userId), clientId === undefined ? undefined : eq(t.clientId, clientId));
  await tx.delete(schema.oauthAccessToken).where(mine(schema.oauthAccessToken));
  await tx.delete(schema.oauthRefreshToken).where(mine(schema.oauthRefreshToken));
  return (await tx.delete(schema.oauthConsent).where(mine(schema.oauthConsent)).returning({ id: schema.oauthConsent.id })).length;
}

/** Daily: expired refresh and access tokens, and apps that registered over 30 days ago and nobody is connected to. */
export async function cleanupOAuth(now: Date): Promise<{ oauthTokens: number; oauthClients: number }> {
  const db = getDb();
  const access = await db.delete(schema.oauthAccessToken).where(lt(schema.oauthAccessToken.expiresAt, now));
  const refresh = await db.delete(schema.oauthRefreshToken).where(lt(schema.oauthRefreshToken.expiresAt, now));
  const old = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const clients = await db.delete(schema.oauthClient).where(
    and(
      lt(schema.oauthClient.createdAt, old),
      notExists(db.select({ one: sql`1` }).from(schema.oauthConsent).where(eq(schema.oauthConsent.clientId, schema.oauthClient.clientId))),
      notExists(db.select({ one: sql`1` }).from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.clientId, schema.oauthClient.clientId))),
    ),
  );
  return { oauthTokens: (access.rowCount ?? 0) + (refresh.rowCount ?? 0), oauthClients: clients.rowCount ?? 0 };
}
