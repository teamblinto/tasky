// The editors' document-level behaviour (prototype lib/richTextBehavior.js,
// "RTB"), on TipTap commands: the formatting toolbar `.zt-fbar` over a
// selection or pinned to a "+" button, the link popup, the slash menu
// `.zt-slash`, the link card `.zt-lcard`, checklist ticks, and the editor
// keys. Markup, classes, SVGs, copy, data-* and ARIA are RTB's
// (RTB:612-632, 835-897, 905-1140, 1526-1709, 2577-2830, 3083-3110,
// 3211-3258). Installed once while any editor is mounted.
import { getMarkRange, type Editor } from "@tiptap/react";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from "@tiptap/y-tiptap";
import type * as Y from "yjs";
import { fileUrl, INLINE_TYPES } from "@/lib/files";
import { escapeHtml, safeUrl } from "@/lib/richText";
import { BLOCK_MARKERS, linkFromInput, shortcutLabel, slashFilter, SLASH_ITEMS } from "@/lib/richTextEditing";
import { readInlineImage } from "./inlineImage";
import { popoverPosition } from "./position";

// ---------------------------------------------------------------------------
// Registry: the editor behind an element with data-rte.
// ---------------------------------------------------------------------------

const editors = new WeakMap<Element, Editor>();
export const registerEditor = (dom: Element, ed: Editor) => void editors.set(dom, ed);

function rteOf(node: Node | null): HTMLElement | null {
  const el = node && (node.nodeType === 1 ? (node as Element) : node.parentElement);
  return (el?.closest?.("[data-rte]") as HTMLElement | null) ?? null;
}
const editorOf = (node: Node | null) => {
  const el = rteOf(node);
  return el ? (editors.get(el) ?? null) : null;
};

// ---------------------------------------------------------------------------
// Markup (RTB:612-632, 835-897)
// ---------------------------------------------------------------------------

const SE = {
  text: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 6h14M12 6v13"/></svg>',
  h: (n: number) => `<span style="font-size:13px;font-weight:700;letter-spacing:-0.02em">H<span style="font-size:10px">${n}</span></span>`,
  chev: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  tick: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>',
  al: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 10h10M4 14h16M4 18h10"/></svg>',
  ac: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M7 10h10M4 14h16M7 18h10"/></svg>',
  ar: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M10 10h10M4 14h16M10 18h10"/></svg>',
  ind: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 6h10M10 12h10M10 18h10M4 9l3 3-3 3"/></svg>',
  out: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 6h10M10 12h10M10 18h10M7 9l-3 3 3 3"/></svg>',
};
const T = {
  b: '<b style="font-weight:700">B</b>',
  i: '<i style="font-family:Georgia,serif;font-style:italic">I</i>',
  u: '<span style="text-decoration:underline">U</span>',
  s: '<span style="text-decoration:line-through">S</span>',
  code: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 7-5 5 5 5"/><path d="m16 7 5 5-5 5"/></svg>',
  ul: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/></svg>',
  ol: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 5h1v4M4 9h2" stroke-width="1.6"/><path d="M4 14.5c.5-.6 2-.6 2 .5 0 1-2 1.5-2 3h2" stroke-width="1.6"/></svg>',
  check:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="7" height="7" rx="1.5"/><path d="m4.8 7.6 1.4 1.4 2.4-2.6"/><path d="M14 7.5h7M14 16.5h7"/><rect x="3" y="13" width="7" height="7" rx="1.5"/></svg>',
  quote:
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M7 7h4v4c0 3-1.5 5-4 6l-.7-1.2C8 14.9 8.6 13.5 8.7 12H7Zm8 0h4v4c0 3-1.5 5-4 6l-.7-1.2c1.7-.9 2.3-2.3 2.4-3.8H15Z"/></svg>',
  pre: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m9 10-2 2 2 2M15 10l2 2-2 2"/></svg>',
  link: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>',
  hr: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 12h18"/><path d="M7 6h10M7 18h10" opacity=".45"/></svg>',
  img: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/></svg>',
};
type Item = [string, string, string, string] | "|";
const MENUS: Record<string, { head: string; items: Item[] }> = {
  block: {
    head: "Turn into",
    items: [
      ["P", "Text", SE.text, "Ctrl+Alt+0"],
      ["H1", "Heading 1", SE.h(1), "Ctrl+Alt+1"],
      ["H2", "Heading 2", SE.h(2), "Ctrl+Alt+2"],
      ["H3", "Heading 3", SE.h(3), "Ctrl+Alt+3"],
      ["H4", "Heading 4", SE.h(4), "Ctrl+Alt+4"],
      "|",
      ["PRE", "Code block", T.pre, "Ctrl+Alt+C"],
      ["BLOCKQUOTE", "Quote", T.quote, "Ctrl+Shift+."],
    ],
  },
  list: {
    head: "",
    items: [
      ["UL", "Bulleted list", T.ul, "Ctrl+Shift+8"],
      ["OL", "Numbered list", T.ol, "Ctrl+Shift+7"],
      ["checklist", "Checklist", T.check, "Ctrl+Shift+9"],
    ],
  },
  align: {
    head: "",
    items: [
      ["al:left", "Align left", SE.al, "Ctrl+Shift+L"],
      ["al:center", "Align center", SE.ac, "Ctrl+Shift+E"],
      ["al:right", "Align right", SE.ar, "Ctrl+Shift+R"],
      "|",
      ["in:1", "Increase indent", SE.ind, "Tab"],
      ["in:-1", "Decrease indent", SE.out, "Shift+Tab"],
    ],
  },
};
const SLASH_ICONS: Record<string, string> = {
  P: SE.text, H1: SE.h(1), H2: SE.h(2), H3: SE.h(3), UL: T.ul, OL: T.ol, checklist: T.check, BLOCKQUOTE: T.quote, PRE: T.pre, hr: T.hr, image: T.img, link: T.link,
};
const isMac = () => /Mac/.test(navigator.platform);
const label = (s: string) => shortcutLabel(s, isMac());

// ---------------------------------------------------------------------------
// Commands (RTB m, z, q, Ve on the editor's schema)
// ---------------------------------------------------------------------------

const LISTS: Record<string, string> = { bulletList: "UL", orderedList: "OL", checklist: "checklist" };

/** What the toolbar shows as on (RTB de, RTB:1473-1512). */
function blockState(ed: Editor) {
  const { $from } = ed.state.selection;
  const parent = $from.parent;
  let list = "";
  let listNode: PMNode | null = null;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (LISTS[n.type.name]) {
      list = LISTS[n.type.name];
      listNode = n;
      break;
    }
  }
  const block = list
    ? "P"
    : parent.type.name === "heading"
      ? `H${parent.attrs.level}`
      : parent.type.name === "codeBlock"
        ? "PRE"
        : parent.type.name === "blockquote"
          ? "BLOCKQUOTE"
          : "P";
  const align = ((listNode ?? parent).attrs.align as string | null) || "left";
  const on: Record<string, boolean> = {
    [block]: true,
    bold: ed.isActive("bold"),
    italic: ed.isActive("italic"),
    underline: ed.isActive("underline"),
    strikeThrough: ed.isActive("strike"),
    code: ed.isActive("code"),
    link: ed.isActive("link"),
    [`al:${align}`]: true,
  };
  if (list) on[list] = true;
  return { on, block, list, align };
}

