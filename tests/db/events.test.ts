// SEC-16 (security.md §6.5): events are {type,id,op,tab} only and reach only
// people who can read the item now or could before. A real HTTP server runs
// the /api/events handler; the owner and the guest hold streams while the
// owner's mutations go through the real route and the real bus.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { makeSignature } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";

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
const { busIdle, endAllStreams, handleEvents, publishToBus } = await import("@/server/sse");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
// Seed: Noor Studio (s3n7c1vk8p) holds Website (r4x8b3nf6a, shared with the
// guest), Online Store and Campaign (g7t2k9cm5w); Internal (d6w9m2qj4t)
// holds Operations and Hiring (10r4763hh0). The guest sees Website only.
const NOOR = "s3n7c1vk8p";
const INTERNAL = "d6w9m2qj4t";
const WEBSITE = "r4x8b3nf6a";
const CAMPAIGN = "g7t2k9cm5w";
const HIRING = "10r4763hh0";
const OWNER = "demo-omar";
const GUEST = "demo-ibrahim";

const cookies: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}

async function call(name: string, body: unknown, tab = "ownr") {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[OWNER], "x-tab-id": tab },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ ws: SLUG, name }) },
  );
  expect(res.status, name).toBe(200);
  await busIdle();
}

let server: Server;
let base = "";

