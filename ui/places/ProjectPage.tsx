"use client";

// The project page (/projects/{id}, /projects/{id}/notes): the toolbar's
// view switch (ui/tasks/ViewSwitch.tsx, prototype components/shared/ViewSwitch.jsx)
// and, below it, a placeholder where Phase 5 puts the task list and board
// and Phase 8 the project's notes (parity/differences.md).
import type { Shell } from "@/ui/shell/types";
import { ViewSwitch } from "@/ui/tasks/ViewSwitch";

export function ProjectPage({ v }: { v: Shell }) {
  return (
    <main className="zt-page zt-page-tasklist grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]">
      <div className="flex flex-wrap items-center justify-between [gap:16px]">
        <div className="zt-filter-bar flex flex-wrap items-center [gap:8px] min-w-0">
          <ViewSwitch mt={v.pjv} pj={v.pjv} />
        </div>
      </div>
      <div className="flex grow items-center justify-center font-sans text-sm text-[#6B7280]" role="status" data-stub-page={v.pjv.notesOn ? "project-notes" : "project-tasks"}>
        {v.pjv.notesOn ? "This project's notes aren't available yet." : "This project's tasks aren't available yet."}
      </div>
    </main>
  );
}
