// Phase 8 D against real Postgres and the parity seed: the note mutations
// (server/notes.ts) through the real mutation route, and the notes in the
// snapshot. SEC-1 for the note rows of security.md §5:
// - Project note: read, create, edit: anyone who can open the project
// - Project note: delete: owner, manager; members and guests their own
// - Personal note: CRUD: its owner only
// - Personal note: read via shared link: anyone in the workspace while shared (O9: guests too)
// and a guest's snapshot holds no note they can't read. SEC-16 for note
// events (a guest's stream) is tests/db/events.test.ts.
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import type { NoteView } from "@/lib/notes";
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
const { DOC_FIELD } = await import("@/server/collab/richdoc");
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const sharedRoute = await import("@/app/api/w/[ws]/notes/[id]/route");

const SLUG = "noor-studio";
const WS = SEED_WORKSPACE_ID;
const WEBSITE = "r4x8b3nf6a"; // shared with the guest
const CAMPAIGN = "g7t2k9cm5w"; // not shared with the guest
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const PEOPLE = [OWNER, MANAGER, MEMBER, GUEST] as const;
/** Each persona's two personal notes: "Launch checklist" (tagged Website) and "Ideas for our next sprint". */
const PERSONAL: Record<string, [string, string]> = {
  [OWNER]: ["xdj0paku4t", "ez0mjuvqxq"],
  [MANAGER]: ["5urxr7tq9f", "nw1to7v81c"],
  [MEMBER]: ["uj6uxz8rct", "2xmm040fd7"],
  [GUEST]: ["iqjp5t170x", "858wn43nz1"],
};
/** Website's project notes: "Launch plan" by the manager, "Brand guidelines" by Maryam. */
const LAUNCH_PLAN = "n4w8k2pt6c";
const BRAND = "v7d3m9qe1x";

const db = () => getDb();
const cookies: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
type Result = { notes: NoteView[]; removed: string[]; deleted?: boolean };
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name }),
  );
  return { status: res.status, body: (await res.json()) as { result?: Result; error?: string } };
}
async function snap(who: string, only?: string) {
  const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot${only ? `?only=${only}` : ""}`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
  expect(res.status).toBe(200);
  return (await res.json()) as { notes: Record<string, NoteView> };
}
async function readShared(who: string, id: string, owner: string) {
  const res = await sharedRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/notes/${id}?owner=${owner}`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG, id }));
  return { status: res.status, body: (await res.json()) as { note?: { title: string; html: string }; error?: string } };
}
const row = async (id: string) => (await db().select().from(schema.notes).where(eq(schema.notes.id, id)))[0];

/** A composer's text as a base64 Y update (ui/editor/compose.ts makes the same from HTML). */
function body(text: string): string {
  const doc = new Y.Doc();
  if (text) {
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
    doc.getXmlFragment(DOC_FIELD).insert(0, [p]);
  }
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
}

let n = 0;
const nid = () => `zn${(n++).toString(36).padStart(8, "0")}`;
const create = (who: string, extra: Record<string, unknown> = {}) =>
  call(who, "note.create", { id: nid(), kind: "personal", projectId: "", title: "A note", color: "#FFFFFF", pinned: false, body: body("Some text"), ...extra });