/** Turns the selected blocks into `type` ("P", "H1"…"H4", "PRE", "BLOCKQUOTE", "UL", "OL", "checklist"); the same type again goes back to text (RTB m). */
export function setBlock(ed: Editor, type: string) {
  const c = ed.chain().focus();
  if (type === "P") c.clearNodes().run();
  else if (/^H[1-4]$/.test(type)) c.toggleHeading({ level: Number(type[1]) as 1 | 2 | 3 | 4 }).run();
  else if (type === "PRE") c.toggleNode("codeBlock", "paragraph").run();
  else if (type === "BLOCKQUOTE") c.toggleNode("blockquote", "paragraph").run();
  else c.toggleList({ UL: "bulletList", OL: "orderedList", checklist: "checklist" }[type]!, "listItem").run();
}

/** The blocks the selection covers; a list item's text stands for its list when `lists`. */
function selectedBlocks(ed: Editor, lists: boolean): { pos: number; node: PMNode }[] {
  const { from, to } = ed.state.selection;
  const out = new Map<number, PMNode>();
  ed.state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const $p = ed.state.doc.resolve(pos + 1);
    const inItem = $p.depth >= 3 && $p.node($p.depth - 1).type.name === "listItem";
    if (inItem && lists) out.set($p.before($p.depth - 2), $p.node($p.depth - 2));
    else if (!inItem) out.set(pos, node);
    return false;
  });
  return [...out].map(([pos, node]) => ({ pos, node }));
}

function setAttrs(ed: Editor, targets: { pos: number; node: PMNode }[], attrs: (n: PMNode) => Record<string, unknown>) {
  const tr = ed.state.tr;
  for (const t of targets) tr.setNodeMarkup(t.pos, undefined, { ...t.node.attrs, ...attrs(t.node) });
  if (tr.docChanged) ed.view.dispatch(tr);
}

/** Alignment (RTB z): on blocks, a list item's on its list. */
export function setAlign(ed: Editor, align: string) {
  setAttrs(ed, selectedBlocks(ed, true), () => ({ align: align === "left" ? null : align }));
}

const inListItem = (ed: Editor) => {
  const { $from } = ed.state.selection;
  return $from.depth >= 2 && $from.node($from.depth - 1).type.name === "listItem";
};

/** Indent (RTB q): a list item nests or un-nests; other blocks get data-indent 0–6. */
export function indent(ed: Editor, dir: 1 | -1) {
  if (inListItem(ed)) {
    if (dir > 0) ed.chain().focus().sinkListItem("listItem").run();
    else ed.chain().focus().liftListItem("listItem").run();
    return;
  }
  setAttrs(ed, selectedBlocks(ed, false), (n) => ({ indent: Math.max(0, Math.min(6, ((n.attrs.indent as number) || 0) + dir)) || null }));
}

/** Tab indents only in a list item or an already-indented line (RTB:2058-2071). */
function tabIndents(ed: Editor, shift: boolean) {
  if (ed.state.selection.$from.parent.type.name === "codeBlock") return false;
  if (inListItem(ed)) return true;
  return selectedBlocks(ed, false).some((b) => {
    const v = (b.node.attrs.indent as number) || 0;
    return v > 0 && (shift || v < 6);
  });
}

/** A divider after the top-level block at the caret, then a new line below it (RTB Ve). */
export function insertDivider(ed: Editor) {
  const { state } = ed;
  const { schema } = state;
  const $to = state.selection.$to;
  const start = $to.depth ? $to.before(1) : state.doc.content.size;
  const end = $to.depth ? $to.after(1) : start;
  const top = $to.depth ? state.doc.nodeAt(start) : null;
  const replace = !!top && top.type.name === "paragraph" && !top.textContent.trim() && !top.childCount;
  const nodes = [schema.nodes.horizontalRule.create(), schema.nodes.paragraph.create()];
  const tr = replace ? state.tr.replaceWith(start, end, nodes) : state.tr.insert(end, nodes);
  tr.setSelection(TextSelection.create(tr.doc, (replace ? start : end) + 2)).scrollIntoView();
  ed.view.dispatch(tr);
  ed.view.focus();
}

/** The caret's line (between Shift+Enter breaks), selected; false when empty or not a caret (RTB Ln). */
function selectLine(ed: Editor): boolean {
  const { selection } = ed.state;
  if (!selection.empty) return false;
  const $p = selection.$from;
  const parent = $p.parent;
  let from = 0;
  let to = parent.content.size;
  parent.forEach((child, offset) => {
    if (child.type.name !== "hardBreak") return;
    if (offset < $p.parentOffset) from = offset + 1;
    else if (offset < to) to = offset;
  });
  if (!parent.textBetween(from, to, " ", " ").replace(/​/g, "").trim()) return false;
  ed.commands.setTextSelection({ from: $p.start() + from, to: $p.start() + to });
  return true;
}

const MARKS: Record<string, string> = { bold: "bold", italic: "italic", underline: "underline", strikeThrough: "strike", code: "code" };

/** The link mark's range around `pos`, or null. */
function linkRange(ed: Editor, pos: number) {
  const range = getMarkRange(ed.state.doc.resolve(pos), ed.schema.marks.link);
  return range && range.to > range.from ? range : null;
}
/** The link holding the selection (both ends), else null (RTB linkAt). */
function linkAtSelection(ed: Editor) {
  const { from, to, empty } = ed.state.selection;
  const r = linkRange(ed, from) ?? (empty ? null : linkRange(ed, from + 1));
  return r && (empty || to <= r.to) ? r : null;
}

/** Where an editor's images go: the uploaded file's id, or null when it was refused (R7). */
export type ImageUpload = (body: Blob, name: string) => Promise<string | null>;
const uploads = new WeakMap<Editor, () => ImageUpload | undefined>();
/** The editor's upload; an editor without one takes no images. */
export const registerImageUpload = (ed: Editor, get: () => ImageUpload | undefined) => void uploads.set(ed, get);

/**
 * Image files pasted, dropped or picked (RTB Im): each is scaled
 * (readInlineImage), uploaded, then inserted as /api/files/<id> at `at`
 * (mapped through edits made meanwhile) or else at the caret. No data URL
 * ever enters the document.
 */
function insertImages(ed: Editor, files: ArrayLike<File> | null | undefined, at?: number): boolean {
  const images = [...Array.from(files ?? [])].filter((f) => INLINE_TYPES.has(f.type));
  if (!images.length) return false;
  const upload = uploads.get(ed)?.();
  if (!upload) return true;
  const place = trackPosition(ed, at);
  void (async () => {
    for (const file of images) {
      const blob = await readInlineImage(file);
      const id = blob && !ed.isDestroyed ? await upload(blob, file.name || "image") : null;
      if (!id || ed.isDestroyed) continue;
      const alt = /^image\.\w+$/i.test(file.name || "") ? "" : String(file.name || "").replace(/\.\w+$/, "").slice(0, 200);
      const content = { type: "image", attrs: { src: fileUrl(id), alt } };
      const pos = place.get();
      if (pos !== undefined) {
        const at2 = Math.min(pos, ed.state.doc.content.size);
        ed.chain().focus().insertContentAt(at2, content).run();
        place.set(Math.min(at2 + 1, ed.state.doc.content.size));
      } else ed.chain().focus().insertContent(content).run();
    }
  })().finally(() => place.release());
  return true;
}

