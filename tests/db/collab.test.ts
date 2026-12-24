// Phase 8 B against real Postgres and the parity seed: the collaboration
// server (server/collab/server.ts) on a real http server, with real
// HocuspocusProvider clients over WebSockets. Spike S3 (architecture.md §16)
// and SEC-10 … SEC-15:
// - SEC-10 the upgrade refuses a foreign Origin (403) and a missing session (401)
// - SEC-11 every onAuthenticate refusal
// - SEC-12 (S3) a read-only connection's update is refused and not persisted
// - SEC-13 (S3) unshare, trash, removal and demotion close sockets in < 1 s with 4403, through the
//          real mutation route; the periodic re-check closes a dead session's
// - SEC-14 a 5 MB message and a message flood are refused; the server stays up
// - SEC-15 awareness carries no email and is the server's; read-only has none
// - S3 SIGTERM flush loses nothing; two instances on one DB both persist
import { randomBytes } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { makeSignature } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { sanitizeRichHtml } from "@/lib/richText";
import type { Routed } from "@/server/events";

const hasDb = !!process.env.DATABASE_URL;
if (process.env.REQUIRE_DB === "1" && !hasDb) throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

const ORIGIN = "https://tasky.test";
Object.assign(process.env, {
  BETTER_AUTH_URL: ORIGIN,
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

const { getAuth } = await import("@/server/auth");
const { setPublisher } = await import("@/server/events");
const { createCollab, CLOSE, LIMITS } = await import("@/server/collab/server");
const { docName } = await import("@/lib/docNames");
const { deriveFromUpdate, DOC_FIELD } = await import("@/server/collab/richdoc");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const WS = SEED_WORKSPACE_ID;
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
/** Tasks: one in Website (shared with the guest), one in Campaign (not shared). */
const WEB_TASK = "p8w4n1zr6t";
const CAMPAIGN_TASK = "emf2k3pveu";
/** The owner's personal note and a Website project note. */
const OWN_NOTE = "xdj0paku4t";
const PROJ_NOTE = "n4w8k2pt6c";

const db = () => getDb();
const cookies: Record<string, string> = {};
const sessions: Record<string, string> = {};
async function signIn(userId: string) {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  sessions[userId] = session.id;
  cookies[userId] = `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await wait(15);
  }
}

type Collab = Awaited<ReturnType<typeof createCollab>>;
type Inst = { collab: Collab; http: Server; url: string };
async function start(opts: Parameters<typeof createCollab>[0] = {}): Promise<Inst> {
  const collab = await createCollab({ debounce: 50, maxDebounce: 300, origin: () => ORIGIN, ...opts });
  const http = createServer((_req, res) => res.writeHead(404).end());
  http.on("upgrade", (req, socket, head) => collab.handleUpgrade(req, socket, head));
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
  return { collab, http, url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}/api/collab` };
}
async function stop(i: Inst) {
  await i.collab.shutdown();
  i.http.closeAllConnections();
  await new Promise((r) => i.http.close(r));
}

/** A browser-like WebSocket: Origin and Cookie headers, as a page on ORIGIN sends. */
const socketClass = (headers: Record<string, string>) =>
  class extends WebSocket {
    constructor(url: string | URL) {
      super(url, { headers } as unknown as string[]);
    }
  };

type Client = { provider: HocuspocusProvider; doc: Y.Doc; closes: number[]; denied: string[]; scope: string | null; synced: Promise<void> };
const clients: Client[] = [];
function connect(inst: Inst, who: string | null, name: string, origin = ORIGIN): Client {
  const doc = new Y.Doc();
  const headers: Record<string, string> = { origin };
  if (who) headers.cookie = cookies[who];
  let resolve!: () => void;
  const c: Client = { provider: null as unknown as HocuspocusProvider, doc, closes: [], denied: [], scope: null, synced: new Promise((r) => (resolve = r)) };
  c.provider = new HocuspocusProvider({
    url: inst.url,
    name,
    document: doc,
    WebSocketPolyfill: socketClass(headers),
    onSynced: () => resolve(),
    onAuthenticated: ({ scope }) => void (c.scope = scope),
    onAuthenticationFailed: ({ reason }) => void c.denied.push(reason),
    onClose: ({ event }) => void c.closes.push(event.code),
  } as ConstructorParameters<typeof HocuspocusProvider>[0]);
  clients.push(c);
  return c;
}
const bodyText = (doc: Y.Doc) => deriveFromUpdate(Y.encodeStateAsUpdate(doc)).text;
/** Types `text` as a new paragraph at the end of the body (what the editor's binding does). */
function type(doc: Y.Doc, text: string) {
  const p = new Y.XmlElement("paragraph");
  const t = new Y.XmlText();
  t.insert(0, text);
  p.insert(0, [t]);
  const frag = doc.getXmlFragment(DOC_FIELD);
  frag.insert(frag.length, [p]);
}
const noteRow = async (id: string) => (await db().select().from(schema.notes).where(eq(schema.notes.id, id)))[0];
const taskRow = async (id: string) => (await db().select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0];

/** The HTTP answer to a raw upgrade request (101, or the refusal's status). */
function upgradeStatus(inst: Inst, headers: Record<string, string>): Promise<number> {
  const { port } = new URL(inst.url.replace("ws:", "http:"));
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/api/collab", headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64"), ...headers } });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ ws: SLUG, name }) },
  );
  return { status: res.status, body: (await res.json()) as { error?: string; result?: { deleted?: boolean } } };
}

