// The one mutation wrapper (architecture.md §5.2, security.md §4.5, §8.2,
// §8.4). In order: session → JSON + exact Origin → membership → zod
// .strict() → one transaction → events published after commit.
import type { z } from "zod";
import { getDb } from "../db/client.ts";
import { getSessionUser } from "./auth.ts";
import { publish, type AppEvent, type Route, type Routed } from "./events.ts";
import { revoke } from "./collab/revoke.ts";
import { logLine } from "./log.ts";
import { HttpError, membershipFor, type MemberCtx } from "./policy.ts";

export type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
export type AccountCtx = { userId: string; email: string; name: string; image: string | null };

/** Queues an event, published after commit. */
export type Emit = (event: AppEvent, to: Route) => void;

type Run<S extends z.ZodObject, C> = (args: { ctx: C; input: z.infer<S>; tx: Tx; emit: Emit; headers: Headers }) => Promise<unknown>;

export type MutationDef<S extends z.ZodObject = z.ZodObject> =
  | { name: string; scope: "workspace"; schema: S; run: Run<S, MemberCtx> }
  | { name: string; scope: "account"; schema: S; run: Run<S, AccountCtx> };

/** True when unknown keys are rejected (zod 4 `.strict()` sets a `never` catch-all). */
export const isStrict = (schema: z.ZodObject) => schema._zod.def.catchall?._zod.def.type === "never";

/**
 * Declares a mutation. A schema that isn't `.strict()` is a programming error (SEC-4).
 * Each mutation's doc comment lists the events it emits, and every phase's done list includes the two-browser check (Phase 4).
 */
export function defineMutation<S extends z.ZodObject>(def: MutationDef<S>): MutationDef<S> {
  if (!isStrict(def.schema)) throw new Error(`mutation ${def.name}: schema must be .strict()`);
  return def;
}

const MAX_BODY = 256 * 1024;

/** Event types after which access to a document may be gone. */
const REVOKING = new Set<AppEvent["type"]>(["access", "member", "project", "folder", "space"]);

/** The app's own origin: the only Origin a state-changing request may carry. */
export function appOrigin(): string {
  const base = process.env.BETTER_AUTH_URL;
  if (!base) throw new Error("BETTER_AUTH_URL is not set");
  return new URL(base).origin;
}

/** A Postgres unique violation on a primary key: a client-made id that already exists (R3). */
function isIdConflict(error: unknown): boolean {
  const e = (error as { cause?: { code?: string; constraint?: string } })?.cause ?? (error as { code?: string; constraint?: string });
  return e?.code === "23505" && typeof e.constraint === "string" && e.constraint.endsWith("_pkey");
}

/** Who a mutation runs as: an authenticated person, and their membership for a workspace mutation. */
export type Caller = { user: { id: string; email: string; name: string; image: string | null }; member: MemberCtx | null; headers: Headers };

/**
 * The part of a mutation that is the same for every caller (the app's own
 * requests, MCP tools): zod `.strict()` → one transaction → events published
 * and sockets re-checked after commit. The caller is already authenticated
 * and `member` re-read for this call; the policy itself runs inside `def.run`.
 * `inTx` runs in the same transaction after the mutation (the MCP audit row).
 */
export async function executeMutation(def: MutationDef, caller: Caller, body: unknown, inTx?: (tx: Tx, result: unknown) => Promise<void>): Promise<unknown> {
  const { user, member, headers } = caller;
  if (def.scope === "workspace" && !member) throw new HttpError(403, "forbidden");
  const parsed = def.schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, "invalid");
  const events: Routed[] = [];
  const emit: Emit = (event, to) => void events.push({ event, to });
  let result: unknown;
  try {
    result = await getDb().transaction(async (tx) => {
      const out =
        def.scope === "workspace"
          ? await def.run({ ctx: member!, input: parsed.data, tx, emit, headers })
          : await def.run({ ctx: { userId: user.id, email: user.email, name: user.name, image: user.image }, input: parsed.data, tx, emit, headers });
      await inTx?.(tx, out);
      return out;
    });
  } catch (error) {
    if (isIdConflict(error)) throw new HttpError(409, "id_conflict");
    throw error;
  }
  // After commit only (security.md §8.4).
  if (member && events.length) publish(member.workspaceId, events, headers.get("x-tab-id"));
  // Anything that can take access away (shares, moves, removals, deletes)
  // re-checks the workspace's open document sockets now (security.md §6.1).
  if (member && events.some((e) => REVOKING.has(e.event.type) || e.event.op === "del")) {
    await revoke({ workspaceId: member.workspaceId }).catch((error: unknown) => logLine({ level: "error", msg: "revoke failed", name: (error as Error)?.name ?? "Error" }));
  }
  return result ?? null;
}

/** Runs `def` for this request. `slug` is required for workspace mutations. */
export async function runMutation(def: MutationDef, request: Request, slug?: string): Promise<Response> {
  const started = Date.now();
  let status = 500;
  try {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed");
    const user = await getSessionUser(request.headers);
    if (!user) throw new HttpError(401, "unauthenticated");
    const origin = request.headers.get("origin");
    if (!origin || origin === "null" || origin !== appOrigin()) throw new HttpError(403, "bad_origin");
    const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") throw new HttpError(415, "json_only");

    const member = def.scope === "workspace" ? await membershipFor(user.id, slug ?? "") : null;
    if (def.scope === "workspace" && !member) throw new HttpError(403, "forbidden");

    const text = await request.text();
    if (text.length > MAX_BODY) throw new HttpError(413, "too_large");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, "bad_json");
    }
    const result = await executeMutation(def, { user, member, headers: request.headers }, body);
    status = 200;
    return Response.json({ ok: true, result });
  } catch (error) {
    if (error instanceof HttpError) {
      status = error.status;
      return error.toResponse();
    }
    // The SQLSTATE (e.g. 40P01 deadlock) says what went wrong without any data.
    logLine({ level: "error", msg: "mutation failed", name: def.name, error: (error as Error)?.name ?? "Error", code: (error as { code?: string })?.code ?? null });
    return Response.json({ error: "server_error" }, { status: 500 });
  } finally {
    logLine({ level: "info", msg: "mutation", name: def.name, status, ms: Date.now() - started });
  }
}
