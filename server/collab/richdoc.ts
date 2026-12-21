// Collaborative documents without a DOM (architecture.md §7.2, security.md
// §6.6). The server never trusts HTML from a client and never runs TipTap:
//
//   derive:   Y.Doc → ProseMirror JSON (@tiptap/y-tiptap) → our serialiser
//             → sanitizeRichHtml → plain text
//   htmlToY:  stored HTML (sanitised first) → ProseMirror JSON → Y update
//
// The JSON follows the editor's schema (ui/editor/schema.ts): node and mark
// names, attributes and content rules. Anything else in a Y.Doc (a crafted
// update with unknown nodes or marks) is skipped by the serialiser, and the
// sanitiser then drops any attribute or URL outside the allow-list, so a
// hostile document derives inert HTML (SEC-17).
//
// The HTML parser mirrors ProseMirror's DOMParser for this schema: the same
// whitespace rules, implicit paragraphs, list-item wrapping and mark
// exclusion (code excludes every other mark). tests/e2e/spikes/s4y-collab.spec.ts
// checks it against TipTap's own parse for every seed value.
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { escapeHtml, isRichTextEmpty, richTextToPlain, safeImageSrc, safeUrl, sanitizeRichHtml } from "../../lib/richText.ts";

/** The Y.XmlFragment the editor binds to (Collaboration `field`). */
export const DOC_FIELD = "body";

export type PMMark = { type: string; attrs?: Record<string, unknown> };
export type PMNode = { type: string; attrs?: Record<string, unknown>; content?: PMNode[]; text?: string; marks?: PMMark[] };

/** Schema mark rank (getSchema(editorExtensions()) order): outermost first when serialised. */
const MARK_RANK = ["link", "bold", "italic", "underline", "strike", "code"];
const TEXTBLOCKS = new Set(["paragraph", "heading", "blockquote", "codeBlock"]);
const LISTS = new Set(["bulletList", "orderedList", "checklist"]);
const WS = /[ \t\r\n\u000c]+/g;

// ---------------------------------------------------------------------------
// HTML → ProseMirror JSON
// ---------------------------------------------------------------------------