/**
 * A document position kept valid while an upload runs. Local mode maps it
 * through each transaction. Collab mode keeps a Y relative position instead:
 * a remote change replaces the ProseMirror document, which a mapping can't
 * follow, while the relative position stays attached to the same character.
 */
function trackPosition(ed: Editor, at: number | undefined): { get: () => number | undefined; set: (p: number) => void; release: () => void } {
  const ys = () => ySyncPluginKey.getState(ed.state) as { doc: Y.Doc; type: Y.XmlFragment; binding?: { mapping: Map<unknown, unknown> } } | undefined;
  const sync = ys();
  if (sync?.binding) {
    let rel = at === undefined ? null : absolutePositionToRelativePosition(at, sync.type, sync.binding.mapping as never);
    return {
      get: () => {
        const s = ys();
        if (!rel || !s?.binding) return undefined;
        return relativePositionToAbsolutePosition(s.doc, s.type, rel, s.binding.mapping as never) ?? undefined;
      },
      set: (p) => {
        const s = ys();
        rel = s?.binding ? absolutePositionToRelativePosition(p, s.type, s.binding.mapping as never) : null;
      },
      release: () => undefined,
    };
  }
  let pos = at;
  const track = ({ transaction }: { transaction: { mapping: { map: (p: number) => number } } }) => {
    if (pos !== undefined) pos = transaction.mapping.map(pos);
  };
  ed.on("transaction", track);
  return { get: () => pos, set: (p) => void (pos = p), release: () => void ed.off("transaction", track) };
}

function pickImages(ed: Editor) {
  const at = ed.state.selection.to;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/png,image/jpeg,image/gif,image/webp";
  input.multiple = true;
  input.addEventListener("change", () => insertImages(ed, input.files, at));
  input.click();
}

// ---------------------------------------------------------------------------
// The toolbar (RTB he, Ie, Oe, Xe, $e, Bt, Wo)
// ---------------------------------------------------------------------------

let bar: HTMLDivElement | null = null; // k
let openDd: string | null = null; // P
let pinned: HTMLElement | null = null; // W
let pinnedBg = ""; // Wb
let linkMode = false; // F
let linkEditing: { from: number; to: number } | null = null;
let ed: Editor | null = null; // y
/** The selection whose toolbar Escape hid. */
let dismissed: { ed: Editor; from: number; to: number } | null = null;
const touched = new WeakSet<Editor>();

function focusIn(sel: string): boolean {
  const el = bar?.querySelector<HTMLElement>(sel);
  el?.focus({ preventScroll: true });
  return !!el;
}

/** Pinned mode: focus back in the editor at its last caret, or at the end (RTB Hs). */
function refocus() {
  if (!ed) return;
  if (touched.has(ed)) ed.commands.focus();
  else ed.commands.focus("end");
}

/** Closes after a command, leaving focus in the editor (RTB Wc). */
function doneCmd() {
  const e = ed;
  hideBar();
  if (e && !e.isDestroyed) e.view.focus();
}

function hideBar() {
  openDd = null;
  if (bar) {
    bar.classList.remove("on");
    bar.style.display = "none";
  }
  linkMode = false;
  linkEditing = null;
  ed = null;
  if (pinned) {
    pinned.setAttribute("aria-expanded", "false");
    pinned.style.background = pinnedBg;
    pinned = null;
  }
}

function makeBar() {
  bar = document.createElement("div");
  bar.className = "zt-fbar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Text formatting");
  document.body.appendChild(bar);
  bar.addEventListener("mousedown", (e) => {
    if (!(e.target as Element).closest("input")) e.preventDefault();
  });
  // Keyboard while pinned (RTB:922-985).
  bar.addEventListener("keydown", (e) => {
    if (!pinned || !bar) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (openDd) {
        const dd = openDd;
        openDd = null;
        render();
        place();
        focusIn(`[data-dd="${dd}"]`);
        return;
      }
      const btn = pinned;
      hideBar();
      btn.focus();
      return;
    }
    const target = e.target as HTMLElement;
    const menu = /^(Tab|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End)$/.test(e.key) ? target.closest(".zt-fmenu") : null;
    const list =
      e.key === "Tab"
        ? bar.querySelectorAll<HTMLElement>("button, input")
        : menu && /^(ArrowUp|ArrowDown|Home|End)$/.test(e.key)
          ? menu.querySelectorAll<HTMLElement>(".zt-fmi")
          : !menu && /^(ArrowLeft|ArrowRight|Home|End)$/.test(e.key) && !target.closest("input")
            ? bar.querySelectorAll<HTMLElement>(":scope > button, :scope > .zt-fdw > button")
            : null;
    if (list && list.length) {
      e.preventDefault();
      e.stopPropagation();
      const i = Array.prototype.indexOf.call(list, target);
      let next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : (i + (e.shiftKey || e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) + list.length) % list.length;
      if (i < 0 && !/^(Home|End)$/.test(e.key)) next = 0;
      list[next].focus();
    }
  });
  bar.addEventListener("click", (e) => {
    const target = e.target as Element;
    const dd = target.closest("button[data-dd]");
    if (dd && ed) {
      const name = dd.getAttribute("data-dd")!;
      openDd = openDd === name ? null : name;
      render();
      place();
      if (pinned && !(openDd && (focusIn(".zt-fmenu .zt-fmi.on") || focusIn(".zt-fmenu .zt-fmi")))) focusIn(`[data-dd="${name}"]`);
      return;
    }
    const btn = target.closest("button[data-cmd]");
    if (btn && ed) command(btn.getAttribute("data-cmd")!);
  });
}

function command(cmd: string) {
  const e = ed!;
  if (cmd === "image") {
    if (pinned) refocus();
    hideBar();
    pickImages(e);
    return;
  }
  const fromPlus = !!pinned && !/^(link|linkBack)$/.test(cmd);
  let lineSelected = false;
  if (fromPlus) {
    refocus();
    // From the "+" button with just a caret, text styles apply to the whole line.
    if (MARKS[cmd]) lineSelected = selectLine(e);
  }
  openDd = null;
  const after = () => {
    if (lineSelected) e.commands.setTextSelection(e.state.selection.to);
    if (fromPlus) return doneCmd();
    render();
    place();
  };
  if (cmd.startsWith("al:")) return setAlign(e, cmd.slice(3)), after();
  if (cmd.startsWith("in:")) return indent(e, Number(cmd.slice(3)) as 1 | -1), after();
  if (cmd === "link") {
    const r = linkAtSelection(e);
    if (r) e.commands.setTextSelection(r);
    return openLink(r);
  }
  if (cmd === "linkOk") return applyLink();
  if (cmd === "unlink") {
    const r = linkEditing ?? linkAtSelection(e);
    if (r) e.chain().focus().setTextSelection(r).unsetLink().setTextSelection(r.to).run();
    linkMode = false;
    if (linkEditing || pinned) return doneCmd();
    render();
    place();
    return;
  }
  if (cmd === "linkBack") {
    if (linkEditing) return closeLinkEdit();
    linkMode = false;
    render();
    place();
    if (pinned) focusIn('[data-cmd="link"]');
    return;
  }
  if (cmd === "hr") {
    insertDivider(e);
    return doneCmd();
  }
  if (MARKS[cmd]) e.chain().focus().toggleMark(MARKS[cmd]).run();
  else setBlock(e, cmd);
  after();
}

