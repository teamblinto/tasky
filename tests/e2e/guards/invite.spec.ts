// Phase 9 D, NEW APP ONLY: the prototype had no real sign-in. The owner
// invites an email from Settings → Team and roles (test build, APP_URL);
// that person then signs in with Google on the production build (PROD_URL,
// Google's token endpoint answered by tests/e2e/support/fake-google.mjs)
// and becomes an active member (SEC-6). Both servers share the E2E
// database. The invite and the account it creates are removed afterwards.
import { expect, test, type APIRequestContext } from "@playwright/test";
import pg from "pg";

const PROD_ORIGIN = "https://tasky.e2e.test";
const WS = "noorstudio";
const EMAIL = "e2e-invitee@example.test";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

function database() {
  const url = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("set E2E_DATABASE_URL for the invite E2E");
  return new pg.Client({ connectionString: url });
}

/** "Continue with Google", then Google's redirect back with this profile (as tests/e2e/guards/auth.spec.ts). */
async function googleSignIn(request: APIRequestContext, base: string, claims: Record<string, unknown>) {
  const start = await request.post(`${base}/api/auth/sign-in/social`, {
    // Its own client IP: Better Auth allows 3 sign-ins per 10 s per IP, and auth.spec.ts signs in 3 times just before.
    headers: { origin: PROD_ORIGIN, "x-forwarded-for": "198.51.100.17" },
    data: { provider: "google", callbackURL: "/" },
  });
  expect(start.status()).toBe(200);
  const state = new URL((await start.json()).url).searchParams.get("state")!;
  const startCookies = start.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
  const callback = await request.get(`${base}/api/auth/callback/google?code=${b64({ aud: "e2e-client-id", ...claims })}&state=${state}`, {
    headers: { cookie: startCookies.map((c) => c.split(";")[0]).join("; ") },
    maxRedirects: 0,
  });
  const setCookies = callback.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
  return { location: callback.headers()["location"] ?? "", setCookies };
}

async function cleanUp(db: pg.Client) {
  await db.query("delete from memberships where workspace_id = $1 and email = $2", [WS, EMAIL]);
  // The account the sign-in created (its sessions and accounts go with it).
  await db.query(`delete from "user" where email = $1`, [EMAIL]);
}

test("invite an email in Settings, sign in as it, become an active member", async ({ browser, request }, testInfo) => {
  const { APP_URL, PROD_URL } = testInfo.project.metadata as Record<string, string>;
  const db = database();
  await db.connect();
  await cleanUp(db);
  const context = await browser.newContext();
  try {
    expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "owner" } })).ok()).toBe(true);
    const page = await context.newPage();
    await page.goto(`${APP_URL}/noor-studio/settings/team`);
    const body = page.locator(".zt-settings-body");
    await body.getByRole("textbox", { name: "Email to invite" }).fill(EMAIL);
    await body.getByRole("button", { name: "Invite member" }).click();
    const row = body.locator(".zt-member-row", { hasText: EMAIL });
    await expect(row).toContainText("Not joined yet");
    await expect.poll(async () => (await db.query("select status from memberships where workspace_id = $1 and email = $2", [WS, EMAIL])).rows[0]?.status).toBe("invited");

    // The invited person signs in with Google: a session, and the invite turns active.
    const { location, setCookies } = await googleSignIn(request, PROD_URL, { sub: "e2e-invitee", email: EMAIL, email_verified: true, name: "Invited Person" });
    expect(new URL(location, PROD_ORIGIN).pathname).not.toBe("/no-access");
    expect(setCookies.some((c) => c.startsWith("__Secure-better-auth.session_token="))).toBe(true);
    const [m] = (await db.query("select status, user_id from memberships where workspace_id = $1 and email = $2", [WS, EMAIL])).rows;
    expect(m.status).toBe("active");
    expect(m.user_id).toBeTruthy();

    // The owner sees them as joined.
    await page.reload();
    await expect(page.locator(".zt-settings-body .zt-member-row", { hasText: "Invited Person" })).toContainText("Joined");
  } finally {
    await cleanUp(db);
    await db.end();
    await context.close();
  }
});