type El = { tag: string; attrs: Record<string, string>; children: Tree[] };
type Tree = El | string;
const VOID = new Set(["br", "hr", "img"]);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** A tree from sanitiser output (balanced, allow-listed tags, quoted attributes). */
function parseTree(html: string): El {
  const root: El = { tag: "#root", attrs: {}, children: [] };
  const stack: El[] = [root];
  const re = /<\/([a-z0-9]+)\s*>|<([a-z0-9]+)((?:\s+[^\s=/>]+(?:\s*=\s*"[^"]*")?)*)\s*\/?>|([^<]+)|(<)/gi;
  for (const m of html.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      const tag = m[1].toLowerCase();
      const at = stack.findLastIndex((e) => e.tag === tag);
      if (at > 0) stack.length = at;
    } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const attrs: Record<string, string> = {};
      for (const a of (m[3] || "").matchAll(/([^\s=/>]+)(?:\s*=\s*"([^"]*)")?/g)) attrs[a[1].toLowerCase()] = decode(a[2] ?? "");
      const el: El = { tag, attrs, children: [] };
      top.children.push(el);
      if (!VOID.has(tag)) stack.push(el);
    } else {
      top.children.push(decode(m[4] ?? m[5]));
    }
  }
  return root;
}

type Ctx = { type: string; attrs: Record<string, unknown>; content: PMNode[]; implicit: boolean; pre: boolean };

const blockAttrs = (el: El) => {
  const out: Record<string, unknown> = {};
  if (/^(center|right)$/.test(el.attrs["data-align"] || "")) out.align = el.attrs["data-align"];
  if (/^[1-6]$/.test(el.attrs["data-indent"] || "")) out.indent = Number(el.attrs["data-indent"]);
  return out;
};

const sameMark = (a: PMMark, b: PMMark) => a.type === b.type && JSON.stringify(a.attrs ?? {}) === JSON.stringify(b.attrs ?? {});

/** Mark.addToSet for this schema: rank order; code excludes all; a mark replaces its own type. */
function addMark(set: PMMark[], mark: PMMark): PMMark[] {
  if (set.some((m) => m.type === "code")) return set;
  if (mark.type === "code") return [mark];
  const out = set.filter((m) => m.type !== mark.type);
  out.push(mark);
  return out.sort((a, b) => MARK_RANK.indexOf(a.type) - MARK_RANK.indexOf(b.type));
}

const MARK_TAGS: Record<string, string> = { strong: "bold", b: "bold", em: "italic", i: "italic", u: "underline", s: "strike", strike: "strike", del: "strike", code: "code" };

class Builder {
  private stack: Ctx[] = [{ type: "doc", attrs: {}, content: [], implicit: false, pre: false }];

  private get top(): Ctx {
    return this.stack[this.stack.length - 1];
  }

  private open(type: string, attrs: Record<string, unknown>, implicit: boolean, pre = false): Ctx {
    const ctx = { type, attrs, content: [], implicit, pre };
    this.stack.push(ctx);
    return ctx;
  }

  /** NodeContext.finish: strip trailing whitespace of a textblock, then add it to its parent. */
  private close(): void {
    const ctx = this.stack.pop()!;
    if (!ctx.pre && TEXTBLOCKS.has(ctx.type)) {
      const last = ctx.content[ctx.content.length - 1];
      const m = last?.type === "text" ? /[ \t\r\n\u000c]+$/.exec(last.text!) : null;
      if (last && m) {
        if (last.text!.length === m[0].length) ctx.content.pop();
        else last.text = last.text!.slice(0, last.text!.length - m[0].length);
      }
    }
    // A list item always starts with a paragraph (content "paragraph block*").
    if (ctx.type === "listItem" && ctx.content[0]?.type !== "paragraph") ctx.content.unshift({ type: "paragraph" });
    // ProseMirror fills required content: an empty list gets one empty item.
    if (LISTS.has(ctx.type) && ctx.content.length === 0) ctx.content.push({ type: "listItem", attrs: { done: false }, content: [{ type: "paragraph" }] });
    const node: PMNode = { type: ctx.type };
    if (Object.keys(ctx.attrs).length) node.attrs = ctx.attrs;
    if (ctx.content.length) node.content = ctx.content;
    this.top.content.push(node);
  }

  /** Closes contexts down to `depth` (exclusive). */
  private closeTo(depth: number): void {
    while (this.stack.length > depth) this.close();
  }

  /** A place for inline content: the open textblock, or an implicit paragraph (inside a list item if needed). */
  private inlinePlace(): Ctx {
    const top = this.top;
    if (TEXTBLOCKS.has(top.type)) return top;
    if (LISTS.has(top.type)) this.open("listItem", {}, true);
    return this.open("paragraph", {}, true);
  }

  /** A place for a block node: close open textblocks (they can't hold blocks); wrap as the schema needs. */
  private blockPlace(type: string): void {
    while (TEXTBLOCKS.has(this.top.type)) this.close();
    const top = this.top;
    if (type === "listItem" && !LISTS.has(top.type)) this.open("bulletList", {}, true);
    else if (type !== "listItem" && LISTS.has(top.type)) this.open("listItem", {}, true);
  }

  text(value: string, marks: PMMark[]): void {
    const top = this.top;
    const pre = top.pre;
    if (!pre && !TEXTBLOCKS.has(top.type) && !/[^ \t\r\n\u000c]/.test(value)) return;
    // ProseMirror looks at the node before in the context that is open now,
    // before it wraps the text in an implicit paragraph.
    const before = top.content[top.content.length - 1];
    const place = this.inlinePlace();
    let text = value;
    if (place.pre) text = text.replace(/\r\n?/g, "\n");
    else {
      text = text.replace(WS, " ");
      if (/^ /.test(text) && (!before || before.type === "hardBreak" || (before.type === "text" && / $/.test(before.text!)))) text = text.slice(1);
    }
    if (!text) return;
    const node: PMNode = { type: "text", text };
    const ms = place.type === "codeBlock" ? [] : marks;
    if (ms.length) node.marks = ms;
    const prev = place.content[place.content.length - 1];
    if (prev?.type === "text" && JSON.stringify(prev.marks ?? []) === JSON.stringify(node.marks ?? [])) prev.text += text;
    else place.content.push(node);
  }

  inline(node: PMNode): void {
    const place = this.inlinePlace();
    if (place.type === "codeBlock") return; // codeBlock holds text only
    place.content.push(node);
  }

  element(el: El, marks: PMMark[]): void {
    const tag = el.tag;
    const heading = /^h([1-4])$/.exec(tag);
    let type: string | null = null;
    let attrs: Record<string, unknown> = {};
    if (tag === "p") type = "paragraph";
    else if (heading) {
      type = "heading";
      attrs = { level: Number(heading[1]) };
    }
    else if (tag === "ul") type = /(^|\s)zt-check(\s|$)/.test(el.attrs.class || "") ? "checklist" : "bulletList";
    else if (tag === "ol") type = "orderedList";
    else if (tag === "li") {
      type = "listItem";
      attrs = { done: "data-done" in el.attrs };
    }
    else if (tag === "blockquote") type = "blockquote";
    else if (tag === "pre") type = "codeBlock";

    if (type) {
      this.blockPlace(type);
      const depth = this.stack.length;
      this.open(type, { ...attrs, ...blockAttrs(el) }, false, type === "codeBlock");
      // The HTML parser drops a newline right after <pre>.
      const kids = type === "codeBlock" && typeof el.children[0] === "string" ? { ...el, children: [el.children[0].replace(/^\r?\n/, ""), ...el.children.slice(1)] } : el;
      this.children(kids, TEXTBLOCKS.has(type) ? marks : []);
      this.closeTo(depth);
      return;
    }
    if (tag === "hr") {
      this.blockPlace("horizontalRule");
      this.top.content.push({ type: "horizontalRule" });
      return;
    }
    if (tag === "br") {
      if (this.top.pre) this.text("\n", marks);
      else this.inline({ type: "hardBreak" });
      return;
    }
    if (tag === "img") {
      const src = safeImageSrc(el.attrs.src);
      if (!src) return;
      const a: Record<string, unknown> = { src, alt: (el.attrs.alt || "").slice(0, 200) };
      for (const d of ["width", "height"]) if (/^\d{1,4}$/.test(el.attrs[d] || "")) a[d] = el.attrs[d];
      this.inline({ type: "image", attrs: a });
      return;
    }
    if (tag === "span" && "data-mention-uid" in el.attrs) {
      const uid = el.attrs["data-mention-uid"];
      if (!/^[\w-]{1,128}$/.test(uid)) return;
      this.inline({ type: "mention", attrs: { uid, label: textOf(el).replace(/^@/, "") } });
      return;
    }
    let next = marks;
    if (MARK_TAGS[tag]) next = addMark(marks, { type: MARK_TAGS[tag] });
    else if (tag === "a") {
      const href = safeUrl(el.attrs.href);
      if (href) next = addMark(marks, { type: "link", attrs: { href, target: "_blank", rel: "noopener noreferrer" } });
    }
    this.children(el, next);
  }

  children(el: El, marks: PMMark[]): void {
    for (const c of el.children) {
      if (typeof c === "string") this.text(c, marks);
      else this.element(c, marks);
    }
  }

  finish(): PMNode {
    this.closeTo(1);
    const doc = this.stack[0];
    return { type: "doc", content: doc.content.length ? doc.content : [{ type: "paragraph" }] };
  }
}

const textOf = (el: El): string => el.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");

/** ProseMirror JSON for stored rich HTML (sanitised first; never trusted as is). */
export function htmlToDocJSON(html: string): PMNode {
  const b = new Builder();
  b.children(parseTree(sanitizeRichHtml(html)), []);
  return b.finish();
}

// ---------------------------------------------------------------------------
// ProseMirror JSON ↔ Y.XmlFragment (y-prosemirror's mapping, without a schema)
// ---------------------------------------------------------------------------

function toYType(node: PMNode): Y.XmlElement {
  const el = new Y.XmlElement(node.type);
  for (const [k, v] of Object.entries(node.attrs ?? {})) if (v !== null && v !== undefined) el.setAttribute(k, v as string);
  el.insert(0, toYChildren(node.content ?? []));
  return el;
}

function toYChildren(nodes: PMNode[]): (Y.XmlElement | Y.XmlText)[] {
  const out: (Y.XmlElement | Y.XmlText)[] = [];
  let run: PMNode[] = [];
  const flush = () => {
    if (!run.length) return;
    const t = new Y.XmlText();
    t.applyDelta(run.map((n) => ({ insert: n.text ?? "", attributes: Object.fromEntries((n.marks ?? []).map((m) => [m.type, m.attrs ?? {}])) })));
    out.push(t);
    run = [];
  };
  for (const n of nodes) {
    if (n.type === "text") run.push(n);
    else {
      flush();
      out.push(toYType(n));
    }
  }
  flush();
  return out;
}

/** Inserts `html` (sanitised) as blocks at `index` of the body. */
function insertHtml(doc: Y.Doc, index: number, html: string): void {
  const json = htmlToDocJSON(html);
  doc.getXmlFragment(DOC_FIELD).insert(index, toYChildren(json.content ?? []).filter((n): n is Y.XmlElement => n instanceof Y.XmlElement));
}

/**
 * The stored document `state` with its body replaced by `html`, or `html`
 * added at the end. An ordinary Yjs edit on top of `state`, so it merges with
 * whatever else is typed at the same time. Returns the whole new state.
 */
export function editState(state: Uint8Array, html: string, mode: "replace" | "append"): Uint8Array {
  const doc = new Y.Doc({ gc: true });
  try {
    Y.applyUpdate(doc, state);
    const body = doc.getXmlFragment(DOC_FIELD);
    doc.transact(() => {
      if (mode === "replace" && body.length) body.delete(0, body.length);
      insertHtml(doc, body.length, html);
    });
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * A Y update holding `html` as the document body. Built with client id 0,
 * so two processes converting the same HTML make the same update and Yjs
 * merges them as one (no duplicated text when both store at once).
 */
export function htmlToYUpdate(html: string): Uint8Array {
  const doc = new Y.Doc({ gc: true });
  doc.clientID = 0;
  insertHtml(doc, 0, html);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

// ---------------------------------------------------------------------------
// ProseMirror JSON → HTML (the editor's renderHTML for each node and mark)
// ---------------------------------------------------------------------------

const attrString = (attrs: Record<string, string | undefined>) =>
  Object.entries(attrs)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ` ${k}="${escapeHtml(v)}"`)
    .join("");

const blockAttrHtml = (a: Record<string, unknown> | undefined) => ({
  "data-align": /^(center|right)$/.test(String(a?.align ?? "")) ? String(a!.align) : undefined,
  "data-indent": /^[1-6]$/.test(String(a?.indent ?? "")) ? String(a!.indent) : undefined,
});

function markOpen(m: PMMark): string {
  switch (m.type) {
    case "link": {
      const href = safeUrl(m.attrs?.href);
      return href ? `<a${attrString({ href, target: "_blank", rel: "noopener noreferrer" })}>` : "";
    }
    case "bold":
      return "<strong>";
    case "italic":
      return "<em>";
    case "underline":
      return "<u>";
    case "strike":
      return "<s>";
    case "code":
      return "<code>";
    default:
      return "";
  }
}
const markClose = (m: PMMark) => {
  const open = markOpen(m);
  return open ? `</${/^<([a-z]+)/.exec(open)![1]}>` : "";
};

const knownMarks = (marks: PMMark[] | undefined) =>
  (marks ?? []).filter((m) => MARK_RANK.includes(m.type)).sort((a, b) => MARK_RANK.indexOf(a.type) - MARK_RANK.indexOf(b.type));

/** Inline content with marks kept open across neighbours, as DOMSerializer does. */
function inlineHtml(nodes: PMNode[] | undefined, unknown: Set<string>): string {
  let out = "";
  let active: PMMark[] = [];
  for (const n of nodes ?? []) {
    const marks = n.type === "text" ? knownMarks(n.marks) : [];
    let keep = 0;
    while (keep < active.length && keep < marks.length && sameMark(active[keep], marks[keep])) keep++;
    for (let i = active.length - 1; i >= keep; i--) out += markClose(active[i]);
    for (let i = keep; i < marks.length; i++) out += markOpen(marks[i]);
    active = marks;
    out += nodeHtml(n, unknown);
  }
  for (let i = active.length - 1; i >= 0; i--) out += markClose(active[i]);
  return out;
}

function nodeHtml(n: PMNode, unknown: Set<string>): string {
  const a = n.attrs;
  const kids = () => (n.content ?? []).map((c) => nodeHtml(c, unknown)).join("");
  switch (n.type) {
    case "doc":
      return kids();
    case "text":
      return escapeHtml(n.text ?? "");
    case "paragraph":
      return `<p${attrString(blockAttrHtml(a))}>${inlineHtml(n.content, unknown)}</p>`;
    case "heading": {
      const level = /^[1-4]$/.test(String(a?.level ?? "")) ? Number(a!.level) : 1;
      return `<h${level}${attrString(blockAttrHtml(a))}>${inlineHtml(n.content, unknown)}</h${level}>`;
    }
    case "blockquote":
      return `<blockquote${attrString(blockAttrHtml(a))}>${inlineHtml(n.content, unknown)}</blockquote>`;
    case "codeBlock":
      return `<pre${attrString(blockAttrHtml(a))}>${(n.content ?? []).map((c) => (c.type === "text" ? escapeHtml(c.text ?? "") : "")).join("")}</pre>`;
    case "bulletList":
      return `<ul${attrString(blockAttrHtml(a))}>${kids()}</ul>`;
    case "orderedList":
      return `<ol${attrString(blockAttrHtml(a))}>${kids()}</ol>`;
    case "checklist":
      return `<ul${attrString({ class: "zt-check", ...blockAttrHtml(a) })}>${kids()}</ul>`;
    case "listItem":
      return `<li${attrString({ "data-done": a?.done === true || a?.done === "true" ? "1" : undefined, ...blockAttrHtml(a) })}>${kids()}</li>`;
    case "horizontalRule":
      return "<hr>";
    case "hardBreak":
      return "<br>";
    case "image": {
      const src = safeImageSrc(a?.src);
      if (!src) return "";
      const dim = (v: unknown) => (/^\d{1,4}$/.test(String(v ?? "")) ? String(v) : undefined);
      return `<img${attrString({ src, alt: String(a?.alt ?? "").slice(0, 200), width: dim(a?.width), height: dim(a?.height) })}>`;
    }
    case "mention": {
      const uid = String(a?.uid ?? "");
      if (!/^[\w-]{1,128}$/.test(uid)) return "";
      return `<span${attrString({ "data-mention-uid": uid, contenteditable: "false", class: "zt-mention" })}>@${escapeHtml(String(a?.label ?? ""))}</span>`;
    }
    default:
      // A node the schema doesn't have: dropped with its content (logged by the caller).
      unknown.add(n.type.slice(0, 40));
      return "";
  }
}

export type Derived = { html: string; text: string; unknown: string[] };

/** Sanitised HTML and plain text for a document's body (security.md §6.6). Never throws on odd content. */
export function deriveFromYDoc(doc: Y.Doc): Derived {
  const unknown = new Set<string>();
  let raw = "";
  try {
    raw = nodeHtml(yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(DOC_FIELD)) as PMNode, unknown);
  } catch {
    unknown.add("#unreadable");
  }
  const html = sanitizeRichHtml(raw);
  // An empty document is stored as "", as the prototype stores an empty body.
  if (isRichTextEmpty(html)) return { html: "", text: "", unknown: [...unknown] };
  return { html, text: richTextToPlain(html), unknown: [...unknown] };
}

/** deriveFromYDoc for a stored state. */
export function deriveFromUpdate(update: Uint8Array): Derived {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    return deriveFromYDoc(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Removes every image whose source isn't one of our files (`/api/files/<id>`,
 * safeImageSrc) from the live document, in one transaction with `origin`,
 * so the removal reaches every client too. "Never `data:` in a Y.Doc"
 * (security.md F19, R7): editors only insert uploaded images, so this only
 * fires for a crafted update. Returns how many were removed.
 */
export function dropUnsafeImages(doc: Y.Doc, origin: unknown): number {
  const bad: Y.XmlElement[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "image" && !safeImageSrc(child.getAttribute("src") ?? "")) bad.push(child);
      else walk(child);
    }
  };
  walk(doc.getXmlFragment(DOC_FIELD));
  if (!bad.length) return 0;
  doc.transact(() => {
    for (const el of bad) {
      const parent = el.parent as Y.XmlFragment | Y.XmlElement | null;
      if (!parent) continue;
      const i = parent.toArray().indexOf(el);
      if (i >= 0) parent.delete(i, 1);
    }
  }, origin);
  return bad.length;
}