/** Link popup; `range` set: editing that link's text and address (RTB Oe). */
function openLink(range: { from: number; to: number } | null, editing = false) {
  linkMode = true;
  linkEditing = editing ? range : null;
  render();
  place();
}

function closeLinkEdit() {
  const e = ed;
  const r = linkEditing;
  hideBar();
  if (!e || e.isDestroyed) return;
  e.chain().focus().setTextSelection(r ? r.to : e.state.doc.content.size).run();
}

/** Apply (RTB Xe). */
function applyLink() {
  const e = ed!;
  const input = bar!.querySelector<HTMLInputElement>('input[type="url"]')!;
  const res = linkFromInput(input.value);
  if (!res) {
    if (linkEditing) return closeLinkEdit();
    return pinned ? doneCmd() : hideBar();
  }
  if ("error" in res) {
    input.setCustomValidity(res.error);
    input.reportValidity();
    return;
  }
  const href = res.href;
  if (linkEditing) {
    const text = (bar!.querySelector<HTMLInputElement>(".zt-fbin-text")?.value ?? "").replace(/\s+/g, " ").trim();
    const r = linkEditing;
    const old = e.state.doc.textBetween(r.from, r.to, "", "");
    if (text && text !== old) e.chain().focus().insertContentAt(r, { type: "text", text, marks: [{ type: "link", attrs: { href } }] }).run();
    else e.chain().focus().setTextSelection(r).setLink({ href }).run();
    linkEditing = linkRange(e, r.from + 1) ?? r;
    return closeLinkEdit();
  }
  linkMode = false;
  if (e.state.selection.empty) {
    // As typed text, with the caret after the link.
    e.chain().focus().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).unsetMark("link").run();
  } else e.chain().focus().setLink({ href }).run();
  if (pinned) doneCmd();
  else hideBar();
}

function render() {
  if (!bar) makeBar();
  const b = bar!;
  if (linkMode && ed) {
    const r = linkEditing ?? linkAtSelection(ed);
    const href = r ? ((ed.state.doc.resolve(r.from + 1).marks().find((m) => m.type.name === "link")?.attrs.href as string) ?? "") : "";
    b.innerHTML =
      '<button type="button" class="zt-fb" data-cmd="linkBack" aria-label="Back"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg></button>' +
      (linkEditing
        ? '<input class="zt-fbin zt-fbin-text" type="text" placeholder="Link text" aria-label="Link text" value="' +
          escapeHtml(ed.state.doc.textBetween(linkEditing.from, linkEditing.to, "", "").replace(/​/g, "")) +
          '">'
        : "") +
      '<input class="zt-fbin" type="url" placeholder="Paste or type a link" aria-label="Link address" value="' +
      escapeHtml(href) +
      '"><button type="button" class="zt-fbok" data-cmd="linkOk">Apply</button>' +
      (r
        ? '<button type="button" class="zt-fb" data-cmd="unlink" data-tip="Remove link" aria-label="Remove link"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button>'
        : "");
    const url = b.querySelector<HTMLInputElement>('input[type="url"]')!;
    // A rejected address's message goes once it's edited.
    url.addEventListener("input", () => url.setCustomValidity(""));
    b.querySelectorAll("input").forEach((input) =>
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          applyLink();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (linkEditing) return closeLinkEdit();
          linkMode = false;
          if (pinned) {
            render();
            place();
            focusIn('[data-cmd="link"]');
            return;
          }
          ed?.view.focus();
          render();
          place();
        }
      }),
    );
    setTimeout(() => {
      url.focus();
      url.select();
    }, 0);
    return;
  }
  if (!ed) return;
  const st = blockState(ed);
  const blocks: Record<string, [string, string]> = {
    P: ["Text", SE.text],
    H1: ["Heading 1", SE.h(1)],
    H2: ["Heading 2", SE.h(2)],
    H3: ["Heading 3", SE.h(3)],
    H4: ["Heading 4", SE.h(4)],
    PRE: ["Code block", T.pre],
    BLOCKQUOTE: ["Quote", T.quote],
  };
  const cur = blocks[st.block] ?? blocks.P;
  const listIcon = ({ UL: T.ul, OL: T.ol, checklist: T.check } as Record<string, string>)[st.list] ?? T.ul;
  const alignIcon = ({ left: SE.al, center: SE.ac, right: SE.ar } as Record<string, string>)[st.align] ?? SE.al;
  const menu = (name: string) => {
    const m = MENUS[name];
    return (
      '<div class="zt-fmenu" role="menu">' +
      (m.head ? '<div class="zt-fmh">' + m.head + "</div>" : "") +
      m.items
        .map((it) => {
          if (it === "|") return '<div class="zt-fmsep"></div>';
          let on = name === "block" ? st.block === it[0] : name === "list" ? st.list === it[0] : !!st.on[it[0]];
          if (name === "align" && it[0].startsWith("in:")) on = false;
          return (
            '<button type="button" class="zt-fmi' +
            (on ? " on" : "") +
            '" role="menuitem" data-cmd="' +
            it[0] +
            '"><span class="zt-fmic">' +
            it[2] +
            '</span><span class="zt-fml">' +
            it[1] +
            "</span>" +
            (it[3] ? '<span class="zt-fkb">' + label(it[3]) + "</span>" : "") +
            '<span class="zt-fmt">' +
            (on ? SE.tick : "") +
            "</span></button>"
          );
        })
        .join("") +
      "</div>"
    );
  };
  const dd = (name: string, inner: string, tip: string, on: boolean) =>
    '<span class="zt-fdw"><button type="button" class="zt-fb zt-fdd' +
    (on ? " on" : "") +
    (openDd === name ? " open" : "") +
    '" data-dd="' +
    name +
    '" data-tip="' +
    tip +
    '" aria-label="' +
    tip +
    '" aria-haspopup="menu" aria-expanded="' +
    (openDd === name) +
    '">' +
    inner +
    '<span class="zt-fch">' +
    SE.chev +
    "</span></button>" +
    (openDd === name ? menu(name) : "") +
    "</span>";
  const btn = (cmd: string, tip: string, inner: string) => {
    tip = label(tip);
    return (
      '<button type="button" class="zt-fb' +
      (st.on[cmd] ? " on" : "") +
      '" data-cmd="' +
      cmd +
      '" data-tip="' +
      tip +
      '" aria-label="' +
      tip +
      '" aria-pressed="' +
      (st.on[cmd] ? "true" : "false") +
      '">' +
      inner +
      "</button>"
    );
  };
  bar!.innerHTML =
    dd("block", '<span class="zt-fdl">' + cur[1] + "<span>" + cur[0] + "</span></span>", "Turn into", st.block !== "P") +
    '<span class="zt-fsep"></span>' +
    btn("bold", "Bold · Ctrl+B", T.b) +
    btn("italic", "Italic · Ctrl+I", T.i) +
    btn("underline", "Underline · Ctrl+U", T.u) +
    btn("strikeThrough", "Strikethrough", T.s) +
    btn("code", "Inline code", T.code) +
    '<span class="zt-fsep"></span>' +
    dd("list", listIcon, "Lists", !!st.list) +
    dd("align", alignIcon, "Alignment and indent", st.align !== "left") +
    '<span class="zt-fsep"></span>' +
    btn("link", "Link · Ctrl+K", T.link) +
    '<button type="button" class="zt-fb" data-cmd="hr" data-tip="Divider" aria-label="Divider">' +
    T.hr +
    "</button>" +
    '<button type="button" class="zt-fb" data-cmd="image" data-tip="Image" aria-label="Insert image">' +
    T.img +
    "</button>";
}

