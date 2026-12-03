"use client";

// Prototype components/SearchDialog.jsx: the header search's results, under
// the field. Markup, classes and copy verbatim.
import { Fragment, useEffect, useLayoutEffect, useState } from "react";
import type { SearchRow } from "@/lib/search";
import type { SearchView } from "./searchValues";

function HighlightMatch({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return text;
  return (
    <Fragment>
      {text.slice(0, at)}
      <mark className="rounded-[3px] bg-[#FEF3C7] p-0 text-[#111827]">{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </Fragment>
  );
}

function SearchResultIcon({ row, color }: { row: SearchRow; color: string }) {
  return (
    <span className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] bg-[#F3F4F6] text-[#6B7280]">
      {row.task ? (
        <span
          className="h-[12px] w-[12px] rounded-full border-2 border-solid"
          style={{ borderColor: color, background: row.task.status === "done" ? color : "transparent" }}
        />
      ) : (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {row.kind === "Project" ? (
            <Fragment>
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <path d="M7 8h10M7 12h10M7 16h6" />
            </Fragment>
          ) : (
            <Fragment>
              <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
              <path d="M14 3v5h5M9 13h6M9 17h4" />
            </Fragment>
          )}
        </svg>
      )}
    </span>
  );
}

const initials = (name: string) =>
  (name || "?")
    .trim()
    .split(/\s+/)
    .map((w) => w.charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase();

export function SearchDialog({ s, collapsed }: { s: SearchView; collapsed: boolean }) {
  const query = s.query.trim();
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // Anchored under the header field; follows it on resize and when the sidebar folds.
  useLayoutEffect(() => {
    if (!s.open) return;
    const place = () => {
      const r = document.querySelector('input[aria-label="Search"]')?.closest("[data-global-search]")?.getBoundingClientRect();
      if (r) setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - 568)), top: r.bottom + 8 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [s.open, collapsed, query]);
  useEffect(() => {
    if (s.open) document.getElementById(`search-result-${s.index}`)?.scrollIntoView({ block: "nearest" });
  }, [s.index, s.open, query]);
  if (!s.open) return null;
  let n = 0;
  const empty = !s.results.some((g) => g.rows.length);
  return (
    <div
      data-global-search={true}
      role="listbox"
      id="global-search-results"
      aria-label="Search results"
      className="fixed z-[80] flex w-[560px] flex-col overflow-hidden rounded-[12px] border border-solid border-[#E5E7EB] bg-white font-sans shadow-[0_16px_40px_rgba(17,24,39,0.16)]"
      style={{ ...pos, visibility: pos ? "visible" : "hidden" }}
    >
      <div className="zt-scroll flex max-h-[440px] flex-col overflow-y-auto p-[6px]">
        {s.results.map((g) => (
          <section key={g.label}>
            <div className="flex items-center justify-between px-[10px] pb-[6px] pt-[10px]">
              <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#6B7280]">{g.label}</span>
              <span className="text-[11px] text-[#9CA3AF]">{g.total > g.rows.length ? `Showing ${g.rows.length} of ${g.total}` : g.total}</span>
            </div>
            {g.rows.map((row) => {
              const i = n++;
              const person = row.task ? s.person(row.task) : null;
              return (
                <button
                  id={`search-result-${i}`}
                  type="button"
                  role="option"
                  aria-selected={i === s.index}
                  onMouseEnter={() => s.hover(i)}
                  onClick={() => s.pick(row)}
                  className="zt-sres flex min-h-[48px] w-full cursor-pointer items-center gap-[12px] rounded-[8px] border-0 px-[10px] py-[6px] text-left"
                  style={{ background: i === s.index ? "#F1F5F9" : "transparent" }}
                  key={row.key}
                >
                  <SearchResultIcon row={row} color={row.task ? s.statusColor(row.task) : "#9CA3AF"} />
                  <span className="flex min-w-0 grow flex-col gap-[2px]">
                    <span className="truncate text-[14px] font-medium text-[#111827]">
                      <HighlightMatch text={row.title} query={query} />
                    </span>
                    <span className="truncate text-[12px] text-[#6B7280]">{row.kind === "Note" ? <HighlightMatch text={row.sub} query={query} /> : row.sub}</span>
                  </span>
                  {person && (
                    <span
                      data-tip={person.name}
                      className="flex h-[24px] w-[24px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#DBEAFE] text-[9px] font-bold text-[#1E40AF]"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- avatar URLs are the person's own, as elsewhere in the app */}
                      {person.image ? <img src={person.image} alt="" className="h-full w-full object-cover" /> : initials(person.name)}
                    </span>
                  )}
                </button>
              );
            })}
          </section>
        ))}
        {empty && (
          <div className="flex flex-col items-center gap-[4px] px-[16px] py-[36px] text-center">
            <span className="text-[14px] font-semibold text-[#111827]">No results for “{s.query}”</span>
            <span className="text-[13px] text-[#6B7280]">Try a different word, or check the spelling.</span>
          </div>
        )}
      </div>
    </div>
  );
}
