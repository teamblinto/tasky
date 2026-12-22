// Phase 10: the Inbox read and its mutations (server/inbox.ts), follow /
// unfollow, the triggers Phase 10 added (a move's and a status-list
// reset's status change), SEC-18 on read, and the invariant that no
// notification is ever made about a task its recipient can't open
// (security.md F10, §6.7). Against the seed (fixtures/seed.json).
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, gt, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import type { InboxNote } from "@/lib/inbox";
import type { TaskDetail } from "@/lib/taskDetail";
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
const { loadAccessData, notificationRecipient } = await import("@/server/policy");
const inboxRoute = await import("@/app/api/w/[ws]/inbox/route");
const detailRoute = await import("@/app/api/w/[ws]/tasks/[id]/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const db = () => getDb();
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const MARYAM = "demo-maryam";
const GUEST = "demo-ibrahim";
// Website (shared with the guest): DEV (assignee Omar, manager Amina),
// ABOUT (assignee the guest). Campaign (not shared with the guest): TEMPLATES.
const DEV = "p8w4n1zr6t";
const ABOUT = "hhz630s6hz";
const TEMPLATES = "emf2k3pveu";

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
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string } };
}
async function readInbox(who: string) {
  const res = await inboxRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/inbox`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
  return { status: res.status, body: (await res.json()) as { inbox?: InboxNote[]; error?: string } };
}
async function detail(who: string, id: string) {
  const res = await detailRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/tasks/${id}`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG, id }));
  return (await res.json()) as { detail?: TaskDetail };
}
const projectOf = async (taskId: string) => (await db().select({ p: schema.tasks.projectId }).from(schema.tasks).where(eq(schema.tasks.id, taskId)))[0].p;
const maxSeq = async () => {
  const rows = await db().select({ seq: schema.notifications.seq }).from(schema.notifications).where(eq(schema.notifications.workspaceId, SEED_WORKSPACE_ID));
  return rows.reduce((m, r) => Math.max(m, Number(r.seq)), 0);
};
/** Rows made since `since` (by seq). */
const madeSince = async (since: number) =>
  db()
    .select({ recipientId: schema.notifications.recipientId, taskId: schema.notifications.taskId, parts: schema.notifications.parts })
    .from(schema.notifications)
    .where(and(eq(schema.notifications.workspaceId, SEED_WORKSPACE_ID), gt(schema.notifications.seq, since)));
/** Turns on every kind for these people (status is off by default). */
const allKinds = (uids: string[]) =>
  db()
    .update(schema.memberships)
    .set({ profile: { notif: { assign: true, status: true, due: true, mention: true, comment: true } } })
    .where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), inArray(schema.memberships.userId, uids)));

let n = 0;
const nid = () => `zi${(n++).toString(36).padStart(8, "0")}`;

