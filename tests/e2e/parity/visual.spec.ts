// Visual parity: each row of parity/captures.ts, in each role and viewport,
// is captured live from the prototype and compared with the new app's
// capture of the same state (not a stored golden). Thresholds are in
// playwright.config.ts (maxDiffPixelRatio 0.001, threshold 0.1). A row with
// `regions` compares those elements one by one instead of the whole page.
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CAPTURES, VIEWPORTS, type Capture } from "../../../parity/captures";
import { masksFor } from "../../../parity/masks";
import { loadAppFixture, prototypeStorage } from "./fixtures";
import { captureContextOptions, openCapture, pixelsEnabled, PROTOTYPE_ONLY_CSS, seedPrototype, signInApp } from "./harness";

/** The capture's regions that are visible on this page (all of the page when it has none). */
async function visibleRegions(page: Page, capture: Capture): Promise<(string | null)[]> {
  if (!capture.regions) return [null];
  const visible: string[] = [];
  for (const selector of capture.regions) if (await page.locator(selector).first().isVisible()) visible.push(selector);
  return visible;
}

for (const capture of CAPTURES) {
  for (const role of capture.roles) {
    for (const viewportName of capture.viewports) {
      const name = `${capture.id}--${capture.state}--${role}--${viewportName}`;
      test(`${name}`, async ({ browser }, testInfo) => {
        const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
        const viewport = VIEWPORTS[viewportName];
        const mask = (page: Page) => masksFor(capture.id).map((m) => page.locator(m.selector));

        // Prototype: seeded through localStorage.
        const protoContext = await browser.newContext(captureContextOptions(capture, viewport));
        await seedPrototype(protoContext, PROTOTYPE_URL, role, capture.fixture ? prototypeStorage(capture.fixture) : undefined);
        const protoPage = await protoContext.newPage();
        await openCapture(protoPage, PROTOTYPE_URL + capture.route.prototype, capture, PROTOTYPE_ONLY_CSS);
        const protoRegions = await visibleRegions(protoPage, capture);
        const references: Buffer[] = [];
        for (const selector of protoRegions) {
          const target = selector ? protoPage.locator(selector).first() : protoPage;
          references.push(await target.screenshot({ animations: "disabled", caret: "hide", mask: mask(protoPage) }));
        }
        await protoContext.close();

        // New app: seeded through the database, signed in with a real session.
        if (capture.fixture) await loadAppFixture(capture.fixture, { mutates: !!capture.mutates });
        const appContext = await browser.newContext(captureContextOptions(capture, viewport));
        await signInApp(appContext, APP_URL, role);
        const appPage = await appContext.newPage();
        await openCapture(appPage, APP_URL + capture.route.app, capture);

        // The same regions must show in both apps, pixels or not.
        const appRegions = await visibleRegions(appPage, capture);
        expect(appRegions, "visible regions").toEqual(protoRegions);

        test.skip(!pixelsEnabled(), "pixel compare runs in CI (or with PARITY_PIXELS=1)");
        for (const [i, selector] of appRegions.entries()) {
          // The prototype's live capture becomes the expected image for this run.
          const file = `${name}${appRegions.length > 1 ? `--${i}` : ""}.png`;
          const expected = testInfo.snapshotPath(file, { kind: "screenshot" });
          mkdirSync(path.dirname(expected), { recursive: true });
          writeFileSync(expected, references[i]);
          if (selector) await expect.soft(appPage.locator(selector).first()).toHaveScreenshot(file, { mask: mask(appPage) });
          else await expect.soft(appPage).toHaveScreenshot(file, { mask: mask(appPage) });
        }
        await appContext.close();
      });
    }
  }
}
