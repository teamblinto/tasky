"use client";

// Prototype components/views/SpaceView.jsx: a space's page (/spaces/{id}).
// Markup, class strings and copy verbatim.
import type { Shell } from "@/ui/shell/types";

export function SpaceView({ v: e }: { v: Shell }) {
  return (
    <main className="zt-page zt-page-space grow min-h-0 overflow-y-auto box-border px-[32px] pt-[24px] pb-[28px] flex flex-col gap-[16px]">
      <div className="flex items-baseline gap-[10px]">
        <h1 className="m-0 text-[20px] font-semibold tracking-[-0.01em] text-[#111827]">{e.space.name}</h1>
        <span className="text-[13px] text-[#6B7280]">
          {e.space.projects.length} {e.space.projects.length === 1 ? "project" : "projects"}
        </span>
      </div>
      {e.space.projects.length ? (
        <div className="zt-space-grid grid grid-cols-2 xl:grid-cols-3 gap-[16px]">
          {e.space.projects.map((t) => (
            <button className="zt-row flex items-center gap-[12px] rounded-[12px] border border-[#E5E7EB] bg-white p-[20px] text-left font-sans cursor-pointer" onClick={t.open} key={t.id}>
              <span className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-[10px] bg-[#E6F4FF] text-[#0060AD]">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <path d="M7 8h10M7 12h10M7 16h6" />
                </svg>
              </span>
              <span className="min-w-0 flex flex-col">
                <span className="truncate text-[15px] font-semibold text-[#111827]">{t.name}</span>
                {!!t.folder && <span className="truncate text-[12px] text-[#6B7280]">{t.folder}</span>}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="rounded-[12px] border border-[#E5E7EB] bg-white p-[40px] text-center text-[14px] text-[#6B7280]">No projects in this space yet.</div>
      )}
    </main>
  );
}
