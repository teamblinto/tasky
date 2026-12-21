// The installable app: manifest, icons, service worker, offline page, and
// push notifications as the browser sees them. The test browser has no push
// service, so its subscription is a stand-in and pushes are delivered to the
// worker over CDP; tests/db/push.test.ts covers the server's side.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";

const SLUG = "noor-studio";
const TASK = "p8w4n1zr6t";
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/e2e-only";

test.use({ serviceWorkers: "allow" });

const appUrl = (info: { project: { metadata: unknown } }) => (info.project.metadata as { APP_URL: string }).APP_URL;
async function signIn(context: BrowserContext, base: string, as: string) {
  expect((await context.request.post(`${base}/api/test-auth/sign-in`, { data: { as } })).ok()).toBe(true);
}
const worker = (context: BrowserContext) => context.serviceWorkers()[0] ?? context.waitForEvent("serviceworker");
const ready = (page: Page) => page.evaluate(() => navigator.serviceWorker.ready.then(() => new Promise<void>((done) => (navigator.serviceWorker.controller ? done() : navigator.serviceWorker.addEventListener("controllerchange", () => done())))));

/** Permission as given, and a push service that always answers with ENDPOINT. */
async function fakePush(context: BrowserContext, permission: NotificationPermission, answer: NotificationPermission = permission) {
  await context.addInitScript(
    ({ permission, answer, endpoint }) => {
      let now = permission;
      Object.defineProperty(Notification, "permission", { get: () => now });
      Notification.requestPermission = () => Promise.resolve((now = answer));
      let sub: PushSubscription | null = null;
      const b64 = (n: number) => btoa(String.fromCharCode(...new Uint8Array(n).fill(4))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      PushManager.prototype.getSubscription = () => Promise.resolve(sub);
      PushManager.prototype.subscribe = (options) => {
        const raw = atob(String(options!.applicationServerKey).replaceAll("-", "+").replaceAll("_", "/"));
        const key = Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer;
        sub = {
          endpoint,
          options: { applicationServerKey: key, userVisibleOnly: true },
          toJSON: () => ({ endpoint, keys: { p256dh: b64(65), auth: b64(16) } }),
          unsubscribe: () => ((sub = null), Promise.resolve(true)),
        } as unknown as PushSubscription;
        return Promise.resolve(sub);
      };
    },
    { permission, answer, endpoint: ENDPOINT },
  );
}

async function subscriptions(): Promise<string[]> {
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL || process.env.DATABASE_URL });
  await db.connect();
  try {
    return (await db.query("select user_id from push_subscriptions where endpoint = $1", [ENDPOINT])).rows.map((r: { user_id: string }) => r.user_id);
  } finally {
    await db.end();
  }
}

test("installable: the manifest, its icons and iOS's own tags, signed out", async ({ page, request }, info) => {
  const base = appUrl(info);
  await page.goto(`${base}/login`);
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = (await (await request.get(base + href)).json()) as { id: string; start_url: string; display: string; icons: { src: string; sizes: string; purpose?: string }[] };
  expect(manifest).toMatchObject({ id: "/", start_url: "/", display: "standalone" });
  expect(manifest.icons.map((i) => i.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  const sizes = await page.evaluate(
    (icons) => Promise.all(icons.map(async (i) => { const img = new Image(); img.src = i.src; await img.decode(); return `${img.naturalWidth}x${img.naturalHeight}`; })),
    manifest.icons,
  );
  expect(sizes).toEqual(manifest.icons.map((i) => i.sizes));
  await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute("href", /icon\.svg/);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
  for (const link of await page.locator('link[rel="apple-touch-startup-image"]').all()) {
    const res = await request.get(base + (await link.getAttribute("href")));
    expect(res.headers()["content-type"]).toBe("image/png");
  }
  const cdp = await page.context().newCDPSession(page);
  await ready(page);
  expect((await cdp.send("Page.getInstallabilityErrors")).installabilityErrors.filter((e) => e.errorId !== "in-incognito")).toEqual([]);
  const sw = await request.get(`${base}/sw.js`);
  expect(sw.headers()["cache-control"]).toContain("no-store");
});

test("offline: the open app says so, a page load shows the offline page, and nothing else is stored", async ({ page, context }, info) => {
  const base = appUrl(info);
  await signIn(context, base, "member");
  await page.goto(`${base}/${SLUG}/inbox`);
  await ready(page);
  await context.setOffline(true);
  await expect(page.getByText("You’re offline.")).toBeVisible();
  await page.goto(`${base}/${SLUG}/tasks`);
  await expect(page.getByRole("heading")).toContainText(/offline/i);
  expect(await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname)))).flat().sort())).toEqual(["/offline.html", "/tasky-logo.svg"]);
  await context.setOffline(false);
  await page.goto(`${base}/${SLUG}/tasks`);
  await expect(page.getByRole("heading", { name: /offline/i })).toHaveCount(0);
});

