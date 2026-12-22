// Web Push against real Postgres and the parity seed: a browser's
// subscription (server/push.ts), the queue notify() fills and its sender
// (server/pushSend.ts, with a fake push service), the sprint notifications
// and the due reminders.
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import type { InboxNote } from "@/lib/inbox";
import type { PushPayload, Target } from "@/server/pushSend";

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
const { isPushEndpoint } = await import("@/server/push");
const { sendPushes } = await import("@/server/pushSend");
const { claimRun, finishRun, resetLoginNotes } = await import("@/server/runs");
const { JOBS, runJob } = await import("@/server/jobs/runner");
const inboxRoute = await import("@/app/api/w/[ws]/inbox/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const accountRoute = await import("@/app/api/m/[name]/route");

const WS = SEED_WORKSPACE_ID;
const SLUG = "noor-studio";
const OWNER = "demo-omar";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const DEV = "p8w4n1zr6t";
const ABOUT = "hhz630s6hz";
const WEBSITE = "r4x8b3nf6a";
const db = () => getDb();

const cookies: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const request = (url: string, cookie: string | undefined, body: unknown) =>
  new Request(`${ORIGIN}${url}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const call = async (who: string, name: string, body: unknown) =>
  (await mutationRoute.POST(request(`/api/w/${SLUG}/m/${name}`, cookies[who], body), { params: Promise.resolve({ ws: SLUG, name }) })).status;
const account = async (cookie: string | undefined, name: string, body: unknown) =>
  (await accountRoute.POST(request(`/api/m/${name}`, cookie, body), { params: Promise.resolve({ name }) })).status;
const inbox = async (who: string) =>
  ((await (await inboxRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/inbox`, { headers: { cookie: cookies[who] } }), { params: Promise.resolve({ ws: SLUG }) })).json()) as { inbox: InboxNote[] }).inbox;

const browser = (n: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") });
const subs = () => db().select().from(schema.pushSubscriptions);
const queue = () => db().select().from(schema.pushDeliveries);
/** The queue as if `next_at` had come. */
const due = () => db().update(schema.pushDeliveries).set({ nextAt: new Date(0) });
const setNotif = (uid: string, notif: Record<string, boolean>) => db().update(schema.memberships).set({ profile: { notif } }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, uid)));

/** A push service that answers `status` (201 = taken) and keeps what it was sent. */
function service(status = 201, headers: Record<string, string> = {}) {
  const got: { to: Target; payload: PushPayload }[] = [];
  const send = (to: Target, payload: PushPayload) => {
    got.push({ to, payload });
    return status < 300 ? Promise.resolve() : Promise.reject(Object.assign(new Error("refused"), { statusCode: status, headers }));
  };
  return { got, send };
}

describe("push endpoints: the browsers' own services only (SSRF)", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://web.push.apple.com/abc",
    "https://wns2-by3p.notify.windows.com/w/?token=abc",
  ])("takes %s", (url) => expect(isPushEndpoint(url)).toBe(true));
  it.each([
    "http://fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://user:pw@fcm.googleapis.com/x",
    "https://fcm.googleapis.com.evil.test/x",
    "https://evilpush.apple.com.test/x",
    "https://notpush.apple.community/x",
    "https://xfcm.googleapis.com/x",
    "https://127.0.0.1/x",
    "https://169.254.169.254/latest/meta-data",
    "file:///etc/passwd",
    "nonsense",
  ])("refuses %s", (url) => expect(isPushEndpoint(url)).toBe(false));
});

