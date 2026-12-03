// Phase 10, two browsers. NEW APP ONLY: the prototype delivered a note on
// the recipient's next workspace open (pendingNotes); the new app delivers
// it live (parity/differences.md #51). The owner assigns Website Development
// to the member; the member's sidebar badge and Inbox list update with no
// reload. Everything is undone at the end so later specs see the seed.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

const SLUG = "noor-studio";
/** Website Development: assigned to the owner, managed by Amina. */
const DEV = "p8w4n1zr6t";

async function signedIn(browser: Browser, base: string, as: string, path = "dashboard"): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const res = await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } });
  expect(res.ok(), `sign in as ${as}`).toBe(true);
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}/${path}`);
  await expect(page.locator(".zt-aside")).toBeVisible();
  return { context, page };
}

async function mutate(page: Page, name: string, body: unknown) {
  const status = await page.evaluate(
    async ([slug, name, body]) =>
      (await fetch(`/api/w/${slug}/m/${name}`, { method: "POST", headers: { "content-type": "application/json", "x-tab-id": "e2e" }, body: JSON.stringify(body) })).status,
    [SLUG, name, body] as const,
  );
  expect(status, name).toBe(200);
}

type Note = { id: string; taskId: string; read: boolean; cleared: boolean };
const inbox = async (page: Page) => ((await page.evaluate(async (slug) => (await fetch(`/api/w/${slug}/inbox`)).json(), SLUG)) as { inbox: Note[] }).inbox;

const badge = (page: Page) => page.locator(".zt-aside .zt-nav", { hasText: "Inbox" }).locator("span.zt-label:not(.grow)");
const count = async (page: Page) => ((await badge(page).count()) ? Number(await badge(page).textContent()) : 0);

test.describe("inbox live (new app only)", () => {
  test("A assigns B: B's badge and Inbox list update live", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const owner = await signedIn(browser, APP_URL, "owner");
    const member = await signedIn(browser, APP_URL, "member", "inbox");
    const before = await inbox(member.page);
    const ownerBefore = (await inbox(owner.page)).length;
    const badgeBefore = await count(member.page);
    const rows = member.page.locator('[data-nav-row^="inbox-"]');
    const rowsBefore = await rows.count();
    try {
      await mutate(owner.page, "task.update", { id: DEV, patch: { assignee: "demo-yusuf" } });
      await expect(badge(member.page)).toHaveText(String(badgeBefore + 1), { timeout: 2000 });
      await expect(rows).toHaveCount(rowsBefore + 1, { timeout: 2000 });
      await expect(rows.first()).toContainText("Website Development");
      // The owner made the change: nothing new in the owner's own Inbox.
      expect((await inbox(owner.page)).length).toBe(ownerBefore);
    } finally {
      await mutate(owner.page, "task.update", { id: DEV, patch: { assignee: "demo-omar" } });
      const added = (await inbox(member.page)).filter((n) => !before.some((b) => b.id === n.id)).map((n) => n.id);
      if (added.length) {
        await mutate(member.page, "inbox.mark", { ids: added, cleared: true });
        // The seed has no cleared notes, so this deletes only the one added here.
        await mutate(member.page, "inbox.deleteCleared", {});
      }
      await Promise.all([owner.context.close(), member.context.close()]);
    }
  });
});
