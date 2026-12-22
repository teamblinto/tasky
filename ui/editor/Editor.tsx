"use client";

// The local-mode editor (architecture.md §7.1): the prototype's
// RichTextEditor (components/shared/RichTextEditor.jsx) on TipTap. Holds
// HTML through `value` / `onChange`, with the toolbar, slash menu, link card
// and keys of ui/editor/behavior.ts and, in comment editors (`mentions`), the
// @mention list. The root is the ProseMirror element itself, with the
// prototype's class, role, ARIA, data-rte and placeholder.
//
// Collab mode (`collab`, §7): the content is the binding's Y.Doc
// (Collaboration, field "body") instead of `value`; other people's carets
// show (CollaborationCaret, O8); undo is the Y.UndoManager (your own changes
// only); images are uploaded, then inserted at a Y relative position. Used
// for task descriptions and notes; everything else stays local.
import { Editor as TEditor, type Extensions } from "@tiptap/react";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import type { Node as PMNode } from "@tiptap/pm/model";
import { useEffect, useId, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { filterMentionPeople, findMentionQuery } from "@/lib/mentions";
import { isRichTextEmpty, toRichHtml } from "@/lib/richText";
import { dataUrlBlob, pastedContent, pastedDataImages } from "@/lib/richTextEditing";
import {
  editorBlurred,
  editorKey as ownKey,
  insertImages,
  installEditorBehavior,
  markTouched,
  onSelection,
  popupKey,
  registerEditor,
  registerImageUpload,
  slashTyped,
  slashUpdate,
  type ImageUpload,
} from "./behavior";
import { COLLAB_FIELD, type CollabBinding } from "./collab";
import { popoverPosition } from "./position";
import { editorExtensions } from "./schema";
import "./editor.css";

export { openRichTextToolbar } from "./behavior";

/**
 * A person the @mention list offers (the prototype's directory entries,
 * TM:2633-2635): `uid`, `name` (or `email` when there is no name) shown and
 * inserted, `photo` (else the first letter), and `status`: only "active"
 * people are listed (lib/mentions.ts filterMentionPeople).
 */
export type MentionPerson = { uid: string; name: string; email?: string; photo?: string | null; status?: string };

type Props = Omit<HTMLAttributes<HTMLDivElement>, "onChange" | "onKeyDown" | "onBlur"> & {
  value?: string;
  /** The editor's HTML, "" when nothing visible is left (isRichTextEmpty). */
  onChange?: (html: string) => void;
  /** Runs before the editor's own handling of a key; preventDefault() stops it. */
  onKeyDown?: (event: KeyboardEvent | ReactKeyboardEvent) => void;
  onBlur?: (event: FocusEvent) => void;
  placeholder?: string;
  /** Focus with the caret at the end whenever `editorKey` changes. */
  autoFocus?: boolean;
  /** Re-reads `value` into the field when it changes (a new draft). */
  editorKey?: string;
  readOnly?: boolean;
  /** People the @ list offers (comment editors only, R6). */
  mentions?: MentionPerson[];
  /** Where pasted, dropped and picked images are uploaded (R7); without it the editor takes none. */
  uploadImage?: ImageUpload;
  "data-rte"?: string;
  /** Collab mode: the shared document (ui/editor/collab.ts). `value`, `onChange` and `editorKey` are then unused. */
  collab?: CollabBinding;
};

/** Nothing visible: no text, image, divider or mention (isRichTextEmpty on the document). */
function docEmpty(doc: PMNode): boolean {
  let visible = false;
  doc.descendants((n) => {
    if (visible) return false;
    if (n.isText ? !!(n.text ?? "").replace(/[​ ]/g, "").trim() : /^(image|horizontalRule|mention)$/.test(n.type.name)) visible = true;
    return !visible;
  });
  return !visible;
}

/** The placeholder shows on an empty first line only: a list, quote or code block draws its own marker there. */
const showsPlaceholder = (doc: PMNode) => docEmpty(doc) && doc.firstChild?.type.name === "paragraph";

type MentionMenu = { people: MentionPerson[]; left: number; top: number; from: number; to: number };

/** A remote person's caret: a 2 px line and an 11 px label in their avatar colour (§7.5, O8). */
function caretElement(user: Record<string, unknown>): HTMLElement {
  const color = typeof user.color === "string" && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : "#6B7280";
  const caret = document.createElement("span");
  caret.className = "collaboration-carets__caret";
  caret.style.borderColor = color;
  const label = document.createElement("span");
  label.className = "collaboration-carets__label";
  label.style.backgroundColor = color;
  label.textContent = typeof user.name === "string" ? user.name.slice(0, 40) : "";
  caret.append(label);
  return caret;
}

function collabExtensions(binding: CollabBinding): Extensions {
  return [
    Collaboration.configure({ document: binding.doc, field: COLLAB_FIELD }),
    CollaborationCaret.configure({
      provider: binding.provider,
      // The server overwrites this with {userId, name, color} from the session (security.md §6.4).
      user: {},
      render: caretElement,
      selectionRender: (user: Record<string, unknown>) => {
        const color = typeof user.color === "string" && /^#[0-9a-f]{6}$/i.test(user.color) ? user.color : "#6B7280";
        return { nodeName: "span", class: "collaboration-carets__selection", style: `background-color: ${color}33`, "data-user": "" };
      },
    }),
  ];
}

export function Editor({ value = "", onChange, onKeyDown, onBlur, placeholder, autoFocus, editorKey, id, className = "", mentions, uploadImage, readOnly = false, collab, ...rest }: Props) {
  const host = useRef<HTMLDivElement>(null);
  // Fixed for the editor's life (a new document is a new <Editor>).
  const sharedRef = useRef(collab);
  const editor = useRef<TEditor | null>(null);
  const last = useRef(value);
  const [menu, setMenu] = useState<MentionMenu | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const props = useRef({ onChange, onKeyDown, onBlur, mentions, uploadImage, readOnly, placeholder, className, id, rest });
  const ui = useRef({ menu, active });
  useLayoutEffect(() => {
    props.current = { onChange, onKeyDown, onBlur, mentions, uploadImage, readOnly, placeholder, className, id, rest };
    ui.current = { menu, active };
  });

  const attributes = (empty: boolean): Record<string, string> => {
    const p = props.current;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.rest)) if (typeof v === "string" && (k.startsWith("aria-") || k.startsWith("data-"))) out[k] = v;
    delete out["data-rte"];
    Object.assign(out, {
      class: `zt-rte relative ${p.className}${empty ? " is-empty" : ""}`,
      role: "textbox",
      "aria-multiline": "true",
      "aria-label": (p.rest["aria-label"] as string) || p.placeholder || "Rich text",
      "aria-readonly": String(p.readOnly),
      "aria-haspopup": "listbox",
    });
    if (p.id) out.id = p.id;
    if (!p.readOnly) out["data-rte"] = p.id || p.rest["data-rte"] || "editor";
    if (p.placeholder !== undefined) out["data-placeholder"] = p.placeholder;
    return out;
  };

  /** The @ list for the caret (RichTextEditor.jsx:69-111). */
  const checkMention = (ed: TEditor) => {
    const people = props.current.mentions ?? [];
    const { selection } = ed.state;
    const before = selection.$from.nodeBefore;
    const q = people.length && selection.empty && ed.isFocused && before?.isText && !before.marks.some((m) => m.type.name === "code") ? findMentionQuery(before.text ?? "") : null;
    const found = q ? filterMentionPeople(people, q.query) : [];
    if (!q || !found.length) return setMenu(null);
    const from = selection.from - q.length;
    const at = ed.view.coordsAtPos(from);
    setMenu({ people: found, ...popoverPosition(at, { width: 220, height: found.length * 36 + 8 }), from, to: selection.from });
    setActive(0);
  };

  const insertMention = (p: MentionPerson) => {
    const ed = editor.current;
    const m = ui.current.menu;
    if (!ed || !m) return;
    ed.chain()
      .focus()
      .insertContentAt({ from: m.from, to: m.to }, [
        { type: "mention", attrs: { uid: p.uid, label: p.name || p.email || "" } },
        { type: "text", text: " " },
      ])
      .run();
    setMenu(null);
  };

  useLayoutEffect(() => {
    const release = installEditorBehavior();
    let slashAt: number | null = null;
    const ed = new TEditor({
      element: { mount: host.current! },
      extensions: sharedRef.current ? [...editorExtensions({ collab: true }), ...collabExtensions(sharedRef.current)] : editorExtensions(),
      ...(sharedRef.current ? {} : { content: toRichHtml(last.current) }),
      editable: !props.current.readOnly,
      enableInputRules: false,
      enablePasteRules: false,
      injectCSS: false,
      editorProps: {
        attributes: (state) => attributes(showsPlaceholder(state.doc)),
        handleKeyDown: (_view, event) => {
          if (event.isComposing || event.keyCode === 229) return false;
          if (popupKey(ed, event)) return true;
          const m = ui.current.menu;
          if (m && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) {
            if (event.key === "Escape") setMenu(null);
            else if (event.key === "Enter" || event.key === "Tab") insertMention(m.people[ui.current.active]);
            else setActive((ui.current.active + (event.key === "ArrowDown" ? 1 : -1) + m.people.length) % m.people.length);
            return true;
          }
          if (ownKey(ed, event)) return true;
          props.current.onKeyDown?.(event);
          return event.defaultPrevented;
        },
        handleTextInput: (view, from, _to, text) => {
          if (text === "/" && !view.composing) slashAt = from;
          return false;
        },
        handlePaste: (view, event) => {
          const files = event.clipboardData?.files;
          if (files?.length && insertImages(ed, files)) return true;
          const html = event.clipboardData?.getData("text/html") ?? "";
          const text = event.clipboardData?.getData("text/plain") ?? "";
          if (!html && !text && files?.length) {
            // Other files and no text: comment composers attach them.
            view.dom.dispatchEvent(new CustomEvent("zt-rte-files", { bubbles: true, detail: files }));
            return true;
          }
          paste(ed, html, text);
          return true;
        },
        handleDrop: (view, event, _slice, moved) => {
          const dt = event.dataTransfer;
          const hasFiles = !!dt && [...(dt.types || [])].includes("Files");
          // Text dragged within the editor (moved) is left to ProseMirror.
          if (!dt || (moved && !hasFiles)) return false;
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          if (hasFiles) {
            if (!insertImages(ed, dt.files, at)) view.dom.dispatchEvent(new CustomEvent("zt-rte-files", { bubbles: true, detail: dt.files }));
            return true;
          }
          const html = dt.getData("text/html");
          const text = dt.getData("text/plain");
          if (!html && !text) return false;
          if (at !== undefined) ed.commands.setTextSelection(at);
          paste(ed, html, text);
          return true;
        },
      },
      onFocus: () => markTouched(ed),
      onBlur: ({ event }) => {
        setMenu(null);
        editorBlurred(ed);
        props.current.onBlur?.(event);
      },
      // These two take the editor from their argument: in collab mode the
      // first sync runs inside the constructor, before `ed` is assigned.
      onSelectionUpdate: ({ editor: ed }) => {
        onSelection();
        if (ui.current.menu) checkMention(ed);
        slashUpdate(ed);
      },
      onUpdate: ({ editor: ed }) => {
        if (slashAt !== null) {
          const at = slashAt;
          slashAt = null;
          slashTyped(ed, at);
        } else slashUpdate(ed);
        if (props.current.readOnly || sharedRef.current) return;
        const html = docEmpty(ed.state.doc) ? "" : ed.getHTML();
        last.current = html;
        props.current.onChange?.(html);
        checkMention(ed);
      },
    });
    registerEditor(ed.view.dom, ed);
    registerImageUpload(ed, () => props.current.uploadImage);
    editor.current = ed;
    return () => {
      editorBlurred(ed);
      ed.destroy();
      editor.current = null;
      release();
    };
  }, []);

  /** Replaces the content without an undo step or an onChange. */
  const load = (ed: TEditor, html: string) => {
    ed.chain()
      .command(({ tr }) => {
        tr.setMeta("addToHistory", false);
        return true;
      })
      .setContent(toRichHtml(html), { emitUpdate: false })
      .run();
  };

  // A new draft (editorKey): load it, and focus at the end when asked (RichTextEditor.jsx:43-58).
  const firstKey = useRef(true);
  useLayoutEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (!firstKey.current && !sharedRef.current) load(ed, value);
    firstKey.current = false;
    last.current = value;
    setMenu(null);
    if (autoFocus) ed.commands.focus("end");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new editor (key) reloads the value
  }, [editorKey]);

  // A value from outside isn't applied while the editor has focus, unless it is empty (RichTextEditor.jsx:59-68).
  useLayoutEffect(() => {
    const ed = editor.current;
    if (!ed || sharedRef.current || value === last.current) return;
    if (!ed.isFocused || isRichTextEmpty(value)) load(ed, value);
    last.current = value;
  }, [value]);

  // Attribute props and editability.
  useLayoutEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (ed.isEditable === readOnly) ed.setEditable(!readOnly, false);
    ed.view.setProps({ attributes: (state) => attributes(showsPlaceholder(state.doc)) });
  });

  // The open @ list, for screen readers and RTB's key handling.
  useEffect(() => {
    const dom = editor.current?.view.dom;
    if (!dom) return;
    if (menu) {
      dom.setAttribute("data-mention-open", "");
      dom.setAttribute("aria-controls", listId);
      dom.setAttribute("aria-activedescendant", `${listId}-${active}`);
    } else {
      dom.removeAttribute("data-mention-open");
      dom.removeAttribute("aria-controls");
      if (dom.getAttribute("aria-activedescendant")?.startsWith(listId)) dom.removeAttribute("aria-activedescendant");
    }
  }, [menu, active, listId]);

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener("resize", close);
    document.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      document.removeEventListener("scroll", close, true);
    };
  }, []);

  return (
    <>
      <div ref={host} />
      {menu &&
        createPortal(
          <div
            id={listId}
            role="listbox"
            aria-label="Mention a workspace member"
            className="zt-mention-menu fixed z-[100] w-[220px] max-h-[calc(100vh-16px)] overflow-y-auto rounded-lg border border-[#E5E7EB] bg-white p-1 shadow-[0_12px_32px_rgba(17,24,39,0.12)]"
            style={{ left: menu.left, top: menu.top }}
          >
            {menu.people.map((p, i) => (
              <button
                type="button"
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`zt-val flex h-[36px] w-full items-center gap-2 rounded-[6px] px-2 text-left font-sans text-[14px] font-normal border-0 cursor-pointer text-[#111827] ${i === active ? "bg-[#E6F4FF]" : "bg-white hover:bg-[#F3F4F6]"}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertMention(p)}
                key={p.uid}
              >
                {p.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element -- verbatim from the prototype (RichTextEditor.jsx:268)
                  <img src={p.photo} alt="" className="h-6 w-6 rounded-full object-cover" />
                ) : (
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#E6F4FF]">{(p.name || p.email || "").slice(0, 1)}</span>
                )}
                <span className="min-w-0">
                  <span className="block truncate">{p.name || p.email}</span>
                </span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

/** Pasted or dropped HTML or text at the selection (RTB Pz). */
function paste(ed: TEditor, html: string, text: string) {
  const { $from } = ed.state.selection;
  const inCode = $from.parent.type.name === "codeBlock" ? "pre" : ed.isActive("code") ? "code" : null;
  const plain = text || (html && inCode ? (new DOMParser().parseFromString(html, "text/html").body.textContent ?? "") : "");
  const out = pastedContent(html, plain, inCode);
  if ("text" in out) ed.chain().focus().insertContent({ type: "text", text: out.text }).run();
  else if (out.html) ed.chain().focus().insertContent(out.html, { parseOptions: { preserveWhitespace: false } }).run();
  // Embedded images in pasted HTML are uploaded, then go where the paste ended (R7).
  if (!inCode && html) {
    const files = pastedDataImages(html).flatMap((src) => {
      const blob = dataUrlBlob(src);
      return blob ? [new File([blob], `image.${blob.type.slice(6)}`, { type: blob.type })] : [];
    });
    if (files.length) insertImages(ed, files, ed.state.selection.to);
  }
}
