// The AI runner's side of Tasky, against real Postgres and the parity seed.
// Its sign-in (docs/security.md §8.15): off without RUNNER_TOKEN_HASH, one
// bearer token checked against one or two hashes, no other credential
// accepted, rate limited. Every token here is made by the test.
// Its claim (server/runs.ts): which run it gets and with what, the daily
// limit, the runner's own state, and claims beside other changes.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";
import type { ClaimBody } from "@/lib/runner";
import { DEFAULT_STATUSES } from "@/lib/tasks";
import { ACTIVE_STATES } from "@/lib/workflow";
import type { Routed } from "@/server/events";
import { redact } from "@/server/log";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");

Object.assign(process.env, {
  BETTER_AUTH_URL: "https://tasky.test",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

const { getAuth } = await import("@/server/auth");
const { hashToken, resetTokenLimits, take } = await import("@/server/apiTokens");
const { requireRunner } = await import("@/server/runnerAuth");
const { claimRun, requeueRuns } = await import("@/server/runs");
const { sweepRuns } = await import("@/server/runState");
const { setPublisher } = await import("@/server/events");
const { executeMutation } = await import("@/server/mutation");
const { MUTATIONS } = await import("@/server/mutations");
const { membershipFor } = await import("@/server/policy");
const claimRoute = await import("@/app/api/runner/claim/route");

const runnerToken = () => `tskr_${randomBytes(32).toString("base64url")}`;
const hex = (token: string) => createHash("sha256").update(token).digest("hex");
const request = (headers: Record<string, string> = {}) => new Request("https://tasky.test/api/runner/claim", { method: "POST", headers });
const bearer = (token: string) => request({ authorization: `Bearer ${token}` });
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session!.token}.${await makeSignature(session!.token, ctx.secret)}`)}`;
}

/** 200 when the request passes, else the answer the route would give. */
async function answer(req: Request) {
  try {
    requireRunner(req);
    return { status: 200 };
  } catch (error) {
    const res = (error as { toResponse(): Response }).toResponse();
    return { status: res.status, error: ((await res.json()) as { error: string }).error, retryAfter: res.headers.get("retry-after") };
  }
}

describe.skipIf(!hasDb)("runner sign-in", () => {
  const token = runnerToken();
  beforeAll(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(getDb(), SEED_WORKSPACE_ID);
    await insertRows(getDb(), seedToRows(seed).rows);
  });
  beforeEach(() => {
    process.env.RUNNER_TOKEN_HASH = hex(token);
    resetTokenLimits();
  });
  afterEach(() => {
    delete process.env.RUNNER_TOKEN_HASH;
    vi.restoreAllMocks();
  });

  it("answers 404 while RUNNER_TOKEN_HASH is not set, or holds no hash", async () => {
    for (const value of [undefined, "", "not-a-hash"]) {
      if (value === undefined) delete process.env.RUNNER_TOKEN_HASH;
      else process.env.RUNNER_TOKEN_HASH = value;
      expect(await answer(bearer(token)), String(value)).toMatchObject({ status: 404, error: "not_found" });
    }
  });

  it("accepts the token the hash was made from", async () => {
    expect(await answer(bearer(token))).toEqual({ status: 200 });
  });

  it("answers 401 for a missing or wrong token", async () => {
    for (const req of [request(), bearer(runnerToken()), bearer(hex(token)), request({ authorization: token }), request({ authorization: `Basic ${token}` })])
      expect(await answer(req)).toMatchObject({ status: 401, error: "invalid_token" });
  });

  it("accepts both tokens while two hashes are set", async () => {
    const next = runnerToken();
    process.env.RUNNER_TOKEN_HASH = `${hex(token)}, ${hex(next).toUpperCase()}`;
    expect(await answer(bearer(token))).toEqual({ status: 200 });
    expect(await answer(bearer(next))).toEqual({ status: 200 });
    expect(await answer(bearer(runnerToken()))).toMatchObject({ status: 401 });
  });

  it("takes no other credential: a signed-in session or a person's API token is 401", async () => {
    const cookie = await cookieFor("demo-omar");
    expect((await getAuth().api.getSession({ headers: request({ cookie }).headers }))?.user.id).toBe("demo-omar");
    expect(await answer(request({ cookie }))).toMatchObject({ status: 401, error: "invalid_token" });

    const apiToken = `tsk_${randomBytes(16).toString("hex")}`;
    await getDb()
      .insert(schema.apiTokens)
      .values({ id: "runner-test-token", workspaceId: SEED_WORKSPACE_ID, userId: "demo-omar", description: "CI", tokenHash: hashToken(apiToken), last4: apiToken.slice(-4), scopes: ["read"] });
    expect(await answer(bearer(apiToken))).toMatchObject({ status: 401, error: "invalid_token" });
  });

  it("answers 429 with retry-after once 600 calls a minute are used", async () => {
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    // A stranger's calls don't use any of them up.
    const wrong = bearer(runnerToken());
    for (let i = 0; i < 601; i++) expect(() => requireRunner(wrong)).toThrow("invalid_token");
    for (let i = 0; i < 599; i++) take("runner", now, 600);
    expect(await answer(bearer(token))).toEqual({ status: 200 });
    expect(await answer(bearer(token))).toMatchObject({ status: 429, error: "rate_limited", retryAfter: "1" });
  });
});

