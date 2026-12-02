// Pure rules of the rich-text editor (prototype lib/richTextBehavior.js):
// what a link popup entry becomes, what pasted text or HTML becomes, the
// Markdown block markers, the slash menu filter and shortcut labels. The
// DOM side is ui/editor/.
import { INLINE_IMAGE_LIMIT } from "./files.ts";
import { markdownToHtml, safeUrl, sanitizeRichHtml } from "./richText.ts";

/**
 * The link popup's address (RTB:1734-1741): "" closes the popup, a value
 * without a scheme gets https://, and only http, https and mailto pass.
 */
export function linkFromInput(raw: string): { href: string } | { error: string } | null {
  let url = raw.trim();
  if (!url) return null;
  if (!/^[a-z]+:/i.test(url)) url = `https://${url}`;
  const href = safeUrl(url);
  return href ? { href } : { error: "Use an http, https or mailto link." };
}

export type Pasted = { text: string } | { html: string };

/**
 * What a paste or drop inserts (RTB:2340-2370). In a code block it is plain
 * text (inline code: one line); pasted HTML is sanitised, which keeps only
 * our own images (/api/files/<id>, copied from another comment or
 * description). Embedded data-URL images leave here and are uploaded by the
 * editor (pastedDataImages); web images are dropped (R7). Plain text is
 * Markdown, and a single resulting paragraph goes in inline.
 * `text` is the clipboard's plain text, or the HTML's text when it has none.
 */
export function pastedContent(html: string, text: string, inCode: "pre" | "code" | null): Pasted {
  if (inCode) return { text: inCode === "pre" ? text.replace(/\r\n?/g, "\n") : text.replace(/\s*[\r\n]+\s*/g, " ") };
  if (html) return { html: sanitizeRichHtml(html) };
  const out = markdownToHtml(text);
  const one = /^<p>([\s\S]*)<\/p>$/.exec(out);
  return { html: one && !/<\/?p[\s>]/i.test(one[1]) ? one[1] : out };
}

/**
 * The embedded images of pasted HTML: png, jpeg, gif or webp data URLs
 * within the prototype's 1 MiB (RTB:2353-2361), in order. The editor uploads
 * them and inserts /api/files/<id> instead (R7).
 */
export function pastedDataImages(html: string): string[] {
  return [...html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?(data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+)/gi)].map((m) => m[1]).filter((src) => src.length <= INLINE_IMAGE_LIMIT);
}

/** A data URL's bytes as a Blob (decoded here: the CSP's connect-src has no data:). */
export function dataUrlBlob(src: string): Blob | null {
  const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(src);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] });
  } catch {
    return null;
  }
}

/** Space after one of these, alone at the start of a line, turns the line into a block (RTB:2093-2130). */
export const BLOCK_MARKERS: Readonly<Record<string, string>> = {
  "#": "H1",
  "##": "H2",
  "###": "H3",
  "####": "H4",
  "-": "UL",
  "*": "UL",
  "1.": "OL",
  ">": "BLOCKQUOTE",
  "[]": "checklist",
  "[ ]": "checklist",
};

/** Slash menu items: [command, label, keywords] (RTB:3083-3096). */
export const SLASH_ITEMS: readonly (readonly [string, string, string])[] = [
  ["P", "Text", "paragraph plain normal"],
  ["H1", "Heading 1", "h1 title large"],
  ["H2", "Heading 2", "h2 subtitle medium"],
  ["H3", "Heading 3", "h3 small"],
  ["UL", "Bulleted list", "bullet unordered ul"],
  ["OL", "Numbered list", "ordered ol"],
  ["checklist", "Checklist", "todo task checkbox check"],
  ["BLOCKQUOTE", "Quote", "blockquote citation"],
  ["PRE", "Code block", "pre snippet"],
  ["hr", "Divider", "separator line rule hr"],
  ["image", "Image", "picture photo img"],
  ["link", "Link", "url href"],
];

/** Items whose label starts with the query first, then those with a matching keyword (RTB:3103-3123). */
export function slashFilter(query: string): string[] {
  const q = query.replace(/ /g, " ").toLowerCase().replace(/\s+/g, " ").trim();
  if (!q) return SLASH_ITEMS.map((i) => i[0]);
  const first: string[] = [];
  const then: string[] = [];
  for (const [cmd, label, words] of SLASH_ITEMS) {
    const l = label.toLowerCase();
    if (l.startsWith(q) || l.replace(/ /g, "").startsWith(q.replace(/ /g, ""))) first.push(cmd);
    else if (`${l} ${words}`.split(" ").some((w) => w.startsWith(q))) then.push(cmd);
  }
  return [...first, ...then];
}

/** Short shortcut labels (RTB:853-858): Mac ⌘⌥⇧0, others "Ctrl Alt 0". */
export function shortcutLabel(s: string, mac: boolean): string {
  return mac ? s.replace(/Ctrl/g, "⌘").replace(/Alt/g, "⌥").replace(/Shift/g, "⇧").replace(/\+/g, "") : s.replace(/Shift/g, "⇧").replace(/\+/g, " ");
}
