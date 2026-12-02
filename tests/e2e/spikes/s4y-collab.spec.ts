// Spike S4, Yjs half (architecture.md §16), the browser side: TipTap parses
// each value in a real DOM, y-tiptap writes it into a Y.XmlFragment as the
// collab editor does, and the server derives HTML from that update with no
// DOM. The result must equal sanitizeRichHtml(original) (documented
// normalisations aside) and the server's own HTML → Y parse
// (server/collab/richdoc.ts), so a row converted on the server and a row
// typed in the editor read back the same.
import { expect, test } from "@playwright/test";
import { sanitizeRichHtml, toRichHtml } from "../../../lib/richText";
import { deriveFromUpdate, htmlToYUpdate } from "../../../server/collab/richdoc";
import { canon, EDITOR_NORMALISED, FIXTURES, seedValues } from "../../support/richtext";

type Win = Window & { __s4y: (html: string[]) => string[] };

test("S4-Y: TipTap → Y → derived HTML equals sanitizeRichHtml(original) and the server's own parse", async ({ page }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await page.goto(`${APP_URL}/__spike/s4`);
  await page.waitForFunction(() => typeof (window as unknown as Win).__s4y === "function");
  const plain = [...seedValues(), ...FIXTURES].map((v) => toRichHtml(v));
  const normalised = EDITOR_NORMALISED.map((v) => toRichHtml(v));
  const updates = await page.evaluate((list) => (window as unknown as Win).__s4y(list), [...plain, ...normalised]);
  const derived = updates.map((b64) => deriveFromUpdate(Uint8Array.from(Buffer.from(b64, "base64"))).html);
  const vsSanitiser = plain.flatMap((html, i) => {
    const want = sanitizeRichHtml(html);
    return canon(derived[i]) === canon(want) || (derived[i] === "" && !want.replace(/<[^>]*>/g, "").trim()) ? [] : [{ html, got: derived[i], want }];
  });
  expect(vsSanitiser).toEqual([]);
  const vsServer = [...plain, ...normalised].flatMap((html, i) => {
    const server = deriveFromUpdate(htmlToYUpdate(html)).html;
    return server === derived[i] ? [] : [{ html, browser: derived[i], server }];
  });
  expect(vsServer).toEqual([]);
  expect(derived.join("")).not.toMatch(/<script|javascript:/i);
});
