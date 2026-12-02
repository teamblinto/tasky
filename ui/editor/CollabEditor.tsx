"use client";

// A collab-mode <Editor> for one document (architecture.md §7): opens the
// shared binding (ui/editor/collab.ts) and, until the first sync, shows the
// row's stored HTML read-only in the same markup, so the field never flashes
// empty. Read-only once access is lost (4403) or the document is too large
// (4413). Give it `key={name}`: a new document is a new editor.
import { useEffect, useState, type ComponentProps } from "react";
import { collabBinding, useCollabState, type CollabBinding } from "./collab";
import { Editor } from "./Editor";

type Props = Omit<ComponentProps<typeof Editor>, "value" | "onChange" | "editorKey" | "collab"> & {
  /** `ws:<workspace>:task|note:<id>`. */
  name: string;
  kind: "note" | "description";
  /** The stored HTML, shown until the document has synced. */
  html: string;
};

export function CollabEditor({ name, kind, html, readOnly = false, autoFocus, ...rest }: Props) {
  const [binding, setBinding] = useState<CollabBinding | null>(null);
  useEffect(() => {
    const b = collabBinding(name, kind);
    const release = b.retain();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the binding opens a socket, so it is made after commit, not during render
    setBinding(b);
    return release;
  }, [name, kind]);
  const { state } = useCollabState(binding);
  const [live, setLive] = useState(false);
  if (binding && state === "synced" && !live) setLive(true);

  if (!binding || !live) return <Editor {...rest} value={html} readOnly data-collab-state={binding ? state : "connecting"} />;
  const lost = state === "forbidden" || state === "tooLarge";
  return <Editor {...rest} key="live" collab={binding} autoFocus={autoFocus} readOnly={readOnly || lost} data-collab-state={state} />;
}
