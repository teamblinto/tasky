// The collaboration server (architecture.md §2.2, §7; security.md §6):
// Hocuspocus 4 without its own listener, fed by the crossws Node adapter
// that Hocuspocus itself depends on, on our http server's /api/collab.
//
//   upgrade:   exact Origin, then the session cookie (no session: 401);
//              {userId, sessionId, name, caret colours} go in the context
//   per doc:   onAuthenticate parses the name and runs policy.docAccess:
//              write / read (connection.readOnly) / none (refused)
//   load:      the row's Y state; a row that has none yet starts from its
//              stored HTML (htmlToYUpdate: deterministic, so two processes
//              agree)
//   store:     debounced 2 s / 10 s; one UPDATE under SELECT … FOR UPDATE
//              merges the stored state in first (deploy overlap), writes the
//              state, derived HTML and text, then publishes an invalidation
//   registry:  every open document connection, by user; revoke() and a
//              5-minute re-check close what fails with 4403
//   limits:    1 MiB frames (crossws maxPayload), 2 MiB per document, 60/s
//              burst and 20/s sustained per socket, 2 KiB awareness, 10
//              sockets and 20 documents per user
//   shutdown:  stop upgrades, flush every loaded document, close with 1012
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import type { Duplex } from "node:stream";
import { pathToFileURL } from "node:url";
import { Hocuspocus, type Connection, type Document, type Extension } from "@hocuspocus/server";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import * as Y from "yjs";
import { getDb } from "../../db/client.ts";
import * as schema from "../../db/schema.ts";
import { caretColors, caretName } from "../../lib/presence.ts";
import { getSessionInfo } from "../auth.ts";
import { publish, type Route } from "../events.ts";
import { logLine } from "../log.ts";
import { appOrigin } from "../mutation.ts";
import { docAccess, loadAccessData, type DocAccess, type DocTarget, type PlaceData, type Role } from "../policy.ts";
import { parseDocName, type DocRef } from "../../lib/docNames.ts";
import { setRevoker, type RevokeSpec } from "./revoke.ts";
import { setDocBridge } from "./docs.ts";
import { LIMITS } from "./limits.ts";
import { deriveFromYDoc, dropUnsafeImages, htmlToYUpdate } from "./richdoc.ts";

export { LIMITS };

/** Close codes the client acts on (ui/editor/collab.ts). */
export const CLOSE = { forbidden: 4403, tooLarge: 4413, rate: 4429, restart: 1012 } as const;

export type CollabContext = {
  userId: string;
  sessionId: string;
  name: string;
  color: string;
  light: string;
  doc?: DocRef;
  readOnly?: boolean;
};

type Entry = {
  conn: Connection<CollabContext>;
  ctx: CollabContext;
  documentName: string;
  workspaceId: string;
  readOnly: boolean;
  lastCheck: number;
  tokens: number;
  refilled: number;
};

type Row = { target: DocTarget; ydoc: Buffer | null; html: string };

/** A close carrying our code: Hocuspocus closes the connection with it when a hook throws one. */
const closeWith = (code: number, reason: string) => Object.assign(new Error(reason), { code, reason });

// --- the row behind a document -------------------------------------------

async function loadRow(ref: DocRef, db = getDb()): Promise<Row | null> {
  if (ref.type === "note") {
    const [n] = await db
      .select({ kind: schema.notes.kind, ownerId: schema.notes.ownerId, projectId: schema.notes.projectId, shared: schema.notes.sharedWithWorkspace, ydoc: schema.notes.bodyYdoc, html: schema.notes.bodyHtml, deletedAt: schema.notes.deletedAt })
      .from(schema.notes)
      .where(and(eq(schema.notes.id, ref.id), eq(schema.notes.workspaceId, ref.workspaceId)))
      .limit(1);
    if (!n || n.deletedAt) return null;
    return { target: { type: "note", kind: n.kind, ownerId: n.ownerId, projectId: n.projectId, shared: n.shared }, ydoc: n.ydoc, html: n.html };
  }
  const [t] = await db
    .select({ projectId: schema.tasks.projectId, ydoc: schema.tasks.descYdoc, html: schema.tasks.descHtml, deletedAt: schema.tasks.deletedAt })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.id, ref.id), eq(schema.tasks.workspaceId, ref.workspaceId)))
    .limit(1);
  if (!t || t.deletedAt) return null;
  return { target: { type: "task", projectId: t.projectId }, ydoc: t.ydoc, html: t.html };
}

