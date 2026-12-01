// GET /api/events?ws=<slug>: live invalidations over SSE (architecture.md §6,
// security.md §6.5). Served by server.ts with plain res.write, not by Next
// (its compression can buffer a stream). One stream serves one workspace.
//
// The bus is Map<workspaceId, Set<Conn>>. Each connection keeps the places
// its user sees ("type:id" keys, server/policy.ts canSeePlace). An event
// goes to a connection when its route allows it: a place seen before the
// change or after it, that user, or the whole workspace. Only
// {type,id,op,tab} is written; the route never is.
import type { IncomingMessage, ServerResponse } from "node:http";
import { fromNodeHeaders } from "better-auth/node";
import { getSessionUser } from "./auth.ts";
import type { Routed } from "./events.ts";
import { logLine } from "./log.ts";
import { appOrigin } from "./mutation.ts";
import { activeRoles, loadAccessData, membershipFor, visiblePlaceKeys } from "./policy.ts";

type Conn = { userId: string; visible: Set<string>; res: ServerResponse; end: () => void };

const HEARTBEAT_MS = 25_000;
const RECHECK_MS = 5 * 60_000;
/** Events that can change who sees what: refresh every connection's `visible` first. */
const RESCOPE = new Set(["access", "member", "project", "folder", "space"]);
/** X-Tab-Id is the caller's own header, echoed to others: only a short token passes. */
const TAB = /^[0-9a-z]{1,16}$/;

const bus = new Map<string, Set<Conn>>();
/** Fan-outs run one at a time per workspace, so streams see events in commit order. */
const queue = new Map<string, Promise<void>>();

async function rescope(workspaceId: string, conns: Set<Conn>) {
  const [data, roles] = await Promise.all([loadAccessData(workspaceId), activeRoles(workspaceId)]);
  for (const c of conns) {
    const role = roles.get(c.userId);
    // Removed from the workspace: their stream ends (architecture.md §6, step 4).
    if (!role) c.end();
    else c.visible = visiblePlaceKeys({ role, userId: c.userId }, data);
  }
}

async function fanOut(workspaceId: string, events: readonly Routed[], tab: string | null) {
  const conns = bus.get(workspaceId);
  if (!conns?.size) return;
  const before = new Map([...conns].map((c) => [c, c.visible]));
  if (events.some((e) => RESCOPE.has(e.event.type))) await rescope(workspaceId, conns);
  const echo = tab && TAB.test(tab) ? tab : null;
  for (const c of conns) {
    const seen = (key: string) => c.visible.has(key) || !!before.get(c)?.has(key);
    for (const { event, to } of events) {
      const ok = to === "workspace" || ("userId" in to ? to.userId === c.userId : to.places.some((p) => seen(`${p.type}:${p.id}`)));
      if (ok) c.res.write(`data: ${JSON.stringify({ type: event.type, id: event.id, op: event.op, tab: echo })}\n\n`);
    }
  }
}

/** The publisher server.ts installs with setPublisher. */
export function publishToBus(workspaceId: string, events: readonly Routed[], tab: string | null): void {
  const next = (queue.get(workspaceId) ?? Promise.resolve())
    .then(() => fanOut(workspaceId, events, tab))
    .catch((error: unknown) => logLine({ level: "error", msg: "event fan-out failed", name: (error as Error)?.name ?? "Error" }));
  queue.set(workspaceId, next);
}

/** Resolves once every queued fan-out has run (tests). */
export async function busIdle(): Promise<void> {
  await Promise.all(queue.values());
}

function refuse(res: ServerResponse, status: number, error: string) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify({ error }));
}

/** Handles GET /api/events. */
export async function handleEvents(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "GET") return refuse(res, 405, "method_not_allowed");
  // Same-origin EventSource GETs normally send no Origin; one that's sent must match.
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== appOrigin()) return refuse(res, 403, "bad_origin");
  const headers = fromNodeHeaders(req.headers);
  const user = await getSessionUser(headers);
  if (!user) return refuse(res, 401, "unauthenticated");
  const slug = new URL(req.url ?? "/", "http://x").searchParams.get("ws") ?? "";
  const member = await membershipFor(user.id, slug);
  if (!member) return refuse(res, 403, "forbidden");
  const visible = visiblePlaceKeys({ role: member.role, userId: user.id }, await loadAccessData(member.workspaceId));
  if (res.destroyed) return;

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no", connection: "keep-alive" });
  // Reconnect quickly after a restart or deploy; the client re-snapshots on open.
  res.write("retry: 1000\n\n");
  const conns = bus.get(member.workspaceId) ?? new Set<Conn>();
  bus.set(member.workspaceId, conns);
  const heartbeat = setInterval(() => res.write(": hb\n\n"), HEARTBEAT_MS);
  // Safety net for any revocation path not caught at write time (security.md §6.1 item 5).
  const recheck = setInterval(() => {
    void (async () => {
      const still = await getSessionUser(headers);
      const m = still?.id === user.id ? await membershipFor(user.id, slug) : null;
      if (!m) conn.end();
      else conn.visible = visiblePlaceKeys({ role: m.role, userId: user.id }, await loadAccessData(m.workspaceId));
    })().catch(() => conn.end());
  }, RECHECK_MS);
  const cleanup = () => {
    clearInterval(heartbeat);
    clearInterval(recheck);
    conns.delete(conn);
    if (!conns.size && bus.get(member.workspaceId) === conns) bus.delete(member.workspaceId);
  };
  const conn: Conn = {
    userId: user.id,
    visible,
    res,
    end: () => {
      cleanup();
      res.end();
    },
  };
  conns.add(conn);
  res.on("close", cleanup);
}

/** SIGTERM: end every stream so the server can close; clients reconnect elsewhere and re-snapshot. */
export function endAllStreams(): void {
  for (const conns of bus.values()) for (const c of [...conns]) c.end();
}
