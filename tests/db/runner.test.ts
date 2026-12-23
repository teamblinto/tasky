// The AI runner's side of Tasky, against real Postgres and the parity seed.
// Its sign-in (docs/security.md §8.15): off without RUNNER_TOKEN_HASH, one
// bearer token checked against one or two hashes, no other credential
// accepted, rate limited. Every token here is made by the test.
// Its claim (server/runs.ts): which run it gets and with what, the daily
// limit, the runner's own state, and claims beside other changes.
// A run's events: saved once under the lease, the lease itself, what is told
// to whom, and batches beside other changes.
// Its task and files (with an S3-compatible bucket): a run reads its own task
// and saves its outputs there, and reaches nothing else.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";
import { ATTACHMENT_LIMIT } from "@/lib/files";
import type { ClaimBody, EventsBody, RunEvent, TaskForRun, UsageReport } from "@/lib/runner";
import { DEFAULT_STATUSES } from "@/lib/tasks";
import { ACTIVE_STATES } from "@/lib/workflow";
import type { Routed } from "@/server/events";
import { redact } from "@/server/log";
import { objectsOf } from "./bucketObjects";

const hasDb = !!process.env.DATABASE_URL;
const hasS3 = !!process.env.S3_ENDPOINT;
if (process.env.REQUIRE_DB === "1" && (!hasDb || !hasS3)) throw new Error("REQUIRE_DB=1 but DATABASE_URL or S3_ENDPOINT is not set");

