// Spike S4 (implementation-plan §3), editor part, and the local-mode
// editor's behaviour (Phase 6 package A). Runs against the test build's
// /__spike/s4 page (app/%5F%5Fspike/s4).
// 1. Every rich-text value in the seed, plus fixtures for each block and
//    mark, goes HTML → editor → HTML and equals sanitizeRichHtml(original),
//    apart from the documented normalisations (li > p, b → strong, i → em,
//    strike/del → s, and a link the sanitiser left without an href, which
//    the editor keeps as plain text) and attribute order.
// 2. The keys, slash menu, link popup, checklist, Markdown paste, mentions
//    and the composer's Enter behave as RTB's.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { sanitizeRichHtml, toRichHtml } from "../../../lib/richText";

type Win = Window & { __s4: (html: string[]) => string[] };
const FIXTURES = [
  "<h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><p>Text with <b>bold</b>, <i>italic</i>, <u>under</u>, <s>strike</s>, <strike>old</strike> and <code>code</code>.</p>",
  '<ul><li>Bullet</li><li>Second</li></ul><ol><li>First</li><li>Next</li></ol><ul class="zt-check"><li data-done="1">Done</li><li>Open</li></ul>',
  "<blockquote>A quote with <em>style</em></blockquote><pre>const a = 1;\n  indented\n\nend</pre><hr><p>Line one<br>line two</p>",
  '<p>See <a href="https://example.com/a?b=1&amp;c=2">the doc</a> or <a href="mailto:hi@example.com">mail</a>.</p><p><img src="/api/files/abcde12345" alt="Shot" width="120" height="80"> and <img src="/api/files/fghij67890" alt=""></p>',
  '<p data-align="center">Centred</p><h2 data-align="right" data-indent="2">Right</h2><p data-indent="3">Indented</p><ul data-align="center"><li>Item</li></ul><blockquote data-indent="1">Q</blockquote><pre data-align="right">x</pre>',
  '<p>Hi <span data-mention-uid="demo-yusuf" contenteditable="false" class="zt-mention">@Yusuf Khan</span>&nbsp;there</p><p><a href="javascript:alert(1)">bad</a><script>alert(1)</script></p>',
];

/** Every rich-text value the seed holds: comments, descriptions, block reasons, notes. */
function seedValues(): string[] {
  const st = JSON.parse(readFileSync("fixtures/seed.json", "utf8")).data.state;
  const v: string[] = [];
  for (const list of Object.values(st.taskComments ?? {}) as { text: string }[][]) for (const c of list) v.push(c.text);
  for (const t of Object.values(st.tasks ?? {}) as { desc?: string; blockNote?: string }[]) v.push(t.desc ?? "", t.blockNote ?? "");
  for (const n of st.pnotes ?? []) v.push(n.body);
  for (const list of Object.values(st.projNotes ?? {}) as { body: string }[][]) for (const n of list) v.push(n.body);
  for (const a of Object.values(st.accountStates ?? {}) as { pnotes?: { body: string }[] }[]) for (const n of a.pnotes ?? []) v.push(n.body);
  return [...new Set(v.filter(Boolean))];
}

