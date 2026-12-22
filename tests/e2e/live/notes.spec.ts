// Phase 8 notes, two browsers. NEW APP ONLY: the prototype has no
// collaboration (feature-inventory Part D). Runs against the test build's
// real server.ts. Every note touched is put back afterwards (and notes made
// here removed) so later specs see the seed.
//
// F (implementation-plan §4 Phase 8):
// - typing at once in a project note converges; formatting shows remotely;
//   an image arrives as /api/files/<id>; undo removes only your own text
// - a server restart mid-typing loses nothing
// - taking a person off the project closes their note editor in < 1 s; a
//   shared-link reader sees "This note isn't shared." once it is unshared
// E (architecture.md §7.2, §7.7):
// - the unsaved prompt shows for a note's text only while it can't reach
//   the server; Save waits for it
// - closing an emptied note deletes it, unless someone else has it open
import { spawn, type ChildProcess } from "node:child_process";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";

const SLUG = "noor-studio";
const WEBSITE = "r4x8b3nf6a";
/** Website's "Launch plan" (the guest can open Website). */
const LAUNCH_PLAN = "n4w8k2pt6c";
/** The owner's "Launch checklist". */
const OWN_NOTE = "xdj0paku4t";

type NoteRow = Record<string, unknown> & { id: string };
const COLS = "id, title, color, pinned, position, shared_with_workspace, body_html, body_text, body_ydoc, updated_at, updated_by, deleted_at, deleted_batch, trash_id";

function database() {
  const url = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("set E2E_DATABASE_URL for the notes E2E");
  return new pg.Client({ connectionString: url });
}

async function signedIn(browser: Browser, base: string, as: string, path: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const res = await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } });
  expect(res.ok(), `sign in as ${as}`).toBe(true);
  const page = await context.newPage();
  await page.goto(`${base}/${SLUG}${path}`);
  await expect(page.locator(".zt-aside")).toBeVisible();
  return { context, page };
}

const editor = (page: Page) => page.locator('[data-rte="note-editor"]');
const dialog = (page: Page) => page.getByRole("dialog", { name: "Edit note" });
const synced = (page: Page) => expect(editor(page)).toHaveAttribute("data-collab-state", "synced", { timeout: 15_000 });
/** The note's text without other people's caret labels. */
const docText = (page: Page) =>
  editor(page).evaluate((el) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".collaboration-carets__caret").forEach((c) => c.remove());
    return [...copy.children].map((b) => `${b.tagName}:${b.textContent}`).join("\n");
  });
