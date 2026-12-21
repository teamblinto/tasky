// SEC-6 (invite gate) and SEC-7 (session cookie flags) end to end against a
// real production build (`pnpm build`, no test-only routes). The prod server
// runs with an https base URL, as in production, and with Google's token
// endpoint answered by tests/e2e/support/fake-google.mjs (harness only), so
// Better Auth's real OAuth callback runs without calling Google.
import { expect, test, type APIRequestContext } from "@playwright/test";

const PROD_ORIGIN = "https://tasky.e2e.test";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** "Continue with Google", then Google's redirect back with this profile. */
async function googleSignIn(request: APIRequestContext, base: string, claims: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const start = await request.post(`${base}/api/auth/sign-in/social`, {
    headers: { origin: PROD_ORIGIN },
    data: { provider: "google", callbackURL: "/", ...extra },
  });
  expect(start.status()).toBe(200);
  const state = new URL((await start.json()).url).searchParams.get("state")!;
  const startCookies = start.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
  const code = b64({ aud: "e2e-client-id", ...claims });
  const callback = await request.get(`${base}/api/auth/callback/google?code=${code}&state=${state}`, {
    // As a browser following Google's redirect.
    headers: { cookie: startCookies.map((c) => c.split(";")[0]).join("; "), accept: "text/html", "sec-fetch-mode": "navigate" },
    maxRedirects: 0,
  });
  const setCookies = callback.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
  return { start, startCookies, callback, setCookies, location: callback.headers()["location"] ?? "" };
}

test.describe("production build", () => {
  test("SEC-7: the session cookie is __Secure-, HttpOnly, Secure, SameSite=Lax", async ({ request }, testInfo) => {
    const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
    const { callback, setCookies, location, startCookies } = await googleSignIn(request, PROD_URL, {
      sub: "e2e-omar",
      email: "omar@example.com",
      email_verified: true,
      name: "Omar",
    });
    expect(callback.status()).toBe(302);
    expect(location).toBe("/");
    const session = setCookies.find((c) => c.startsWith("__Secure-better-auth.session_token="));
    expect(session, setCookies.join("\n")).toBeTruthy();
    for (const flag of [/;\s*HttpOnly/i, /;\s*Secure/i, /;\s*SameSite=Lax/i, /;\s*Path=\//i, /;\s*Max-Age=604800/i]) {
      expect(session).toMatch(flag);
    }
    // The OAuth state cookie uses the same builder.
    const stateCookie = startCookies.find((c) => c.startsWith("__Secure-better-auth.state="));
    expect(stateCookie).toMatch(/;\s*HttpOnly/i);
    expect(stateCookie).toMatch(/;\s*Secure/i);
  });

  test("SEC-6: an uninvited account gets no session and lands on /no-access", async ({ request }, testInfo) => {
    const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
    const { location, setCookies } = await googleSignIn(request, PROD_URL, {
      sub: "e2e-stranger",
      email: "stranger@example.test",
      email_verified: true,
      name: "Stranger",
    });
    expect(new URL(location, PROD_ORIGIN).pathname).toBe("/no-access");
    expect(setCookies.some((c) => /session_token=[^;]+/.test(c) && !/Max-Age=0/i.test(c))).toBe(false);
  });

  test("SEC-6: an invited account with email_verified=false is refused", async ({ request }, testInfo) => {
    const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
    const { location } = await googleSignIn(request, PROD_URL, {
      sub: "e2e-yusuf-unverified",
      email: "yusuf@example.com",
      email_verified: false,
      name: "Yusuf",
    });
    expect(new URL(location, PROD_ORIGIN).pathname).toBe("/no-access");
  });

  test("an AI app's connection goes on after signing in with Google", async ({ request }, testInfo) => {
    const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
    const meta = await (await request.get(`${PROD_URL}/.well-known/oauth-protected-resource/api/mcp`)).json();
    expect(meta).toMatchObject({ resource: `${PROD_ORIGIN}/api/mcp`, authorization_servers: [`${PROD_ORIGIN}/api/auth`] });
    const back = "http://127.0.0.1:9/callback";
    const client = await request.post(`${PROD_URL}/api/auth/oauth2/register`, { data: { client_name: "Guard", redirect_uris: [back], token_endpoint_auth_method: "none" } });
    expect(client.ok(), await client.text()).toBe(true);
    const query = new URLSearchParams({
      client_id: (await client.json()).client_id,
      redirect_uri: back,
      response_type: "code",
      state: "s",
      scope: "tasky:read",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: `${PROD_ORIGIN}/api/mcp`,
    });
    const asked = await request.get(`${PROD_URL}/api/auth/oauth2/authorize?${query}`, { maxRedirects: 0 });
    const login = new URL(asked.headers()["location"], PROD_ORIGIN);
    expect(login.pathname).toBe("/login");
    // The tests above used up the sign-ins allowed from one address in 10 seconds.
    await expect.poll(async () => (await request.post(`${PROD_URL}/api/auth/sign-in/social`, { headers: { origin: PROD_ORIGIN }, data: {} })).status(), { timeout: 30_000, intervals: [11_000] }).not.toBe(429);
    const { location } = await googleSignIn(request, PROD_URL, { sub: "e2e-omar", email: "omar@example.com", email_verified: true, name: "Omar" }, { oauth_query: login.search.slice(1) });
    const consent = new URL(location, PROD_ORIGIN);
    expect(consent.pathname).toBe("/oauth/consent");
    expect(consent.searchParams.get("sig")).toBeTruthy();
  });
});

test("test build: the test-only sign-in issues a real Better Auth session", async ({ request }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const res = await request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "member" } });
  expect(res.status()).toBe(200);
  const cookie = res.headers()["set-cookie"];
  expect(cookie).toMatch(/^better-auth\.session_token=/);
  const session = await request.get(`${APP_URL}/api/auth/get-session`, { headers: { cookie: cookie.split(";")[0] } });
  expect((await session.json())?.user?.id).toBe("demo-yusuf");
});