/** The documented normalisations, plus attribute order and entity spelling. */
const canon = (html: string) =>
  html
    .replace(/<li([^>]*)><p>/g, "<li$1>")
    .replace(/<\/p><\/li>/g, "</li>")
    .replace(/<(\/?)b>/g, "<$1strong>")
    .replace(/<(\/?)i>/g, "<$1em>")
    .replace(/<(\/?)(strike|del)>/g, "<$1s>")
    .replace(/<a target="_blank" rel="noopener noreferrer">([^<]*)<\/a>/g, "$1")
    .replace(/&nbsp;/g, " ")
    .replace(/\s*\/>/g, ">")
    .replace(/<([a-z0-9]+)((?:\s+[^\s=>]+="[^"]*")+)>/g, (_m, tag: string, attrs: string) => `<${tag} ${[...attrs.matchAll(/([^\s=]+)="([^"]*)"/g)].map((a) => `${a[1]}="${a[2]}"`).sort().join(" ")}>`);

const open = async (page: Page, url: string) => {
  await page.goto(`${url}/__spike/s4`);
  await page.waitForFunction(() => typeof (window as unknown as Win).__s4 === "function");
};

test("S4: every seed rich-text value and fixture round-trips to sanitizeRichHtml(original)", async ({ page }, testInfo) => {
  const { APP_URL } = testInfo.project.metadata as Record<string, string>;
  await open(page, APP_URL);
  const values = [...seedValues(), ...FIXTURES];
  expect(values.length).toBeGreaterThan(40);
  const inputs = values.map((v) => toRichHtml(v));
  const outs = await page.evaluate((list) => (window as unknown as Win).__s4(list), inputs);
  const bad = inputs.flatMap((html, i) => (canon(outs[i]) === canon(sanitizeRichHtml(html)) ? [] : [{ in: html, out: outs[i], want: sanitizeRichHtml(html) }]));
  expect(bad).toEqual([]);
  // The hostile parts are inert: no script, no javascript: href.
  expect(outs.join("")).not.toMatch(/<script|javascript:/i);
});

test.describe("local-mode editor", () => {
  const editor = (page: Page) => page.locator('[data-rte="s4-editor"]');
  const value = (page: Page) => page.locator("[data-s4-value]");
  test.beforeEach(async ({ page }, testInfo) => {
    await open(page, (testInfo.project.metadata as Record<string, string>).APP_URL);
    await editor(page).click();
  });

  test("markup: the prototype's root attributes and placeholder", async ({ page }) => {
    const ed = editor(page);
    await expect(ed).toHaveAttribute("role", "textbox");
    await expect(ed).toHaveAttribute("aria-multiline", "true");
    await expect(ed).toHaveAttribute("aria-label", "Write a comment");
    await expect(ed).toHaveAttribute("data-placeholder", "Write a comment…");
    await expect(ed).toHaveClass(/zt-rte relative .*is-empty/);
    await page.keyboard.type("x");
    await expect(ed).not.toHaveClass(/is-empty/);
  });

  test("the placeholder hides behind an empty list, quote or heading, and comes back", async ({ page }) => {
    for (const marker of ["1.", "-", "[]", ">", "#"]) {
      await expect(editor(page)).toHaveClass(/is-empty/);
      await page.keyboard.type(`${marker} `);
      await expect(editor(page)).not.toHaveClass(/is-empty/);
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Backspace");
    }
  });

  test("block shortcuts on Space and Enter", async ({ page }) => {
    for (const [marker, tag] of [["#", "h1"], ["##", "h2"], ["###", "h3"], ["####", "h4"], ["-", "ul"], ["1.", "ol"], [">", "blockquote"], ["[]", "ul.zt-check"]]) {
      await page.keyboard.press("Control+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.type(`${marker} Hi`);
      await expect(editor(page).locator(tag)).toContainText("Hi");
    }
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Control+Alt+Digit2");
    await page.keyboard.type("Head");
    await expect(editor(page).locator("h2")).toHaveText("Head");
    await page.keyboard.press("Control+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Control+Alt+Digit0");
    await page.keyboard.type("```");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    // Enter after ``` makes a code block (no send: the editor took the key).
    await expect(editor(page).locator("pre")).toHaveCount(1);
    await expect(page.locator("[data-s4-sent]")).toHaveText("[]");
  });

  test("slash menu filters and applies", async ({ page }) => {
    await page.keyboard.type("/");
    const menu = page.locator(".zt-slash[role=listbox]");
    await expect(menu.getByRole("option")).toHaveCount(12);
    await page.keyboard.type("chec");
    await expect(menu.getByRole("option")).toHaveText(["Checklist"]);
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await page.keyboard.type("Task");
    await expect(editor(page).locator("ul.zt-check li")).toHaveText("Task");
    await page.keyboard.type(" /zzz");
    await expect(page.locator(".zt-slash .zt-slash-empty")).toHaveText("No results");
  });

  test("toolbar over a selection, and pinned to the + button", async ({ page }) => {
    await page.keyboard.type("Hello world");
    await page.keyboard.press("Shift+Home");
    const bar = page.locator(".zt-fbar.on[role=toolbar]");
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: /^Bold/ }).click();
    await expect(editor(page).locator("strong")).toHaveText("Hello world");
    // Escape hides the selection toolbar (the key goes to the editor); then the caret's line through the + button.
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    // The browser reports a command's selection late, sometimes after Escape: the toolbar stays away.
    await page.evaluate(() => document.dispatchEvent(new Event("selectionchange")));
    await expect(bar).toHaveCount(0);
    // A new selection of the same text shows it again.
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+Home");
    await expect(bar).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await page.keyboard.press("End");
    await page.getByRole("button", { name: "Format text" }).click();
    await expect(bar).toBeVisible();
    await bar.getByRole("button", { name: "Lists" }).click();
    await bar.getByRole("menuitem", { name: /Numbered list/ }).click();
    await expect(editor(page).locator("ol li")).toHaveText("Hello world");
  });

  test("link popup validates the address", async ({ page }) => {
    await page.keyboard.type("Docs");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Control+k");
    const url = page.getByRole("textbox", { name: "Link address" });
    await expect(url).toBeFocused();
    await url.fill("javascript:alert(1)");
    await url.press("Enter");
    expect(await url.evaluate((el: HTMLInputElement) => el.validationMessage)).toBe("Use an http, https or mailto link.");
    await url.fill("example.com/a");
    await url.press("Enter");
    await expect(editor(page).locator("a")).toHaveAttribute("href", "https://example.com/a");
    await expect(value(page)).toContainText('target="_blank" rel="noopener noreferrer"');
  });

  test("checklist ticks toggle on the box", async ({ page }) => {
    await page.keyboard.type("[] Item");
    const li = editor(page).locator("ul.zt-check > li");
    const box = await li.boundingBox();
    await page.mouse.click(box!.x + 6, box!.y + 8);
    await expect(li).toHaveAttribute("data-done", "1");
    await page.mouse.click(box!.x + 6, box!.y + 8);
    await expect(li).not.toHaveAttribute("data-done", "1");
  });

  test("Markdown paste: one paragraph inline, blocks as blocks", async ({ page }) => {
    const paste = (text: string) =>
      editor(page).evaluate((el, t) => {
        const data = new DataTransfer();
        data.setData("text/plain", t);
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, text);
    await page.keyboard.type("Say ");
    await paste("**hi** there");
    await expect(editor(page).locator("p")).toHaveCount(1);
    await expect(editor(page).locator("p strong")).toHaveText("hi");
    await page.keyboard.press("Enter");
    await paste("## Title\n\n- a\n- b");
    await expect(editor(page).locator("h2")).toHaveText("Title");
    await expect(editor(page).locator("ul li")).toHaveCount(2);
  });

  test("mentions: the @ list inserts a chip; Enter sends outside lists", async ({ page }) => {
    await page.keyboard.type("Hi @yu");
    const list = page.getByRole("listbox", { name: "Mention a workspace member" });
    await expect(list.getByRole("option")).toHaveText([/^YYusuf Khan$/]); // the initial, then the name
    await page.keyboard.press("Enter");
    await expect(list).toHaveCount(0);
    await expect(editor(page).locator('span.zt-mention[data-mention-uid="demo-yusuf"]')).toHaveText("@Yusuf Khan");
    await page.keyboard.type("ok");
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-s4-sent]")).toContainText("data-mention-uid=\\\"demo-yusuf\\\"");
    // Cleared from outside while focused: applied (empty).
    await expect(editor(page)).toHaveClass(/is-empty/);
    // In a list Enter makes a new item, as in the prototype.
    await page.keyboard.type("- one");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await expect(editor(page).locator("ul li")).toHaveCount(2);
  });
});
