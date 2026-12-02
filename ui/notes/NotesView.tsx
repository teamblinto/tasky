"use client";

// Prototype components/views/NotesView.jsx: the Notes page (`nb`, personal
// notes) and a project page's Notes view (`nb` = the project's notes,
// `view` = the page's Notes / List / Board switch). Markup, class strings
// and copy verbatim. The composer is a local editor; its text becomes the
// new note's document when it closes (architecture.md §7.2).
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Editor } from "@/ui/editor/Editor";
import { RichText } from "@/ui/RichText";
import type { Shell } from "@/ui/shell/types";
import { ViewSwitch, type ViewSwitchMt, type ViewSwitchPj } from "@/ui/tasks/ViewSwitch";
import { NoteColorButton, NoteFormatButton, NoteOptionsButton, NoteProjectButton, NoteSharedBadge, PinIcon } from "./NoteButtons";
import type { NoteVals } from "./notesValues";

type Col = NoteVals["sections"][number]["cols"][number];

/** Column count of .zt-note-grid at the current width (see globals.css breakpoints). */
function noteColumnCount() {
  if (typeof window === "undefined") return 3;
  if (window.matchMedia("(max-width: 767px)").matches) return 1;
  if (window.matchMedia("(max-width: 1023px)").matches) return 2;
  return 3;
}

