"use client";

// Prototype components/views/SharedNoteDialog.jsx: someone else's shared
// note, read-only (O9). No socket: it is read again when the note changes
// (architecture.md §7.4). Markup, class strings and copy verbatim.
import { RichText } from "@/ui/RichText";
import type { Shell } from "@/ui/shell/types";
import type { NoteVals } from "./notesValues";

export function SharedNoteDialog({ v: e, nb }: { v: Shell; nb: NoteVals }) {
  const t = nb.sharedNote;
  if (!t) return null;
  return (
    <>
      <div className="absolute inset-0 z-[46] bg-[rgba(17,24,39,0.28)]" onClick={nb.closeSharedNote} />
      <section
        className="zt-fluid-dialog zt-modal absolute left-1/2 top-[120px] -translate-x-1/2 z-[47] w-[600px] h-[360px] max-w-[calc(100%-32px)] max-h-[calc(100%-144px)] rounded-xl border border-[#E0E3E7] bg-white shadow-[0_24px_64px_rgba(17,24,39,0.18)] flex flex-col overflow-hidden font-sans"
        role="dialog"
        aria-modal="true"
        aria-label="Shared note"
        data-initial-focus="container"
        onClick={e.stop}
        onKeyDown={(n) => {
          if (n.key === "Escape") {
            // preventDefault: document listeners (the shell's Escape order) skip it.
            n.preventDefault();
            n.stopPropagation();
            nb.closeSharedNote();
          }
        }}
      >
        <div className="shrink-0 flex items-start justify-between gap-4 px-5 pt-5 pb-2">
          <h2 className="m-0 min-w-0 break-words text-[20px] leading-7 font-semibold text-[#111827]">{t.note?.title || "Shared note"}</h2>
          <span className="shrink-0 flex items-center gap-1.5 pt-1 text-[12px] text-[#6B7280]">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="11" width="14" height="10" rx="2" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
            View Only
          </span>
        </div>
        <div className="zt-scroll grow min-h-0 overflow-y-auto px-5 py-2 text-[15px] leading-6 text-[#1F2937]">
          {t.loading && <p role="status">Loading note…</p>}
          {t.error && <p role="status">{t.error}</p>}
          {t.note && <RichText value={t.note.body} />}
        </div>
        <div className="shrink-0 h-12 flex items-center justify-end px-3">
          <button
            className="zt-cell h-8 px-4 border-0 rounded-md bg-transparent font-sans text-[14px] font-medium text-[#111827] cursor-pointer"
            type="button"
            onClick={nb.closeSharedNote}
          >
            Close
          </button>
        </div>
      </section>
    </>
  );
}
