// Pure rules of the rich-text editor (prototype lib/richTextBehavior.js):
// what a link popup entry becomes, what pasted text or HTML becomes, the
// Markdown block markers, the slash menu filter and shortcut labels. The
// DOM side is ui/editor/.
import { markdownToHtml, safeUrl, sanitizeRichHtml } from "./richText.ts";

/** The prototype's ATTACHMENT_INLINE_LIMIT (lib/attachments.js:8): 1 MiB of data URL. */
const ATTACHMENT_INLINE_LIMIT = 1024 * 1024;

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
 * text (inline code: one line); pasted HTML is sanitised, keeping only images
 * already embedded (data URLs within the inline limit); plain text is
 * Markdown, and a single resulting paragraph goes in inline.
 * `text` is the clipboard's plain text, or the HTML's text when it has none.
 */
export function pastedContent(html: string, text: string, inCode: "pre" | "code" | null): Pasted {
  if (inCode) return { text: inCode === "pre" ? text.replace(/\r\n?/g, "\n") : text.replace(/\s*[\r\n]+\s*/g, " ") };
  if (html) {
    return {
      html: sanitizeRichHtml(html).replace(/<img\b[^>]*\bsrc="([^"]*)"[^>]*>/gi, (img, src: string) =>
        /^data:/i.test(src) && src.length <= ATTACHMENT_INLINE_LIMIT ? img : "",
      ),
    };
  }
  const out = markdownToHtml(text);
  const one = /^<p>([\s\S]*)<\/p>$/.exec(out);
  return { html: one && !/<\/?p[\s>]/i.test(one[1]) ? one[1] : out };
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
