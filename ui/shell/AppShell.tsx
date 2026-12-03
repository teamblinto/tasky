"use client";

// Prototype components/AppShell.jsx: the frame (sidebar, header, content)
// and the phone drawer, markup verbatim. Pages are stubs in Phase 2; each
// later phase replaces its stub with the real view.
import { Fragment, useCallback, useEffect, useState } from "react";
import { useIsMobile } from "@/ui/hooks/useIsMobile";
import { ProjectPage } from "@/ui/places/ProjectPage";
import { NotesView } from "@/ui/notes/NotesView";
import { NoteEditorDialog } from "@/ui/notes/NoteEditorDialog";
import { SharedNoteDialog } from "@/ui/notes/SharedNoteDialog";
import { NoteColorPopover, NoteMoreMenu, NoteProjectMenu } from "@/ui/notes/NoteMenus";
import { ProjectShareDialog } from "@/ui/places/ProjectShareDialog";
import { SpaceDialog } from "@/ui/places/SpaceDialog";
import { SpaceMenu } from "@/ui/places/SpaceMenu";
import { SpaceView } from "@/ui/places/SpaceView";
import { StatusEditorDialog } from "@/ui/places/StatusEditorDialog";
import { CreateTaskDialog } from "@/ui/tasks/CreateTaskDialog";
import { CreateTaskProjectMenu } from "@/ui/tasks/CreateTaskProjectMenu";
import { DatePickerPopover } from "@/ui/tasks/DatePickerPopover";
import { LinkMenu } from "@/ui/tasks/LinkMenu";
import { Dashboard } from "@/ui/tasks/Dashboard";
import { FilterPanel } from "@/ui/tasks/FilterPanel";
import { FilterPopover } from "@/ui/tasks/FilterPopover";
import { MyTasksOptionsMenu } from "@/ui/tasks/MyTasksOptionsMenu";
import { MyTasksView } from "@/ui/tasks/MyTasksView";
import { SubtaskMenu } from "@/ui/tasks/SubtaskMenu";
import { TaskMenu } from "@/ui/tasks/TaskMenu";
import { CommentMenu } from "@/ui/tasks/CommentMenu";
import { ConvertTaskDialog } from "@/ui/tasks/ConvertTaskDialog";
import { TaskDetailView } from "@/ui/tasks/TaskDetailView";
import { SettingsMenus } from "@/ui/settings/SettingsMenus";
import { SettingsView } from "@/ui/settings/SettingsView";
import { InboxView } from "@/ui/inbox/InboxView";
import { AllSprintsView } from "@/ui/sprints/AllSprintsView";
import { TimerSwitchDialog } from "@/ui/tasks/TimerControls";
import { LogTimeDialog } from "@/ui/time/LogTimeDialog";
import { TimeEntryEditor } from "@/ui/time/TimeEntryEditor";
import { TimesheetView } from "@/ui/time/TimesheetView";
import { TimesheetTaskPicker } from "@/ui/time/TimesheetTaskPicker";
import { WorkloadView } from "@/ui/time/WorkloadView";
import { WorkWeekPopover } from "@/ui/time/WorkWeekPopover";
import { TeamView } from "@/ui/time/TeamView";
import { Sidebar } from "./Sidebar";
import { Topbar } from "./Topbar";
import type { Shell } from "./types";
import { UndoToast } from "./UndoToast";
import { PAGE_TITLES } from "./viewModel";

/** Placeholder for a page a later phase builds (data-stub-page names it). */
function StubPage({ page }: { page: string }) {
  return (
    <div className="flex grow items-center justify-center font-sans text-sm text-[#6B7280]" role="status" data-stub-page={page}>
      {PAGE_TITLES[page as keyof typeof PAGE_TITLES] ?? "This page"} isn&apos;t available yet.
    </div>
  );
}