Object.assign(process.env, {
  BETTER_AUTH_URL: "https://tasky.test",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

const { getAuth } = await import("@/server/auth");
const { hashToken, resetTokenLimits, take } = await import("@/server/apiTokens");
const { requireRunner } = await import("@/server/runnerAuth");
const { claimRun, requeueRuns, resetLoginNotes, saveEvents } = await import("@/server/runs");
const { runEventsPurge } = await import("@/server/jobs/daily");
const { sweepRuns } = await import("@/server/runState");
const { setPublisher } = await import("@/server/events");
const { executeMutation } = await import("@/server/mutation");
const { MUTATIONS } = await import("@/server/mutations");
const { membershipFor } = await import("@/server/policy");
const claimRoute = await import("@/app/api/runner/claim/route");
const eventsRoute = await import("@/app/api/runner/runs/[id]/events/route");
const taskRoute = await import("@/app/api/runner/runs/[id]/task/route");
const filesRoute = await import("@/app/api/runner/runs/[id]/files/route");
const downloadRoute = await import("@/app/api/files/[id]/route");
const { fileKey, putObject } = await import("@/server/bucket");
const { loadTaskDetail } = await import("@/server/taskDetail");
const { loadInbox } = await import("@/server/inbox");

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

  /** Until `n` requests wait for a lock. */
  const waiting = (n: number) =>
    vi.waitFor(async () => {
      const { rows } = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      expect(rows[0].n).toBe(n);
    }, { timeout: 10_000 });

  beforeAll(() => setPublisher((ws, evs) => events.push(...evs.map((e) => ({ ...e, ws })))));
  beforeEach(async () => {
    process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
    resetTokenLimits();
    resetLoginNotes();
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
      { ws: WS, event: { type: "run", id, op: "upd" }, to: { places: [{ type: "project", id: WEBSITE }] } },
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

  it.each([
    ["open", "restricted", "restricted"],
    ["restricted", "open", "restricted"],
  ])("claims a run saved with network %s as %s becomes %s: a setting only ever gets stricter", async (before, now, got) => {
    await patchWorkflow({ network: before });
    const id = await addRun();
    const { config } = (await claim())!;
    await patchWorkflow({ network: now });
    await patchRun(id, { state: "queued", leaseUntil: null });
    expect((await claim())!.config).toEqual({ ...config, network: got });
    expect((await run(id)).config).toEqual({ ...config, network: got });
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
      expect(told("run").sort()).toEqual([second, third].sort());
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
      // An open run panel reads the run again.
      expect(told("run")).toEqual([id]);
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

  describe("the notes about the runner's login", () => {
    const NOW = new Date("2026-12-22T12:00:00Z");
    const HOUR = 60 * MIN;
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    const LOST = "Claude needs to be signed in again on the runner. Runs are waiting.";
    const soon = (date: string) => `Claude's sign-in on the runner ends on ${date}. Sign in again before then.`;
    const call = (now: Date, login: Partial<ClaimBody["login"]> = {}) => claimRun(report({ want: 0, login: { ok: true, endsAt: null, ...login } }), now);
    const notes = async (workspaceId = WS) =>
      (await db().select().from(schema.notifications).where(and(eq(schema.notifications.workspaceId, workspaceId), eq(schema.notifications.kind, "runner"))).orderBy(schema.notifications.seq)).map(
        (n) => ({ to: n.recipientId, pre: (n.parts as { pre: string }).pre, key: n.dedupeKey }),
      );
    const OTHER = "runner-ws-two";
    /** A second workspace of the same owner, with a workflow that is on. */
    async function secondWorkspace() {
      await db().insert(schema.workspaces).values({ id: OTHER, slug: OTHER, name: OTHER, ownerId: OWNER });
      await db().insert(schema.memberships).values({ workspaceId: OTHER, userId: OWNER, email: "two@example.com", role: "owner", status: "active" });
      await db().insert(schema.spaces).values({ id: `${OTHER}-s`, workspaceId: OTHER, name: "S", position: 0 });
      await db().insert(schema.projects).values({ id: `${OTHER}-p`, workspaceId: OTHER, spaceId: `${OTHER}-s`, name: "P", position: 0 });
      await db().insert(schema.projectWorkflows).values({ projectId: `${OTHER}-p`, workspaceId: OTHER, enabled: true });
    }
    afterEach(() => db().delete(schema.workspaces).where(eq(schema.workspaces.id, OTHER)));

    it("tells the owner 7 days ahead and not 8, once", async () => {
      const endsAt = new Date(NOW.getTime() + 23 * DAY).toISOString();
      await call(at(15 * DAY), { endsAt });
      expect(await notes()).toEqual([]);
      events.length = 0;
      await call(at(16 * DAY), { endsAt });
      const sent = [{ to: OWNER, pre: soon("Jan 14"), key: `runner-login:${WS}:2027-01-14` }];
      expect(await notes()).toEqual(sent);
      expect(events).toContainEqual({ ws: WS, event: { type: "inbox", id: OWNER, op: "new" }, to: { userId: OWNER } });
      const [row] = await db().select().from(schema.notifications).where(eq(schema.notifications.kind, "runner"));
      expect(row).toMatchObject({ actorId: null, taskId: null, parts: { pre: soon("Jan 14") } });
      await call(at(16 * DAY + 5000), { endsAt });
      await call(at(17 * DAY), { endsAt });
      resetLoginNotes(); // The app restarted.
      await call(at(18 * DAY), { endsAt });
      expect(await notes()).toEqual(sent);
    });

    it("says the day as the owner reads dates, in the workspace's time zone", async () => {
      await db().update(schema.workspaces).set({ timezone: "Asia/Dhaka" }).where(eq(schema.workspaces.id, WS));
      await db().update(schema.memberships).set({ profile: { dateFmt: "dmy" } }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, OWNER)));
      await call(NOW, { endsAt: "2026-12-26T20:00:00Z" });
      expect(await notes()).toEqual([{ to: OWNER, pre: soon("27 Dec"), key: `runner-login:${WS}:2026-12-27` }]);
    });

    it("says nothing for a login without an end, or with one that passed", async () => {
      await call(NOW);
      await call(at(5000), { endsAt: at(-DAY).toISOString() });
      await call(at(10_000), { endsAt: NOW.toISOString() });
      expect(await notes()).toEqual([]);
    });

    it("says a lost login once a day of the workspace, and only that", async () => {
      await db().update(schema.workspaces).set({ timezone: "Asia/Dhaka" }).where(eq(schema.workspaces.id, WS));
      const lost = { ok: false, endsAt: at(DAY).toISOString() };
      await call(NOW, lost);
      await call(at(5000), lost);
      await call(at(2 * HOUR), lost);
      const today = [{ to: OWNER, pre: LOST, key: `runner-login-lost:${WS}:2026-12-22` }];
      expect(await notes()).toEqual(today);
      // 00:00 on 23 December in Dhaka.
      await call(at(6 * HOUR), lost);
      expect(await notes()).toEqual([...today, { to: OWNER, pre: LOST, key: `runner-login-lost:${WS}:2026-12-23` }]);
    });

    it("tells no workspace without a workflow, and tells one within an hour of its first", async () => {
      await patchWorkflow({ enabled: false });
      await call(NOW, { ok: false });
      expect(await notes()).toEqual([]);
      await patchWorkflow({ enabled: true });
      await db().update(schema.projects).set({ deletedAt: NOW }).where(eq(schema.projects.id, WEBSITE));
      await call(at(HOUR), { ok: false });
      expect(await notes()).toEqual([]);
      await db().update(schema.projects).set({ deletedAt: null }).where(eq(schema.projects.id, WEBSITE));
      // Looked less than an hour ago.
      await call(at(2 * HOUR - 1), { ok: false });
      expect(await notes()).toEqual([]);
      await call(at(2 * HOUR), { ok: false });
      expect(await notes()).toHaveLength(1);
    });

    it("looks again at once when the login changes", async () => {
      await patchWorkflow({ enabled: false });
      await call(NOW, { ok: false });
      await call(at(5000));
      await patchWorkflow({ enabled: true });
      await call(at(10_000), { ok: false });
      expect(await notes()).toHaveLength(1);
    });

    it("keeps a note that was cleared and deleted gone, and sends it only once", async () => {
      await call(NOW, { ok: false });
      const member = (await membershipFor(OWNER, "noor-studio"))!;
      const mine = async () => (await loadInbox(undefined, member)).filter((n) => n.runner);
      const [{ id }] = await mine();
      await mutate("inbox.mark", { ids: [id], cleared: true });
      await mutate("inbox.deleteCleared", {});
      expect(await mine()).toEqual([]);
      // Not even by its id.
      await mutate("inbox.mark", { ids: [id], read: false, cleared: false });
      expect(await mine()).toEqual([]);
      const [row] = await db().select().from(schema.notifications).where(eq(schema.notifications.id, id));
      expect(row.clearedAt).not.toBeNull();
      events.length = 0;
      await call(at(HOUR), { ok: false });
      resetLoginNotes();
      await call(at(2 * HOUR), { ok: false });
      expect(told("inbox")).toEqual([]);
      expect(await mine()).toEqual([]);
    });

    it("takes a moving end of the login for the same report", async () => {
      await call(NOW, { ok: false, endsAt: at(DAY).toISOString() });
      await db().update(schema.workspaces).set({ ownerId: "demo-amina" }).where(eq(schema.workspaces.id, WS));
      // Lost: the end says nothing.
      await call(at(5000), { ok: false, endsAt: at(2 * DAY).toISOString() });
      await call(at(10_000), { ok: false });
      expect((await notes()).map((n) => n.to)).toEqual([OWNER]);
      await call(at(15_000), { endsAt: at(DAY).toISOString() });
      await db().update(schema.workspaces).set({ ownerId: OWNER }).where(eq(schema.workspaces.id, WS));
      // The same day.
      await call(at(20_000), { endsAt: at(DAY + 5000).toISOString() });
      expect((await notes()).map((n) => n.to)).toEqual([OWNER, "demo-amina"]);
    });

    it("tells nobody of a deleted workspace", async () => {
      await db().update(schema.workspaces).set({ deletedAt: NOW }).where(eq(schema.workspaces.id, WS));
      await call(NOW, { ok: false });
      expect(await notes()).toEqual([]);
    });

    it("tells no owner whose membership isn't active", async () => {
      await db().update(schema.memberships).set({ status: "invited" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, OWNER)));
      await call(NOW, { ok: false });
      expect(await notes()).toEqual([]);
    });

    it("tells a new owner", async () => {
      await call(NOW, { ok: false });
      await db().update(schema.workspaces).set({ ownerId: "demo-amina" }).where(eq(schema.workspaces.id, WS));
      await call(at(HOUR), { ok: false });
      expect((await notes()).map((n) => n.to)).toEqual([OWNER, "demo-amina"]);
    });

    it("gives one person who owns two workspaces a note in each, whatever they switched off", async () => {
      await secondWorkspace();
      await db().update(schema.memberships).set({ profile: { notif: { assign: false, status: false, due: false, mention: false, comment: false, sprint: false, approval: false } } }).where(eq(schema.memberships.userId, OWNER));
      await call(NOW, { ok: false });
      expect((await notes()).map((n) => n.to)).toEqual([OWNER]);
      expect((await notes(OTHER)).map((n) => n.to)).toEqual([OWNER]);
    });

    it("gives the run even when the note can't be saved, and sends it a minute later", async () => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const id = await addRun();
      await db().execute(sql`alter table notifications add constraint runner_test_fail check (kind <> 'runner') not valid`);
      try {
        expect((await claimRun(report({ login: { ok: true, endsAt: at(DAY).toISOString() } }), NOW)).run?.id).toBe(id);
        expect(await notes()).toEqual([]);
      } finally {
        await db().execute(sql`alter table notifications drop constraint runner_test_fail`);
      }
      await call(at(MIN - 1), { endsAt: at(DAY).toISOString() });
      expect(await notes()).toEqual([]);
      await call(at(MIN), { endsAt: at(DAY).toISOString() });
      expect(await notes()).toHaveLength(1);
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

  describe("a run's events", () => {
    const say = (seq: number, text = `Secret line ${seq}`): RunEvent => ({ seq, kind: "message", payload: { text } });
    const send = (id: string, lease: string, body: Partial<EventsBody> = {}) => saveEvents(id, lease, { events: [], ...body });
    const refused = (id: string, lease: string, body?: Partial<EventsBody>) => send(id, lease, body).then(() => null, (e: { status: number; code: string }) => [e.status, e.code]);
    const saved = async (id: string) => (await db().select().from(schema.aiRunEvents).where(eq(schema.aiRunEvents.runId, id)).orderBy(schema.aiRunEvents.seq)).map((e) => e.seq);
    const usage = (over: Partial<UsageReport> = {}): UsageReport => ({ sessionId: "s1", usd: 1, input: 10, output: 20, cacheRead: 30, cacheWrite: 40, ...over });
    /** A run the runner has, with 10 seconds left on its lease. */
    async function leased(over: Partial<typeof schema.aiRuns.$inferInsert> = {}, task: Partial<typeof schema.tasks.$inferInsert> = {}) {
      const taskId = over.taskId ?? (await addTask(task));
      const id = await addRun({ state: "running", attempt: 1, leaseToken: "lease", leaseUntil: new Date(Date.now() + 10_000), startedAt: new Date(), ...over, taskId });
      return { id, taskId };
    }
    /** What a run is after S8. */
    const requeued = { state: "queued", leaseUntil: null, waitReason: "retry", nextAt: new Date(0) };
    const left = async (id: string) => ((await run(id)).leaseUntil?.getTime() ?? 0) - Date.now();
    const at = { places: [{ type: "project", id: WEBSITE }] };
    const runUpd = (id: string, to: object = at) => ({ ws: WS, event: { type: "run", id, op: "upd" }, to });
    const taskUpd = (id: string, to: object = at) => ({ ws: WS, event: { type: "task", id, op: "upd" }, to });

    it("saves a batch once, however often it comes, and tells the project once", async () => {
      const { id } = await leased();
      const file: RunEvent = { seq: 3, kind: "file", payload: { name: "a.md", fileId: null } };
      expect(await send(id, "lease", { events: [say(1), say(2), say(2, "again"), file] })).toEqual({ cancel: false });
      expect(await send(id, "lease", { events: [say(1, "other"), say(2), file] })).toEqual({ cancel: false });
      const rows = await db().select().from(schema.aiRunEvents).where(eq(schema.aiRunEvents.runId, id)).orderBy(schema.aiRunEvents.seq);
      expect(rows).toMatchObject([say(1), say(2), file]);
      expect(events).toEqual([runUpd(id)]);
      await send(id, "lease", { events: [say(3), say(4)] });
      expect(await saved(id)).toEqual([1, 2, 3, 4]);
      expect(events).toEqual([runUpd(id), runUpd(id)]);
    });

    it("renews the lease, also one that ran out, and an empty list does nothing else", async () => {
      const { id } = await leased();
      const late = await leased({ leaseUntil: new Date(Date.now() - 5 * MIN) });
      for (const x of [id, late.id]) {
        const before = await run(x);
        expect(await send(x, "lease")).toEqual({ cancel: false });
        expect(await left(x)).toBeGreaterThan(MIN - 5_000);
        expect(await left(x)).toBeLessThanOrEqual(MIN);
        expect(await run(x)).toEqual({ ...before, leaseUntil: expect.any(Date) });
      }
      expect(events).toEqual([]);
    });

    it("refuses another lease and an unknown run, and saves nothing", async () => {
      const { id } = await leased();
      const none = await leased({ leaseToken: null, leaseUntil: null, state: "queued" });
      const before = [await run(id), await run(none.id)];
      const body = { events: [say(1)], sessionId: "s1", remote: { state: "connected" as const }, usage: usage() };
      for (const lease of ["old", "", "null"]) for (const x of [id, none.id]) expect(await refused(x, lease, body), `${lease} ${x}`).toEqual([409, "lease_lost"]);
      expect(await refused(createId(), "lease", body)).toEqual([404, "not_found"]);
      expect([await run(id), await run(none.id)]).toEqual(before);
      expect(await saved(id)).toEqual([]);
      expect(events).toEqual([]);
    });

    it("S8b: gives a requeued run back to its old runner, on the same attempt", async () => {
      const { id, taskId } = await leased({ ...requeued, attempt: 2 });
      expect(await send(id, "lease")).toEqual({ cancel: false });
      expect(await run(id)).toMatchObject({ state: "running", attempt: 2, waitReason: null, leaseToken: "lease" });
      expect(await left(id)).toBeGreaterThan(MIN - 5_000);
      // The card and an open panel both showed "Trying again soon".
      expect(events).toEqual([runUpd(id), taskUpd(taskId)]);
      expect(await claim()).toBeNull();
    });

    it("S8b: not once the run was claimed again", async () => {
      const { id } = await leased(requeued);
      const job = (await claim())!;
      expect(job.id).toBe(id);
      expect(await refused(id, "lease", { events: [say(1)] })).toEqual([409, "lease_lost"]);
      expect(await saved(id)).toEqual([]);
      expect(await send(id, job.lease, { events: [say(1)] })).toEqual({ cancel: false });
    });

    it("tells a cancelled run's runner to stop, and keeps the lease until it has", async () => {
      const taskId = await addTask();
      const { id } = await leased({ taskId });
      await mutate("task.update", { id: taskId, patch: { status: "todo" } });
      expect(await send(id, "lease", { events: [say(1)] })).toEqual({ cancel: true });
      expect(await run(id)).toMatchObject({ state: "canceled" });
      expect(await left(id)).toBeGreaterThan(MIN - 5_000);
      // The task's deletion is no reason to leave the process running.
      await mutate("task.delete", { id: taskId });
      expect(await send(id, "lease")).toEqual({ cancel: true });
    });

    it("tells a runner that comes back to stop once its run was given up, not while it was only requeued", async () => {
      const over = { leaseUntil: new Date(Date.now() - MIN) };
      const [requeuedRun, givenUp] = [await leased({ ...over, attempt: 2 }), await leased({ ...over, attempt: 3 })];
      expect(await requeueRuns(WS, new Date(), 90)).toEqual({ requeued: 1, lost: 1 });
      expect(await send(requeuedRun.id, "lease", { events: [say(1)] })).toEqual({ cancel: false });
      expect((await run(requeuedRun.id)).state).toBe("running");
      expect(await send(givenUp.id, "lease", { events: [say(1)] })).toEqual({ cancel: true });
      expect(await run(givenUp.id)).toMatchObject({ state: "failed", leaseUntil: null, error: { code: "runner_lost" } });
      expect(await saved(givenUp.id)).toEqual([1]);
      // Any other failure was the runner's own answer.
      const other = await leased({ state: "failed", leaseUntil: null, error: { code: "network", message: "Lost", retryable: false } });
      expect(await send(other.id, "lease")).toEqual({ cancel: false });
    });

    it("never starts a lease that has ended again", async () => {
      for (const state of ["canceled", "succeeded", "failed", "awaiting_input", "awaiting_approval"]) {
        const { id } = await leased({ state, leaseUntil: null });
        expect(await send(id, "lease", { events: [say(1)] }), state).toEqual({ cancel: state === "canceled" });
        expect(await run(id), state).toMatchObject({ state, leaseUntil: null });
      }
    });

    it("saves the session and the Claude app link, and tells the card only when the connection changes", async () => {
      const { id, taskId } = await leased();
      const url = "https://claude.ai/code/session_1";
      await send(id, "lease", { sessionId: "s1", remote: { state: "connected", sessionId: "r1", url } });
      expect(await run(id)).toMatchObject({ sessionId: "s1", remoteState: "connected", remoteSessionId: "r1", remoteUrl: url });
      expect(events).toEqual([runUpd(id), taskUpd(taskId)]);
      events.length = 0;
      await send(id, "lease", { sessionId: "s1", remote: { state: "connected", sessionId: "r1", url } });
      await send(id, "lease", { sessionId: "s2" });
      expect(events).toEqual([]);
      await send(id, "lease", { remote: { state: "connected", url: `${url}2` } });
      expect(events).toEqual([runUpd(id)]);
      // The session can still be read once the connection is off.
      await send(id, "lease", { remote: { state: "off" } });
      expect(await run(id)).toMatchObject({ sessionId: "s2", remoteState: "off", remoteSessionId: "r1", remoteUrl: `${url}2` });
      expect(events).toEqual([runUpd(id), runUpd(id), taskUpd(taskId)]);
    });

    it.each(["https://claude.ai.evil.com/x", "https://evil.com/https://claude.ai/", "https://claude.ai@evil.com/", "https://me:pw@claude.ai/x", "https://claude.ai:8443/x", "https://www.claude.ai/x"])("doesn't save the link %s", async (url) => {
      const { id } = await leased();
      await send(id, "lease", { remote: { state: "connected", url } });
      expect(await run(id)).toMatchObject({ remoteState: "connected", remoteUrl: null });
    });

    it("adds up usage, once per report", async () => {
      const { id } = await leased();
      await send(id, "lease", { usage: usage() });
      await send(id, "lease", { usage: usage() });
      await send(id, "lease", { usage: usage({ usd: 1.5, output: 25 }) });
      expect((await run(id)).usage).toEqual({ total: { usd: 1.5, input: 10, output: 25, cacheRead: 30, cacheWrite: 40 }, last: usage({ usd: 1.5, output: 25 }) });
      // A retry (S17) starts with the old run's last report only.
      const retry = await leased({ usage: { last: usage() } });
      await send(retry.id, "lease", { usage: usage({ usd: 3 }) });
      expect((await run(retry.id)).usage).toMatchObject({ total: { usd: 2, input: 0 } });
      expect(events).toEqual([]);
    });

    it("tells the project the task is in now", async () => {
      const taskId = await addTask({ projectId: STORE });
      const { id } = await leased({ taskId });
      await send(id, "lease", { events: [say(1)] });
      expect(events).toEqual([runUpd(id, { places: [{ type: "project", id: STORE }] })]);
    });

    it("publishes ids only", async () => {
      const { id } = await leased(requeued, { name: "Secret task" });
      await send(id, "lease", { events: [say(1)], sessionId: "Secret-session", remote: { state: "connected", sessionId: "Secret-remote", url: "https://claude.ai/Secret" }, usage: usage({ sessionId: "Secret-usage" }) });
      expect(events.length).toBeGreaterThan(0);
      expect(JSON.stringify(events)).not.toMatch(/secret|lease/i);
    });

    describe("beside other changes", () => {
      /** Runs `first` up to its lock on the run's event table, then `second`, then lets both go on. */
      async function stopped<A, B>(first: () => Promise<A>, second: () => Promise<B>, waits: boolean): Promise<[A, B]> {
        let a: Promise<A> | undefined;
        let b: Promise<B> | undefined;
        await db().transaction(async (tx) => {
          await tx.execute(sql`lock table ai_run_events in access exclusive mode`);
          a = first();
          await waiting(1);
          b = second();
          if (waits) await waiting(2);
          else await b;
        });
        return Promise.all([a!, b!]);
      }

      it("the same batch twice at once is saved, counted and told once", async () => {
        const { id } = await leased();
        const body = { events: [say(1), say(2)], usage: usage() };
        await stopped(() => send(id, "lease", body), () => send(id, "lease", body), true);
        expect(await saved(id)).toEqual([1, 2]);
        expect((await run(id)).usage).toMatchObject({ total: { usd: 1 } });
        expect(events).toEqual([runUpd(id)]);
      });

      it("S8b: a claim passes over the run its old runner is taking back", async () => {
        const { id } = await leased(requeued);
        const [reply, job] = await stopped(() => send(id, "lease", { events: [say(1)] }), () => claim(), false);
        expect([reply, job]).toEqual([{ cancel: false }, null]);
        expect(await run(id)).toMatchObject({ state: "running", leaseToken: "lease", attempt: 1 });
      });

      it("S8b: the old runner waits for a claim that has the run, then is refused", async () => {
        const { id } = await leased(requeued);
        const [job, reply] = await stopped(() => claim(), () => refused(id, "lease", { events: [say(1)] }), true);
        expect(reply).toEqual([409, "lease_lost"]);
        expect(await saved(id)).toEqual([]);
        expect(await run(id)).toMatchObject({ state: "running", leaseToken: job!.lease, attempt: 2 });
      });

      it("the requeue job leaves a run whose lease is being renewed", async () => {
        const { id } = await leased({ leaseUntil: new Date(Date.now() - MIN) });
        await stopped(() => send(id, "lease", { events: [say(1)] }), () => requeueRuns(WS, new Date(), 90), false);
        expect(await run(id)).toMatchObject({ state: "running", attempt: 1 });
        expect(await left(id)).toBeGreaterThan(0);
      });

      it.each<[string, string, (taskId: string) => Promise<unknown>]>([
        ["a move to another project", STORE, (id) => mutate("task.move", { id, projectId: STORE })],
        ["the task leaving the stage", WEBSITE, (id) => mutate("task.update", { id, patch: { status: "todo" } })],
        ["the workspace's deletion", WEBSITE, async () => mutate("workspace.delete", { confirm: "noor-studio" }, new Headers({ cookie: await cookieFor(OWNER) }))],
      ])("S8b: %s waits for the batch, then cancels; the next batch says so", async (_what, project, change) => {
        const { id, taskId } = await leased(requeued);
        const [reply] = await stopped(() => send(id, "lease", { events: [say(1)] }), () => change(taskId), true);
        expect(reply).toEqual({ cancel: false });
        expect(await run(id)).toMatchObject({ state: "canceled", leaseToken: "lease" });
        events.length = 0;
        expect(await send(id, "lease", { events: [say(2)] })).toEqual({ cancel: true });
        expect(events).toEqual([runUpd(id, { places: [{ type: "project", id: project }] })]);
      });

      it("a batch waits for a change that is cancelling the run, then says so", async () => {
        const { id, taskId } = await leased(requeued);
        await db().insert(schema.aiRunRequests).values({ id: createId(), runId: id, workspaceId: WS, kind: "input" });
        let both: [Promise<unknown>, ReturnType<typeof send>] | undefined;
        await db().transaction(async (tx) => {
          await tx.select({ id: schema.aiRunRequests.id }).from(schema.aiRunRequests).for("update");
          const change = mutate("task.move", { id: taskId, projectId: STORE });
          await waiting(1);
          both = [change, send(id, "lease", { events: [say(1)] })];
          await waiting(2);
        });
        expect((await Promise.all(both!))[1]).toEqual({ cancel: true });
        expect((await run(id)).state).toBe("canceled");
        expect(events).toContainEqual(runUpd(id, { places: [{ type: "project", id: STORE }] }));
      });

      it("batches, claims, task changes, saves and the jobs at once: nothing fails but a lost lease", async () => {
        const rows: { id: string; taskId: string }[] = [];
        for (let i = 0; i < 4; i++) rows.push(await leased(requeued));
        for (let round = 0; round < 6; round++) {
          await Promise.all([
            ...rows.flatMap(({ id }) => [1, 2].map((n) => refused(id, "lease", { events: [say(round * 2 + n)], usage: usage({ usd: round }) }).then((e) => expect([null, "lease_lost"]).toContain(e && e[1])))),
            ...rows.map(({ taskId }) => mutate("task.update", { id: taskId, patch: { status: round % 2 ? "progress" : "review" } })),
            claim(),
            save(),
            sweepRuns(WS),
            requeueRuns(WS, new Date(Date.now() + 5 * MIN), 90),
            runEventsPurge(WS, new Date(Date.now() + 31 * DAY)),
          ]);
        }
      });
    });

    describe("POST /api/runner/runs/:id/events", () => {
      const token = runnerToken();
      beforeEach(() => {
        process.env.RUNNER_TOKEN_HASH = hex(token);
      });
      const auth = { authorization: `Bearer ${token}`, "x-lease-token": "lease" };
      const post = (id: string, body: unknown, headers: Record<string, string> = auth) =>
        eventsRoute.POST(new Request(`https://tasky.test/api/runner/runs/${id}/events`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
      const answerOf = async (res: Response) => [res.status, await res.json()];

      it("answers the runner that holds the lease only", async () => {
        const { id } = await leased();
        const body = { events: [say(1)] };
        expect(await answerOf(await post(id, body, { "x-lease-token": "lease" }))).toEqual([401, { error: "invalid_token" }]);
        expect(await answerOf(await post(id, body, { ...auth, "x-lease-token": "other" }))).toEqual([409, { error: "lease_lost" }]);
        expect(await answerOf(await post(id, body, { authorization: auth.authorization }))).toEqual([409, { error: "lease_lost" }]);
        for (const unknown of [createId(), "a\0b"]) expect(await answerOf(await post(unknown, body))).toEqual([404, { error: "not_found" }]);
        expect(await saved(id)).toEqual([]);
        const res = await post(id, body);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(await answerOf(res)).toEqual([200, { cancel: false }]);
        delete process.env.RUNNER_TOKEN_HASH;
        expect((await post(id, body)).status).toBe(404);
      });

      it("answers 400 to a body that doesn't match, and saves nothing of it", async () => {
        const { id } = await leased();
        for (const body of ["{", "null", { events: [{ ...say(1), kind: "nope" }] }, { events: Array.from({ length: 65 }, (_, i) => say(i + 1)) }])
          expect(await answerOf(await post(id, body))).toEqual([400, { error: "invalid" }]);
        expect(await saved(id)).toEqual([]);
      });

      it("takes a body of 1 MiB, in bytes, and drops what Postgres refuses", async () => {
        const { id } = await leased();
        // The caps cut the text afterwards. "é" is 2 bytes.
        const body = (bytes: number) => {
          const empty = JSON.stringify({ events: [say(1, "a\0")] }).length;
          return JSON.stringify({ events: [say(1, `a\0${"é".repeat((bytes - empty) / 2)}${"x".repeat((bytes - empty) % 2)}`)] });
        };
        expect(new TextEncoder().encode(body(1024 * 1024)).length).toBe(1024 * 1024);
        expect((await post(id, body(1024 * 1024 + 1))).status).toBe(400);
        expect(await saved(id)).toEqual([]);
        expect((await post(id, body(1024 * 1024))).status).toBe(200);
        expect(await saved(id)).toEqual([1]);
      });

      it("stops reading once a body passes 1 MiB, whatever its content-length says", async () => {
        const { id } = await leased();
        let chunks = 0;
        let stopped = false;
        const endless = new ReadableStream<Uint8Array>({
          pull: (c) => {
            if (++chunks > 100) return c.close();
            c.enqueue(new Uint8Array(64 * 1024).fill(32));
          },
          cancel: () => void (stopped = true),
        });
        const request = new Request(`https://tasky.test/api/runner/runs/${id}/events`, { method: "POST", headers: { ...auth, "content-length": "10" }, body: endless, duplex: "half" } as RequestInit);
        expect(await answerOf(await eventsRoute.POST(request, { params: Promise.resolve({ id }) }))).toEqual([400, { error: "invalid" }]);
        expect(stopped).toBe(true);
        expect(chunks).toBeLessThan(25);
      });

      it("logs neither text nor lease, also when it fails", async () => {
        const lines: string[] = [];
        for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
        const { id } = await leased({ leaseToken: "private-lease" });
        const headers = { ...auth, "x-lease-token": "private-lease" };
        expect((await post(id, { events: [say(1)] }, headers)).status).toBe(200);
        await db().execute(sql`alter table ai_run_events add constraint runner_test_fail check (seq <> 2) not valid`);
        try {
          expect(await answerOf(await post(id, { events: [say(2)] }, headers))).toEqual([500, { error: "server_error" }]);
        } finally {
          await db().execute(sql`alter table ai_run_events drop constraint runner_test_fail`);
        }
        expect(lines.join("\n")).toContain("23514");
        expect(lines.join("\n")).toContain(id);
        expect(lines.join("\n")).not.toMatch(/secret|private-lease/i);
      });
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
      for (const body of ["{", "null", report({ want: 11 }), report({ usage: [{ window: "w", percent: 101, resetsAt: null }] }), "x".repeat(300 * 1024)]) {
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

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));

describe.skipIf(!hasDb || !hasS3)("a run's task and files", () => {
  const db = () => getDb();
  const events: Routed[] = [];
  const token = runnerToken();
  const OTHER_WS = "runner-other-ws";
  // Unique per run: the bucket outlives the database rows between runs.
  const RUN = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
  let n = 0;
  const fid = () => `${RUN}${(n++).toString(36).padStart(6, "0")}`;

  async function addTask(over: Partial<typeof schema.tasks.$inferInsert> = {}) {
    const id = createId();
    await db().insert(schema.tasks).values({ id, workspaceId: WS, projectId: WEBSITE, name: "Homepage copy", status: "progress", priority: "Normal", ...over });
    return id;
  }
  /** A run the runner has, under the lease "lease". */
  async function addRun(taskId: string, over: Partial<typeof schema.aiRuns.$inferInsert> = {}) {
    const id = createId();
    await db()
      .insert(schema.aiRuns)
      .values({ id, workspaceId: WS, projectId: WEBSITE, taskId, statusId: "progress", state: "running", startedBy: OWNER, attempt: 1, leaseToken: "lease", leaseUntil: new Date(Date.now() + MIN), startedAt: new Date(), ...over });
    return id;
  }
  const working = async (task: Partial<typeof schema.tasks.$inferInsert> = {}) => {
    const taskId = await addTask(task);
    return { taskId, id: await addRun(taskId) };
  };
  async function addComment(taskId: string, over: Partial<typeof schema.comments.$inferInsert> = {}) {
    const id = createId();
    await db().insert(schema.comments).values({ id, workspaceId: WS, taskId, authorId: OWNER, html: "<p>Hello</p>", ...over });
    return id;
  }
  /** A file in the bucket, as an upload leaves it. */
  async function addFile(ownerType: "task" | "taskdesc" | "comment", ownerId: string, over: Partial<typeof schema.files.$inferInsert> = {}) {
    const id = fid();
    const row = { id, workspaceId: WS, key: fileKey(over.workspaceId ?? WS, id), name: "shot.png", size: PNG.length, mime: "image/png", uploadedBy: OWNER, ownerType, ownerId, ...over };
    await putObject(row.key, new Blob([PNG]).stream(), PNG.length, row.mime);
    await db().insert(schema.files).values(row);
    return id;
  }
  /** A picture in a text, as the editor stores it. */
  const img = (id: string) => `<p><img src="/api/files/${id}" /></p>`;
  const describeTask = (taskId: string, descHtml: string) => db().update(schema.tasks).set({ descHtml }).where(eq(schema.tasks.id, taskId));
  const say = (commentId: string, html: string) => db().update(schema.comments).set({ html }).where(eq(schema.comments.id, commentId));
  const fileRows = async (taskId: string) => db().select().from(schema.files).where(eq(schema.files.ownerId, taskId));
  const stored = async (id: string) => (await objectsOf(WS, id)).length > 0;
  async function mutate(name: string, body: unknown) {
    const member = (await membershipFor(OWNER, "noor-studio"))!;
    return executeMutation(MUTATIONS[name], { user: { id: OWNER, email: "", name: "", image: null }, member, headers: new Headers() }, body);
  }

  const auth = (lease: string | null = "lease", bearerToken = token) => ({ authorization: `Bearer ${bearerToken}`, ...(lease === null ? {} : { "x-lease-token": lease }) });
  const url = (id: string, path: string) => `https://tasky.test/api/runner/runs/${id}/${path}`;
  const at = (id: string) => ({ params: Promise.resolve({ id }) });
  const getTask = (id: string, headers: Record<string, string> = auth()) => taskRoute.GET(new Request(url(id, "task"), { headers }), at(id));
  const getFile = (id: string, file: string, headers: Record<string, string> = auth()) => filesRoute.GET(new Request(url(id, `files?id=${file}`), { headers }), at(id));
  type Up = { file?: string; name?: string; query?: Record<string, string>; headers?: Record<string, string>; length?: number | null };
  async function upload(id: string, body: Uint8Array | ReadableStream<Uint8Array> = PNG, o: Up = {}) {
    const file = o.file ?? fid();
    const q = new URLSearchParams({ id: file, name: o.name ?? "out.png", ...o.query });
    const length = o.length === undefined ? (body as Uint8Array).length : o.length;
    const headers = { ...(o.headers ?? auth()), ...(length === null ? {} : { "content-length": String(length) }) };
    const res = await filesRoute.POST(new Request(url(id, `files?${q}`), { method: "POST", headers, body, duplex: "half" } as RequestInit), at(id));
    return { file, status: res.status, body: (await res.json()) as { id?: string; error?: string } };
  }
  const answerOf = async (res: Response) => [res.status, await res.json()];
  const taskOf = async (id: string) => (await (await getTask(id)).json()) as TaskForRun;

  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    process.env.RUNNER_TOKEN_HASH = hex(token);
    resetTokenLimits();
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), OTHER_WS);
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    await db().delete(schema.aiRunnerStatus);
    events.length = 0;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    delete process.env.RUNNER_TOKEN_HASH;
    setPublisher(undefined);
    await deleteWorkspace(db(), OTHER_WS);
    await db().delete(schema.aiRunnerStatus);
  });

  describe("GET task", () => {
    const names = async () => {
      const rows = await db().select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, [OWNER, "demo-yusuf"]));
      return Object.fromEntries(rows.map((x) => [x.id, x.name]));
    };

    it("gives the task in plain text, with names, earlier runs and files", async () => {
      const { id, taskId } = await working({
        descHtml: "<h2>Goal</h2><p>Write the <strong>copy</strong> &amp; more</p>",
        blockNoteHtml: "<p>Waiting for the logo</p>",
        priority: "High",
        due: "2027-01-05",
        links: [{ url: "https://example.org/brief", title: "Brief", extra: "no" }],
      });
      const person = await names();
      await db().update(schema.projects).set({ statuses: DEFAULT_STATUSES }).where(eq(schema.projects.id, WEBSITE));
      await db().update(schema.memberships).set({ profile: { name: "Yusuf at Noor" } }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, "demo-yusuf")));
      const day = (d: number) => new Date(Date.UTC(2026, 11, d));
      await addComment(taskId, { html: "<p>First <em>note</em></p>", createdAt: day(1) });
      await addComment(taskId, { html: "<p>Second</p>", authorId: "demo-yusuf", createdAt: day(2) });
      await addComment(taskId, { html: "<p>Done</p>", authorId: null, runId: id, createdAt: day(3) });
      await addComment(taskId, { html: "<p>Old hand</p>", authorId: null, createdAt: day(4) });
      await addComment(taskId, { html: "<p>Taken back</p>", deletedAt: day(5), createdAt: day(5) });
      await addTask({ parentId: taskId, name: "Headline", status: "todo" });
      await addTask({ parentId: taskId, name: "Gone", deletedAt: new Date() });
      const config = { stage: { id: "planning", name: "Plan" } };
      const old = await addRun(taskId, { state: "succeeded", leaseUntil: null, config, result: { summary: "The plan", files: [] }, finishedAt: day(2), createdAt: day(1) });
      await addRun(taskId, { state: "failed", statusId: "review", leaseUntil: null, finishedAt: day(3), createdAt: day(2) });
      await db().insert(schema.aiRunRequests).values(
        [
          { state: "changes", response: "Shorter", decidedAt: day(1) },
          { state: "changes", response: "Warmer", decidedAt: day(2) },
          { state: "approved", response: "Fine", decidedAt: day(2) },
        ].map((x) => ({ id: createId(), runId: old, workspaceId: WS, kind: "result", ...x })),
      );
      const file = await addFile("task", taskId, { name: "a.png", createdAt: day(1) });
      const note = await addComment(taskId, { html: "<p>With a picture</p>", createdAt: day(6) });
      const attached = await addFile("comment", note, { name: "b.png", createdAt: day(2) });
      const inDesc = await addFile("taskdesc", taskId, { name: "c.png", inline: true, createdAt: day(3) });
      await describeTask(taskId, `<h2>Goal</h2><p>Write the <strong>copy</strong> &amp; more</p><ul class="zt-check"><li data-done="1">Header</li><li>Footer</li></ul>${img(inDesc)}`);
      // Pictures that were taken out of the text again.
      await addFile("taskdesc", taskId, { name: "removed.png", inline: true });
      await addFile("comment", note, { name: "removed-too.png", inline: true });
      await addFile("task", taskId, { deletedAt: new Date() });

      const res = await getTask(id);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const got = (await res.json()) as TaskForRun;
      expect(got).toEqual({
        name: "Homepage copy",
        description: "Goal\nWrite the copy & more\n- [x] Header\n- [ ] Footer",
        blockedReason: "Waiting for the logo",
        priority: "High",
        due: "2027-01-05",
        project: "Website",
        links: [{ url: "https://example.org/brief", title: "Brief" }],
        comments: [
          { author: person[OWNER], at: day(1).toISOString(), text: "First note" },
          { author: "Yusuf at Noor", at: day(2).toISOString(), text: "Second" },
          { author: "Claude", at: day(3).toISOString(), text: "Done" },
          { author: "Former member", at: day(4).toISOString(), text: "Old hand" },
          { author: person[OWNER], at: day(6).toISOString(), text: "With a picture" },
        ],
        subtasks: [{ name: "Headline", status: expect.stringMatching(/^to do$/i) }],
        earlier: [
          { stage: "Plan", at: day(2).toISOString(), summary: "The plan", feedback: ["Shorter", "Warmer"] },
          { stage: expect.stringMatching(/review/i), at: day(3).toISOString(), summary: "", feedback: [] },
        ],
        files: [
          { id: file, name: "a.png", size: PNG.length, type: "image/png" },
          { id: attached, name: "b.png", size: PNG.length, type: "image/png" },
          { id: inDesc, name: "c.png", size: PNG.length, type: "image/png" },
        ],
      });
    });

    // Read at every call, not from the config the first claim saved.
    it("gives the task's change as it is now", async () => {
      const { id, taskId } = await working();
      expect(await taskOf(id)).not.toHaveProperty("repo");
      // Another repository's change would be hidden.
      await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: WS, enabled: true, repoUrl: "https://github.com/owner/name" });
      const change = { state: "open" as const, n: 1, number: 7, url: "https://github.com/owner/name/pull/7", commit: "a".repeat(40), ready: null, feedback: "Shorter" };
      const save = (repo: object) => db().update(schema.tasks).set({ repo }).where(eq(schema.tasks.id, taskId));
      await save({ ...change, at: new Date().toISOString(), runId: id, reasons: [], rounds: { review: 1, failed: 0 } });
      expect((await taskOf(id)).repo).toEqual(change);
      await save({ ...change, ready: change.commit, feedback: "", at: new Date().toISOString(), runId: id, reasons: [], rounds: { review: 1, failed: 0 } });
      expect((await taskOf(id)).repo).toEqual({ ...change, ready: change.commit, feedback: "" });
    });

    it("gives no email, token, id of a person or anything of another task", async () => {
      const { id, taskId } = await working();
      await db().update(schema.aiRuns).set({ sessionId: "private-session", remoteSessionId: "private-remote", remoteUrl: "https://claude.ai/code/private", leaseToken: "private-lease" }).where(eq(schema.aiRuns.id, id));
      // A name that is an address, and an account without a name.
      await db().update(schema.user).set({ name: "yusuf@example.com" }).where(eq(schema.user.id, "demo-yusuf"));
      await addComment(taskId, { authorId: "demo-yusuf" });
      await addComment(taskId);
      await addRun(taskId, { state: "succeeded", leaseUntil: null, finishedAt: new Date(), result: { summary: "Mine", files: [] }, sessionId: "private-old", leaseToken: "private-old-lease" });
      const other = await working({ name: "Other secret task", descHtml: "<p>Other secret</p>" });
      await addComment(other.taskId, { html: "<p>Other secret comment</p>" });
      await addTask({ parentId: other.taskId, name: "Other secret subtask" });
      await addFile("task", other.taskId, { name: "other-secret.png" });
      await addRun(other.taskId, { state: "succeeded", leaseUntil: null, finishedAt: new Date(), result: { summary: "Other secret summary", files: [] } });

      const res = await getTask(id, auth("private-lease"));
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("Mine");
      expect(text).not.toMatch(/@|private|secret|demo-|tsk_|tskr_/i);
      expect(text).not.toContain(token);
    });

    it("says which comments a guest wrote", async () => {
      const { id, taskId } = await working();
      for (const [i, authorId] of ["demo-ibrahim", OWNER, "demo-yusuf"].entries()) await addComment(taskId, { authorId, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)) });
      await addComment(taskId, { authorId: null, runId: id, createdAt: new Date(Date.UTC(2026, 0, 2)) });
      const { comments } = await taskOf(id);
      expect(comments.map((c) => c.guest)).toEqual([true, undefined, undefined, undefined]);
      expect(comments.filter((c) => "guest" in c)).toHaveLength(1);
    });

    it("gives the newest 100 comments, oldest first", async () => {
      const { id, taskId } = await working();
      for (let i = 1; i <= 102; i++) await addComment(taskId, { html: `<p>n${i}</p>`, createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)) });
      const { comments } = await taskOf(id);
      expect(comments.map((c) => c.text.trim())).toEqual(Array.from({ length: 100 }, (_, i) => `n${i + 3}`));
    });
  });

  describe("GET files", () => {
    it("serves the task's, its comments' and its description's files, as a download does", async () => {
      const { id, taskId } = await working();
      const comment = await addComment(taskId);
      const files = [
        await addFile("task", taskId),
        await addFile("comment", comment),
        await addFile("comment", comment, { inline: true }),
        await addFile("taskdesc", taskId, { inline: true }),
      ];
      await say(comment, img(files[2]));
      await describeTask(taskId, img(files[3]));
      for (const file of files) {
        const res = await getFile(id, file);
        expect(res.status).toBe(200);
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
      }
      const cookie = await cookieFor(OWNER);
      const person = await downloadRoute.GET(new Request(`https://tasky.test/api/files/${files[0]}`, { headers: { cookie } }), at(files[0]));
      const res = await getFile(id, files[0]);
      for (const name of ["content-type", "content-disposition", "content-security-policy", "content-length", "cache-control", "x-content-type-options", "etag"]) {
        expect(res.headers.get(name), name).toBe(person.headers.get(name));
        expect(res.headers.get(name), name).toBeTruthy();
      }
      const again = await getFile(id, files[0], { ...auth(), "if-none-match": res.headers.get("etag")! });
      expect(again.status).toBe(304);
    });

    it("serves a picture in a text only while a text of the task still shows it", async () => {
      const { id, taskId } = await working();
      const comment = await addComment(taskId);
      const other = await working();
      const inDesc = await addFile("taskdesc", taskId, { inline: true });
      const inComment = await addFile("comment", comment, { inline: true });
      // By hand only: a description's file that doesn't say it is a picture in the text.
      const unmarked = await addFile("taskdesc", taskId);
      const listed = async () => (await taskOf(id)).files.map((x) => x.id).sort();
      const status = async (file: string) => (await getFile(id, file)).status;
      const none = async () => {
        expect(await listed()).toEqual([]);
        for (const file of [inDesc, inComment, unmarked]) expect(await status(file)).toBe(404);
      };
      // Another task showing them doesn't count.
      await describeTask(other.taskId, img(inDesc) + img(inComment) + img(unmarked));
      await none();
      await describeTask(taskId, img(inDesc) + img(unmarked));
      await say(comment, img(inComment));
      expect(await listed()).toEqual([inDesc, inComment, unmarked].sort());
      for (const file of [inDesc, inComment, unmarked]) expect(await status(file)).toBe(200);
      // A picture moved from the description into a comment is still shown.
      await describeTask(taskId, "<p>Text</p>");
      await say(comment, img(inDesc));
      expect(await listed()).toEqual([inDesc]);
      expect(await status(inDesc)).toBe(200);
      for (const file of [inComment, unmarked]) expect(await status(file)).toBe(404);
      await db().update(schema.comments).set({ deletedAt: new Date() }).where(eq(schema.comments.id, comment));
      await none();
    });

    it("answers 404 for every other file", async () => {
      const { id, taskId } = await working();
      const other = await addTask();
      const otherComment = await addComment(other);
      const gone = await addComment(taskId, { deletedAt: new Date() });
      await db().insert(schema.workspaces).values({ id: OTHER_WS, slug: OTHER_WS, name: "Other", ownerId: OWNER });
      const refused = {
        "another task's": await addFile("task", other),
        "another task's description": await addFile("taskdesc", other, { inline: true }),
        "another task's comment": await addFile("comment", otherComment),
        "another workspace's": await addFile("task", taskId, { workspaceId: OTHER_WS }),
        "a deleted comment's": await addFile("comment", gone),
        "a removed one": await addFile("task", taskId, { deletedAt: new Date() }),
        "a comment not written yet": await addFile("comment", createId()),
        "none": createId(),
        "no id": "..%2Fx",
      };
      for (const [what, file] of Object.entries(refused)) expect(await answerOf(await getFile(id, file)), what).toEqual([404, { error: "not_found" }]);
    });
  });

  describe("POST files", () => {
    it("saves an output on the run's task, as the run's", async () => {
      const { id, taskId } = await working();
      const other = await addTask();
      events.length = 0;
      // Nothing in the address chooses the owner.
      const res = await upload(id, PNG, { name: "../plan.png", query: { ownerType: "task", ownerId: other, inline: "1" } });
      expect(res).toMatchObject({ status: 201, body: { id: res.file } });
      expect(await fileRows(other)).toEqual([]);
      expect(await fileRows(taskId)).toMatchObject([{ id: res.file, workspaceId: WS, name: "plan.png", size: PNG.length, mime: "image/png", uploadedBy: null, runId: id, ownerType: "task", inline: false }]);
      expect(await db().select().from(schema.activity).where(eq(schema.activity.taskId, taskId))).toMatchObject([{ type: "attach", to: "plan.png", actorId: null, runId: id }]);
      expect(events).toEqual([{ event: { type: "file", id: taskId, op: "new" }, to: { places: [{ type: "project", id: WEBSITE }] } }]);
      const detail = (await loadTaskDetail(db(), (await membershipFor(OWNER, "noor-studio"))!, taskId))!;
      expect(detail.attachments).toMatchObject([{ id: res.file, addedBy: "", run: { id, startedBy: OWNER } }]);
      expect(new Uint8Array(await (await getFile(id, res.file)).arrayBuffer())).toEqual(PNG);
    });

    it("keeps the type, name and size rules, and stores nothing it refuses", async () => {
      const { id, taskId } = await working();
      const text = new TextEncoder().encode("plain words");
      const cases: [string, Uint8Array, Up, number, string][] = [
        ["html by name", text, { name: "page.html" }, 415, "type_not_allowed"],
        ["html by bytes", new TextEncoder().encode("<html></html>"), { name: "page.txt" }, 415, "type_not_allowed"],
        ["over the limit", text, { length: ATTACHMENT_LIMIT + 1 }, 413, "too_large"],
        ["longer than declared", PNG, { length: 4 }, 400, "upload_failed"],
        ["no length", text, { length: null }, 411, "length_required"],
        ["empty", new Uint8Array(), {}, 400, "empty"],
        ["a bad id", text, { file: "../x" }, 400, "invalid"],
      ];
      for (const [what, body, o, status, error] of cases) {
        const res = await upload(id, body, o);
        expect([res.status, res.body], what).toEqual([status, { error }]);
        if (o.file === undefined) expect(await stored(res.file), what).toBe(false);
      }
      expect(await fileRows(taskId)).toEqual([]);
    });

    it("answers 409 for an id that is in use, and keeps the one file", async () => {
      const { id, taskId } = await working();
      const first = await upload(id);
      expect(first.status).toBe(201);
      expect(await upload(id, PNG, { file: first.file })).toMatchObject({ status: 409, body: { error: "id_conflict" } });
      // The same call again while the first is still on its way.
      const file = fid();
      const both = await Promise.all([upload(id, PNG, { file }), upload(id, PNG, { file })]);
      expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
      expect((await fileRows(taskId)).length).toBe(2);
      for (const x of [first.file, file]) expect(await stored(x)).toBe(true);
    });

    it("a repeat that fails while the first is still being saved leaves it its bytes", async () => {
      const { id, taskId } = await working();
      const file = fid();
      let first: ReturnType<typeof upload> | undefined;
      await db().transaction(async (tx) => {
        await tx.select({ id: schema.aiRuns.id }).from(schema.aiRuns).where(eq(schema.aiRuns.id, id)).for("update");
        first = upload(id, PNG, { file });
        // The first has stored its bytes and waits for the run.
        await vi.waitFor(async () => {
          const { rows } = await db().execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
          expect(rows[0].n).toBe(1);
        }, { timeout: 10_000 });
        expect((await upload(id, PNG, { file, length: 4 })).status).toBe(400);
      });
      expect((await first!).status).toBe(201);
      expect((await fileRows(taskId)).length).toBe(1);
      expect(new Uint8Array(await (await getFile(id, file)).arrayBuffer())).toEqual(PNG);
    });

    it("takes 50 files a run, also when they come at once", async () => {
      const { id, taskId } = await working();
      // Removed ones count too: the run saved them.
      await db()
        .insert(schema.files)
        .values(Array.from({ length: 48 }, (_, i) => ({ id: fid(), workspaceId: WS, key: `seeded/${RUN}/${id}/${i}`, name: "a", size: 1, mime: "text/plain", ownerType: "task" as const, ownerId: taskId, runId: id, deletedAt: i ? null : new Date() })));
      const all = await Promise.all(Array.from({ length: 6 }, () => upload(id)));
      expect(all.map((x) => x.status).sort()).toEqual([201, 201, 409, 409, 409, 409]);
      for (const x of all) {
        if (x.status === 409) expect(x.body).toEqual({ error: "too_many_files" });
        expect(await stored(x.file)).toBe(x.status === 201);
      }
      expect((await fileRows(taskId)).length).toBe(50);
      // Another run of the same task has its own 50.
      await db().update(schema.aiRuns).set({ state: "succeeded", leaseUntil: null }).where(eq(schema.aiRuns.id, id));
      expect((await upload(await addRun(taskId))).status).toBe(201);
    });

    const full = (id: string, taskId: string, n: number) =>
      db()
        .insert(schema.files)
        .values(Array.from({ length: n }, (_, i) => ({ id: fid(), workspaceId: WS, key: `seeded/${RUN}/${id}/${i}`, name: "a", size: 1, mime: "text/plain", ownerType: "task" as const, ownerId: taskId, runId: id })));

    it("refuses a 51st file without reading it", async () => {
      const { id, taskId } = await working();
      await full(id, taskId, 50);
      let read = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(c) {
            read = true;
            c.enqueue(PNG);
            c.close();
          },
        },
        { highWaterMark: 0 },
      );
      expect(await upload(id, body, { length: PNG.length })).toMatchObject({ status: 409, body: { error: "too_many_files" } });
      expect(read).toBe(false);
    });

    it("answers id_conflict, not too_many_files, to a repeat of the 50th file", async () => {
      const { id, taskId } = await working();
      await full(id, taskId, 49);
      const file = fid();
      const both = await Promise.all([upload(id, PNG, { file }), upload(id, PNG, { file })]);
      expect(both.map((x) => x.body.error ?? "saved").sort()).toEqual(["id_conflict", "saved"]);
    });

    it("logs the run only once the runner holds it", async () => {
      const lines: string[] = [];
      for (const level of ["log", "info", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" ")));
      const { id } = await working();
      for (const [run, headers] of [["anything-at-all", {}], ["not-a-run", auth()], [id, auth("other")]] as const) await upload(run, PNG, { headers });
      expect(lines.filter((x) => x.includes("run file upload"))).toHaveLength(3);
      expect(lines.join("\n")).not.toMatch(new RegExp(`anything-at-all|not-a-run|${id}`));
      await upload(id);
      expect(lines.at(-1)).toContain(id);
    });

    it.each<[string, number, (id: string, taskId: string) => Promise<unknown>]>([
      ["is cancelled", 409, (id) => mutate("run.cancel", { runId: id })],
      ["is claimed by someone else", 409, (id) => db().update(schema.aiRuns).set({ leaseToken: "newer" }).where(eq(schema.aiRuns.id, id))],
      ["is requeued", 409, (id) => db().update(schema.aiRuns).set({ state: "queued", leaseUntil: null }).where(eq(schema.aiRuns.id, id))],
      ["loses its task", 404, (_id, taskId) => db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, taskId))],
    ])("stores nothing when the run %s while the file is on its way", async (_what, status, change) => {
      const { id, taskId } = await working();
      let sent = false;
      const body = new ReadableStream<Uint8Array>(
        {
          async pull(c) {
            if (sent) return c.close();
            sent = true;
            // The body is read after the run and its task were checked.
            await change(id, taskId);
            c.enqueue(PNG);
          },
        },
        { highWaterMark: 0 },
      );
      const res = await upload(id, body, { length: PNG.length });
      expect(res.status).toBe(status);
      expect(await fileRows(taskId)).toEqual([]);
      expect(await stored(res.file)).toBe(false);
    });
  });

  it("answers only the runner that holds the run now, on all three calls", async () => {
    /** Status of the task, a download and an upload. */
    const calls = async (id: string, file: string, headers: Record<string, string> = auth()) => {
      const a = await getTask(id, headers);
      const b = await getFile(id, file, headers);
      const c = await upload(id, PNG, { headers });
      const errors = new Set([a.ok ? "" : ((await a.json()) as { error: string }).error, b.ok ? "" : ((await b.json()) as { error: string }).error, c.body.error ?? ""]);
      return [a.status, b.status, c.status, [...errors].join()];
    };
    const setUp = async (over: Partial<typeof schema.aiRuns.$inferInsert> = {}) => {
      const taskId = await addTask();
      return { taskId, id: await addRun(taskId, over), file: await addFile("task", taskId) };
    };
    const open = [200, 200, 201, ""];
    const all = (status: number, error: string) => [status, status, status, error];
    const lost = all(409, "lease_lost");

    const mine = await setUp();
    expect(await calls(mine.id, mine.file)).toEqual(open);
    expect(await calls(mine.id, mine.file, auth("other"))).toEqual(lost);
    expect(await calls(mine.id, mine.file, auth(""))).toEqual(lost);
    expect(await calls(mine.id, mine.file, auth(null))).toEqual(lost);
    expect(await calls(mine.id, mine.file, auth("lease", runnerToken()))).toEqual(all(401, "invalid_token"));
    expect(await calls(mine.id, mine.file, { cookie: await cookieFor(OWNER), "x-lease-token": "lease" })).toEqual(all(401, "invalid_token"));
    for (const id of [createId(), "a\0b"]) expect(await calls(id, mine.file)).toEqual(all(404, "not_found"));

    // Expired, and nobody has requeued or claimed it: its runner still has it (C9).
    const late = await setUp({ leaseUntil: new Date(Date.now() - MIN) });
    expect(await calls(late.id, late.file)).toEqual(open);
    // S8: the requeue job took it back. The token stays, the lease has ended.
    await requeueRuns(WS, new Date(), 90);
    expect(await run(late.id)).toMatchObject({ state: "queued", leaseToken: "lease", leaseUntil: null });
    expect(await calls(late.id, late.file)).toEqual(lost);

    for (const state of ["succeeded", "failed", "awaiting_input", "awaiting_approval", "canceled"]) {
      const over = await setUp({ state, leaseUntil: null });
      expect(await calls(over.id, over.file), state).toEqual(lost);
    }
    // Cancelled keeps its lease until the runner has stopped.
    const stopped = await setUp();
    await mutate("run.cancel", { runId: stopped.id });
    expect((await run(stopped.id)).leaseUntil).not.toBeNull();
    expect(await calls(stopped.id, stopped.file)).toEqual(lost);

    const deleted = await setUp();
    await db().update(schema.tasks).set({ deletedAt: new Date() }).where(eq(schema.tasks.id, deleted.taskId));
    expect(await calls(deleted.id, deleted.file)).toEqual(all(404, "not_found"));
    await db().update(schema.workspaces).set({ deletedAt: new Date() }).where(eq(schema.workspaces.id, WS));
    expect(await calls(mine.id, mine.file)).toEqual(all(404, "not_found"));
    await db().update(schema.workspaces).set({ deletedAt: null }).where(eq(schema.workspaces.id, WS));

    delete process.env.RUNNER_TOKEN_HASH;
    expect(await calls(mine.id, mine.file)).toEqual(all(404, "not_found"));
  });

  it("refuses the old lease once the run was claimed again", async () => {
    await db().update(schema.projects).set({ statuses: DEFAULT_STATUSES }).where(eq(schema.projects.id, WEBSITE));
    await db().insert(schema.projectWorkflows).values({ projectId: WEBSITE, workspaceId: WS, enabled: true });
    await db().insert(schema.workflowStages).values({ projectId: WEBSITE, workspaceId: WS, statusId: "progress", mode: "ai" });
    const taskId = await addTask();
    const id = await addRun(taskId, { state: "queued", leaseUntil: null, nextAt: new Date(0) });
    const file = await addFile("task", taskId);
    const { run: job } = await claimRun({ version: "1", want: 1, login: { ok: true, endsAt: null }, usage: null });
    expect(job!.id).toBe(id);
    expect((await getTask(id)).status).toBe(409);
    expect((await getFile(id, file)).status).toBe(409);
    expect((await upload(id)).status).toBe(409);
    expect((await getTask(id, auth(job!.lease))).status).toBe(200);
    expect((await getFile(id, file, auth(job!.lease))).status).toBe(200);
  });

  const run = async (id: string) => (await db().select().from(schema.aiRuns).where(eq(schema.aiRuns.id, id)))[0];
});

afterAll(closePool);

it("keeps runner tokens out of logs", () => {
  const token = runnerToken();
  expect(redact(`claim failed for ${token} twice`)).toBe("claim failed for [token] twice");
  expect(redact("tskr_abc")).toBe("[token]");
});
