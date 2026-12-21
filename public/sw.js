// The service worker: push notifications, and a page to show when a page
// can't load offline. It caches nothing else: workspace data never lives in
// the browser (SEC-27), and hashed assets are already in the HTTP cache, so a
// deploy can't leave an old app behind. Change CACHE when the offline page or
// the logo changes.
const CACHE = "tasky-offline-1";
const OFFLINE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll([OFFLINE, "/tasky-logo.svg"].map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      // Pages load in parallel with this worker starting up.
      await self.registration.navigationPreload?.enable();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return (await event.preloadResponse) ?? (await fetch(request));
        } catch {
          return (await caches.match(OFFLINE)) ?? Response.error();
        }
      })(),
    );
  } else if (new URL(request.url).pathname === "/tasky-logo.svg") {
    // The offline page's logo.
    event.respondWith(fetch(request).catch(async () => (await caches.match("/tasky-logo.svg")) ?? Response.error()));
  }
});

self.addEventListener("push", (event) => {
  let n = {};
  try {
    n = event.data?.json() ?? {};
  } catch {
    // Not ours: something must still be shown (userVisibleOnly).
  }
  event.waitUntil(
    self.registration.showNotification(n.title || "Tasky", {
      body: n.body || "You have a new notification.",
      icon: "/assets/icon-192.png",
      badge: "/assets/badge-96.png",
      // A repeated delivery replaces itself.
      tag: n.id || "tasky",
      timestamp: n.at,
      data: { url: n.url, id: n.id, ws: n.ws },
    }),
  );
});

const post = (path, body) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { url, id, ws } = event.notification.data ?? {};
  const target = new URL(url || "/", self.location.origin);
  const href = target.origin === self.location.origin ? target.href : self.location.origin;
  event.waitUntil(
    Promise.all([
      open(href),
      // Seen: read in the Inbox too, on every device.
      ws && id ? post(`/api/w/${encodeURIComponent(ws)}/m/inbox.mark`, { ids: [id], read: true }).catch(() => undefined) : undefined,
    ]),
  );
});

/** An open window goes there itself (ui/pwa/Pwa.tsx), so unsaved changes are asked about; else a new one opens. */
async function open(href) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const client = windows.find((w) => w.focused) ?? windows.find((w) => w.visibilityState === "visible") ?? windows[0];
  if (client) {
    try {
      const focused = await client.focus();
      focused.postMessage({ type: "tasky:open", href });
      return;
    } catch {
      // The browser wouldn't focus it: open a window instead.
    }
  }
  await self.clients.openWindow(href);
}

// The browser replaced the subscription: tell the server (every page load does too).
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const options = event.oldSubscription?.options;
      const next = event.newSubscription ?? (options?.applicationServerKey ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey }) : null);
      if (!next) return;
      const { endpoint, keys } = next.toJSON();
      await post("/api/m/push.subscribe", { endpoint, p256dh: keys.p256dh, auth: keys.auth });
    })(),
  );
});
