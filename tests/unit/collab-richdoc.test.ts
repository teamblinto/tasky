// Spike S4, Yjs half (architecture.md §16), and SEC-17 at the derivation:
// - every rich-text value in the seed, plus block and mark fixtures, goes
//   HTML → server parse → Y update → derived HTML and equals
//   sanitizeRichHtml(original), apart from the documented normalisations;
// - a crafted Y update (javascript: hrefs, unknown nodes and marks, odd
//   attributes, a <script> element) derives inert HTML without throwing.
// tests/e2e/spikes/s4y-collab.spec.ts checks the browser half: TipTap's own
// parse → Y → the same derivation.
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { sanitizeRichHtml, toRichHtml } from "@/lib/richText";
import { DOC_FIELD, deriveFromUpdate, deriveFromYDoc, htmlToDocJSON, htmlToYUpdate } from "@/server/collab/richdoc";
import { canon, EDITOR_NORMALISED, FIXTURES, seedValues } from "../support/richtext";

describe("S4-Y: HTML → Y → derived HTML", () => {
  it("every seed value and fixture derives sanitizeRichHtml(original)", () => {
    const values = [...seedValues(), ...FIXTURES];
    expect(values.length).toBeGreaterThan(40);
    const bad = values.flatMap((v) => {
      const html = toRichHtml(v);
      const want = sanitizeRichHtml(html);
      const got = deriveFromUpdate(htmlToYUpdate(html)).html;
      // An all-empty value is stored as "".
      return canon(got) === canon(want) || (got === "" && !want.replace(/<[^>]*>/g, "").trim()) ? [] : [{ html, got, want }];
    });
    expect(bad).toEqual([]);
  });

  it("is deterministic: two conversions of the same HTML merge without duplicating text", () => {
    const html = "<p>Hello <b>there</b></p><ul><li>one</li></ul>";
    const a = htmlToYUpdate(html);
    const b = htmlToYUpdate(html);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const merged = Y.mergeUpdates([a, b]);
    expect(canon(deriveFromUpdate(merged).html)).toBe(canon(sanitizeRichHtml(html)));
  });

  it("an empty body derives empty HTML and text", () => {
    expect(deriveFromUpdate(htmlToYUpdate(""))).toEqual({ html: "", text: "", unknown: [] });
    expect(deriveFromYDoc(new Y.Doc())).toEqual({ html: "", text: "", unknown: [] });
  });

  it("parses like ProseMirror: implicit paragraphs, list items and whitespace", () => {
    expect(htmlToDocJSON("plain <b>text</b>")).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "plain " }, { type: "text", text: "text", marks: [{ type: "bold" }] }] }] });
    expect(htmlToDocJSON("<ul><li>a</li></ul>").content![0]).toEqual({ type: "bulletList", content: [{ type: "listItem", attrs: { done: false }, content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] }] });
    expect(htmlToDocJSON("<p>  a   b  </p>").content![0]).toEqual({ type: "paragraph", content: [{ type: "text", text: "a b" }] });
    expect(htmlToDocJSON("<p><code>x<b>y</b></code></p>").content![0].content).toEqual([{ type: "text", text: "xy", marks: [{ type: "code" }] }]);
    expect(deriveFromUpdate(htmlToYUpdate(EDITOR_NORMALISED[0])).html).toBe(
      "<p><strong>bold <em>both</em></strong><em> italic</em> <code>cx</code></p><ul><li><p>a</p><ul><li><p>nested</p></li></ul></li></ul><p>spaced out</p>",
    );
  });
});

describe("SEC-17: a crafted Y update derives inert HTML", () => {
  function crafted(): Y.Doc {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(DOC_FIELD);
    const p = new Y.XmlElement("paragraph");
    p.setAttribute("onclick", "alert(1)");
    p.setAttribute("align", "center\" onmouseover=\"x()");
    const t = new Y.XmlText();
    t.applyDelta([
      { insert: "click", attributes: { link: { href: "javascript:alert(1)", target: "_self" } } },
      { insert: " data", attributes: { link: { href: "data:text/html,<script>alert(1)</script>" } } },
      { insert: " weird", attributes: { blink: { style: "x" }, "bold--abc": {} } },
      { insert: " <script>alert(2)</script>" },
    ]);
    p.insert(0, [t]);
    const script = new Y.XmlElement("script");
    const st = new Y.XmlText();
    st.insert(0, "alert(3)");
    script.insert(0, [st]);
    const iframe = new Y.XmlElement("iframe");
    iframe.setAttribute("src", "https://evil.example");
    const img = new Y.XmlElement("image");
    img.setAttribute("src", "javascript:alert(4)");
    const img2 = new Y.XmlElement("image");
    img2.setAttribute("src", "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=");
    const h = new Y.XmlElement("heading");
    h.setAttribute("level", "9\"><script>");
    const ht = new Y.XmlText();
    ht.insert(0, "H");
    h.insert(0, [ht]);
    const mention = new Y.XmlElement("mention");
    mention.setAttribute("uid", "x\" onclick=\"y");
    const p2 = new Y.XmlElement("paragraph");
    p2.insert(0, [img, img2, mention]);
    frag.insert(0, [p, script, iframe, h, p2]);
    return doc;
  }

  it("drops scripts, javascript:/data: URLs, unknown nodes and attributes, without throwing", () => {
    const doc = crafted();
    const out = deriveFromYDoc(doc);
    expect(out.html).not.toMatch(/<script|javascript:|data:|onclick|onmouseover|iframe|style=|_self/i);
    expect(out.html).toContain("click");
    expect(out.html).toContain("&lt;script&gt;");
    expect(out.unknown.sort()).toEqual(["iframe", "script"]);
    // Through a raw update too (what onStoreDocument reads).
    expect(deriveFromUpdate(Y.encodeStateAsUpdate(doc)).html).toBe(out.html);
  });

  it("a fragment holding text at the top level or garbage still derives", () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment(DOC_FIELD);
    const t = new Y.XmlText();
    t.insert(0, "loose <b>text</b>");
    frag.insert(0, [t]);
    expect(() => deriveFromYDoc(doc)).not.toThrow();
    expect(deriveFromYDoc(doc).html).not.toMatch(/<b>/);
  });
});
