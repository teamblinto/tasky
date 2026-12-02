"use client";

// Prototype components/shared/CommentAttachments.jsx. The paperclip button
// beside a comment composer is verbatim; picked files are kept nowhere yet,
// so the pending list (ComposerFiles) and a sent comment's files
// (CommentFiles) render nothing until Phase 7 builds files
// (parity/differences.md #26).
import { useRef, type ChangeEvent } from "react";

const PAPERCLIP = "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48";

/** Paperclip button beside a comment composer's "+" button. */
export function ComposerAttachButton({ d }: { d: { attachFiles: (e: ChangeEvent<HTMLInputElement>) => void; readOnly: boolean } }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} type="file" multiple hidden onChange={d.attachFiles} />
      <button
        className="zt-icon [width:30px] [height:30px] shrink-0 [border:0] [border-radius:8px] [background:transparent] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]"
        type="button"
        onClick={() => input.current?.click()}
        disabled={d.readOnly}
        aria-label="Attach file"
        data-tip="Attach file"
      >
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={PAPERCLIP} />
        </svg>
      </button>
    </>
  );
}

/** Files waiting to be sent with a comment (none until Phase 7). */
export function ComposerFiles({ d }: { d: { pendingFiles: never[] }; editor: string }) {
  if (!d.pendingFiles.length) return null;
  return null;
}

/** A sent comment's files (none until Phase 7). */
export function CommentFiles({ c }: { c: { files: never[] } }) {
  if (!c.files.length) return null;
  return null;
}
