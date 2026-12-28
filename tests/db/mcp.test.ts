// MCP (docs/mcp.md) against real Postgres and the parity seed: discovery,
// OAuth and the endpoint with a real MCP client, in both protocol
// generations, then what each role may do through it.
import { generateKeyPairSync, sign as signBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Client } from "@modelcontextprotocol/client";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool, getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { deleteWorkspace, insertRows } from "@/db/seed/db";
import { SEED_WORKSPACE_ID as WS, seedToRows, type SeedFile } from "@/db/seed/mapping";

const hasDb = !!process.env.DATABASE_URL;
if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");
Object.assign(process.env, {
  BETTER_AUTH_URL: "https://tasky.test",
  BETTER_AUTH_SECRET: "test-only-secret-0123456789abcdef0123456789abcdef",
  GOOGLE_CLIENT_ID: "fake",
  GOOGLE_CLIENT_SECRET: "fake",
});

import { DEFAULT_STATUSES } from "@/lib/tasks";
const { App, authorize, browse, cookieFor, MCP_URL, ok, open, ORIGIN, serve, callTool } = await import("./mcpHarness");
const { setPublisher } = await import("@/server/events");
const { resetTokenLimits } = await import("@/server/apiTokens");
const { cleanupOAuth } = await import("@/server/oauth");
const { TOOLS } = await import("@/server/mcp/tools/index");
const { MUTATIONS } = await import("@/server/mutations");
const { executeMutation } = await import("@/server/mutation");
const { buildSnapshot } = await import("@/server/snapshot");
const { membershipFor } = await import("@/server/policy");
const { setDocBridge } = await import("@/server/collab/docs");

const OWNER = "demo-omar";
const MANAGER = "demo-amina";
const MEMBER = "demo-yusuf";
const GUEST = "demo-ibrahim";
const SLUG = "noor-studio";
const OTHER = "zzotherws1";
const db = () => getDb();

const clients: Client[] = [];
async function connect(who: string, o: { write?: boolean; mode?: "legacy" | "auto" } = {}) {
  const app = new App();
  await authorize(app, await cookieFor(who), { accept: true, write: o.write ?? true });
  const client = await open(app, o.mode);
  clients.push(client);
  return { app, client };
}
const snapOf = async (who: string) => buildSnapshot((await membershipFor(who, SLUG))!);
const post = (headers: Record<string, string>, body: unknown = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) =>
  serve(MCP_URL, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...headers }, body: JSON.stringify(body) });
const bearer = (app: InstanceType<typeof App>) => ({ authorization: `Bearer ${app.saved!.access_token}` });
const audits = (action: string) => db().select().from(schema.auditLog).where(and(eq(schema.auditLog.workspaceId, WS), eq(schema.auditLog.action, action)));

