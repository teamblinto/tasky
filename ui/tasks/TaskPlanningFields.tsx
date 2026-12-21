"use client";

// Prototype components/views/TaskPlanningFields.jsx: the Sprint and Outcome
// fields after Department in task detail. Markup verbatim.
import { Fragment, type ReactNode } from "react";
import { SelectMenu } from "@/ui/SelectMenu";
import type { DtVals } from "./detailValues";

type Field = { show: true; value: string; label: string; filled: boolean; options: { id: string; name: string }[]; canEdit: boolean; set: (id: string) => void };

/**
 * Task detail fields after Department:
 * - Sprint (`v.dt.sprint`, lib/sprints.ts sprintField): the sprint it is or was
 *   in, or was out-of-sprint work of; while a sprint runs, a menu to pick it.
 * - Outcome (`v.dt.outcome`), on main tasks in a sprint: Yes or No, whether the
 *   sprint's outcome lists it.
 */

function FieldLabel({ icon, children, tight = false }: { icon: ReactNode; children: ReactNode; tight?: boolean }) {
  return (
    <span
      className="flex items-center [font-size:14px] [color:#6B7280] whitespace-nowrap min-w-0"
      style={{ gap: tight ? 8 : 10, letterSpacing: tight ? "-0.01em" : undefined }}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {icon}
      </svg>
      {children}
    </span>
  );
}

function PlanningField({ e, left, label, icon, field }: { e: { dt: DtVals }; left?: boolean; label: string; icon: ReactNode; field: Field }) {
  return (
    <div
      className="zt-task-field grid items-center [gap:8px] [min-height:34px]"
      style={{
        gridTemplateColumns: ((left ? e.dt.leftLabelW ?? e.dt.labelW : e.dt.labelW) ?? "") + " minmax(0, 1fr)",
      }}
    >
      <FieldLabel icon={icon}>{label}</FieldLabel>
      <div className="min-w-0 flex items-center">
        {field.canEdit ? (
          <SelectMenu
            className="zt-val [min-height:30px] max-w-full flex items-center [gap:8px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] [color:#111827] cursor-pointer text-left"
            label={label}
            value={field.value}
            options={field.options}
            onPick={field.set}
            placeholder={field.label}
            filled={field.filled}
          />
        ) : (
          <span className="text-[14px] truncate" style={{ color: field.filled ? "#111827" : "#9CA3AF" }}>
            {field.label}
          </span>
        )}
      </div>
    </div>
  );
}

export function TaskPlanningFields({ v: e }: { v: { dt: DtVals } }) {
  const { sprint, outcome } = e.dt;
  return (
    <Fragment>
      {sprint?.show && (
        <PlanningField
          e={e}
          left
          label="Sprint"
          field={sprint as Field}
          icon={
            <Fragment>
              <path d="M21 12a9 9 0 1 1-3-6.7" />
              <path d="M21 4v5h-5" />
              <path d="M12 8v4l3 2" />
            </Fragment>
          }
        />
      )}
      {outcome?.show && (
        <PlanningField
          e={e}
          left={!sprint?.show}
          label="Outcome"
          field={outcome as Field}
          icon={
            <Fragment>
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="5" />
              <circle cx="12" cy="12" r="1" />
            </Fragment>
          }
        />
      )}
    </Fragment>
  );
}