type CheckCache = { roles: Map<string, Map<string, Role>>; data: Map<string, PlaceData> };
const newCache = (): CheckCache => ({ roles: new Map(), data: new Map() });

async function roleOf(workspaceId: string, userId: string, cache: CheckCache): Promise<Role | null> {
  let roles = cache.roles.get(workspaceId);
  if (!roles) {
    const rows = await getDb()
      .select({ userId: schema.memberships.userId, role: schema.memberships.role })
      .from(schema.memberships)
      .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
      .where(and(eq(schema.memberships.workspaceId, workspaceId), eq(schema.memberships.status, "active"), isNull(schema.workspaces.deletedAt)));
    roles = new Map(rows.filter((r) => r.userId).map((r) => [r.userId!, r.role as Role]));
    cache.roles.set(workspaceId, roles);
  }
  return roles.get(userId) ?? null;
}

/**
 * The access `ctx` has to `documentName` now: the session still exists, the
 * membership is active, the row is live, and the policy allows it.
 */
export async function decideAccess(ctx: Pick<CollabContext, "userId" | "sessionId">, documentName: string, cache = newCache()): Promise<DocAccess> {
  const ref = parseDocName(documentName);
  if (!ref) return "none";
  const [session] = await getDb()
    .select({ id: schema.session.id })
    .from(schema.session)
    .where(and(eq(schema.session.id, ctx.sessionId), eq(schema.session.userId, ctx.userId), gt(schema.session.expiresAt, new Date())))
    .limit(1);
  if (!session) return "none";
  const role = await roleOf(ref.workspaceId, ctx.userId, cache);
  if (!role) return "none";
  const row = await loadRow(ref);
  if (!row) return "none";
  let data = cache.data.get(ref.workspaceId);
  if (!data) cache.data.set(ref.workspaceId, (data = await loadAccessData(ref.workspaceId)));
  const access = docAccess({ role, userId: ctx.userId }, row.target, data);
  // Rollback switch (implementation-plan §6): documents stay readable, nobody writes.
  return access === "write" && process.env.COLLAB_READONLY === "1" ? "read" : access;
}

/** Who hears that a document changed (security.md §6.5): whoever can read it. */
function routeFor(target: DocTarget): Route | null {
  if (target.type === "task") return { places: [{ type: "project", id: target.projectId }] };
  if (target.kind === "project") return target.projectId ? { places: [{ type: "project", id: target.projectId }] } : null;
  if (target.shared) return "workspace";
  return target.ownerId ? { userId: target.ownerId } : null;
}

// --- wire format (y-protocols over Hocuspocus's document address) ---------

function readVarUint(buf: Uint8Array, at: { i: number }): number {
  let n = 0;
  let mult = 1;
  for (;;) {
    if (at.i >= buf.length) throw new Error("short message");
    const b = buf[at.i++];
    n += (b & 0x7f) * mult;
    if (b < 0x80) return n;
    mult *= 128;
    if (mult > 2 ** 53) throw new Error("bad varint");
  }
}
function readVarBytes(buf: Uint8Array, at: { i: number }): Uint8Array {
  const len = readVarUint(buf, at);
  if (at.i + len > buf.length) throw new Error("short message");
  const out = buf.subarray(at.i, at.i + len);
  at.i += len;
  return out;
}
const MSG = { sync: 0, awareness: 1 } as const;
const SYNC = { step2: 1, update: 2 } as const;

/** {type, syncType?, payload?} of a raw Hocuspocus message. */
export function readMessage(raw: Uint8Array): { type: number; syncType?: number; payload?: Uint8Array } {
  const at = { i: 0 };
  readVarBytes(raw, at); // the document address
  const type = readVarUint(raw, at);
  if (type === MSG.sync) {
    const syncType = readVarUint(raw, at);
    return { type, syncType, payload: syncType === SYNC.step2 || syncType === SYNC.update ? readVarBytes(raw, at) : undefined };
  }
  if (type === MSG.awareness) return { type, payload: readVarBytes(raw, at) };
  return { type };
}

// --- crossws (Hocuspocus's own dependency; not one of ours) ----------------

