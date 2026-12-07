// Phase 6 B against real Postgres and the parity seed, through the real
// routes: comment mutations (SEC-5 authorship and delete rules, SEC-17
// sanitised HTML, SEC-18 mention notifications), the comment rows of the
// SEC-1 table (DB side), notify() for task changes, the detail read, the
// detail-only task writes, and the client's optimistic apply (risk 8).
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { formatDate } from "@/lib/dateFormat";
import { detailApply, type DetailResult, type TaskDetail } from "@/lib/taskDetail";
import type { Routed } from "@/server/events";
import type { Snapshot } from "@/server/snapshot";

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
const detailRoute = await import("@/app/api/w/[ws]/tasks/[id]/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const db = () => getDb();
const CAMPAIGN = "g7t2k9cm5w";
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const MARYAM = "demo-maryam";
const GUEST = "demo-ibrahim";
// Website (shared with the guest): DEV (assignee Omar, manager Amina) with
// comment-amina-1 and Omar's reply; ABOUT (assignee the guest) with the
// guest's comment-about-1. Campaign (not shared): TEMPLATES.
const DEV = "p8w4n1zr6t";
const ABOUT = "hhz630s6hz";
const TEMPLATES = "emf2k3pveu";
const PLAN = "k3m9x2qa7d";

async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
const cookies: Record<string, string> = {};
async function call(who: string, name: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name }),
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; result?: DetailResult; error?: string } };
}
async function detail(who: string, id: string) {
  const res = await detailRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/tasks/${id}`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG, id }));
  return { status: res.status, body: (await res.json()) as { detail?: TaskDetail; error?: string } };
}
const comment = async (id: string) => (await db().select().from(schema.comments).where(eq(schema.comments.id, id)))[0];
const inbox = async (uid: string) =>
  db()
    .select({ kind: schema.notifications.kind, taskId: schema.notifications.taskId, actorId: schema.notifications.actorId, parts: schema.notifications.parts, commentId: schema.notifications.commentId })
    .from(schema.notifications)
    .where(and(eq(schema.notifications.recipientId, uid), eq(schema.notifications.workspaceId, SEED_WORKSPACE_ID), eq(schema.notifications.pending, false)))
    .orderBy(schema.notifications.seq);
/** Notifications made by this test (the seed has its own). */
async function newNotes(uid: string, before: number) {
  return (await inbox(uid)).slice(before);
}

let n = 0;
const nid = () => `zc${(n++).toString(36).padStart(8, "0")}`;
const chip = (uid: string, name: string) => `<span data-mention-uid="${uid}" contenteditable="false" class="zt-mention">@${name}</span>`;

const VALID: Record<string, () => Record<string, unknown>> = {
  "comment.create": () => ({ id: nid(), taskId: DEV, html: "<p>Hi</p>" }),
  "comment.edit": () => ({ id: "comment-omar-1", html: "<p>Edited</p>" }),
  "comment.delete": () => ({ id: "comment-omar-1" }),
  "comment.like": () => ({ id: "comment-amina-1", liked: true }),
  "task.setText": () => ({ id: DEV, field: "blockNote", html: "<p>Desc</p>" }),
  "task.setLinks": () => ({ id: DEV, links: [] }),
  "task.setPmEstimate": () => ({ id: DEV, pmEstimate: "2h" }),
};

describe.skipIf(!hasDb)("Phase 6: comments, notify, task detail", () => {
  const events: Routed[] = [];

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), SEED_WORKSPACE_ID);
    await insertRows(db(), seedToRows(seed).rows);
    for (const uid of [OWNER, MANAGER, MEMBER, MARYAM, GUEST]) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  });
  afterAll(async () => {
    setPublisher(undefined);
    await closePool();
  });

  describe("validation (SEC-4)", () => {
    it.each(Object.keys(VALID))("%s rejects an unknown field and a missing one", async (name) => {
      expect((await call(OWNER, name, { ...VALID[name](), extra: 1 })).status).toBe(400);
      expect((await call(OWNER, name, {})).status).toBe(400);
    });
    it("never takes the author, a timestamp or a like for someone else from the client", async () => {
      for (const extra of [{ authorId: MEMBER }, { who: MEMBER }, { createdAt: 1 }, { editedAt: 1 }]) {
        expect((await call(OWNER, "comment.create", { ...VALID["comment.create"](), ...extra })).status).toBe(400);
      }
      expect((await call(OWNER, "comment.like", { id: "comment-amina-1", liked: true, userId: MEMBER })).status).toBe(400);
      expect((await call(OWNER, "comment.create", { id: "Not-An-Id", taskId: DEV, html: "<p>x</p>" })).status).toBe(400);
      expect((await call(OWNER, "comment.create", { id: nid(), taskId: DEV, html: "x".repeat(50_001) })).status).toBe(400);
    });
    it("an empty comment is refused; reusing an id is a 409 (R3)", async () => {
      expect((await call(OWNER, "comment.create", { id: nid(), taskId: DEV, html: "<p> </p>" })).status).toBe(400);
      const id = nid();
      expect((await call(OWNER, "comment.create", { id, taskId: DEV, html: "<p>One</p>" })).status).toBe(200);
      expect(await call(OWNER, "comment.create", { id, taskId: DEV, html: "<p>Two</p>" })).toMatchObject({ status: 409, body: { error: "id_conflict" } });
    });
  });

  describe("SEC-5: authorship and delete rules", () => {
    it("the server sets the author; Markdown and plain text become sanitised HTML", async () => {
      const id = nid();
      const res = await call(GUEST, "comment.create", { id, taskId: ABOUT, html: "Looks **good**" });
      expect(res.status).toBe(200);
      const row = await comment(id);
      expect(row).toMatchObject({ authorId: GUEST, taskId: ABOUT, workspaceId: SEED_WORKSPACE_ID, html: "<p>Looks <strong>good</strong></p>", text: "Looks good " });
      expect(res.body.result!.detail!.comments.at(-1)).toMatchObject({ id, author: GUEST, edited: false, likes: [] });
    });
    it("edit is the author's only, whatever the role", async () => {
      expect((await call(OWNER, "comment.edit", { id: "comment-amina-1", html: "<p>Owner edit</p>" })).status).toBe(403);
      expect((await call(MEMBER, "comment.edit", { id: "comment-amina-1", html: "<p>Member edit</p>" })).status).toBe(403);
      expect((await comment("comment-amina-1")).html).not.toContain("edit");
      expect((await call(MANAGER, "comment.edit", { id: "comment-amina-1", html: "<p>Mine</p>" })).status).toBe(200);
      const row = await comment("comment-amina-1");
      expect(row.html).toBe("<p>Mine</p>");
      expect(row.editedAt).not.toBeNull();
    });
    it("a comment whose author is gone is nobody's to edit; owners and managers may still delete it", async () => {
      await db().update(schema.comments).set({ authorId: null }).where(eq(schema.comments.id, "comment-omar-1"));
      expect((await call(OWNER, "comment.edit", { id: "comment-omar-1", html: "<p>x</p>" })).status).toBe(403);
      expect((await call(MEMBER, "comment.delete", { id: "comment-omar-1" })).status).toBe(403);
      expect((await call(MANAGER, "comment.delete", { id: "comment-omar-1" })).status).toBe(200);
    });
    it("delete: the author, or an owner or manager who can open the task; members and guests only their own", async () => {
      expect((await call(MEMBER, "comment.delete", { id: "comment-amina-1" })).status).toBe(403);
      expect((await call(GUEST, "comment.delete", { id: "comment-amina-1" })).status).toBe(403);
      expect((await call(GUEST, "comment.delete", { id: "comment-about-1" })).status).toBe(200);
      expect((await call(OWNER, "comment.delete", { id: "comment-amina-1" })).status).toBe(200);
      const row = await comment("comment-amina-1");
      expect(row.deletedAt).not.toBeNull();
      expect(row.deletedBatch).toBeTruthy();
      // Gone from the read, and a second delete is a 404.
      expect((await detail(OWNER, DEV)).body.detail!.comments.map((c) => c.id)).toEqual(["comment-omar-1"]);
      expect((await call(OWNER, "comment.delete", { id: "comment-amina-1" })).status).toBe(404);
    });
    it("a manager taken off the project can't delete (or see) its comments", async () => {
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: CAMPAIGN, userId: MANAGER, kind: "revoke" });
      expect((await call(MANAGER, "comment.delete", { id: "comment-templates-1" })).status).toBe(404);
      expect((await comment("comment-templates-1")).deletedAt).toBeNull();
    });
    it("likes are the caller's own: like and unlike, once each", async () => {
      expect((await call(MEMBER, "comment.like", { id: "comment-amina-1", liked: true })).status).toBe(200);
      expect((await call(MEMBER, "comment.like", { id: "comment-amina-1", liked: true })).status).toBe(200);
      expect((await call(OWNER, "comment.like", { id: "comment-amina-1", liked: true })).status).toBe(200);
      expect((await detail(OWNER, DEV)).body.detail!.comments[0].likes).toEqual([MEMBER, OWNER]);
      expect((await call(OWNER, "comment.like", { id: "comment-amina-1", liked: false })).status).toBe(200);
      expect((await detail(OWNER, DEV)).body.detail!.comments[0].likes).toEqual([MEMBER]);
    });
    it("a reply keeps replyTo only for a live comment on the same task", async () => {
      const a = nid();
      const b = nid();
      await call(OWNER, "comment.create", { id: a, taskId: DEV, html: "<p>Reply</p>", replyTo: "comment-amina-1" });
      await call(OWNER, "comment.create", { id: b, taskId: DEV, html: "<p>Wrong task</p>", replyTo: "comment-about-1" });
      expect((await comment(a)).replyTo).toBe("comment-amina-1");
      expect((await comment(b)).replyTo).toBeNull();
    });
  });

  describe("SEC-17: comment and text HTML is sanitised on the server", () => {
    const hostile =
      '<p onclick="alert(1)">Hi <a href="javascript:alert(1)">link</a> <a href="JaVaScRiPt:alert(2)">two</a><script>alert(3)</script>' +
      '<img src="x" onerror="alert(4)"><span style="color:red" class="evil">s</span><iframe src="https://evil.test"></iframe></p>';
    const inert = (html: string) => {
      expect(html).not.toMatch(/javascript:|<script|onerror|onclick|<iframe|style=|evil/i);
      expect(html).toContain("Hi");
    };
    it("a crafted javascript: link and a <script> come back inert from create and edit", async () => {
      const id = nid();
      expect((await call(MEMBER, "comment.create", { id, taskId: DEV, html: hostile })).status).toBe(200);
      inert((await comment(id)).html);
      inert((await detail(MEMBER, DEV)).body.detail!.comments.at(-1)!.html);
      expect((await call(MEMBER, "comment.edit", { id, html: hostile + "<p>again</p>" })).status).toBe(200);
      inert((await comment(id)).html);
    });
    it("the Blocked reason and links are sanitised too; the description is no longer written here", async () => {
      // Phase 8: the description is written only through /api/collab (SEC-17 covers its derivation).
      expect(await call(OWNER, "task.setText", { id: DEV, field: "desc", html: hostile })).toMatchObject({ status: 400 });
      expect((await call(OWNER, "task.setLinks", { id: DEV, links: [{ url: "javascript:alert(1)", title: "x" }, { url: "https://ok.test/a", title: "ok" }] })).status).toBe(200);
      expect((await detail(OWNER, DEV)).body.detail!.links).toEqual([{ url: "https://ok.test/a", title: "ok" }]);
      // A reason is kept for a Blocked task only.
      expect(await call(OWNER, "task.setText", { id: DEV, field: "blockNote", html: "<p>x</p>" })).toMatchObject({ status: 409 });
      await call(OWNER, "task.update", { id: DEV, patch: { status: "blocked" } });
      expect((await call(OWNER, "task.setText", { id: DEV, field: "blockNote", html: hostile })).status).toBe(200);
      inert((await detail(OWNER, DEV)).body.detail!.blockNote);
    });
  });

  describe("SEC-18 and notify(): who gets an Inbox row", () => {
    it("a mention notifies active people who can open the task, never a guest outside it, a removed user or yourself", async () => {
      const before = { member: (await inbox(MEMBER)).length, guest: (await inbox(GUEST)).length, maryam: (await inbox(MARYAM)).length, owner: (await inbox(OWNER)).length };
      await db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MARYAM));
      const html = `<p>${chip(MEMBER, "Yusuf Khan")} ${chip(GUEST, "Ibrahim Hassan")} ${chip(MARYAM, "Maryam Ali")} ${chip(OWNER, "Omar Farooq")} please look</p>`;
      const id = nid();
      expect((await call(OWNER, "comment.create", { id, taskId: TEMPLATES, html })).status).toBe(200);
      expect(await newNotes(MEMBER, before.member)).toEqual([
        { kind: "comment", taskId: TEMPLATES, actorId: OWNER, commentId: id, parts: { pre: "", hl: "mentioned you", post: ": @Yusuf Khan @Ibrahim Hassan @Maryam Ali @Omar Farooq please look" } },
      ]);
      expect(await newNotes(GUEST, before.guest)).toEqual([]);
      expect(await newNotes(MARYAM, before.maryam)).toEqual([]);
      expect(await newNotes(OWNER, before.owner)).toEqual([]);
      // The inbox event goes to the recipient only.
      expect(events.filter((e) => e.event.type === "inbox")).toEqual([{ event: { type: "inbox", id: MEMBER, op: "new" }, to: { userId: MEMBER } }]);
    });
    it("a typed @Firstname mentions too (lib/mentions.js); a guest who can open the task is notified", async () => {
      const before = { guest: (await inbox(GUEST)).length, member: (await inbox(MEMBER)).length };
      await call(OWNER, "comment.create", { id: nid(), taskId: DEV, html: "<p>@ibrahim and @Yusuf, thoughts?</p>" });
      expect((await newNotes(GUEST, before.guest)).map((x) => (x.parts as { hl: string }).hl)).toEqual(["mentioned you"]);
      expect((await newNotes(MEMBER, before.member)).map((x) => (x.parts as { hl: string }).hl)).toEqual(["mentioned you"]);
    });
    it("one row per person: a mention beats a reply, a reply beats a comment on your task", async () => {
      const before = { owner: (await inbox(OWNER)).length, manager: (await inbox(MANAGER)).length };
      // DEV: assignee Omar, manager Amina. Yusuf replies to Amina's comment and mentions Omar.
      await call(MEMBER, "comment.create", { id: nid(), taskId: DEV, html: `<p>${chip(OWNER, "Omar Farooq")} done</p>`, replyTo: "comment-amina-1" });
      expect((await newNotes(OWNER, before.owner)).map((x) => x.parts)).toEqual([{ pre: "", hl: "mentioned you", post: ": @Omar Farooq done" }]);
      expect((await newNotes(MANAGER, before.manager)).map((x) => x.parts)).toEqual([{ pre: "", hl: "replied to your comment", post: ": @Omar Farooq done" }]);
      // A plain comment: the assignee and the manager, once each.
      await call(MEMBER, "comment.create", { id: nid(), taskId: DEV, html: "<p>Plain</p>" });
      expect((await newNotes(OWNER, before.owner + 1)).map((x) => x.parts)).toEqual([{ pre: "", hl: "", post: "Plain" }]);
      expect((await newNotes(MANAGER, before.manager + 1)).map((x) => x.parts)).toEqual([{ pre: "", hl: "", post: "Plain" }]);
    });
    it("a kind turned off in Settings → Notifications makes no row; editing and liking notify nobody", async () => {
      await db().update(schema.memberships).set({ profile: { notif: { comment: false } } }).where(eq(schema.memberships.userId, MANAGER));
      const before = (await inbox(MANAGER)).length;
      await call(MEMBER, "comment.create", { id: nid(), taskId: DEV, html: "<p>Plain</p>" });
      await call(OWNER, "comment.edit", { id: "comment-omar-1", html: "<p>Edit</p>" });
      await call(OWNER, "comment.like", { id: "comment-amina-1", liked: true });
      expect(await newNotes(MANAGER, before)).toEqual([]);
    });
    it("task changes: the new assignee, a due date to the assignee, status only when turned on", async () => {
      const before = { member: (await inbox(MEMBER)).length, manager: (await inbox(MANAGER)).length };
      await call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });
      await call(OWNER, "task.update", { id: DEV, patch: { due: "2026-12-24" } });
      await call(OWNER, "task.update", { id: DEV, patch: { status: "review" } });
      expect((await newNotes(MEMBER, before.member)).map((x) => x.parts)).toEqual([
        // The prototype's split (/^(.*to )(.+)$/), highlighted part included.
        { pre: "assigned this task to ", hl: "you", post: "" },
        { pre: "set the due date to ", hl: formatDate("2026-12-24", null), hlDate: "2026-12-24", post: "" },
      ]);
      // Amina (manager) has status changes off by default.
      expect(await newNotes(MANAGER, before.manager)).toEqual([]);
      await db().update(schema.memberships).set({ profile: { notif: { status: true } } }).where(eq(schema.memberships.userId, MANAGER));
      await call(OWNER, "task.update", { id: DEV, patch: { status: "progress" } });
      expect((await newNotes(MANAGER, before.manager)).map((x) => x.parts)).toEqual([{ pre: "changed status to ", hl: "In Progress", post: "" }]);
    });
  });

  describe("SEC-1 comment rows (DB side)", () => {
    it("a guest comments, replies and likes in their shared project and nowhere else, and never learns a hidden id", async () => {
      expect((await call(GUEST, "comment.create", { id: nid(), taskId: DEV, html: "<p>Hi</p>", replyTo: "comment-amina-1" })).status).toBe(200);
      expect((await call(GUEST, "comment.like", { id: "comment-amina-1", liked: true })).status).toBe(200);
      for (const [name, body] of [
        ["comment.create", { id: nid(), taskId: TEMPLATES, html: "<p>x</p>" }],
        ["comment.edit", { id: "comment-templates-1", html: "<p>x</p>" }],
        ["comment.delete", { id: "comment-templates-1" }],
        ["comment.like", { id: "comment-templates-1", liked: true }],
        ["task.setText", { id: TEMPLATES, field: "blockNote", html: "<p>x</p>" }],
        ["task.setLinks", { id: TEMPLATES, links: [] }],
      ] as const) {
        expect(await call(GUEST, name, body)).toMatchObject({ status: 404, body: { error: "not_found" } });
      }
      expect(await detail(GUEST, TEMPLATES)).toMatchObject({ status: 404, body: { error: "not_found" } });
      expect(await detail(GUEST, "no-such-task")).toMatchObject({ status: 404, body: { error: "not_found" } });
    });
    it("a removed user gets 403 on every comment and detail write, and on the read", async () => {
      await db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MEMBER));
      for (const name of Object.keys(VALID)) expect((await call(MEMBER, name, VALID[name]())).status).toBe(403);
      expect((await detail(MEMBER, DEV)).status).toBe(403);
    });
    it("the manager's estimate: the task's manager, or an owner or manager role", async () => {
      // DEV's manager is Amina; Yusuf is a member and not its manager.
      expect((await call(MEMBER, "task.setPmEstimate", { id: DEV, pmEstimate: "1h" })).status).toBe(403);
      expect((await call(MANAGER, "task.setPmEstimate", { id: DEV, pmEstimate: " 2h " })).status).toBe(200);
      expect((await detail(OWNER, DEV)).body.detail!.pmEstimate).toBe("2h");
    });
    it("the manager's estimate per day: stored with its total as the label; a label alone drops the days", async () => {
      const days = { "2026-12-01": 90, "2026-12-02": 30 };
      expect((await call(MANAGER, "task.setPmEstimate", { id: DEV, pmEstimate: "ignored", pmEstimateDays: days })).status).toBe(200);
      const [row] = await db().select({ pmEstimate: schema.tasks.pmEstimate, pmEstimateDays: schema.tasks.pmEstimateDays }).from(schema.tasks).where(eq(schema.tasks.id, DEV));
      expect(row).toEqual({ pmEstimate: "2h", pmEstimateDays: days });
      expect((await detail(OWNER, DEV)).body.detail).toMatchObject({ pmEstimate: "2h", pmEstimateDays: days });
      expect((await call(MANAGER, "task.setPmEstimate", { id: DEV, pmEstimate: "bad", pmEstimateDays: { "2026-02-30": 60 } })).status).toBe(400);
      expect((await call(MANAGER, "task.setPmEstimate", { id: DEV, pmEstimate: "3h" })).status).toBe(200);
      const [after] = await db().select({ pmEstimate: schema.tasks.pmEstimate, pmEstimateDays: schema.tasks.pmEstimateDays }).from(schema.tasks).where(eq(schema.tasks.id, DEV));
      expect(after).toEqual({ pmEstimate: "3h", pmEstimateDays: null });
    });
    it("comment events carry the task id and reach its project only", async () => {
      await call(OWNER, "comment.create", { id: nid(), taskId: TEMPLATES, html: "<p>x</p>" });
      expect(events.filter((e) => e.event.type === "comment")).toEqual([{ event: { type: "comment", id: TEMPLATES, op: "new" }, to: { places: [{ type: "project", id: CAMPAIGN }] } }]);
    });
  });

  describe("the detail read", () => {
    it("has the lazy fields, the comments in order, the history and the creator", async () => {
      const { status, body } = await detail(OWNER, DEV);
      expect(status).toBe(200);
      const d = body.detail!;
      expect(d.comments.map((c) => [c.id, c.author, c.replyTo])).toEqual([
        ["comment-amina-1", MANAGER, ""],
        ["comment-omar-1", OWNER, "comment-amina-1"],
      ]);
      expect(d.activity.map((a) => a.id)).toEqual(["act-build-1", "act-build-2", "act-build-3", "act-build-4", "act-build-5"]);
      expect(d.activity[0]).toMatchObject({ actor: OWNER, type: "pm", from: "", to: MANAGER, sub: "" });
      expect(d).toMatchObject({ id: DEV, createdBy: OWNER, createdAt: 1793351700000 });
      expect(d.logged.count).toBeGreaterThan(0);
      expect(Object.keys(d.subFlags)).toContain("h2v7c5ye9m");
    });
  });

  describe("the client's apply matches the server (risk 8)", () => {
    const base = async (who: string, id: string): Promise<Snapshot> => ({ details: { [id]: (await detail(who, id)).body.detail! } }) as unknown as Snapshot;
    const strip = (d: TaskDetail) => ({ ...d, comments: d.comments.map((c) => ({ ...c, createdAt: 0, html: c.html })) });
    it.each([
      ["comment.create", () => ({ id: "zcapply001", taskId: DEV, html: "<p>Applied</p>", replyTo: "comment-amina-1" })],
      ["comment.edit", () => ({ id: "comment-omar-1", html: "<p>Edited</p>" })],
      ["comment.delete", () => ({ id: "comment-omar-1" })],
      ["comment.like", () => ({ id: "comment-amina-1", liked: true })],
      ["task.setLinks", () => ({ id: DEV, links: [{ url: "https://a.test/x", title: "" }] })],
      ["task.setText", () => ({ id: DEV, field: "blockNote", html: "<p>New</p>" })],
    ] as const)("%s", async (name, args) => {
      if (name === "task.setText") await call(OWNER, "task.update", { id: DEV, patch: { status: "blocked" } });
      const s = await base(OWNER, DEV);
      const applied = (detailApply(OWNER) as Record<string, (s: Snapshot, a: unknown) => Snapshot>)[name](s, args());
      const res = await call(OWNER, name, args());
      expect(res.status).toBe(200);
      expect(strip(applied.details![DEV])).toEqual(strip(res.body.result!.detail!));
    });
  });

  it("an unknown or other workspace's comment is a 404", async () => {
    expect((await call(OWNER, "comment.like", { id: "nope", liked: true })).status).toBe(404);
    void PLAN;
  });
});
