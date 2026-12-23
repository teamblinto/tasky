// Rich text for comments, notes and descriptions: the sanitiser allow-list,
// Markdown import and plain-text extraction. Port of the prototype's
// lib/richText.js; outputs are equal on the same inputs (tested against it),
// except image sources (R7: safeImageSrc).
// The DOM-only helper (isRichTextNodeEmpty) moves with the editor in Phase 8.
import sanitizeHtml from "sanitize-html";
import { FILE_SRC } from "./files.ts";

/** http(s) and mailto links only, with no spaces or control characters; else "". */
export function safeUrl(value: unknown): string {
  const url = String(value || "").trim();
  return /^(https?:|mailto:)/i.test(url) && !/[\u0000- ]/.test(url) ? url : "";
}

/**
 * Image sources: only our own file route, `/api/files/<id>` (R7, security.md
 * F19); else "". The prototype also kept data URLs and any https image (a
 * tracking pixel): both are dropped, so no `data:` image is stored again.
 */
export function safeImageSrc(value: unknown): string {
  const src = String(value || "").trim();
  return FILE_SRC.test(src) ? src : "";
}

const ALIGNABLE_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "pre"]);

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/** The prototype's allow-list: the only markup comments, notes and descriptions may hold. */
export function sanitizeRichHtml(html: unknown): string {
  return sanitizeHtml(String(html || ""), {
    allowedTags: [
      "p", "h1", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "pre", "code", "hr",
      "b", "strong", "i", "em", "u", "s", "strike", "del", "a", "br", "span", "img",
    ],
    allowedAttributes: {
      "*": ["data-align", "data-indent"],
      a: ["href", "target", "rel"],
      ul: ["class"],
      li: ["data-done"],
      span: ["data-mention-uid", "contenteditable", "class"],
      img: ["src", "alt", "width", "height"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    // Image sources are relative (/api/files/<id>); safeImageSrc decides.
    allowedSchemesByTag: { img: [] },
    allowProtocolRelative: false,
    exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
    parseStyleAttributes: false,
    transformTags: {
      "*": (tagName, attribs) => {
        let tag = tagName;
        const out: Record<string, string> = {};
        if (tag === "div") tag = "p";
        if (ALIGNABLE_TAGS.has(tag)) {
          if (/^(center|right)$/.test(attribs["data-align"] || "")) out["data-align"] = attribs["data-align"];
          if (/^[1-6]$/.test(attribs["data-indent"] || "")) out["data-indent"] = attribs["data-indent"];
        }
        if (tag === "ul" && attribs.class === "zt-check") out.class = "zt-check";
        if (tag === "li" && Object.hasOwn(attribs, "data-done")) out["data-done"] = "1";
        if (tag === "a") {
          const href = safeUrl(attribs.href);
          if (href) out.href = href;
          out.target = "_blank";
          out.rel = "noopener noreferrer";
        }
        if (tag === "img") {
          const src = safeImageSrc(attribs.src);
          if (src) out.src = src;
          out.alt = String(attribs.alt || "").slice(0, 200);
          for (const dim of ["width", "height"]) {
            if (/^\d{1,4}$/.test(attribs[dim] || "")) out[dim] = attribs[dim];
          }
        }
        if (tag === "span" && /^[\w-]{1,128}$/.test(attribs["data-mention-uid"] || "")) {
          out["data-mention-uid"] = attribs["data-mention-uid"];
          out.contenteditable = "false";
          out.class = "zt-mention";
        } else if (tag === "span") {
          // Not an allowed tag: the sanitiser drops it and keeps its text.
          tag = "zt-unwrapped";
        }
        return { tagName: tag, attribs: out };
      },
    },
  });
}

/**
 * `text` with its code spans and [label](url) links held, left to right. A
 * scan, not one regex: a label ends at the first "]", so every "[" before that
 * "]" shares one look at what follows it.
 */
function holdCodeAndLinks(text: string, hold: (html: string) => string): string {
  const start = /`([^`]+)`|\[/g;
  const target = /\]\(((?:[^\s()]|\([^\s()]*\))+)\)/y;
  let out = "";
  let done = 0;
  let close = -1; // the first "]" after the last "[" looked at
  let link: RegExpExecArray | null = null;
  for (let m = start.exec(text); m; m = start.exec(text)) {
    const code = m[1];
    let html: string;
    let end = start.lastIndex;
    if (code != null) {
      html = `<code>${escapeHtml(code)}</code>`;
    } else {
      if (close <= m.index) {
        close = text.indexOf("]", end);
        if (close < 0) close = text.length;
        target.lastIndex = close;
        link = target.exec(text);
      }
      if (!link || close === end) continue; // no target, or an empty label
      html = `<a href="${escapeHtml(safeUrl(link[1]))}">${escapeHtml(text.slice(end, close))}</a>`;
      end = start.lastIndex = close + link[0].length;
    }
    out += text.slice(done, m.index) + hold(html);
    done = end;
  }
  return out + text.slice(done);
}

/** Inline Markdown: `code`, [text](url), bare URLs, **bold**, ~~strike~~, *italic*. */
function renderInlineMarkdown(text: string): string {
  // Code spans and links are replaced by \u0001n\u0001 placeholders first, so
  // the emphasis rules can't reach inside them. That character is removed from
  // the text itself, so every placeholder is one of ours.
  const held: string[] = [];
  const hold = (html: string) => {
    held.push(html);
    return `\u0001${held.length - 1}\u0001`;
  };
  let out = holdCodeAndLinks(String(text).replace(/\u0001/g, ""), hold);
  out = out.replace(/https?:\/\/[^\s<>]+/g, (url) => hold(`<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`));
  out = escapeHtml(out)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return out.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => held[Number(i)]);
}

/** Markdown (headings, lists, checklists, quotes, code blocks, rules) to sanitised HTML. */
export function markdownToHtml(markdown: unknown): string {
  const lines = String(markdown || "").replace(/\r/g, "").split("\n");
  const html: string[] = [];
  let list: "ul" | "ol" | "check" | null = null;
  const closeList = () => {
    if (list) {
      html.push(`</${list === "check" ? "ul" : list}>`);
      list = null;
    }
  };
  // In the patterns below, (?!\s) makes \s+ take all the space at once: giving
  // some back to (.*) never turns a failed match into a match.
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m: RegExpExecArray | null;
    if (/^```/.test(line)) {
      closeList();
      const code: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      html.push(`<pre>${escapeHtml(code.join("\n"))}</pre>`);
    } else if ((m = /^(#{1,4})\s+(?!\s)(.*)$/.exec(line))) {
      closeList();
      html.push(`<h${m[1].length}>${renderInlineMarkdown(m[2])}</h${m[1].length}>`);
    } else if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      closeList();
      html.push("<hr>");
    } else if ((m = /^>\s?(.*)$/.exec(line))) {
      closeList();
      html.push(`<blockquote>${renderInlineMarkdown(m[1])}</blockquote>`);
    } else if ((m = /^\s*(?:[-*]\s+)?\[( |x)\]\s+(?!\s)(.*)$/i.exec(line))) {
      if (list !== "check") {
        closeList();
        html.push('<ul class="zt-check">');
        list = "check";
      }
      html.push(`<li${m[1].toLowerCase() === "x" ? ' data-done="1"' : ""}>${renderInlineMarkdown(m[2])}</li>`);
    } else if ((m = /^\s*([-*]|\d+\.)\s+(?!\s)(.*)$/.exec(line))) {
      const kind = /^\d/.test(m[1]) ? "ol" : "ul";
      if (list !== kind) {
        closeList();
        html.push(`<${kind}>`);
        list = kind;
      }
      html.push(`<li>${renderInlineMarkdown(m[2])}</li>`);
    } else {
      closeList();
      if (line.trim()) html.push(`<p>${renderInlineMarkdown(line)}</p>`);
    }
  }
  closeList();
  return sanitizeRichHtml(html.join(""));
}

