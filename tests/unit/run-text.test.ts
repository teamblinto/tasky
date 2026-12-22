// What a run is told of a task's rich text (server/runText.ts): plain text that
// keeps the structure.
import { describe, expect, it } from "vitest";
import { runText } from "@/server/runText";

describe("rich text for a run", () => {
  it("puts each block and line break on its own line", () => {
    expect(runText("<h2>Goal</h2><p>One &amp; <strong>two</strong><br>three&nbsp;&lt;4&gt;</p><blockquote>Said</blockquote><hr><p>End</p>")).toBe("Goal\nOne & two\nthree <4>\nSaid\nEnd");
    // Older text is Markdown.
    expect(runText("# Goal\n\nWrite it")).toBe("Goal\nWrite it");
    expect(runText("")).toBe("");
  });

  it("marks the items of bullet and numbered lists", () => {
    expect(runText("<p>Do:</p><ul><li><p>one</p></li><li>two</li></ul><ol>\n  <li>first</li>\n  <li>second</li>\n</ol><p>After</p>")).toBe("Do:\n- one\n- two\n- first\n- second\nAfter");
  });

  it("indents a nested list", () => {
    expect(runText("<ul><li><p>a</p><ul><li><p>b</p><ol><li>c</li></ol></li></ul></li><li>d</li></ul>")).toBe("- a\n  - b\n    - c\n- d");
  });

  it("says which checklist items are done", () => {
    expect(runText('<ul class="zt-check"><li data-done="1"><p>Ship header</p></li><li>Test footer<ul><li>detail</li></ul></li></ul>')).toBe("- [x] Ship header\n- [ ] Test footer\n  - detail");
  });

  it("gives a link's address when its label says something else", () => {
    expect(
      runText('<p>Rewrite <a href="https://example.org/pricing?a=1&amp;b=2">this page</a>, see <a href="https://example.org/x">https://example.org/x</a> or <a href="mailto:hi@example.org">hi@example.org</a>.</p>'),
    ).toBe("Rewrite this page (https://example.org/pricing?a=1&b=2), see https://example.org/x or hi@example.org.");
  });

  it("keeps code as it was written", () => {
    expect(runText("<p>Run <code>pnpm test</code>:</p><pre><code>if (a &lt; b) {\n    go();\n\n}</code></pre><p>Then</p>")).toBe("Run `pnpm test`:\n```\nif (a < b) {\n    go();\n\n}\n```\nThen");
  });

  it("takes time in proportion to the text", () => {
    const huge = [
      `<p>${"a ".repeat(100_000)}${" ".repeat(100_000)}b</p>`,
      "<ul><li>".repeat(3_000),
      "<br>".repeat(20_000) + "x",
      `<pre>${"\n".repeat(100_000)}x</pre>`,
      '<a href="https://example.org">'.repeat(5_000),
    ];
    const started = performance.now();
    for (const html of huge) expect(runText(html).length).toBeLessThan(2 * html.length + 100);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
