"use client";

// Prototype components/views/ProjectShareDialog.jsx: who can open a
// project, folder or space. Markup, class strings and copy verbatim. Escape
// closes it through WorkspaceApp's Escape chain.
import { InfoTip } from "@/ui/InfoTip";
import type { Shell } from "@/ui/shell/types";

type Open = Extract<Shell["projectShare"], { open: true }>;

export function ProjectShareDialog({ v: e }: { v: Shell }) {
  const t = e.projectShare as Open;
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={t.close}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-share-title"
        className="zt-fluid-dialog w-[440px] max-w-[calc(100%-32px)] max-h-[80vh] flex flex-col rounded-xl border border-solid border-[#E5E7EB] bg-white font-sans shadow-[0_16px_48px_rgba(17,24,39,0.16)]"
        onClick={(n) => n.stopPropagation()}
      >
        <header className="flex items-center justify-between px-5 py-4 border-0 border-b border-solid border-[#EEF0F3]">
          <span className="flex min-w-0 items-center gap-1">
            <h2 id="project-share-title" className="m-0 text-[16px] font-semibold text-[#111827]">
              Share {t.name}
            </h2>
            <InfoTip
              text={
                `Ticked people can view and work on all tasks in this ${t.what || "project"}` +
                (t.what && t.what !== "project" ? " (every project in it)" : "") +
                ". Members and managers have access by default, guests only once you add them. Only the owner can take a manager off, and the owner always has access."
              }
            />
          </span>
          <button
            type="button"
            className="zt-icon flex h-7 w-7 items-center justify-center rounded-md border-0 bg-transparent text-[#6B7280] cursor-pointer"
            aria-label="Close sharing"
            onClick={t.close}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
        <div className="zt-scroll min-h-0 overflow-y-auto px-3 pt-2 pb-3">
          {!t.people.length && <p className="m-0 px-2 py-2.5 text-[13px] text-[#9CA3AF]">No one else is in this workspace yet.</p>}
          {t.people.map((n) => (
            <button
              type="button"
              role="checkbox"
              aria-checked={n.checked}
              disabled={n.disabled}
              title={n.tip || undefined}
              onClick={n.toggle}
              className="zt-opt flex w-full items-center gap-3 rounded-lg border-0 bg-transparent px-2 py-2.5 text-left font-sans cursor-pointer disabled:cursor-default"
              key={n.uid}
            >
              {n.photo ? (
                // eslint-disable-next-line @next/next/no-img-element -- a remote avatar URL, sized like the prototype's
                <img src={n.photo} alt="" className="h-8 w-8 rounded-full" />
              ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#E6F4FF] text-[12px] font-semibold text-[#0060AD]">{n.name?.slice(0, 1).toUpperCase()}</span>
              )}
              <span className="min-w-0 grow">
                <span className="block truncate text-[14px] text-[#111827]">{n.name}</span>
                <span className="block truncate text-[12px] text-[#6B7280]">
                  {n.note ? `${n.roleLabel} · ${n.note}` : n.always ? `${n.roleLabel} · Always has access` : `${n.roleLabel} · ${n.email}`}
                </span>
              </span>
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border border-solid ${n.checked ? "border-[#0070C9] bg-[#0070C9] text-white" : "border-[#D1D5DB] bg-white"}`}
              >
                {n.checked && (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                    <path d="m5 12 4 4L19 6" />
                  </svg>
                )}
              </span>
            </button>
          ))}
        </div>
        <footer className="flex justify-end gap-2 border-0 border-t border-solid border-[#EEF0F3] px-5 py-4">
          <button type="button" className="zt-btn h-9 rounded-lg border border-solid border-[#E5E7EB] bg-white px-4 font-sans text-[13px] text-[#374151] cursor-pointer" onClick={t.close}>
            Cancel
          </button>
          <button
            type="button"
            className="h-9 rounded-lg border-0 bg-[#0070C9] px-4 font-sans text-[13px] font-semibold text-white cursor-pointer hover:bg-[#0063B3]"
            onClick={t.save}
          >
            Save
          </button>
        </footer>
      </section>
    </div>
  );
}
