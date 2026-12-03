// SEC-23 (security.md §8.8): every response carries the fixed headers and the
// CSP (report-only until the owner enforces it). Pages get a fresh nonce per
// request and Next puts it on every script; API responses and downloads get
// the policy without one. Checked on the production build (a page, an API
// route) and on the test build (a file download, which needs a session).
// Also the sign-in limit Better Auth applies in production (security.md §4.6).
import { expect, test, type APIResponse } from "@playwright/test";
import pg from "pg";

const PROD_ORIGIN = "https://tasky.e2e.test";

const FIXED: Record<string, string> = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin",
};

/** The §8.8 directives, in order; script-src is checked separately (its nonce varies). */
const DIRECTIVES = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: https://lh3.googleusercontent.com",
  "font-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self' https://accounts.google.com",
  "object-src 'none'",
  "report-uri /api/csp-report",
];

/** Asserts every header and returns the policy's nonce (null when it has none). */
function expectHeaders(res: APIResponse, label: string): string | null {
  const h = res.headers();
  for (const [name, value] of Object.entries(FIXED)) expect(h[name], `${label}: ${name}`).toBe(value);
  expect(h["content-security-policy"], `${label}: enforced before the owner says so`).toBeUndefined();
  const policy = h["content-security-policy-report-only"] ?? "";
  const parts = policy.split("; ");
  for (const d of DIRECTIVES) expect(parts, `${label}: ${d}`).toContain(d);
  expect(parts.find((p) => p.startsWith("connect-src ")), `${label}: connect-src`).toMatch(/^connect-src 'self' wss?:\/\/[^\s;]+$/);
  const script = parts.find((p) => p.startsWith("script-src ")) ?? "";
  expect(script, `${label}: script-src`).toMatch(/^script-src 'self'( 'nonce-[A-Za-z0-9+/=]+')? 'strict-dynamic'$/);
  return /'nonce-([^']+)'/.exec(script)?.[1] ?? null;
}

test("a page: every header, and a fresh nonce on every script", async ({ request }, testInfo) => {
  const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
  const nonces: string[] = [];
  for (let i = 0; i < 2; i++) {
    const res = await request.get(`${PROD_URL}/login`);
    expect(res.status()).toBe(200);
    const nonce = expectHeaders(res, "/login");
    expect(nonce, "a page's policy has a nonce").toBeTruthy();
    nonces.push(nonce!);
    const scripts = [...(await res.text()).matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag, "each script carries this response's nonce").toContain(`nonce="${nonce}"`);
  }
  expect(nonces[0]).not.toBe(nonces[1]);
});

test("an API route: every header, a policy without a nonce", async ({ request }, testInfo) => {
  const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
  const res = await request.get(`${PROD_URL}/api/w/noor-studio/snapshot`);
  expect(res.status()).toBe(401);
  expect(expectHeaders(res, "API")).toBeNull();
});

test("a file download: every header", async ({ request }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL || process.env.DATABASE_URL });
  await db.connect();
  let id: string;
  try {
    const { rows } = await db.query("select id from files where deleted_at is null order by id limit 1");
    expect(rows.length, "the seed has a file").toBe(1);
    id = rows[0].id;
  } finally {
    await db.end();
  }
  expect((await request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "owner" } })).ok()).toBe(true);
  const res = await request.get(`${APP_URL}/api/files/${id}`, { maxRedirects: 0 });
  expect(res.status()).toBe(200);
  expect(expectHeaders(res, "/api/files/:id")).toBeNull();
});

test("Better Auth: a fourth sign-in from one IP within 10 s is refused", async ({ request }, testInfo) => {
  const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
  const statuses: number[] = [];
  for (let i = 0; i < 4; i++) {
    const res = await request.post(`${PROD_URL}/api/auth/sign-in/social`, {
      // An IP no other guard uses.
      headers: { origin: PROD_ORIGIN, "x-forwarded-for": "198.51.100.231" },
      data: { provider: "google", callbackURL: "/" },
    });
    statuses.push(res.status());
  }
  expect(statuses).toEqual([200, 200, 200, 429]);
});
