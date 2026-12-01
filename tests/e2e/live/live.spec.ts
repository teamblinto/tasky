// Phase 4 live updates, two browsers. NEW APP ONLY: the prototype has no
// live updates, so there is nothing to compare against (implementation-plan
// §5.5). Runs against the test build (test-only sign-in, seeded DB); every
// change made here is undone at the end so later specs see the seed.
//
// - A project rename and a share land in the other browser in < 1 s.
// - The guest, once shared, sees the project appear.
// - A killed and restarted server: the client reconnects and re-snapshots
//   (a change made while it was down shows up without a reload).
import { spawn, type ChildProcess } from "node:child_process";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const SLUG = "noor-studio";
const CAMPAIGN = "g7t2k9cm5w";

type Access = { placeType: string; placeId: string; userId: string; kind: "grant" | "revoke" };

async function signedIn(browser: Browser, base: string, as: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const res = await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } });
  expect(res.ok(), `sign in as ${as}`).toBe(true);
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}/dashboard`);
  await expect(page.locator(".zt-aside")).toBeVisible();
  return { context, page };
}

/** A mutation from the page itself: a real same-origin request, with its tab id. */
async function mutate(page: Page, name: string, body: unknown) {
  const status = await page.evaluate(
    async ([slug, name, body]) =>
      (await fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-tab-id": "e2e" }, body: JSON.stringify(body) })).status,
    [SLUG, name, body] as const,
  );
  expect(status, name).toBe(200);
}

/** Campaign's share list as the owner sees it, as access.set arguments. */
async function campaignAccess(page: Page) {
  const snap = (await page.evaluate(async (slug) => (await fetch(`/api/w/${slug}/snapshot`)).json(), SLUG)) as { placeAccess: Access[] };
  const rows = snap.placeAccess.filter((a) => a.placeType === "project" && a.placeId === CAMPAIGN);
  return { placeType: "project", placeId: CAMPAIGN, guests: rows.filter((a) => a.kind === "grant").map((a) => a.userId), removed: rows.filter((a) => a.kind === "revoke").map((a) => a.userId) };
}

// .first(): a project can also be listed under Favourites.
const sidebarProject = (page: Page, name: string) => page.locator(".zt-aside").getByText(name, { exact: true }).first();

test.describe("live updates (new app only)", () => {
  test("a rename and a share reach the other browsers in under a second", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const owner = await signedIn(browser, APP_URL, "owner");
    const member = await signedIn(browser, APP_URL, "member");
    const guest = await signedIn(browser, APP_URL, "guest");
    const before = await campaignAccess(owner.page);
    try {
      await expect(sidebarProject(member.page, "Campaign")).toBeVisible();
      await expect(sidebarProject(guest.page, "Campaign")).toHaveCount(0);

      await mutate(owner.page, "project.rename", { id: CAMPAIGN, name: "Campaign live" });
      await expect(sidebarProject(member.page, "Campaign live")).toBeVisible({ timeout: 1000 });
      // The owner's own tab applied it itself and skipped the echo; the guest never sees it.
      await expect(sidebarProject(guest.page, "Campaign live")).toHaveCount(0);

      await mutate(owner.page, "access.set", { ...before, guests: [...before.guests, "demo-ibrahim"] });
      await expect(sidebarProject(guest.page, "Campaign live")).toBeVisible({ timeout: 1000 });
    } finally {
      await mutate(owner.page, "access.set", before);
      await mutate(owner.page, "project.rename", { id: CAMPAIGN, name: "Campaign" });
      await expect(sidebarProject(guest.page, "Campaign live")).toHaveCount(0);
      await Promise.all([owner.context.close(), member.context.close(), guest.context.close()]);
    }
  });

  test("after a server restart the client reconnects and re-snapshots", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    // A second server on the same test build and database, ours to kill.
    const port = Number(new URL(APP_URL).port) + 1;
    const base = `http://127.0.0.1:${port}`;
    const env = {
      ...process.env,
      NODE_ENV: "production" as const,
      NEXT_TELEMETRY_DISABLED: "1",
      TASKY_TEST_BUILD: "1",
      PORT: String(port),
      DATABASE_URL: process.env.E2E_DATABASE_URL || process.env.DATABASE_URL,
      BETTER_AUTH_SECRET: "e2e-only-secret-0123456789abcdef0123456789abcdef",
      BETTER_AUTH_URL: base,
      GOOGLE_CLIENT_ID: "e2e-client-id",
      GOOGLE_CLIENT_SECRET: "e2e-client-secret",
    };
    let server: ChildProcess | null = null;
    const start = async () => {
      server = spawn(process.execPath, ["dist/server.js"], { env, stdio: "ignore" });
      await expect(async () => expect((await fetch(`${base}/readyz`)).ok).toBe(true)).toPass({ timeout: 60_000 });
    };
    const stop = async () => {
      const s = server;
      server = null;
      if (!s || s.exitCode !== null) return;
      await new Promise((r) => {
        s.once("exit", r);
        s.kill("SIGKILL");
      });
    };

    await start();
    const owner = await signedIn(browser, APP_URL, "owner");
    const member = await signedIn(browser, base, "member");
    try {
      await expect(sidebarProject(member.page, "Campaign")).toBeVisible();
      await stop();
      // Written through the other server while this one is down: its bus never sees it.
      await mutate(owner.page, "project.rename", { id: CAMPAIGN, name: "Campaign restarted" });
      await start();
      await expect(sidebarProject(member.page, "Campaign restarted")).toBeVisible({ timeout: 15_000 });
    } finally {
      await mutate(owner.page, "project.rename", { id: CAMPAIGN, name: "Campaign" });
      await Promise.all([owner.context.close(), member.context.close()]);
      await stop();
    }
  });
});
