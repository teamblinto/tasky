// Phase 11, two tabs of one person. NEW APP ONLY: the prototype's timer
// lived in one tab's localStorage; the new app's is on the server and every
// tab and device follows it (live event `{type: "timer"}` to that person).
// Start the timer in tab A: tab B's header pill shows it. Stop it in tab A
// (that logs the time): tab B's pill goes. The logged entry is deleted at
// the end so later specs see the seed.
import { expect, test, type Page } from "@playwright/test";

const SLUG = "noor-studio";
/** Website Development (the owner's task). */
const DEV = "p8w4n1zr6t";

async function mutate(page: Page, name: string, body: unknown) {
  const status = await page.evaluate(
    async ([slug, name, body]) =>
      (await fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-tab-id": "e2e" }, body: JSON.stringify(body) })).status,
    [SLUG, name, body] as const,
  );
  expect(status, name).toBe(200);
}

/** The ids of the time entries the owner can see (snapshot `time.entries`). */
const entryIds = async (page: Page) =>
  Object.keys(((await page.evaluate(async (slug) => (await fetch(`/api/w/${slug}/snapshot`)).json(), SLUG)) as { time: { entries: Record<string, unknown> } }).time.entries);

const pill = (page: Page) => page.getByRole("button", { name: /^Open task Website Development \(timer / });

test.describe("timer live (new app only)", () => {
  test("the header pill follows the timer in another tab", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const context = await browser.newContext();
    const res = await context.request.post(`${APP_URL}/api/test-auth/sign-in`, { data: { as: "owner" } });
    expect(res.ok(), "sign in as owner").toBe(true);
    const a = await context.newPage();
    await a.goto(`${APP_URL}/${SLUG}/tasks/${DEV}`);
    const panel = a.locator(".zt-task-detail");
    await expect(panel.getByRole("button", { name: "Start timer" })).toBeVisible();
    const b = await context.newPage();
    await b.goto(`${APP_URL}/${SLUG}/dashboard`);
    await expect(b.locator(".zt-aside")).toBeVisible();
    const before = await entryIds(a);
    try {
      await expect(pill(b)).toHaveCount(0);
      await panel.getByRole("button", { name: "Start timer" }).click();
      await expect(pill(a)).toBeVisible();
      await expect(pill(b)).toBeVisible({ timeout: 2000 });
      await expect(pill(b)).toHaveAccessibleName(/\(timer running\)$/);

      await panel.getByRole("button", { name: "Stop timer and log time" }).click();
      await expect(pill(a)).toHaveCount(0);
      await expect(pill(b)).toHaveCount(0, { timeout: 2000 });
    } finally {
      // A timer left by a failed run, and the entry Stop logged.
      await mutate(a, "timer.discard", {});
      for (const id of (await entryIds(a)).filter((id) => !before.includes(id))) await mutate(a, "time.delete", { id });
      await context.close();
    }
  });
});
