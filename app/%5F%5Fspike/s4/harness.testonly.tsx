"use client";

import { Editor as TEditor } from "@tiptap/react";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { useEffect, useState } from "react";
import { Editor, openRichTextToolbar } from "@/ui/editor/Editor";
import { editorExtensions } from "@/ui/editor/schema";

type Win = typeof window & { __s4?: (html: string[]) => string[]; __s4y?: (html: string[]) => string[] };

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const PEOPLE = [
  { uid: "demo-amina", name: "Amina Rahman", email: "amina@example.com", status: "active" },
  { uid: "demo-yusuf", name: "Yusuf Khan", email: "yusuf@example.com", status: "active" },
];

export function S4Harness() {
  const [value, setValue] = useState("");
  const [sent, setSent] = useState<string[]>([]);
  useEffect(() => {
    // HTML -> editor -> HTML, one headless editor per value.
    (window as Win).__s4 = (list) =>
      list.map((html) => {
        const editor = new TEditor({ extensions: editorExtensions(), content: html, element: null });
        const out = editor.getHTML();
        editor.destroy();
        return out;
      });
    // S4, Yjs half: TipTap's own parse → the Y.XmlFragment the collab editor
    // binds ("body") → a base64 update for the server's derivation.
    (window as Win).__s4y = (list) =>
      list.map((html) => {
        const editor = new TEditor({ extensions: editorExtensions(), content: html, element: null });
        const doc = new Y.Doc();
        prosemirrorJSONToYXmlFragment(editor.schema, editor.getJSON(), doc.getXmlFragment("body"));
        editor.destroy();
        return toBase64(Y.encodeStateAsUpdate(doc));
      });
  }, []);
  return (
    <main style={{ padding: 40, width: 560 }}>
      <Editor
        data-rte="s4-editor"
        className="min-h-[64px] [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:10px_12px] font-sans [font-size:14px] [line-height:21px]"
        placeholder="Write a comment…"
        aria-label="Write a comment"
        value={value}
        onChange={setValue}
        mentions={PEOPLE}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            setSent((s) => [...s, value]);
            setValue("");
          }
        }}
      />
      <button type="button" aria-label="Format text" onClick={(e) => openRichTextToolbar('[data-rte="s4-editor"]', e.currentTarget)}>
        +
      </button>
      <pre data-s4-value>{value}</pre>
      <pre data-s4-sent>{JSON.stringify(sent)}</pre>
    </main>
  );
}
