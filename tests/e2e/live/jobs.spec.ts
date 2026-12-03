// Phase 16 scheduled jobs, two browsers. NEW APP ONLY: in the prototype each
// tab caught up its own repeats, so there is no server job to compare
// against. Runs against the test build, whose `repeats` job ticks every 5 s
// (server/jobs/runner.ts). The rows made here are removed at the end.
//
// - An "on schedule" repeating task due yesterday gets its next copy from the
//   server, and the copy appears in another browser without a reload.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";

const SLUG = "noor-studio";
const WEBSITE = "r4x8b3nf6a";
const PATH = `/projects/${WEBSITE}`;

async function signedIn(browser: Browser, base: string, as: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  expect((await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } })).ok(), `sign in as ${as}`).toBe(true);
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}${PATH}`);
  await expect(page.getByPlaceholder("Search tasks", { exact: true })).toBeVisible();
  return { context, page };
}

function database() {
  const url = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("set E2E_DATABASE_URL for the jobs E2E");
  return new pg.Client({ connectionString: url });
}

test("a repeating task due yesterday: its next copy appears live in the other browser", async ({ browser }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  const db = database();
  await db.connect();
  const id = `zj${Date.now().toString(36)}`.slice(0, 10);
  const name = `Scheduled ${id}`;
  // The server's "today" is the workspace's (UTC in the seed), on the real clock.
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const rule = { every: 1, unit: "week", mode: "copy", ends: "never", count: 4, done: 0, skipWk: false };
  // Made as an on-completion repeat first, so the job leaves it alone until both pages are open.
  await db.query(
    "insert into tasks (id, workspace_id, project_id, name, status, priority, due, repeat) select $1, workspace_id, id, $3, 'todo', 'Normal', $4, $5 from projects where id = $2",
    [id, WEBSITE, name, yesterday, JSON.stringify({ ...rule, when: "done" })],
  );
  const owner = await signedIn(browser, APP_URL, "demo-omar");
  const member = await signedIn(browser, APP_URL, "demo-yusuf");
  try {
    const rows = (page: Page) => page.locator("main [data-task-id]", { hasText: name });
    await expect(rows(member.page)).toHaveCount(1);
    await db.query("update tasks set repeat = $2 where id = $1", [id, JSON.stringify({ ...rule, when: "schedule" })]);
    // The next tick (≤ 5 s) makes the copy; the member's open list shows it without a reload.
    await expect(rows(member.page)).toHaveCount(2, { timeout: 15_000 });
    await expect(rows(owner.page)).toHaveCount(2, { timeout: 5_000 });
    // Exactly once, whatever further ticks do.
    await member.page.waitForTimeout(6_000);
    await expect(rows(member.page)).toHaveCount(2);
    expect(((await db.query("select count(*)::int as n from tasks where name = $1", [name])).rows[0] as { n: number }).n).toBe(2);
  } finally {
    await db.query("delete from tasks where name = $1", [name]);
    await db.end();
    await owner.context.close();
    await member.context.close();
  }
});
