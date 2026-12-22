"use client";

// Prototype components/shared/ViewSwitch.jsx: the view switch at the start of
// the task list toolbar (List / Board, saved per page type) and, on a project
// page, a separate "Notes" button first. Markup, class strings and copy
// verbatim. Used by the task list (MyTasksView) and the project page.
import { Fragment } from "react";

export type ViewId = "list" | "board" | "workflow";

/** The task list's view (the prototype's `v.mt`). */
export type ViewSwitchMt = {
  view: ViewId;
  setView: (view: ViewId) => void;
};

/** The project page's view values (the prototype's `v.pjv`). */
export type ViewSwitchPj = {
  show: boolean;
  notesOn: boolean;
  /** The Workflow view's button shows: the workflow is on, or this person can set one up. */
  workflow: boolean;
  pickNotes: () => void;
  pickView: (view: ViewId) => void;
};

const OPTS = [
  { id: "list" as const, label: "List view", icon: <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /> },
  {
    id: "board" as const,
    label: "Board view",
    icon: (
      <Fragment>
        <rect x="3" y="4" width="5" height="16" rx="1.5" />
        <rect x="10" y="4" width="5" height="11" rx="1.5" />
        <rect x="17" y="4" width="4" height="7" rx="1.5" />
      </Fragment>
    ),
  },
  {
    id: "workflow" as const,
    label: "Workflow view",
    icon: (
      <Fragment>
        <rect x="3" y="3" width="6" height="6" rx="1.5" />
        <rect x="15" y="15" width="6" height="6" rx="1.5" />
        <path d="M9 6h5a4 4 0 0 1 4 4v5" />
      </Fragment>
    ),
  },
];

/**
 * List / Board (and Workflow), and on a project page a separate Notes button
 * first. While the notes show, the views are unselected and take you back to
 * the tasks.
 */
export function ViewSwitch({ mt, pj }: { mt: ViewSwitchMt; pj?: ViewSwitchPj }) {
  const notesOn = !!(pj?.show && pj.notesOn);
  const current = notesOn ? "notes" : mt.view;
  const pick = (id: ViewId) => (notesOn ? pj?.pickView(id) : mt.setView(id));
  return (
    <Fragment>
      {!!pj?.show && (
        <button
          className="zt-btn shrink-0 [height:32px] box-border flex items-center [gap:6px] [padding:0_10px] [border-radius:8px] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
          style={{
            border: "1px solid " + (notesOn ? "#CCE7FF" : "#E5E7EB"),
            background: notesOn ? "#E6F4FF" : "#FFFFFF",
            color: notesOn ? "#0060AD" : "#374151",
            fontWeight: notesOn ? 500 : 400,
          }}
          type="button"
          onClick={() => !notesOn && pj?.pickNotes()}
          aria-pressed={notesOn}
          data-tip="This project's notes"
        >
          {/* Same icon as the header's Notes button. */}
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
            <path d="M14 3v6h6" />
            <path d="M8 13h8M8 17h5" />
          </svg>
          Notes
        </button>
      )}
      <span className="shrink-0 [height:32px] box-border flex items-center [gap:2px] [padding:2px] [border-radius:8px] [background:#F1F3F5]" role="group" aria-label="View">
        {OPTS.filter((o) => o.id !== "workflow" || (!!pj?.show && pj.workflow)).map((o) => {
          const on = current === o.id;
          return (
            <button
              key={o.id}
              className="[width:28px] [height:28px] flex items-center justify-center [padding:0] [border:0] [border-radius:6px] cursor-pointer"
              style={{ background: on ? "#FFFFFF" : "transparent", boxShadow: on ? "0 1px 2px rgba(17, 24, 39, 0.08)" : "none", color: on ? "#111827" : "#6B7280" }}
              type="button"
              onClick={() => !on && pick(o.id)}
              aria-pressed={on}
              aria-label={o.label}
              data-tip={o.label}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {o.icon}
              </svg>
            </button>
          );
        })}
      </span>
    </Fragment>
  );
}