/** Places the toolbar over the selection or by the "+" button (RTB $e, Jt). */
function place() {
  if (!bar || !ed) return;
  let rect: { left: number; top: number; width: number; bottom: number };
  if (pinned) rect = pinned.getBoundingClientRect();
  else {
    const { from, to } = ed.state.selection;
    const a = ed.view.coordsAtPos(from);
    const z = ed.view.coordsAtPos(to);
    rect = a.top === z.top ? { left: a.left, top: a.top, width: z.left - a.left, bottom: a.bottom } : { left: ed.view.dom.getBoundingClientRect().left, top: a.top, width: ed.view.dom.clientWidth, bottom: z.bottom };
  }
  bar.style.display = "flex";
  const w = bar.offsetWidth;
  const h = bar.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, pinned ? rect.left : rect.left + rect.width / 2 - w / 2));
  let top = rect.top - h - 8;
  if (top < 8) top = rect.bottom + 8;
  top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
  bar.style.left = `${left}px`;
  bar.style.top = `${top}px`;
  bar.classList.add("on");
  const menu = bar.querySelector<HTMLElement>(".zt-fmenu");
  if (menu) {
    const wrap = menu.parentElement!;
    const anchor = wrap.querySelector("button")!.getBoundingClientRect();
    menu.style.maxHeight = `${Math.max(40, window.innerHeight - 16)}px`;
    menu.style.overflowY = "auto";
    const pos = popoverPosition(anchor, { width: menu.offsetWidth, height: menu.offsetHeight });
    const box = wrap.getBoundingClientRect();
    menu.style.bottom = "auto";
    menu.style.right = "auto";
    menu.style.left = `${pos.left - box.left}px`;
    menu.style.top = `${pos.top - box.top}px`;
  }
}

/** The "+" button `anchor` pins the toolbar to the editor matching `editorSelector`; again closes it (RTB Wo). */
export function openRichTextToolbar(editorSelector: string, anchor: HTMLElement): void {
  const el = document.querySelector(editorSelector);
  const e = el ? editors.get(el) : undefined;
  if (!e || !anchor) return;
  if (pinned === anchor && bar?.classList.contains("on")) return hideBar();
  hideBar();
  ed = e;
  pinned = anchor;
  pinnedBg = anchor.style.background;
  anchor.style.background = "#E5E7EB";
  anchor.setAttribute("aria-expanded", "true");
  render();
  place();
  focusIn("button");
}

/** The selection changed in an editor: show, move or hide the selection toolbar. */
export function onSelection() {
  if (linkMode) return;
  const sel = window.getSelection();
  const e = sel?.rangeCount ? editorOf(sel.anchorNode) : null;
  // The browser reports an unchanged selection too, and late: that must not undo Escape.
  // shortcut: matched by position, so a collaborator typing above it shows the toolbar again; map the positions if that bothers anyone.
  if (dismissed && e === dismissed.ed && e.state.selection.from === dismissed.from && e.state.selection.to === dismissed.to) return;
  dismissed = null;
  if (pinned) {
    // Pinned: stays until text is selected in an editor.
    if (!e || !sel || sel.isCollapsed || !rteOf(sel.anchorNode)?.contains(sel.focusNode) || bar?.contains(document.activeElement)) return;
    hideBar();
  }
  if (!e || !sel || sel.isCollapsed || !rteOf(sel.anchorNode)?.contains(sel.focusNode) || e.state.selection.empty) {
    if (!bar?.contains(document.activeElement)) hideBar();
    return;
  }
  ed = e;
  render();
  place();
}

// ---------------------------------------------------------------------------
// Slash menu (RTB:3080-3460)
// ---------------------------------------------------------------------------

let slash: { ed: Editor; start: number; list: string[]; idx: number; query: string | null } | null = null;
let slashEl: HTMLDivElement | null = null;

function slashRange(): { from: number; to: number } | null {
  if (!slash || slash.ed.isDestroyed) return null;
  const { selection, doc } = slash.ed.state;
  if (!selection.empty || selection.from <= slash.start || slash.start >= doc.content.size) return null;
  if (doc.resolve(slash.start).parent !== selection.$from.parent) return null;
  return { from: slash.start, to: selection.from };
}

function slashClose() {
  if (slash) {
    const dom = slash.ed.view.dom;
    dom.removeAttribute("data-slash-open");
    if (/^zt-slash-/.test(dom.getAttribute("aria-activedescendant") || "")) dom.removeAttribute("aria-activedescendant");
  }
  slash = null;
  if (slashEl) {
    slashEl.style.display = "none";
    // Hidden: not a listbox (modals' Tab trapping looks for open ones).
    slashEl.removeAttribute("role");
  }
}

function slashPlace() {
  const r = slashRange();
  if (!r || !slashEl || !slash) return slashClose();
  const a = slash.ed.view.coordsAtPos(r.from);
  const pos = popoverPosition(a, { width: slashEl.offsetWidth, height: slashEl.offsetHeight }, 6);
  slashEl.style.left = `${pos.left}px`;
  slashEl.style.top = `${pos.top}px`;
}

function slashMark() {
  if (!slashEl || !slash) return;
  slashEl.querySelectorAll("[data-si]").forEach((el) => {
    const on = Number(el.getAttribute("data-si")) === slash!.idx;
    el.classList.toggle("act", on);
    el.setAttribute("aria-selected", on ? "true" : "false");
    if (on) el.scrollIntoView({ block: "nearest" });
  });
  const dom = slash.ed.view.dom;
  if (slash.list.length) dom.setAttribute("aria-activedescendant", `zt-slash-${slash.idx}`);
  else if (/^zt-slash-/.test(dom.getAttribute("aria-activedescendant") || "")) dom.removeAttribute("aria-activedescendant");
}

function slashRender() {
  if (!slashEl) {
    slashEl = document.createElement("div");
    slashEl.className = "zt-slash";
    slashEl.id = "zt-slash-menu";
    slashEl.setAttribute("aria-label", "Turn into or insert");
    document.body.appendChild(slashEl);
    slashEl.addEventListener("mousedown", (e) => e.preventDefault());
    slashEl.addEventListener("mousemove", (e) => {
      const it = (e.target as Element).closest("[data-si]");
      if (it && slash && Number(it.getAttribute("data-si")) !== slash.idx) {
        slash.idx = Number(it.getAttribute("data-si"));
        slashMark();
      }
    });
    slashEl.addEventListener("click", (e) => {
      const it = (e.target as Element).closest("[data-si]");
      const cmd = it && slash?.list[Number(it.getAttribute("data-si"))];
      if (cmd) slashApply(cmd);
    });
  }
  const labels = Object.fromEntries(SLASH_ITEMS.map((i) => [i[0], i[1]]));
  slashEl.innerHTML = slash!.list.length
    ? slash!.list
        .map(
          (cmd, i) =>
            '<button type="button" class="zt-fmi" role="option" tabindex="-1" id="zt-slash-' +
            i +
            '" data-si="' +
            i +
            '"><span class="zt-fmic">' +
            SLASH_ICONS[cmd] +
            '</span><span class="zt-fml">' +
            labels[cmd] +
            "</span></button>",
        )
        .join("")
    : '<div class="zt-slash-empty">No results</div>';
  slashEl.setAttribute("role", "listbox");
  slashEl.style.display = "flex";
  slashPlace();
  slashMark();
}

