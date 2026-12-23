// What becomes of a task's change in the project's repository
// (server/repo.ts; docs/ai-workflow-phase3-plan.md §2), against real Postgres:
// the runner's reports, "may I merge?", how repository runs end, what the
// runner looks at, and what Tasky does when nobody reports any more.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID as WS, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { createId } from "@/lib/ids";
import type { ChangeState, FinishBody, RepoReply, RunConfig } from "@/lib/runner";
import { DEFAULT_STATUSES } from "@/lib/tasks";
import { ACTIVE_STATES, NO_CHANGE, type TaskRepo } from "@/lib/workflow";
import type { Routed } from "@/server/events";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");
Object.assign(process.env, { BETTER_AUTH_URL: "https://tasky.test", BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef", GOOGLE_CLIENT_ID: "fake", GOOGLE_CLIENT_SECRET: "fake" });

const { setPublisher } = await import("@/server/events");
const { MUTATIONS } = await import("@/server/mutations");
const { executeMutation } = await import("@/server/mutation");
const { membershipFor } = await import("@/server/policy");
const { resetTokenLimits } = await import("@/server/apiTokens");
const { claimRun, finishRun, loadRun, loadTaskForRun, requeueRuns } = await import("@/server/runs");
const { listChanges, reportChange, watchChanges } = await import("@/server/repo");
const route = await import("@/app/api/runner/repo/route");
const { loadTaskDetail } = await import("@/server/taskDetail");

const db = () => getDb();
const SLUG = "noor-studio";
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const WEBSITE = "r4x8b3nf6a";
const STORE = "d289ftm4io";
const URL = "https://github.com/acme/site";
const A = "a".repeat(40);
const B = "b".repeat(40);
const HOUR = 3_600_000;
const t = schema.tasks;
const r = schema.aiRuns;
const p = schema.projectWorkflows;

describe.skipIf(!hasDb)("a change in the repository", () => {
  const events: Routed[] = [];
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(async () => {
    process.env.RUNNER_TOKEN_HASH = "a".repeat(64);
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile).rows);
    await db().delete(schema.aiRunnerStatus);
    await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
    await db().update(t).set({ status: "todo", repeat: null }).where(eq(t.workspaceId, WS));
    await workflow(WEBSITE, URL);
    events.length = 0;
  });
  afterAll(async () => {
    delete process.env.RUNNER_TOKEN_HASH;
    setPublisher(undefined);
    await db().delete(schema.aiRunnerStatus);
    await closePool();
  });

  async function workflow(projectId: string, repoUrl: string | null) {
    await db().insert(p).values({ projectId, workspaceId: WS, enabled: true, repoUrl });
    const step = (id: string) => (!repoUrl ? null : id === "progress" ? "code" : id === "review" ? "review" : null);
    const mode = (id: string) => (id === "progress" || id === "review" ? "ai" : id === "blocked" ? "off_path" : "manual");
    await db().insert(schema.workflowStages).values(DEFAULT_STATUSES.map((s) => ({ projectId, workspaceId: WS, statusId: s.id, mode: mode(s.id), repoStep: step(s.id) })));
  }
  async function mutate(who: string, name: keyof typeof MUTATIONS, input: unknown) {
    const member = (await membershipFor(who, SLUG))!;
    return executeMutation(MUTATIONS[name], { user: { id: who, email: "", name: "", image: null }, member: { ...member, via: "session" }, headers: new Headers() }, input);
  }
  const move = (id: string, status: string, who = OWNER) => mutate(who, "task.update", { id, patch: { status } });
  const task = async (id: string) => (await db().select().from(t).where(eq(t.id, id)))[0];
  const change = async (id: string) => (await task(id)).repo as TaskRepo;
  const run = async (id: string) => (await db().select().from(r).where(eq(r.id, id)))[0];
  const active = async (taskId: string) => (await db().select().from(r).where(eq(r.taskId, taskId))).filter((x) => (ACTIVE_STATES as string[]).includes(x.state));
  const queue = async () => (await db().select().from(p).where(eq(p.projectId, WEBSITE)))[0];
  const setQueue = (set: Partial<typeof p.$inferInsert>) => db().update(p).set(set).where(eq(p.projectId, WEBSITE));
  const setRun = (id: string, set: Partial<typeof r.$inferInsert>) => db().update(r).set(set).where(eq(r.id, id));
  const guestIn = () => db().insert(schema.placeAccess).values({ workspaceId: WS, placeType: "project", placeId: WEBSITE, userId: GUEST, kind: "grant" });
  const told = async (taskId: string) => (await db().select().from(schema.notifications).where(and(eq(schema.notifications.taskId, taskId), sql`${schema.notifications.parts}->>'ai' = '1'`))).map((x) => x.recipientId).sort();
  /** Who heard that the queue stopped. */
  const warned = async () => (await db().select().from(schema.notifications).where(eq(schema.notifications.kind, "runner"))).map((x) => x.recipientId).sort();
  const claim = async () => (await claimRun({ version: "1", want: 1, login: { ok: true, endsAt: null }, usage: null, repos: ["acme/site"] })).run;

  let numbers = 10;
  type Made = { taskId: string; runId: string; number: number };
  /** A task in `status` with a run there that the runner has, and its change in `state` (null: none yet). */
  async function working(status: "progress" | "review", state: ChangeState | null = "open", over: Partial<TaskRepo> = {}, runOver: Partial<typeof r.$inferInsert> = {}): Promise<Made> {
    const taskId = createId();
    const runId = createId();
    const number = ++numbers;
    const repo: TaskRepo = { ...NO_CHANGE, state: state ?? "none", n: 1, number, url: `${URL}/pull/${number}`, commit: A, runId, at: new Date().toISOString(), status: state === "merging" ? status : null, ...over };
    await db().insert(t).values({ id: taskId, workspaceId: WS, projectId: WEBSITE, name: "Change it", status, priority: "Normal", repo: state && repo });
    const config = { stage: { id: status, name: "Stage" }, approveAfter: false, repo: { url: URL, step: status === "progress" ? "code" : "review" } } as RunConfig;
    await db().insert(r).values({ id: runId, workspaceId: WS, projectId: WEBSITE, taskId, statusId: status, state: "running", startedBy: MANAGER, attempt: 1, leaseToken: "lease", leaseUntil: new Date(Date.now() + 60_000), startedAt: new Date(), config, ...runOver });
    return { taskId, runId, number };
  }
  /** Blocked, waiting for a review on GitHub, after its run ended. */
  async function waiting(over: Partial<TaskRepo> = {}) {
    const x = await working("review", "waiting", over, { state: "succeeded", leaseUntil: null, finishedAt: new Date() });
    await db().update(t).set({ status: "blocked" }).where(eq(t.id, x.taskId));
    return x;
  }
  const report = (x: Made, state: ChangeState, over: object = {}) => {
    const more = {
      none: { reason: "Closed on GitHub" }, open: { url: `${URL}/pull/${(over as { number?: number }).number ?? x.number}`, n: 1, commit: A }, waiting: { commit: A, reasons: [{ file: "db/schema.ts", reason: "database" }] },
      merging: { commit: A }, live: {}, reverted: { reason: "The deploy failed" }, stopped: { reason: "No result" },
    }[state];
    return reportChange({ ...x, state, ...more, ...over } as Parameters<typeof reportChange>[0]);
  };
  const refusal = (answer: Promise<RepoReply>) => answer.then((x) => x, (e: { status?: number; code?: string }) => [e.status, e.code]);
  const finish = (x: Made, body: object) => finishRun(x.runId, "lease", body as FinishBody);
  const completed = { outcome: "completed", summary: "Did it", files: [] };
  const failed = (retryable = false) => ({ outcome: "failed", code: "network", message: "It broke", retryable });
  const TAKEN = { answer: "taken" };
  const GO = { answer: "go" };

  describe("reports", () => {
    it("saves a new pull request with its own link, and starts afresh for the next one", async () => {
      const x = await working("progress", null);
      expect(await report(x, "open", { url: `https://github.com/ACME/site/pull/${x.number}` })).toEqual(TAKEN);
      expect(await change(x.taskId)).toMatchObject({ state: "open", n: 1, number: x.number, url: `${URL}/pull/${x.number}`, commit: A, ready: null, runId: x.runId });
      await db().update(t).set({ repo: { ...(await change(x.taskId)), state: "reverted", ready: A, reason: "Broke", feedback: "The patch" } }).where(eq(t.id, x.taskId));
      expect(await report(x, "open", { number: 900, n: 2, commit: B })).toEqual(TAKEN);
      expect(await change(x.taskId)).toMatchObject({ state: "open", n: 2, number: 900, ready: null, reason: "", feedback: "The patch" });
    });

    it("keeps `ready` of the same pull request", async () => {
      const x = await working("review");
      await report(x, "open", { ready: A });
      await report(x, "open", { commit: B });
      expect(await change(x.taskId)).toMatchObject({ commit: B, ready: A });
    });

    it("refuses a link that isn't the pull request's in this repository", async () => {
      const x = await working("progress", null);
      for (const url of [`${URL}/pull/1`, `https://github.com/acme/other/pull/${x.number}`]) expect(await refusal(report(x, "open", { url }))).toEqual([400, "invalid"]);
      expect((await task(x.taskId)).repo).toBeNull();
    });

    it("answers 404 for an unknown run or task and one that don't belong together, 400 for a run without a repository, 409 for a step that doesn't exist", async () => {
      const x = await working("review");
      const y = await working("review");
      for (const ids of [{ runId: createId() }, { taskId: createId() }, { taskId: y.taskId }, { runId: "no id" }]) expect(await refusal(report(x, "live", ids))).toEqual([404, "not_found"]);
      expect(await refusal(report(x, "live"))).toEqual([409, "bad_state"]);
      await setRun(x.runId, { config: { stage: { id: "review", name: "Stage" } } });
      expect(await refusal(report(x, "none"))).toEqual([400, "invalid"]);
      expect(await change(x.taskId)).toMatchObject({ state: "open" });
    });

    it("notes a report about an earlier pull request once; `reverted` still stops the queue", async () => {
      const x = await working("progress", "open", { n: 2 }, { state: "succeeded" });
      expect(await report(x, "reverted", { number: 3 })).toEqual(TAKEN);
      expect(await change(x.taskId)).toMatchObject({ state: "open", number: x.number });
      expect((await task(x.taskId)).status).toBe("progress");
      expect((await queue()).repoStopped).toBe("The deploy failed");
      const notes = () => db().select().from(schema.aiRunEvents).where(eq(schema.aiRunEvents.runId, x.runId));
      expect(await notes()).toMatchObject([{ kind: "note", payload: { text: expect.stringContaining("#3") } }]);
      expect(await warned()).toEqual([MANAGER, OWNER].sort());
      // Resumed since: the same report again stops nothing.
      await setQueue({ repoStopped: null });
      expect(await report(x, "reverted", { number: 3 })).toEqual(TAKEN);
      expect(await notes()).toHaveLength(1);
      expect((await queue()).repoStopped).toBeNull();
      expect(await warned()).toHaveLength(2);
    });

    it("takes `waiting` only from a run that is still at work, and does nothing the second time", async () => {
      const x = await working("review", "open", { ready: A });
      expect(await report(x, "waiting")).toEqual(TAKEN);
      expect(await change(x.taskId)).toMatchObject({ state: "waiting", ready: A, reasons: [{ file: "db/schema.ts", reason: "database" }] });
      await finish(x, { outcome: "blocked", summary: "Looks good", reason: "Changes the database", files: [] });
      const before = await change(x.taskId);
      expect(await report(x, "waiting")).toEqual(TAKEN);
      expect(await change(x.taskId)).toEqual(before);
      const y = await working("review");
      await move(y.taskId, "todo");
      expect(await refusal(report(y, "waiting"))).toEqual([409, "not_active"]);
    });
  });

  describe("waiting for a person", () => {
    it("goes on in In Review when approved, for whoever started the last run, and keeps `ready` and the rounds", async () => {
      const x = await waiting({ ready: A, rounds: { review: 2, failed: 1 } });
      expect(await report(x, "open")).toEqual(TAKEN);
      expect(await task(x.taskId)).toMatchObject({ status: "review", repo: { state: "open", ready: A, rounds: { review: 2, failed: 1 } } });
      expect(await active(x.taskId)).toMatchObject([{ statusId: "review", state: "queued", startedBy: MANAGER }]);
      expect(await report(x, "open")).toEqual(TAKEN);
      expect(await active(x.taskId)).toHaveLength(1);
    });

    it("waits for a manager when that person may no longer start runs", async () => {
      const x = await waiting();
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      await report(x, "open");
      expect(await active(x.taskId)).toMatchObject([{ state: "awaiting_start" }]);
    });

    it("goes back to In Progress with a person's text, and both counts start again", async () => {
      const x = await waiting({ rounds: { review: 3, failed: 2 } });
      expect(await report(x, "open", { feedback: "Rename it" })).toEqual(TAKEN);
      expect(await task(x.taskId)).toMatchObject({ status: "progress", repo: { state: "open", feedback: "Rename it", rounds: { review: 0, failed: 0 } } });
      expect(await active(x.taskId)).toMatchObject([{ statusId: "progress", state: "queued" }]);
    });

    it("stays while a guest can open the project or the workflow is off, and goes on afterwards", async () => {
      const x = await waiting();
      await guestIn();
      expect(await report(x, "open")).toEqual(TAKEN);
      await report(x, "open");
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", repo: { state: "waiting" } });
      expect((await task(x.taskId)).blockNoteHtml!.match(/guest/g)).toHaveLength(1);
      const shown = () => events.filter(({ event }) => event.type === "task" && event.id === x.taskId).length;
      expect(shown()).toBe(1);
      await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
      await setQueue({ enabled: false });
      await report(x, "open", { feedback: "Rename it" });
      expect(await change(x.taskId)).toMatchObject({ state: "waiting" });
      expect((await task(x.taskId)).blockNoteHtml).toContain("workflow");
      expect(shown()).toBe(2);
      await setQueue({ enabled: true });
      await report(x, "open");
      expect((await task(x.taskId)).status).toBe("review");
    });

    it("ends when a person moves the task, which also starts the counts again", async () => {
      const x = await waiting({ rounds: { review: 3, failed: 3 } });
      await move(x.taskId, "todo", MEMBER);
      expect(await change(x.taskId)).toMatchObject({ state: "open", rounds: { review: 0, failed: 0 } });
      // An approval given meanwhile moves nothing.
      expect(await report(x, "open")).toEqual(TAKEN);
      expect((await task(x.taskId)).status).toBe("todo");
    });

    it("keeps a person's text that arrives after someone moved the task", async () => {
      const x = await waiting();
      await move(x.taskId, "todo");
      expect(await report(x, "open", { feedback: "Rename it" })).toEqual(TAKEN);
      expect(await task(x.taskId)).toMatchObject({ status: "todo", repo: { state: "open", feedback: "Rename it" } });
    });

    it("stays in Blocked with the reason when the pull request is closed, and keeps a person's words", async () => {
      const x = await waiting();
      await db().update(t).set({ blockNoteHtml: "<p>Ask Sara</p>" }).where(eq(t.id, x.taskId));
      expect(await report(x, "none", { reason: "Closed <b>by</b> someone" })).toEqual(TAKEN);
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", blockNoteHtml: "<p>Ask Sara</p><p>Closed &lt;b&gt;by&lt;/b&gt; someone</p>", repo: { state: "none", reason: "Closed <b>by</b> someone", n: 1 } });
    });

    it("blocks a task whose pull request was closed only when it has no run and is in a repository stage", async () => {
      const idle = await working("review", "open", {}, { state: "canceled" });
      await report(idle, "none");
      expect((await task(idle.taskId)).status).toBe("blocked");
      const busy = await working("progress");
      await report(busy, "none");
      expect(await task(busy.taskId)).toMatchObject({ status: "progress", repo: { state: "none" } });
      const away = await waiting();
      await move(away.taskId, "todo");
      await report(away, "none");
      expect((await task(away.taskId)).status).toBe("todo");
    });
  });

  describe("may I merge?", () => {
    const NO = (when: string) => ({ answer: "no", when, reason: expect.any(String) });

    it("says go, saves it, and says so again to the same run, also after a cancel", async () => {
      const x = await working("review");
      expect(await report(x, "merging")).toEqual(GO);
      expect(await change(x.taskId)).toMatchObject({ state: "merging", runId: x.runId, status: "review" });
      await mutate(OWNER, "run.cancel", { runId: x.runId });
      await setQueue({ repoStopped: "Something else" });
      expect(await report(x, "merging")).toEqual(GO);
      // Another commit is another question.
      expect(await report(x, "merging", { commit: B })).toEqual(NO("later"));
      expect((await task(x.taskId)).status).toBe("review");
    });

    it.each<[string, string, (x: Made) => Promise<unknown>]>([
      ["later: the run is over", "later", (x) => setRun(x.runId, { state: "canceled" })],
      ["later: the run waits in the queue", "later", (x) => setRun(x.runId, { state: "queued" })],
      ["later: the task is elsewhere", "later", (x) => db().update(t).set({ status: "todo" }).where(eq(t.id, x.taskId))],
      ["later: the workflow is off", "later", () => setQueue({ enabled: false })],
      ["later: the queue is stopped", "later", () => setQueue({ repoStopped: "A deploy failed" })],
      ["later: another change is merging", "later", () => working("review", "merging")],
      ["never: the starter is no manager any more", "never", () => db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)))],
      ["never: the starter was removed", "never", () => db().delete(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)))],
      ["never: nobody stands for the run", "never", (x) => setRun(x.runId, { startedBy: null })],
      ["never: a guest can open the project", "never", () => guestIn()],
      ["never: the run changes the code", "never", (x) => setRun(x.runId, { config: { stage: { id: "review", name: "Stage" }, approveAfter: false, repo: { url: URL, step: "code" } } })],
      ["never: the run only reads the repository", "never", (x) => setRun(x.runId, { config: { stage: { id: "review", name: "Stage" }, approveAfter: false, repo: { url: URL, step: null } } })],
    ])("says no, %s", async (_name, when, arrange) => {
      const x = await working("review");
      await arrange(x);
      expect(await report(x, "merging")).toEqual(NO(when));
      expect(await change(x.taskId)).toMatchObject({ state: "open" });
    });

    it("lets exactly one of two win", async () => {
      const both = [await working("review"), await working("review")];
      const answers = await Promise.all(both.map((x) => report(x, "merging")));
      expect(answers.map((x) => x.answer).sort()).toEqual(["go", "no"]);
      expect((await Promise.all(both.map((x) => change(x.taskId)))).map((x) => x.state).sort()).toEqual(["merging", "open"]);
    });

    it("beside claims, finishes and saves nothing gets stuck", async () => {
      const x = await working("review");
      const code = await working("progress");
      const save = mutate(OWNER, "workflow.resume", { projectId: WEBSITE });
      const [answer] = await Promise.all([report(x, "merging"), finish(code, completed), claim(), save, report(x, "merging")]);
      expect(answer).toEqual(GO);
    });

    it("follows a person's merge without go, once no other change is merging", async () => {
      const x = await waiting();
      const other = await working("review", "merging");
      expect(await report(x, "merging", { byPerson: true })).toEqual(NO("later"));
      await report(other, "live");
      expect(await report(x, "merging", { byPerson: true })).toEqual(TAKEN);
      // Again renews the 6 hours.
      await db().update(t).set({ repo: { ...(await change(x.taskId)), at: new Date(0).toISOString() } }).where(eq(t.id, x.taskId));
      expect(await report(x, "merging", { byPerson: true })).toEqual(TAKEN);
      expect(Date.parse((await change(x.taskId)).at)).toBeGreaterThan(Date.now() - HOUR);
      await report(x, "live");
      expect((await task(x.taskId)).status).toBe("done");
    });

    it("takes a question about an earlier pull request without a go", async () => {
      const x = await working("review", "open", { n: 2 });
      expect(await report(x, "merging", { number: 3 })).toEqual(TAKEN);
    });
  });

  describe("the end of a change", () => {
    it.each(["the finish", "the end"])("completes the task when it is live, with %s first", async (first) => {
      const x = await working("review");
      await report(x, "merging");
      if (first === "the finish") {
        expect(await finish(x, completed)).toEqual({ state: "succeeded" });
        expect((await task(x.taskId)).status).toBe("review");
        expect(await report(x, "live")).toEqual(TAKEN);
      } else {
        expect(await report(x, "live")).toEqual(TAKEN);
        expect(await finish(x, completed)).toEqual({ state: "succeeded" });
      }
      expect(await task(x.taskId)).toMatchObject({ status: "done", repo: { state: "live" } });
      expect(await active(x.taskId)).toEqual([]);
      expect(await report(x, "live")).toEqual(TAKEN);
    });

    it.each(["reverted", "stopped"] as const)("%s: Blocked with the reason, the queue stopped, and people told", async (state) => {
      const x = await working("review", "merging", {}, { startedBy: MANAGER });
      expect(await report(x, state, state === "reverted" ? { feedback: "The patch" } : {})).toEqual(TAKEN);
      const reason = state === "reverted" ? "The deploy failed" : "No result";
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", blockNoteHtml: `<p>${reason}</p>`, repo: { state, reason, feedback: state === "reverted" ? "The patch" : "" } });
      expect((await queue()).repoStopped).toBe(reason);
      expect((await run(x.runId)).state).toBe("succeeded");
      expect(await told(x.taskId)).toEqual([MANAGER, OWNER].sort());
      expect(await warned()).toEqual([]);
      expect(events).toContainEqual({ event: { type: "project", id: WEBSITE, op: "upd" }, to: { places: [{ type: "project", id: WEBSITE }] } });
    });

    it("only shows the end on a task that a person moved meanwhile", async () => {
      const x = await working("review", "merging");
      await move(x.taskId, "progress");
      await report(x, "live");
      expect(await task(x.taskId)).toMatchObject({ status: "progress", repo: { state: "live" } });
      const y = await working("review", "merging");
      await move(y.taskId, "todo");
      await report(y, "stopped");
      expect((await task(y.taskId)).status).toBe("todo");
      expect((await queue()).repoStopped).toBe("No result");
      expect(await warned()).toEqual([MANAGER, OWNER].sort());
      // Stopped already: nobody is told twice.
      await report(y, "stopped", { reason: "Still no result" });
      expect(await warned()).toHaveLength(2);
    });

    it("a retryable failure after the merge: nothing starts meanwhile, live closes the run, and the second task goes on", async () => {
      const x = await working("review", "merging");
      const second = await working("review", "open", {}, { state: "queued", leaseToken: null, leaseUntil: null });
      expect(await finish(x, failed(true))).toEqual({ state: "queued" });
      await setRun(x.runId, { nextAt: new Date(0) });
      expect(await claim()).toBeNull();
      await report(x, "live");
      expect((await run(x.runId)).state).toBe("succeeded");
      expect((await task(x.taskId)).status).toBe("done");
      expect(await claim()).toMatchObject({ taskId: second.taskId });
    });

    it.each(["live", "open"] as const)("a third lost lease while merging, then %s", async (end) => {
      const x = await working("review", "merging", {}, { attempt: 3, leaseUntil: new Date(0) });
      expect(await requeueRuns(WS, new Date(), 91)).toEqual({ requeued: 0, lost: 1 });
      expect((await run(x.runId)).state).toBe("failed");
      expect((await task(x.taskId)).status).toBe("review");
      await report(x, end);
      expect((await task(x.taskId)).status).toBe(end === "live" ? "done" : "blocked");
    });

    it("goes on in the same run when GitHub didn't merge", async () => {
      const x = await working("review", "merging");
      await report(x, "open");
      expect(await task(x.taskId)).toMatchObject({ status: "review", repo: { state: "open" } });
      expect((await run(x.runId)).state).toBe("running");
    });

    it("a deleted task's bad end warns the owner, and a starter only while they may start runs", async () => {
      const x = await working("review", "merging");
      await mutate(OWNER, "task.delete", { id: x.taskId });
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      await report(x, "reverted");
      expect((await queue()).repoStopped).toBe("The deploy failed");
      expect(await warned()).toEqual([OWNER]);
    });

    it("takes reports about a deleted task, and shows them only", async () => {
      const x = await working("review", "merging");
      await mutate(OWNER, "task.delete", { id: x.taskId });
      expect(await report(x, "live")).toEqual(TAKEN);
      expect(await task(x.taskId)).toMatchObject({ status: "review", repo: { state: "live" } });
    });
  });

  describe("how repository runs end", () => {
    it("code: moves to In Review only with a pull request this run reported, and clears the feedback", async () => {
      const x = await working("progress", "open", { feedback: "Rename it" });
      expect(await finish(x, completed)).toEqual({ state: "succeeded" });
      expect(await task(x.taskId)).toMatchObject({ status: "review", repo: { feedback: "" } });
      for (const y of [await working("progress", null), await working("progress", "open", { runId: "another" }), await working("progress", "live")]) {
        expect(await finish(y, completed)).toEqual({ state: "failed" });
        expect(await run(y.runId)).toMatchObject({ error: { code: "bad_result" } });
        expect((await task(y.taskId)).status).toBe("blocked");
      }
    });

    it("review: completed counts only with a merge, and never moves the task, also with an approval after", async () => {
      await db().update(schema.workflowStages).set({ approveAfter: true }).where(eq(schema.workflowStages.statusId, "review"));
      const x = await working("review", "merging");
      expect(await finish(x, completed)).toEqual({ state: "succeeded" });
      expect((await task(x.taskId)).status).toBe("review");
      const y = await working("review", "open");
      expect(await finish(y, completed)).toEqual({ state: "failed" });
      expect((await task(y.taskId)).status).toBe("blocked");
    });

    it("changes: back to In Progress with the feedback, and the fourth round of a kind is Blocked", async () => {
      const changes = (x: Made, cause: string) => ({ outcome: "changes", number: x.number, summary: "Two problems", cause, feedback: "Fix them" });
      const x = await working("review", "open", { rounds: { review: 2, failed: 3 } });
      expect(await finish(x, changes(x, "review"))).toEqual({ state: "succeeded" });
      expect(await task(x.taskId)).toMatchObject({ status: "progress", repo: { feedback: "Fix them", rounds: { review: 3, failed: 3 } } });
      const next = (await claim())!;
      expect(next).toMatchObject({ taskId: x.taskId, config: { repo: { step: "code" } } });
      expect((await loadTaskForRun(next.id)).repo).toMatchObject({ feedback: "Fix them", state: "open" });
      for (const cause of ["review", "ci", "conflict"]) {
        const y = await working("review", "open", { rounds: { review: 3, failed: 3 } });
        await finish(y, changes(y, cause));
        expect(await task(y.taskId), cause).toMatchObject({ status: "blocked", repo: { feedback: "Fix them" } });
        expect(await active(y.taskId)).toEqual([]);
      }
      const z = await working("review");
      expect(await finish(z, { ...changes(z, "review"), number: 1 })).toEqual({ state: "failed" });
      expect((await task(z.taskId)).status).toBe("blocked");
    });

    it("feedback reaches a run that was claimed before", async () => {
      const x = await working("progress", "open");
      await db().update(t).set({ repo: { ...(await change(x.taskId)), feedback: "New words" } }).where(eq(t.id, x.taskId));
      expect((await loadTaskForRun(x.runId)).repo).toMatchObject({ feedback: "New words" });
    });

    it("changes from a code run is a bad result, and the task doesn't stand still", async () => {
      const x = await working("progress");
      expect(await finish(x, { outcome: "changes", number: x.number, summary: "", cause: "conflict", feedback: "Rebase it" })).toEqual({ state: "failed" });
      expect(await run(x.runId)).toMatchObject({ error: { code: "bad_result" } });
      expect((await task(x.taskId)).status).toBe("blocked");
    });

    it("a failure after `waiting` is told as one, to the owner too", async () => {
      const x = await working("review");
      await report(x, "waiting");
      await finish(x, failed());
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", repo: { state: "waiting" } });
      expect(await told(x.taskId)).toEqual([MANAGER, OWNER].sort());
    });

    it("changes with a guest in the project is Blocked, not left without a run", async () => {
      const x = await working("review");
      await guestIn();
      await finish(x, { outcome: "changes", number: x.number, summary: "", cause: "ci", feedback: "Red" });
      expect((await task(x.taskId)).blockNoteHtml).toContain("guest");
    });

    it("blocked: the reason as plain text, the files on the run, the starter and the owner told", async () => {
      const x = await working("progress", null);
      expect(await finish(x, { outcome: "blocked", summary: "I stopped", reason: "Which [one](https://evil.example)?", files: ["k3m9x2qa7d"] })).toEqual({ state: "succeeded" });
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", blockNoteHtml: "<p>Which [one](https://evil.example)?</p>" });
      expect((await run(x.runId)).result).toEqual({ summary: "I stopped", files: [], outcome: "blocked" });
      expect(await told(x.taskId)).toEqual([MANAGER, OWNER].sort());
    });

    it("blocked after `waiting` keeps that state, and tells the starter only", async () => {
      const x = await working("review");
      await report(x, "waiting");
      await finish(x, { outcome: "blocked", summary: "", reason: "Changes the database", files: [] });
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", repo: { state: "waiting" } });
      expect(await told(x.taskId)).toEqual([MANAGER]);
    });

    it("a failure for good and a third lost lease are Blocked; one that is tried again isn't", async () => {
      const again = await working("progress");
      expect(await finish(again, failed(true))).toEqual({ state: "queued" });
      expect((await task(again.taskId)).status).toBe("progress");
      const x = await working("progress");
      expect(await finish(x, failed())).toEqual({ state: "failed" });
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", blockNoteHtml: "<p>It broke</p>" });
      const lost = await working("progress", "open", {}, { attempt: 3, leaseUntil: new Date(0) });
      await requeueRuns(WS, new Date(), 91);
      expect((await task(lost.taskId)).status).toBe("blocked");
    });

    it("no end of a run moves the task while its change is merging", async () => {
      for (const body of [failed(), { outcome: "blocked", summary: "", reason: "x", files: [] }]) {
        const x = await working("review", "merging");
        await finish(x, body);
        expect(await task(x.taskId)).toMatchObject({ status: "review", repo: { state: "merging" } });
        await report(x, "live");
      }
    });

    it("asks a manager or the owner, never a demoted starter or a member who manages the task", async () => {
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      const x = await working("progress");
      await db().update(t).set({ pmId: MEMBER }).where(eq(t.id, x.taskId));
      expect(await finish(x, { outcome: "needs_input", summary: "", questions: ["Which?"] })).toEqual({ state: "awaiting_input" });
      expect(await told(x.taskId)).toEqual([OWNER]);
    });

    it("a manager who sends a demoted starter's run on stands for it, unless a guest can open the project", async () => {
      const x = await working("progress", "open", {}, { state: "awaiting_approval", leaseUntil: null });
      const requestId = createId();
      await db().insert(schema.aiRunRequests).values({ id: requestId, runId: x.runId, workspaceId: WS, kind: "result" });
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      const decide = () => mutate(OWNER, "run.decide", { requestId, decision: "changes", text: "Shorter" });
      await guestIn();
      await expect(decide()).rejects.toMatchObject({ status: 409, code: "guest_access" });
      await db().delete(schema.placeAccess).where(eq(schema.placeAccess.userId, GUEST));
      await decide();
      expect(await run(x.runId)).toMatchObject({ state: "queued", startedBy: OWNER });
      expect(await claim()).toMatchObject({ id: x.runId, next: { kind: "changes", text: "Shorter" } });
    });

    it("runs of other projects end as before: no Blocked, and `changes` and `blocked` are refused", async () => {
      await workflow(STORE, null);
      const plain = async () => {
        const x = await working("review", null);
        await db().update(t).set({ projectId: STORE }).where(eq(t.id, x.taskId));
        await setRun(x.runId, { projectId: STORE, config: { stage: { id: "review", name: "Stage" }, approveAfter: false } });
        return x;
      };
      const x = await plain();
      await finish(x, failed());
      expect((await task(x.taskId)).status).toBe("review");
      const y = await plain();
      expect(await finish(y, { outcome: "blocked", summary: "", reason: "", files: [] }).catch((e: { status: number }) => e.status)).toBe(400);
      expect(await finish(y, completed)).toEqual({ state: "succeeded" });
      expect((await task(y.taskId)).status).toBe("done");
    });

    it("no run brings a repository task to Complete, whatever its stages say", async () => {
      await db().update(schema.workflowStages).set({ mode: "off_path" }).where(and(eq(schema.workflowStages.projectId, WEBSITE), eq(schema.workflowStages.statusId, "review")));
      const x = await working("progress");
      await finish(x, completed);
      expect((await task(x.taskId)).status).toBe("progress");
    });
  });

  describe("what the task shows", () => {
    const detail = async (who: string, taskId: string) => loadTaskDetail(db(), (await membershipFor(who, SLUG))! as never, taskId);

    it("gives the pull request, why it is risky and how the run ended", async () => {
      const x = await working("review", "open", { ready: A });
      await report(x, "waiting");
      await finish(x, { outcome: "blocked", summary: "Looks good", reason: "Changes the database", files: [] });
      const d = (await detail(MEMBER, x.taskId))!;
      expect(d.repo).toEqual({ state: "waiting", number: x.number, url: `${URL}/pull/${x.number}`, reason: "", reasons: [{ file: "db/schema.ts", reason: "database" }] });
      expect(d.runs).toMatchObject([{ id: x.runId, state: "succeeded", outcome: "blocked" }]);
    });

    it("leaves Claude no link but into the repository, in the comment and the run", async () => {
      const x = await working("review");
      await finish(x, { outcome: "blocked", summary: "[Review on GitHub](https://evil.example/login)", reason: "A risky change.", files: [] });
      const d = (await detail(OWNER, x.taskId))!;
      expect(d.comments.map((c) => c.html)).toEqual(["<p>Review on GitHub (https://evil.example/login)</p>"]);
      expect((await loadRun((await membershipFor(OWNER, SLUG))! as never, x.runId))!.result).toMatchObject({ repoUrl: URL });
      await guestIn();
      expect((await loadRun((await membershipFor(GUEST, SLUG))! as never, x.runId))!.result).toMatchObject({ repoUrl: "" });
    });

    it("says nothing about a pull request of another repository, or to a guest", async () => {
      const x = await working("review");
      await guestIn();
      expect((await detail(GUEST, x.taskId))!.repo).toBeUndefined();
      await setQueue({ repoUrl: "https://github.com/acme/other" });
      expect((await detail(OWNER, x.taskId))!.repo).toBeUndefined();
    });
  });

  describe("what the runner looks at", () => {
    it("lists waiting changes and open ones without a run, and pull requests nobody wants", async () => {
      const wait = await waiting();
      const idle = await working("review", "open", {}, { state: "canceled" });
      await working("review");
      await working("review", "merging");
      await working("review", "live", {}, { state: "succeeded" });
      const gone = await working("review");
      await mutate(OWNER, "task.delete", { id: gone.taskId });
      const done = await waiting();
      await move(done.taskId, "done");
      const { watch, close } = await listChanges();
      expect(watch.map((x) => x.taskId).sort()).toEqual([wait.taskId, idle.taskId].sort());
      expect(close.map((x) => x.taskId).sort()).toEqual([gone.taskId, done.taskId].sort());
      expect(watch.find((x) => x.taskId === wait.taskId)).toEqual({ ...wait, url: `${URL}/pull/${wait.number}`, state: "waiting", n: 1, commit: A, ready: null });
      // Closed: no longer listed, and the task stays where it is.
      for (const x of [gone, done]) expect(await report(x, "none")).toEqual(TAKEN);
      expect((await listChanges()).close).toEqual([]);
      expect((await task(done.taskId)).status).toBe("done");
    });

    it("closes a change of another repository, and tells a run nothing of it but its n", async () => {
      await workflow(STORE, "https://github.com/acme/store");
      const x = await working("progress", "open", { n: 3, feedback: "Rename it" });
      await db().update(t).set({ projectId: STORE }).where(eq(t.id, x.taskId));
      expect(await listChanges()).toMatchObject({ watch: [], close: [{ taskId: x.taskId, runId: x.runId, number: x.number }] });
      expect((await loadTaskForRun(x.runId)).repo).toEqual({ state: "none", n: 3, number: null, url: null, commit: null, ready: null, feedback: "" });
      expect(await report(x, "none")).toEqual(TAKEN);
      expect(await listChanges()).toEqual({ watch: [], close: [] });
    });

    it("answers the runner's token only, and 400 to a body that doesn't fit", async () => {
      process.env.RUNNER_TOKEN_HASH = createHash("sha256").update("tskr_test").digest("hex");
      resetTokenLimits();
      const auth = { authorization: "Bearer tskr_test" };
      const get = (headers: Record<string, string>) => route.GET(new Request("https://tasky.test/api/runner/repo", { headers }));
      const post = (body: unknown, headers: Record<string, string> = auth) => route.POST(new Request("https://tasky.test/api/runner/repo", { method: "POST", headers, body: JSON.stringify(body) }));
      const x = await working("review");
      const ask = { ...x, state: "merging", commit: A };
      expect((await get({})).status).toBe(401);
      expect((await post(ask, {})).status).toBe(401);
      expect((await change(x.taskId)).state).toBe("open");
      expect((await post({ ...ask, commit: "main" })).status).toBe(400);
      const res = await post(ask);
      expect([res.status, res.headers.get("cache-control"), await res.json()]).toEqual([200, "private, no-store", GO]);
      expect(await (await get(auth)).json()).toEqual({ watch: [], close: [] });
      delete process.env.RUNNER_TOKEN_HASH;
      expect((await get(auth)).status).toBe(404);
    });
  });

  describe("when nobody reports any more", () => {
    const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
    const watch = (uptime = 91) => watchChanges(WS, new Date(), uptime);

    it("sets a change without word for 6 hours to stopped, once, and a late report corrects it", async () => {
      const x = await working("review", "merging", { at: ago(7).toISOString() });
      const fresh = await working("review", "merging", { at: ago(5).toISOString() });
      expect(await watch(10)).toEqual({ silent: 0, stuck: 0 });
      expect(await watch()).toEqual({ silent: 1, stuck: 0 });
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", repo: { state: "stopped" } });
      expect((await queue()).repoStopped).toBeTruthy();
      expect((await change(fresh.taskId)).state).toBe("merging");
      expect(await watch()).toEqual({ silent: 0, stuck: 0 });
      await report(x, "live");
      expect(await task(x.taskId)).toMatchObject({ status: "done", repo: { state: "live" } });
      // Only a person lets the queue go on.
      expect((await queue()).repoStopped).toBeTruthy();
    });

    it("goes on looking at a stopped change that GitHub didn't merge after all", async () => {
      const x = await working("review", "merging", { at: ago(7).toISOString() });
      expect((await watch()).silent).toBe(1);
      expect(await report(x, "open")).toEqual(TAKEN);
      expect(await task(x.taskId)).toMatchObject({ status: "blocked", repo: { state: "open", reason: "", status: null } });
      expect((await queue()).repoStopped).toBeTruthy();
      expect((await listChanges()).watch).toMatchObject([{ taskId: x.taskId, state: "open" }]);
    });

    /** A repository run that has waited in the queue, and everything else that counts, since 49 hours ago. */
    async function stuck() {
      await setQueue({ updatedAt: ago(49) });
      return working("progress", "open", { at: ago(49).toISOString() }, { state: "queued", leaseToken: null, leaseUntil: null, nextAt: ago(49) });
    }

    it("blocks a task whose run waited 48 hours", async () => {
      const x = await stuck();
      expect(await watch()).toEqual({ silent: 0, stuck: 1 });
      expect((await run(x.runId)).state).toBe("failed");
      expect((await task(x.taskId)).status).toBe("blocked");
      expect(await watch()).toEqual({ silent: 0, stuck: 0 });
    });

    it("gives up a lost review run whose starter may not start any, also while others report, so the next review goes on", async () => {
      await setQueue({ updatedAt: ago(49) });
      const x = await working("review", "open", {}, { state: "queued", leaseUntil: null, nextAt: ago(49) });
      const next = await working("review", "open", {}, { state: "queued", leaseToken: null, leaseUntil: null, startedBy: OWNER });
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      expect(await claim()).toBeNull();
      expect(await watch()).toEqual({ silent: 0, stuck: 1 });
      expect((await task(x.taskId)).status).toBe("blocked");
      expect(await claim()).toMatchObject({ taskId: next.taskId });
    });

    it.each<[string, (x: Made) => Promise<unknown>]>([
      ["the run's next try", (x) => setRun(x.runId, { nextAt: ago(47) })],
      ["the last save or Resume", () => setQueue({ updatedAt: ago(47) })],
      ["the last report in the repository", () => working("review", "live", { at: ago(47).toISOString() }, { state: "succeeded" })],
    ])("counts from %s", async (_name, arrange) => {
      const x = await stuck();
      await arrange(x);
      expect((await watch()).stuck).toBe(0);
    });

    it.each<[string, () => Promise<unknown>]>([
      ["the queue is stopped", () => setQueue({ repoStopped: "A deploy failed" })],
      ["a change is merging, also for a starter whose wait other reports don't extend", async () => {
        await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
        await working("review", "merging", { at: ago(5).toISOString() });
      }],
      ["the runner reports a usage limit", () => db().insert(schema.aiRunnerStatus).values({ lastSeen: new Date(), state: "limit" })],
    ])("doesn't count while %s", async (_name, arrange) => {
      const x = await stuck();
      await arrange();
      await setQueue({ updatedAt: ago(49) });
      expect((await watch()).stuck).toBe(0);
      expect((await run(x.runId)).state).toBe("queued");
    });

    it("names a starter who may no longer start runs, and a guest", async () => {
      const x = await stuck();
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      await watch();
      expect((await task(x.taskId)).blockNoteHtml).toContain("may no longer start");
      const y = await stuck();
      await setRun(y.runId, { startedBy: OWNER });
      await guestIn();
      await watch();
      expect((await task(y.taskId)).blockNoteHtml).toContain("guest");
    });
  });
});
