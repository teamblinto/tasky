// Rich-text values shared by the S4 checks: every seed value, block and mark
// fixtures, and the comparison that ignores the documented normalisations.
// Used by tests/unit/collab-richdoc.test.ts and tests/e2e/spikes/s4y-collab.spec.ts.
import { readFileSync } from "node:fs";

export const FIXTURES = [
  "<h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><p>Text with <b>bold</b>, <i>italic</i>, <u>under</u>, <s>strike</s>, <strike>old</strike> and <code>code</code>.</p>",
  '<ul><li>Bullet</li><li>Second</li></ul><ol><li>First</li><li>Next</li></ol><ul class="zt-check"><li data-done="1">Done</li><li>Open</li></ul>',
  "<blockquote>A quote with <em>style</em></blockquote><pre>const a = 1;\n  indented\n\nend</pre><hr><p>Line one<br>line two</p>",
  '<p>See <a href="https://example.com/a?b=1&amp;c=2">the doc</a> or <a href="mailto:hi@example.com">mail</a>.</p><p><img src="/api/files/abcde12345" alt="Shot" width="120" height="80"> and <img src="/api/files/fghij67890" alt=""></p>',
  '<p data-align="center">Centred</p><h2 data-align="right" data-indent="2">Right</h2><p data-indent="3">Indented</p><ul data-align="center"><li>Item</li></ul><blockquote data-indent="1">Q</blockquote><pre data-align="right">x</pre>',
  '<p>Hi <span data-mention-uid="demo-yusuf" contenteditable="false" class="zt-mention">@Yusuf Khan</span>&nbsp;there</p><p><a href="javascript:alert(1)">bad</a><script>alert(1)</script></p>',
];

/**
 * Values the editor itself normalises (whitespace collapse, code excluding
 * other marks): the server parse must match TipTap's (s4y-collab.spec.ts).
 */
export const EDITOR_NORMALISED = [
  "<p><b>bold <i>both</i></b><i> italic</i> <code>c<b>x</b></code></p><ul><li>a<ul><li>nested</li></ul></li></ul><p>  spaced   out  </p>",
  "text at the top <b>level</b><p>then a block</p> and more<br>after",
  "<ul><li></li></ul><ol></ol><pre>\nlead</pre><blockquote><p>inner</p></blockquote>",
];

/** Every rich-text value the seed holds: comments, descriptions, block reasons, notes. */
export function seedValues(): string[] {
  const st = JSON.parse(readFileSync("fixtures/seed.json", "utf8")).data.state;
  const v: string[] = [];
  for (const list of Object.values(st.taskComments ?? {}) as { text: string }[][]) for (const c of list) v.push(c.text);
  for (const t of Object.values(st.tasks ?? {}) as { desc?: string; blockNote?: string }[]) v.push(t.desc ?? "", t.blockNote ?? "");
  for (const n of st.pnotes ?? []) v.push(n.body);
  for (const list of Object.values(st.projNotes ?? {}) as { body: string }[][]) for (const n of list) v.push(n.body);
  for (const a of Object.values(st.accountStates ?? {}) as { pnotes?: { body: string }[] }[]) for (const n of a.pnotes ?? []) v.push(n.body);
  return [...new Set(v.filter(Boolean))];
}

/** The documented normalisations (as tests/e2e/spikes/s4-roundtrip.spec.ts), plus attribute order. */
export const canon = (html: string) =>
  html
    .replace(/<li([^>]*)><p>/g, "<li$1>")
    .replace(/<\/p><\/li>/g, "</li>")
    .replace(/<li([^>]*)><p><\/p>/g, "<li$1>")
    .replace(/<(\/?)b>/g, "<$1strong>")
    .replace(/<(\/?)i>/g, "<$1em>")
    .replace(/<(\/?)(strike|del)>/g, "<$1s>")
    .replace(/<a target="_blank" rel="noopener noreferrer">([^<]*)<\/a>/g, "$1")
    .replace(/&nbsp;/g, " ")
    .replace(/ /g, " ")
    .replace(/\s*\/>/g, ">")
    .replace(/<([a-z0-9]+)((?:\s+[^\s=>]+="[^"]*")+)>/g, (_m, tag: string, attrs: string) => `<${tag} ${[...attrs.matchAll(/([^\s=]+)="([^"]*)"/g)].map((a) => `${a[1]}="${a[2]}"`).sort().join(" ")}>`);

