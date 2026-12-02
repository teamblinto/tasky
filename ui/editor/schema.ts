// The editor's document schema (architecture.md §7.1; spike S4): StarterKit
// for paragraphs, headings 1–4, lists, marks, rules, breaks and links, plus
// small nodes that emit the prototype's markup exactly (richText.js
// sanitiser allow-list): a one-block `<blockquote>`, `<pre>` code blocks,
// `ul.zt-check > li[data-done]` checklists, `data-align` / `data-indent` on
// blocks, `span.zt-mention` chips and inline images. Anything else is
// dropped when parsed. Shared by the editor and the S4 round-trip page.
import { Extension, Mark, mergeAttributes, Node, type Extensions } from "@tiptap/react";
import Image from "@tiptap/extension-image";
import Mention from "@tiptap/extension-mention";
import StarterKit from "@tiptap/starter-kit";
import { safeImageSrc, safeUrl } from "@/lib/richText";

/** `<blockquote>text</blockquote>`: one inline block, as the prototype's formatBlock makes it. */
const Quote = Node.create({
  name: "blockquote",
  group: "block",
  content: "inline*",
  defining: true,
  parseHTML: () => [{ tag: "blockquote" }],
  renderHTML: ({ HTMLAttributes }) => ["blockquote", HTMLAttributes, 0],
});

/** `<pre>` holding plain text (no `<code>` inside, as the prototype stores it). */
const CodeBlock = Node.create({
  name: "codeBlock",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseHTML: () => [{ tag: "pre", preserveWhitespace: "full" }],
  renderHTML: ({ HTMLAttributes }) => ["pre", HTMLAttributes, 0],
});

/** `ul.zt-check`: a list whose items carry `data-done` when ticked. */
const Checklist = Node.create({
  name: "checklist",
  group: "block list",
  content: "listItem+",
  parseHTML: () => [{ tag: "ul.zt-check", priority: 60 }],
  renderHTML: ({ HTMLAttributes }) => ["ul", mergeAttributes({ class: "zt-check" }, HTMLAttributes), 0],
});

// StarterKit's strike and code marks bring shortcuts the prototype doesn't
// have (Mod+Shift+S, Mod+E); these have none.
const Strike = Mark.create({
  name: "strike",
  parseHTML: () => [{ tag: "s" }, { tag: "strike" }, { tag: "del" }],
  renderHTML: () => ["s", 0],
});
const Code = Mark.create({
  name: "code",
  excludes: "_",
  code: true,
  parseHTML: () => [{ tag: "code" }],
  renderHTML: () => ["code", 0],
});

const BLOCKS = ["paragraph", "heading", "bulletList", "orderedList", "checklist", "listItem", "blockquote", "codeBlock"];

/** `data-align` (center|right) and `data-indent` (1–6) on blocks; never `style`. */
const BlockAttrs = Extension.create({
  name: "blockAttrs",
  addGlobalAttributes: () => [
    {
      types: BLOCKS,
      attributes: {
        align: {
          default: null,
          parseHTML: (el) => (/^(center|right)$/.test(el.getAttribute("data-align") || "") ? el.getAttribute("data-align") : null),
          renderHTML: (a) => (a.align ? { "data-align": a.align } : {}),
        },
        indent: {
          default: null,
          parseHTML: (el) => (/^[1-6]$/.test(el.getAttribute("data-indent") || "") ? Number(el.getAttribute("data-indent")) : null),
          renderHTML: (a) => (a.indent ? { "data-indent": String(a.indent) } : {}),
        },
      },
    },
    {
      types: ["listItem"],
      attributes: {
        done: {
          default: false,
          parseHTML: (el) => el.hasAttribute("data-done"),
          renderHTML: (a) => (a.done ? { "data-done": "1" } : {}),
        },
      },
    },
  ],
});

/** `span.zt-mention[data-mention-uid]`: rendered anywhere, offered only in comment editors (R6). */
const MentionChip = Mention.extend({
  addAttributes: () => ({ uid: { default: "" }, label: { default: "" } }),
  parseHTML: () => [
    {
      tag: "span[data-mention-uid]",
      getAttrs: (el) => {
        const uid = (el as HTMLElement).getAttribute("data-mention-uid") || "";
        return /^[\w-]{1,128}$/.test(uid) ? { uid, label: ((el as HTMLElement).textContent || "").replace(/^@/, "") } : false;
      },
    },
  ],
  renderHTML: ({ node }) => ["span", { "data-mention-uid": node.attrs.uid, contenteditable: "false", class: "zt-mention" }, `@${node.attrs.label}`],
  renderText: ({ node }) => `@${node.attrs.label}`,
  // The popup is the editor's own (Editor.tsx), not the suggestion plugin.
  addProseMirrorPlugins: () => [],
  addKeyboardShortcuts: () => ({}),
});

/** Inline images; only the sanitiser's sources (data png/jpeg/gif/webp, https). */
const InlineImage = Image.extend({
  inline: true,
  group: "inline",
  addAttributes: () => ({ src: { default: null }, alt: { default: "" }, width: { default: null }, height: { default: null } }),
  parseHTML: () => [
    {
      tag: "img[src]",
      getAttrs: (el) => {
        const e = el as HTMLElement;
        const src = safeImageSrc(e.getAttribute("src"));
        if (!src) return false;
        const dim = (n: string) => (/^\d{1,4}$/.test(e.getAttribute(n) || "") ? e.getAttribute(n) : null);
        return { src, alt: (e.getAttribute("alt") || "").slice(0, 200), width: dim("width"), height: dim("height") };
      },
    },
  ],
  renderHTML: ({ node }) => {
    const out: Record<string, string> = { src: safeImageSrc(node.attrs.src), alt: node.attrs.alt || "" };
    if (node.attrs.width) out.width = node.attrs.width;
    if (node.attrs.height) out.height = node.attrs.height;
    return ["img", out];
  },
}).configure({ inline: true, allowBase64: true });

export function editorExtensions({ collab = false }: { collab?: boolean } = {}): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4] },
      // Collab mode: Collaboration's Y.UndoManager undoes only your own changes (§7.6).
      ...(collab ? { undoRedo: false as const } : {}),
      blockquote: false,
      codeBlock: false,
      strike: false,
      code: false,
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: false,
        linkOnPaste: false,
        // Our own allow-list (http, https, mailto), also when rendering (security.md §6.6).
        isAllowedUri: (url) => !!safeUrl(url),
        HTMLAttributes: { target: "_blank", rel: "noopener noreferrer", class: null },
      },
    }),
    Quote,
    CodeBlock,
    Checklist,
    Strike,
    Code,
    BlockAttrs,
    MentionChip,
    InlineImage,
  ];
}