describe.skipIf(!hasDb)("Web Push", () => {
  beforeAll(() => {
    process.env.VAPID_PUBLIC_KEY = "test-public";
    process.env.VAPID_PRIVATE_KEY = "test-private";
  });
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    await db().delete(schema.pushSubscriptions);
    await db().delete(schema.jobRuns);
    for (const uid of [OWNER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
  });
  afterAll(async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    await db().delete(schema.pushSubscriptions);
    await closePool();
  });
  const on = (who: string, n = who) => account(cookies[who], "push.subscribe", browser(n));

  describe("subscriptions", () => {
    it("needs a session, a real endpoint, real keys, and push set up", async () => {
      expect(await account(undefined, "push.subscribe", browser("a"))).toBe(401);
      expect(await account(cookies[MEMBER], "push.subscribe", { ...browser("a"), endpoint: "https://127.0.0.1/x" })).toBe(400);
      expect(await account(cookies[MEMBER], "push.subscribe", { ...browser("a"), auth: "short" })).toBe(400);
      delete process.env.VAPID_PRIVATE_KEY;
      try {
        expect(await on(MEMBER)).toBe(503);
      } finally {
        process.env.VAPID_PRIVATE_KEY = "test-private";
      }
      expect(await subs()).toEqual([]);
    });
    it("confirming keeps the row (and its waiting pushes); a new endpoint replaces it", async () => {
      expect(await on(MEMBER, "a")).toBe(200);
      const [first] = await subs();
      expect(await on(MEMBER, "a")).toBe(200);
      expect((await subs()).map((s) => s.id)).toEqual([first.id]);
      await on(MEMBER, "b");
      expect((await subs()).map((s) => s.endpoint)).toEqual([browser("b").endpoint]);
    });
    it("the next person on the same browser takes it over, and the last one's pushes go", async () => {
      await on(MEMBER, "shared");
      await call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });
      expect(await queue()).toHaveLength(1);
      await on(GUEST, "shared");
      expect((await subs()).map((s) => s.userId)).toEqual([GUEST]);
      expect(await queue()).toEqual([]);
    });
    it("ends with its session, and only its owner can turn it off", async () => {
      await on(MEMBER);
      expect(await account(cookies[GUEST], "push.unsubscribe", { endpoint: browser(MEMBER).endpoint })).toBe(200);
      expect(await subs()).toHaveLength(1);
      expect(await account(cookies[MEMBER], "push.unsubscribe", { endpoint: browser(MEMBER).endpoint })).toBe(200);
      expect(await subs()).toEqual([]);
      await on(MEMBER);
      await db().delete(schema.session).where(eq(schema.session.userId, MEMBER));
      expect(await subs()).toEqual([]);
    });
  });

  describe("sending", () => {
    beforeEach(() => on(MEMBER));
    const assign = () => call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });

    it("sends each notification once, to each of the person's browsers, with a deep link", async () => {
      const second = await cookieFor(MEMBER);
      await account(second, "push.subscribe", browser("phone"));
      await assign();
      const s = service();
      expect(await sendPushes(s.send)).toEqual({ sent: 2, dropped: 0, retry: 0, gone: 0 });
      expect(await sendPushes(s.send)).toMatchObject({ sent: 0 });
      expect(s.got.map((g) => g.to.endpoint).sort()).toEqual([browser(MEMBER).endpoint, browser("phone").endpoint].sort());
      const [note] = await inbox(MEMBER);
      expect(s.got[0].payload).toEqual({ title: "Website Development", body: "Omar Farooq assigned this task to you", url: `/${SLUG}/tasks/${DEV}`, id: note.id, ws: SLUG, at: note.createdAt });
    });
    it("a comment reads as who said what; a switched-off kind sends nothing", async () => {
      await assign();
      await sendPushes(service().send);
      await call(OWNER, "comment.create", { id: "zpcomment1", taskId: DEV, html: "<p>Looks good</p>" });
      const s = service();
      await sendPushes(s.send);
      expect(s.got.map((g) => g.payload.body)).toEqual(["Omar Farooq: Looks good"]);
      await setNotif(MEMBER, { comment: false });
      await call(OWNER, "comment.create", { id: "zpcomment2", taskId: DEV, html: "<p>Again</p>" });
      expect(await queue()).toEqual([]);
    });
    it("two senders at once don't send the same push twice", async () => {
      await assign();
      const s = service();
      await Promise.all([sendPushes(s.send), sendPushes(s.send)]);
      expect(s.got).toHaveLength(1);
    });
    it("drops it when it was read, the task went, or access or the session ended", async () => {
      const cases: (() => Promise<unknown>)[] = [
        () => call(MEMBER, "inbox.markAllRead", {}),
        () => db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, DEV)),
        () => db().update(schema.memberships).set({ status: "invited" }).where(eq(schema.memberships.userId, MEMBER)),
      ];
      for (const change of cases) {
        await db().update(schema.tasks).set({ deletedAt: null }).where(eq(schema.tasks.id, DEV));
        await db().delete(schema.notifications).where(eq(schema.notifications.recipientId, MEMBER));
        await call(OWNER, "task.update", { id: DEV, patch: { assignee: OWNER } });
        await assign();
        expect(await queue()).toHaveLength(1);
        await change();
        const s = service();
        expect(await sendPushes(s.send)).toMatchObject({ sent: 0, dropped: 1 });
        expect(s.got).toEqual([]);
        expect(await queue()).toEqual([]);
      }
    });
    it("an expired session's browser gets nothing", async () => {
      await assign();
      await db().update(schema.session).set({ expiresAt: new Date(0) }).where(eq(schema.session.userId, MEMBER));
      expect(await sendPushes(service().send)).toMatchObject({ sent: 0, dropped: 1 });
    });
    it("a guest who lost the project gets nothing (F10)", async () => {
      await on(GUEST);
      await call(OWNER, "comment.create", { id: "zpcomment3", taskId: ABOUT, html: "<p>For the guest</p>" });
      const mine = async () => (await queue()).filter((q) => q.recipientId === GUEST);
      expect(await mine()).toHaveLength(1);
      await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
      const s = service();
      await sendPushes(s.send);
      expect(s.got.some((g) => g.to.endpoint === browser(GUEST).endpoint)).toBe(false);
      expect(await mine()).toEqual([]);
    });
    it("410: the subscription goes; 400: only the push goes", async () => {
      await assign();
      expect(await sendPushes(service(400).send)).toMatchObject({ dropped: 1 });
      expect(await subs()).toHaveLength(1);
      await call(OWNER, "comment.create", { id: "zpcomment4", taskId: DEV, html: "<p>Hi</p>" });
      expect(await sendPushes(service(410).send)).toMatchObject({ gone: 1 });
      expect(await subs()).toEqual([]);
      expect(await queue()).toEqual([]);
    });
    it("503 and 429: tried again later, honouring Retry-After, then given up", async () => {
      await assign();
      const before = Date.now();
      expect(await sendPushes(service(429, { "retry-after": "600" }).send)).toMatchObject({ retry: 1 });
      const [waiting] = await queue();
      expect(waiting.attempts).toBe(1);
      expect(waiting.nextAt.getTime()).toBeGreaterThan(before + 590_000);
      expect(await sendPushes(service().send)).toMatchObject({ sent: 0 });
      for (let i = 2; i <= 5; i++) {
        await due();
        expect(await sendPushes(service(503).send)).toMatchObject({ retry: 1 });
      }
      await due();
      expect(await sendPushes(service(503).send)).toMatchObject({ dropped: 1 });
      expect(await queue()).toEqual([]);
    });
  });

  describe("sprints", () => {
    const sprintId = async (status: "active" | "planned") => (await db().select().from(schema.sprints).where(and(eq(schema.sprints.workspaceId, WS), eq(schema.sprints.status, status))))[0];
    it("completing one tells the people with tasks in it, once each, never the person who did it", async () => {
      const sp = await sprintId("active");
      await db().update(schema.tasks).set({ sprintId: sp.id, assigneeId: MEMBER }).where(eq(schema.tasks.id, DEV));
      await on(MEMBER);
      expect(await call(OWNER, "sprint.complete", { id: sp.id, moveTo: "", newId: "zpsprint01" })).toBe(200);
      const about = (await inbox(MEMBER)).filter((x) => x.sprintId === sp.id);
      expect(about).toHaveLength(1);
      expect(about[0]).toMatchObject({ who: OWNER, pre: "completed the sprint", taskId: "" });
      expect((await inbox(OWNER)).some((x) => x.sprintId)).toBe(false);
      const s = service();
      await sendPushes(s.send);
      expect(s.got.map((g) => g.payload)).toEqual([expect.objectContaining({ title: sp.name, body: "Omar Farooq completed the sprint", url: `/${SLUG}/sprints` })]);
    });
    it("new dates of the active sprint notify; a new name, a planned sprint, or the switch off don't", async () => {
      const sp = await sprintId("active");
      await db().update(schema.tasks).set({ sprintId: sp.id, assigneeId: MEMBER }).where(eq(schema.tasks.id, DEV));
      const made = async () => (await inbox(MEMBER)).filter((x) => x.sprintId).length;
      const next = new Date(Date.parse(`${sp.end}T00:00:00Z`) + 3 * 86_400_000).toISOString().slice(0, 10);
      await call(OWNER, "sprint.update", { id: sp.id, name: "Renamed", start: sp.start, end: sp.end });
      const planned = await sprintId("planned");
      await call(OWNER, "sprint.update", { id: planned.id, name: planned.name, start: planned.start, end: planned.start });
      expect(await made()).toBe(0);
      expect(await call(OWNER, "sprint.update", { id: sp.id, name: "Renamed", start: sp.start, end: next })).toBe(200);
      expect(await made()).toBe(1);
      await setNotif(MEMBER, { sprint: false });
      await call(OWNER, "sprint.update", { id: sp.id, name: "Renamed", start: sp.start, end: sp.end });
      expect(await made()).toBe(1);
    });
  });

  describe("due reminders", () => {
    const job = JOBS.find((j) => j.name === "due-reminders")!;
    const at = (iso: string) => new Date(iso);
    const add = (id: string, due: string, over: Partial<typeof schema.tasks.$inferInsert> = {}) =>
      db().insert(schema.tasks).values({ id, workspaceId: WS, projectId: WEBSITE, name: id, status: "todo", priority: "Normal", assigneeId: MEMBER, due, ...over });
    const reminders = async () => (await inbox(MEMBER)).filter((x) => x.reminder).map((x) => `${x.taskId} ${x.pre}`).sort();
    // Far from the seed's own dates, so only these tasks are due.
    it("from 08:00 the assignee is reminded once of a task due today, and once the day after", async () => {
      await add("zpduetoday", "2031-03-05");
      await add("zpduedone1", "2031-03-05", { status: "done" });
      await add("zpduelater", "2031-03-09");
      await on(MEMBER);
      await runJob(job, at("2031-03-05T07:59:00Z"));
      expect(await reminders()).toEqual([]);
      await runJob(job, at("2031-03-05T08:00:00Z"));
      await db().delete(schema.jobRuns);
      await runJob(job, at("2031-03-05T09:00:00Z"));
      expect(await reminders()).toEqual(["zpduetoday due today, "]);
      const s = service();
      await sendPushes(s.send);
      expect(s.got.map((g) => [g.payload.title, g.payload.body])).toEqual([["zpduetoday", "Due today, Mar 5, 2031"]]);
      await runJob(job, at("2031-03-06T08:00:00Z"));
      await runJob(job, at("2031-03-07T08:00:00Z"));
      expect(await reminders()).toEqual(["zpduetoday due today, ", "zpduetoday overdue, it was due "]);
    });
    it("not with the switch off", async () => {
      await add("zpduetoday", "2031-03-05");
      await setNotif(MEMBER, { due: false });
      await runJob(job, at("2031-03-05T08:00:00Z"));
      expect(await reminders()).toEqual([]);
    });
  });

  it("without keys nothing is queued and the Inbox works as before", async () => {
    await on(MEMBER);
    delete process.env.VAPID_PUBLIC_KEY;
    try {
      await call(OWNER, "task.update", { id: DEV, patch: { assignee: MEMBER } });
      expect((await inbox(MEMBER))[0]).toMatchObject({ taskId: DEV, hl: "you" });
      expect(await queue()).toEqual([]);
    } finally {
      process.env.VAPID_PUBLIC_KEY = "test-public";
    }
  });

  describe("from Claude and the runner", () => {
    const queueAll = async (who: string) => {
      await on(who);
      const base = { workspaceId: WS, recipientId: who };
      await db().insert(schema.notifications).values([
        { ...base, id: "zpai", kind: "comment", taskId: DEV, parts: { pre: "", hl: "", post: "All done", ai: "1" } },
        { ...base, id: "zprunner", kind: "runner", parts: { pre: "Claude needs you to sign in again", ai: "1" } },
      ]);
      const [sub] = await subs();
      await db().insert(schema.pushDeliveries).values(["zpai", "zprunner"].map((notificationId) => ({ subscriptionId: sub.id, notificationId, recipientId: who, nextAt: new Date(0) })));
    };

    it("says Claude, and sends the runner's to the Inbox", async () => {
      await queueAll(OWNER);
      const s = service();
      await sendPushes(s.send);
      const got = Object.fromEntries(s.got.map((g) => [g.payload.id, g.payload]));
      expect(got.zpai).toMatchObject({ body: "Claude: All done" });
      expect(got.zprunner).toMatchObject({ title: "Tasky AI", body: "Claude needs you to sign in again", url: `/${SLUG}/inbox` });
    });
    it("pushes the note a claim makes about a lost login", async () => {
      await on(OWNER);
      await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: WS, enabled: true });
      resetLoginNotes();
      await claimRun({ version: "1", want: 0, login: { ok: false, endsAt: null }, usage: null });
      const s = service();
      await sendPushes(s.send);
      expect(s.got.map((g) => g.payload)).toMatchObject([{ title: "Tasky AI", body: "Claude needs to be signed in again on the runner. Runs are waiting.", url: `/${SLUG}/inbox` }]);
      // One row for the whole database: other files expect none.
      await db().delete(schema.aiRunnerStatus);
    });
    it("someone without a role gets neither", async () => {
      await queueAll(MEMBER);
      await db().update(schema.memberships).set({ status: "invited" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)));
      const s = service();
      expect(await sendPushes(s.send)).toMatchObject({ sent: 0, dropped: 2 });
      expect(s.got).toEqual([]);
    });

    describe("a run that waits for a person", () => {
      const RUN = "zprun00001";
      beforeEach(async () => {
        process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
        await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: WS, enabled: true });
        await db().insert(schema.workflowStages).values({ projectId: WEBSITE, workspaceId: WS, statusId: "progress", mode: "ai" });
        await db().update(schema.tasks).set({ status: "progress", parentId: null }).where(eq(schema.tasks.id, DEV));
        await db().insert(schema.aiRuns).values({ id: RUN, workspaceId: WS, projectId: WEBSITE, taskId: DEV, statusId: "progress", state: "running", startedBy: MEMBER, attempt: 1, leaseToken: "lease", leaseUntil: new Date(Date.now() + 60_000), config: { stage: { id: "progress", name: "In Progress" }, approveAfter: true } });
        for (const who of [OWNER, MEMBER]) await on(who);
      });
      afterEach(() => delete process.env.RUNNER_TOKEN_HASH);
      const finish = () => finishRun(RUN, "lease", { outcome: "completed", summary: "Secret plan", files: [] });

      it("sends one push to one person, also when the finish is repeated, without Claude's words", async () => {
        await finish();
        await finish();
        const s = service();
        await sendPushes(s.send);
        await finish();
        await sendPushes(s.send);
        expect(s.got.map((g) => [g.to.endpoint, g.payload.title, g.payload.body, g.payload.url])).toEqual([[browser(MEMBER).endpoint, "Website Development", "Claude finished In Progress and needs your approval", `/${SLUG}/tasks/${DEV}`]]);
        expect((await inbox(MEMBER)).filter((x) => x.ai)).toMatchObject([{ taskId: DEV, pre: "finished In Progress and needs your approval", read: false }]);
      });
      it("sends none with the kind switched off", async () => {
        await setNotif(MEMBER, { approval: false });
        await finish();
        expect(await queue()).toEqual([]);
      });
      it("sends none any more once somebody decided", async () => {
        await finish();
        expect(await queue()).toHaveLength(1);
        const [request] = await db().select().from(schema.aiRunRequests).where(eq(schema.aiRunRequests.runId, RUN));
        expect(await call(OWNER, "run.decide", { requestId: request.id, decision: "stop", text: "" })).toBe(200);
        const s = service();
        expect(await sendPushes(s.send)).toMatchObject({ sent: 0, dropped: 1 });
        expect((await inbox(MEMBER)).filter((x) => x.ai)).toMatchObject([{ read: true }]);
      });
    });
  });
});