/** Each caret is put in place before anyone types: a remote update landing mid-move can undo the move. */
async function caretTo(page: Page, key: "Control+Home" | "Control+End") {
  await editor(page).click();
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

/** Saves the given notes' rows and removes notes made after `since`, on `restore()`. */
async function keep(db: pg.Client, ids: string[]) {
  const since = new Date();
  const rows = (await db.query(`select ${COLS} from notes where id = any($1)`, [ids])).rows as NoteRow[];
  return async () => {
    // Open documents are stored on their last socket's close: let that happen first.
    await new Promise((r) => setTimeout(r, 3_000));
    for (const r of rows) {
      const cols = Object.keys(r).filter((k) => k !== "id");
      await db.query(`update notes set ${cols.map((c, i) => `${c} = $${i + 2}`).join(", ")} where id = $1`, [r.id, ...cols.map((c) => r[c])]);
    }
    await db.query("delete from trash where workspace_id = 'noorstudio' and deleted_at >= $1", [since]);
    await db.query("delete from notes where workspace_id = 'noorstudio' and created_at >= $1", [since]);
  };
}

type Access = { placeType: string; placeId: string; userId: string; kind: "grant" | "revoke" };
type AccessSet = { placeType: string; placeId: string; guests: string[]; removed: string[] };
/** Website's share list as the owner sees it, as access.set arguments. */
async function websiteAccess(page: Page): Promise<AccessSet> {
  const snap = (await page.evaluate(async (slug) => (await fetch(`/api/w/${slug}/snapshot?only=places`)).json(), SLUG)) as { placeAccess: Access[] };
  const rows = snap.placeAccess.filter((a) => a.placeType === "project" && a.placeId === WEBSITE);
  return { placeType: "project", placeId: WEBSITE, guests: rows.filter((a) => a.kind === "grant").map((a) => a.userId), removed: rows.filter((a) => a.kind === "revoke").map((a) => a.userId) };
}
const setAccess = (page: Page, body: AccessSet) =>
  page.evaluate(
    async ([slug, body]) => (await fetch(`/api/w/${slug}/m/access.set`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status,
    [SLUG, body] as const,
  );

test.describe("notes (new app only)", () => {
  test("two browsers in a project note converge; formatting and images reach the other; undo is per person", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const restore = await keep(db, [LAUNCH_PLAN]);
    const owner = await signedIn(browser, APP_URL, "owner", `/projects/${WEBSITE}/notes/${LAUNCH_PLAN}`);
    const member = await signedIn(browser, APP_URL, "member", `/projects/${WEBSITE}/notes/${LAUNCH_PLAN}`);
    try {
      await Promise.all([synced(owner.page), synced(member.page)]);
      await caretTo(owner.page, "Control+End");
      await caretTo(member.page, "Control+Home");
      await Promise.all([typeAtEnd(owner.page, "Alpha from the owner"), typeAtStart(member.page, "Beta from the member")]);
      for (const p of [owner.page, member.page]) {
        await expect.poll(() => docText(p)).toContain("Alpha from the owner");
        // The first block, on its own: a lost Control+Home would put it anywhere else.
        await expect.poll(() => docText(p)).toMatch(/^\w+:Beta from the member\n/);
        await expect.poll(() => docText(p)).toContain("Share the announcement"); // seeded text survives
      }
      await expect.poll(async () => (await docText(member.page)) === (await docText(owner.page))).toBe(true);
      await expect(editor(owner.page).locator(".collaboration-carets__label")).toHaveText("Yusuf");

      // Formatting shows remotely.
      await owner.page.keyboard.press("Enter");
      await owner.page.keyboard.press("Control+b");
      await owner.page.keyboard.type("Bold words");
      await expect(editor(member.page).locator("strong", { hasText: "Bold words" })).toBeVisible();

      // An image pasted by the member arrives in the owner's editor as /api/files/<id>.
      await editor(member.page).click();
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
        document.querySelector('[data-rte="note-editor"]')!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      });
      await expect(editor(owner.page).locator('img[src^="/api/files/"]')).toHaveCount(1, { timeout: 15_000 });
      await expect(editor(owner.page).locator('img[src^="data:"]')).toHaveCount(0);

      // Undo in the member's editor removes the member's text only.
      await editor(member.page).click();
      for (let i = 0; i < 6; i++) await member.page.keyboard.press("Control+z");
      for (const p of [owner.page, member.page]) {
        await expect.poll(() => docText(p)).not.toContain("Beta from the member");
        await expect.poll(() => docText(p)).toContain("Alpha from the owner");
        await expect.poll(() => docText(p)).toContain("Bold words");
      }
      // Stored within the debounce; the card on the other page shows it after the event.
      await expect
        .poll(async () => ((await db.query("select body_html from notes where id = $1", [LAUNCH_PLAN])).rows[0] as { body_html: string }).body_html, { timeout: 20_000 })
        .toContain("Bold words");
    } finally {
      await owner.context.close();
      await member.context.close();
      await restore();
      await db.end();
    }
  });

  test("taking someone off the project closes their note editor in under a second; an unshared link stops working", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const restore = await keep(db, [LAUNCH_PLAN, OWN_NOTE]);
    const owner = await signedIn(browser, APP_URL, "owner", `/notes`);
    const guest = await signedIn(browser, APP_URL, "guest", `/projects/${WEBSITE}/notes/${LAUNCH_PLAN}`);
    try {
      await synced(guest.page);
      // The owner takes the guest off Website (its share list without them, as the Share dialog sends it).
      const before = await websiteAccess(owner.page);
      const started = Date.now();
      const status = await setAccess(owner.page, { ...before, guests: before.guests.filter((g) => g !== "demo-ibrahim") });
      expect(status).toBe(200);
      // Closed (4403): read-only at once, then the project leaves the page.
      await expect
        .poll(async () => (await editor(guest.page).count()) === 0 || (await editor(guest.page).getAttribute("data-collab-state")) === "forbidden", { timeout: 1_000, intervals: [25] })
        .toBe(true);
      expect(Date.now() - started).toBeLessThan(1_000);
      await expect(dialog(guest.page)).toHaveCount(0, { timeout: 5_000 });

      // A shared personal note, read by link; unshared, the reader is told so.
      await owner.page.evaluate(
        async ([slug, id]) => fetch(`/api/w/${slug}/m/note.share`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, shared: true }) }),
        [SLUG, OWN_NOTE] as const,
      );
      await guest.page.goto(`${APP_URL}/${SLUG}/notes/${OWN_NOTE}?owner=demo-omar`);
      const reader = guest.page.getByRole("dialog", { name: "Shared note" });
      await expect(reader.getByRole("heading", { name: "Launch checklist" })).toBeVisible();
      await expect(reader.getByText("View Only")).toBeVisible();
      await owner.page.evaluate(
        async ([slug, id]) => fetch(`/api/w/${slug}/m/note.share`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, shared: false }) }),
        [SLUG, OWN_NOTE] as const,
      );
      await expect(reader.getByText("This note isn’t shared.")).toBeVisible({ timeout: 5_000 });
    } finally {
      // Back on Website.
      const now = await websiteAccess(owner.page);
      if (!now.guests.includes("demo-ibrahim")) await setAccess(owner.page, { ...now, guests: [...now.guests, "demo-ibrahim"] });
      await owner.context.close();
      await guest.context.close();
      await restore();
      await db.end();
    }
  });

  test("a restart mid-typing loses nothing; the prompt shows only while the text can't reach the server", async ({ browser }, testInfo) => {
    // Two server start-ups (up to 60 s each on a small machine) on top of the steps.
    test.setTimeout(240_000);
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    // A second server on the same test build and database, ours to stop.
    const port = Number(new URL(APP_URL).port) + 2;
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
      // A leftover server on the port would answer instead, and ignore our kill.
      const taken = await fetch(`${base}/readyz`).then(() => true, () => false);
      if (taken) throw new Error(`port ${port} is already in use: stop the server there first`);
      server = spawn(process.execPath, ["dist/server.js"], { env, stdio: "ignore" });
      await expect(async () => expect((await fetch(`${base}/readyz`)).ok).toBe(true)).toPass({ timeout: 60_000 });
    };
    const stop = async (signal: NodeJS.Signals) => {
      const s = server;
      server = null;
      if (!s || s.exitCode !== null) return;
      await new Promise((r) => {
        s.once("exit", r);
        s.kill(signal);
      });
    };
    const db = database();
    await db.connect();
    const restore = await keep(db, [OWN_NOTE]);
    await start();
    const owner = await signedIn(browser, base, "owner", `/notes/${OWN_NOTE}`);
    const page = owner.page;
    const prompt = page.locator("[data-unsaved-dialog]");
    const myTasks = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "My Tasks" });
    try {
      await synced(page);
      // Connected: typing, closing and leaving at once doesn't ask (the text is on its way).
      await caretTo(page, "Control+End");
      await typeAtEnd(page, "Typed while connected");
      await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
      await myTasks.click();
      await expect(prompt).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`/${SLUG}/my-tasks$`));
      await page.goBack();
      await page.locator(`#zt-note-${OWN_NOTE}`).click();
      await synced(page);

      // The server stops mid-typing (SIGKILL: no flush) ...
      await caretTo(page, "Control+End");
      await typeAtEnd(page, "Before the restart");
      await stop("SIGKILL");
      await page.keyboard.type(" and during it", { delay: 15 });
      // ... Close still closes at once (§7.7), but the text can't reach the server: leaving asks.
      await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog(page)).toHaveCount(0);
      await myTasks.click();
      await expect(prompt).toBeVisible();
      // Save waits for it (up to 10 s): the server comes back meanwhile and the page moves on.
      await prompt.getByRole("button", { name: "Save" }).click();
      await start();
      await expect(prompt).toBeHidden({ timeout: 15_000 });
      await expect(page).toHaveURL(new RegExp(`/${SLUG}/my-tasks$`));
      // Nothing was lost.
      await expect
        .poll(async () => ((await db.query("select body_text from notes where id = $1", [OWN_NOTE])).rows[0] as { body_text: string }).body_text, { timeout: 20_000 })
        .toContain("Before the restart and during it");
      expect(((await db.query("select body_text from notes where id = $1", [OWN_NOTE])).rows[0] as { body_text: string }).body_text).toContain("Typed while connected");
    } finally {
      await owner.context.close();
      await stop("SIGTERM");
      await restore();
      await db.end();
    }
  });

  test("a Back that arrives before the app's own page change has rendered opens the page in the URL", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const owner = await signedIn(browser, APP_URL, "owner", "/notes");
    const page = owner.page;
    try {
      await expect(page.getByText("Take a note…")).toBeVisible();
      // A real Back is asynchronous and can lose to the render, so this stands in for it, in the same task as the push.
      await page.evaluate((notes) => {
        const push = window.history.pushState;
        window.history.pushState = function (...args) {
          push.apply(this, args);
          if (!String(args[2]).endsWith("/my-tasks")) return;
          window.history.pushState = push;
          window.history.replaceState(window.history.state, "", notes);
          window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
        };
      }, `/${SLUG}/notes`);
      await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "My Tasks" }).click();
      await expect(page).toHaveURL(new RegExp(`/${SLUG}/notes$`));
      await expect(page.getByText("Take a note…")).toBeVisible();
    } finally {
      await owner.context.close();
    }
  });

  test("closing an emptied note deletes it, unless someone else has it open", async ({ browser }, testInfo) => {
    const { APP_URL } = testInfo.project.metadata as Record<string, string>;
    const db = database();
    await db.connect();
    const restore = await keep(db, []);
    const a = await signedIn(browser, APP_URL, "owner", "/notes");
    const b = await signedIn(browser, APP_URL, "owner", "/notes");
    try {
      // A note made in the composer.
      await a.page.getByRole("button", { name: "Take a note…" }).click();
      await a.page.getByRole("textbox", { name: "Title" }).fill("Short-lived");
      await a.page.locator('[data-rte="note-composer"]').click();
      await a.page.keyboard.type("Gone soon");
      await a.page.getByRole("button", { name: "Close", exact: true }).click();
      const card = (p: Page) => p.locator(".zt-kcard", { hasText: "Short-lived" });
      await expect(card(a.page)).toHaveCount(1);
      await expect(card(b.page)).toHaveCount(1, { timeout: 5_000 });
      const [{ id }] = (await db.query("select id from notes where title = 'Short-lived' and deleted_at is null")).rows as { id: string }[];

      // Both tabs open it; one empties it and closes: the other still has it, so it stays.
      await card(a.page).click();
      await card(b.page).click();
      await Promise.all([synced(a.page), synced(b.page)]);
      await dialog(a.page).getByRole("textbox", { name: "Title" }).fill("");
      await editor(a.page).click();
      await a.page.keyboard.press("Control+a");
      await a.page.keyboard.press("Delete");
      await expect.poll(() => docText(b.page)).toBe("P:");
      await dialog(a.page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(dialog(a.page)).toHaveCount(0);
      await a.page.waitForTimeout(2_500);
      expect((await db.query("select deleted_at from notes where id = $1", [id])).rows).toHaveLength(1);

      // The last one closes it: deleted outright (no Trash entry).
      await dialog(b.page).getByRole("button", { name: "Close", exact: true }).click();
      await expect.poll(async () => (await db.query("select id from notes where id = $1", [id])).rows.length, { timeout: 5_000 }).toBe(0);
      for (const p of [a.page, b.page]) await expect(p.locator(`#zt-note-${id}`)).toHaveCount(0, { timeout: 5_000 });
      expect((await db.query("select id from trash where root_id = $1", [id])).rows).toHaveLength(0);
    } finally {
      await a.context.close();
      await b.context.close();
      await restore();
      await db.end();
    }
  });
});