const WS = SEED_WORKSPACE_ID;
const OWNER = "demo-omar";
const WEBSITE = "r4x8b3nf6a";
const STORE = "d289ftm4io";
const MIN = 60_000;
const DAY = 86_400_000;

describe.skipIf(!hasDb)("claiming a run", () => {
  const db = () => getDb();
  const events: (Routed & { ws: string })[] = [];
  const told = (type: string) => events.filter((e) => e.event.type === type).map((e) => e.event.id);

  const report = (over: Partial<ClaimBody> = {}): ClaimBody => ({ version: "1", want: 1, login: { ok: true, endsAt: null }, usage: null, ...over });
  const claim = async (now?: Date) => (await claimRun(report(), now)).run;
  async function addTask(over: Partial<typeof schema.tasks.$inferInsert> = {}) {
    const id = createId();
    await db().insert(schema.tasks).values({ id, workspaceId: WS, projectId: WEBSITE, name: "Homepage copy", status: "progress", priority: "Normal", ...over });
    return id;
  }
  /** A due run, on a task of its own unless `over` names one. */
  async function addRun(over: Partial<typeof schema.aiRuns.$inferInsert> = {}, task: Partial<typeof schema.tasks.$inferInsert> = {}) {
    const id = createId();
    const taskId = over.taskId ?? (await addTask(task));
    await db().insert(schema.aiRuns).values({ id, workspaceId: WS, projectId: WEBSITE, taskId, statusId: "progress", state: "queued", startedBy: OWNER, nextAt: new Date(0), ...over });
    return id;
  }
  const run = async (id: string) => (await db().select().from(schema.aiRuns).where(eq(schema.aiRuns.id, id)))[0];
  const patchRun = (id: string, set: Partial<typeof schema.aiRuns.$inferInsert>) => db().update(schema.aiRuns).set(set).where(eq(schema.aiRuns.id, id));
  const patchWorkflow = (set: Partial<typeof schema.projectWorkflows.$inferInsert>) => db().update(schema.projectWorkflows).set(set);
  const patchStage = (statusId: string, set: Partial<typeof schema.workflowStages.$inferInsert>) => db().update(schema.workflowStages).set(set).where(eq(schema.workflowStages.statusId, statusId));
  async function mutate(name: string, body: unknown, headers = new Headers()) {
    const member = (await membershipFor(OWNER, "noor-studio"))!;
    return executeMutation(MUTATIONS[name], { user: { id: OWNER, email: "", name: "", image: null }, member, headers }, body);
  }
  const save = ({ project = {}, progress = {} }: { project?: object; progress?: object } = {}) =>
    mutate("workflow.save", {
      projectId: WEBSITE,
      enabled: true,
      statuses: DEFAULT_STATUSES,
      project: { instruction: "", model: null, dailyRunLimit: 20, shell: false, network: "restricted", repoUrl: null, ...project },
      stages: DEFAULT_STATUSES.map((s) => ({ statusId: s.id, mode: s.id === "progress" || s.id === "review" ? "ai" : "manual", instruction: "", approveBefore: false, approveAfter: false, model: null, limits: {}, ...(s.id === "progress" ? progress : {}) })),
    });

  beforeAll(() => setPublisher((ws, evs) => events.push(...evs.map((e) => ({ ...e, ws })))));
  beforeEach(async () => {
    process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
    resetTokenLimits();
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    await db().delete(schema.aiRunnerStatus);
    await db().update(schema.projects).set({ statuses: DEFAULT_STATUSES }).where(eq(schema.projects.id, WEBSITE));
    await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: WS, enabled: true });
    await db().insert(schema.workflowStages).values(["progress", "review"].map((statusId) => ({ projectId: WEBSITE, workspaceId: WS, statusId, mode: "ai" })));
    events.length = 0;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    delete process.env.RUNNER_TOKEN_HASH;
    setPublisher(undefined);
    await db().delete(schema.aiRunnerStatus);
  });

  it("gives the run under a new lease and tells the task's project", async () => {
    const taskId = await addTask();
    const id = await addRun({ taskId, waitReason: "retry" });
    const now = new Date();
    const job = (await claim(now))!;
    expect(job).toMatchObject({ id, attempt: 1, nextSeq: 1, workspaceId: WS, projectId: WEBSITE, taskId, name: "Homepage copy · In Progress", sessionId: null, remoteSessionId: null });
    expect(job.lease).toMatch(/^[\w-]{43}$/);
    expect(await run(id)).toMatchObject({ state: "running", attempt: 1, leaseToken: job.lease, leaseUntil: new Date(now.getTime() + MIN), startedAt: now, waitReason: null, config: job.config });
    expect(events).toEqual([
      { ws: WS, event: { type: "settings", id: WS, op: "upd" }, to: "workspace" },
      { ws: WS, event: { type: "task", id: taskId, op: "upd" }, to: { places: [{ type: "project", id: WEBSITE }] } },
    ]);
    expect(await claim(now)).toBeNull();
  });

  it("takes the most urgent task first, then the oldest run", async () => {
    const at = (min: number) => ({ createdAt: new Date(Date.now() - min * MIN) });
    const low = await addRun(at(50), { priority: "Low" });
    const normal = await addRun(at(40));
    const high = await addRun(at(10), { priority: "High" });
    const older = await addRun(at(20), { priority: "High" });
    const urgent = await addRun(at(1), { priority: "Urgent" });
    const medium = await addRun(at(5), { priority: "Medium" });
    const other = await addRun(at(60), { priority: "Someday" });
    const got: string[] = [];
    for (let job = await claim(); job; job = await claim()) got.push(job.id);
    expect(got).toEqual([urgent, older, high, medium, normal, low, other]);
  });

  it("leaves runs that aren't due, whose task moved on or was deleted, or whose stage is manual or off", async () => {
    await addRun({ nextAt: new Date(Date.now() + MIN) });
    await addRun({}, { status: "review" });
    await addRun({}, { deletedAt: new Date() });
    await addRun({ statusId: "todo" }, { status: "todo" });
    await addRun({ projectId: STORE }, { projectId: STORE });
    await addRun({ state: "awaiting_start" });
    expect(await claim()).toBeNull();
    const id = await addRun();
    await patchWorkflow({ enabled: false });
    expect(await claim()).toBeNull();
    await patchWorkflow({ enabled: true });
    await patchStage("progress", { mode: "manual" });
    expect(await claim()).toBeNull();
    await patchStage("progress", { mode: "ai" });
    await db().update(schema.workspaces).set({ deletedAt: new Date() }).where(eq(schema.workspaces.id, WS));
    expect(await claim()).toBeNull();
    await db().update(schema.workspaces).set({ deletedAt: null }).where(eq(schema.workspaces.id, WS));
    expect((await claim())?.id).toBe(id);
  });

  it("keeps a task's next run waiting while a cancelled one still holds its lease", async () => {
    const taskId = await addTask();
    const until = new Date(Date.now() + MIN);
    await addRun({ taskId, state: "canceled", leaseToken: "old", leaseUntil: until });
    const next = await addRun({ taskId });
    expect(await claim()).toBeNull();
    expect((await claim(new Date(until.getTime() + 1)))?.id).toBe(next);
  });

  it("builds the settings from stage over project over defaults, and keeps them for the whole run", async () => {
    await patchWorkflow({ instruction: "House style", model: "opus", network: "open" });
    await patchStage("progress", { instruction: "Write it", approveAfter: true, limits: { turns: 10 } });
    await patchStage("review", { model: "haiku" });
    const id = await addRun();
    const { config } = (await claim())!;
    expect(config).toEqual({
      stage: { id: "progress", name: "In Progress" },
      projectInstruction: "House style",
      stageInstruction: "Write it",
      model: "opus",
      limits: { turns: 10, minutes: 30, usd: 5 },
      approveAfter: true,
      network: "open",
      shell: false,
    });
    await patchWorkflow({ instruction: "New style", model: null });
    await patchStage("progress", { instruction: "Rewrite it", limits: {} });
    const { startedAt } = await run(id);
    await patchRun(id, { state: "queued", leaseUntil: null });
    expect(await claim()).toMatchObject({ id, attempt: 2, config });
    expect((await run(id)).startedAt).toEqual(startedAt);
    await addRun({ statusId: "review" }, { status: "review" });
    expect((await claim())!.config).toMatchObject({ stage: { id: "review", name: "In Review" }, model: "haiku", limits: { turns: 60, minutes: 30, usd: 5 } });
    await addRun();
    expect((await claim())!.config.model).toBe("sonnet");
  });

  it("says how to go on: start, resume, answer or changes, and a decision only once", async () => {
    const id = await addRun();
    const next = async () => {
      await patchRun(id, { state: "queued", leaseUntil: null });
      const job = (await claim())!;
      return [job.next.kind, job.next.text, job.nextSeq];
    };
    const decide = (state: string, over: Partial<typeof schema.aiRunRequests.$inferInsert>, ago: number) =>
      db().insert(schema.aiRunRequests).values({ id: createId(), runId: id, workspaceId: WS, kind: "input", state, decidedAt: new Date(Date.now() - ago), ...over });
    const event = (seq: number, ago: number) => db().insert(schema.aiRunEvents).values({ runId: id, seq, kind: "note", payload: { text: "x" }, createdAt: new Date(Date.now() - ago) });

    expect(await next()).toEqual(["start", "", 1]);
    await decide("approved", { kind: "start" }, 9 * MIN);
    expect(await next()).toEqual(["start", "", 1]);
    await patchRun(id, { sessionId: "s1" });
    await event(1, 8 * MIN);
    expect(await next()).toEqual(["resume", "Continue from where you left off.", 2]);
    await decide("answered", { payload: { questions: ["Which tone?", "How long?"] }, response: "Friendly, one page" }, 7 * MIN);
    const answer = ["answer", "1. Which tone?\n2. How long?\n\nAnswer:\nFriendly, one page", 2];
    expect(await next()).toEqual(answer);
    // The attempt that got it was lost before it did anything.
    expect(await next()).toEqual(answer);
    await event(2, 6 * MIN);
    expect(await next()).toEqual(["resume", "Continue from where you left off.", 3]);
    await decide("changes", { kind: "result", response: "Shorter" }, 5 * MIN);
    expect(await next()).toEqual(["changes", "Shorter", 3]);
    await db().insert(schema.aiRunRequests).values({ id: createId(), runId: id, workspaceId: WS, kind: "input", state: "canceled" });
    expect(await next()).toEqual(["changes", "Shorter", 3]);
  });

  describe("the daily limit", () => {
    /** 01:00 on 11 December in Dhaka (UTC+6), whose day began at 18:00 UTC. */
    const NOW = new Date("2026-12-10T19:00:00Z");
    beforeEach(async () => {
      await db().update(schema.workspaces).set({ timezone: "Asia/Dhaka" }).where(eq(schema.workspaces.id, WS));
      await patchWorkflow({ dailyRunLimit: 1 });
    });

    it("counts the workspace's own day, and waits until its next midnight", async () => {
      await addRun({ state: "succeeded", startedAt: new Date("2026-12-10T17:30:00Z") });
      const [first, second, third] = [await addRun(), await addRun(), await addRun()];
      expect((await claim(NOW))?.id).toBe(first);
      events.length = 0;
      expect(await claim(NOW)).toBeNull();
      const midnight = new Date("2026-12-11T18:00:00Z");
      for (const id of [second, third]) expect(await run(id)).toMatchObject({ state: "queued", waitReason: "daily_limit", nextAt: midnight, attempt: 0, startedAt: null, config: null });
      expect(told("task").sort()).toEqual([(await run(second)).taskId, (await run(third)).taskId].sort());
      expect(await claim(new Date(midnight.getTime() - 1))).toBeNull();
      expect((await claim(midnight))?.id).toBe(second);
      expect(await run(second)).toMatchObject({ waitReason: null });
    });

    it("is each project's own", async () => {
      await db().insert(schema.projectWorkflows).values({ projectId: STORE, workspaceId: WS, enabled: true });
      await db().insert(schema.workflowStages).values({ projectId: STORE, workspaceId: WS, statusId: "progress", mode: "ai" });
      await addRun({ state: "succeeded", startedAt: NOW });
      await addRun({}, { priority: "Urgent" });
      const other = await addRun({ projectId: STORE }, { projectId: STORE });
      expect((await claim(NOW))?.id).toBe(other);
    });

    it("doesn't hold or count a resumed run", async () => {
      const yesterday = new Date(NOW.getTime() - DAY);
      const [resumed, fresh, late] = [await addRun({ startedAt: yesterday, attempt: 1 }), await addRun(), await addRun({ startedAt: yesterday, attempt: 1 })];
      expect((await claim(NOW))?.id).toBe(resumed);
      expect((await claim(NOW))?.id).toBe(fresh);
      expect((await claim(NOW))?.id).toBe(late);
    });

    it("waits until 01:00 when the clocks go forward at midnight", async () => {
      // In Santiago 6 September 2026 begins at 01:00; this is 23:30 the day before.
      const now = new Date("2026-09-06T03:30:00Z");
      await db().update(schema.workspaces).set({ timezone: "America/Santiago" }).where(eq(schema.workspaces.id, WS));
      await addRun({ state: "succeeded", startedAt: new Date(now.getTime() - MIN) });
      const id = await addRun();
      expect(await claim(now)).toBeNull();
      expect((await run(id)).nextAt).toEqual(new Date("2026-09-06T04:00:00Z"));
    });

    it("lets the waiting runs go once the workflow is saved", async () => {
      await addRun({ state: "succeeded", startedAt: new Date() });
      const id = await addRun();
      const usage = await addRun({ waitReason: "usage_limit", nextAt: new Date(Date.now() + MIN) });
      expect(await claim()).toBeNull();
      expect((await run(id)).waitReason).toBe("daily_limit");
      events.length = 0;
      await save({ project: { dailyRunLimit: 2 } });
      expect(await run(id)).toMatchObject({ state: "queued", waitReason: null });
      expect(told("task")).toEqual([(await run(id)).taskId]);
      expect((await run(usage)).waitReason).toBe("usage_limit");
      expect((await claim())?.id).toBe(id);
    });
  });

  describe("the runner's state", () => {
    const status = async () => (await db().select().from(schema.aiRunnerStatus))[0];
    const window = (percent: number | null, resetsAt: string | null, name = "five_hour") => ({ window: name, percent, resetsAt });
    const soon = new Date(Date.now() + 60 * MIN).toISOString();
    const later = new Date(Date.now() + 90 * MIN).toISOString();

    it("claims at 84% and not at 85%, until the last full window resets", async () => {
      const [a, b] = [await addRun(), await addRun()];
      expect(await claimRun(report({ usage: [window(84, soon)] }))).toMatchObject({ run: { id: a }, pausedUntil: null });
      const usage = [window(85, soon), window(99, later, "seven_day"), window(20, null, "other")];
      expect(await claimRun(report({ usage }))).toEqual({ run: null, pausedUntil: later, remove: [] });
      expect(await status()).toMatchObject({ state: "limit", pausedUntil: new Date(later), usage });
      // Unknown: the last value counts, until its reset.
      expect((await claimRun(report())).run).toBeNull();
      expect(await status()).toMatchObject({ state: "limit", usage });
      expect((await claimRun(report(), new Date(Date.parse(later) + 1))).run?.id).toBe(b);
      expect(await status()).toMatchObject({ state: "ok", pausedUntil: null });
    });

    it("goes on when a full window has no reset time, or one that passed", async () => {
      await addRun();
      const usage = [window(100, null), window(100, new Date(Date.now() - 1).toISOString()), window(null, soon)];
      expect(await claimRun(report({ usage }))).toMatchObject({ run: {}, pausedUntil: null });
    });

    it("gives nothing without a login or a free place, and saves the report", async () => {
      await addRun();
      const now = new Date();
      expect(await claimRun(report({ version: "1.2.3", login: { ok: false, endsAt: soon }, usage: [window(90, soon)] }), now)).toEqual({ run: null, pausedUntil: null, remove: [] });
      expect(await status()).toMatchObject({ id: "runner", state: "login", version: "1.2.3", login: { ok: false, endsAt: soon }, lastSeen: now });
      expect((await claimRun(report({ want: 0, usage: [] }))).run).toBeNull();
      expect((await status()).state).toBe("ok");
    });

    it("tells each workspace with a workflow that is on, only when the state changes", async () => {
      const [off, gone] = ["runner-ws-off", "runner-ws-gone"];
      for (const id of [off, gone]) {
        await db().insert(schema.workspaces).values({ id, slug: id, name: id, ownerId: OWNER, deletedAt: id === gone ? new Date() : null });
        await db().insert(schema.spaces).values({ id: `${id}-s`, workspaceId: id, name: "S", position: 0 });
        await db().insert(schema.projects).values({ id: `${id}-p`, workspaceId: id, spaceId: `${id}-s`, name: "P", position: 0 });
        await db().insert(schema.projectWorkflows).values({ projectId: `${id}-p`, workspaceId: id, enabled: id === gone });
      }
      try {
        await claimRun(report());
        await claimRun(report());
        expect(events).toEqual([{ ws: WS, event: { type: "settings", id: WS, op: "upd" }, to: "workspace" }]);
        await claimRun(report({ login: { ok: false, endsAt: null } }));
        expect(told("settings")).toEqual([WS, WS]);
      } finally {
        await db().delete(schema.workspaces).where(inArray(schema.workspaces.id, [off, gone]));
      }
    });
  });

  it("names the folders that may go", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const day = (days: number) => ago(days).toISOString().slice(0, 10);
    const gone = createId();
    const go = [await addTask({ deletedAt: ago(31) }), await addTask({ status: "done", completedAt: day(31) })];
    const stay = [
      await addTask(),
      await addTask({ deletedAt: ago(29) }),
      await addTask({ status: "done", completedAt: day(29) }),
      await addTask({ status: "done" }),
      // Reopened.
      await addTask({ completedAt: day(31) }),
      await addTask({ deletedAt: ago(31) }),
    ];
    await addRun({ taskId: stay[5], state: "awaiting_input" });
    await addRun({ taskId: go[0], state: "canceled" });
    const { remove } = await claimRun(report({ want: 0, folders: [gone, ...stay, ...go] }), now);
    expect(remove.sort()).toEqual([gone, ...go].sort());
  });

  describe("beside other changes", () => {
    /** Until `n` requests wait for a lock. */
    const waiting = (n: number) =>
      vi.waitFor(async () => {
        const { rows } = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        expect(rows[0].n).toBe(n);
      }, { timeout: 10_000 });
    /** Starts `change` and stops it at its audit row: all it writes to the workflow is written, not committed. Then runs `meanwhile`. */
    async function heldAtAudit(change: () => Promise<unknown>, meanwhile: () => Promise<void>) {
      let changing: Promise<unknown> | undefined;
      await db().transaction(async (tx) => {
        await tx.execute(sql`lock table audit_log in share mode`);
        changing = change();
        await waiting(1);
        await meanwhile();
      });
      await changing;
    }
    /** Starts a claim and stops it once it has its run (at `stop`), then starts `change`, which has to wait. */
    async function behindClaim(change: () => Promise<unknown>, stop = sql`lock table ai_run_events in access exclusive mode`) {
      let both: [ReturnType<typeof claim>, Promise<unknown>] | undefined;
      await db().transaction(async (tx) => {
        await tx.execute(stop);
        const claiming = claim();
        await waiting(1);
        both = [claiming, change()];
        await waiting(2);
      });
      return (await Promise.all(both!))[0];
    }

    it("parallel claims never get the same run", async () => {
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) ids.push(await addRun());
      const got = (await Promise.all(Array.from({ length: 9 }, () => claim()))).flatMap((j) => (j ? [j] : []));
      expect(new Set(got.map((j) => j.id)).size).toBe(got.length);
      expect(new Set(got.map((j) => j.lease)).size).toBe(got.length);
      for (let job = await claim(); job; job = await claim()) got.push(job);
      expect(got.map((j) => j.id).sort()).toEqual(ids.sort());
      for (const id of ids) expect((await run(id)).attempt).toBe(1);
    });

    it("a claim passes over a run another claim has, without waiting", async () => {
      const [first, second] = [await addRun(), await addRun()];
      let other: Awaited<ReturnType<typeof claim>> = null;
      const got = await behindClaim(async () => {
        // Reads the events too, so it stops there with the second run.
        other = await claim();
      });
      expect([got?.id, other!.id]).toEqual([first, second]);
    });

    it.each<[string, (taskId: string) => Promise<unknown>]>([
      ["the task moving on", (id) => mutate("task.update", { id, patch: { status: "todo" } })],
      ["the task's deletion", (id) => mutate("task.delete", { id })],
      ["the stage turning manual", () => save({ progress: { mode: "manual" } })],
      ["the status leaving the list", () => mutate("statuses.set", { placeType: "project", placeId: WEBSITE, statuses: DEFAULT_STATUSES.filter((s) => s.id !== "progress") })],
      ["the workspace's deletion", async () => mutate("workspace.delete", { confirm: "noor-studio" }, new Headers({ cookie: await cookieFor(OWNER) }))],
    ])("%s waits for the claim, then cancels its run and keeps the lease", async (_what, change) => {
      const taskId = await addTask();
      const id = await addRun({ taskId });
      const job = await behindClaim(() => change(taskId));
      expect(job?.id).toBe(id);
      expect(await run(id)).toMatchObject({ state: "canceled", leaseToken: job!.lease, leaseUntil: expect.any(Date) });
    });

    it("a claim doesn't wait for a task change that is cancelling the run, and doesn't get it", async () => {
      const taskId = await addTask();
      const id = await addRun({ taskId });
      await db().insert(schema.aiRunRequests).values({ id: createId(), runId: id, workspaceId: WS, kind: "input" });
      let change: Promise<unknown> | undefined;
      await db().transaction(async (tx) => {
        // The change stops here: it has the run already.
        await tx.select({ id: schema.aiRunRequests.id }).from(schema.aiRunRequests).for("update");
        change = mutate("task.update", { id: taskId, patch: { status: "todo" } });
        await waiting(1);
        expect(await claim()).toBeNull();
      });
      await change;
      expect(await claim()).toBeNull();
      expect(await run(id)).toMatchObject({ state: "canceled", attempt: 0 });
    });

    it("a claim passes over a project whose workflow is being saved, then uses what was saved", async () => {
      const id = await addRun();
      await heldAtAudit(() => save({ progress: { instruction: "New" } }), async () => expect(await claim()).toBeNull());
      expect(await claim()).toMatchObject({ id, config: { stageInstruction: "New" } });
    });

    it("a run isn't left waiting for tomorrow by a limit that is being raised", async () => {
      await patchWorkflow({ dailyRunLimit: 1 });
      await addRun({ state: "succeeded", startedAt: new Date() });
      const id = await addRun();
      // The claim has seen the old limit, and stops before it puts the run off.
      expect(await behindClaim(() => save({ project: { dailyRunLimit: 2 } }), sql`lock table ai_runs in share mode`)).toBeNull();
      expect(await run(id)).toMatchObject({ waitReason: null });
      expect((await claim())?.id).toBe(id);
    });

    it("claims, task changes, saves and both jobs at once: nothing fails, one active run per task at most", async () => {
      const tasks: string[] = [];
      for (let i = 0; i < 5; i++) tasks.push(await addTask({ status: "todo" }));
      for (let round = 0; round < 6; round++) {
        const status = round % 2 ? "todo" : "progress";
        await Promise.all([
          ...tasks.map((id) => mutate("task.update", { id, patch: { status } })),
          claim(),
          claim(),
          save({ project: { dailyRunLimit: 1 + round } }),
          sweepRuns(WS),
          // Every lease has run out by then.
          requeueRuns(WS, new Date(Date.now() + 5 * MIN), 90),
        ]);
        const active = await db().select({ taskId: schema.aiRuns.taskId }).from(schema.aiRuns).where(inArray(schema.aiRuns.state, [...ACTIVE_STATES]));
        expect(active.map((r) => r.taskId).sort()).toEqual(status === "todo" ? [] : [...tasks].sort());
      }
    });
  });

  describe("POST /api/runner/claim", () => {
    const token = runnerToken();
    beforeEach(() => {
      process.env.RUNNER_TOKEN_HASH = hex(token);
    });
    const post = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${token}` }) =>
      claimRoute.POST(new Request("https://tasky.test/api/runner/claim", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }));

    it("answers the runner only", async () => {
      const id = await addRun();
      expect((await post(report(), {})).status).toBe(401);
      expect((await run(id)).state).toBe("queued");
      const res = await post(report());
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toMatchObject({ run: { id }, pausedUntil: null, remove: [] });
      delete process.env.RUNNER_TOKEN_HASH;
      expect((await post(report())).status).toBe(404);
    });

    it("answers 400 to a body that doesn't match, and saves nothing of it", async () => {
      for (const body of ["{", "null", { ...report(), extra: 1 }, report({ want: 11 }), report({ usage: [{ window: "w", percent: 101, resetsAt: null }] }), "x".repeat(300 * 1024)]) {
        const res = await post(body);
        expect([res.status, await res.json()]).toEqual([400, { error: "invalid" }]);
      }
      expect(await db().select().from(schema.aiRunnerStatus)).toEqual([]);
    });

    it("logs ids and timing, never the lease or the instructions, also when it fails", async () => {
      const lines: string[] = [];
      for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
      await patchStage("progress", { instruction: "Top secret step" });
      const id = await addRun();
      const { run: job } = (await (await post(report())).json()) as { run: { lease: string } };
      expect(lines.join("\n")).toContain(id);
      await addRun();
      await db().execute(sql`alter table ai_runs add constraint runner_test_fail check (state <> 'running') not valid`);
      try {
        const res = await post(report());
        expect([res.status, await res.json()]).toEqual([500, { error: "server_error" }]);
      } finally {
        await db().execute(sql`alter table ai_runs drop constraint runner_test_fail`);
      }
      expect(lines.join("\n")).toContain("23514");
      expect(lines.join("\n")).not.toMatch(/secret|Homepage/);
      expect(lines.join("\n")).not.toContain(job.lease);
    });
  });
});

afterAll(closePool);

it("keeps runner tokens out of logs", () => {
  const token = runnerToken();
  expect(redact(`claim failed for ${token} twice`)).toBe("claim failed for [token] twice");
  expect(redact("tskr_abc")).toBe("[token]");
});