/** After typing or moving the caret: refilter, or close (RTB slashUpdate). */
export function slashUpdate(e: Editor) {
  if (!slash) return;
  if (slash.ed !== e) return slashClose();
  const r = slashRange();
  const text = r ? e.state.doc.textBetween(r.from, r.to, "\n", "￼") : "";
  if (!r || text[0] !== "/" || text.length > 40) return slashClose();
  const q = text.slice(1);
  if (q === slash.query) return;
  const list = slashFilter(q);
  if (/^[\s ]/.test(q) || (!list.length && /[\s ]/.test(q))) return slashClose();
  slash.query = q;
  slash.list = list;
  slash.idx = 0;
  slashRender();
}

/** A typed "/" at `pos` (just inserted): opens the menu at the start of a line or after a space. */
export function slashTyped(e: Editor, pos: number) {
  const $p = e.state.doc.resolve(pos);
  if ($p.parent.type.name === "codeBlock" || e.isActive("code") || e.state.doc.textBetween(pos, pos + 1) !== "/") return;
  const parent = $p.parent;
  let lineStart = 0;
  parent.forEach((child, offset) => {
    if (child.type.name === "hardBreak" && offset < $p.parentOffset) lineStart = offset + 1;
  });
  if (/[^\s ]$/.test(parent.textBetween(lineStart, $p.parentOffset, "", "￼").replace(/​/g, ""))) return;
  slashClose();
  slash = { ed: e, start: pos, list: [], idx: 0, query: null };
  e.view.dom.setAttribute("data-slash-open", "");
  slashUpdate(e);
}

function slashApply(cmd: string) {
  const e = slash?.ed;
  const r = slashRange();
  slashClose();
  if (!e || !r) return;
  e.chain().focus().deleteRange(r).run();
  if (cmd === "hr") return insertDivider(e);
  if (cmd === "link") {
    hideBar();
    ed = e;
    const lr = linkAtSelection(e);
    if (lr) e.commands.setTextSelection(lr);
    return openLink(lr, !!lr);
  }
  if (cmd === "image") return pickImages(e);
  const st = blockState(e);
  if ((st.list ? st.list : st.block) === cmd) return;
  setBlock(e, cmd);
}

/** The slash menu's keys; true when it took the key (RTB slashKey). */
function slashKey(e: Editor, event: KeyboardEvent): boolean {
  if (!slash || slash.ed !== e || !slashEl || slashEl.style.display === "none") return false;
  if (event.key === "Escape") {
    slashClose();
    return true;
  }
  if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.altKey && !event.ctrlKey && !event.metaKey) {
    if (slash.list.length) {
      slash.idx = (slash.idx + (event.key === "ArrowDown" ? 1 : -1) + slash.list.length) % slash.list.length;
      slashMark();
    }
    return true;
  }
  if (event.key === "Enter" || event.key === "Tab") {
    // "No results": close, and the key does what it normally does.
    if (!slash.list.length) {
      slashClose();
      return false;
    }
    slashApply(slash.list[slash.idx]);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Link card (RTB:2577-3078)
// ---------------------------------------------------------------------------

let card: HTMLDivElement | null = null;
let cardLink: HTMLAnchorElement | null = null;
let cardY = 0;
let showTimer = 0;
let hideTimer = 0;
let copiedTimer = 0;
let downLink: HTMLAnchorElement | null = null;
let navKey = false;
let cardReturn: { ed: Editor; from: number; to: number } | null = null;

const lcSvg = (p: string) => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const LC_ICONS: Record<string, string> = {
  open: lcSvg('<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'),
  copy: lcSvg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>'),
  edit: lcSvg('<path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/>'),
  unlink: lcSvg('<path d="m18.8 12.3 1.7-1.7a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="m5.2 11.7-1.7 1.7a5 5 0 0 0 7.1 7.1l1.7-1.7"/><path d="M8 2v3M2 8h3M16 19v3M19 16h3"/>'),
  tick: lcSvg('<path d="m5 12 5 5 9-10"/>'),
};
const lcButton = (name: string, tip: string) => `<button type="button" class="zt-fb" data-lc="${name}" data-tip="${tip}" aria-label="${tip}">${LC_ICONS[name]}</button>`;

/** A safe link in an editor or in read-only rich text. */
function linkUnder(node: EventTarget | null): HTMLAnchorElement | null {
  const a = (node as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || card?.contains(a) || !a.closest("[data-rte], .zt-rich, .zt-rte")) return null;
  return safeUrl(a.getAttribute("href")) ? a : null;
}
const editableOf = (a: Element) => {
  const e = editorOf(a);
  return e && e.isEditable ? e : null;
};
function rangeOfLink(e: Editor, a: HTMLAnchorElement) {
  try {
    return linkRange(e, e.view.posAtDOM(a, 0) + (a.textContent ? 1 : 0));
  } catch {
    return null;
  }
}

function cardHide() {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  cardLink = null;
  cardReturn = null;
  if (card) {
    card.classList.remove("on");
    card.style.display = "none";
  }
}
const cardLater = () => {
  clearTimeout(hideTimer);
  hideTimer = window.setTimeout(cardHide, 200);
};

function copyText(text: string): Promise<void> {
  const fallback = () => {
    const active = document.activeElement as HTMLElement | null;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.setAttribute("aria-hidden", "true");
    Object.assign(ta.style, { position: "fixed", top: "0", left: "0", opacity: "0" });
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    ta.remove();
    active?.focus?.({ preventScroll: true });
    return ok ? Promise.resolve() : Promise.reject(new Error("copy"));
  };
  try {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(fallback);
  } catch {}
  return fallback();
}

function cardBack() {
  const r = cardReturn;
  cardHide();
  navKey = false;
  if (r && !r.ed.isDestroyed) r.ed.chain().focus().setTextSelection({ from: r.from, to: r.to }).run();
}

function cardShow(a: HTMLAnchorElement) {
  clearTimeout(hideTimer);
  const href = safeUrl(a.getAttribute("href"));
  if (!href || !a.isConnected || linkMode) return;
  if (!card) {
    card = document.createElement("div");
    card.className = "zt-lcard";
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", "Link");
    document.body.appendChild(card);
    card.addEventListener("mousedown", (e) => e.preventDefault());
    card.addEventListener("mouseenter", () => clearTimeout(hideTimer));
    card.addEventListener("mouseleave", cardLater);
    card.addEventListener("click", (e) => {
      const link = cardLink;
      if (!link) return;
      if ((e.target as Element).closest(".zt-lcard-url")) return cardHide();
      const btn = (e.target as Element).closest("button[data-lc]") as HTMLElement | null;
      const what = btn?.getAttribute("data-lc");
      if (what === "open") {
        window.open(safeUrl(link.getAttribute("href")), "_blank", "noopener,noreferrer");
        if (card!.contains(document.activeElement)) cardBack();
        else cardHide();
      } else if (what === "copy" && btn) {
        copyText(safeUrl(link.getAttribute("href"))).then(
          () => {
            if (!btn.isConnected) return;
            btn.innerHTML = LC_ICONS.tick;
            btn.setAttribute("data-tip", "Copied");
            btn.setAttribute("aria-label", "Copied");
            btn.classList.add("on");
            clearTimeout(copiedTimer);
            copiedTimer = window.setTimeout(() => {
              btn.innerHTML = LC_ICONS.copy;
              btn.setAttribute("data-tip", "Copy link");
              btn.setAttribute("aria-label", "Copy link");
              btn.classList.remove("on");
            }, 1200);
          },
          () => {
            if (!btn.isConnected) return;
            btn.setAttribute("data-tip", "Couldn't copy");
            btn.setAttribute("aria-label", "Couldn't copy");
            clearTimeout(copiedTimer);
            copiedTimer = window.setTimeout(() => {
              btn.setAttribute("data-tip", "Copy link");
              btn.setAttribute("aria-label", "Copy link");
            }, 1600);
          },
        );
      } else if (what === "edit" || what === "unlink") {
        const e2 = editableOf(link);
        const r = e2 && rangeOfLink(e2, link);
        cardHide();
        if (!e2 || !r) return;
        if (what === "unlink") {
          e2.chain().focus().setTextSelection(r).unsetLink().setTextSelection(r.to).run();
          return;
        }
        hideBar();
        ed = e2;
        e2.commands.setTextSelection(r);
        openLink(r, true);
      }
    });
    card.addEventListener("keydown", (e) => {
      const buttons = [...card!.querySelectorAll<HTMLElement>("button[data-lc]")];
      const i = buttons.indexOf(document.activeElement as HTMLElement);
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        return cardBack();
      }
      if (!/^(Tab|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End)$/.test(e.key) || !buttons.length) return;
      e.preventDefault();
      e.stopPropagation();
      const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : i + ((e.key === "Tab" && e.shiftKey) || /^Arrow(Left|Up)$/.test(e.key) ? -1 : 1);
      if (e.key === "Tab" && (next < 0 || next >= buttons.length)) return cardBack();
      buttons[(next + buttons.length) % buttons.length].focus();
    });
  }
  const editable = !!editableOf(a);
  cardLink = a;
  clearTimeout(copiedTimer);
  card.innerHTML =
    '<span class="zt-lcard-ic">' +
    T.link +
    '</span><a class="zt-lcard-url" href="' +
    escapeHtml(href) +
    '" target="_blank" rel="noopener noreferrer">' +
    escapeHtml(href.replace(/^mailto:/i, "")) +
    '</a><span class="zt-fsep"></span>' +
    lcButton("open", "Open link") +
    lcButton("copy", "Copy link") +
    (editable ? lcButton("edit", "Edit link") + lcButton("unlink", "Remove link") : "");
  card.style.display = "flex";
  cardPlace();
  card.classList.add("on");
}

