// SEC-26 (security.md §8.12): logs carry no doc content, emails, tokens or
// cookies. Requests carrying each of them go through the request logger (a
// real HTTP server, as server.ts wires it) and through the real routes; every
// byte printed through console or stdout is captured and searched.
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { makeSignature } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID, seedToRows, type SeedFile } from "@/db/seed/mapping";
import { logLine, logRequests, redact, redactConsole } from "@/server/log";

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
const { resetTokenLimits } = await import("@/server/apiTokens");
const mutationRoute = await import("@/app/api/w/[ws]/m/[name]/route");
const inboxRoute = await import("@/app/api/w/[ws]/inbox/route");

const SLUG = "noor-studio";
const WS = SEED_WORKSPACE_ID;
const OWNER = "demo-omar";
const DEV = "p8w4n1zr6t";
const db = () => getDb();
const params = <T>(p: T) => ({ params: Promise.resolve(p) });

// What must never appear in a log, whatever carries it.
const CONTENT = "Quarterly-plan-secret-paragraph-7f3a";
const EMAIL = "leak.check+sec26@example.com";
const TOKEN = `tsk_${"5e".repeat(16)}`;
const NEVER = [CONTENT, EMAIL, TOKEN];

let out: string[] = [];
const printed = () => out.join("\n");
let cookie = "";
let cookieValue = "";

describe.skipIf(!hasDb)("SEC-26: logs carry no content, emails, tokens or cookies", () => {
  beforeAll(async () => {
    setPublisher(() => undefined);
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await insertRows(db(), seedToRows(seed).rows);
    const ctx = await getAuth().$context;
    const session = (await ctx.internalAdapter.createSession(OWNER))!;
    cookieValue = encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`);
    cookie = `${ctx.authCookies.sessionToken.name}=${cookieValue}`;
  });
  beforeEach(() => {
    out = [];
    resetTokenLimits();
    // Everything that reaches the terminal: console (as server.ts scrubs it) and raw stdout/stderr.
    const keep = (...a: unknown[]) => void out.push(a.map(String).join(" "));
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation(keep);
    redactConsole();
    for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => (out.push(String(chunk)), true));
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    setPublisher(undefined);
    await db().delete(schema.comments).where(eq(schema.comments.taskId, DEV));
    await closePool();
  });

  const expectClean = (label: string) => {
    const text = printed();
    for (const s of [...NEVER, cookieValue]) expect(text.includes(s), `${label}: ${s.slice(0, 12)}… in the log`).toBe(false);
  };

  it("the request logger: no query string, headers or body", async () => {
    const server: Server = createServer((req, res) => {
      logRequests(req, res);
      req.resume().on("end", () => res.end("ok"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const { port } = server.address() as AddressInfo;
      const body = JSON.stringify({ html: `<p>${CONTENT}</p>`, email: EMAIL });
      await new Promise<void>((resolve, reject) => {
        const req = httpRequest(
          {
            port,
            method: "POST",
            path: `/api/w/${SLUG}/m/comment.create?email=${encodeURIComponent(EMAIL)}&token=${TOKEN}`,
            headers: { cookie, authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
          },
          (res) => res.resume().on("end", resolve),
        );
        req.on("error", reject);
        req.end(body);
      });
      await new Promise((r) => setTimeout(r, 20)); // the line is written on "finish"
    } finally {
      await new Promise((r) => server.close(r));
    }
    expect(printed()).toContain(`"path":"/api/w/${SLUG}/m/comment.create"`);
    expectClean("request logger");
  });

  it("the routes: a comment with content and an email, a refused one, and bearer calls", async () => {
    const post = (name: string, body: unknown) =>
      mutationRoute.POST(
        new Request(`${ORIGIN}/api/w/${SLUG}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie }, body: JSON.stringify(body) }),
        params({ ws: SLUG, name }),
      );
    expect((await post("comment.create", { id: "zlogcmt001", taskId: DEV, html: `<p>${CONTENT} ${EMAIL}</p>` })).status).toBe(200);
    // Refused by the schema (an unknown key): the content is in what was refused.
    expect((await post("comment.create", { id: "zlogcmt002", taskId: DEV, html: `<p>${CONTENT}</p>`, extra: EMAIL })).status).toBe(400);
    // The same id again: a database conflict on the server.
    expect((await post("comment.create", { id: "zlogcmt001", taskId: DEV, html: `<p>${CONTENT}</p>` })).status).toBe(409);
    const inbox = (auth: string) => inboxRoute.GET(new Request(`${ORIGIN}/api/w/${SLUG}/inbox?email=${encodeURIComponent(EMAIL)}`, { headers: { authorization: auth } }), params({ ws: SLUG }));
    expect((await inbox(`Bearer ${TOKEN}`)).status).toBe(401);
    expect((await inbox(`Bearer not-a-token ${EMAIL}`)).status).toBe(401);
    expect(printed()).toContain('"msg":"mutation"');
    expectClean("routes");
  });

  it("text we didn't write (library messages, errors) is scrubbed", () => {
    console.error(new Error(`duplicate key value violates unique constraint: Key (email)=(${EMAIL})`));
    console.warn("auth failed for", EMAIL, `Bearer ${TOKEN}`, `cookie: ${cookie}`);
    logLine({ level: "warn", msg: "auth", detail: `user ${EMAIL} token ${TOKEN}` });
    expect(printed()).toContain("[email]");
    expectClean("scrubbed text");
    expect(redact(`__Secure-better-auth.session_token=${cookieValue}; Path=/`)).toBe("__Secure-better-auth.session_token=[redacted]; Path=/");
  });
});
