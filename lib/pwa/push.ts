"use client";
// Push notifications in this browser: permission, the subscription, and the
// server's copy of it (server/push.ts). Permission is asked for only when
// someone turns push on (Settings → Notifications), never on load.
import { useCallback, useEffect, useState } from "react";
import { isIos, isStandalone } from "./install";

/** Registering again is a no-op that gives the registration, or throws where it can't. */
export const registerWorker = () => navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
const worker = async () => {
  await registerWorker();
  return navigator.serviceWorker.ready;
};

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

const keyOf = (sub: PushSubscription) => {
  const key = sub.options.applicationServerKey;
  return key ? btoa(String.fromCharCode(...new Uint8Array(key))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "") : "";
};

async function post(name: "push.subscribe" | "push.unsubscribe", body: Record<string, unknown>) {
  const res = await fetch(`/api/m/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(name);
}

async function tell(sub: PushSubscription) {
  const { endpoint, keys } = sub.toJSON();
  await post("push.subscribe", { endpoint, p256dh: keys?.p256dh, auth: keys?.auth });
}

/** This browser's subscription for the server's current key, made anew when the key has changed. */
async function subscribe(pushKey: string): Promise<PushSubscription> {
  const { pushManager } = await worker();
  const old = await pushManager.getSubscription();
  if (old && keyOf(old) === pushKey) return old;
  await old?.unsubscribe();
  return pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey });
}

/** On load: a browser with push on tells the server again. Never asks for anything. */
export async function syncPush(pushKey: string): Promise<void> {
  if (!supported() || Notification.permission !== "granted") return;
  if (await (await worker()).pushManager.getSubscription()) await tell(await subscribe(pushKey));
}

/** Signing out: this browser stops getting pushes. Never fails, and never holds signing out up. */
export async function dropPush(): Promise<void> {
  if (!supported()) return;
  const drop = async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
  };
  await Promise.race([drop().catch(() => undefined), new Promise((done) => setTimeout(done, 2000))]);
}

/** "off-server": this deployment has no push keys. "install": iOS allows push only in the installed app. */
export type PushState = "loading" | "off-server" | "unsupported" | "install" | "denied" | "off" | "on";

async function read(pushKey: string | null): Promise<PushState> {
  if (!pushKey) return "off-server";
  if (!supported()) return isIos() && !isStandalone() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  const reg = await navigator.serviceWorker.getRegistration();
  return Notification.permission === "granted" && (await reg?.pushManager.getSubscription()) ? "on" : "off";
}

export function usePush(pushKey: string | null) {
  const [state, setState] = useState<PushState>("loading");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(() => read(pushKey).then(setState, () => setState("unsupported")), [pushKey]);

  useEffect(() => {
    void refresh();
    // Allowed or blocked meanwhile in the browser's own settings.
    let status: PermissionStatus | undefined;
    void navigator.permissions
      ?.query({ name: "notifications" })
      .then((s) => {
        status = s;
        s.addEventListener("change", refresh);
      })
      .catch(() => undefined);
    return () => status?.removeEventListener("change", refresh);
  }, [refresh]);

  const toggle = async () => {
    if (busy || !pushKey) return;
    setBusy(true);
    setError("");
    try {
      if (state === "on") {
        const sub = await (await worker()).pushManager.getSubscription();
        if (sub) {
          await post("push.unsubscribe", { endpoint: sub.endpoint });
          await sub.unsubscribe();
        }
      } else if ((await Notification.requestPermission()) === "granted") {
        const sub = await subscribe(pushKey);
        // Not on unless the server knows it.
        await tell(sub).catch(async (e: unknown) => {
          await sub.unsubscribe();
          throw e;
        });
      }
    } catch (e) {
      // AbortError: the browser couldn't register with its push service. Brave's is off until its owner allows it.
      const why =
        (e as Error)?.name !== "AbortError"
          ? "Check your connection and try again."
          : "brave" in navigator
            ? "Brave blocks them by default: open brave://settings/privacy, turn on “Use Google services for push messaging”, restart Brave and try again."
            : "This browser couldn’t reach its push service. Check its privacy settings, or try another browser.";
      setError(`Couldn’t turn push notifications ${state === "on" ? "off" : "on"}. ${why}`);
    }
    await refresh();
    setBusy(false);
  };

  return { state, busy, error, toggle };
}
