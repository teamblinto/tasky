// Visual parity: each row of parity/captures.ts, in each role and viewport,
// is captured live from the prototype and compared with the new app's
// capture of the same state (not a stored golden). Thresholds are in
// playwright.config.ts (maxDiffPixelRatio 0.001, threshold 0.1).
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { CAPTURES, VIEWPORTS } from "../../../parity/captures";
import { masksFor } from "../../../parity/masks";
import { captureContextOptions, openCapture, pixelsEnabled, seedPrototype } from "./harness";

for (const capture of CAPTURES) {
  for (const role of capture.roles) {
    for (const viewportName of capture.viewports) {
      const name = `${capture.id}--${capture.state}--${role}--${viewportName}`;
      test(`${name}`, async ({ browser }, testInfo) => {
        const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
        const viewport = VIEWPORTS[viewportName];
        const mask = (page: import("@playwright/test").Page) => masksFor(capture.id).map((m) => page.locator(m.selector));

        // Prototype: seeded through localStorage.
        const protoContext = await browser.newContext(captureContextOptions(capture, viewport));
        await seedPrototype(protoContext, PROTOTYPE_URL, role);
        const protoPage = await protoContext.newPage();
        await openCapture(protoPage, PROTOTYPE_URL + capture.route.prototype, capture);
        const reference = await protoPage.screenshot({ animations: "disabled", caret: "hide", mask: mask(protoPage) });
        await protoContext.close();

        // New app: seeded through the database (parity/app-server.mjs).
        const appContext = await browser.newContext(captureContextOptions(capture, viewport));
        const appPage = await appContext.newPage();
        await openCapture(appPage, APP_URL + capture.route.app, capture);

        test.skip(!pixelsEnabled(), "pixel compare runs in CI (or with PARITY_PIXELS=1)");
        // The prototype's live capture becomes the expected image for this run.
        const file = `${name}.png`;
        const expected = testInfo.snapshotPath(file, { kind: "screenshot" });
        mkdirSync(path.dirname(expected), { recursive: true });
        writeFileSync(expected, reference);
        await expect(appPage).toHaveScreenshot(file, { mask: mask(appPage) });
        await appContext.close();
      });
    }
  }
}
