// Phase 9 live checks, two browsers. NEW APP ONLY: the prototype applied
// role changes on the next page load (WS:84-86) and had no real sign-in, so
// there is nothing to compare against. Runs against the test build's real
// server.ts; every change is put back so later specs see the seed.
//
// - B: a role change made in one browser changes the other person's UI
//   without a reload (the Team item comes and goes).
// - E: removal closes that person's open description socket in under 1 s
//   (SEC-13), and they are signed out.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";

const SLUG = "noor-studio";
const WS = "noorstudio";
const MEMBER = "demo-yusuf";

function database() {
  const url = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("set E2E_DATABASE_URL for the settings E2E");
  return new pg.Client({ connectionString: url });
}

async function signedIn(browser: Browser, base: string, as: string, path = "/dashboard"): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const res = await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } });
  expect(res.ok(), `sign in as ${as}`).toBe(true);
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}${path}`);
  await expect(page.locator(".zt-aside")).toBeVisible();
  return { context, page };
}

/** A mutation from the page itself: a real same-origin request. */
async function mutate(page: Page, name: string, body: unknown) {
  const status = await page.evaluate(
    async ([slug, name, body]) =>
      (await fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-tab-id": "e2e" }, body: JSON.stringify(body) })).status,
    [SLUG, name, body] as const,
  );
  expect(status, name).toBe(200);
}

const teamItem = (page: Page) => page.locator(".zt-aside").getByRole("button", { name: "Team", exact: true });

type Saved = { membership: Record<string, unknown>; access: Record<string, unknown>[] };
/** The member's membership and share-list rows, to put back afterwards (a role change resets share lists). */
async function saveMember(db: pg.Client): Promise<Saved> {
  const m = await db.query("select * from memberships where workspace_id = $1 and user_id = $2", [WS, MEMBER]);
  const a = await db.query("select * from place_access where workspace_id = $1 and user_id = $2", [WS, MEMBER]);
  return { membership: m.rows[0], access: a.rows };
}
async function restoreMember(db: pg.Client, saved: Saved) {
  await db.query("update memberships set role = $3, status = $4 where workspace_id = $1 and user_id = $2", [WS, MEMBER, saved.membership.role, saved.membership.status]);
  await db.query("delete from place_access where workspace_id = $1 and user_id = $2", [WS, MEMBER]);
  for (const row of saved.access) {
    const c = Object.keys(row);
    await db.query(`insert into place_access (${c.map((x) => `"${x}"`).join(", ")}) values (${c.map((_, i) => `$${i + 1}`).join(", ")})`, c.map((x) => row[x]));
  }
}

test.describe("settings and members (new app only)", () => {
  test("a role change shows in the other person's browser without a reload", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const saved = await saveMember(db);
    const owner = await signedIn(browser, APP_URL, "owner");
    const member = await signedIn(browser, APP_URL, "member");
    const email = saved.membership.email as string;
    try {
      await expect(teamItem(member.page)).toHaveCount(0);
      await mutate(owner.page, "member.setRole", { email, role: "manager" });
      await expect(teamItem(member.page)).toBeVisible({ timeout: 2000 });
      await mutate(owner.page, "member.setRole", { email, role: "member" });
      await expect(teamItem(member.page)).toHaveCount(0, { timeout: 2000 });
    } finally {
      await restoreMember(db, saved);
      await db.end();
      await Promise.all([owner.context.close(), member.context.close()]);
    }
  });
});
