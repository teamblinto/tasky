// Draws the app's PNG icons and iOS launch screens (public/assets/) from the
// two SVGs, with Playwright's Chromium: `pnpm exec tsx scripts/pwa-assets.ts`.
// Run it when the logo or lib/splash.ts changes, and commit the images.
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { SPLASHES } from "../lib/splash.ts";

const uri = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
const icon = readFileSync("app/icon.svg", "utf8");
const logo = readFileSync("public/tasky-logo.svg", "utf8");

const browser = await chromium.launch();
const page = await browser.newPage();
async function draw(file: string, width: number, height: number, svg: string, share: number, background: string) {
  await page.setViewportSize({ width, height });
  await page.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:${background}"><img src="${uri(svg)}" style="width:${share * 100}vw"></body>`);
  await page.screenshot({ path: `public/assets/${file}`, omitBackground: background === "transparent" });
}
for (const size of [192, 512]) await draw(`icon-${size}.png`, size, size, icon, 0.9, "transparent");
// Android crops to its own shape: the mark stays inside the central 80%.
await draw("maskable-512.png", 512, 512, icon, 0.56, "white");
// iOS rounds the corners and shows transparency as black.
await draw("apple-touch-icon.png", 180, 180, icon, 0.66, "white");
// Android's status bar uses only the alpha channel.
await draw("badge-96.png", 96, 96, icon.replace(/#[0-9a-f]{6}/gi, "white"), 0.9, "transparent");
for (const s of SPLASHES) await draw(s.url.split("/").pop()!, s.width, s.height, logo, 0.45, "white");
await browser.close();
