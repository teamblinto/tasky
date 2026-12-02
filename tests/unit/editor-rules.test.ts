// The editor's pure rules (lib/richTextEditing.ts) against the prototype's
// lib/richTextBehavior.js: link popup validation (RTB:1734-1741) and what a
// paste becomes (RTB:2340-2370), the slash filter and shortcut labels.
import { describe, expect, it } from "vitest";
import { dataUrlBlob, linkFromInput, pastedContent, pastedDataImages, shortcutLabel, slashFilter } from "@/lib/richTextEditing";

describe("link popup address", () => {
  it("adds https:// when there is no scheme", () => {
    expect(linkFromInput("  example.com/a b ")).toEqual({ error: "Use an http, https or mailto link." });
    expect(linkFromInput("example.com/docs")).toEqual({ href: "https://example.com/docs" });
  });
  it("keeps http, https and mailto", () => {
    expect(linkFromInput("http://x.test")).toEqual({ href: "http://x.test" });
    expect(linkFromInput("mailto:a@b.co")).toEqual({ href: "mailto:a@b.co" });
  });
  it("refuses other schemes with the prototype's message", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x.test", "JavaScript:void(0)"]) {
      expect(linkFromInput(bad)).toEqual({ error: "Use an http, https or mailto link." });
    }
  });
  it("empty closes the popup", () => {
    expect(linkFromInput("   ")).toBeNull();
  });
});

describe("Markdown paste", () => {
  it("one paragraph goes in inline", () => {
    expect(pastedContent("", "**bold** and *it*", null)).toEqual({ html: "<strong>bold</strong> and <em>it</em>" });
  });
  it("several blocks stay blocks", () => {
    expect(pastedContent("", "# Title\n\n- a\n- [x] done\n\nText", null)).toEqual({
      html: expect.stringMatching(/^<h1>Title<\/h1><ul><li>a<\/li><\/ul><ul class="zt-check"><li data-done="1">done<\/li><\/ul><p>Text<\/p>$/) as unknown as string,
    });
  });
  it("links are made safe", () => {
    expect(pastedContent("", "[x](javascript:alert(1)) https://ok.test", null)).toEqual({
      html: '<a target="_blank" rel="noopener noreferrer">x</a> <a href="https://ok.test" target="_blank" rel="noopener noreferrer">https://ok.test</a>',
    });
  });
  it("pasted HTML is sanitised; only our own images stay, embedded ones are taken out to upload (R7)", () => {
    const png = "data:image/png;base64,AAAA";
    const html = `<p onclick="x()">a<script>b</script><img src="https://web.test/x.png"><img src="${png}"><img src="/api/files/abcde12345"></p>`;
    expect(pastedContent(html, "a", null)).toEqual({ html: '<p>a<img src="/api/files/abcde12345" alt="" /></p>' });
    expect(pastedDataImages(html)).toEqual([png]);
    // Over the prototype's 1 MiB, or not an allowed type: left out.
    const big = `data:image/png;base64,${"A".repeat(1024 * 1024)}`;
    expect(pastedDataImages(`<img src="${big}"><img src='data:image/svg+xml;base64,PHN2Zz4='><img alt=x src=${png}>`)).toEqual([png]);
    expect(dataUrlBlob(png)?.type).toBe("image/png");
    expect(dataUrlBlob(png)?.size).toBe(3);
    expect(dataUrlBlob("data:text/html;base64,AAAA")).toBeNull();
  });
  it("in a code block it is plain text; in inline code, one line", () => {
    expect(pastedContent("<b>x</b>", "a\r\nb", "pre")).toEqual({ text: "a\nb" });
    expect(pastedContent("", "a \n  b", "code")).toEqual({ text: "a b" });
  });
});

describe("slash filter", () => {
  it("all items for no query; label matches before keyword matches", () => {
    expect(slashFilter("")).toHaveLength(12);
    expect(slashFilter("chec")).toEqual(["checklist"]);
    expect(slashFilter("h")).toEqual(["H1", "H2", "H3", "hr", "link"]);
    expect(slashFilter("todo")).toEqual(["checklist"]);
    expect(slashFilter("bulletedlist")).toEqual(["UL"]);
    expect(slashFilter("zzz")).toEqual([]);
  });
});

describe("shortcut labels", () => {
  it("Mac and others", () => {
    expect(shortcutLabel("Ctrl+Shift+8", true)).toBe("⌘⇧8");
    expect(shortcutLabel("Ctrl+Alt+0", false)).toBe("Ctrl Alt 0");
  });
});
