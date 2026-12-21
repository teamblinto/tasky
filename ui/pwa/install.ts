"use client";
// Installing Tasky: what this browser offers. Chrome, Edge and Android fire
// `beforeinstallprompt`, kept here until someone presses Install; Safari has
// no prompt, so Settings shows its steps instead.
import { useSyncExternalStore } from "react";

type PromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
export type Install = "unknown" | "installed" | "prompt" | "ios" | "mac-safari" | "manual";

let waiting: PromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

/** Starts listening; ui/pwa/Pwa.tsx calls it once. */
export function listenForInstall(): () => void {
  const onPrompt = (event: Event) => {
    // Our own button asks, not the browser's banner.
    event.preventDefault();
    waiting = event as PromptEvent;
    changed();
  };
  const onInstalled = () => {
    waiting = null;
    installed = true;
    changed();
  };
  window.addEventListener("beforeinstallprompt", onPrompt);
  window.addEventListener("appinstalled", onInstalled);
  return () => {
    window.removeEventListener("beforeinstallprompt", onPrompt);
    window.removeEventListener("appinstalled", onInstalled);
  };
}

/** Opened from its icon, not in a browser tab. */
export const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

/** iPhone and iPad; an iPad calls itself a Mac, but one with a touch screen. */
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);

function current(): Install {
  if (installed || isStandalone()) return "installed";
  if (waiting) return "prompt";
  if (isIos()) return "ios";
  return /^((?!chrome|chromium|android|firefox).)*safari/i.test(navigator.userAgent) ? "mac-safari" : "manual";
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useInstall = (): Install => useSyncExternalStore(subscribe, current, () => "unknown");

/** Shows the browser's install dialog. A prompt works once; the browser sends another when it can. */
export async function promptInstall(): Promise<void> {
  const event = waiting;
  if (!event) return;
  waiting = null;
  await event.prompt();
  await event.userChoice;
  changed();
}