function useNoteColumns() {
  const [n, setN] = useState(noteColumnCount);
  useEffect(() => {
    const update = () => setN(noteColumnCount());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return n;
}

/** Notes are dealt round-robin into 3 columns; re-deal them into `n` so they still read newest-first left to right. */
function regroupCols(cols: Col[], n: number): Col[] {
  if (cols.length === n) return cols;
  const all: Col["items"] = [];
  const rows = Math.max(0, ...cols.map((c) => c.items.length));
  for (let i = 0; i < rows; i++) cols.forEach((c) => i < c.items.length && all.push(c.items[i]));
  const out: Col[] = Array.from({ length: n }, () => ({ items: [] }));
  all.forEach((item, i) => out[i % n].items.push(item));
  return out;
}

/** In a project's Notes view the notes scroll below its view switch; the Notes page scrolls as a whole. */
function NotesScroll({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <div className="zt-scroll grow min-h-0 overflow-y-auto box-border [padding:0_4px_12px] flex flex-col [gap:20px]">{children}</div> : <>{children}</>;
}

export function NotesView({ v: e, nb, view = null }: { v: Shell; nb: NoteVals; view?: (ViewSwitchMt & ViewSwitchPj) | null }) {
  const noteCols = useNoteColumns();
  if (!nb.show) return null;
  return (
    <main
      className={
        view
          ? "zt-page zt-page-notes grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]"
          : "zt-page zt-page-notes zt-scroll grow min-h-0 overflow-y-auto box-border [padding:24px_32px_40px] flex flex-col [gap:20px]"
      }
      onClick={nb.mainClick}
    >
      {!!view && (
        // The task list toolbar's row (34px: its search field's height).
        <div className="[min-height:34px] flex flex-wrap items-center justify-between [gap:16px]">
          <div className="zt-filter-bar flex flex-wrap items-center [gap:8px] min-w-0">
            <ViewSwitch mt={view} pj={view} />
          </div>
        </div>
      )}
      <NotesScroll on={!!view}>
        {nb.linkError && (
          <p className="m-0 text-sm text-[#6B7280]" role="status">
            {nb.linkError}
          </p>
        )}
        <div
          className="zt-note-composer [align-self:center] [width:600px] [margin:8px_0_16px] box-border [border:1px_solid_#E0E3E7] [border-radius:8px] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(60,_64,_67,_0.3),_0_2px_6px_2px_rgba(60,_64,_67,_0.15)] flex flex-col"
          onClick={e.stop}
          style={{ background: nb.cBg }}
        >
          {!!nb.cClosed && (
            <button
              className="[height:48px] flex items-center [padding:0_16px] [border:0] [border-radius:10px] [background:transparent] font-sans [font-size:15px] font-medium [color:#6B7280] text-left [cursor:text]"
              type="button"
              onClick={nb.openComposer}
            >
              Take a note…
            </button>
          )}
          {!!nb.cOpen && (
            <Fragment>
              <div className="flex [align-items:flex-start] [gap:8px] [padding:10px_8px_0_16px]">
                <input
                  className="grow min-w-0 [height:32px] [border:0] [padding:0] font-sans [font-size:16px] font-semibold [color:#111827] [background:transparent] outline-none"
                  aria-label="Title"
                  value={nb.cTitle}
                  onChange={nb.cSetTitle}
                  placeholder="Title"
                />
                <NoteFormatButton onClick={nb.cFormat} />
                <NoteColorButton onClick={nb.cOpenColor} />
                <button
                  className="zt-kbtn [width:32px] [height:32px] [border:0] [border-radius:50%] [background:transparent] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]"
                  type="button"
                  onClick={nb.cTogglePin}
                  aria-label={nb.cPinLabel}
                  data-tip={nb.cPinLabel}
                >
                  <PinIcon size={18} fill={nb.cPinFill} />
                </button>
              </div>
              {/* New copy (differences.md): the note didn't reach the server; what was typed is kept. */}
              {!!nb.cError && (
                <p role="alert" className="mx-4 my-1 text-sm text-[#B91C1C]">
                  {nb.cError}
                </p>
              )}
              <Editor
                data-rte="note-composer"
                editorKey={nb.composerKey}
                className="[min-height:72px] max-h-[300px] overflow-y-auto [border:0] [padding:6px_16px] font-sans [font-size:14px] [line-height:21px] [color:#1F2937] [background:transparent] outline-none"
                aria-label="Note"
                value={nb.cBody}
                onChange={nb.cSetBody}
                uploadImage={nb.cUpload}
                autoFocus={true}
                placeholder="Take a note…"
              />
              {!!nb.cHasProject && (
                <span className="[align-self:flex-start] [margin:2px_16px_4px] [height:24px] flex items-center [gap:6px] [padding:0_10px] [border-radius:12px] [background:rgba(17,_24,_39,_0.06)] [font-size:12px] [color:#374151]">
                  {nb.cProject}
                </span>
              )}
              <div className="[height:44px] flex items-center justify-between [padding:0_8px]">
                <div className="flex items-center [gap:2px]">
                  {/* A project's own notes have no project to pick. */}
                  {!!nb.cOpenProject && <NoteProjectButton onClick={nb.cOpenProject} />}
                  <NoteOptionsButton onClick={nb.cOpenMore} />
                </div>
                <button
                  className="zt-cell [height:32px] [padding:0_16px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] font-medium [color:#111827] cursor-pointer"
                  type="button"
                  onClick={nb.cClose}
                >
                  Close
                </button>
              </div>
            </Fragment>
          )}
        </div>
        {nb.sections.map((t) => (
          <div key={t.label} className="flex flex-col [gap:10px] [margin-bottom:16px]">
            {!!t.showLabel && <span className="[padding-left:12px] [font-size:11px] font-semibold [letter-spacing:0.08em] [text-transform:uppercase] [color:#6B7280]">{t.label}</span>}
            <div className="zt-note-grid grid [grid-template-columns:repeat(3,_minmax(0,_1fr))] [gap:16px] items-start">
              {regroupCols(t.cols, noteCols).map((a, i) => (
                <div key={i} className="flex flex-col [gap:16px] min-w-0">
                  {a.items.map((r) => (
                    <div
                      key={r.id}
                      id={`zt-note-${r.id}`}
                      className="zt-kcard relative box-border [border-radius:8px] [background:#FFFFFF] [padding:14px_16px_4px] flex flex-col [gap:10px] [cursor:default]"
                      style={{ border: "1px solid " + r.border, background: r.bg }}
                      role="button"
                      tabIndex={0}
                      onClick={r.open}
                      onKeyDown={r.key}
                    >
                      <div className="flex [align-items:flex-start] [gap:8px]">
                        <span className="grow min-w-0 [font-size:17px] [line-height:24px] font-medium [color:#1F2937] [word-break:break-word]">{r.title}</span>
                        {nb.isShared(r.id) && (
                          <span className="[height:24px] flex items-center">
                            <NoteSharedBadge />
                          </span>
                        )}
                        <button
                          className={`[width:30px] [height:30px] shrink-0 [margin:-4px_-8px_0_0] [border:0] [border-radius:50%] [background:transparent] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0] zt-kbtn ${r.pinCls}`}
                          type="button"
                          onClick={r.togglePin}
                          aria-label={r.pinLabel}
                          data-tip={r.pinLabel}
                        >
                          <PinIcon size={17} fill={r.pinFill} />
                        </button>
                      </div>
                      {!!r.hasBody && (
                        <span className="[max-height:336px] overflow-hidden [font-size:14px] [line-height:22px] [color:#374151] [white-space:pre-wrap] [word-break:break-word]">
                          <RichText value={r.body} />
                        </span>
                      )}
                      {!!r.hasProject && (
                        <span className="[align-self:flex-start] [max-width:100%] [height:24px] box-border flex items-center [padding:0_10px] [border-radius:12px] [background:rgba(17,_24,_39,_0.06)] [font-size:12px] [color:#374151] whitespace-nowrap overflow-hidden text-ellipsis">
                          {r.project}
                        </span>
                      )}
                      {/* Tools show on hover; a project note's author avatar always shows. */}
                      <div className={(r.author ? "" : "zt-ktools ") + "[height:34px] flex items-center justify-between [margin:0_-10px]"}>
                        <div className={(r.author ? "zt-ktools " : "") + "flex items-center [gap:0]"}>
                          <NoteColorButton onClick={r.openColor} />
                          {!!r.openProject && <NoteProjectButton onClick={r.openProject} />}
                          <NoteOptionsButton onClick={r.openMore} />
                        </div>
                        {r.author ? (
                          <span className="flex items-center [gap:8px] min-w-0 [padding-right:6px]">
                            <span className="zt-ktools [font-size:11px] [color:#6B7280] whitespace-nowrap" data-tip={r.updatedTip || undefined}>
                              {r.updated}
                            </span>
                            <span
                              className="[width:22px] [height:22px] shrink-0 [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
                              style={{ background: r.author.bg, color: r.author.fg }}
                              role="img"
                              aria-label={r.authorTip}
                              data-tip={r.authorTip}
                            >
                              {r.author.ini}
                            </span>
                          </span>
                        ) : (
                          <span className="[font-size:11px] [color:#6B7280] [padding-right:6px]" data-tip={r.updatedTip || undefined}>
                            {r.updated}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ))}
        {!!nb.empty && (
          <div className="[padding:80px_0] flex flex-col items-center [gap:12px] [color:#9CA3AF] text-center">
            <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#D1D5DB" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 18h6M10 22h4" />
              <path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2Z" />
            </svg>
            <span className="[font-size:16px] [color:#6B7280]">{nb.emptyText}</span>
          </div>
        )}
      </NotesScroll>
    </main>
  );
}