type Peer = { context: Record<string, unknown>; websocket: unknown; request: Request; id: string };
type CrossWs = {
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => Promise<void>;
  closeAll: (code?: number, data?: string, force?: boolean) => void;
};
type CrossWsFactory = (options: {
  serverOptions?: Record<string, unknown>;
  hooks: {
    upgrade?: (request: Request) => Promise<Response | { context: Record<string, unknown> }>;
    open?: (peer: Peer) => void;
    message?: (peer: Peer, message: { uint8Array: () => Uint8Array }) => void;
    close?: (peer: Peer, event: { code?: number; reason?: string }) => void;
    error?: (peer: Peer, error: unknown) => void;
  };
}) => CrossWs;

async function loadCrossWs(): Promise<CrossWsFactory> {
  // Resolved from @hocuspocus/server's own dependencies, so the version is
  // the one Hocuspocus was built against and we add no package of our own.
  const fromHere = createRequire(import.meta.url);
  const fromHocuspocus = createRequire(fromHere.resolve("@hocuspocus/server"));
  const mod = (await import(pathToFileURL(fromHocuspocus.resolve("crossws/adapters/node")).href)) as { default: CrossWsFactory };
  return mod.default;
}

// --- the server ----------------------------------------------------------

export type Collab = {
  hocuspocus: Hocuspocus<CollabContext>;
  handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  revoke: (spec: RevokeSpec) => Promise<number>;
  recheckAll: () => Promise<number>;
  /** Open document connections (tests). */
  connections: () => { userId: string; documentName: string; readOnly: boolean }[];
  /** Resolves when no store is pending or running. */
  idle: () => Promise<void>;
  shutdown: () => Promise<void>;
};

export type CollabOptions = { debounce?: number; maxDebounce?: number; origin?: () => string };

