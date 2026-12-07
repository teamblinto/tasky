// Leave days (Sprints → Team) against real Postgres and the parity seed,
// through the real mutation and snapshot routes:
// - who may set whose leave: their own, anyone's for owners and managers
// - the snapshot's days off carry it (with the test build's sample days)
// - removing a day; a person outside the workspace is refused
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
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
const snapshotRoute = await import("@/app/api/w/[ws]/snapshot/route");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");

const SLUG = "noor-studio";
const WS = SEED_WORKSPACE_ID;
const db = () => getDb();
const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const OUTSIDER = "demo-leave-outsider";

const cookies: Record<string, string> = {};
async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}
const params = <T>(p: T) => ({ params: Promise.resolve(p) });
async function call(who: string, body: unknown) {
  const res = await mutationRoute.POST(
    new Request(`${ORIGIN}/api/w/${SLUG}/m/leave.set`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie: cookies[who] }, body: JSON.stringify(body) }),
    params({ ws: SLUG, name: "leave.set" }),
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: string; result?: { userId: string; days: string[] } } };
}
async function daysOff(who: string) {
  const res = await snapshotRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/snapshot`, { headers: { cookie: cookies[who] } }), params({ ws: SLUG }));
  return ((await res.json()) as { sprintTime: { daysOff: Record<string, string[]> } }).sprintTime.daysOff;
}
const stored = async (uid: string) =>
  (await db().select({ day: schema.leaveDays.day }).from(schema.leaveDays).where(and(eq(schema.leaveDays.workspaceId, WS), eq(schema.leaveDays.userId, uid)))).map((r) => r.day).sort();

describe.skipIf(!hasDb)("leave days", () => {
  const events: Routed[] = [];
  async function reseed() {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    await db().insert(schema.user).values({ id: OUTSIDER, name: "Outsider", email: "outsider@example.com", emailVerified: true }).onConflictDoNothing();
    for (const uid of [OWNER, MANAGER, MEMBER, GUEST]) cookies[uid] = await cookieFor(uid);
    events.length = 0;
  }
  beforeAll(() => setPublisher((_ws, evs) => events.push(...evs)));
  beforeEach(reseed);
  afterAll(async () => {
    setPublisher(undefined);
    await db().delete(schema.user).where(eq(schema.user.id, OUTSIDER));
    await closePool();
  });

  it("everyone sets their own; owners and managers set anyone's; others are refused", async () => {
    const day = ["2026-12-09"];
    expect((await call(MEMBER, { userId: MEMBER, days: day, leave: true })).status).toBe(200);
    expect((await call(GUEST, { userId: GUEST, days: day, leave: true })).status).toBe(200);
    expect((await call(MEMBER, { userId: GUEST, days: day, leave: true })).status).toBe(403);
    expect((await call(GUEST, { userId: OWNER, days: day, leave: true })).status).toBe(403);
    expect((await call(MANAGER, { userId: OWNER, days: day, leave: true })).status).toBe(200);
    expect((await call(OWNER, { userId: MANAGER, days: ["2026-12-10"], leave: true })).status).toBe(200);
    expect(await stored(OWNER)).toEqual(["2026-12-09"]);
    expect(await stored(MANAGER)).toEqual(["2026-12-10"]);
  });

  it("the snapshot carries it to everyone, and the event reaches the workspace", async () => {
    const res = await call(MANAGER, { userId: MEMBER, days: ["2026-12-10", "2026-12-09"], leave: true });
    expect(res.status).toBe(200);
    expect(events).toEqual([{ event: { type: "member", id: MEMBER, op: "upd" }, to: "workspace" }]);
    // Yusuf's sample day (test build) stays alongside.
    const expected = process.env.TASKY_TEST_BUILD === "1" ? ["2026-12-08", "2026-12-09", "2026-12-10"] : ["2026-12-09", "2026-12-10"];
    expect(res.body.result).toEqual({ userId: MEMBER, days: expected });
    expect((await daysOff(GUEST))[MEMBER]).toEqual(expected);
    expect((await daysOff(OWNER))[MEMBER]).toEqual(expected);
  });

  it("removing days, and marking a day twice", async () => {
    await call(MEMBER, { userId: MEMBER, days: ["2026-12-09", "2026-12-10"], leave: true });
    expect((await call(MEMBER, { userId: MEMBER, days: ["2026-12-09"], leave: true })).status).toBe(200);
    expect((await call(MEMBER, { userId: MEMBER, days: ["2026-12-09"], leave: false })).status).toBe(200);
    expect(await stored(MEMBER)).toEqual(["2026-12-10"]);
  });

  it("someone outside the workspace, and a date that doesn't exist, are refused", async () => {
    expect((await call(OWNER, { userId: OUTSIDER, days: ["2026-12-09"], leave: true })).status).toBe(404);
    expect((await call(OWNER, { userId: MEMBER, days: ["2026-02-30"], leave: true })).status).toBe(400);
    expect((await call(OWNER, { userId: MEMBER, days: [], leave: true })).status).toBe(400);
    expect(await stored(OUTSIDER)).toEqual([]);
  });
});
