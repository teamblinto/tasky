"use client";
// The app-wide part of the installed app, once in the root layout: registers
// the service worker, opens a clicked notification's page in this window,
// keeps the install prompt, and says when there is no connection.
import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { listenForInstall } from "@/lib/pwa/install";
import { registerWorker } from "@/lib/pwa/push";

const onConnection = (fn: () => void) => {
  window.addEventListener("online", fn);
  window.addEventListener("offline", fn);
  return () => {
    window.removeEventListener("online", fn);
    window.removeEventListener("offline", fn);
  };
};

export function Pwa() {
  const router = useRouter();
  const online = useSyncExternalStore(onConnection, () => navigator.onLine, () => true);

  useEffect(listenForInstall, []);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    // Refused (private windows, blocked by policy): the app works without it.
    void registerWorker().catch(() => undefined);
    // From public/sw.js notificationclick. In the open workspace this changes
    // the page as Back does, so unsaved changes are asked about first.
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; href?: string } | null;
      if (data?.type !== "tasky:open" || !data.href) return;
      const url = new URL(data.href);
      if (url.origin === window.location.origin) router.push(url.pathname + url.search);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [router]);

  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[max(16px,env(safe-area-inset-bottom))] z-[90] flex justify-center px-4 font-sans">
      {!online && <span className="rounded-full bg-[#111827] px-4 py-2 text-[13px] font-medium leading-5 text-white shadow-[0_8px_24px_rgba(17,24,39,0.12)]">You’re offline. Keep Tasky open to save your changes.</span>}
    </div>
  );
}