export function AppShell({ v: base, page }: { v: Omit<Shell, "mobileNav">; page: string }) {
  const isMobile = useIsMobile();
  const [navOpen, setNavOpen] = useState(false);
  const close = useCallback(() => setNavOpen(false), []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the drawer closes when the layout leaves phone width
    if (!isMobile) close();
  }, [isMobile, close]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- another page closes the drawer
  useEffect(close, [base.navigationKey, close]);
  const v: Shell = { ...base, mobileNav: { active: isMobile, open: isMobile && navOpen, openNavigation: () => setNavOpen(true), close } };
  const sidebarV: Shell = isMobile ? { ...v, collapsed: false, expandedSidebar: true, collapsedCls: "" } : v;
  return (
    <div>
      <div
        className="zt-app-shell relative [width:100vw] [height:100vh] box-border overflow-hidden flex flex-col [background:#FFFFFF] font-sans [color:#111827]"
        data-zt-root="1"
        onClick={v.closeMenus}
      >
        {v.mobileNav.open && (
          <button
            type="button"
            className="zt-navigation-backdrop"
            aria-label="Close navigation"
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              close();
            }}
          />
        )}
        {/* Desktop: the sidebar takes the full height on the left, the header
            sits above the page right of it. Phones and tablets: the sidebar
            is a drawer, so the header spans the full width. */}
        <div className="zt-app-body grow min-h-0 flex">
          <Sidebar v={sidebarV} />
          <div className="zt-app-main grow min-w-0 min-h-0 flex flex-col">
            <Topbar v={v} />
            <div className="zt-app-content grow min-w-0 min-h-0 flex flex-col" inert={v.mobileNav.open || undefined} aria-hidden={v.mobileNav.open || undefined}>
              <Dashboard v={v} />
              {v.space.show ? (
                <SpaceView v={v} />
              ) : v.mt.show ? (
                <MyTasksView v={v} />
              ) : v.dt.open && !v.dt.modal ? null : v.pjv.show ? (
                <ProjectPage v={v} />
              ) : v.nb.show ? (
                <NotesView v={v} nb={v.nb} />
              ) : v.sg.show ? (
                <SettingsView sg={v.sg} signOut={v.signOut} />
              ) : v.ib.pgInbox ? (
                <InboxView v={{ ...v.ib, cf: v.cf }} />
              ) : v.asp.show ? (
                <AllSprintsView asp={v.asp} />
              ) : v.ts.show ? (
                <TimesheetView ts={v.ts} />
              ) : v.wl.show ? (
                <WorkloadView wl={v.wl} weekOpen={v.wp.wkOpen} />
              ) : v.tp.show ? (
                <TeamView tp={v.tp} />
              ) : (
                !v.pgDash && <StubPage page={page} />
              )}
            </div>
          </div>
        </div>
        {/* The Notes page's and a project Notes tab's dialogs and menus (only one shows at a time). */}
        {[v.nb, v.pjn].map((nb, i) => (
          <Fragment key={i}>
            <NoteEditorDialog nb={nb} />
            <NoteMoreMenu v={v} nb={nb} />
            <NoteColorPopover v={v} nb={nb} />
            <NoteProjectMenu v={v} nb={nb} />
          </Fragment>
        ))}
        <SharedNoteDialog v={v} nb={v.nb} />
        {v.mm.open && <TaskMenu v={v} />}
        {v.dt.open && <TaskDetailView v={{ ...v, dt: v.dt }} />}
        {v.sm.open && <SubtaskMenu v={v} />}
        {v.convertTask.open && <ConvertTaskDialog v={v} />}
        {v.mt.optOpen && <MyTasksOptionsMenu v={v} />}
        {v.spm.open && <SpaceMenu v={v} />}
        {v.projectShare.open && <ProjectShareDialog v={v} />}
        {v.spx.open && <SpaceDialog v={v} />}
        {v.sed.open && <StatusEditorDialog v={{ ...v, sed: v.sed }} />}
        {v.ct.open && <CreateTaskDialog v={{ ...v, ct: v.ct }} />}
        {v.ct.open && v.ct.projOpen && <CreateTaskProjectMenu v={{ ...v, ct: v.ct }} />}
        {v.lkm.open && <LinkMenu v={{ ...v, lkm: v.lkm }} />}
        {v.cmm.open && <CommentMenu v={v} />}
        {v.fl.open && <FilterPanel v={v} />}
        {v.fp.open && <FilterPopover v={v} />}
        {v.dp.open && <DatePickerPopover v={{ ...v, dp: v.dp }} />}
        {v.ts.show && <TimesheetTaskPicker ts={v.ts} />}
        <WorkWeekPopover wp={v.wp} />
        <LogTimeDialog v={v} />
        <TimeEntryEditor v={v} />
        <TimerSwitchDialog v={v} />
        <SettingsMenus sg={v.sg} closeMenus={v.closeMenus} stop={v.stop} />
        <UndoToast />
      </div>
    </div>
  );
}
