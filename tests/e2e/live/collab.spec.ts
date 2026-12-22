// Phase 8 collaborative editing, two browsers. NEW APP ONLY: the prototype
// has no collaboration (feature-inventory Part D), so there is nothing to
// compare against. Runs against the test build's real server.ts, so the
// socket goes through the same upgrade routing, auth and store as
// production. The description is put back afterwards so later specs see the
// seed.
//
// - Typing at once in two browsers converges, character by character.
// - Formatting is seen remotely.
// - An image pasted in one shows in the other as /api/files/<id>, and the
//   stored Y state never holds a data: URL.
// - Undo (Mod+Z) removes only your own text.
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";

const SLUG = "noor-studio";
/** "Website Development" in Website: the owner and the member can both edit it. */
const TASK = "p8w4n1zr6t";

async function signedIn(browser: Browser, base: string, as: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const res = await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } });
  expect(res.ok(), `sign in as ${as}`).toBe(true);
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}/tasks/${TASK}`);
  await expect(desc(page)).toHaveAttribute("data-collab-state", "synced", { timeout: 15_000 });
  return { context, page };
}

const desc = (page: Page) => page.locator("#zt-desc");
/** The description's text without other people's caret labels (they differ per viewer). */
const docText = (page: Page) =>
  desc(page).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".collaboration-carets__caret").forEach((c) => c.remove());
    return [...copy.children].map((b) => `${b.tagName}:${b.textContent}`).join("\n");
  });

/** Each caret is put in place before anyone types: a remote update landing mid-move can undo the move. */
async function caretTo(page: Page, key: "Control+Home" | "Control+End") {
  await desc(page).click();
  // ProseMirror undoes a jump to the document start within 200 ms of focus (its Chrome workaround).
  await page.waitForTimeout(300);
  await page.keyboard.press(key);
}

/** A new line after the caret, at the end. */
async function typeAtEnd(page: Page, text: string) {
  await page.keyboard.press("Enter");
  await page.keyboard.type(text, { delay: 15 });
}

/** Its own paragraph at the top: two people typing at one spot interleave as y-prosemirror maps carets, which isn't what this checks. */
async function typeAtStart(page: Page, text: string) {
  await page.keyboard.type(text, { delay: 15 });
  await page.keyboard.press("Enter");
}

function database() {
  const url = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("set E2E_DATABASE_URL for the collab E2E");
  return new pg.Client({ connectionString: url });
}

test.describe("collaborative description (new app only)", () => {
  test("two browsers converge; formatting and images reach the other; undo is per person", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const [orig] = (await db.query("select desc_html, desc_text, desc_ydoc from tasks where id = $1", [TASK])).rows as { desc_html: string; desc_text: string; desc_ydoc: Buffer | null }[];
    const owner = await signedIn(browser, APP_URL, "owner");
    const member = await signedIn(browser, APP_URL, "member");
    try {
      await caretTo(owner.page, "Control+End");
      await caretTo(member.page, "Control+Home");
      // Both type at once, in different places (two carets in one new paragraph interleave their characters, as a CRDT should).
      await Promise.all([typeAtEnd(owner.page, "Alpha from the owner"), typeAtStart(member.page, "Beta from the member")]);
      for (const p of [owner.page, member.page]) {
        await expect.poll(() => docText(p)).toContain("Alpha from the owner");
        // The first block, on its own: a lost Control+Home would put it anywhere else.
        await expect.poll(() => docText(p)).toMatch(/^\w+:Beta from the member\n/);
        await expect.poll(() => docText(p)).toContain("Build a responsive website"); // seeded text survives
      }
      await expect.poll(async () => (await docText(member.page)) === (await docText(owner.page))).toBe(true);
      // Each sees the other's caret, labelled with a first name.
      await expect(desc(owner.page).locator(".collaboration-carets__label")).toHaveText("Yusuf");
      await expect(desc(member.page).locator(".collaboration-carets__label")).toHaveText("Omar");

      // Formatting is seen remotely.
      await owner.page.keyboard.press("Enter");
      await owner.page.keyboard.press("Control+b");
      await owner.page.keyboard.type("Bold words");
      await expect(desc(member.page).locator("strong", { hasText: "Bold words" })).toBeVisible();

      // An image pasted by the member is uploaded, then shows in the owner's editor as /api/files/<id>.
      await desc(member.page).click();
      await member.page.keyboard.press("Control+End");
      await member.page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 24;
        canvas.height = 16;
        const ctx = canvas.getContext("2d")!;
        ctx.fillStyle = "#0091FF";
        ctx.fillRect(0, 0, 24, 16);
        const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), "image/png"));
        const dt = new DataTransfer();
        dt.items.add(new File([blob], "square.png", { type: "image/png" }));
        document.querySelector("#zt-desc")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      const img = desc(owner.page).locator('img[src^="/api/files/"]');
      await expect(img).toHaveCount(1, { timeout: 15_000 });
      await expect(desc(member.page).locator("img:not(.ProseMirror-separator)")).toHaveAttribute("src", /^\/api\/files\/[a-z0-9]+$/);
      await expect(desc(owner.page).locator('img[src^="data:"]')).toHaveCount(0);

      // Undo in the member's editor removes the member's text only.
      await desc(member.page).click();
      for (let i = 0; i < 6; i++) await member.page.keyboard.press("Control+z");
      for (const p of [owner.page, member.page]) {
        await expect.poll(() => docText(p)).not.toContain("Beta from the member");
        await expect.poll(() => docText(p)).toContain("Alpha from the owner");
        await expect.poll(() => docText(p)).toContain("Bold words");
      }

      // Stored within the debounce (2–10 s): derived HTML has the text, the Y state no data: URL.
      await expect
        .poll(async () => ((await db.query("select desc_html from tasks where id = $1", [TASK])).rows[0] as { desc_html: string }).desc_html, { timeout: 20_000 })
        .toContain("Bold words");
      const [row] = (await db.query("select desc_ydoc, desc_html from tasks where id = $1", [TASK])).rows as { desc_ydoc: Buffer; desc_html: string }[];
      expect(row.desc_ydoc.toString("latin1")).not.toContain("data:");
      expect(row.desc_html).not.toContain("Beta from the member");
    } finally {
      await owner.context.close();
      await member.context.close();
      // The last socket closing stores and unloads the document; then put the seed's description back.
      await new Promise((r) => setTimeout(r, 3_000));
      await db.query("update tasks set desc_html = $2, desc_text = $3, desc_ydoc = $4 where id = $1", [TASK, orig.desc_html, orig.desc_text, orig.desc_ydoc]);
      await db.end();
    }
  });
});
