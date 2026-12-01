// The test-only sign-in exists in test builds and is absent from production
// builds (implementation-plan risk 11). The production server here is a real
// `next build` without TASKY_TEST_BUILD.
import { expect, test } from "@playwright/test";

test("production build: test-only routes return 404", async ({ request }, testInfo) => {
  const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
  const signIn = await request.post(`${PROD_URL}/api/test-auth/sign-in`, { data: { as: "owner" } });
  expect(signIn.status()).toBe(404);
  const get = await request.get(`${PROD_URL}/api/test-auth/sign-in`);
  expect(get.status()).toBe(404);
  for (const page of ["/__parity/loading", "/__parity/primitives", "/__spike/s7/dashboard"]) {
    expect((await request.get(`${PROD_URL}${page}`)).status(), page).toBe(404);
  }
});

test("production build: /healthz and /readyz answer", async ({ request }, testInfo) => {
  const { PROD_URL } = testInfo.project.metadata as Record<string, string>;
  const health = await request.get(`${PROD_URL}/healthz`);
  // 503 when the prod server has no DATABASE_URL; the body still reports lag.
  expect([200, 503]).toContain(health.status());
  expect(await health.json()).toHaveProperty("eventLoop.p99Ms");
});

test("test build: sign in as any seed user", async ({ request }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  for (const [as, role] of [["owner", "owner"], ["manager", "manager"], ["member", "member"], ["guest", "guest"], ["demo-maryam", "member"]]) {
    const res = await request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as } });
    expect(res.status(), as).toBe(200);
    expect((await res.json()).role).toBe(role);
  }
  const stranger = await request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "demo-zainab" } });
  expect(stranger.status()).toBe(404);
});