test("a change made offline saves by itself when the connection is back", async ({ page, context }, info) => {
  const base = appUrl(info);
  await signIn(context, base, "owner");
  await page.goto(`${base}/${SLUG}/tasks/${TASK}`);
  const priority = page.locator(".zt-task-detail").getByRole("button", { name: "Priority", exact: true });
  const before = (await priority.innerText()).trim();
  const next = before === "Low" ? "High" : "Low";
  const pick = async (name: string) => {
    await priority.click();
    await page.getByRole("listbox", { name: "Priority" }).getByRole("option", { name, exact: true }).click();
  };
  const notice = page.getByRole("alert", { name: "Workspace notice" });
  await context.setOffline(true);
  await pick(next);
  await expect(notice).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().endsWith("/m/task.update") && r.ok());
  await context.setOffline(false);
  expect((await saved).request().postDataJSON()).toMatchObject({ id: TASK, patch: { priority: next } });
  await expect(notice).toHaveCount(0);
  const restored = page.waitForResponse((r) => r.url().endsWith("/m/task.update") && r.ok());
  await pick(before);
  await restored;
});

test("the push switch: on tells the server, off and signing out take it back", async ({ page, context }, info) => {
  const base = appUrl(info);
  await fakePush(context, "default", "granted");
  await signIn(context, base, "member");
  await page.goto(`${base}/${SLUG}/settings/notifications`);
  const toggle = page.getByRole("switch", { name: /Push notifications/ });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(await subscriptions()).toEqual(["demo-yusuf"]);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(await subscriptions()).toEqual([]);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await page.getByRole("button", { name: /Yusuf/ }).last().click();
  await page.getByRole("menuitem", { name: /Sign out|Log out/ }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await subscriptions()).toEqual([]);
});

test("push: blocked says how to allow it; dismissing the question leaves it off; a refused save leaves it off", async ({ browser }, info) => {
  const base = appUrl(info);
  for (const [permission, answer] of [["denied", "denied"], ["default", "default"], ["default", "granted"]] as const) {
    const context = await browser.newContext({ serviceWorkers: "allow" });
    await fakePush(context, permission, answer);
    await signIn(context, base, "member");
    const page = await context.newPage();
    if (answer === "granted") await page.route("**/api/m/push.subscribe", (r) => r.fulfill({ status: 500, json: { error: "internal" } }));
    await page.goto(`${base}/${SLUG}/settings/notifications`);
    const toggle = page.getByRole("switch", { name: /Push notifications/ });
    if (permission === "denied") {
      await expect(toggle).toBeDisabled();
      await expect(toggle).toContainText("blocked");
    } else {
      await toggle.click();
      if (answer === "granted") await expect(page.getByRole("alert").filter({ hasText: "Couldn’t turn push" })).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
    }
    expect(await subscriptions()).toEqual([]);
    await context.close();
  }
});

test("push: Brave's own block says which setting to change", async ({ page, context }, info) => {
  const base = appUrl(info);
  await fakePush(context, "default", "granted");
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "brave", { value: {} });
    PushManager.prototype.subscribe = () => Promise.reject(new DOMException("Registration failed - push service error", "AbortError"));
  });
  await signIn(context, base, "member");
  await page.goto(`${base}/${SLUG}/settings/notifications`);
  await page.getByRole("switch", { name: /Push notifications/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Use Google services for push messaging" })).toBeVisible();
  expect(await subscriptions()).toEqual([]);
});

test("a push shows a notification; clicking it opens its task in the open window", async ({ page, context }, info) => {
  const base = appUrl(info);
  await context.grantPermissions(["notifications"], { origin: base });
  await signIn(context, base, "member");
  await page.goto(`${base}/${SLUG}/inbox`);
  await ready(page);
  const sw = await worker(context);
  // The headless browser may not draw notifications: keep what would be shown.
  await sw.evaluate(() => {
    const g = globalThis as unknown as { registration: ServiceWorkerRegistration; shown: unknown[]; WindowClient: { prototype: { focus: () => Promise<unknown> } } };
    g.shown = [];
    g.registration.showNotification = (title, options) => (g.shown.push({ title, ...options }), Promise.resolve());
    // Only a real click may focus a window.
    g.WindowClient.prototype.focus = function () { return Promise.resolve(this); };
  });
  const cdp = await context.newCDPSession(page);
  let registrationId = "";
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => (registrationId = e.registrations[0]?.registrationId ?? registrationId));
  await cdp.send("ServiceWorker.enable");
  await expect.poll(() => registrationId).not.toBe("");
  const shown = () => sw.evaluate(() => (globalThis as unknown as { shown: { title: string; body: string; data: unknown }[] }).shown);
  const payload = { title: "Website Development", body: "Omar assigned this task to you", url: `/${SLUG}/tasks/${TASK}`, id: "zpnotethere", ws: SLUG, at: 1 };
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: base, registrationId, data: JSON.stringify(payload) });
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: base, registrationId, data: "not json" });
  await expect.poll(shown).toEqual([
    expect.objectContaining({ title: payload.title, body: payload.body, tag: payload.id }),
    expect.objectContaining({ title: "Tasky", body: "You have a new notification." }),
  ]);
  const marked = context.waitForEvent("request", (r) => r.url().endsWith("/m/inbox.mark"));
  await sw.evaluate(() => {
    const g = globalThis as unknown as { shown: { data: unknown }[]; dispatchEvent: (e: Event) => void };
    g.dispatchEvent(Object.assign(new Event("notificationclick"), { notification: { close() {}, data: g.shown[0].data }, waitUntil() {} }));
  });
  await expect(page).toHaveURL(`${base}/${SLUG}/tasks/${TASK}`);
  expect((await marked).postDataJSON()).toEqual({ ids: [payload.id], read: true });
});
