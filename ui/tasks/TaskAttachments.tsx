"use client";

// Prototype components/shared/TaskAttachments.jsx: the Attachments section
// under Links (task detail and the Create task dialog). Markup verbatim.
// Files live in the private bucket: a card downloads /api/files/<id> (a
// file in the Create task dialog, not uploaded yet, its blob: URL).
import { Fragment, useRef, type ChangeEvent, type ReactNode } from "react";
import { attachmentKind } from "@/lib/files";
import { IconPaperclip } from "@/ui/icons";

export const FILE_ICONS: Record<"image" | "pdf" | "file", ReactNode> = {
  image: (
    <Fragment>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="2" />
      <path d="m21 16-5-5-9 9" />
    </Fragment>
  ),
  pdf: (
    <Fragment>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </Fragment>
  ),
  file: (
    <Fragment>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </Fragment>
  ),
};
export const FILE_COLORS: Record<"image" | "pdf" | "file", [string, string]> = {
  image: ["#F3E8FF", "#6B21A8"],
  pdf: ["#FEE2E2", "#991B1B"],
  file: ["#E6F4FF", "#0060AD"],
};

/** A file card's values (lib/files.ts fileSizeLabel; `url` downloads it). */
export type FileCard = { id: string; name: string; type: string; sizeLabel: string; url: string; remove: () => void };

type Data = { attachmentCount: string | number; attachments: FileCard[]; attach: (e: ChangeEvent<HTMLInputElement>) => void; readOnly: boolean };

export function TaskAttachments({ data, className = "" }: { data: Data; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const files = data.attachments || [];
  return (
    <div className={`flex flex-col [gap:8px] ${className}`}>
      <span className="[font-size:14px] font-semibold [color:#111827]">
        Attachments <span className="font-medium [color:#9CA3AF]">{data.attachmentCount}</span>
      </span>
      {files.length > 0 && (
        <div className="zt-link-grid grid [grid-template-columns:repeat(2,_minmax(0,_1fr))] [gap:8px]">
          {files.map((file) => {
            const kind = attachmentKind(file.type, file.name);
            const content = (
              <>
                <span
                  className="[width:32px] [height:32px] shrink-0 [border-radius:8px] flex items-center justify-center"
                  style={{ background: FILE_COLORS[kind][0], color: FILE_COLORS[kind][1] }}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {FILE_ICONS[kind]}
                  </svg>
                </span>
                <span className="min-w-0 flex flex-col [gap:1px]">
                  <span className="[font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{file.name}</span>
                  <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{file.sizeLabel}</span>
                </span>
              </>
            );
            const contentClass = "grow min-w-0 flex items-center [gap:10px] [padding:10px_6px_10px_12px] no-underline";
            return (
              <div key={file.id} className="zt-lkcard zt-lkdone flex items-center [gap:4px] [padding:0_6px_0_0] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FFFFFF]">
                <a className={contentClass} href={file.url} download={file.name} target="_blank" rel="noopener noreferrer">
                  {content}
                </a>
                <button
                  className="zt-icon [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#6B7280] flex items-center justify-center cursor-pointer [padding:0]"
                  type="button"
                  onClick={file.remove}
                  disabled={data.readOnly}
                  aria-label={`Remove ${file.name}`}
                  data-tip="Remove"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="m6 6 12 12M18 6 6 18" />
                  </svg>
                </button>
              </div>
            );
          })}
        </div>
      )}
      <input ref={input} type="file" multiple hidden onChange={data.attach} />
      <button
        className="zt-val [align-self:flex-start] [height:34px] flex items-center [gap:10px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:8px] [background:transparent] font-sans [font-size:14px] [color:#6B7280] cursor-pointer"
        type="button"
        onClick={() => input.current?.click()}
        disabled={data.readOnly}
      >
        <IconPaperclip />
        Attach file
      </button>
    </div>
  );
}