function cardPlace() {
  if (!card || !cardLink) return;
  if (!cardLink.isConnected) return cardHide();
  // A link wrapping over lines: the line the pointer is on.
  const rects = cardLink.getClientRects();
  let r: DOMRect = rects[0] || cardLink.getBoundingClientRect();
  for (const x of rects) if (cardY >= x.top && cardY <= x.bottom) r = x;
  const pos = popoverPosition(r, { width: card.offsetWidth, height: card.offsetHeight }, 6);
  card.style.left = `${pos.left}px`;
  card.style.top = `${pos.top}px`;
}

/** Tab with the card showing for the link at the caret: focus moves into the card. */
function cardFocus(e: Editor): boolean {
  const first = card?.querySelector<HTMLElement>("button[data-lc]");
  if (!first || !cardLink || !card!.classList.contains("on") || !e.view.dom.contains(cardLink)) return false;
  const r = linkAtSelection(e);
  if (!r) return false;
  clearTimeout(hideTimer);
  cardReturn = { ed: e, from: e.state.selection.from, to: e.state.selection.to };
  first.focus();
  return true;
}

// ---------------------------------------------------------------------------
// Keys (RTB:1931-2316), run by the editor before its own keymaps
// ---------------------------------------------------------------------------

/** The editor's popups' keys first (slash menu, then the toolbar's Escape). */
export function popupKey(e: Editor, event: KeyboardEvent): boolean {
  if (slashKey(e, event)) return true;
  // Escape first hides the selection toolbar (the selection stays).
  if (event.key === "Escape" && !pinned && ed === e && bar?.classList.contains("on")) {
    dismissed = { ed: e, from: e.state.selection.from, to: e.state.selection.to };
    hideBar();
    return true;
  }
  return false;
}

/** The editor's own keys; true when handled (the composer's Enter never sees these). */
export function editorKey(e: Editor, event: KeyboardEvent): boolean {
  const mod = event.ctrlKey || event.metaKey;
  if (event.getModifierState?.("AltGraph")) return false;
  if (mod && !event.shiftKey && /^[biu]$/i.test(event.key)) {
    e.chain().focus().toggleMark({ b: "bold", i: "italic", u: "underline" }[event.key.toLowerCase()]!).run();
    if (ed === e) render();
    return true;
  }
  if (mod && event.altKey && !event.shiftKey && /^Digit[0-4]$/.test(event.code)) {
    setBlock(e, ["P", "H1", "H2", "H3", "H4"][Number(event.code.slice(5))]);
    return true;
  }
  if (mod && event.altKey && !event.shiftKey && event.code === "KeyC") {
    setBlock(e, "PRE");
    return true;
  }
  if (mod && event.shiftKey && !event.altKey && /^(Digit7|Digit8|Digit9|Period|KeyL|KeyE|KeyR)$/.test(event.code)) {
    const block = ({ Digit7: "OL", Digit8: "UL", Digit9: "checklist", Period: "BLOCKQUOTE" } as Record<string, string>)[event.code];
    if (block) setBlock(e, block);
    else setAlign(e, ({ KeyL: "left", KeyE: "center", KeyR: "right" } as Record<string, string>)[event.code]);
    if (ed === e) render();
    return true;
  }
  if (event.key === "Tab" && !mod && !event.altKey) {
    if (!event.shiftKey && cardFocus(e)) return true;
    if (tabIndents(e, event.shiftKey)) {
      indent(e, event.shiftKey ? -1 : 1);
      return true;
    }
    return false;
  }
  if (mod && /^k$/i.test(event.key)) {
    hideBar();
    ed = e;
    const r = linkAtSelection(e);
    if (r) e.commands.setTextSelection(r);
    openLink(r, !!r);
    return true;
  }
  const { selection, schema } = e.state;
  const $p = selection.$from;
  const block = $p.parent;
  if (event.key === " " && selection.empty && block.type.name !== "codeBlock") {
    const before = block.textBetween(0, $p.parentOffset, "", "￼");
    const marker = before.trim();
    if (BLOCK_MARKERS[marker] && before === marker) {
      e.chain().focus().deleteRange({ from: $p.start(), to: $p.pos }).run();
      setBlock(e, BLOCK_MARKERS[marker]);
      return true;
    }
  }
  if (event.key !== "Enter" || event.shiftKey || !selection.empty) return false;
  const text = block.textContent.trim();
  const inItem = inListItem(e);
  if ((text === "```" || text === "---") && !inItem && block.type.name !== "codeBlock") {
    const start = $p.before();
    const end = $p.after();
    if (text === "```") {
      const tr = e.state.tr.replaceWith(start, end, schema.nodes.codeBlock.create());
      e.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 1)).scrollIntoView());
    } else {
      const tr = e.state.tr.replaceWith(start, end, [schema.nodes.horizontalRule.create(), schema.nodes.paragraph.create()]);
      e.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, start + 2)).scrollIntoView());
    }
    return true;
  }
  if (inItem) {
    if (!block.textContent.replace(/​/g, "").trim() && !block.childCount) e.chain().liftListItem("listItem").run();
    else e.chain().splitListItem("listItem").run();
    return true;
  }
  if (block.type.name === "codeBlock") {
    const before = block.textBetween(0, $p.parentOffset);
    const after = block.textBetween($p.parentOffset, block.content.size);
    if ((before === "" || before.endsWith("\n")) && !after.replace(/\n/g, "")) {
      // The last line is empty: leave the block for a new paragraph below.
      const kept = before.replace(/\n+$/, "");
      const tr = e.state.tr.replaceWith($p.start(), $p.end(), kept ? schema.text(kept) : Fragment.empty);
      const below = tr.mapping.map($p.after());
      tr.insert(below, schema.nodes.paragraph.create());
      e.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, below + 1)).scrollIntoView());
    } else e.view.dispatch(e.state.tr.insertText("\n").scrollIntoView());
    return true;
  }
  if (block.type.name === "blockquote" && !block.textContent.trim()) {
    e.chain().setNode("paragraph").run();
    return true;
  }
  if (block.type.name === "blockquote" || block.type.name === "heading") {
    e.chain().splitBlock().setNode("paragraph").run();
    return true;
  }
  return false;
}