/**
 * Sanitised HTML with only the links into `repoUrl`: another one could pose as
 * one of Tasky's buttons, so it is written out as its words and address.
 */
export function onlyRepoLinks(html: string, repoUrl: string): string {
  const own = `${repoUrl}/`.toLowerCase();
  // The sanitiser writes every anchor in one form, with ">" escaped in its attributes.
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/g, (link, attrs: string, words: string) => {
    const href = / href="([^"]*)"/.exec(attrs)?.[1] ?? "";
    // As the browser resolves it: "a/../.." leaves the repository.
    if (URL.canParse(href) && new URL(href).href.toLowerCase().startsWith(own)) return link;
    return !href || href === words ? words : `${words} (${href})`;
  });
}

// Recent results by input. Views call these for every comment, note and
// description on each render, mostly with the same strings. Bounded by size
// as well as count; big entries (embedded images) are kept apart so they
// never push out the small ones.
const CACHE_MAX_ENTRIES = 500;
const CACHE_MAX_CHARS = 4_000_000;
const CACHE_BIG_CHARS = 200_000;
const CACHE_BIG_ENTRIES = 6;

type Bucket<V> = { map: Map<string, V>; chars: number; maxEntries: number; maxChars: number };

function cachedByText<V>(fn: (text: string) => V): (input: unknown) => V {
  const small: Bucket<V> = { map: new Map(), chars: 0, maxEntries: CACHE_MAX_ENTRIES, maxChars: CACHE_MAX_CHARS };
  const big: Bucket<V> = { map: new Map(), chars: 0, maxEntries: CACHE_BIG_ENTRIES, maxChars: Infinity };
  const size = (key: string, value: V) => key.length + (typeof value === "string" ? value.length : 0);
  return (input) => {
    const key = String(input || "");
    const hit = small.map.has(key) ? small : big.map.has(key) ? big : null;
    if (hit) {
      const value = hit.map.get(key) as V;
      hit.map.delete(key); // most recently used last
      hit.map.set(key, value);
      return value;
    }
    const value = fn(key);
    const n = size(key, value);
    if (n <= CACHE_MAX_CHARS) {
      const bucket = n > CACHE_BIG_CHARS ? big : small;
      bucket.map.set(key, value);
      bucket.chars += n;
      for (const [k, v] of bucket.map) {
        if (bucket.map.size <= bucket.maxEntries && bucket.chars <= bucket.maxChars) break;
        bucket.map.delete(k);
        bucket.chars -= size(k, v);
      }
    }
    return value;
  };
}

/** Saved rich text (HTML, or older plain Markdown) as sanitised HTML. */
export const toRichHtml = cachedByText((text) => {
  // A tag start with a ">" somewhere after it.
  if (!/<\/?[a-z]/i.test(text.slice(0, Math.max(text.lastIndexOf(">"), 0)))) return markdownToHtml(text);
  const html = sanitizeRichHtml(text);
  return html && !/<[a-z][^>]*>/i.test(html) ? `<p>${html}</p>` : html;
});

/** Plain text of rich text, with a space after each block and line break. */
export const richTextToPlain = cachedByText((text) =>
  sanitizeHtml(toRichHtml(text).replace(/<\/(?:p|h[1-4]|li|blockquote|pre)>|<br\s*\/?\s*>/gi, "$& "), {
    allowedTags: [],
    allowedAttributes: {},
    textFilter: (t) => t,
  })
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"'),
);

/** No text (other than spaces and zero-width ones), image or divider. */
export const isRichTextEmpty = cachedByText((text) => {
  const html = toRichHtml(text);
  return (
    !html
      .replace(/<[^>]*>/g, "")
      .replace(/[​ ]/g, "")
      .trim() && !/<(hr|img)\b/.test(html)
  );
});