export async function createCollab(options: CollabOptions = {}): Promise<Collab> {
  const crossws = await loadCrossWs();
  const origin = options.origin ?? appOrigin;
  const entries = new Map<Connection<CollabContext>, Entry>();
  const sockets = new Map<string, Set<Peer>>();
  // Connects per user, a token bucket (security.md §6.3): a reconnect loop gets 429, not a session lookup a time.
  // shortcut: per process, like the API limits; with more than one instance, move it to Postgres or Redis.
  const connects = new Map<string, { left: number; at: number }>();
  const allowConnect = (userId: string, now = Date.now()) => {
    const b = connects.get(userId) ?? { left: LIMITS.connectBurst, at: now };
    b.left = Math.min(LIMITS.connectBurst, b.left + ((now - b.at) / 1000) * LIMITS.connectsPerSecond);
    b.at = now;
    connects.set(userId, b);
    if (b.left < 1) return false;
    b.left -= 1;
    return true;
  };
  const inflight = new Set<Promise<void>>();
  let accepting = true;

  const userEntries = (userId: string) => [...entries.values()].filter((e) => e.ctx.userId === userId);
  const rawClose = (e: Entry, code: number, reason: string) => {
    try {
      (e.conn.webSocket as { close: (c: number, r: string) => void }).close(code, reason);
    } catch {
      // already gone
    }
  };

  async function recheck(list: Entry[]): Promise<number> {
    const cache = newCache();
    let closed = 0;
    for (const e of list) {
      if (!entries.has(e.conn)) continue;
      const access = await decideAccess(e.ctx, e.documentName, cache).catch(() => "none" as const);
      e.lastCheck = Date.now();
      // Losing write access closes too: the client reconnects and is re-authorised read-only.
      if (access === "none" || (access === "read" && !e.readOnly)) {
        entries.delete(e.conn);
        rawClose(e, CLOSE.forbidden, "forbidden");
        closed++;
      }
    }
    return closed;
  }

  /** Why this message closes the socket, or null to let it through. */
  async function refuseMessage(e: Entry, update: Uint8Array, document: Document): Promise<ReturnType<typeof closeWith> | null> {
    const now = Date.now();
    e.tokens = Math.min(LIMITS.burst, e.tokens + ((now - e.refilled) / 1000) * LIMITS.perSecond);
    e.refilled = now;
    if (e.tokens < 1) return closeWith(CLOSE.rate, "rate-limited");
    e.tokens -= 1;
    // On any message after the re-check interval, re-check (security.md §6.1 step 5).
    if (now - e.lastCheck > LIMITS.recheckMs) {
      e.lastCheck = now;
      const access = await decideAccess(e.ctx, e.documentName).catch(() => "none" as const);
      if (access === "none" || (access === "read" && !e.readOnly)) return closeWith(CLOSE.forbidden, "forbidden");
    }
    let msg: ReturnType<typeof readMessage>;
    try {
      msg = readMessage(update);
    } catch {
      return closeWith(CLOSE.forbidden, "bad-message");
    }
    if (msg.type === MSG.awareness && (msg.payload?.length ?? 0) > LIMITS.maxAwareness) return closeWith(CLOSE.tooLarge, "awareness-too-large");
    // Belt and braces (security.md §6.2): Hocuspocus already refuses these on a
    // read-only connection; any update that would change the document closes it.
    if (e.readOnly && msg.type === MSG.sync && msg.payload) {
      if (msg.syncType === SYNC.update && !Y.snapshotContainsUpdate(Y.snapshot(document), msg.payload)) return closeWith(CLOSE.forbidden, "read-only");
      if (msg.syncType === SYNC.step2 && !Y.snapshotContainsUpdate(Y.snapshot(document), msg.payload)) return closeWith(CLOSE.forbidden, "read-only");
    }
    return null;
  }

  async function store(document: Document, documentName: string, lastContext: CollabContext | undefined): Promise<void> {
    const ref = parseDocName(documentName);
    if (!ref) return;
    let route: Route | null = null;
    let oversize = false;
    await getDb().transaction(async (tx) => {
      const isNote = ref.type === "note";
      const rows = isNote
        ? await tx
            .select({ ydoc: schema.notes.bodyYdoc, kind: schema.notes.kind, ownerId: schema.notes.ownerId, projectId: schema.notes.projectId, shared: schema.notes.sharedWithWorkspace })
            .from(schema.notes)
            .where(and(eq(schema.notes.id, ref.id), eq(schema.notes.workspaceId, ref.workspaceId)))
            .for("update")
        : await tx
            .select({ ydoc: schema.tasks.descYdoc, projectId: schema.tasks.projectId })
            .from(schema.tasks)
            .where(and(eq(schema.tasks.id, ref.id), eq(schema.tasks.workspaceId, ref.workspaceId)))
            .for("update");
      const row = rows[0] as { ydoc: Buffer | null; kind?: "personal" | "project"; ownerId?: string | null; projectId: string | null; shared?: boolean } | undefined;
      if (!row) return; // purged: nothing to keep
      // Another process may have stored edits this one hasn't seen (deploy overlap):
      // merge them in first, so neither overwrites the other.
      if (row.ydoc) Y.applyUpdate(document, row.ydoc, { source: "local", skipStoreHooks: true });
      const dropped = dropUnsafeImages(document, { source: "local", skipStoreHooks: true });
      if (dropped) logLine({ level: "warn", msg: "removed images that aren't our files", type: ref.type, count: dropped });
      const state = Y.encodeStateAsUpdate(document);
      if (state.length > LIMITS.maxDoc) {
        oversize = true;
        return;
      }
      if (row.ydoc && Buffer.from(state).equals(row.ydoc)) return;
      const derived = deriveFromYDoc(document);
      if (derived.unknown.length) logLine({ level: "warn", msg: "document has unknown nodes", type: ref.type, count: derived.unknown.length });
      const ydoc = Buffer.from(state);
      if (isNote) {
        await tx
          .update(schema.notes)
          .set({ bodyYdoc: ydoc, bodyHtml: derived.html, bodyText: derived.text, updatedAt: sql`now()`, ...(lastContext?.userId ? { updatedBy: lastContext.userId } : {}) })
          .where(eq(schema.notes.id, ref.id));
        route = routeFor({ type: "note", kind: row.kind!, ownerId: row.ownerId ?? null, projectId: row.projectId, shared: !!row.shared });
      } else {
        await tx.update(schema.tasks).set({ descYdoc: ydoc, descHtml: derived.html, descText: derived.text }).where(eq(schema.tasks.id, ref.id));
        route = routeFor({ type: "task", projectId: row.projectId! });
      }
    });
    if (oversize) {
      logLine({ level: "warn", msg: "document over the size limit", type: ref.type });
      for (const e of [...entries.values()].filter((x) => x.documentName === documentName)) {
        entries.delete(e.conn);
        rawClose(e, CLOSE.tooLarge, "too-large");
      }
      return;
    }
    // After commit only (security.md §8.4): ids, never content.
    if (route) publish(ref.workspaceId, [{ event: { type: ref.type, id: ref.id, op: "upd" }, to: route }], null);
  }

  const extension: Extension<CollabContext> = {
    extensionName: "tasky",

    async onAuthenticate({ documentName, context, connectionConfig }) {
      const ref = parseDocName(documentName);
      if (!ref) throw closeWith(CLOSE.forbidden, "forbidden");
      if (new Set(userEntries(context.userId).map((e) => e.documentName)).size >= LIMITS.docsPerUser) throw closeWith(CLOSE.rate, "too-many-documents");
      const access = await decideAccess(context, documentName);
      if (access === "none") throw closeWith(CLOSE.forbidden, "forbidden");
      connectionConfig.readOnly = access === "read";
      return { doc: ref, readOnly: access === "read" };
    },

    async onLoadDocument({ document, documentName }) {
      const ref = parseDocName(documentName);
      const row = ref ? await loadRow(ref) : null;
      if (!row) throw closeWith(CLOSE.forbidden, "forbidden");
      const update = row.ydoc ?? htmlToYUpdate(row.html);
      // An over-limit document refuses the connection instead of loading (security.md §6.8).
      if (update.length > LIMITS.maxDoc) throw closeWith(CLOSE.tooLarge, "too-large");
      Y.applyUpdate(document, update, { source: "local", skipStoreHooks: true });
    },

    async connected({ connection, context, documentName }) {
      const conn = connection as Connection<CollabContext>;
      entries.set(conn, {
        conn,
        ctx: context,
        documentName,
        workspaceId: context.doc?.workspaceId ?? "",
        readOnly: conn.readOnly,
        lastCheck: Date.now(),
        tokens: LIMITS.burst,
        refilled: Date.now(),
      });
    },

    async onDisconnect({ context, documentName }) {
      for (const [conn, e] of entries) if (e.ctx === context && e.documentName === documentName) entries.delete(conn);
    },

    async beforeHandleMessage({ connection, update, document }) {
      const e = entries.get(connection as Connection<CollabContext>);
      if (!e) return;
      const refusal = await refuseMessage(e, update, document);
      if (!refusal) return;
      // Throwing detaches this document; closing the socket itself carries the
      // code to the client, which stops retrying (ui/editor/collab.ts).
      entries.delete(e.conn);
      setImmediate(() => rawClose(e, refusal.code, refusal.reason));
      throw refusal;
    },

    async beforeHandleAwareness({ states, context }) {
      // Presence is written by the server (security.md §6.4): who a caret
      // belongs to comes from the session, never from the client's text.
      // Read-only readers publish none (O9 default).
      for (const [clientId, state] of states) {
        if (!context || context.readOnly) {
          states.delete(clientId);
          continue;
        }
        const cursor = (state as { cursor?: unknown }).cursor;
        const next: Record<string, unknown> = { user: { userId: context.userId, name: context.name, color: context.color, light: context.light } };
        if (cursor !== undefined && cursor !== null) next.cursor = cursor;
        states.set(clientId, next);
      }
    },

    async onStoreDocument({ document, documentName, lastContext }) {
      const run = store(document, documentName, lastContext);
      inflight.add(run);
      try {
        await run;
      } catch (error) {
        logLine({ level: "error", msg: "document store failed", name: (error as Error)?.name ?? "Error", code: (error as { code?: string })?.code ?? null });
        // Keep it loaded (Hocuspocus does, on a throw) and try again (architecture.md §7.9).
        setTimeout(() => {
          if (hocuspocus.documents.get(documentName) === document)
            void hocuspocus.storeDocumentHooks(document, { instance: hocuspocus, clientsCount: document.getConnectionsCount(), document, lastContext, lastTransactionOrigin: undefined, documentName });
        }, 5_000).unref();
        throw error;
      } finally {
        inflight.delete(run);
      }
    },
  };

  const hocuspocus = new Hocuspocus<CollabContext>({
    name: "tasky",
    quiet: true,
    debounce: options.debounce ?? 2_000,
    maxDebounce: options.maxDebounce ?? 10_000,
    maxPendingDocuments: 20,
    extensions: [extension],
  });

  const ws = crossws({
    serverOptions: { maxPayload: LIMITS.maxPayload },
    hooks: {
      async upgrade(request) {
        if (!accepting) return new Response("unavailable", { status: 503 });
        // Cross-site WebSocket hijacking (security.md §4.5): exactly our origin.
        if (request.headers.get("origin") !== origin()) return new Response("forbidden", { status: 403 });
        const info = await getSessionInfo(request.headers).catch(() => null);
        if (!info) return new Response("unauthenticated", { status: 401 });
        if ((sockets.get(info.user.id)?.size ?? 0) >= LIMITS.socketsPerUser || !allowConnect(info.user.id)) return new Response("too many", { status: 429 });
        const colors = caretColors(info.user.email);
        const context: CollabContext = { userId: info.user.id, sessionId: info.sessionId, name: caretName(info.user.name), ...colors };
        return { context };
      },
      open(peer) {
        const ctx = { ...(peer.context as CollabContext) };
        const set = sockets.get(ctx.userId) ?? new Set();
        set.add(peer);
        sockets.set(ctx.userId, set);
        const client = hocuspocus.handleConnection(peer.websocket as never, peer.request, ctx);
        (peer as Peer & { _client?: typeof client })._client = client;
        (peer.websocket as { on?: (e: string, f: () => void) => void }).on?.("pong", () => client.touch());
      },
      message(peer, message) {
        (peer as Peer & { _client?: { handleMessage: (d: Uint8Array) => void } })._client?.handleMessage(message.uint8Array());
      },
      close(peer, event) {
        const userId = (peer.context as CollabContext).userId;
        sockets.get(userId)?.delete(peer);
        if (!sockets.get(userId)?.size) sockets.delete(userId);
        (peer as Peer & { _client?: { handleClose: (e: { code?: number; reason?: string }) => void } })._client?.handleClose({ code: event.code, reason: event.reason });
      },
      error(_peer, error) {
        logLine({ level: "warn", msg: "collab socket error", name: (error as Error)?.name ?? "Error" });
      },
    },
  });

  const revokeFn = async (spec: RevokeSpec) =>
    recheck(
      [...entries.values()].filter(
        (e) =>
          "workspaceId" in spec
            ? e.workspaceId === spec.workspaceId &&
              (!spec.userId || e.ctx.userId === spec.userId) &&
              (!spec.documentName || e.documentName === spec.documentName) &&
              (!spec.sessionId || e.ctx.sessionId === spec.sessionId)
            : e.ctx.sessionId === spec.sessionId,
      ),
    );
  setRevoker(revokeFn);
  setDocBridge({
    async flush(documentName) {
      const document = hocuspocus.documents.get(documentName);
      if (!document) return;
      // Our own store, now: the debounced one may still be waiting (2–10 s).
      const run = store(document, documentName, undefined);
      inflight.add(run);
      try {
        await run;
      } finally {
        inflight.delete(run);
      }
    },
    live(documentName) {
      const document = hocuspocus.documents.get(documentName);
      return document ? { connections: document.getConnectionsCount(), html: deriveFromYDoc(document).html } : null;
    },
    apply(documentName, update) {
      const document = hocuspocus.documents.get(documentName);
      if (document) Y.applyUpdate(document, update, { source: "local", skipStoreHooks: true });
    },
  });

  const timer = setInterval(() => void recheck([...entries.values()]).catch(() => undefined), LIMITS.recheckMs);
  timer.unref();

  const busy = () =>
    inflight.size > 0 ||
    [...hocuspocus.documents.values()].some((d) => hocuspocus.debouncer.isDebounced(`onStoreDocument-${d.name}`) || hocuspocus.debouncer.isCurrentlyExecuting(`onStoreDocument-${d.name}`) || d.saveMutex.isLocked());

  const idle = async (limitMs = 8_000) => {
    const until = Date.now() + limitMs;
    while (busy() && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
    await Promise.allSettled([...inflight]);
  };

  return {
    hocuspocus,
    handleUpgrade(req, socket, head) {
      void ws.handleUpgrade(req, socket, head).catch(() => socket.destroy());
    },
    revoke: revokeFn,
    recheckAll: () => recheck([...entries.values()]),
    connections: () => [...entries.values()].map((e) => ({ userId: e.ctx.userId, documentName: e.documentName, readOnly: e.readOnly })),
    idle: () => idle(),
    async shutdown() {
      accepting = false;
      clearInterval(timer);
      // Store everything now (architecture.md §7.9), then close: clients
      // reconnect to the next instance and resync anything newer.
      hocuspocus.flushPendingStores();
      await idle();
      ws.closeAll(CLOSE.restart, "restart");
      await idle();
      setRevoker(undefined);
      setDocBridge(undefined);
    },
  };
}
