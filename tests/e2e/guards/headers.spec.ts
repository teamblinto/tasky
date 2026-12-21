// SEC-23 (security.md §8.8): every response carries the fixed headers and the
// CSP (report-only until the owner enforces it). Pages get a fresh nonce per
// request and Next puts it on every script; API responses and downloads get
// the policy without one. Checked on the production build (a page, an API
// route) and on the test build (a file download, which needs a session).
// Also the sign-in limit Better Auth applies in production (security.md §4.6).
import { expect, test, type APIResponse } from "@playwright/test";
import pg from "pg";
import { deleteObject } from "../../../server/bucket";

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
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self' https://accounts.google.com",
  "object-src 'none'",
  "report-uri /api/csp-report",
];

/** A downloaded file's own policy, always enforced (server/files.ts): opened on its own, it runs nothing. */
const FILE_POLICY = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox";

/** Asserts every header and returns the policy's nonce (null when it has none). */
function expectHeaders(res: APIResponse, label: string, enforced?: string): string | null {
  const h = res.headers();
  for (const [name, value] of Object.entries(FIXED)) expect(h[name], `${label}: ${name}`).toBe(value);
  // The app-wide policy is report-only until the owner enforces it; a download also enforces its own.
  expect(h["content-security-policy"], `${label}: enforced policy`).toBe(enforced);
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
  // The seed has no files: the owner attaches one to a seed task, and it is removed afterwards.
  const id = "zhdrfile01";
  const body = Buffer.from("headers check\n");
  expect((await request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "owner" } })).ok()).toBe(true);
  try {
    const up = await request.post(`${APP_URL}/api/w/noor-studio/files?ownerType=task&ownerId=p8w4n1zr6t&id=${id}&name=check.txt`, {
      headers: { origin: APP_URL, "content-type": "application/octet-stream", "content-length": String(body.length) },
      data: body,
    });
    expect(up.status(), await up.text()).toBe(200);
    const res = await request.get(`${APP_URL}/api/files/${id}`, { maxRedirects: 0 });
    expect(res.status()).toBe(200);
    expect(await res.text()).toBe("headers check\n");
    expect(expectHeaders(res, "/api/files/:id", FILE_POLICY)).toBeNull();
  } finally {
    const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL || process.env.DATABASE_URL });
    await db.connect();
    try {
      const { rows } = await db.query<{ key: string }>("delete from files where id = $1 returning key", [id]);
      for (const { key } of rows) await deleteObject(key);
    } finally {
      await db.end();
    }
  }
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