describe.skipIf(!hasDb)("Phase 10: Inbox", () => {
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

  describe("GET /api/w/:ws/inbox", () => {
    it("lists only the caller's rows, newest first, and nobody else's", async () => {
      await call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });
      const mine = await readInbox(MEMBER);
      expect(mine.status).toBe(200);
      expect(mine.body.inbox![0]).toMatchObject({ taskId: DEV, who: OWNER, pre: "assigned this task to ", hl: "you", read: false, cleared: false });
      const at = mine.body.inbox!.map((x) => x.createdAt);
      expect([...at].sort((a, b) => b - a)).toEqual(at);
      const ids = (await db().select({ id: schema.notifications.id }).from(schema.notifications).where(eq(schema.notifications.recipientId, MEMBER))).map((r) => r.id);
      for (const x of mine.body.inbox!) expect(ids).toContain(x.id);
    });
    it("SEC-18 on read: a row about a task the reader can no longer open is not shown", async () => {
      await call(OWNER, "comment.create", { id: nid(), taskId: ABOUT, html: "<p>For the guest</p>" });
      expect((await readInbox(GUEST)).body.inbox!.some((x) => x.taskId === ABOUT)).toBe(true);
      // The Website project is unshared from the guest.
      await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
      expect((await readInbox(GUEST)).body.inbox!.some((x) => x.taskId === ABOUT)).toBe(false);
    });
    it("a trashed task's rows are not shown", async () => {
      await call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });
      await db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, DEV));
      expect((await readInbox(MEMBER)).body.inbox!.some((x) => x.taskId === DEV)).toBe(false);
    });
    it("a removed member gets 403", async () => {
      await db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MEMBER));
      expect((await readInbox(MEMBER)).status).toBe(403);
    });
  });

  describe("read state (stored on the server, the caller's rows only)", () => {
    it("mark read / unread, clear / unclear, mark all read, delete all cleared", async () => {
      await call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });
      await call(OWNER, "task.update", { id: DEV, patch: { due: "2026-12-24" } });
      const [a, b] = (await readInbox(MEMBER)).body.inbox!;
      expect((await call(MEMBER, "inbox.mark", { ids: [a.id], read: true })).status).toBe(200);
      expect((await readInbox(MEMBER)).body.inbox!.find((x) => x.id === a.id)!.read).toBe(true);
      await call(MEMBER, "inbox.mark", { ids: [a.id], read: false, cleared: true });
      expect((await readInbox(MEMBER)).body.inbox!.find((x) => x.id === a.id)).toMatchObject({ read: false, cleared: true });
      await call(MEMBER, "inbox.markAllRead", {});
      expect((await readInbox(MEMBER)).body.inbox!.every((x) => x.read)).toBe(true);
      await call(MEMBER, "inbox.deleteCleared", {});
      const after = (await readInbox(MEMBER)).body.inbox!;
      expect(after.some((x) => x.id === a.id)).toBe(false);
      expect(after.some((x) => x.id === b.id)).toBe(true);
      // The caller's other tabs hear about it; nobody else does.
      expect(events.filter((e) => e.event.type === "inbox" && e.event.op === "upd").every((e) => (e.to as { userId: string }).userId === MEMBER)).toBe(true);
    });
    it("nobody marks or deletes someone else's rows, even with their ids", async () => {
      await call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });
      const [a] = (await readInbox(MEMBER)).body.inbox!;
      expect((await call(MANAGER, "inbox.mark", { ids: [a.id], read: true, cleared: true })).status).toBe(200);
      await call(MANAGER, "inbox.markAllRead", {});
      await call(MANAGER, "inbox.deleteCleared", {});
      expect((await readInbox(MEMBER)).body.inbox!.find((x) => x.id === a.id)).toMatchObject({ read: false, cleared: false });
    });
    it("rejects unknown keys and empty changes (SEC-4)", async () => {
      expect((await call(MEMBER, "inbox.mark", { ids: ["x"] })).status).toBe(400);
      expect((await call(MEMBER, "inbox.mark", { ids: ["x"], read: true, recipientId: OWNER })).status).toBe(400);
      expect((await call(MEMBER, "inbox.markAllRead", { all: true })).status).toBe(400);
    });
  });

  describe("follow / unfollow (security.md §5 Followers rows)", () => {
    it("self-follow on a task you can open; 404 on one you can't", async () => {
      expect((await call(GUEST, "task.follow", { taskId: ABOUT, userId: GUEST, on: true })).status).toBe(200);
      expect((await detail(GUEST, ABOUT)).detail!.followers).toEqual([GUEST]);
      expect((await call(GUEST, "task.follow", { taskId: TEMPLATES, userId: GUEST, on: true })).status).toBe(404);
      expect((await call(GUEST, "task.follow", { taskId: ABOUT, userId: GUEST, on: false })).status).toBe(200);
      expect((await detail(GUEST, ABOUT)).detail!.followers).toEqual([]);
    });
    it("adding someone else needs them active and able to open the project; removing them is whoever added them (or an owner / manager)", async () => {
      expect((await call(MEMBER, "task.follow", { taskId: TEMPLATES, userId: GUEST, on: true })).status).toBe(403);
      expect((await call(MEMBER, "task.follow", { taskId: DEV, userId: MARYAM, on: true })).status).toBe(200);
      expect((await call(GUEST, "task.follow", { taskId: DEV, userId: MARYAM, on: false })).status).toBe(403);
      expect((await call(MANAGER, "task.follow", { taskId: DEV, userId: MARYAM, on: false })).status).toBe(200);
      await db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MARYAM));
      expect((await call(MEMBER, "task.follow", { taskId: DEV, userId: MARYAM, on: true })).status).toBe(403);
    });
    it("followers get no notifications (feature-inventory §3.13)", async () => {
      await allKinds([MARYAM]);
      await call(MARYAM, "task.follow", { taskId: DEV, userId: MARYAM, on: true });
      const since = await maxSeq();
      await call(MEMBER, "comment.create", { id: nid(), taskId: DEV, html: "<p>Hello</p>" });
      await call(MEMBER, "task.update", { id: DEV, patch: { status: "review" } });
      expect((await madeSince(since)).filter((r) => r.recipientId === MARYAM)).toEqual([]);
    });
  });

  describe("triggers Phase 10 checked against the prototype (feature-inventory §3.10)", () => {
    it("moving a task whose status the new project lacks notifies the status change", async () => {
      await allKinds([MANAGER]);
      // A list without "review" on Campaign: DEV moves there from Website as In Review.
      await call(OWNER, "task.update", { id: DEV, patch: { status: "review" } });
      const campaign = await projectOf(TEMPLATES);
      await db().update(schema.projects).set({ statuses: [{ id: "todo", name: "To Do", color: "#9CA3AF" }, { id: "done", name: "Complete", color: "#16A34A" }] }).where(eq(schema.projects.id, campaign));
      const since = await maxSeq();
      expect((await call(OWNER, "task.move", { id: DEV, projectId: campaign })).status).toBe(200);
      const rows = await madeSince(since);
      // DEV and its In Progress subtask "Build responsive layouts" both reset (each moved task notifies, TM:1339-1357).
      const mine = rows.filter((r) => r.recipientId === MANAGER).sort((x, y) => x.taskId!.localeCompare(y.taskId!));
      expect(mine.map((r) => [r.taskId, r.parts])).toEqual([
        [DEV, { pre: "changed status to ", hl: "To Do", post: "" }],
        ["x9d4f7ja2n", { pre: "changed status to ", hl: "To Do", post: "" }],
      ]);
    });
    it("a status-list edit that resets tasks notifies each reset's assignee and manager", async () => {
      await allKinds([MANAGER, MEMBER]);
      await call(OWNER, "task.update", { id: DEV, patch: { status: "review", assignee: MEMBER } });
      const website = await projectOf(DEV);
      const since = await maxSeq();
      const res = await call(OWNER, "statuses.set", {
        placeType: "project",
        placeId: website,
        statuses: [
          { id: "todo", name: "To Do", color: "#9CA3AF" },
          { id: "progress", name: "In Progress", color: "#0091FF" },
          { id: "done", name: "Complete", color: "#16A34A" },
        ],
      });
      expect(res.status).toBe(200);
      const rows = (await madeSince(since)).filter((r) => r.taskId === DEV);
      expect(rows.map((r) => r.recipientId).sort()).toEqual([MANAGER, MEMBER].sort());
      expect(rows.every((r) => (r.parts as { hl: string }).hl === "To Do")).toBe(true);
    });
  });

  describe("F10 invariant: no notification is ever made about a task its recipient can't open", () => {
    it("across every trigger, after access is taken away", async () => {
      await allKinds([OWNER, MANAGER, MEMBER, MARYAM, GUEST]);
      const website = await projectOf(DEV);
      // Yusuf (member) is taken off Website; the guest keeps it; Maryam leaves the workspace.
      await db().insert(schema.placeAccess).values({ workspaceId: SEED_WORKSPACE_ID, placeType: "project", placeId: website, userId: MEMBER, kind: "revoke" });
      await db().update(schema.tasks).set({ assigneeId: MEMBER, pmId: MARYAM }).where(eq(schema.tasks.id, DEV));
      await db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MARYAM));
      const since = await maxSeq();
      const mention = (uid: string, name: string) => `<span data-mention-uid="${uid}" contenteditable="false" class="zt-mention">@${name}</span>`;
      // Comments (mention, reply, comment on the task), status and due changes, a move and a status reset.
      await call(OWNER, "comment.create", { id: nid(), taskId: DEV, html: `<p>${mention(MEMBER, "Yusuf Khan")} ${mention(MARYAM, "Maryam Ali")} ${mention(GUEST, "Ibrahim Hassan")} @yusuf</p>` });
      await call(OWNER, "comment.create", { id: nid(), taskId: TEMPLATES, html: `<p>${mention(GUEST, "Ibrahim Hassan")} not yours</p>` });
      await call(OWNER, "task.update", { id: DEV, patch: { status: "review" } });
      await call(OWNER, "task.update", { id: DEV, patch: { due: "2026-12-31" } });
      await call(MANAGER, "task.update", { id: ABOUT, patch: { status: "progress" } });
      await call(OWNER, "task.move", { id: ABOUT, projectId: await projectOf(TEMPLATES) });
      await call(OWNER, "comment.create", { id: nid(), taskId: ABOUT, html: `<p>${mention(GUEST, "Ibrahim Hassan")} moved</p>` });
      await call(OWNER, "statuses.set", { placeType: "project", placeId: website, statuses: [{ id: "todo", name: "To Do", color: "#9CA3AF" }, { id: "done", name: "Complete", color: "#16A34A" }] });

      const rows = await madeSince(since);
      expect(rows.length).toBeGreaterThan(0); // the guest's ABOUT status change, at least
      const data = await loadAccessData(SEED_WORKSPACE_ID);
      const roles = new Map(
        (await db().select({ userId: schema.memberships.userId, role: schema.memberships.role }).from(schema.memberships).where(and(eq(schema.memberships.workspaceId, SEED_WORKSPACE_ID), eq(schema.memberships.status, "active")))).map((m) => [m.userId!, m.role]),
      );
      // Where each task was when its notification was made: ABOUT moved to Campaign mid-way, so check against both.
      const campaign = await projectOf(TEMPLATES);
      for (const r of rows) {
        const projects = r.taskId === ABOUT ? [website, campaign] : [await projectOf(r.taskId!)];
        const ok = projects.some((p) => notificationRecipient(roles.get(r.recipientId) as never, r.recipientId, p, data));
        expect(ok, `${r.recipientId} about ${r.taskId}`).toBe(true);
      }
      expect(rows.some((r) => r.recipientId === MEMBER || r.recipientId === MARYAM)).toBe(false);
      // The guest keeps Website, so the DEV mention reaches them; Campaign (TEMPLATES) isn't shared with them.
      expect(rows.some((r) => r.recipientId === GUEST && r.taskId === DEV)).toBe(true);
      expect(rows.some((r) => r.recipientId === GUEST && r.taskId === TEMPLATES)).toBe(false);
      // After the move to Campaign (not shared with the guest), nothing about ABOUT reaches them.
      expect((await readInbox(GUEST)).body.inbox!.some((x) => x.taskId === ABOUT)).toBe(false);
    });
  });

  describe("made by a run", () => {
    const row = (recipientId: string, over: Partial<typeof schema.notifications.$inferInsert>) => ({ id: nid(), workspaceId: SEED_WORKSPACE_ID, recipientId, kind: "task", ...over });
    const aiAndRunner = async (who: string) => {
      const rows = [row(who, { taskId: DEV, parts: { pre: "finished this task", ai: "1" } }), row(who, { kind: "runner", parts: { pre: "Sign in again", ai: "1" } })];
      await db().insert(schema.notifications).values(rows);
      return rows.map((r) => r.id);
    };

    it("the Inbox marks an AI note, and keeps a runner note without a task", async () => {
      const [ai, runner] = await aiAndRunner(MEMBER);
      const notes = (await readInbox(MEMBER)).body.inbox!;
      expect(notes.find((x) => x.id === ai)).toMatchObject({ taskId: DEV, ai: true, who: "" });
      expect(notes.find((x) => x.id === runner)).toMatchObject({ taskId: "", runner: true, pre: "Sign in again" });
    });
    it("someone without a role gets neither", async () => {
      await aiAndRunner(MEMBER);
      await db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MEMBER));
      expect((await readInbox(MEMBER)).status).toBe(403);
    });
    it("comments, history and files say which run and who started it; other rows have no `run`", async () => {
      const runId = nid();
      await db().insert(schema.aiRuns).values({ id: runId, workspaceId: SEED_WORKSPACE_ID, projectId: await projectOf(DEV), taskId: DEV, statusId: "progress", state: "succeeded", startedBy: OWNER });
      const [byRun, byPerson, fileId, actId] = [nid(), nid(), nid(), nid()];
      await db().insert(schema.comments).values([
        { id: byRun, workspaceId: SEED_WORKSPACE_ID, taskId: DEV, html: "<p>Done</p>", text: "Done", runId },
        { id: byPerson, workspaceId: SEED_WORKSPACE_ID, taskId: DEV, authorId: OWNER, html: "<p>Ok</p>", text: "Ok" },
      ]);
      await db().insert(schema.activity).values({ id: actId, workspaceId: SEED_WORKSPACE_ID, taskId: DEV, type: "attach", to: "out.txt", at: new Date(), runId });
      await db().insert(schema.files).values({ id: fileId, workspaceId: SEED_WORKSPACE_ID, key: fileId, name: "out.txt", size: 1, mime: "text/plain", ownerType: "task", ownerId: DEV, runId });
      const d = (await detail(OWNER, DEV)).detail!;
      const run = { id: runId, startedBy: OWNER };
      expect(d.comments.find((c) => c.id === byRun)!.run).toEqual(run);
      expect(d.comments.find((c) => c.id === byPerson)).not.toHaveProperty("run");
      expect(d.activity.find((a) => a.id === actId)!.run).toEqual(run);
      expect(d.activity.filter((a) => a.id !== actId).every((a) => !("run" in a))).toBe(true);
      expect(d.attachments.find((f) => f.id === fileId)!.run).toEqual(run);
    });
  });
});