/** A stream as `who`: every raw byte it receives, and its parsed events. */
async function open(who: string) {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/events?ws=${SLUG}`, { headers: { cookie: cookies[who] }, signal: ac.signal });
  expect(res.status).toBe(200);
  const stream = { raw: "", ac, res, ended: false, events: [] as Record<string, unknown>[] };
  void (async () => {
    const decoder = new TextDecoder();
    try {
      const reader = res.body!.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        stream.raw += decoder.decode(r.value);
        stream.events = [...stream.raw.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]));
      }
    } catch {
      // aborted
    }
    stream.ended = true;
  })();
  return stream;
}
type Stream = Awaited<ReturnType<typeof open>>;
/** Everything queued before this has been written to the guest's stream once it arrives. */
async function sentinel(s: Stream, n: number) {
  publishToBus(SEED_WORKSPACE_ID, [{ event: { type: "timer", id: `sentinel${n}`, op: "upd" }, to: { userId: GUEST } }], null);
  await until(s, (e) => e.id === `sentinel${n}`);
  s.events = s.events.filter((e) => e.id !== `sentinel${n}`);
}
async function until(s: Stream, pred: (e: Record<string, unknown>) => boolean) {
  for (let i = 0; i < 200 && !s.events.some(pred); i++) await new Promise((r) => setTimeout(r, 10));
  expect(s.events.some(pred), JSON.stringify(s.events)).toBe(true);
}

describe.skipIf(!hasDb)("SEC-16: /api/events", () => {
  beforeAll(async () => {
    setPublisher(publishToBus);
    server = createServer((req, res) => void handleEvents(req, res));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  beforeEach(async () => {
    endAllStreams();
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(getDb(), SEED_WORKSPACE_ID);
    await insertRows(getDb(), seedToRows(seed).rows);
    for (const uid of [OWNER, GUEST]) cookies[uid] = await cookieFor(uid);
  });
  afterAll(async () => {
    endAllStreams();
    setPublisher(undefined);
    await new Promise((r) => server.close(r));
    await closePool();
  });

  it("refuses without a session (401), outside the workspace (403) and with a foreign Origin (403)", async () => {
    expect((await fetch(`${base}/api/events?ws=${SLUG}`)).status).toBe(401);
    expect((await fetch(`${base}/api/events?ws=nope-nope`, { headers: { cookie: cookies[GUEST] } })).status).toBe(403);
    expect((await fetch(`${base}/api/events?ws=${SLUG}`, { headers: { cookie: cookies[GUEST], origin: "https://evil.test" } })).status).toBe(403);
    const ok = await open(GUEST);
    expect(ok.res.headers.get("content-type")).toBe("text/event-stream");
    expect(ok.res.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(ok.res.headers.get("x-accel-buffering")).toBe("no");
    ok.ac.abort();
  });

  it("a guest gets no event for an unshared project, then gets them once it's shared", async () => {
    const guest = await open(GUEST);
    const owner = await open(OWNER);
    // Things the guest can't read: Campaign, Hiring, Internal, a new project and space.
    await call("project.rename", { id: CAMPAIGN, name: "Campaign 2" });
    await call("project.rename", { id: HIRING, name: "Hiring 2" });
    await call("space.rename", { id: INTERNAL, name: "Internal 2" });
    await call("project.create", { id: "zzsecret01", spaceId: NOOR, folderId: null, name: "Secret" });
    await call("space.create", { id: "zzsecret02", name: "Secret space" });
    await call("project.move", { id: HIRING, spaceId: NOOR, folderId: null });
    await call("project.delete", { id: "zzsecret01" });
    // A sentinel the guest can read: everything before it has been delivered.
    await call("project.rename", { id: WEBSITE, name: "Website 2" });
    await until(guest, (e) => e.id === WEBSITE);
    await until(owner, (e) => e.id === WEBSITE);
    expect(owner.events.length).toBeGreaterThan(5);
    for (const id of [CAMPAIGN, HIRING, INTERNAL, "zzsecret01", "zzsecret02"]) expect(guest.raw, `leaked ${id}`).not.toContain(id);
    // Ids only: exactly these keys, and our own tab echoed for the caller to skip.
    for (const e of [...guest.events, ...owner.events]) expect(Object.keys(e).sort()).toEqual(["id", "op", "tab", "type"]);
    expect(guest.events).toEqual([{ type: "project", id: WEBSITE, op: "upd", tab: "ownr" }]);

    // Shared: the guest is told to re-read, then sees Campaign's changes.
    await call("access.set", { placeType: "project", placeId: CAMPAIGN, guests: [GUEST], removed: [] });
    await until(guest, (e) => e.type === "access" && e.id === CAMPAIGN);
    await call("project.rename", { id: CAMPAIGN, name: "Campaign 3" });
    await until(guest, (e) => e.type === "project" && e.id === CAMPAIGN && e.op === "upd");

    // Could read before: an unshare and a delete still reach the guest, once.
    await call("access.set", { placeType: "project", placeId: CAMPAIGN, guests: [], removed: [] });
    await until(guest, (e) => e.type === "access" && e.id === CAMPAIGN && guest.events.filter((x) => x.type === "access").length === 2);
    await call("project.delete", { id: WEBSITE });
    await until(guest, (e) => e.id === WEBSITE && e.op === "del");
    // Unshared, and Website gone: nothing more reaches the guest, not even Noor.
    const seen = guest.events.length;
    await call("project.rename", { id: CAMPAIGN, name: "Campaign 4" });
    await call("space.rename", { id: NOOR, name: "Noor 2" });
    await call("favorite.add", { targetType: "project", targetId: CAMPAIGN });
    await sentinel(guest, 1);
    expect(guest.events.slice(seen)).toEqual([]);
    guest.ac.abort();
    owner.ac.abort();
  });

  it("task events reach only people who can open the task's project (now or before a move)", async () => {
    const guest = await open(GUEST);
    const owner = await open(OWNER);
    const CAMPAIGN_TASK = "w6e3q9kd1z";
    const WEBSITE_TASK = "k3m9x2qa7d";
    // In Campaign (hidden from the guest): create, edit, complete, delete.
    const base = { parent: "", status: "todo", priority: "Normal", assignee: OWNER, pm: OWNER, dept: "", due: "", start: "", startTime: "", time: "", estimate: {}, repeat: null, descHtml: "", links: [] };
    await call("task.create", { ...base, id: "zzhidden01", projectId: CAMPAIGN, name: "Hidden" });
    await call("task.update", { id: CAMPAIGN_TASK, patch: { status: "done" } });
    await call("task.delete", { id: "zzhidden01" });
    // Moving a guest-visible task into Campaign reaches the guest once (they could read it before) ...
    await call("task.move", { id: WEBSITE_TASK, projectId: CAMPAIGN });
    await until(guest, (e) => e.type === "task" && e.id === WEBSITE_TASK);
    // ... and later edits there don't.
    await call("task.update", { id: WEBSITE_TASK, patch: { name: "Now hidden" } });
    await sentinel(guest, 2);
    for (const id of ["zzhidden01", CAMPAIGN_TASK]) expect(guest.raw, `leaked ${id}`).not.toContain(id);
    expect(guest.events.filter((e) => e.id === WEBSITE_TASK)).toEqual([{ type: "task", id: WEBSITE_TASK, op: "upd", tab: "ownr" }]);
    await until(owner, (e) => e.id === "zzhidden01" && e.op === "del");
    for (const e of [...guest.events, ...owner.events]) expect(Object.keys(e).sort()).toEqual(["id", "op", "tab", "type"]);
    guest.ac.abort();
    owner.ac.abort();
  });

  it("note events reach only people who can read the note: a guest never hears of one they can't", async () => {
    const guest = await open(GUEST);
    const owner = await open(OWNER);
    const empty = Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())).toString("base64");
    const note = { title: "Secret note", color: "#FFFFFF", pinned: false, body: empty };
    // Not the guest's to read: the owner's personal notes, a note in Campaign.
    await call("note.create", { ...note, id: "zzpersnote", kind: "personal", projectId: "" });
    await call("note.update", { id: "xdj0paku4t", patch: { title: "Renamed" } });
    await call("note.create", { ...note, id: "zzcampnote", kind: "project", projectId: CAMPAIGN });
    await call("note.update", { id: "zzcampnote", patch: { pinned: true } });
    await call("note.delete", { id: "zzcampnote" });
    await call("note.delete", { id: "zzpersnote" });
    // Website's project notes: the guest hears of them.
    await call("note.update", { id: "n4w8k2pt6c", patch: { pinned: false } });
    await until(guest, (e) => e.id === "n4w8k2pt6c");
    for (const id of ["zzpersnote", "xdj0paku4t", "zzcampnote"]) expect(guest.raw, `leaked ${id}`).not.toContain(id);
    await until(owner, (e) => e.id === "zzcampnote" && e.op === "del");
    // Shared by link (O9: guests may read it): its changes reach everyone, until it is unshared.
    await call("note.share", { id: "xdj0paku4t", shared: true });
    await until(guest, (e) => e.id === "xdj0paku4t");
    await call("note.share", { id: "xdj0paku4t", shared: false });
    await until(guest, (e) => e.id === "xdj0paku4t" && guest.events.filter((x) => x.id === "xdj0paku4t").length === 2);
    const seen = guest.events.length;
    await call("note.update", { id: "xdj0paku4t", patch: { title: "Private again" } });
    await sentinel(guest, 3);
    expect(guest.events.slice(seen)).toEqual([]);
    for (const e of [...guest.events, ...owner.events]) expect(Object.keys(e).sort()).toEqual(["id", "op", "tab", "type"]);
    guest.ac.abort();
    owner.ac.abort();
  });

  it("a removed member's stream ends at the next re-scope", async () => {
    const guest = await open(GUEST);
    await getDb().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, GUEST));
    await call("project.rename", { id: CAMPAIGN, name: "Campaign 5" });
    for (let i = 0; i < 200 && !guest.ended; i++) await new Promise((r) => setTimeout(r, 10));
    expect(guest.ended).toBe(true);
    // And it can't come back.
    expect((await fetch(`${base}/api/events?ws=${SLUG}`, { headers: { cookie: cookies[GUEST] } })).status).toBe(403);
  });
});
