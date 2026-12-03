"use client";

// Prototype components/views/SprintTaskTable.jsx: a sprint's tasks as a
// table, like a project's task list: Name · Assignee · Priority · Due date ·
// Department, grouped by status (To Do, In Progress, In Review, Blocked;
// Complete collapsed at the end) with counts. Clicking a row opens the task.
// Column widths follow the task lists (`--mt-cols`, globals.css).
import { Fragment, useState } from "react";
import { Avatar, type OpenRow } from "./SprintsView";

// Status chips and circles, as in the task lists (other statuses use their own color).
const STATUS_CHIP: Record<string, [string, string]> = {
  todo: ["#F3F4F6", "#374151"],
  progress: ["#E6F4FF", "#0060AD"],
  review: ["#FEF3C7", "#92400E"],
  blocked: ["#FEE2E2", "#B91C1C"],
  done: ["#DCFCE7", "#166534"],
};
/** A status chip's background and text colors. */
export const statusChip = (status: string, color?: string): [string, string] => STATUS_CHIP[status] || [(color || "#9CA3AF") + "20", color || "#374151"];
const STATUS_ORDER = ["todo", "progress", "review", "blocked"];
export const PRIORITY_COLOR: Record<string, string> = { Urgent: "#DC2626", High: "#F59E0B", Medium: "#8B5CF6", Normal: "#0091FF", Low: "#9CA3AF" };
// Department tags, as in the task lists (grey otherwise).
const DEPT_TAG: Record<string, [string, string]> = {
  Design: ["#F3E8FF", "#6B21A8"],
  Development: ["#E6F4FF", "#0060AD"],
  SEO: ["#DCFCE7", "#166534"],
  Content: ["#FEF3C7", "#92400E"],
  Marketing: ["#FCE7F3", "#9D174D"],
  Management: ["#F3F4F6", "#374151"],
};

const GRID = "grid [grid-template-columns:minmax(0,_1fr)_var(--mt-cols)] [gap:12px] items-center";

function TaskRowCells({ row }: { row: OpenRow }) {
  const chip = DEPT_TAG[row.dept];
  return (
    <div
      className={"zt-row h-[44px] box-border px-[20px] border-t border-solid border-x-0 border-b-0 border-[#F3F4F6] cursor-pointer " + GRID}
      role="button"
      tabIndex={0}
      onClick={row.open}
      onKeyDown={(ev) => (ev.key === "Enter" || ev.key === " ") && (ev.preventDefault(), row.open())}
    >
      <span className="min-w-0 flex items-center gap-[10px] pl-[26px]">
        <span
          className="shrink-0 w-[14px] h-[14px] box-border rounded-full"
          style={{ border: "2px solid " + row.statusColor, background: row.done ? row.statusColor : "transparent" }}
          aria-label={"Status: " + row.statusLabel}
          role="img"
        />
        <span className="truncate text-[14px]" style={{ color: row.done ? "#9CA3AF" : "#111827", textDecoration: row.done ? "line-through" : "none" }}>
          {row.name}
        </span>
      </span>
      <span className="flex" data-tip={row.assignee.name}>
        <Avatar person={row.assignee} size={24} />
      </span>
      <span className="flex items-center gap-[8px] text-[13px] text-[#374151] whitespace-nowrap">
        {row.priority ? (
          <Fragment>
            <svg width="14" height="14" viewBox="0 0 24 24" fill={PRIORITY_COLOR[row.priority] || "#9CA3AF"} stroke={PRIORITY_COLOR[row.priority] || "#9CA3AF"} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 21V4h11l-2 4 2 4H5" />
            </svg>
            {row.priority}
          </Fragment>
        ) : (
          <span className="text-[#C4C9D1]">—</span>
        )}
      </span>
      <span className="text-[13px] whitespace-nowrap truncate" style={{ color: row.overdue ? "#B91C1C" : "#374151", fontWeight: row.overdue ? 600 : 400 }}>
        {row.dueLabel || <span className="text-[#C4C9D1]">—</span>}
      </span>
      <span className="min-w-0 flex">
        {row.dept ? (
          <span className="h-[24px] px-[8px] rounded-[6px] inline-flex items-center text-[12px] font-semibold truncate" style={{ background: chip?.[0] || "#F3F4F6", color: chip?.[1] || "#374151" }}>
            {row.dept}
          </span>
        ) : (
          <span className="text-[13px] text-[#C4C9D1]">—</span>
        )}
      </span>
    </div>
  );
}

export function SprintTaskTable({ rows, emptyText }: { rows: OpenRow[]; emptyText: string }) {
  // Groups: the built-in statuses always (like the task lists), any other status
  // that has tasks before Complete (collapsed at first).
  const groups: { status: string; label: string; color?: string; rows: OpenRow[] }[] = [];
  const seen = new Set<string>();
  const add = (status: string, label: string, color?: string) => {
    if (seen.has(status)) return;
    seen.add(status);
    groups.push({ status, label, color, rows: rows.filter((r) => r.status === status) });
  };
  for (const s of STATUS_ORDER) {
    const sample = rows.find((r) => r.status === s);
    add(s, sample?.statusLabel || ({ todo: "To Do", progress: "In Progress", review: "In Review", blocked: "Blocked" } as Record<string, string>)[s], sample?.statusColor);
  }
  for (const r of rows) if (r.status !== "done") add(r.status, r.statusLabel, r.statusColor);
  add("done", "Complete", "#16A34A");
  const [closed, setClosed] = useState<Record<string, boolean>>({ done: true });

  return (
    <div className="border-t border-solid border-x-0 border-b-0 border-[#EEF0F3]">
      <div className={"h-[38px] box-border px-[20px] bg-[#FAFBFC] border-b border-solid border-x-0 border-t-0 border-[#EEF0F3] text-[12px] font-medium text-[#6B7280] " + GRID}>
        <span className="pl-[26px]">Name</span>
        <span>Assignee</span>
        <span>Priority</span>
        <span>Due date</span>
        <span>Department</span>
      </div>
      {!rows.length ? (
        <p className="m-0 px-[20px] py-[14px] text-[13px] text-[#9CA3AF]">{emptyText}</p>
      ) : (
        groups.map((g) => {
          const [bg, fg] = statusChip(g.status, g.color);
          const isOpen = !closed[g.status];
          return (
            <div key={g.status} className="border-b border-solid border-x-0 border-t-0 border-[#EEF0F3] last:border-b-0">
              <button
                type="button"
                className="zt-group w-full h-[44px] flex items-center gap-[10px] px-[20px] border-0 bg-transparent font-sans text-left cursor-pointer"
                aria-expanded={isOpen}
                onClick={() => setClosed({ ...closed, [g.status]: isOpen })}
              >
                <svg
                  className="shrink-0 transition-transform"
                  style={{ transform: isOpen ? "none" : "rotate(-90deg)" }}
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="#6B7280"
                  stroke="#6B7280"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M7 10l5 5 5-5z" />
                </svg>
                <span className="h-[24px] px-[8px] rounded-[6px] text-[12px] font-semibold flex items-center whitespace-nowrap" style={{ background: bg, color: fg }}>
                  {g.label}
                </span>
                <span className="text-[13px] text-[#6B7280] tabular-nums">{g.rows.length}</span>
              </button>
              {isOpen && g.rows.map((row) => <TaskRowCells key={row.id} row={row} />)}
            </div>
          );
        })
      )}
    </div>
  );
}
