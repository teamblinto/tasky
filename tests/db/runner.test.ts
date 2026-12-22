// The AI runner's sign-in (docs/security.md §8.15), against real Postgres and
// the parity seed: off without RUNNER_TOKEN_HASH, one bearer token checked
// against one or two hashes, no other credential accepted, rate limited.
// Every token here is made by the test.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { makeSignature } from "better-auth/crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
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

const runnerToken = () => `tskr_${randomBytes(32).toString("base64url")}`;
const hex = (token: string) => createHash("sha256").update(token).digest("hex");
const request = (headers: Record<string, string> = {}) => new Request("https://tasky.test/api/runner/claim", { method: "POST", headers });
const bearer = (token: string) => request({ authorization: `Bearer ${token}` });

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
  afterAll(closePool);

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
    const ctx = await getAuth().$context;
    const session = await ctx.internalAdapter.createSession("demo-omar");
    const cookie = `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session!.token}.${await makeSignature(session!.token, ctx.secret)}`)}`;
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
    for (let i = 0; i < 599; i++) take("runner", now, 600);
    expect(await answer(bearer(token))).toEqual({ status: 200 });
    expect(await answer(bearer(token))).toMatchObject({ status: 429, error: "rate_limited", retryAfter: "1" });
  });
});

it("keeps runner tokens out of logs", () => {
  const token = runnerToken();
  expect(redact(`claim failed for ${token} twice`)).toBe("claim failed for [token] twice");
  expect(redact("tskr_abc")).toBe("[token]");
});