describe.skipIf(!hasDb)("Phase 8: the collaboration server (S3, SEC-10…15)", () => {
  const events: Routed[] = [];
  let inst: Inst;

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST]) await signIn(uid);
    events.length = 0;
    inst = await start();
  });
  afterEach(async () => {
    for (const c of clients.splice(0)) c.provider.destroy();
    await stop(inst);
  });
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  it("SEC-10: the upgrade refuses a foreign or missing Origin and a missing session", async () => {
    expect(await upgradeStatus(inst, { origin: "https://evil.example", cookie: cookies[OWNER] })).toBe(403);
    expect(await upgradeStatus(inst, { cookie: cookies[OWNER] })).toBe(403);
    expect(await upgradeStatus(inst, { origin: ORIGIN })).toBe(401);
    expect(await upgradeStatus(inst, { origin: ORIGIN, cookie: "better-auth.session_token=forged" })).toBe(401);
    expect(await upgradeStatus(inst, { origin: ORIGIN, cookie: cookies[OWNER] })).toBe(101);
  });

  it("§6.3: connects per user are rate limited (30 at once, then 1 a second)", async () => {
    // The clock holds still so the bucket doesn't refill; each socket closes before the next (the 10-socket cap is separate).
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      for (let i = 0; i < LIMITS.connectBurst; i++) {
        expect(await upgradeStatus(inst, { origin: ORIGIN, cookie: cookies[OWNER] }), `connect ${i + 1}`).toBe(101);
        await wait(10);
      }
      expect(await upgradeStatus(inst, { origin: ORIGIN, cookie: cookies[OWNER] })).toBe(429);
      // Someone else isn't affected.
      expect(await upgradeStatus(inst, { origin: ORIGIN, cookie: cookies[MANAGER] })).toBe(101);
      clock.mockReturnValue(now + 2_000);
      expect(await upgradeStatus(inst, { origin: ORIGIN, cookie: cookies[OWNER] })).toBe(101);
    } finally {
      clock.mockRestore();
    }
  });

  it("loads a row's first state from its stored HTML and writes state, HTML and text in one store", async () => {
    const before = await taskRow(WEB_TASK);
    expect(before.descYdoc).toBeNull();
    const c = connect(inst, OWNER, docName(WS, "task", WEB_TASK));
    await c.synced;
    expect(deriveFromUpdate(Y.encodeStateAsUpdate(c.doc)).html).toBe(sanitizeRichHtml(before.descHtml).replace(/<li([^>]*)>(.*?)<\/li>/g, "<li$1><p>$2</p></li>") || "");
    type(c.doc, "Typed by the owner");
    await until(async () => (await taskRow(WEB_TASK)).descText.includes("Typed by the owner"));
    await inst.collab.idle();
    const after = await taskRow(WEB_TASK);
    expect(after.descYdoc).not.toBeNull();
    expect(after.descHtml).toContain("<p>Typed by the owner</p>");
    expect(deriveFromUpdate(after.descYdoc!).html).toBe(after.descHtml);
    const projectId = before.projectId;
    expect(events).toContainEqual({ event: { type: "task", id: WEB_TASK, op: "upd" }, to: { places: [{ type: "project", id: projectId }] } });
  });

  it("task.duplicate takes text typed but not stored yet, and gives the copy a document of its own", async () => {
    await stop(inst);
    // Nothing is stored by itself during the test.
    inst = await start({ debounce: 60_000, maxDebounce: 60_000 });
    const c = connect(inst, OWNER, docName(WS, "task", WEB_TASK));
    await c.synced;
    type(c.doc, "Typed just now");
    // Reached the server, though not the database.
    const other = connect(inst, MANAGER, docName(WS, "task", WEB_TASK));
    await other.synced;
    await until(() => bodyText(other.doc).includes("Typed just now"));
    expect((await taskRow(WEB_TASK)).descText).not.toContain("Typed just now");
    expect((await call(OWNER, "task.duplicate", { id: WEB_TASK, newId: "ztcopy0001" })).status).toBe(200);
    const copy = await taskRow("ztcopy0001");
    expect(copy.descText).toContain("Typed just now");
    expect(copy.descYdoc).toBeNull();
    // Its editor opens with the text, and typing there leaves the original alone.
    const mine = connect(inst, OWNER, docName(WS, "task", "ztcopy0001"));
    await mine.synced;
    expect(bodyText(mine.doc)).toContain("Typed just now");
    type(mine.doc, "Only in the copy");
    await wait(100);
    expect(bodyText(c.doc)).not.toContain("Only in the copy");
  });

  it("no data: URL in any Y.Doc: an image that isn't one of our files is removed at store, for every client too", async () => {
    const c = connect(inst, OWNER, docName(WS, "task", WEB_TASK));
    await c.synced;
    const p = new Y.XmlElement("paragraph");
    const bad = new Y.XmlElement("image");
    bad.setAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
    const ok = new Y.XmlElement("image");
    ok.setAttribute("src", "/api/files/abcdefghij");
    const t = new Y.XmlText();
    t.insert(0, "with images");
    p.insert(0, [t, bad, ok]);
    const frag = c.doc.getXmlFragment(DOC_FIELD);
    frag.insert(frag.length, [p]);
    await until(async () => (await taskRow(WEB_TASK)).descText.includes("with images"));
    await inst.collab.idle();
    const row = await taskRow(WEB_TASK);
    expect(Buffer.from(row.descYdoc!).toString("latin1")).not.toContain("data:");
    expect(row.descHtml).toContain('src="/api/files/abcdefghij"');
    await until(() => !Buffer.from(Y.encodeStateAsUpdate(c.doc)).toString("latin1").includes("data:image"));
  });

  it("a personal note's store records who edited it and tells only its owner", async () => {
    const c = connect(inst, OWNER, docName(WS, "note", OWN_NOTE));
    await c.synced;
    type(c.doc, "Edited live");
    await until(async () => (await noteRow(OWN_NOTE)).bodyText.includes("Edited live"));
    const row = await noteRow(OWN_NOTE);
    expect(row.updatedBy).toBe(OWNER);
    expect(events).toContainEqual({ event: { type: "note", id: OWN_NOTE, op: "upd" }, to: { userId: OWNER } });
  });

  it("SEC-11: onAuthenticate refuses each case", async () => {
    const tries: [string, string][] = [
      [OWNER, "ws:noorstudio:note:BAD"],
      [OWNER, `ws:${WS}:note:${OWN_NOTE}:x`],
      [OWNER, docName("zzzzzzzzzz", "note", OWN_NOTE)], // a doc in another workspace
      [MEMBER, docName(WS, "note", OWN_NOTE)], // another user's personal (unshared) note
      [GUEST, docName(WS, "task", CAMPAIGN_TASK)], // an inaccessible project's description
      [GUEST, docName(WS, "note", "zzzzzzzzzz")], // no such row
    ];
    for (const [who, name] of tries) {
      const c = connect(inst, who, name);
      await until(() => c.denied.length > 0);
    }
    // A trashed document, even for its owner.
    await db().update(schema.notes).set({ deletedAt: new Date() }).where(eq(schema.notes.id, OWN_NOTE));
    const trashed = connect(inst, OWNER, docName(WS, "note", OWN_NOTE));
    await until(() => trashed.denied.length > 0);
    // A note that was shared and no longer is.
    await db().update(schema.notes).set({ sharedWithWorkspace: true }).where(eq(schema.notes.id, "5urxr7tq9f"));
    const shared = connect(inst, MEMBER, docName(WS, "note", "5urxr7tq9f"));
    await shared.synced;
    expect(shared.scope).toBe("readonly");
    await db().update(schema.notes).set({ sharedWithWorkspace: false }).where(eq(schema.notes.id, "5urxr7tq9f"));
    const unshared = connect(inst, MEMBER, docName(WS, "note", "5urxr7tq9f"));
    await until(() => unshared.denied.length > 0);
    expect(inst.collab.connections().filter((x) => !x.readOnly)).toEqual([]);
  });

  it("SEC-12 (S3): a read-only connection's update is refused, closed and not persisted", async () => {
    await db().update(schema.notes).set({ sharedWithWorkspace: true }).where(eq(schema.notes.id, OWN_NOTE));
    const before = await noteRow(OWN_NOTE);
    const reader = connect(inst, MEMBER, docName(WS, "note", OWN_NOTE));
    await reader.synced;
    expect(reader.scope).toBe("readonly");
    type(reader.doc, "Sneaky edit");
    await until(() => reader.closes.includes(CLOSE.forbidden));
    await inst.collab.idle();
    // The owner's view and the stored row never see it.
    const owner = connect(inst, OWNER, docName(WS, "note", OWN_NOTE));
    await owner.synced;
    expect(bodyText(owner.doc)).not.toContain("Sneaky");
    const after = await noteRow(OWN_NOTE);
    expect(after.bodyHtml).toBe(before.bodyHtml);
    expect(after.bodyYdoc).toBeNull();
  });

  it("SEC-13 (S3): an unshare closes the person's sockets in under a second, through the mutation route", async () => {
    const task = await taskRow(WEB_TASK);
    const c = connect(inst, MEMBER, docName(WS, "task", WEB_TASK));
    await c.synced;
    expect(inst.collab.connections()).toHaveLength(1);
    const started = Date.now();
    const res = await call(OWNER, "access.set", { placeType: "project", placeId: task.projectId, guests: [GUEST], removed: [MEMBER] });
    expect(res.status).toBe(200);
    await until(() => c.closes.includes(CLOSE.forbidden), 1_000);
    expect(Date.now() - started).toBeLessThan(1_000);
    // It reconnects and is refused.
    await until(() => c.denied.length > 0);
  });

  const emailOf = async (uid: string) =>
    (await db().select({ email: schema.memberships.email }).from(schema.memberships).where(eq(schema.memberships.userId, uid)))[0].email;

  it("SEC-13 (Phase 9): removing someone closes their sockets in under a second, and they can't come back", async () => {
    const c = connect(inst, MEMBER, docName(WS, "task", WEB_TASK));
    const other = connect(inst, MANAGER, docName(WS, "task", WEB_TASK));
    await Promise.all([c.synced, other.synced]);
    const started = Date.now();
    expect((await call(OWNER, "member.remove", { email: await emailOf(MEMBER) })).status).toBe(200);
    await until(() => c.closes.includes(CLOSE.forbidden), 1_000);
    expect(Date.now() - started).toBeLessThan(1_000);
    // Their session is gone with the membership: a new upgrade is refused before any document.
    expect(await upgradeStatus(inst, { origin: ORIGIN, cookie: cookies[MEMBER] })).toBe(401);
    expect(other.closes).toEqual([]);
  });

  it("SEC-13 (Phase 9): demoting someone to guest closes their sockets on places they no longer have", async () => {
    const c = connect(inst, MEMBER, docName(WS, "task", WEB_TASK));
    await c.synced;
    const started = Date.now();
    expect((await call(MANAGER, "member.setRole", { email: await emailOf(MEMBER), role: "guest" })).status).toBe(200);
    await until(() => c.closes.includes(CLOSE.forbidden), 1_000);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("SEC-13: trashing a task closes everyone's sockets on its description", async () => {
    const a = connect(inst, OWNER, docName(WS, "task", WEB_TASK));
    const b = connect(inst, MEMBER, docName(WS, "task", WEB_TASK));
    await Promise.all([a.synced, b.synced]);
    const started = Date.now();
    expect((await call(MANAGER, "task.delete", { id: WEB_TASK })).status).toBe(200);
    await until(() => a.closes.includes(CLOSE.forbidden) && b.closes.includes(CLOSE.forbidden), 1_000);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("SEC-13: the periodic re-check closes a socket whose session is gone", async () => {
    const c = connect(inst, MEMBER, docName(WS, "task", WEB_TASK));
    await c.synced;
    expect(await inst.collab.recheckAll()).toBe(0);
    await db().delete(schema.session).where(eq(schema.session.id, sessions[MEMBER]));
    expect(await inst.collab.recheckAll()).toBe(1);
    await until(() => c.closes.includes(CLOSE.forbidden));
  });

  it("SEC-13: signing out closes that session's sockets at once, and only those", async () => {
    const c = connect(inst, MEMBER, docName(WS, "task", WEB_TASK));
    const o = connect(inst, OWNER, docName(WS, "task", WEB_TASK));
    await Promise.all([c.synced, o.synced]);
    const started = Date.now();
    const res = await getAuth().handler(new Request(`${ORIGIN}/api/auth/sign-out`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[MEMBER] }, body: "{}" }));
    expect(res.status).toBe(200);
    await until(() => c.closes.includes(CLOSE.forbidden), 1_000);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(o.closes).toEqual([]);
  });

  it("SEC-14: a 5 MB frame and a message flood are refused; the server stays responsive", async () => {
    // A raw frame over maxPayload (1 MiB): ws closes it with 1009.
    const Raw = socketClass({ origin: ORIGIN, cookie: cookies[OWNER] });
    const raw = new Raw(inst.url);
    await new Promise((r) => (raw.onopen = r));
    const closed = new Promise<number>((r) => (raw.onclose = (e) => r(e.code)));
    raw.send(new Uint8Array(5 * 1024 * 1024));
    expect(await closed).toBe(1009);
    // The S1 check: a 2 MiB frame is refused too.
    const raw2 = new Raw(inst.url);
    await new Promise((r) => (raw2.onopen = r));
    const closed2 = new Promise<number>((r) => (raw2.onclose = (e) => r(e.code)));
    raw2.send(new Uint8Array(2 * 1024 * 1024));
    expect(await closed2).toBe(1009);

    // A flood of 100+ messages at once on an authenticated document: closed with 4429.
    const c = connect(inst, OWNER, docName(WS, "note", OWN_NOTE));
    await c.synced;
    const name = new TextEncoder().encode(docName(WS, "note", OWN_NOTE));
    const queryAwareness = new Uint8Array([name.length, ...name, 3]);
    const sock = (c.provider.configuration.websocketProvider as unknown as { webSocket: WebSocket }).webSocket;
    for (let i = 0; i < 150; i++) sock.send(queryAwareness);
    await until(() => c.closes.includes(CLOSE.rate));

    // Still serving: a new client syncs and stores.
    const d = connect(inst, MANAGER, docName(WS, "note", PROJ_NOTE));
    await d.synced;
    type(d.doc, "Still up");
    await until(async () => (await noteRow(PROJ_NOTE)).bodyText.includes("Still up"));
  });

  it("SEC-14: a document over 2 MiB is not stored and its editors are closed with 4413", async () => {
    const c = connect(inst, OWNER, docName(WS, "note", OWN_NOTE));
    await c.synced;
    // 2.2 MiB of text in 64 KiB steps (each message stays under 1 MiB).
    for (let i = 0; i < 36; i++) {
      type(c.doc, "x".repeat(64 * 1024));
      await wait(60);
    }
    await until(() => c.closes.includes(CLOSE.tooLarge), 10_000);
    const row = await noteRow(OWN_NOTE);
    expect((row.bodyYdoc?.length ?? 0) <= 2 * 1024 * 1024).toBe(true);
  });

  it("SEC-15: awareness is the server's {userId, name, color}; no email; none from read-only readers", async () => {
    await db().update(schema.notes).set({ sharedWithWorkspace: true }).where(eq(schema.notes.id, OWN_NOTE));
    const a = connect(inst, OWNER, docName(WS, "note", OWN_NOTE));
    const b = connect(inst, OWNER, docName(WS, "note", OWN_NOTE));
    const reader = connect(inst, MEMBER, docName(WS, "note", OWN_NOTE));
    await Promise.all([a.synced, b.synced, reader.synced]);
    a.provider.setAwarenessField("user", { name: "Impostor", email: "omar@example.com", userId: MEMBER });
    a.provider.setAwarenessField("cursor", { anchor: 1, head: 1 });
    reader.provider.setAwarenessField("user", { name: "Reader", email: "yusuf@example.com" });
    const seen = () => b.provider.awareness!.getStates().get(a.doc.clientID) as { user?: Record<string, unknown>; cursor?: unknown } | undefined;
    await until(() => seen()?.user?.name);
    expect(seen()).toEqual({ user: { userId: OWNER, name: "Omar", color: expect.stringMatching(/^#[0-9A-F]{6}$/), light: expect.stringMatching(/^#[0-9A-F]{6}$/) }, cursor: { anchor: 1, head: 1 } });
    await wait(200);
    const all = JSON.stringify([...b.provider.awareness!.getStates().values()]);
    expect(all).not.toMatch(/@|Impostor|Reader/);
    expect(b.provider.awareness!.getStates().has(reader.doc.clientID)).toBe(false);
  });

  /** A composer's text as note.create's body (a base64 Y update). */
  const bodyOf = (text: string) => {
    const d = new Y.Doc();
    if (text) type(d, text);
    return Buffer.from(Y.encodeStateAsUpdate(d)).toString("base64");
  };
  const CAMPAIGN = "g7t2k9cm5w";
  const noteBase = { title: "", color: "#FFFFFF", pinned: false };

  it("SEC-11 (notes): a project note's document follows project access; a created note opens with its text", async () => {
    expect((await call(OWNER, "note.create", { ...noteBase, id: "zzcampnote", kind: "project", projectId: CAMPAIGN, body: bodyOf("Campaign secret") })).status).toBe(200);
    // The guest can't open Campaign: refused. The member can.
    const refused = connect(inst, GUEST, docName(WS, "note", "zzcampnote"));
    await until(() => refused.denied.length > 0);
    const member = connect(inst, MEMBER, docName(WS, "note", "zzcampnote"));
    await member.synced;
    expect(member.scope).toBe("read-write");
    expect(bodyText(member.doc)).toContain("Campaign secret");
    // Website's notes: the guest edits them (O9 is about personal notes only).
    const guest = connect(inst, GUEST, docName(WS, "note", PROJ_NOTE));
    await guest.synced;
    expect(guest.scope).toBe("read-write");
  });

  it("SEC-13 (notes): deleting a note closes every socket on it in under a second", async () => {
    const a = connect(inst, MANAGER, docName(WS, "note", PROJ_NOTE));
    const b = connect(inst, GUEST, docName(WS, "note", PROJ_NOTE));
    await Promise.all([a.synced, b.synced]);
    const started = Date.now();
    expect((await call(MANAGER, "note.delete", { id: PROJ_NOTE })).status).toBe(200);
    await until(() => a.closes.includes(CLOSE.forbidden) && b.closes.includes(CLOSE.forbidden), 1_000);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect((await noteRow(PROJ_NOTE)).deletedAt).not.toBeNull();
  });

  it("close-empty (§7.2): deleted only when title and text are empty and nobody else has it open", async () => {
    expect((await call(OWNER, "note.create", { ...noteBase, id: "zzemptynot", kind: "personal", projectId: "", body: bodyOf("Gone soon") })).status).toBe(200);
    const mine = connect(inst, OWNER, docName(WS, "note", "zzemptynot"));
    const other = connect(inst, OWNER, docName(WS, "note", "zzemptynot")); // another tab
    await Promise.all([mine.synced, other.synced]);
    // Empty it.
    const frag = mine.doc.getXmlFragment(DOC_FIELD);
    mine.doc.transact(() => frag.delete(0, frag.length));
    await until(() => bodyText(other.doc) === "");
    // This tab closes; the other tab still has it open: it stays.
    mine.provider.destroy();
    const kept = await call(OWNER, "note.closeEmpty", { id: "zzemptynot" });
    expect(kept.status).toBe(200);
    expect(kept.body.result?.deleted).toBe(false);
    expect(await noteRow("zzemptynot")).toBeDefined();
    // With a title it never goes, even alone.
    expect((await call(OWNER, "note.update", { id: "zzemptynot", patch: { title: "Keep" } })).status).toBe(200);
    other.provider.destroy();
    const titled = await call(OWNER, "note.closeEmpty", { id: "zzemptynot" });
    expect(titled.body.result?.deleted).toBe(false);
    // An image put in earlier and since removed from the text: its file row is still live.
    await db().insert(schema.files).values({ id: "zzemptyfil", workspaceId: WS, key: `ws/${WS}/zzemptyfil`, name: "a.png", size: 1, mime: "image/png", ownerType: "note", ownerId: "zzemptynot", inline: true });
    // Empty title, nobody connected (the last socket's close is waited for): deleted outright.
    expect((await call(OWNER, "note.update", { id: "zzemptynot", patch: { title: "" } })).status).toBe(200);
    const gone = await call(OWNER, "note.closeEmpty", { id: "zzemptynot" });
    expect(gone.body.result?.deleted).toBe(true);
    expect(await noteRow("zzemptynot")).toBeUndefined();
    // Its files go with it: marked deleted with no batch, so trash-purge removes the bucket objects.
    const [file] = await db().select().from(schema.files).where(eq(schema.files.id, "zzemptyfil"));
    expect(file.deletedAt).not.toBeNull();
    expect(file.deletedBatch).toBeNull();
    // Someone else's note: refused as missing (its id isn't confirmed).
    expect((await call(MEMBER, "note.closeEmpty", { id: OWN_NOTE })).status).toBe(404);
  });

  it("S3: shutdown (SIGTERM) stores every loaded document before closing, so nothing is lost", async () => {
    const slow = await start({ debounce: 30_000, maxDebounce: 60_000 });
    try {
      const c = connect(slow, OWNER, docName(WS, "note", OWN_NOTE));
      await c.synced;
      for (let i = 0; i < 20; i++) type(c.doc, `line ${i}`);
      await until(() => !c.provider.hasUnsyncedChanges);
      expect((await noteRow(OWN_NOTE)).bodyYdoc).toBeNull(); // nothing stored yet
      await slow.collab.shutdown();
      await until(() => c.closes.includes(CLOSE.restart));
      const row = await noteRow(OWN_NOTE);
      expect(row.bodyText).toBe(bodyText(c.doc));
      for (let i = 0; i < 20; i++) expect(row.bodyText).toContain(`line ${i}`);
    } finally {
      for (const c of clients.splice(0)) c.provider.destroy();
      slow.http.closeAllConnections();
      await new Promise((r) => slow.http.close(r));
    }
  });

  it("S3: two instances on one database both persist (deploy overlap)", async () => {
    const other = await start();
    try {
      const a = connect(inst, MEMBER, docName(WS, "note", PROJ_NOTE));
      const b = connect(other, MANAGER, docName(WS, "note", PROJ_NOTE));
      await Promise.all([a.synced, b.synced]);
      type(a.doc, "From instance one");
      type(b.doc, "From instance two");
      await until(async () => {
        const t = (await noteRow(PROJ_NOTE)).bodyText;
        return t.includes("From instance one") && t.includes("From instance two");
      });
      // Each instance's clients receive the other's edits once it has merged the stored state.
      type(a.doc, "Later");
      await until(() => bodyText(a.doc).includes("From instance two"));
      await until(async () => (await noteRow(PROJ_NOTE)).bodyText.includes("Later"));
    } finally {
      for (const c of clients.splice(0)) c.provider.destroy();
      await stop(other);
    }
  });
});

