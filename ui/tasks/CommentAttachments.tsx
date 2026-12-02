"use client";

// Prototype components/shared/CommentAttachments.jsx, markup verbatim: the
// paperclip beside a comment composer, the files waiting to be sent with it
// (ComposerFiles, which also takes non-image files dropped or pasted into
// the editor: `zt-rte-files`), and a sent comment's files (CommentFiles):
// images as thumbnails that open the lightbox, others as cards that
// download. Pending files show from their blob: URL; sent ones from
// /api/files/<id>.
import { useEffect, useRef, type ChangeEvent } from "react";
import { FILE_COLORS, FILE_ICONS } from "./TaskAttachments";

const PAPERCLIP = "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48";

type Kind = "image" | "pdf" | "file";
/** A file row's values (TaskyModel.js:2467-2471 fileRow). */
export type FileRow = { id: string; name: string; sizeLabel: string; kind: Kind; url: string; thumb: string };

function FileIcon({ kind, size = 32 }: { kind: Kind; size?: number }) {
  return (
    <span
      className="shrink-0 [border-radius:8px] flex items-center justify-center"
      style={{ width: size, height: size, background: FILE_COLORS[kind][0], color: FILE_COLORS[kind][1] }}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {FILE_ICONS[kind]}
      </svg>
    </span>
  );
}

function FileText({ file }: { file: FileRow }) {
  return (
    <span className="min-w-0 flex flex-col [gap:1px]">
      <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{file.name}</span>
      <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{file.sizeLabel}</span>
    </span>
  );
}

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

type Pending = FileRow & { remove: (e?: { stopPropagation?: () => void }) => void };

/**
 * Files waiting to be sent with a comment, under the composer's editor.
 * Also takes non-image files dropped onto the editor (`editor` selector).
 */
export function ComposerFiles({ d, editor }: { d: { pendingFiles: Pending[]; addFiles: (files: FileList | File[]) => void }; editor: string }) {
  const add = useRef(d.addFiles);
  useEffect(() => {
    add.current = d.addFiles;
  });
  useEffect(() => {
    const onFiles = (event: Event) => {
      if ((event.target as Element | null)?.matches?.(editor)) add.current?.((event as CustomEvent<FileList>).detail);
    };
    document.addEventListener("zt-rte-files", onFiles);
    return () => document.removeEventListener("zt-rte-files", onFiles);
  }, [editor]);
  const files = d.pendingFiles || [];
  if (!files.length) return null;
  return (
    <div className="flex flex-wrap [gap:6px] [padding:4px_8px_0]" aria-label="Attached files" role="list">
      {files.map((file) => (
        <div
          key={file.id}
          role="listitem"
          className="zt-lkcard zt-lkdone min-w-0 [max-width:240px] flex items-center [gap:4px] [padding:0_4px_0_0] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FFFFFF]"
        >
          <span className="grow min-w-0 flex items-center [gap:8px] [padding:6px_4px_6px_8px]">
            {file.thumb ? (
              // eslint-disable-next-line @next/next/no-img-element -- a local blob: preview, as in the prototype
              <img src={file.thumb} alt="" className="[width:28px] [height:28px] shrink-0 [border-radius:6px] object-cover" />
            ) : (
              <FileIcon kind={file.kind} size={28} />
            )}
            <FileText file={file} />
          </span>
          <button
            className="zt-icon [width:24px] [height:24px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={file.remove}
            aria-label={`Remove ${file.name}`}
            data-tip="Remove"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * A sent comment's files, under its text: images as thumbnails (open in the
 * image viewer), other files as cards that download.
 */
export function CommentFiles({ c }: { c: { files: FileRow[] } }) {
  const files = c.files || [];
  if (!files.length) return null;
  const images = files.filter((file) => file.thumb);
  const others = files.filter((file) => !file.thumb);
  return (
    <div className="flex flex-col [gap:8px]">
      {images.length > 0 && (
        <div className="flex flex-wrap [gap:8px]">
          {images.map((file) => (
            <button
              key={file.id}
              type="button"
              className="[width:96px] [height:72px] [padding:0] [border:1px_solid_#EEF0F3] [border-radius:8px] overflow-hidden [background:#F9FAFB] cursor-zoom-in"
              data-lightbox={file.url}
              data-name={file.name}
              aria-label={`View ${file.name}`}
              data-tip={file.name}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a private file served by /api/files, as in the prototype */}
              <img src={file.thumb} alt="" className="w-full h-full object-cover" />
            </button>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="flex flex-wrap [gap:6px]">
          {others.map((file) => (
            <a
              key={file.id}
              className="zt-lkcard zt-lkdone min-w-0 [max-width:240px] flex items-center [gap:8px] [padding:6px_12px_6px_8px] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FFFFFF] no-underline"
              href={file.url}
              download={file.name}
              data-tip="Download"
            >
              <FileIcon kind={file.kind} size={28} />
              <FileText file={file} />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
