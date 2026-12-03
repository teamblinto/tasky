// Phase 13 against real Postgres and the parity seed: Trash and Undo
// (server/trash.ts) through the real mutation route and GET
// /api/w/:ws/trash.
// - SEC-1 for the trash rows of security.md §5, every persona: the list,
//   Restore, Delete forever and "Delete all" (O5: the prototype's rule,
//   re-filtered by policy, F9); a personal note's entry is its owner's only (F7)
// - Undo of each batched delete (task with subtasks, subtask, note, comment,
//   attachment), each item checked again; nobody else's batch
// - SEC-22: Delete forever and "Delete all" write an audit row
// - SEC-13: trashing closes a document's sockets; restoring lets them in again
// The seed has one entry: "Archived draft brief", a Website task the owner deleted.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import type { RestoreResult, TrashEntry } from "@/lib/trash";
import type { Routed } from "@/server/events";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

const ORIGIN = "https://tasky.test";
Object.assign(process.env, {
  BETTER_AUTH_URL: ORIGIN,
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

const { getAuth } = await import("@/server/auth");
const { setPublisher } = await import("@/server/events");
const { createCollab, CLOSE } = await import("@/server/collab/server");
const { docName } = await import("@/lib/docNames");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const trashRoute = await import("@/app/api/w/[ws]/trash/route");

const SLUG = "noor-studio";
const WS = SEED_WORKSPACE_ID;
const WEBSITE = "r4x8b3nf6a"; // shared with the guest
const CAMPAIGN = "g7t2k9cm5w"; // not shared with the guest
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const PEOPLE = [OWNER, MANAGER, MEMBER, GUEST] as const;
const SEED_ENTRY = "demo-trash-1";
const SEED_TASK = "e5k2z8hq7m";
/** Website Development: three subtasks and a description. */
const DEV = "p8w4n1zr6t";
/** The member's personal note "Launch checklist". */
const MEMBER_NOTE = "uj6uxz8rct";
/** Website's project note "Launch plan", by the manager. */
const PROJ_NOTE = "n4w8k2pt6c";

const db = () => getDb();
const cookies: Record<string, string> = {};
async function signIn(userId: string) {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  cookies[userId] = `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
type Body = { result?: Record<string, unknown> & Partial<RestoreResult> & { batch?: string; removed?: string[] }; error?: string };
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name }),
  );
  return { status: res.status, body: (await res.json()) as Body };
}
async function list(who: string): Promise<TrashEntry[]> {
  const res = await trashRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/trash`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
  expect(res.status).toBe(200);
  return ((await res.json()) as { entries: TrashEntry[] }).entries;
}
const ids = async (who: string) => (await list(who)).map((e) => e.id).sort();
const taskRow = async (id: string) => (await db().select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0];
const noteRow = async (id: string) => (await db().select().from(schema.notes).where(eq(schema.notes.id, id)))[0];
const trashOf = async (rootId: string) => (await db().select().from(schema.trash).where(eq(schema.trash.rootId, rootId)))[0];

let n = 0;
const nid = (prefix = "zt") => `${prefix}${(n++).toString(36).padStart(10 - prefix.length, "0")}`;
/** A Website task (or a subtask of `parent`) made straight in the table. */
async function task(name: string, parent: string | null = null, projectId = WEBSITE): Promise<string> {
  const id = nid();
  await db().insert(schema.tasks).values({ id, workspaceId: WS, projectId, parentId: parent, name, status: "todo", priority: "Normal" });
  return id;
}

describe.skipIf(!hasDb)("Phase 13: Trash and Undo (SEC-1 trash rows, SEC-22)", () => {
  const events: Routed[] = [];
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of PEOPLE) await signIn(uid);
    events.length = 0;
  });
  // The pool closes after the SEC-13 block below.
  afterAll(() => setPublisher(undefined));

  it("the list: owners and managers see every task entry; members and guests only their own deletions", async () => {
    expect(await ids(OWNER)).toEqual([SEED_ENTRY]);
    expect(await ids(MANAGER)).toEqual([SEED_ENTRY]);
    expect(await ids(MEMBER)).toEqual([]);
    expect(await ids(GUEST)).toEqual([]);
    const byMember = await task("Member's task");
    const byGuest = await task("Guest's task");
    expect((await call(MEMBER, "task.delete", { id: byMember })).status).toBe(200);
    expect((await call(GUEST, "task.delete", { id: byGuest })).status).toBe(200);
    const m = (await trashOf(byMember)).id;
    const g = (await trashOf(byGuest)).id;
    expect(await ids(OWNER)).toEqual([SEED_ENTRY, m, g].sort());
    expect(await ids(MANAGER)).toEqual([SEED_ENTRY, m, g].sort());
    expect(await ids(MEMBER)).toEqual([m]);
    expect(await ids(GUEST)).toEqual([g]);
    const [entry] = await list(MEMBER);
    expect(entry).toMatchObject({ type: "task", name: "Member's task", projectId: WEBSITE, deletedBy: MEMBER, orphaned: false });
    // The trash event goes to the deleter only (security.md §6.5).
    expect(events.filter((e) => e.event.type === "trash").map((e) => e.to)).toEqual([{ userId: MEMBER }, { userId: GUEST }]);
  });

  it("a personal note's entry is its owner's only: not listed, restored or deleted by anyone else (F7)", async () => {
    expect((await call(MEMBER, "note.delete", { id: MEMBER_NOTE })).status).toBe(200);
    const e = (await trashOf(MEMBER_NOTE)).id;
    expect(await ids(MEMBER)).toEqual([e]);
    for (const who of [OWNER, MANAGER, GUEST]) {
      expect(await ids(who), who).not.toContain(e);
      expect((await call(who, "trash.restore", { id: e })).status, who).toBe(404);
      expect((await call(who, "trash.delete", { id: e })).status, who).toBe(404);
    }
    // "Delete all" with it in the list: the owner's own entries go, the note stays.
    const all = await call(OWNER, "trash.deleteAll", { ids: [SEED_ENTRY, e] });
    expect(all.status).toBe(200);
    expect(all.body.result?.removed).toEqual([SEED_ENTRY]);
    expect(await trashOf(MEMBER_NOTE)).toBeDefined();
    // Its owner restores it: back on top of their notes.
    const back = await call(MEMBER, "trash.restore", { id: e });
    expect(back.status).toBe(200);
    expect(back.body.result?.notes?.map((x) => x.id)).toEqual([MEMBER_NOTE]);
    expect((await noteRow(MEMBER_NOTE)).deletedAt).toBeNull();
    expect(await trashOf(MEMBER_NOTE)).toBeUndefined();
  });

  it("Restore: the owner any; a member or guest only their own; the task and its subtasks come back", async () => {
    expect((await call(MEMBER, "trash.restore", { id: SEED_ENTRY })).status).toBe(404);
    expect((await call(GUEST, "trash.restore", { id: SEED_ENTRY })).status).toBe(404);
    const r = await call(MANAGER, "trash.restore", { id: SEED_ENTRY });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.result?.tasks ?? {})).toEqual([SEED_TASK]);
    expect(await taskRow(SEED_TASK)).toMatchObject({ deletedAt: null, deletedBatch: null, trashId: null });
    expect(await ids(OWNER)).toEqual([]);
    // A guest restores their own deletion, subtasks included.
    const parent = await task("Guest parent");
    const child = await task("Guest child", parent);
    expect((await call(GUEST, "task.delete", { id: parent })).status).toBe(200);
    const g = (await trashOf(parent)).id;
    const back = await call(GUEST, "trash.restore", { id: g });
    expect(back.status).toBe(200);
    expect(Object.keys(back.body.result?.tasks ?? {}).sort()).toEqual([parent, child].sort());
    expect(events.filter((e) => e.event.type === "task" && e.event.op === "new").map((e) => e.event.id).sort()).toContain(child);
  });

  it("Priority List entries and favourites come back only when the deleter restores", async () => {
    const t = await task("Prioritised");
    const mine = and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER));
    await db().update(schema.memberships).set({ priorityOrder: [t] }).where(mine);
    await db().insert(schema.favorites).values({ workspaceId: WS, userId: MEMBER, targetType: "task", targetId: t });
    expect((await call(MEMBER, "task.delete", { id: t })).status).toBe(200);
    const e = (await trashOf(t)).id;
    // Restored by the owner: the member's list stays as it is.
    expect((await call(OWNER, "trash.restore", { id: e })).status).toBe(200);
    expect((await db().select().from(schema.memberships).where(mine))[0].priorityOrder).toEqual([]);
    expect(await db().select().from(schema.favorites).where(and(eq(schema.favorites.userId, MEMBER), eq(schema.favorites.targetId, t)))).toHaveLength(0);
    // Deleted and restored by the member: both come back.
    await db().update(schema.memberships).set({ priorityOrder: [t] }).where(mine);
    await db().insert(schema.favorites).values({ workspaceId: WS, userId: MEMBER, targetType: "task", targetId: t });
    expect((await call(MEMBER, "task.delete", { id: t })).status).toBe(200);
    expect((await db().select().from(schema.memberships).where(mine))[0].priorityOrder).toEqual([]);
    const r = await call(MEMBER, "trash.restore", { id: (await trashOf(t)).id });
    expect(r.status).toBe(200);
    expect(r.body.result?.priorityOrder).toEqual([t]);
    expect(await db().select().from(schema.favorites).where(and(eq(schema.favorites.userId, MEMBER), eq(schema.favorites.targetId, t)))).toHaveLength(1);
  });

  it("an entry whose project was deleted can't be restored (409), only deleted", async () => {
    const t = await task("In Campaign", null, CAMPAIGN);
    expect((await call(MANAGER, "task.delete", { id: t })).status).toBe(200);
    expect((await call(OWNER, "project.delete", { id: CAMPAIGN })).status).toBe(200);
    const e = (await trashOf(t)).id;
    const entry = (await list(MANAGER)).find((x) => x.id === e);
    expect(entry?.orphaned).toBe(true);
    expect((await call(MANAGER, "trash.restore", { id: e })).status).toBe(409);
    expect((await call(MANAGER, "trash.delete", { id: e })).status).toBe(200);
  });

  it("entries older than 30 days aren't listed", async () => {
    await db().update(schema.trash).set({ deletedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(schema.trash.id, SEED_ENTRY));
    expect(await ids(OWNER)).toEqual([]);
  });

  it("Delete forever: gone for good with its subtasks and comments, files marked deleted, audited (SEC-22)", async () => {
    const parent = await task("Doomed");
    const child = await task("Doomed child", parent);
    const cid = nid("zc");
    expect((await call(MEMBER, "comment.create", { id: cid, taskId: parent, html: "<p>bye</p>" })).status).toBe(200);
    const fid = nid("zf");
    await db().insert(schema.files).values({ id: fid, workspaceId: WS, key: `ws/${WS}/${fid}`, name: "a.txt", size: 1, mime: "text/plain", uploadedBy: MEMBER, ownerType: "task", ownerId: parent });
    expect((await call(MEMBER, "task.delete", { id: parent })).status).toBe(200);
    const e = (await trashOf(parent)).id;
    // Not the guest's to delete; the member's own.
    expect((await call(GUEST, "trash.delete", { id: e })).status).toBe(404);
    expect((await call(MEMBER, "trash.delete", { id: e })).status).toBe(200);
    expect(await taskRow(parent)).toBeUndefined();
    expect(await taskRow(child)).toBeUndefined();
    expect(await db().select().from(schema.comments).where(eq(schema.comments.id, cid))).toEqual([]);
    expect((await db().select().from(schema.files).where(eq(schema.files.id, fid)))[0].deletedAt).not.toBeNull();
    const [row] = await db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.action, "trash.purge")));
    expect(row).toMatchObject({ actorId: MEMBER, targetType: "trash" });
    expect((row.details as { entries: { id: string }[] }).entries.map((x) => x.id)).toEqual([e]);
  });

  it('"Delete all": only entries the caller may manage; 403 when none; audited (O5, F9, SEC-22)', async () => {
    const byGuest = await task("Guest's");
    expect((await call(GUEST, "task.delete", { id: byGuest })).status).toBe(200);
    const g = (await trashOf(byGuest)).id;
    // The member manages neither entry.
    expect((await call(MEMBER, "trash.deleteAll", { ids: [SEED_ENTRY, g] })).status).toBe(403);
    // The guest: their own only, whatever they send.
    const mine = await call(GUEST, "trash.deleteAll", { ids: [SEED_ENTRY, g] });
    expect(mine.status).toBe(200);
    expect(mine.body.result?.removed).toEqual([g]);
    expect(await ids(OWNER)).toEqual([SEED_ENTRY]);
    // The manager: everything they see.
    expect((await call(MANAGER, "trash.deleteAll", { ids: [SEED_ENTRY] })).status).toBe(200);
    expect(await ids(OWNER)).toEqual([]);
    const audits = await db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.action, "trash.deleteAll")));
    expect(audits.map((a) => a.actorId).sort()).toEqual([GUEST, MANAGER].sort());
  });

  it("Undo brings back a deleted task with its subtasks, and only once", async () => {
    const del = await call(MEMBER, "task.delete", { id: DEV });
    expect(del.status).toBe(200);
    expect(del.body.result).toMatchObject({ subtask: false });
    const batchId = del.body.result!.batch!;
    const gone = (await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.deletedBatch, batchId))).map((t) => t.id);
    expect(gone.length).toBeGreaterThan(1);
    // Nobody else can undo it (it isn't their deletion).
    expect((await call(OWNER, "undo", { batchId })).status).toBe(404);
    const undo = await call(MEMBER, "undo", { batchId });
    expect(undo.status).toBe(200);
    expect(Object.keys(undo.body.result?.tasks ?? {}).sort()).toEqual(gone.sort());
    expect(await trashOf(DEV)).toBeUndefined();
    expect((await call(MEMBER, "undo", { batchId })).status).toBe(404);
  });

  it("Undo of a subtask, a note, a comment and an attachment", async () => {
    const sub = (await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.parentId, DEV)))[0].id;
    const s = await call(GUEST, "task.delete", { id: sub });
    expect(s.body.result).toMatchObject({ subtask: true });
    expect((await call(GUEST, "undo", { batchId: s.body.result!.batch })).status).toBe(200);
    expect((await taskRow(sub)).parentId).toBe(DEV);

    // The manager wrote "Launch plan".
    const note = await call(MANAGER, "note.delete", { id: PROJ_NOTE });
    expect(note.status).toBe(200);
    const nu = await call(MANAGER, "undo", { batchId: note.body.result!.batch });
    expect(nu.status).toBe(200);
    expect(nu.body.result?.notes?.map((x) => x.id)).toEqual([PROJ_NOTE]);

    const cid = nid("zc");
    expect((await call(GUEST, "comment.create", { id: cid, taskId: DEV, html: "<p>oops</p>" })).status).toBe(200);
    const cd = await call(GUEST, "comment.delete", { id: cid });
    const cb = cd.body.result!.batch!;
    // Someone who couldn't delete it can't put it back either: a member, not its author.
    expect((await call(MEMBER, "undo", { batchId: cb })).status).toBe(403);
    const cu = await call(GUEST, "undo", { batchId: cb });
    expect(cu.status).toBe(200);
    expect(cu.body.result?.details?.[0]?.detail?.comments.some((c) => c.id === cid)).toBe(true);

    const fid = nid("zf");
    await db().insert(schema.files).values({ id: fid, workspaceId: WS, key: `ws/${WS}/${fid}`, name: "a.txt", size: 1, mime: "text/plain", uploadedBy: GUEST, ownerType: "task", ownerId: DEV });
    const fr = await call(GUEST, "file.remove", { id: fid });
    expect(fr.status).toBe(200);
    const fu = await call(GUEST, "undo", { batchId: fr.body.result!.batch });
    expect(fu.status).toBe(200);
    expect(fu.body.result?.details?.[0]?.detail?.attachments.some((f) => f.id === fid)).toBe(true);
  });

  it("an empty note goes without a Trash entry and offers no undo", async () => {
    await db().update(schema.notes).set({ title: "", bodyHtml: "" }).where(eq(schema.notes.id, MEMBER_NOTE));
    const r = await call(MEMBER, "note.delete", { id: MEMBER_NOTE });
    expect(r.status).toBe(200);
    expect(r.body.result?.batch).toBeUndefined();
    expect(await trashOf(MEMBER_NOTE)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// SEC-13: trash closes a document's sockets; restore lets them in again.
// ---------------------------------------------------------------------------

const socketClass = (headers: Record<string, string>) =>
  class extends WebSocket {
    constructor(url: string | URL) {
      super(url, { headers } as unknown as string[]);
    }
  };
type Client = { provider: HocuspocusProvider; closes: number[]; denied: string[]; synced: Promise<void> };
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

describe.skipIf(!hasDb)("Phase 13: SEC-13 trash and restore", () => {
  let collab: Awaited<ReturnType<typeof createCollab>>;
  let http: Server;
  let url = "";
  const clients: Client[] = [];
  const connect = (who: string, name: string): Client => {
    let resolve!: () => void;
    const c: Client = { provider: null as unknown as HocuspocusProvider, closes: [], denied: [], synced: new Promise((r) => (resolve = r)) };
    c.provider = new HocuspocusProvider({
      url,
      name,
      document: new Y.Doc(),
      WebSocketPolyfill: socketClass({ origin: ORIGIN, cookie: cookies[who] }),
      onSynced: () => resolve(),
      onAuthenticationFailed: ({ reason }) => void c.denied.push(reason),
      onClose: ({ event }) => void c.closes.push(event.code),
    } as ConstructorParameters<typeof HocuspocusProvider>[0]);
    clients.push(c);
    return c;
  };

  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of PEOPLE) await signIn(uid);
    collab = await createCollab({ debounce: 50, maxDebounce: 300, origin: () => ORIGIN });
    http = createServer((_req, res) => res.writeHead(404).end());
    http.on("upgrade", (req, socket, head) => collab.handleUpgrade(req, socket, head));
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
    url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}/api/collab`;
  });
  afterEach(async () => {
    for (const c of clients.splice(0)) c.provider.destroy();
    await collab.shutdown();
    http.closeAllConnections();
    await new Promise((r) => http.close(r));
  });
  afterAll(() => closePool());

  it("a task's description: closed on trash in under a second, refused while trashed, open again after Undo", async () => {
    const name = docName(WS, "task", DEV);
    const a = connect(MEMBER, name);
    await a.synced;
    const del = await call(MEMBER, "task.delete", { id: DEV });
    await until(() => a.closes.includes(CLOSE.forbidden), 1_000);
    const refused = connect(MEMBER, name);
    await until(() => refused.denied.length > 0);
    expect((await call(MEMBER, "undo", { batchId: del.body.result!.batch })).status).toBe(200);
    const again = connect(MEMBER, name);
    await again.synced;
    expect(again.denied).toEqual([]);
  });

  it("a note: closed on trash, open again after Restore from Trash", async () => {
    const name = docName(WS, "note", PROJ_NOTE);
    const a = connect(GUEST, name);
    await a.synced;
    expect((await call(MANAGER, "note.delete", { id: PROJ_NOTE })).status).toBe(200);
    await until(() => a.closes.includes(CLOSE.forbidden), 1_000);
    const refused = connect(GUEST, name);
    await until(() => refused.denied.length > 0);
    expect((await call(MANAGER, "trash.restore", { id: (await trashOf(PROJ_NOTE)).id })).status).toBe(200);
    const again = connect(GUEST, name);
    await again.synced;
    expect(again.denied).toEqual([]);
  });

  it("Delete forever closes nothing new and lets nothing back in", async () => {
    expect((await call(MANAGER, "note.delete", { id: PROJ_NOTE })).status).toBe(200);
    expect((await call(MANAGER, "trash.delete", { id: (await trashOf(PROJ_NOTE)).id })).status).toBe(200);
    expect(await noteRow(PROJ_NOTE)).toBeUndefined();
    const c = connect(MANAGER, docName(WS, "note", PROJ_NOTE));
    await until(() => c.denied.length > 0);
  });
});