describe.skipIf(!hasDb)("Phase 8 D: notes (SEC-1 note rows)", () => {
  const events: Routed[] = [];
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of PEOPLE) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  });
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  it("the snapshot holds your own personal notes and the notes of projects you can open, nothing else", async () => {
    for (const who of PEOPLE) {
      const { notes } = await snap(who);
      const ids = Object.keys(notes).sort();
      expect(ids, who).toEqual([...PERSONAL[who], LAUNCH_PLAN, BRAND].sort());
      for (const other of PEOPLE) if (other !== who) for (const id of PERSONAL[other]) expect(notes[id], `${who} sees ${id}`).toBeUndefined();
    }
    // A project note in Campaign: everyone but the guest.
    expect((await create(OWNER, { id: "zncampaign", kind: "project", projectId: CAMPAIGN })).status).toBe(200);
    for (const who of [OWNER, MANAGER, MEMBER]) expect((await snap(who)).notes.zncampaign, who).toBeDefined();
    const guest = await snap(GUEST);
    expect(guest.notes.zncampaign).toBeUndefined();
    expect(JSON.stringify(guest)).not.toContain("zncampaign");
    // ?only=notes and the places refetch carry the same scope.
    expect(Object.keys((await snap(GUEST, "notes")).notes).sort()).toEqual(Object.keys(guest.notes).sort());
    expect(Object.keys((await snap(GUEST, "places")).notes).sort()).toEqual(Object.keys(guest.notes).sort());
    // Even shared, someone else's personal note is read by link, never listed.
    expect((await call(OWNER, "note.share", { id: PERSONAL[OWNER][0], shared: true })).status).toBe(200);
    expect((await snap(MEMBER)).notes[PERSONAL[OWNER][0]]).toBeUndefined();
  });

  it("a personal note's project tag shows only to someone who can open that project", async () => {
    const tagged = await create(GUEST, { projectId: WEBSITE });
    expect(tagged.status).toBe(200);
    expect(tagged.body.result!.notes[0].projectId).toBe(WEBSITE);
    // The guest can't tag a project they can't open (403, as for task.create).
    expect((await create(GUEST, { projectId: CAMPAIGN })).status).toBe(403);
    // A tag on a project the guest can't open (e.g. taken off it since): shown as none.
    await db().update(schema.notes).set({ projectId: CAMPAIGN }).where(eq(schema.notes.id, PERSONAL[GUEST][1]));
    const { notes } = await snap(GUEST);
    expect(notes[PERSONAL[GUEST][1]].projectId).toBeNull();
    expect(JSON.stringify(notes)).not.toContain(CAMPAIGN);
  });

  it("personal notes: create, edit, share, copy and delete are the owner's alone (404 for anyone else)", async () => {
    for (const who of PEOPLE) {
      const created = await create(who);
      expect(created.status, who).toBe(200);
      const id = created.body.result!.notes[0].id;
      expect((await row(id)).ownerId).toBe(who);
      for (const other of PEOPLE.filter((p) => p !== who)) {
        expect((await call(other, "note.update", { id, patch: { title: "Mine now" } })).status, `${other} edits ${who}'s`).toBe(404);
        expect((await call(other, "note.share", { id, shared: true })).status).toBe(404);
        expect((await call(other, "note.duplicate", { id, newId: nid() })).status).toBe(404);
        expect((await call(other, "note.delete", { id })).status).toBe(404);
      }
      expect((await call(who, "note.update", { id, patch: { title: "Edited", color: "#FAAFA8", pinned: true } })).status).toBe(200);
      expect((await call(who, "note.duplicate", { id, newId: nid() })).status).toBe(200);
      expect((await call(who, "note.delete", { id })).status).toBe(200);
      expect((await row(id)).deletedAt).not.toBeNull();
    }
    // An id that is taken, even by someone else's note: 409 (R3), nothing overwritten.
    const taken = await call(MEMBER, "note.create", { id: PERSONAL[OWNER][0], kind: "personal", projectId: "", title: "x", color: "#FFFFFF", pinned: false, body: body("x") });
    expect(taken.status).toBe(409);
  });

  it("project notes: anyone who can open the project reads, creates and edits; delete is the author's, an owner's or a manager's", async () => {
    // Website: all four.
    for (const who of PEOPLE) {
      expect((await create(who, { id: `znweb${who.slice(5, 9)}0`, kind: "project", projectId: WEBSITE })).status, who).toBe(200);
      expect((await call(who, "note.update", { id: LAUNCH_PLAN, patch: { title: `Launch plan (${who})` } })).status, who).toBe(200);
      expect((await call(who, "note.duplicate", { id: BRAND, newId: nid() })).status, who).toBe(200);
    }
    // Campaign: not the guest (create: 403 as for task.create; its notes: as missing).
    expect((await create(GUEST, { kind: "project", projectId: CAMPAIGN })).status).toBe(403);
    expect((await create(OWNER, { id: "zncampnote", kind: "project", projectId: CAMPAIGN })).status).toBe(200);
    expect((await call(GUEST, "note.update", { id: "zncampnote", patch: { title: "x" } })).status).toBe(404);
    expect((await call(GUEST, "note.delete", { id: "zncampnote" })).status).toBe(404);
    // Delete: Brand guidelines is Maryam's. A member and a guest are refused (403); a manager may.
    expect((await call(MEMBER, "note.delete", { id: BRAND })).status).toBe(403);
    expect((await call(GUEST, "note.delete", { id: BRAND })).status).toBe(403);
    expect((await call(MANAGER, "note.delete", { id: BRAND })).status).toBe(200);
    // Their own: a member and a guest may.
    expect((await call(MEMBER, "note.delete", { id: "znwebyusu0" })).status).toBe(200);
    expect((await call(GUEST, "note.delete", { id: "znwebibra0" })).status).toBe(200);
    // An owner deletes anyone's.
    expect((await call(OWNER, "note.delete", { id: LAUNCH_PLAN })).status).toBe(200);
    // A project note is never shared by link, nor tagged with another project.
    expect((await call(OWNER, "note.share", { id: "znwebomar0", shared: true })).status).toBe(400);
  });

  it("a manager taken off a project loses its notes", async () => {
    await db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId: WEBSITE, userId: MANAGER, kind: "revoke" });
    expect((await snap(MANAGER)).notes[LAUNCH_PLAN]).toBeUndefined();
    expect((await call(MANAGER, "note.update", { id: LAUNCH_PLAN, patch: { title: "x" } })).status).toBe(404);
    expect((await call(MANAGER, "note.delete", { id: LAUNCH_PLAN })).status).toBe(404);
  });

  it("shared link (O9): anyone in the workspace reads a shared note, guests too; unshared or deleted, nobody", async () => {
    const id = PERSONAL[OWNER][0];
    // Not shared yet.
    for (const who of [MANAGER, MEMBER, GUEST]) expect((await readShared(who, id, OWNER)).body).toEqual({ error: "unshared" });
    expect((await call(OWNER, "note.share", { id, shared: true })).status).toBe(200);
    for (const who of [MANAGER, MEMBER, GUEST]) {
      const r = await readShared(who, id, OWNER);
      expect(r.status, who).toBe(200);
      expect(r.body.note?.title).toBe("Launch checklist");
      expect(r.body.note?.html).toContain("Before we launch");
    }
    // The wrong owner, or no owner: missing.
    expect((await readShared(MEMBER, id, MANAGER)).body).toEqual({ error: "missing" });
    // A project note isn't readable by link (its project decides).
    expect((await readShared(GUEST, LAUNCH_PLAN, MANAGER)).body).toEqual({ error: "missing" });
    // Stop sharing.
    expect((await call(OWNER, "note.share", { id, shared: false })).status).toBe(200);
    expect((await readShared(GUEST, id, OWNER)).body).toEqual({ error: "unshared" });
    // Deleted.
    expect((await call(OWNER, "note.share", { id, shared: true })).status).toBe(200);
    expect((await call(OWNER, "note.delete", { id })).status).toBe(200);
    expect((await readShared(GUEST, id, OWNER)).body).toEqual({ error: "missing" });
  });

  it("create validates the composer's document: derived HTML, no empty note, size and shape", async () => {
    const ok = await create(OWNER, { title: "", body: body("Only text") });
    expect(ok.status).toBe(200);
    const note = ok.body.result!.notes[0];
    expect(note.html).toBe("<p>Only text</p>");
    expect((await row(note.id)).bodyYdoc).not.toBeNull();
    // The plain text as the collab server derives it (richdoc separates blocks).
    expect((await row(note.id)).bodyText?.trim()).toBe("Only text");
    // Nothing in it: refused (the composer closes without a note).
    expect((await create(OWNER, { title: "  ", body: body("") })).status).toBe(400);
    // Not a Y update.
    expect((await create(OWNER, { body: Buffer.from("not yjs at all").toString("base64") })).status).toBe(400);
    // Unknown fields and server-owned fields: refused (.strict()).
    expect((await create(OWNER, { ownerId: MEMBER })).status).toBe(400);
    // A colour outside the note palette (this one is the prototype's text colour).
    expect((await create(OWNER, { color: "#111827" })).status).toBe(400);
  });

  it("note.create's derived HTML is sanitised and drops images that aren't ours", async () => {
    const doc = new Y.Doc();
    const img = new Y.XmlElement("image");
    img.setAttribute("src", "https://evil.test/x.png");
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, "<script>alert(1)</script>");
    p.insert(0, [t]);
    doc.getXmlFragment(DOC_FIELD).insert(0, [p, img]);
    const res = await create(OWNER, { body: Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64") });
    expect(res.status).toBe(200);
    const html = res.body.result!.notes[0].html;
    expect(html).not.toContain("<script");
    expect(html).not.toContain("evil.test");
  });

  it("ordering: a new personal note goes on top; a copy goes right after its original", async () => {
    const a = (await create(OWNER)).body.result!.notes[0];
    const seedTop = Math.max(...Object.values((await snap(OWNER)).notes).filter((x) => x.kind === "personal").map((x) => x.position));
    expect(a.position).toBe(seedTop);
    const copy = await call(OWNER, "note.duplicate", { id: PERSONAL[OWNER][0], newId: "zncopy0001" });
    expect(copy.status).toBe(200);
    const all = Object.values((await snap(OWNER)).notes).filter((x) => x.kind === "personal").sort((x, y) => y.position - x.position);
    const at = all.findIndex((x) => x.id === PERSONAL[OWNER][0]);
    expect(all[at + 1].id).toBe("zncopy0001");
    expect(all[at + 1].title).toBe("Copy of Launch checklist");
    expect(all[at + 1].pinned).toBe(false);
    expect(all[at + 1].shared).toBe(false);
  });

  it("delete: to Trash when it has anything in it; events go to who can read it", async () => {
    expect((await call(OWNER, "note.delete", { id: PERSONAL[OWNER][1] })).status).toBe(200);
    const trash = await db().select().from(schema.trash).where(and(eq(schema.trash.workspaceId, WS), eq(schema.trash.type, "note")));
    expect(trash.some((t) => t.deletedBy === OWNER)).toBe(true);
    // A personal note's events reach only its owner (and the workspace while it is or was shared).
    expect(events.filter((e) => e.event.type === "note" && e.event.id === PERSONAL[OWNER][1]).map((e) => e.to)).toEqual([{ userId: OWNER }]);
    events.length = 0;
    expect((await call(OWNER, "note.share", { id: PERSONAL[OWNER][0], shared: true })).status).toBe(200);
    expect(events.filter((e) => e.event.type === "note").map((e) => e.to)).toEqual([{ userId: OWNER }, "workspace"]);
    events.length = 0;
    expect((await call(OWNER, "note.share", { id: PERSONAL[OWNER][0], shared: false })).status).toBe(200);
    // Stop sharing still tells the readers it had (now or before, §6.5).
    expect(events.filter((e) => e.event.type === "note").map((e) => e.to)).toEqual([{ userId: OWNER }, "workspace"]);
    events.length = 0;
    // A project note's: its project.
    expect((await call(MANAGER, "note.update", { id: LAUNCH_PLAN, patch: { pinned: false } })).status).toBe(200);
    expect(events.filter((e) => e.event.type === "note").map((e) => e.to)).toEqual([{ places: [{ type: "project", id: WEBSITE }] }]);
  });
});
