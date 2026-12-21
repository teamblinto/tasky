// The MCP tests' stand-in for a deployed server and an AI app: requests go
// to the real route handlers in-process, and `connect` is a real client
// (@modelcontextprotocol/client) that finds, registers with and signs in to
// Tasky the way Claude and ChatGPT do.
import { auth, Client, StreamableHTTPClientTransport, type OAuthClientInformationMixed, type OAuthClientProvider, type OAuthTokens } from "@modelcontextprotocol/client";
import { makeSignature } from "better-auth/crypto";
import { getAuth } from "@/server/auth";

export const ORIGIN = "https://tasky.test";
export const MCP_URL = `${ORIGIN}/api/mcp`;
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

export async function cookieFor(userId: string): Promise<string> {
  const ctx = await getAuth().$context;
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session) throw new Error(`no session for ${userId}`);
  return `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, ctx.secret)}`)}`;
}

/** Every request the client made, for asserting what goes over the wire. */
export const seen: { method: string; path: string; status: number }[] = [];

export const serve = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  const res = await dispatch(request, pathname);
  seen.push({ method: request.method, path: pathname, status: res.status });
  return res;
};

async function dispatch(request: Request, pathname: string): Promise<Response> {
  const m = request.method as "GET" | "POST";
  if (pathname === "/api/mcp") return (await import("@/app/api/mcp/route"))[m](request);
  if (pathname.startsWith("/api/auth/")) return (await import("@/app/api/auth/[...all]/route"))[m](request);
  const get = async (mod: Promise<{ GET: (r: Request) => Promise<Response> }>) => (m === "GET" ? (await mod).GET(request) : new Response(null, { status: 405 }));
  if (pathname.startsWith("/.well-known/oauth-protected-resource")) return get(import("@/app/.well-known/oauth-protected-resource/[[...path]]/route"));
  if (pathname.startsWith("/.well-known/oauth-authorization-server")) return get(import("@/app/.well-known/oauth-authorization-server/[[...path]]/route"));
  return new Response(null, { status: 404 });
}

/** An AI app that keeps its registration and tokens in memory. */
export class App implements OAuthClientProvider {
  info: OAuthClientInformationMixed | undefined;
  saved: OAuthTokens | undefined;
  verifier = "";
  authorizeUrl: URL | undefined;
  readonly redirectUrl = CALLBACK;
  readonly scope: string | undefined;
  constructor(scope?: string) {
    this.scope = scope;
  }
  get clientMetadata() {
    return { client_name: "Claude", redirect_uris: [CALLBACK], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", ...(this.scope ? { scope: this.scope } : {}) };
  }
  state = () => "state-123";
  clientInformation = () => this.info;
  saveClientInformation = (info: OAuthClientInformationMixed) => void (this.info = info);
  tokens = () => this.saved;
  saveTokens = (t: OAuthTokens) => void (this.saved = t);
  redirectToAuthorization = (url: URL) => void (this.authorizeUrl = url);
  saveCodeVerifier = (v: string) => void (this.verifier = v);
  codeVerifier = () => this.verifier;
}

/** The person's browser: opens the authorize address, and answers the consent page. Returns where it ends up. */
export async function browse(url: URL, cookie: string, answer: { accept: boolean; write?: boolean } = { accept: true, write: true }): Promise<{ consent: URL | null; end: URL }> {
  const res = await serve(url, { headers: { cookie, accept: "text/html", "sec-fetch-mode": "navigate" } });
  const to = new URL(res.headers.get("location") ?? "", ORIGIN);
  if (to.pathname !== "/oauth/consent") return { consent: null, end: to };
  const asked = (to.searchParams.get("scope") ?? "").split(" ");
  const scope = asked.filter((s) => s !== "tasky:write" || answer.write !== false).join(" ");
  const done = await serve(`${ORIGIN}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: { cookie, origin: ORIGIN, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ accept: answer.accept, ...(answer.accept ? { scope } : {}), oauth_query: to.search.slice(1) }),
  });
  const body = (await done.json()) as { url?: string };
  if (!body.url) throw new Error(`consent failed: ${done.status} ${JSON.stringify(body)}`);
  return { consent: to, end: new URL(body.url, ORIGIN) };
}

/** Registers, signs in as the owner of `cookie` and gets tokens. */
export async function authorize(app: App, cookie: string, answer?: { accept: boolean; write?: boolean }): Promise<void> {
  await auth(app, { serverUrl: MCP_URL, fetchFn: serve });
  const { end } = await browse(app.authorizeUrl!, cookie, answer);
  const code = end.searchParams.get("code");
  if (!code) throw new Error(`no code: ${end}`);
  await auth(app, { serverUrl: MCP_URL, authorizationCode: code, iss: end.searchParams.get("iss") ?? undefined, fetchFn: serve });
}

export async function open(app: App, mode: "legacy" | "auto" = "auto"): Promise<Client> {
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode } });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: app, fetch: serve }));
  return client;
}

export type Answer = { error: boolean; text: string; data: Record<string, never> & Record<string, unknown> };
export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Answer> {
  const r = await client.callTool({ name, arguments: args });
  const first = (r.content as { type: string; text?: string }[])[0];
  const text = first?.text ?? "";
  let data: unknown = {};
  try {
    data = JSON.parse(text);
  } catch {
    // An error's text.
  }
  return { error: !!r.isError, text, data: data as Answer["data"] };
}

/** A tool call that has to work. */
export async function ok<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await callTool(client, name, args);
  if (r.error) throw new Error(`${name}: ${r.text}`);
  return r.data as T;
}
