// Shared setup for parity captures: the same seed, a frozen clock, reduced
// motion and a CSS kill-switch in both apps (implementation-plan §5.1).
import { readFileSync } from "node:fs";
import type { BrowserContextOptions, BrowserContext, Page } from "@playwright/test";
import type { Capture, Persona } from "../../../parity/captures";

type Seed = {
  frozenNow: string;
  personas: Record<"owner" | "manager" | "member" | "guest", string>;
  storage: { dataKey: string; sessionKey: string };
  data: unknown;
};

export const seed = JSON.parse(readFileSync("fixtures/seed.json", "utf8")) as Seed;

/** Carets and the logo's breathing animation never differ between captures. */
export const KILL_SWITCH_CSS = `
*, *::before, *::after { caret-color: transparent !important; }
.zt-loading-logo { animation: none !important; }
`;

/** The prototype reads its data and sign-in from localStorage (DemoStore.js:379, demoSession.js:3). */
export async function seedPrototype(context: BrowserContext, prototypeOrigin: string, persona: Persona): Promise<void> {
  const uid = persona === "signed-out" ? null : seed.personas[persona];
  await context.addInitScript(
    ({ origin, dataKey, sessionKey, blob, uid }) => {
      if (location.origin !== origin) return;
      localStorage.setItem(dataKey, blob);
      if (uid) localStorage.setItem(sessionKey, uid);
      else localStorage.removeItem(sessionKey);
    },
    { origin: prototypeOrigin, dataKey: seed.storage.dataKey, sessionKey: seed.storage.sessionKey, blob: JSON.stringify(seed.data), uid },
  );
}

/** Same clock in both apps: the seed's frozen "now". */
export async function freezeClock(page: Page): Promise<void> {
  await page.clock.install({ time: new Date(seed.frozenNow) });
}

/**
 * Context options for a capture. A server-HTML-only capture runs with
 * JavaScript off, so the page stays as the server sent it. (Aborting script
 * requests with page.route instead also intercepts every other request.)
 */
export function captureContextOptions(capture: Capture, viewport?: { width: number; height: number }): BrowserContextOptions {
  return { ...(viewport ? { viewport } : {}), javaScriptEnabled: !capture.serverHtmlOnly };
}

/** Loads a capture's page and waits until it is ready to screenshot. */
export async function openCapture(page: Page, url: string, capture: Capture): Promise<void> {
  await freezeClock(page);
  await page.goto(url, { waitUntil: "load" });
  // Not addStyleTag: it waits on a load event that needs page JavaScript.
  await page.evaluate((css) => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
  }, KILL_SWITCH_CSS);
  if (capture.waitForText) await page.getByText(capture.waitForText).first().waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.getByText("Loading page…").waitFor({ state: "detached" }).catch(() => undefined);
}

export const pixelsEnabled = () => !!process.env.CI || process.env.PARITY_PIXELS === "1";
