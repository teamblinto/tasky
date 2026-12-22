import { describe, expect, it } from "vitest";
import * as rt from "@/lib/richText";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("lib/richText", () => {
  it("keeps our own images, with their alt and size", () => {
    expect(rt.sanitizeRichHtml('<p>a<img src="/api/files/abcde12345" alt="shot" width="10" height="20000" onerror="x()"></p>')).toBe(
      '<p>a<img src="/api/files/abcde12345" alt="shot" width="10" /></p>',
    );
    for (const src of ["/api/files/ABCDE12345", "/api/files/abc", "/api/files/abcde12345?x=1", "//evil.test/api/files/abcde12345", "https://evil.test/api/files/abcde12345", "/api/files/../x"]) {
      expect(rt.sanitizeRichHtml(`<img src="${src}">`), src).toBe("");
    }
  });

  it("no data: URL survives save (R7): comments, descriptions and notes are stored through this", () => {
    const inputs = [
      `<img src="${PNG}">`,
      `<p><IMG SRC="${PNG.replace("data:", "DATA:")}"></p>`,
      `<img src=" ${PNG}">`,
      `<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">`,
      `<img srcset="${PNG} 1x" src="${PNG}">`,
      `<a href="data:text/html,x">x</a>`,
      `<p style="background:url(${PNG})">x</p>`,
      `![pixel](${PNG})`,
      `<img src="https://tracker.test/p.gif">`,
    ];
    for (const input of inputs) {
      const saved = rt.sanitizeRichHtml(rt.toRichHtml(input));
      expect(saved, input).not.toMatch(/data:/i);
      expect(saved, input).not.toMatch(/tracker\.test/);
    }
  });

  it("renders inline Markdown", () => {
    const cases: [string, string][] = [
      ["Use `a*b*` and `<b>` **bold `c`**", "<p>Use <code>a*b*</code> and <code>&lt;b&gt;</code> <strong>bold <code>c</code></strong></p>"],
      ["`a``b` 0 1", "<p><code>a</code><code>b</code> 0 1</p>"],
      ["[a_(b)](https://a.b/c_(d)) *i* ~~s~~", '<p><a href="https://a.b/c_(d)" target="_blank" rel="noopener noreferrer">a_(b)</a> <em>i</em> <s>s</s></p>'],
      ["- `x`\n- https://a.b/?c&d", '<ul><li><code>x</code></li><li><a href="https://a.b/?c&amp;d" target="_blank" rel="noopener noreferrer">https://a.b/?c&amp;d</a></li></ul>'],
    ];
    for (const [text, html] of cases) expect(rt.markdownToHtml(text), text).toBe(html);
  });

  it("control characters are removed from Markdown", () => {
    expect(rt.markdownToHtml("`a` \u00010\u0001 \u00017\u0001")).toBe("<p><code>a</code> 0 7</p>");
    expect(rt.markdownToHtml("# \u00010\u0001 `a` [b\u00010\u0001](https://a.b/)")).toBe('<h1>0 <code>a</code> <a href="https://a.b/" target="_blank" rel="noopener noreferrer">b0</a></h1>');
    expect(rt.toRichHtml("`a\u00010\u0001`")).toBe("<p><code>a0</code></p>");
  });

  it("odd brackets, code spans and spacing render the same", () => {
    const link = '<a href="https://a.b/" target="_blank" rel="noopener noreferrer">';
    const cases: [string, string][] = [
      ["[a[b](https://a.b/)", `<p>${link}a[b</a></p>`],
      ["[[](https://a.b/)", `<p>${link}[</a></p>`],
      ["[] [c](https://a.b/)", `<p>[] ${link}c</a></p>`],
      ["[x [`y`] [z](https://a.b/)", `<p>[x [<code>y</code>] ${link}z</a></p>`],
      ["[`a](https://a.b/)`", `<p>${link}\`a</a>\`</p>`],
      ["`[a`](https://a.b/)", '<p><code>[a</code>](<a href="https://a.b/)" target="_blank" rel="noopener noreferrer">https://a.b/)</a></p>'],
      ["#   two  words  ", "<h1>two  words  </h1>"],
      ["-   x\u2028y", "<p>-   x\u2028y</p>"],
      ["<a <b", "<p>&lt;a &lt;b</p>"],
      ["> 1 <b>x</b>", "&gt; 1 <b>x</b>"],
    ];
    for (const [text, html] of cases) expect(rt.toRichHtml(text), text).toBe(html);
  });

  it("inline Markdown patterns are linear", () => {
    // Each takes well over ten seconds if the time grows with the square of the length.
    const n = 100_000;
    const spaced = " ".repeat(n / 2) + "x".repeat(n / 2) + "\u2028";
    const texts: [string, string][] = [
      ["brackets", "[".repeat(n)],
      ["brackets and code spans", "[`x`".repeat(n / 4)],
      ["brackets before one target", "[".repeat(n / 2) + "](" + "x".repeat(n / 2)],
      ["tag starts", "<a".repeat(n)],
      ["heading spaces", "#" + spaced],
      ["list spaces", "-" + spaced],
      ["number spaces", "1." + spaced],
      ["checklist spaces", "[ ]" + spaced],
    ];
    for (const [name, text] of texts) {
      const start = performance.now();
      rt.toRichHtml(text);
      expect(performance.now() - start, name).toBeLessThan(3000);
    }
  }, 180_000);

  it("safeImageSrc keeps /api/files only (R7)", () => {
    expect(rt.safeImageSrc(" /api/files/abcde12345 ")).toBe("/api/files/abcde12345");
    const urls = ["https://a.b", "http://a.b", "mailto:x@y.z", "ftp://a.b", "javascript:x", " https://a.b ", "https://a b", "", null, PNG, "data:image/jpeg;base64,AAAA", "data:image/png;base64,AA AA", "HTTPS://A.B"];
    for (const u of urls) {
      expect(rt.safeImageSrc(u)).toBe("");
    }
  });
});
