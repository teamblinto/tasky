// Page-level access flows on the test build (real sessions through the
// test-only sign-in): where each kind of visitor lands.
import { expect, test } from "@playwright/test";

test("signed out: a workspace link goes to /login?next= and keeps the link", async ({ page }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await page.goto(`${APP_URL}/noor-studio/inbox#comment-x`);
  await page.waitForURL(/\/login\?next=/);
  expect(new URL(page.url()).searchParams.get("next")).toBe("/noor-studio/inbox#comment-x");
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
});

test("signed out: / goes to /login", async ({ page }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await page.goto(`${APP_URL}/`);
  await page.waitForURL(/\/login$/);
});

test("signed in: / and /login go to the workspace; uppercase links go lowercase", async ({ page, context }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  expect((await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "member" } })).ok()).toBe(true);
  await page.goto(`${APP_URL}/`);
  await page.waitForURL(/\/noor-studio\/dashboard$/);
  await page.goto(`${APP_URL}/login`);
  await page.waitForURL(/\/noor-studio\/dashboard$/);
  await page.goto(`${APP_URL}/Noor-Studio/inbox`);
  await page.waitForURL(/\/noor-studio\/inbox$/);
  await expect(page).toHaveTitle("Inbox · Noor Studio");
});

test("signed in to a workspace you're not in: the access message, no data", async ({ page, context }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "guest" } });
  const res = await page.goto(`${APP_URL}/someone-else/dashboard`);
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: "You don't have access to this workspace" })).toBeVisible();
  const snapshot = await context.request.get(`${APP_URL}/api/w/someone-else/snapshot`);
  expect(snapshot.status()).toBe(403);
});

test("a member can't open manager-only pages: /team falls back to the dashboard", async ({ page, context }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "member" } });
  await page.goto(`${APP_URL}/noor-studio/team`);
  await page.waitForURL(/\/noor-studio\/dashboard$/);
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Team" })).toHaveCount(0);
});
