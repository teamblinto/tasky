// API tokens as credentials (architecture.md §5.5, security.md §8.6). A
// token authenticates GET routes only: requireReader is what the read routes
// call instead of requireMember. Every write goes through runMutation, which
// reads the session cookie and nothing else, so a token can't call a POST and
// can't create or revoke tokens. Tokens are never logged.
//
// Server code imported by both the Next bundle and server.ts: relative
// imports with .ts extensions only.
import { createHash } from "node:crypto";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { TOKEN_PATTERN } from "../lib/integrations.ts";
import { HttpError, membershipFor, requireMember, type MemberCtx } from "./policy.ts";

export const hashToken = (token: string) => createHash("sha256").update(token).digest();

/** 429 with Retry-After (docs/api/sprints.md). */
export class RateLimited extends HttpError {
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super(429, "rate_limited");
    this.retryAfter = retryAfter;
  }
  override toResponse(): Response {
    return Response.json({ error: this.code }, { status: 429, headers: { "retry-after": String(this.retryAfter) } });
  }
}

const MINUTE = 60_000;
/** 120 requests a minute per token (docs/api/sprints.md), as a token bucket. */
const PER_TOKEN = 120;
/** Failed lookups (unknown, malformed or revoked tokens) per IP per 10 minutes. */
const FAILS_PER_IP = 20;
const FAIL_WINDOW = 10 * MINUTE;

// shortcut: in-memory limits are per process; with more than one container, move them to Postgres or Redis.
const buckets = new Map<string, { left: number; at: number }>();
const fails = new Map<string, { n: number; since: number }>();
const lastWrite = new Map<string, number>();

/** For tests: forget every bucket and counter. */
export function resetTokenLimits(): void {
  buckets.clear();
  fails.clear();
  lastWrite.clear();
}

const ipOf = (headers: Headers) => headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";

function checkIp(ip: string, now: number) {
  const f = fails.get(ip);
  if (f && now - f.since < FAIL_WINDOW && f.n >= FAILS_PER_IP) throw new RateLimited(Math.ceil((f.since + FAIL_WINDOW - now) / 1000));
}

function failed(ip: string, now: number): HttpError {
  const f = fails.get(ip);
  if (!f || now - f.since >= FAIL_WINDOW) fails.set(ip, { n: 1, since: now });
  else f.n++;
  if (fails.size > 10_000) fails.delete(fails.keys().next().value!);
  return new HttpError(401, "invalid_token");
}

/** Takes one request from `key`'s bucket of `perMinute`, or throws RateLimited (also the MCP limits, server/mcp). */
export function take(key: string, now: number, perMinute = PER_TOKEN) {
  const b = buckets.get(key) ?? { left: perMinute, at: now };
  b.left = Math.min(perMinute, b.left + ((now - b.at) / MINUTE) * perMinute);
  b.at = now;
  // Re-inserted, so the oldest key is the one idle longest; an idle bucket is full again after a minute.
  buckets.delete(key);
  buckets.set(key, b);
  if (buckets.size > 10_000) buckets.delete(buckets.keys().next().value!);
  if (b.left < 1) throw new RateLimited(Math.max(1, Math.ceil(((1 - b.left) / perMinute) * 60)));
  b.left -= 1;
}

/** last_used_at, at most once a minute per token (also across processes, by the WHERE). */
function touch(tokenId: string, now: number) {
  if (now - (lastWrite.get(tokenId) ?? 0) < MINUTE) return;
  lastWrite.set(tokenId, now);
  void getDb()
    .update(schema.apiTokens)
    .set({ lastUsedAt: sql`now()` })
    .where(and(eq(schema.apiTokens.id, tokenId), or(isNull(schema.apiTokens.lastUsedAt), lt(schema.apiTokens.lastUsedAt, sql`now() - interval '1 minute'`))))
    .catch(() => undefined);
}

/**
 * The caller of a read route: a session (requireMember), or an API token
 * sent as `Authorization: Bearer tsk_…` on a GET. A token acts as its
 * owner's **current** membership of the workspace it was made in, so it
 * sees exactly what they can see; guests, removed people and other
 * workspaces get 403. 401 for a missing, unknown, revoked or expired token.
 */
export async function requireReader(request: Request, slug: string): Promise<MemberCtx> {
  const auth = request.headers.get("authorization");
  if (auth === null) return requireMember(request.headers, slug);
  if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(403, "read_only_token");
  const now = Date.now();
  const ip = ipOf(request.headers);
  checkIp(ip, now);
  const token = /^Bearer\s+(\S+)$/i.exec(auth.trim())?.[1] ?? "";
  if (!TOKEN_PATTERN.test(token)) throw failed(ip, now);
  const [row] = await getDb()
    .select({ id: schema.apiTokens.id, workspaceId: schema.apiTokens.workspaceId, userId: schema.apiTokens.userId, scopes: schema.apiTokens.scopes, expiresAt: schema.apiTokens.expiresAt })
    .from(schema.apiTokens)
    .where(and(eq(schema.apiTokens.tokenHash, hashToken(token)), isNull(schema.apiTokens.revokedAt)))
    .limit(1);
  if (!row) throw failed(ip, now);
  if (row.expiresAt && row.expiresAt.getTime() <= now) throw new HttpError(401, "token_expired");
  if (!row.scopes.includes("read")) throw new HttpError(403, "forbidden");
  take(row.id, now);
  const ctx = await membershipFor(row.userId, slug);
  // Guests can't hold tokens (removal and demotion revoke them; this is the backstop).
  if (!ctx || ctx.workspaceId !== row.workspaceId || ctx.role === "guest") throw new HttpError(403, "forbidden");
  touch(row.id, now);
  return { ...ctx, via: "token" };
}
