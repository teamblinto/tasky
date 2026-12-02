import { describe, expect, it } from "vitest";
import * as proto from "@prototype/lib/richText.js";
import * as rt from "@/lib/richText";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const HTML = [
  "",
  "plain text",
  "<p>Hello <b>world</b></p>",
  "<div>Block</div><div data-align='center'>Centered</div>",
  '<p data-align="right" data-indent="3">r</p><p data-align="left" data-indent="9">x</p>',
  '<h1 data-indent="1">H1</h1><h2>H2</h2><h3>H3</h3><h4>H4</h4><h5>H5</h5><h6>H6</h6>',
  '<ul class="zt-check"><li data-done>done</li><li>todo</li></ul><ul class="other"><li>x</li></ul>',
  "<ol><li>one</li><li>two</li></ol>",
  "<blockquote>quote</blockquote><pre><code>code()</code></pre><hr>",
  "<i>i</i><em>em</em><u>u</u><s>s</s><strike>st</strike><del>d</del><strong>st</strong><br>",
  '<a href="https://example.com">ok</a><a href="javascript:alert(1)">js</a><a href="mailto:a@b.c">m</a>',
  '<a href="//evil.com">proto-rel</a><a href=" https://x.y/ a">space</a><a href="HTTPS://X.Y">upper</a>',
  '<a href="https://x.y" target="_self" rel="opener" onclick="x()">attrs</a>',
  `<img src="${PNG}" alt="pixel" width="10" height="20000"><img src="https://x.y/a.png"><img src="http://x.y/a.png"><img>`,
  '<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" alt="svg"><img src="javascript:alert(1)">',
  `<img src="https://x.y/a.png" alt="${"a".repeat(300)}">`,
  '<span data-mention-uid="demo-omar">@Omar</span><span data-mention-uid="bad uid!">@x</span><span class="x">plain</span>',
  '<span data-mention-uid="u1" contenteditable="true" class="evil">@U</span>',
  "<script>alert(1)</script><style>p{}</style><iframe src=x></iframe><p onclick=x>t</p>",
  '<p style="color:red">styled</p><table><tr><td>cell</td></tr></table>',
  "<p>a &amp; b &lt; c &gt; d &quot; e &#39; f&nbsp;g</p>",
  "<p>​</p>",
  "<p>   </p>",
  "<hr>",
  "<<p>>",
  "<p>unclosed <b>bold",
  "text with <br/> break",
];

const MARKDOWN = [
  "",
  "# Heading\n## Two\n### Three\n#### Four\n##### Five",
  "- a\n- b\n* c\n1. one\n2. two\n- back",
  "- [ ] todo\n- [x] done\n[X] upper\n* [ ] star",
  "> quote with **bold**",
  "```\nconst x = 1 < 2;\n```\nafter",
  "```\nunterminated",
  "---\n***\n- - -",
  "**bold** *it* ~~strike~~ `code **not bold**`",
  "[link](https://example.com) and [bad](javascript:alert(1)) and [paren](https://x.y/a_(b))",
  "visit https://example.com/path?q=1&r=2 now",
  "<not html",
  "line one\r\nline two\r\n\r\n",
  "a * b * c",
  "**unclosed",
  "\u0001 0 \u0001 placeholder lookalike",
  "  - indented item\n  2. numbered",
];

describe("lib/richText", () => {
  // R7 (security.md F19): images are kept only from /api/files/<id>; the
  // prototype's data: and https: images are dropped. Everything else matches.
  const withoutImages = (html: string) => html.replace(/<img\b[^>]*>/g, "");
  it.each(HTML.map((h) => [h]))("sanitizeRichHtml matches the prototype (images: R7): %j", (html) => {
    expect(rt.sanitizeRichHtml(html)).toBe(withoutImages(proto.sanitizeRichHtml(html)));
  });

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

  it.each(MARKDOWN.map((m) => [m]))("markdownToHtml matches the prototype: %j", (md) => {
    expect(rt.markdownToHtml(md)).toBe(proto.markdownToHtml(md));
  });

  it("richTextToPlain, toRichHtml and isRichTextEmpty match the prototype", () => {
    for (const input of [...HTML, ...MARKDOWN, null, undefined, 0, 42]) {
      // HTML goes through the sanitiser: the prototype's kept images are dropped (R7).
      const p = typeof input === "string" && /<img\b/.test(input) ? withoutImages(input) : input;
      expect(rt.toRichHtml(input), String(input)).toBe(proto.toRichHtml(p));
      expect(rt.richTextToPlain(input), String(input)).toBe(proto.richTextToPlain(p));
      expect(rt.isRichTextEmpty(input), String(input)).toBe(proto.isRichTextEmpty(p));
    }
  });

  it("safeUrl and escapeHtml match the prototype; safeImageSrc keeps /api/files only (R7)", () => {
    expect(rt.safeImageSrc(" /api/files/abcde12345 ")).toBe("/api/files/abcde12345");
    const urls = ["https://a.b", "http://a.b", "mailto:x@y.z", "ftp://a.b", "javascript:x", " https://a.b ", "https://a b", "", null, PNG, "data:image/jpeg;base64,AAAA", "data:image/png;base64,AA AA", "HTTPS://A.B"];
    for (const u of urls) {
      expect(rt.safeUrl(u)).toBe(proto.safeUrl(u));
      expect(rt.safeImageSrc(u)).toBe("");
      expect(rt.escapeHtml(u)).toBe(proto.escapeHtml(u));
    }
    expect(rt.escapeHtml(`<a href="x">'&'</a>`)).toBe(proto.escapeHtml(`<a href="x">'&'</a>`));
  });

  it("gives the same answers through the cache on repeated and large inputs", () => {
    const big = `<p>${"x".repeat(250_000)}</p>`;
    for (let i = 0; i < 3; i++) {
      for (const input of [big, ...HTML.slice(0, 5)]) {
        expect(rt.richTextToPlain(input)).toBe(proto.richTextToPlain(input));
      }
    }
  });
});
