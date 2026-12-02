"use client";

// Prototype components/shared/TaskAttachments.jsx: the Attachments section
// under Links (task detail and the Create task dialog). Markup verbatim.
// Uploads arrive with Phase 7 (files); until then the list is empty and
// "Attach file" opens the file picker but keeps nothing (parity/differences.md #26).
import { useRef, type ChangeEvent } from "react";
import { IconPaperclip } from "@/ui/icons";

type Data = { attachmentCount: string | number; attachments: never[]; attach: (e: ChangeEvent<HTMLInputElement>) => void; readOnly: boolean };

export function TaskAttachments({ data, className = "" }: { data: Data; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={`flex flex-col [gap:8px] ${className}`}>
      <span className="[font-size:14px] font-semibold [color:#111827]">
        Attachments <span className="font-medium [color:#9CA3AF]">{data.attachmentCount}</span>
      </span>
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
