"use client";

// Prototype components/views/NoteEditorDialog.jsx: a personal note's or a
// project note's editor. Markup, class strings and copy verbatim. The body
// is the note's shared document (collab mode, architecture.md §7.2); the
// title is a plain draft, saved on blur. One message slot (`textError`)
// shows the title draft's error or the document's connection notice (§7.9).
import { CollabEditor } from "@/ui/editor/CollabEditor";
import { useCollabNotice } from "@/ui/editor/collab";
import { NoteColorButton, NoteFormatButton, NoteOptionsButton, NoteProjectButton, NoteSharedBadge, PinIcon } from "./NoteButtons";
import type { NoteVals } from "./notesValues";

export function NoteEditorDialog({ nb }: { nb: NoteVals }) {
  const notice = useCollabNotice(nb.eDoc || undefined);
  if (!nb.editOpen) return null;
  const textError = nb.textError || notice;
  return (
    <>
      <div className="absolute [inset:0] [z-index:46] [background:rgba(17,_24,_39,_0.28)]" onClick={nb.closeEdit} />
      <div
        className="zt-fluid-dialog zt-modal absolute [left:50%] [top:clamp(16px,_calc(100%_-_676px),_120px)] [transform:translateX(-50%)] [z-index:47] [width:600px] [max-height:min(660px,_calc(100%_-_32px))] box-border [border-radius:12px] [box-shadow:0_24px_64px_rgba(17,_24,_39,_0.18)] flex flex-col overflow-hidden font-sans"
        style={{ border: "1px solid " + nb.eBorder, background: nb.eBg }}
        role="dialog"
        aria-modal="true"
        aria-label="Edit note"
        onClick={nb.editBg}
      >
        <div className="flex [align-items:flex-start] [gap:8px] [padding:16px_12px_0_20px]">
          <input
            className="grow min-w-0 [height:36px] [border:0] [padding:0] font-sans [font-size:20px] font-semibold [color:#111827] [background:transparent] outline-none"
            aria-label="Title"
            value={nb.eTitle}
            onChange={nb.eSetTitle}
            onBlur={nb.saveTitle}
            placeholder="Title"
          />
          <button
            className="zt-kbtn [width:32px] [height:32px] [border:0] [border-radius:50%] [background:transparent] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]"
            type="button"
            onClick={nb.eTogglePin}
            aria-label={nb.ePinLabel}
            data-tip={nb.ePinLabel}
          >
            <PinIcon size={18} fill={nb.ePinFill} />
          </button>
        </div>
        {textError && (
          <p role="alert" className="mx-5 my-2 text-sm text-[#B91C1C]">
            {textError}
          </p>
        )}
        <CollabEditor
          key={nb.eDoc}
          name={nb.eDoc}
          kind="note"
          html={nb.eHtml}
          data-rte="note-editor"
          className="zt-scroll grow [min-height:240px] overflow-y-auto [border:0] [padding:8px_20px] font-sans [font-size:15px] [line-height:24px] [color:#1F2937] [background:transparent] outline-none"
          aria-label="Note"
          uploadImage={nb.eUpload}
          autoFocus={true}
          placeholder="Note"
        />
        <div className="flex items-center justify-between [gap:8px] [padding:0_20px_4px]">
          {!!nb.eHasProject && (
            <span className="[height:24px] flex items-center [padding:0_10px] [border-radius:12px] [background:rgba(17,_24,_39,_0.06)] [font-size:12px] [color:#374151]">{nb.eProject}</span>
          )}
          {/* A project note: who added it. */}
          {!!nb.eAuthor && (
            <span className="min-w-0 flex items-center [gap:6px] [font-size:12px] [color:#6B7280]">
              <span
                className="[width:20px] [height:20px] shrink-0 [border-radius:50%] font-sans [font-size:9px] font-bold flex items-center justify-center"
                style={{ background: nb.eAuthor.bg, color: nb.eAuthor.fg }}
                aria-hidden="true"
              >
                {nb.eAuthor.ini}
              </span>
              <span className="whitespace-nowrap overflow-hidden text-ellipsis">{"Added by " + nb.eAuthor.name}</span>
            </span>
          )}
          <span className="[margin-left:auto] flex items-center [gap:8px]">
            {!!nb.eShared && <NoteSharedBadge />}
            <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap" data-tip={nb.eUpdatedTip}>
              {"Edited " + nb.eUpdated}
            </span>
          </span>
        </div>
        <div className="[height:48px] shrink-0 flex items-center justify-between [padding:0_12px]">
          <div className="flex items-center [gap:2px]">
            <NoteFormatButton onClick={nb.eFormat} />
            <NoteColorButton onClick={nb.eOpenColor} />
            {!!nb.eOpenProject && <NoteProjectButton onClick={nb.eOpenProject} />}
            <NoteOptionsButton onClick={nb.eOpenMore} />
          </div>
          <button
            className="zt-cell [height:32px] [padding:0_16px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] font-medium [color:#111827] cursor-pointer"
            type="button"
            onClick={nb.closeEdit}
          >
            Close
          </button>
        </div>
      </div>
    </>
  );
}
