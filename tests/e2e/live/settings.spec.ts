// Phase 9 live checks, two browsers. NEW APP ONLY: the prototype applied
// role changes on the next page load (WS:84-86) and had no real sign-in, so
// there is nothing to compare against. Runs against the test build's real
// server.ts; every change is put back so later specs see the seed.
//
// - B: a role change made in one browser changes the other person's UI
//   without a reload (the Team item comes and goes). Once through the
//   mutation, once through Settings → Team and roles' role picker (9 D).
// - E: "Remove from workspace" in MemberMenu closes that person's open
//   description socket in under 1 s (SEC-13).
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";

const SLUG = "noor-studio";
const WS = "noorstudio";
const MEMBER = "demo-yusuf";
/** "Website Development": the member can open its description. */
const TASK = "p8w4n1zr6t";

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
  // Removal deletes the row (server/members.ts): put it back as it was, its seq (an identity column) included.
  const cols = Object.keys(saved.membership);
  await db.query(
    `insert into memberships (${cols.map((x) => `"${x}"`).join(", ")}) overriding system value values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) on conflict do nothing`,
    cols.map((x) => saved.membership[x]),
  );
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

  test("a role changed in Settings → Team and roles shows in the other browser without a reload", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const saved = await saveMember(db);
    const owner = await signedIn(browser, APP_URL, "owner", "/settings/team");
    const member = await signedIn(browser, APP_URL, "member");
    const row = owner.page.locator(".zt-settings-body .zt-member-row", { hasText: "Yusuf Khan" });
    const pickRole = async (role: "Manager" | "Member") => {
      await row.getByRole("button", { name: /^(Manager|Member)$/ }).click();
      await owner.page.getByRole("listbox", { name: "Role" }).getByRole("option", { name: new RegExp("^" + role) }).click();
      await expect(row.getByRole("button", { name: role, exact: true })).toBeVisible();
    };
    try {
      await expect(teamItem(member.page)).toHaveCount(0);
      await pickRole("Manager");
      await expect(teamItem(member.page)).toBeVisible({ timeout: 2000 });
      await pickRole("Member");
      await expect(teamItem(member.page)).toHaveCount(0, { timeout: 2000 });
    } finally {
      await restoreMember(db, saved);
      await db.end();
      await Promise.all([owner.context.close(), member.context.close()]);
    }
  });

  test("a manager's team photo shows in a member's open window after Save, also from a phone; members have no control", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const before = await db.query("select settings from workspaces where id = $1", [WS]);
    const manager = await signedIn(browser, APP_URL, "manager", "/settings/team");
    const member = await signedIn(browser, APP_URL, "member", "/settings/team");
    const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const row = (page: Page) => page.locator(".zt-settings-team-row", { hasText: /Studio Team/ }); // a RegExp: the default team is "Noor Studio team"
    /** The team's round picture in its row (the first; the people's come after it). */
    const photo = (page: Page) => row(page).locator(":scope > span").first().locator("img");
    try {
      for (const { page } of [manager, member]) {
        await page.getByRole("tab", { name: /^Teams/ }).click();
        await row(page).focus();
        await page.keyboard.press("Enter");
        await expect(row(page)).toHaveAttribute("aria-expanded", "true");
      }
      const input = manager.page.getByLabel("Upload photo for Studio Team");
      await expect(input).toHaveCount(1);
      await expect(member.page.getByLabel(/^Upload photo for/)).toHaveCount(0);

      await input.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("text") });
      await expect(manager.page.getByRole("alert").filter({ hasText: "Choose a PNG, JPEG or WebP picture up to 2 MB." })).toBeVisible();
      await expect(manager.page.getByRole("button", { name: "Save changes" })).toHaveCount(0);

      await input.setInputFiles({ name: "team.png", mimeType: "image/png", buffer: PNG });
      await expect(photo(manager.page)).toBeVisible();
      await expect(photo(member.page), "nothing changes for others before Save").toHaveCount(0);
      await manager.page.getByRole("button", { name: "Save changes" }).click();
      await expect(photo(member.page)).toBeVisible({ timeout: 5000 });
      await expect.poll(() => photo(member.page).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(160);

      await manager.page.reload();
      await manager.page.setViewportSize({ width: 390, height: 844 });
      await manager.page.getByRole("tab", { name: /^Teams/ }).click();
      await expect(photo(manager.page)).toBeVisible();
      await row(manager.page).focus();
      await manager.page.keyboard.press("Enter");
      const remove = manager.page.getByRole("button", { name: "Remove photo of Studio Team" });
      await expect(remove).toBeInViewport({ ratio: 1 });
      await remove.click();
      await expect(remove).toHaveCount(0);
      await manager.page.getByRole("button", { name: "Save changes" }).click();
      await expect(photo(member.page)).toHaveCount(0, { timeout: 5000 });
    } finally {
      await db.query("update workspaces set settings = $2 where id = $1", [WS, before.rows[0].settings]);
      await db.query("delete from files where workspace_id = $1 and owner_type = 'teamphoto'", [WS]);
      await db.end();
      await Promise.all([manager.context.close(), member.context.close()]);
    }
  });

  test("Remove from workspace closes the person's collaboration socket in under a second", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const saved = await saveMember(db);
    const owner = await signedIn(browser, APP_URL, "owner", "/settings/team");
    const member = await signedIn(browser, APP_URL, "member", `/tasks/${TASK}`);
    try {
      // The first load's socket must be up before listening: the reload closes it, and Playwright
      // never reports a close for a socket of the page it left, so it would look open forever.
      await expect(member.page.locator("#zt-desc")).toHaveAttribute("data-collab-state", "synced", { timeout: 15_000 });
      // The collaboration sockets the member's page opens (/api/collab, ui/editor/collab.ts).
      const sockets: import("@playwright/test").WebSocket[] = [];
      member.page.on("websocket", (ws) => sockets.push(ws));
      await member.page.reload();
      await expect(member.page.locator("#zt-desc")).toHaveAttribute("data-collab-state", "synced", { timeout: 15_000 });
      const open = sockets.filter((ws) => !ws.isClosed() && ws.url().includes("/api/collab"));
      expect(open.length, "the member's open sockets").toBeGreaterThan(0);
      const closed = Promise.all(open.map((ws) => new Promise<number>((resolve) => ws.on("close", () => resolve(Date.now())))));

      const menu = owner.page.getByRole("menu", { name: "Member options" });
      await owner.page.locator(".zt-settings-body").getByRole("button", { name: `Options for ${saved.membership.email as string}` }).click();
      await menu.getByRole("menuitem", { name: /Remove from workspace/ }).click();
      const removed = owner.page.waitForResponse((r) => r.url().endsWith("/m/member.remove") && r.request().method() === "POST");
      await menu.getByRole("button", { name: "Remove", exact: true }).click();
      expect((await removed).status()).toBe(200);
      const at = Date.now();
      const closedAt = await Promise.race([closed.then((t) => Math.max(...t)), new Promise<number>((r) => setTimeout(() => r(Number.POSITIVE_INFINITY), 3000))]);
      expect(closedAt - at, "every socket closed within 1 s of the removal").toBeLessThan(1000);
      await expect(owner.page.locator(".zt-settings-body .zt-member-row", { hasText: "Yusuf Khan" })).toHaveCount(0);
    } finally {
      await restoreMember(db, saved);
      await db.end();
      await Promise.all([owner.context.close(), member.context.close()]);
    }
  });
});