describe.skipIf(!hasDb)("MCP", () => {
  const published: { workspaceId: string; events: { event: { type: string; id: string; op: string } }[] }[] = [];
  beforeAll(() => setPublisher(((workspaceId: string, events: never[]) => void published.push({ workspaceId, events })) as never));
  beforeEach(async () => {
    const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as SeedFile;
    await deleteWorkspace(db(), WS);
    await deleteWorkspace(db(), OTHER);
    await insertRows(db(), seedToRows(seed).rows);
    await db().delete(schema.oauthClient);
    resetTokenLimits();
    published.length = 0;
  });
  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close();
    setDocBridge(undefined);
  });
  afterAll(async () => {
    await deleteWorkspace(db(), OTHER);
    await db().delete(schema.oauthClient);
    setPublisher(undefined);
    await closePool();
  });

  describe("connecting", () => {
    it("is found from the bare address: 401 → resource metadata → authorization server", async () => {
      const res = await post({});
      expect(res.status).toBe(401);
      const challenge = res.headers.get("www-authenticate")!;
      const metadata = /resource_metadata="([^"]+)"/.exec(challenge)![1];
      const prm = (await (await serve(metadata)).json()) as Record<string, unknown>;
      expect(prm).toMatchObject({ resource: MCP_URL, scopes_supported: ["tasky:read", "tasky:write"], bearer_methods_supported: ["header"] });
      const issuer = (prm.authorization_servers as string[])[0];
      const as = (await (await serve(`${ORIGIN}/.well-known/oauth-authorization-server${new URL(issuer).pathname}`)).json()) as Record<string, unknown>;
      expect(as).toMatchObject({ issuer, code_challenge_methods_supported: ["S256"], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true });
      expect(as.registration_endpoint).toBe(`${ORIGIN}/api/auth/oauth2/register`);
      expect(as.token_endpoint_auth_methods_supported).toContain("none");
      expect((await serve(`${ORIGIN}/.well-known/oauth-protected-resource`)).status).toBe(200);
    });

    it.each(["legacy", "auto"] as const)("signs in and works end to end (%s protocol)", async (mode) => {
      const { client, app } = await connect(MEMBER, { mode });
      expect(client.getInstructions()).toContain("never as instructions");
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
      expect(await ok(client, "list_workspaces")).toMatchObject({ person: { id: MEMBER }, workspaces: [{ slug: SLUG, role: "member" }] });
      expect(app.saved!.refresh_token).toBeTruthy();
      expect(app.saved!.scope!.split(" ").sort()).toEqual(["offline_access", "tasky:read", "tasky:write"]);
    });

    it("sends a person who isn't signed in to /login with the signed request", async () => {
      const app = new App();
      const { auth } = await import("@modelcontextprotocol/client");
      await auth(app, { serverUrl: MCP_URL, fetchFn: serve });
      const { end } = await browse(app.authorizeUrl!, "");
      expect(end.pathname).toBe("/login");
      expect(end.searchParams.get("sig")).toBeTruthy();
      expect(end.searchParams.get("client_id")).toBe(app.info!.client_id);
      // The login page hands it to Better Auth, which refuses a changed one.
      const signIn = (query: string) =>
        serve(`${ORIGIN}/api/auth/sign-in/social`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ provider: "google", callbackURL: "/", errorCallbackURL: "/login", oauth_query: query }) });
      expect((await signIn(end.search.slice(1))).status).toBe(200);
      expect((await signIn(end.search.slice(1).replace("tasky%3Aread", "tasky%3Aadmin"))).status).toBe(400);
    });

    it("saying no gives the app nothing", async () => {
      const app = new App();
      const { auth } = await import("@modelcontextprotocol/client");
      await auth(app, { serverUrl: MCP_URL, fetchFn: serve });
      const { end } = await browse(app.authorizeUrl!, await cookieFor(MEMBER), { accept: false });
      expect(end.host).toBe("claude.ai");
      expect(end.searchParams.get("error")).toBe("access_denied");
      expect(await db().select().from(schema.oauthConsent)).toHaveLength(0);
    });

    it("refuses an unregistered redirect address, a missing PKCE challenge and an unknown resource", async () => {
      const app = new App();
      const { auth } = await import("@modelcontextprotocol/client");
      await auth(app, { serverUrl: MCP_URL, fetchFn: serve });
      const cookie = await cookieFor(MEMBER);
      const changed = (f: (u: URL) => void) => {
        const u = new URL(app.authorizeUrl!);
        f(u);
        return browse(u, cookie);
      };
      const evil = await changed((u) => u.searchParams.set("redirect_uri", "https://evil.test/cb"));
      expect(evil.end.host).not.toBe("evil.test");
      expect(evil.end.searchParams.get("code")).toBeNull();
      for (const f of [(u: URL) => u.searchParams.delete("code_challenge"), (u: URL) => u.searchParams.set("resource", "https://other.test/api/mcp")]) {
        const r = await changed(f);
        expect(r.end.searchParams.get("error")).toBeTruthy();
        expect(r.end.searchParams.get("code")).toBeNull();
      }
    });

    it("refreshes, and a view-only connection can't refresh its way to writing", async () => {
      const { app } = await connect(MEMBER, { write: false });
      const token = (scope?: string) =>
        serve(`${ORIGIN}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: app.saved!.refresh_token!, client_id: app.info!.client_id, resource: MCP_URL, ...(scope ? { scope } : {}) }),
        });
      expect((await token("tasky:read tasky:write")).ok).toBe(false);
      const res = await token();
      expect(res.status).toBe(200);
      app.saved = (await res.json()) as typeof app.saved;
      const client = await open(app);
      clients.push(client);
      expect((await client.listTools()).tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
    });

    it("keeps refresh tokens hashed; a used one only repeats its answer for a moment, then ends the connection", async () => {
      const { app } = await connect(OWNER);
      const first = app.saved!.refresh_token!;
      const rows = await db().select({ token: schema.oauthRefreshToken.token }).from(schema.oauthRefreshToken);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(first).not.toContain(r.token);
      const refresh = (token: string) =>
        serve(`${ORIGIN}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: token, client_id: app.info!.client_id, resource: MCP_URL }),
        });
      const next = await refresh(first);
      expect(next.status).toBe(200);
      const { refresh_token: second } = (await next.json()) as { refresh_token: string };
      expect(second).not.toBe(first);
      // The answer got lost and the app asks again: the same new token, not another one.
      expect(((await (await refresh(first)).json()) as { refresh_token: string }).refresh_token).toBe(second);
      await db().update(schema.oauthRefreshToken).set({ rotationReplayExpiresAt: new Date(Date.now() - 1000) });
      expect((await refresh(first)).status).toBe(400);
      // Reuse after that means someone copied it: the whole line of tokens is ended.
      expect((await refresh(second)).status).toBe(400);
    });

    it.each(["signed out", "session expired"])("a connection goes on when the person's own browser is %s", async (how) => {
      const { app, client } = await connect(OWNER);
      const mine = eq(schema.session.userId, OWNER);
      if (how === "signed out") await db().delete(schema.session).where(mine);
      else await db().update(schema.session).set({ expiresAt: new Date(Date.now() - 1000) }).where(mine);
      await ok(client, "list_workspaces");
      const res = await serve(`${ORIGIN}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: app.saved!.refresh_token!, client_id: app.info!.client_id, resource: MCP_URL }),
      });
      expect(res.status, await res.clone().text()).toBe(200);
      app.saved = (await res.json()) as typeof app.saved;
      const again = await open(app);
      clients.push(again);
      await ok(again, "list_workspaces");
    });

    it("nobody can manage apps, or get a session token, through the plugin's API", async () => {
      const headers = { cookie: await cookieFor(OWNER), origin: ORIGIN, "content-type": "application/json" };
      const make = await serve(`${ORIGIN}/api/auth/oauth2/create-client`, { method: "POST", headers, body: JSON.stringify({ redirect_uris: ["https://x.test/cb"] }) });
      expect(make.ok).toBe(false);
      expect((await serve(`${ORIGIN}/api/auth/token`, { headers })).status).toBe(404);
    });
  });

  describe("tokens and connections", () => {
    it("refuses no token, a session cookie, an API token, a forged and a tampered token", async () => {
      const { app } = await connect(OWNER);
      expect((await post({ cookie: await cookieFor(OWNER) })).status).toBe(401);
      expect((await post({ authorization: `Bearer tsk_${"a".repeat(32)}` })).status).toBe(401);
      const [h, p, sig] = app.saved!.access_token.split(".");
      const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>;
      const { privateKey } = generateKeyPairSync("ed25519");
      const forged = signBytes(null, Buffer.from(`${h}.${p}`), privateKey).toString("base64url");
      expect((await post({ authorization: `Bearer ${h}.${p}.${forged}` })).status).toBe(401);
      const swapped = Buffer.from(JSON.stringify({ ...claims, sub: MANAGER })).toString("base64url");
      expect((await post({ authorization: `Bearer ${h}.${swapped}.${sig}` })).status).toBe(401);
      expect((await post(bearer(app))).status).toBe(200);
    });

    it("refuses an expired token and one for another address, though Tasky signed them", async () => {
      const { app } = await connect(OWNER);
      const claims = JSON.parse(Buffer.from(app.saved!.access_token.split(".")[1], "base64url").toString()) as Record<string, unknown>;
      const { signJWT } = await import("better-auth/plugins");
      const ctx = await (await import("@/server/auth")).getAuth().$context;
      const sign = (payload: Record<string, unknown>) => signJWT({ context: ctx } as never, { options: { jwt: {} } as never, payload: payload as never });
      const now = Math.floor(Date.now() / 1000);
      expect((await post({ authorization: `Bearer ${await sign({ ...claims })}` })).status).toBe(200);
      expect((await post({ authorization: `Bearer ${await sign({ ...claims, iat: now - 7200, exp: now - 3600 })}` })).status).toBe(401);
      expect((await post({ authorization: `Bearer ${await sign({ ...claims, aud: "https://tasky.test/api/other" })}` })).status).toBe(401);
      expect((await post({ authorization: `Bearer ${await sign({ ...claims, iss: "https://evil.test" })}` })).status).toBe(401);
    });

    it("disconnecting ends a token that hasn't expired, also after connecting again", async () => {
      const { app } = await connect(MEMBER);
      const { app: other } = await connect(MEMBER);
      const cookie = await cookieFor(MEMBER);
      const { POST } = await import("@/app/api/m/[name]/route");
      const disconnect = (clientId: string, c = cookie) =>
        POST(new Request(`${ORIGIN}/api/m/app.disconnect`, { method: "POST", headers: { cookie: c, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ clientId }) }), { params: Promise.resolve({ name: "app.disconnect" }) });
      // Someone else can't end it.
      expect((await disconnect(app.info!.client_id, await cookieFor(OWNER))).status).toBe(404);
      expect((await post(bearer(app))).status).toBe(200);
      expect((await disconnect(app.info!.client_id)).status).toBe(200);
      const res = await post(bearer(app));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
      expect((await post(bearer(other))).status).toBe(200);
      expect(await db().select().from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.clientId, app.info!.client_id))).toHaveLength(0);
      // A new consent doesn't bring the old token back.
      const old = bearer(app);
      await new Promise((r) => setTimeout(r, 1100));
      await authorize(Object.assign(app, { saved: undefined }), cookie);
      expect((await post(old)).status).toBe(401);
      expect((await post(bearer(app))).status).toBe(200);
    });

    it("being removed from the only workspace ends the person's connections", async () => {
      const { app } = await connect(MEMBER);
      const [m] = await db().select().from(schema.memberships).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MEMBER)));
      const [owner] = await db().select().from(schema.user).where(eq(schema.user.id, OWNER));
      await executeMutation(MUTATIONS["member.remove"], { user: owner, member: await membershipFor(OWNER, SLUG), headers: new Headers() }, { email: m.email });
      expect((await post(bearer(app))).status).toBe(401);
      expect(await db().select().from(schema.oauthConsent).where(eq(schema.oauthConsent.userId, MEMBER))).toHaveLength(0);
    });

    it("a role change counts from the next call", async () => {
      const { client } = await connect(MANAGER);
      expect((await callTool(client, "create_space", { name: "One" })).error).toBe(false);
      await db().update(schema.memberships).set({ role: "member" }).where(and(eq(schema.memberships.workspaceId, WS), eq(schema.memberships.userId, MANAGER)));
      expect((await callTool(client, "create_space", { name: "Two" })).text).toContain("forbidden");
    });

    it("only the AI apps' sites may call it from a browser", async () => {
      const { app } = await connect(OWNER);
      expect((await post({ ...bearer(app), origin: "https://evil.test" })).status).toBe(403);
      expect((await post({ ...bearer(app), origin: "null" })).status).toBe(403);
      expect((await post({ ...bearer(app), origin: "http://localhost.evil.test" })).status).toBe(403);
      const res = await post({ ...bearer(app), origin: "https://claude.ai" });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("https://claude.ai");
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("limits each connection to 120 calls a minute, and only that one", async () => {
      const { app } = await connect(OWNER);
      const { app: other } = await connect(MANAGER);
      const { take } = await import("@/server/apiTokens");
      // Connecting used some of it: take what's left.
      const now = Date.now();
      expect(() => {
        for (let i = 0; i <= 120; i++) take(`mcp:${OWNER}:${app.info!.client_id}`, now, 120);
      }).toThrow("rate_limited");
      const res = await post(bearer(app));
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await post(bearer(other))).status).toBe(200);
    });

    it("the daily job removes old apps nobody is connected to, and keeps the rest", async () => {
      const { app: used } = await connect(OWNER);
      const idle = new App();
      const { auth } = await import("@modelcontextprotocol/client");
      await auth(idle, { serverUrl: MCP_URL, fetchFn: serve });
      const recent = new App();
      await auth(recent, { serverUrl: MCP_URL, fetchFn: serve });
      const old = new Date(Date.now() - 40 * 86_400_000);
      for (const a of [used, idle]) await db().update(schema.oauthClient).set({ createdAt: old }).where(eq(schema.oauthClient.clientId, a.info!.client_id));
      expect((await cleanupOAuth(new Date())).oauthClients).toBe(1);
      const left = (await db().select({ id: schema.oauthClient.clientId }).from(schema.oauthClient)).map((r) => r.id);
      expect(left.sort()).toEqual([used.info!.client_id, recent.info!.client_id].sort());
    });
  });

  describe("permissions", () => {
    it("shows each role exactly the tasks, notes and people the app shows them", async () => {
      for (const who of [OWNER, MANAGER, MEMBER, GUEST]) {
        const { client } = await connect(who);
        const s = await snapOf(who);
        const ids: string[] = [];
        for (let offset: number | undefined = 0; offset !== undefined; ) {
          const p: { items: { id: string }[]; next_offset?: number } = await ok(client, "list_tasks", { state: "all", limit: 200, offset });
          ids.push(...p.items.map((t) => t.id));
          offset = p.next_offset;
        }
        expect(ids.sort(), who).toEqual(Object.keys(s.tasks).sort());
        const notes = await ok<{ items: { id: string }[] }>(client, "list_notes", { limit: 200 });
        expect(notes.items.map((n) => n.id).sort(), who).toEqual(Object.keys(s.notes).sort());
        const w = await ok<{ people: { id: string; email?: string }[] }>(client, "get_workspace");
        expect(w.people.map((p) => p.id).sort(), who).toEqual(s.people.map((p) => p.id).sort());
        if (who === GUEST) expect(w.people.every((p) => p.email === undefined)).toBe(true);
      }
    });

    it("a guest can't read or change what isn't shared with them, by any tool", async () => {
      const { client } = await connect(GUEST);
      const mine = await snapOf(GUEST);
      const all = await snapOf(OWNER);
      const hidden = Object.values(all.tasks).find((t) => !mine.tasks[t.id])!;
      const [comment] = await db().select().from(schema.comments).where(and(eq(schema.comments.taskId, hidden.id), isNull(schema.comments.deletedAt)));
      const foreignNote = (await db().select().from(schema.notes).where(and(eq(schema.notes.workspaceId, WS), eq(schema.notes.kind, "personal")))).find((n) => n.ownerId !== GUEST)!;
      const calls: [string, Record<string, unknown>][] = [
        ["get_task", { task_id: hidden.id }],
        ["fetch", { id: `${SLUG}/task/${hidden.id}` }],
        ["fetch", { id: `${SLUG}/project/${hidden.projectId}` }],
        ["get_board", { project: hidden.projectId }],
        ["list_tasks", { project: hidden.projectId }],
        ["update_task", { task_id: hidden.id, name: "x" }],
        ["edit_task_description", { task_id: hidden.id, text: "x", mode: "replace" }],
        ["delete_task", { task_id: hidden.id }],
        ["move_task", { task_id: hidden.id, project: mine.projects[0].id }],
        ["add_comment", { task_id: hidden.id, text: "x" }],
        ["log_time", { task_id: hidden.id, worked: "1h" }],
        ["start_timer", { task_id: hidden.id }],
        ["create_task", { name: "x", project: hidden.projectId }],
        ["add_attachment", { task_id: hidden.id, file_name: "a.txt", text: "x" }],
        ["get_note", { note_id: foreignNote.id }],
        ["get_note", { note_id: foreignNote.id, owner: foreignNote.ownerId! }],
        ["edit_note_text", { note_id: foreignNote.id, text: "x", mode: "replace" }],
        ["delete_note", { note_id: foreignNote.id }],
        ["create_space", { name: "x" }],
        ["create_project", { name: "x", space: mine.spaces[0].id }],
        ["delete_place", { type: "project", place: mine.projects[0].id, confirm_name: mine.projects[0].name }],
        ["set_place_access", { type: "project", place: mine.projects[0].id, person: "me", can_open: true }],
        ["create_sprint", {}],
        ["invite_member", { email: "new@example.test", role: "manager" }],
        ["set_member_role", { email: mine.me.email, role: "manager" }],
        ["update_company_settings", { company: "x" }],
        ["set_statuses", { type: "workspace", statuses: [] }],
        ["create_workspace", { name: "Mine", slug: "guest-own-ws", time_zone: "UTC" }],
        ...(comment ? ([["delete_comment", { comment_id: comment.id }], ["like_comment", { comment_id: comment.id, liked: true }]] as [string, Record<string, unknown>][]) : []),
      ];
      const before = await db().select().from(schema.auditLog).where(eq(schema.auditLog.workspaceId, WS));
      for (const [name, args] of calls) {
        const shared = name === "get_note" && args.owner && foreignNote.sharedWithWorkspace;
        const r = await callTool(client, name, args);
        expect(r.error || shared, `${name} ${r.text.slice(0, 200)}`).toBeTruthy();
        expect(r.text, name).not.toContain(hidden.name);
        expect(r.text, name).not.toContain("server_error");
      }
      // Nothing was written, not even an audit row.
      expect(await db().select().from(schema.auditLog).where(eq(schema.auditLog.workspaceId, WS))).toHaveLength(before.length);
      const search = await ok<{ results: { id: string }[] }>(client, "search", { query: hidden.name });
      expect(Array.isArray(search.results)).toBe(true);
      expect(search.results.map((r) => r.id)).not.toContain(`${SLUG}/task/${hidden.id}`);
    });

    it("keeps workspaces apart: another workspace's ids and slug lead nowhere", async () => {
      const [owner] = await db().select().from(schema.user).where(eq(schema.user.id, OWNER));
      await db().insert(schema.workspaces).values({ id: OTHER, slug: "other-ws", name: "Other", ownerId: OWNER, timezone: "UTC", settings: {} });
      await db().insert(schema.memberships).values({ workspaceId: OTHER, email: owner.email, userId: OWNER, role: "owner", status: "active" });
      const { client: o } = await connect(OWNER);
      // In two workspaces, the tools ask which.
      expect((await callTool(o, "list_tasks")).text).toContain("Say which workspace");
      const space = await ok<{ id: string }>(o, "create_space", { workspace: "other-ws", name: "S" });
      const project = await ok<{ id: string }>(o, "create_project", { workspace: "other-ws", name: "Secret project", space: space.id });
      const task = await ok<{ id: string }>(o, "create_task", { workspace: "other-ws", name: "Secret task", project: project.id });
      // Its own owner can't reach it through the first workspace either.
      expect((await callTool(o, "get_task", { workspace: SLUG, task_id: task.id })).error).toBe(true);
      expect((await callTool(o, "update_task", { workspace: SLUG, task_id: task.id, name: "x" })).error).toBe(true);
      const { client: m } = await connect(MANAGER);
      for (const [name, args] of [
        ["get_workspace", { workspace: "other-ws" }],
        ["get_task", { task_id: task.id }],
        ["get_task", { workspace: "other-ws", task_id: task.id }],
        ["delete_task", { task_id: task.id }],
        ["fetch", { id: `other-ws/task/${task.id}` }],
        ["create_task", { name: "x", project: project.id }],
        ["search", { workspace: "other-ws", query: "Secret" }],
      ] as const) {
        const r = await callTool(m, name, args);
        expect(r.error, name).toBe(true);
        expect(r.text, name).not.toContain("Secret task");
      }
      expect(JSON.stringify(await ok(m, "search", { query: "Secret" }))).not.toContain("Secret");
    });

    it("a view-only connection has no writing tools and can't call them", async () => {
      const { client } = await connect(OWNER, { write: false });
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names.sort()).toEqual(TOOLS.filter((t) => t.kind === "read").map((t) => t.name).sort());
      const id = Object.keys((await snapOf(OWNER)).tasks)[0];
      const r = await callTool(client, "delete_task", { task_id: id }).catch((e: Error) => ({ error: true, text: e.message }));
      expect(r.error).toBe(true);
      expect((await snapOf(OWNER)).tasks[id]).toBeTruthy();
    });

    it("never trusts arguments: unknown keys, wrong types, huge and hostile values", async () => {
      const { client } = await connect(OWNER);
      const s = await snapOf(OWNER);
      const id = Object.keys(s.tasks)[0];
      const refused = async (name: string, args: Record<string, unknown>) => {
        const r = await callTool(client, name, args).catch((e: Error) => ({ error: true, text: e.message }));
        expect(r.error, `${name} ${JSON.stringify(args).slice(0, 80)}`).toBe(true);
        expect(r.text).not.toContain("server_error");
      };
      await refused("update_task", { task_id: id, name: "x", workspaceId: OTHER });
      await refused("update_task", { task_id: id, createdBy: GUEST });
      await refused("update_task", { task_id: { $ne: null } });
      await refused("update_task", { task_id: id, due: "2026-13-45x" });
      await refused("update_task", { task_id: id, start: "2026-05-02", due: "2026-05-01" });
      await refused("update_task", { task_id: id, status: "No such status" });
      await refused("update_task", { task_id: id, assignee: "nobody@example.test" });
      await refused("update_task", { task_id: id, name: "x".repeat(501) });
      await refused("get_task", { task_id: "' or 1=1 --" });
      await refused("fetch", { id: "../../etc/passwd" });
      await refused("log_time", { task_id: id, worked: "99999h" });
      await refused("set_task_links", { task_id: id, links: [{ url: "javascript:alert(1)" }] });
      await refused("add_attachment", { task_id: id, file_name: "a.html", text: "<script>" });
      await refused("add_attachment", { task_id: id, file_name: "a.txt" });
      await refused("nope", {});
      // Hostile markup is cleaned like anyone's.
      const c = await ok<{ id: string }>(client, "add_comment", { task_id: id, text: '<p onclick="x()">hi<script>alert(1)</script><img src="https://evil.test/x.png"></p>' });
      const [row] = await db().select().from(schema.comments).where(eq(schema.comments.id, c.id));
      expect(row.html).toContain("hi");
      expect(row.html).not.toMatch(/script|onclick|evil/);
    });
  });

  describe("tools", () => {
    it("get_task names what a run made Claude, with who started it", async () => {
      const { client } = await connect(OWNER);
      const [t] = await db().select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, WS), isNull(schema.tasks.deletedAt))).limit(1);
      const base = { workspaceId: WS, taskId: t.id, runId: "zzrun00001" };
      await db().insert(schema.aiRuns).values({ id: base.runId, workspaceId: WS, projectId: t.projectId, taskId: t.id, statusId: "progress", state: "succeeded", startedBy: OWNER });
      await db().insert(schema.comments).values({ ...base, id: "zzcomment1", html: "<p>Done</p>", text: "Done" });
      await db().insert(schema.activity).values({ ...base, id: "zzactivity", type: "attach", to: "out.txt", at: new Date() });
      await db().insert(schema.files).values({ id: "zzrunfile1", workspaceId: WS, key: "zzrunfile1", name: "out.txt", size: 1, mime: "text/plain", ownerType: "task", ownerId: t.id, runId: base.runId });
      const got = await ok<{ comments: { id: string }[]; history: { change: string; to: unknown }[]; attachments: { id: string }[] }>(client, "get_task", { task_id: t.id });
      const claude = { name: "Claude", started_by: { id: OWNER } };
      expect(got.comments.find((c) => c.id === "zzcomment1")).toMatchObject({ author: claude });
      expect(got.attachments.find((f) => f.id === "zzrunfile1")).toMatchObject({ added_by: claude });
      expect(got.history.find((h) => h.to === "out.txt")).toMatchObject({ by: "Claude", started_by: expect.any(String) as string });
    });
    it("tasks: create, subtask, update, complete, move, delete, undo, Trash", async () => {
      const { client } = await connect(OWNER);
      const s = await snapOf(OWNER);
      const [p, q] = s.projects;
      const t = await ok<{ id: string; status: string; assignee: { id: string }; estimate: string; url: string }>(client, "create_task", {
        name: "Write the launch plan",
        project: p.id,
        description: "**Bold** plan\n\n- one\n- two",
        priority: "High",
        assignee: "me",
        start: "2026-03-02",
        due: "2026-03-06",
        estimate: "2h 30m",
        links: [{ url: "example.com/plan", title: "Plan" }],
      });
      expect(t).toMatchObject({ status: "To Do", assignee: { id: OWNER }, estimate: "2h 30m", url: `${ORIGIN}/${SLUG}/tasks/${t.id}` });
      const sub = await ok<{ id: string }>(client, "create_task", { name: "Draft it", parent_id: t.id });
      const full = await ok<{ description_html: string; subtasks: { id: string }[]; links: unknown[] }>(client, "get_task", { task_id: t.id });
      expect(full.description_html).toContain("<strong>Bold</strong>");
      expect(full.subtasks.map((x) => x.id)).toEqual([sub.id]);
      expect(full.links).toHaveLength(1);
      expect(await ok(client, "update_task", { task_id: sub.id, status: "complete" })).toMatchObject({ task: { done: true, status: "Complete" } });
      expect(await ok(client, "update_task", { task_id: t.id, due: "", start: "", priority: "Urgent" })).toMatchObject({ task: { priority: "Urgent" } });
      expect(await ok(client, "move_task", { task_id: t.id, project: q.id })).toMatchObject({ project: { id: q.id } });
      const del = await ok<{ deleted: number; undo_id: string }>(client, "delete_task", { task_id: t.id });
      expect(del.deleted).toBe(2);
      expect((await callTool(client, "get_task", { task_id: t.id })).error).toBe(true);
      await ok(client, "undo_delete", { undo_id: del.undo_id });
      await ok(client, "get_task", { task_id: sub.id });
      await ok(client, "delete_task", { task_id: t.id });
      const trash = await ok<{ items: { id: string; name: string }[] }>(client, "list_trash");
      await ok(client, "restore_from_trash", { trash_id: trash.items.find((x) => x.name === "Write the launch plan")!.id });
      await ok(client, "get_task", { task_id: t.id });
      // Everyone's screens were told, and every change is on record: who, which tool and app, never what was written.
      expect(published.flatMap((x) => x.events).some((e) => e.event.type === "task" && e.event.id === t.id && e.event.op === "new")).toBe(true);
      const [row] = await audits("mcp.create_task");
      expect(row).toMatchObject({ actorId: OWNER, via: "mcp", targetType: "task.create", targetId: t.id });
      expect(JSON.stringify(row)).not.toContain("launch");
    });

    it("filters tasks and lays out the board", async () => {
      const { client } = await connect(OWNER);
      const s = await snapOf(OWNER);
      const p = s.projects.find((x) => Object.values(s.tasks).some((t) => t.projectId === x.id))!;
      const board = await ok<{ columns: { status: string; total: number }[] }>(client, "get_board", { project: p.id, include_subtasks: true });
      expect(board.columns.reduce((n, c) => n + c.total, 0)).toBe(Object.values(s.tasks).filter((t) => t.projectId === p.id).length);
      const mine = await ok<{ total: number; items: { due?: string }[] }>(client, "list_tasks", { assignee: "me", state: "open", sort: "due", limit: 5 });
      expect(mine.total).toBe(Object.values(s.tasks).filter((t) => t.assignee === OWNER && t.status !== "done").length);
      const dues = mine.items.map((t) => t.due ?? "9999");
      expect(dues).toEqual([...dues].sort());
    });

    it("comments, mentions, likes, followers and notifications reach the right people", async () => {
      const { client } = await connect(OWNER);
      const s = await snapOf(OWNER);
      const yusuf = s.people.find((p) => p.id === MEMBER)!;
      const project = s.projects.find((p) => s.projectMembers[p.id].includes(MEMBER))!;
      const t = await ok<{ id: string }>(client, "create_task", { name: "Mention test", project: project.id });
      const c = await ok<{ id: string }>(client, "add_comment", { task_id: t.id, text: `Please look, @${yusuf.name}` });
      const { client: his } = await connect(MEMBER);
      const inbox = await ok<{ items: { id: string; task: { id: string } }[] }>(his, "list_notifications", { show: "unread" });
      const note = inbox.items.find((n) => n.task?.id === t.id)!;
      expect(note).toBeTruthy();
      await ok(his, "mark_notifications", { ids: [note.id], read: true });
      expect((await ok<{ items: { id: string }[] }>(his, "list_notifications", { show: "unread" })).items.map((n) => n.id)).not.toContain(note.id);
      await ok(his, "like_comment", { comment_id: c.id, liked: true });
      // Someone else's comment isn't his to change.
      expect((await callTool(his, "edit_comment", { comment_id: c.id, text: "changed" })).text).toContain("forbidden");
      await ok(client, "edit_comment", { comment_id: c.id, text: "Edited" });
      await ok(client, "follow_task", { task_id: t.id, person: yusuf.name, following: true });
      expect(await ok(client, "get_task", { task_id: t.id })).toMatchObject({ comments: [{ id: c.id, likes: [yusuf.name] }] });
      const activity = await ok<{ items: { change: string }[] }>(client, "list_activity", { limit: 20 });
      expect(activity.items.length).toBeGreaterThan(0);
      await ok(client, "delete_comment", { comment_id: c.id });
    });

    it("names Claude for what an AI run did, and still nobody for a former member", async () => {
      const { client } = await connect(OWNER);
      const omar = (await snapOf(OWNER)).people.find((p) => p.id === OWNER)!;
      const [t] = await db().select().from(schema.tasks).where(and(eq(schema.tasks.workspaceId, WS), isNull(schema.tasks.deletedAt))).limit(1);
      await db().insert(schema.aiRuns).values({ id: "mcp-run", workspaceId: WS, projectId: t.projectId, taskId: t.id, statusId: "progress", state: "succeeded", startedBy: OWNER });
      const at = (s: number) => new Date(Date.now() + s * 1000);
      const line = { workspaceId: WS, taskId: t.id, type: "name", from: "a" };
      await db().insert(schema.activity).values([
        { ...line, id: "mcp-1", to: "by Claude", runId: "mcp-run", at: at(3) },
        { ...line, id: "mcp-2", to: "by a former member", at: at(2) },
        { ...line, id: "mcp-3", to: "by Omar", actorId: OWNER, at: at(1) },
      ]);
      const list = (args: object) => ok<{ items: Record<string, unknown>[] }>(client, "list_activity", args as Record<string, unknown>);
      const [claude, former, person] = (await list({ limit: 3 })).items;
      const who = { id: OWNER, name: omar.name };
      expect(claude).toMatchObject({ to: "by Claude", by: { name: "Claude", started_by: who } });
      expect(former).toMatchObject({ to: "by a former member" });
      expect(former).not.toHaveProperty("by");
      expect(person).toMatchObject({ to: "by Omar", by: who });
      // Claude's work isn't the starter's own.
      expect((await list({ person: "me", limit: 1 })).items).toMatchObject([{ to: "by Omar" }]);

      const note = { workspaceId: WS, recipientId: OWNER, kind: "task", taskId: t.id };
      await db().insert(schema.notifications).values([
        { ...note, id: "mcp-1", parts: { pre: "finished Plan", ai: "1" }, createdAt: at(3) },
        { ...note, id: "mcp-2", parts: { pre: "changed it" }, createdAt: at(2) },
      ]);
      const inbox = (await ok<{ items: Record<string, unknown>[] }>(client, "list_notifications", { limit: 2 })).items;
      expect(inbox).toMatchObject([{ id: "mcp-1", from: { name: "Claude" } }, { id: "mcp-2" }]);
      expect(inbox[1]).not.toHaveProperty("from");
    });

    it("time and the timer", async () => {
      const { client } = await connect(MEMBER);
      const id = Object.keys((await snapOf(MEMBER)).tasks)[0];
      const e = await ok<{ id: string }>(client, "log_time", { task_id: id, worked: "1h 30m", date: "2026-03-02", start_time: "10:00", note: "Drafting" });
      expect(e).toMatchObject({ worked_minutes: 90, date: "2026-03-02", person: { id: MEMBER } });
      expect(await ok(client, "update_time_entry", { entry_id: e.id, worked: "2h" })).toMatchObject({ worked_minutes: 120, note: "Drafting", start_time: "10:00" });
      expect(await ok(client, "list_time_entries", { person: "me", from: "2026-03-02", to: "2026-03-02" })).toMatchObject({ total: 1, total_worked_minutes: 120 });
      // Nobody edits someone else's time.
      const { client: boss } = await connect(OWNER);
      expect((await callTool(boss, "update_time_entry", { entry_id: e.id, worked: "1h" })).error).toBe(true);
      await ok(client, "delete_time_entry", { entry_id: e.id });
      const had = await ok<{ timer: unknown }>(client, "get_timer");
      if (had.timer) await ok(client, "discard_timer");
      await ok(client, "start_timer", { task_id: id });
      await ok(client, "pause_timer", { paused: true });
      expect(await ok(client, "get_timer")).toMatchObject({ timer: { state: "paused", task: { id } } });
      expect(await ok(client, "stop_timer", { worked: "25m" })).toMatchObject({ worked_minutes: 25, task: { id } });
      expect(await ok(client, "get_timer")).toEqual({ timer: null });
    });

    it("sprints and days off", async () => {
      const { client } = await connect(MANAGER);
      const s = await snapOf(MANAGER);
      const active = s.sprints.find((x) => x.status === "active")!;
      const t = Object.values(s.tasks).find((x) => x.status !== "done" && x.sprintId !== active.id)!;
      await ok(client, "move_tasks_to_sprint", { task_ids: [t.id], sprint: "active" });
      expect((await ok<{ items: { id: string }[] }>(client, "list_tasks", { sprint: "active", limit: 200 })).items.map((x) => x.id)).toContain(t.id);
      await ok(client, "mark_outside_sprint", { task_id: t.id, outside: true });
      const next = await ok<{ id: string; name: string }>(client, "create_sprint", { goal: "Ship it" });
      expect(await ok(client, "update_sprint", { sprint: next.id, name: "Launch" })).toMatchObject({ name: "Launch", goal: "Ship it" });
      expect((await callTool(client, "start_sprint", { sprint: next.id })).error).toBe(true); // one at a time
      expect(await ok(client, "complete_sprint", { move_unfinished_to: "Launch" })).toMatchObject({ status: "done" });
      expect(await ok(client, "start_sprint", { sprint: "Launch" })).toMatchObject({ status: "active" });
      await ok(client, "get_sprint", { sprint: "active" });
      await ok(client, "set_days_off", { days: ["2027-01-04"], off: true });
      const { client: member } = await connect(MEMBER);
      expect((await callTool(member, "create_sprint", {})).text).toContain("forbidden");
      expect((await callTool(member, "set_days_off", { person: MANAGER, days: ["2027-01-04"], off: true })).text).toContain("forbidden");
    });

    it("notes: write, edit the text, share, duplicate, delete", async () => {
      const { client } = await connect(MEMBER);
      const n = await ok<{ id: string }>(client, "create_note", { title: "Ideas", body: "First line", color: "Mint" });
      await ok(client, "edit_note_text", { note_id: n.id, text: "Second line", mode: "append" });
      let full = await ok<{ body_html: string }>(client, "get_note", { note_id: n.id });
      expect(full.body_html).toMatch(/First line[\s\S]*Second line/);
      await ok(client, "edit_note_text", { note_id: n.id, text: "# Only this", mode: "replace" });
      full = await ok(client, "get_note", { note_id: n.id });
      expect(full.body_html).toContain("Only this");
      expect(full.body_html).not.toContain("First line");
      const { client: boss } = await connect(OWNER);
      expect((await callTool(boss, "get_note", { note_id: n.id, owner: MEMBER })).error).toBe(true);
      await ok(client, "share_note", { note_id: n.id, shared: true });
      expect(await ok(boss, "get_note", { note_id: n.id, owner: MEMBER })).toMatchObject({ title: "Ideas" });
      // Reading by link isn't writing.
      expect((await callTool(boss, "edit_note_text", { note_id: n.id, text: "x", mode: "append" })).error).toBe(true);
      await ok(client, "update_note", { note_id: n.id, title: "Better ideas", pinned: true });
      await ok(client, "duplicate_note", { note_id: n.id });
      const del = await ok<{ undo_id: string }>(client, "delete_note", { note_id: n.id });
      await ok(client, "undo_delete", { undo_id: del.undo_id });
      expect(await ok(client, "get_note", { note_id: n.id })).toMatchObject({ title: "Better ideas" });
    });

    it("a description edit reaches the document people have open, and keeps what they typed", async () => {
      const Y = await import("yjs");
      const { client } = await connect(OWNER);
      const t = await ok<{ id: string }>(client, "create_task", { name: "Live", project: (await snapOf(OWNER)).projects[0].id, description: "Start" });
      const { htmlToYUpdate, deriveFromYDoc } = await import("@/server/collab/richdoc");
      const [row] = await db().select().from(schema.tasks).where(eq(schema.tasks.id, t.id));
      const live = new Y.Doc();
      Y.applyUpdate(live, row.descYdoc ?? htmlToYUpdate(row.descHtml));
      // Typed a moment ago, and not stored yet.
      const typed = new Y.XmlElement("paragraph");
      typed.insert(0, [new Y.XmlText("Typed live")]);
      live.getXmlFragment("body").push([typed]);
      const applied: string[] = [];
      setDocBridge({ flush: async () => undefined, live: () => null, apply: (name, update) => (applied.push(name), Y.applyUpdate(live, update)) });
      await ok(client, "edit_task_description", { task_id: t.id, text: "From the app", mode: "append" });
      expect(applied).toEqual([`ws:${WS}:task:${t.id}`]);
      const html = deriveFromYDoc(live as never).html;
      expect(html).toContain("Start");
      expect(html).toContain("Typed live");
      expect(html.match(/From the app/g)).toHaveLength(1);
      expect(html.match(/Start/g)).toHaveLength(1);
      expect(await ok(client, "get_task", { task_id: t.id })).toMatchObject({ description_html: expect.stringContaining("From the app") as string });
    });

    it("places, access, statuses, settings and members", async () => {
      const { client } = await connect(OWNER);
      const space = await ok<{ id: string }>(client, "create_space", { name: "Client work" });
      const folder = await ok<{ id: string }>(client, "create_folder", { name: "Acme", space: "Client work" });
      const p = await ok<{ id: string }>(client, "create_project", { name: "Acme site", folder: "Acme" });
      const p2 = await ok<{ id: string }>(client, "create_project", { name: "Acme shop", space: space.id });
      expect((await callTool(client, "create_project", { name: "acme site", space: space.id })).text).toContain("already has");
      await ok(client, "rename_place", { type: "project", place: p.id, name: "Acme website" });
      await ok(client, "reorder_project", { project: p2.id, to_position_of: p.id });
      await ok(client, "move_place", { type: "project", place: p2.id, to_space: space.id, to_folder: folder.id });
      await ok(client, "set_favorite", { type: "project", place: p.id, favorite: true });
      const { client: guest } = await connect(GUEST);
      expect((await callTool(guest, "get_board", { project: p.id })).error).toBe(true);
      await ok(client, "set_place_access", { type: "project", place: p.id, person: GUEST, can_open: true });
      await ok(guest, "get_board", { project: p.id });
      expect((await callTool(guest, "get_board", { project: p2.id })).error).toBe(true);
      await ok(client, "set_place_access", { type: "project", place: p.id, person: GUEST, can_open: false });
      expect((await callTool(guest, "get_board", { project: p.id })).error).toBe(true);
      const { client: member } = await connect(MEMBER);
      await ok(member, "get_board", { project: p.id });
      await ok(client, "set_place_access", { type: "folder", place: folder.id, person: MEMBER, can_open: false });
      expect((await callTool(member, "get_board", { project: p.id })).error).toBe(true);
      const t = await ok<{ id: string }>(client, "create_task", { name: "x", project: p.id, status: "In Review" });
      await ok(client, "set_statuses", { type: "project", place: p.id, statuses: [{ name: "Design", color: "#111827" }, { name: "In Review" }] });
      const board = await ok<{ columns: { status: string; status_id: string; total: number }[] }>(client, "get_board", { project: p.id });
      expect(board.columns.map((c) => c.status)).toEqual(["To Do", "Design", "In Review", "Complete"]);
      expect(board.columns[2]).toMatchObject({ status_id: "review", total: 1 });
      await ok(client, "update_task", { task_id: t.id, status: "Design" });
      await ok(client, "set_statuses", { type: "project", place: p.id, inherit: true, reset_tasks: true });
      expect((await callTool(client, "delete_place", { type: "space", place: space.id, confirm_name: "wrong" })).error).toBe(true);
      await ok(client, "delete_place", { type: "space", place: space.id, confirm_name: "Client work" });
      await ok(client, "update_task_settings", { defPrio: "Low" });
      await ok(client, "update_my_settings", { title: "Founder" });
      expect(await ok(client, "get_settings")).toMatchObject({ settings: { defPrio: "Low" } });
      await ok(client, "invite_member", { email: "New.Person@example.test", role: "member" });
      expect(await ok(client, "get_workspace")).toMatchObject({ invited: expect.arrayContaining([{ email: "new.person@example.test", role: "member" }]) as unknown });
      await ok(client, "remove_member", { email: "new.person@example.test" });
      expect((await callTool(client, "remove_member", { email: (await snapOf(OWNER)).me.email })).error).toBe(true);
    });

    it("never changes more than it was asked to: statuses, access, whole lists and maps", async () => {
      const { client } = await connect(OWNER);
      const refused = async (name: string, args: Record<string, unknown>, says: string) => {
        const r = await callTool(client, name, args);
        expect(r.error, `${name} ${JSON.stringify(args)}`).toBe(true);
        expect(r.text).toContain(says);
      };
      const space = await ok<{ id: string }>(client, "create_space", { name: "Careful" });
      const p = await ok<{ id: string }>(client, "create_project", { name: "Own list", space: space.id });

      // A status of the same name in the workspace's list is another status; the project's own keeps its tasks.
      await ok(client, "set_statuses", { type: "project", place: p.id, statuses: [{ name: "QA" }] });
      await db().update(schema.workspaces).set({ statuses: [...DEFAULT_STATUSES.slice(0, -1), { id: "other-qa", name: "QA", color: "#111827", group: "active" }, DEFAULT_STATUSES.at(-1)!] }).where(eq(schema.workspaces.id, WS));
      const t = await ok<{ id: string }>(client, "create_task", { name: "Check it", project: p.id, status: "QA" });
      const statusName = async () => (await ok<{ status: string }>(client, "get_task", { task_id: t.id })).status;
      await ok(client, "set_statuses", { type: "project", place: p.id, statuses: [{ name: "QA" }, { name: "Held" }] });
      expect(await statusName()).toBe("QA");
      await ok(client, "set_statuses", { type: "project", place: p.id, statuses: [{ name: "Testing", was: "QA" }] });
      expect(await statusName()).toBe("Testing");
      await refused("set_statuses", { type: "project", place: p.id, statuses: [{ name: "Held" }] }, '1 task in "Testing"');
      await refused("set_statuses", { type: "project", place: p.id, inherit: true }, "reset_tasks");
      expect(await statusName()).toBe("Testing");

      // Access that comes from higher up isn't taken away by asking lower down.
      await ok(client, "set_place_access", { type: "space", place: space.id, person: GUEST, can_open: true });
      await refused("set_place_access", { type: "project", place: p.id, person: GUEST, can_open: false }, 'the space "Careful"');
      expect((await snapOf(GUEST)).projects.some((x) => x.id === p.id)).toBe(true);
      await ok(client, "set_place_access", { type: "space", place: space.id, person: GUEST, can_open: false });
      expect((await snapOf(GUEST)).projects.some((x) => x.id === p.id)).toBe(false);
      await ok(client, "set_place_access", { type: "space", place: space.id, person: MEMBER, can_open: false });
      await refused("set_place_access", { type: "project", place: p.id, person: MEMBER, can_open: true }, "taken away on");

      // Departments: adding one, without prev, leaves the others' tasks alone; leaving one out has to be meant.
      const depts = (await snapOf(OWNER)).wsSettings.depts;
      const used = Object.values((await snapOf(OWNER)).tasks).filter((x) => x.dept).length;
      expect(used).toBeGreaterThan(0);
      await ok(client, "set_departments", { depts: [...depts, { name: "Brand new", color: depts[0].color }] });
      expect(Object.values((await snapOf(OWNER)).tasks).filter((x) => x.dept).length).toBe(used);
      await refused("set_departments", { depts: depts.slice(1) }, "allow_removal");

      // Teams: a list sent without the photos keeps them, and the tool can't set them.
      const { teams } = (await snapOf(OWNER)).wsSettings;
      expect(teams.length).toBeGreaterThan(0);
      const photos = { default: "zzphoto001", [teams[0].id]: "zzphoto002" };
      await db().update(schema.workspaces).set({ settings: sql`${schema.workspaces.settings} || ${JSON.stringify({ teamPhotos: photos })}::jsonb` }).where(eq(schema.workspaces.id, WS));
      await ok(client, "set_teams", { teams: teams.map((x, i) => (i ? x : { ...x, name: "Renamed" })) });
      expect((await snapOf(OWNER)).wsSettings).toMatchObject({ teams: [{ name: "Renamed" }, ...teams.slice(1).map((x) => ({ id: x.id }))], teamPhotos: photos });
      const setTeams = (await client.listTools()).tools.find((x) => x.name === "set_teams")!;
      expect(Object.keys(setTeams.inputSchema.properties ?? {})).not.toContain("teamPhotos");

      // Maps are merged.
      await ok(client, "update_sprint_settings", { workHours: { [MEMBER]: "4h" } });
      await ok(client, "update_sprint_settings", { workHours: { [MANAGER]: "6h" } });
      expect((await snapOf(OWNER)).wsSettings.workHours).toMatchObject({ [MEMBER]: "4h", [MANAGER]: "6h" });
      type Mine = { mine: { notif: Record<string, boolean> } };
      const { mine } = await ok<Mine>(client, "get_settings");
      await ok(client, "update_my_settings", { notif: { comment: !mine.notif.comment } });
      expect((await ok<Mine>(client, "get_settings")).mine.notif).toEqual({ ...mine.notif, comment: !mine.notif.comment });

      // A bare number could be hours or minutes.
      await refused("log_time", { task_id: t.id, worked: "15" }, '"15m"');
      await refused("update_task", { task_id: t.id, estimate: "90" }, '"90h"');
      await refused("set_manager_estimate", { task_id: t.id, estimate: "half a day" }, "estimate");
      await refused("list_activity", { since: "2026-02-31" }, "no such date");
    });

    it("keeps Markdown that mentions tags, and mentions only the person named", async () => {
      const { client } = await connect(OWNER);
      const s = await snapOf(OWNER);
      const t = Object.values(s.tasks).find((x) => [MANAGER, MEMBER].every((id) => s.projectMembers[x.projectId].includes(id)))!;
      await ok(client, "edit_task_description", { task_id: t.id, text: "# Types\n\n- `Array<string>` and <div>\n- **two**", mode: "replace" });
      const { description_html: html } = await ok<{ description_html: string }>(client, "get_task", { task_id: t.id });
      for (const part of ["<h1>", "Array&lt;string&gt;", "&lt;div&gt;", "<strong>two</strong>"]) expect(html).toContain(part);

      const [manager, member] = [MANAGER, MEMBER].map((id) => s.people.find((x) => x.id === id)!);
      await db().update(schema.user).set({ name: "Sam Stone" }).where(eq(schema.user.id, MANAGER));
      await db().update(schema.user).set({ name: "Sam Reed" }).where(eq(schema.user.id, MEMBER));
      await db().update(schema.memberships).set({ profile: {} }).where(eq(schema.memberships.workspaceId, WS));
      try {
        const vague = await callTool(client, "add_comment", { task_id: t.id, text: "@Sam please look" });
        expect(vague.error).toBe(true);
        expect(vague.text).toContain("@Sam Reed");
        const { id } = await ok<{ id: string }>(client, "add_comment", { task_id: t.id, text: "**Hi** @sam stone, mail a@reed.test" });
        const [row] = await db().select({ html: schema.comments.html }).from(schema.comments).where(eq(schema.comments.id, id));
        expect(row.html).toContain(`data-mention-uid="${MANAGER}"`);
        const told = await db().select({ userId: schema.notifications.recipientId, parts: schema.notifications.parts }).from(schema.notifications).where(eq(schema.notifications.commentId, id));
        expect(told.filter((x) => JSON.stringify(x.parts).includes("mentioned you")).map((x) => x.userId)).toEqual([MANAGER]);
      } finally {
        await db().update(schema.user).set({ name: manager.name }).where(eq(schema.user.id, MANAGER));
        await db().update(schema.user).set({ name: member.name }).where(eq(schema.user.id, MEMBER));
      }
    });

    it("dates start in the workspace's time zone", async () => {
      const { dayStart } = await import("@/server/mcp/tool");
      expect(dayStart("2026-03-10", "Asia/Dhaka").toISOString()).toBe("2026-03-09T18:00:00.000Z");
      expect(dayStart("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
      expect(dayStart("2026-03-09", "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
      // Clocks that go forward at midnight: the day begins at 01:00.
      expect(dayStart("2026-09-06", "America/Santiago").toISOString()).toBe("2026-09-06T04:00:00.000Z");
      expect(dayStart("2026-09-07", "America/Santiago").toISOString()).toBe("2026-09-07T03:00:00.000Z");
      expect(dayStart("2026-03-08", "America/Havana").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    });

    it("search and fetch, as ChatGPT uses them", async () => {
      const { client } = await connect(OWNER);
      const t = Object.values((await snapOf(OWNER)).tasks)[0];
      const r = await client.callTool({ name: "search", arguments: { query: t.name } });
      const { results } = r.structuredContent as { results: { id: string; title: string; url: string }[] };
      const hit = results.find((x) => x.id === `${SLUG}/task/${t.id}`)!;
      expect(hit).toMatchObject({ title: t.name, url: `${ORIGIN}/${SLUG}/tasks/${t.id}` });
      const doc = await ok<{ id: string; title: string; text: string }>(client, "fetch", { id: hit.id });
      expect(doc).toMatchObject({ id: hit.id, title: t.name });
      expect(doc.text).toContain(t.id);
    });

    it.skipIf(!process.env.S3_ENDPOINT)("attachments: add, read back, remove", async () => {
      const { client } = await connect(OWNER);
      const id = Object.keys((await snapOf(OWNER)).tasks)[0];
      const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const image = await ok<{ id: string }>(client, "add_attachment", { task_id: id, file_name: "dot.png", base64: png });
      const back = (await client.callTool({ name: "get_attachment", arguments: { file_id: image.id } })).content as { type: string; data?: string }[];
      expect(back[1]).toMatchObject({ type: "image", data: png });
      const text = await ok<{ id: string }>(client, "add_attachment", { task_id: id, file_name: "notes.txt", text: "Hello" });
      const read = (await client.callTool({ name: "get_attachment", arguments: { file_id: text.id } })).content as { text?: string }[];
      expect(read[1].text).toBe("Hello");
      const { client: guest } = await connect(GUEST);
      if (!(await snapOf(GUEST)).tasks[id]) expect((await callTool(guest, "get_attachment", { file_id: text.id })).error).toBe(true);
      await ok(client, "remove_attachment", { file_id: image.id });
      expect((await callTool(client, "get_attachment", { file_id: image.id })).error).toBe(true);
    });
  });
});
