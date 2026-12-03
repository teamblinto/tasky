"use client";

// The project page (/projects/{id}, /projects/{id}/notes): the toolbar's
// view switch (ui/tasks/ViewSwitch.tsx, prototype components/shared/ViewSwitch.jsx)
// and, below it, a placeholder where the task list and board come, or the
// project's notes (prototype NotesView with `pjn`, Phase 8).
import { NotesView } from "@/ui/notes/NotesView";
import type { Shell } from "@/ui/shell/types";
import { ViewSwitch } from "@/ui/tasks/ViewSwitch";

export function ProjectPage({ v }: { v: Shell }) {
  if (v.pjv.notesOn) return <NotesView v={v} nb={v.pjn} view={v.pjv} />;
  return (
    <main className="zt-page zt-page-tasklist grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]">
      <div className="flex flex-wrap items-center justify-between [gap:16px]">
        <div className="zt-filter-bar flex flex-wrap items-center [gap:8px] min-w-0">
          <ViewSwitch mt={v.pjv} pj={v.pjv} />
        </div>
      </div>
      <div className="flex grow items-center justify-center font-sans text-sm text-[#6B7280]" role="status" data-stub-page="project-tasks">
        This project&apos;s tasks aren&apos;t available yet.
      </div>
    </main>
  );
}