/** Paste or drop into the editor (RTB:2340-2505); true when handled. */
export { insertImages };

// ---------------------------------------------------------------------------
// Install once
// ---------------------------------------------------------------------------

let installs = 0;
let uninstall: (() => void) | null = null;

/** Installs the document-level listeners while at least one editor is mounted. Returns the release. */
export function installEditorBehavior(): () => void {
  installs++;
  if (installs === 1) {
    const offs: (() => void)[] = [];
    const on = <K extends string>(target: EventTarget, type: K, fn: (e: Event) => void, capture?: boolean) => {
      target.addEventListener(type, fn, capture);
      offs.push(() => target.removeEventListener(type, fn, capture));
    };
    on(document, "selectionchange", () => {
      // After ProseMirror has read the new selection (its listener runs after this one).
      queueMicrotask(onSelection);
      // The caret moved into a link by the keyboard: its card shows, as on hover.
      const sel = window.getSelection();
      const e = sel?.rangeCount && sel.isCollapsed ? editorOf(sel.anchorNode) : null;
      const a = e ? linkUnder(sel!.anchorNode?.parentElement ?? null) : null;
      if (!a || !navKey || a === cardLink) return;
      const r = sel!.getRangeAt(0).getClientRects()[0];
      cardY = r ? r.top + r.height / 2 : a.getBoundingClientRect().top + 1;
      clearTimeout(showTimer);
      showTimer = window.setTimeout(() => cardShow(a), 300);
    });
    on(window, "scroll", () => {
      if (bar?.classList.contains("on") && (!linkMode || pinned)) place();
      if (cardLink) cardHide();
      if (slash) slashPlace();
    }, true);
    on(window, "resize", () => {
      cardHide();
      if (slash) slashPlace();
      if (ed && !ed.isDestroyed) place();
      else hideBar();
    });
    on(document, "mousedown", (event) => {
      const target = event.target as Element;
      // Checklist ticks: a press in an item's first 24px (RTB:2317-2337).
      const li = target.closest?.("ul.zt-check > li");
      const e = li ? editableOf(li) : null;
      const me = event as MouseEvent;
      if (li && e && me.clientX - li.getBoundingClientRect().left <= 24) {
        event.preventDefault();
        const pos = e.view.posAtDOM(li, 0) - 1;
        const node = e.state.doc.nodeAt(pos);
        if (node?.type.name === "listItem") e.view.dispatch(e.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, done: !node.attrs.done }));
      }
      if (bar && !bar.contains(target) && (pinned ? !pinned.contains(target) : !rteOf(target))) hideBar();
      if (slash && !slashEl?.contains(target) && !slash.ed.view.dom.contains(target)) slashClose();
      // Links in an editor: a plain click opens them, not the caret (RTB:3031-3060).
      if (card?.contains(target)) return;
      cardHide();
      navKey = false;
      const a = linkUnder(target);
      downLink = null;
      if (a && me.button === 0 && !me.shiftKey && !me.altKey && editableOf(a)) {
        event.preventDefault();
        downLink = a;
      }
    }, true);
    on(document, "click", (event) => {
      const a = linkUnder(event.target);
      if (!a || !editableOf(a)) return;
      const me = event as MouseEvent;
      event.preventDefault();
      if (a === downLink && me.button === 0 && !me.shiftKey && !me.altKey) window.open(safeUrl(a.getAttribute("href")), "_blank", "noopener,noreferrer");
      downLink = null;
    }, true);
    on(document, "mouseover", (event) => {
      if (card?.contains(event.target as Node)) return clearTimeout(hideTimer);
      const a = linkUnder(event.target);
      if (!a) return;
      clearTimeout(hideTimer);
      if (a === cardLink && card?.classList.contains("on")) return;
      clearTimeout(showTimer);
      const me = event as MouseEvent;
      // Not while selecting text or on touch screens.
      if (me.buttons || window.matchMedia?.("(hover: none)").matches) return;
      cardY = me.clientY;
      showTimer = window.setTimeout(() => cardShow(a), 300);
    });
    on(document, "mouseout", (event) => {
      const a = linkUnder(event.target);
      if (!a) return;
      const to = (event as MouseEvent).relatedTarget as Node | null;
      if (to && (a.contains(to) || card?.contains(to))) return;
      clearTimeout(showTimer);
      if (cardLink) cardLater();
    });
    on(document, "keydown", (event) => {
      const k = event as KeyboardEvent;
      clearTimeout(showTimer);
      navKey = /^(Arrow|Home$|End$|Page)/.test(k.key);
      if (card?.contains(k.target as Node)) return;
      if (k.defaultPrevented && card?.contains(document.activeElement)) return;
      if (!cardLink || !card?.classList.contains("on")) {
        cardLink = null;
        return;
      }
      if (k.key === "Escape") {
        k.preventDefault();
        k.stopPropagation();
        cardHide();
      } else if (!/^(Shift|Control|Alt|Meta)$/.test(k.key)) cardHide();
    }, true);
    const watch = new MutationObserver(() => {
      if ((ed && ed.isDestroyed) || (pinned && !pinned.isConnected)) hideBar();
      if (slash && slash.ed.isDestroyed) slashClose();
      if (cardLink && !cardLink.isConnected) cardHide();
    });
    watch.observe(document.body, { childList: true, subtree: true });
    uninstall = () => {
      watch.disconnect();
      offs.forEach((off) => off());
      hideBar();
      bar?.remove();
      bar = null;
      cardHide();
      card?.remove();
      card = null;
      slashClose();
      slashEl?.remove();
      slashEl = null;
    };
  }
  return () => {
    installs--;
    if (installs === 0) uninstall?.();
  };
}

/** The editor was focused (the "+" toolbar then keeps its caret, not the end). */
export const markTouched = (e: Editor) => void touched.add(e);
/** The editor was blurred or destroyed: close its slash menu. */
export function editorBlurred(e: Editor) {
  if (slash?.ed === e) slashClose();
}
