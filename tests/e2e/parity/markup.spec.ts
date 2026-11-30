// DOM parity for Phase 1's capture: the LoadingScreen markup in the new app
// is the prototype's, attribute for attribute and class string for class
// string, and every element (plus html and body) has the same computed
// style. The style check catches colour changes that paint nothing visible
// in the screenshot (a body background under a full-screen div). Runs
// everywhere (no pixels).
import { expect, test } from "@playwright/test";
import { CAPTURES } from "../../../parity/captures";
import { captureContextOptions, openCapture } from "./harness";

const capture = CAPTURES.find((c) => c.id === "loading-screen")!;

test("LoadingScreen markup matches the prototype's", async ({ browser }, testInfo) => {
  const { PROTOTYPE_URL, APP_URL } = testInfo.project.metadata as Record<string, string>;
  const html = async (url: string) => {
    const context = await browser.newContext(captureContextOptions(capture));
    const page = await context.newPage();
    await openCapture(page, url, capture);
    const outer = await page.locator('#root > [role="status"]').evaluate((el) => el.outerHTML);
    const root = await page.evaluate(() => ({
      lang: document.documentElement.lang,
      themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.getAttribute("content"),
      viewport: document.querySelector('meta[name="viewport"]')?.getAttribute("content"),
      bodyClass: document.body.className,
      fontFaces: [...document.fonts].map((f) => `${f.family} ${f.weight} ${f.style}`).sort(),
    }));
    const styles = await page.evaluate(() => {
      const els = [document.documentElement, document.body, ...document.querySelectorAll('#root, #root *')];
      return els.map((el) => {
        const cs = getComputedStyle(el);
        const props: Record<string, string> = {};
        // Standard properties only. Custom properties (Tailwind's registered
        // --tw-* initial values) depend on which utilities each build
        // contains, and only paint through the standard ones.
        for (const name of cs) if (!name.startsWith("--")) props[name] = cs.getPropertyValue(name);
        return { el: el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.split(" ").join(".") : ""), props };
      });
    });
    await context.close();
    return { outer, root, styles };
  };
  const prototype = await html(PROTOTYPE_URL + capture.route.prototype);
  const app = await html(APP_URL + capture.route.app);
  expect(app.outer).toBe(prototype.outer);
  expect(app.root).toEqual(prototype.root);
  // One entry per element, so a failure names the element and property.
  expect(app.styles.map((s) => s.el)).toEqual(prototype.styles.map((s) => s.el));
  prototype.styles.forEach((ref, i) => expect.soft(app.styles[i].props, ref.el).toEqual(ref.props));
});
