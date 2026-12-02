"use client";

// A local-mode rich-text field with the prototype's RichTextEditor markup
// (components/shared/RichTextEditor.jsx): a contentEditable `.zt-rte` with
// the same role, ARIA, data-rte and placeholder. It holds HTML in the
// browser; the server sanitises it on save (lib/richText.ts). Formatting
// shortcuts, the toolbar and mentions arrive with Phase 6's local-mode
// editor (parity/differences.md #26); the description becomes a Y.Doc in
// Phase 8.
import { useLayoutEffect, useRef, type HTMLAttributes } from "react";

type Props = Omit<HTMLAttributes<HTMLDivElement>, "onChange"> & {
  value?: string;
  onChange?: (html: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** Re-reads `value` into the field when it changes (a new draft). */
  editorKey?: string;
  readOnly?: boolean;
  "data-rte"?: string;
};

/** Empty: no text and no image or rule left. */
function emptyHtml(el: HTMLElement): boolean {
  return !(el.textContent || "").replace(/[​ ]/g, "").trim() && !el.querySelector("img, hr");
}

export function RichTextEditor({ value = "", onChange, placeholder, autoFocus, editorKey, id, className = "", readOnly = false, ...rest }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.innerHTML = value;
    el.classList.toggle("is-empty", emptyHtml(el));
    last.current = value;
    if (autoFocus) {
      el.focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new editor (key) reloads the value
  }, [editorKey]);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (value === last.current) return;
    if (document.activeElement !== el || !value) {
      el.innerHTML = value;
      el.classList.toggle("is-empty", emptyHtml(el));
    }
    last.current = value;
  }, [value]);
  const input = () => {
    const el = ref.current;
    if (!el || readOnly) return;
    let html = emptyHtml(el) ? "" : el.innerHTML;
    if (html && !/<[a-z][^>]*>/i.test(html)) html = `<p>${html}</p>`;
    last.current = html;
    el.classList.toggle("is-empty", !html);
    onChange?.(html);
  };
  return (
    <div
      {...rest}
      id={id}
      ref={ref}
      contentEditable={!readOnly}
      suppressContentEditableWarning={true}
      role="textbox"
      aria-multiline="true"
      aria-label={rest["aria-label"] || placeholder || "Rich text"}
      data-rte={readOnly ? undefined : id || rest["data-rte"] || "editor"}
      aria-readonly={readOnly}
      data-placeholder={placeholder}
      className={`zt-rte relative ${className}`}
      onInput={input}
      aria-haspopup="listbox"
    />
  );
}
