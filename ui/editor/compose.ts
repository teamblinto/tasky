// A local editor's HTML as a new document (architecture.md §7.2: the note
// composer is local; on close its text becomes the note's Y document, which
// note.create validates and derives from). Same schema as the editor, so
// the server's derivation reads it back unchanged.
import { Editor as TEditor } from "@tiptap/react";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { COLLAB_FIELD } from "./collab";
import { editorExtensions } from "./schema";

/** `html` as a base64 Y update with one "body" fragment. */
export function htmlToDocUpdate(html: string): string {
  const editor = new TEditor({ extensions: editorExtensions(), content: html || "", element: null });
  const doc = new Y.Doc();
  try {
    prosemirrorJSONToYXmlFragment(editor.schema, editor.getJSON(), doc.getXmlFragment(COLLAB_FIELD));
    const update = Y.encodeStateAsUpdate(doc);
    let bin = "";
    for (let i = 0; i < update.length; i += 0x8000) bin += String.fromCharCode(...update.subarray(i, i + 0x8000));
    return btoa(bin);
  } finally {
    editor.destroy();
    doc.destroy();
  }
}
