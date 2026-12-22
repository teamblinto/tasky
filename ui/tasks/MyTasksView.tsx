"use client";

// Prototype components/views/MyTasksView.jsx: the task list and board of My
// Tasks, Managed by Me and a project page (one view-model, `v.mt`), with the
// toolbar (view switch, Group, Filter, Subtasks, show completed, search,
// Create task), the Subtasks mode menu, board cards and the inline add.
// Markup, class strings and copy verbatim.
import { Fragment, useEffect, useRef, useState } from "react";
import {
  IconAddDepartment,
  IconCalendar5,
  IconCalendar6,
  IconCalendar7,
  IconCalendar8,
  IconCaretDown,
  IconCheck8,
  IconCheckCircle,
  IconChevronDown10,
  IconClose,
  IconFilter,
  IconFlag,
  IconFlag5,
  IconLayers,
  IconMoreHorizontal,
  IconMoreHorizontal4,
  IconMytasksview,
  IconMytasksview2,
  IconMytasksview3,
  IconPlus4,
  IconPlus5,
  IconSearch5,
  IconSubtask,
  IconSubtask2,
  IconSubtask3,
  IconSubtasksDone,
} from "@/ui/icons";
import { ViewSwitch } from "@/ui/tasks/ViewSwitch";
import { RunChip } from "@/ui/runs/RunChip";
import { WorkflowSetup } from "@/ui/tasks/WorkflowSetup";
import type { MtGroup, MtRow, MtSubMode, MtVals, MyTasksViewVals } from "@/ui/tasks/mtTypes";

/**
 * Subtasks icon in the task list toolbar: a small menu to show subtasks
 * collapsed (default), expanded under their task, or as separate rows. The
 * button shows the mode's name when it isn't the default; "Reset" in the
 * menu header goes back to Collapsed (like the filter panel).
 */
function SubtaskModeMenu({ mt, closeMenus }: { mt: MtVals; closeMenus?: () => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", keys, true);
    };
  }, [open]);
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      // Like the Group menu: close and hand focus back to the toolbar button.
      event.preventDefault();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[to]?.focus();
  };
  const current = mt.subModes.find((m) => m.checked);
  const choose = (m: MtSubMode | undefined) => {
    m?.pick();
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div className="relative shrink-0 flex" ref={wrap}>
      <button
        ref={button}
        className="zt-icon [min-width:28px] [height:28px] [border:0] [border-radius:6px] flex items-center justify-center [gap:6px] cursor-pointer font-sans [font-size:13px] font-medium whitespace-nowrap"
        style={{
          background: open && !mt.subsOn ? "#F3F4F6" : mt.subsBg,
          color: mt.subsFg,
          padding: mt.subsOn ? "0 10px 0 8px" : "0",
        }}
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          // One menu at a time: close any app menu that's open.
          if (!open) closeMenus?.();
          setOpen(!open);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={"Subtasks: " + (current?.label ?? "")}
        data-tip={"Subtasks: " + (current?.label ?? "")}
      >
        <IconSubtask />
        {mt.subsOn && current?.label}
      </button>
      {open && (
        <div
          className="zt-popover absolute [left:0] [top:calc(100%_+_6px)] [z-index:60] [width:264px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
          role="menu"
          aria-label="Subtasks"
          onKeyDown={move}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-center justify-between [gap:8px] [padding:2px_2px_2px_10px]">
            <span className="[font-size:11px] font-semibold [color:#6B7280] [text-transform:uppercase] [letter-spacing:0.05em]">
              Subtasks
            </span>
            <button
              className="zt-cell [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#0070C9] cursor-pointer"
              type="button"
              role="menuitem"
              onClick={() => choose(mt.subModes.find((m) => m.id === "collapsed"))}
            >
              Reset
            </button>
          </div>
          {mt.subModes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={m.checked}
              className="zt-opt w-full flex items-start [gap:10px] [padding:8px_10px] [border:0] [border-radius:8px] text-left cursor-pointer font-sans"
              style={{ background: m.checked ? "#F0F7FF" : "transparent" }}
              onClick={() => choose(m)}
            >
              <span className="grow min-w-0 flex flex-col [gap:2px]">
                <span className="[font-size:13px] font-medium [color:#111827]">
                  {m.label}
                  {m.id === "collapsed" && (
                    <span className="[margin-left:6px] font-normal [color:#9CA3AF]">(default)</span>
                  )}
                </span>
                <span className="[font-size:12px] [color:#6B7280]">{m.desc}</span>
              </span>
              {m.checked && <IconCheck8 />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const flagPath = "M5 21V4h11l-2 4 2 4H5";
const subPaths = (
  <Fragment>
    <path d="M6 4v8a4 4 0 0 0 4 4h9" />
    <path d="m15 12 4 4-4 4" />
  </Fragment>
);

/** Column / group title: same flag, avatar, chip or plain label as the list. */
function GroupTitle({ t }: { t: MtGroup }) {
  return (
    <Fragment>
      {!!t.hasFlag && <IconMytasksview fill={t.flag} stroke={t.flag} d={flagPath} />}
      {!!t.hasAv && (
        <span
          className="[width:22px] [height:22px] shrink-0 [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
          style={{ background: t.avBg, color: t.avFg }}
          aria-hidden="true"
        >
          {t.avIni}
        </span>
      )}
      {!!t.chip && (
        <span
          className="min-w-0 [height:24px] [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold flex items-center whitespace-nowrap overflow-hidden text-ellipsis"
          style={{ background: t.bg, color: t.fg }}
        >
          {t.label}
        </span>
      )}
      {!!t.plain && (
        <span
          className="min-w-0 [font-size:13px] font-semibold whitespace-nowrap overflow-hidden text-ellipsis"
          style={{ color: t.fg }}
        >
          {t.label}
        </span>
      )}
      {!!t.hasNote && (
        <span className="min-w-0 [font-size:12px] [color:#9CA3AF] whitespace-nowrap overflow-hidden text-ellipsis">
          {t.note}
        </span>
      )}
    </Fragment>
  );
}

type BoardCardProps = {
  a: MtRow;
  e: MyTasksViewVals;
  drag: boolean;
  hideStatus: boolean;
  dragging: boolean;
  onDragStart: (event: React.DragEvent, id: string) => void;
  onDragEnd: () => void;
};

/**
 * One task card on the board. Open subtasks are their own cards right under
 * their task, indented 16px per level (like the list's rows).
 */
function BoardCard({ a, e, drag, hideStatus, dragging, onDragStart, onDragEnd }: BoardCardProps) {
  return (
    <div
      className="zt-tcard zt-bcard shrink-0 box-border flex flex-col [gap:8px] [padding:10px_10px_8px] [border:1px_solid_#EEF0F3] [border-radius:10px] [background:#FFFFFF] font-sans cursor-pointer [transition:box-shadow_0.12s_ease,_opacity_0.12s_ease]"
      style={{ opacity: dragging ? 0.45 : 1, marginLeft: Math.min(a.depth || 0, 4) * 16 }}
      data-task-id={a.id}
      data-task-depth={a.depth || 0}
      role="button"
      tabIndex={0}
      onClick={a.open}
      onKeyDown={a.key}
      draggable={drag && !a.readOnly && !a.renaming}
      onDragStart={(r) => onDragStart(r, a.id)}
      onDragEnd={onDragEnd}
    >
      <span className="flex items-start [gap:6px] min-w-0">
        {!hideStatus && (
        <button
          className="zt-cell [width:22px] [height:22px] shrink-0 [margin:-1px_0_0_-3px] flex items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
          type="button"
          onClick={a.openStatus}
          disabled={a.readOnly}
          aria-label={"Status: " + (a.statusLabel ?? "")}
          data-tip={a.statusLabel}
        >
          <span
            className="[width:14px] [height:14px] box-border [border-radius:50%]"
            style={{
              border: "2px solid " + (a.statusColor ?? ""),
              background: a.statusFill,
            }}
          />
        </button>
        )}
        {!!a.isSub && (
          <span className="shrink-0 flex [margin-top:4px]">
            <IconMytasksview2 ariaLabel={"Subtask of " + (a.parentName ?? "")}>{subPaths}</IconMytasksview2>
          </span>
        )}
        {a.renaming ? (
          <input
            className="grow min-w-0 [height:28px] box-border [border:1px_solid_#0091FF] [border-radius:6px] [padding:0_8px] font-sans [font-size:13px] [color:#111827] outline-none [background:#FFFFFF]"
            aria-label="Task name"
            value={a.draft}
            onChange={a.typeName}
            onKeyDown={a.nameKey}
            onBlur={a.saveName}
            onClick={e.stop}
            autoFocus={true}
          />
        ) : (
          <span
            className="grow min-w-0 [font-size:13px] font-medium [line-height:20px] [overflow-wrap:anywhere] [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical] overflow-hidden"
            style={{ color: a.nameColor }}
          >
            {a.name}
          </span>
        )}
        <button
          className="zt-icon shrink-0 [width:22px] [height:22px] [margin:-1px_-4px_0_0] [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
          style={{ background: a.moreBg, color: a.moreFg }}
          type="button"
          onClick={a.openMenu}
          aria-haspopup="menu"
          aria-label="Task options"
          data-tip="More options"
        >
          <IconMoreHorizontal4 />
        </button>
      </span>
      {!!a.run && (
        <span className="flex min-w-0">
          <RunChip run={a.run} />
        </span>
      )}
      {!!a.hasDept && (
        <span className="flex min-w-0">
          <button
            type="button"
            onClick={(r) => {
              r.stopPropagation();
              a.openDept(r);
            }}
            disabled={a.readOnly}
            aria-label={"Change department for " + a.name}
            data-tip="Department"
            className="zt-val zt-dept min-w-0 flex items-center [padding:0] border-0 rounded-md bg-transparent font-sans whitespace-nowrap cursor-pointer"
          >
            <span
              className="zt-dchip min-w-0 [height:22px] flex items-center [padding:0_7px] [border-radius:6px] [font-size:11px] font-semibold overflow-hidden text-ellipsis"
              style={{ background: a.deptBg, color: a.deptFg }}
            >
              {a.deptLabel}
            </span>
          </button>
        </span>
      )}
      <span className="flex items-center [gap:2px] min-w-0 [margin-left:-5px]">
        <button
          className="zt-cell shrink-0 [height:26px] flex items-center [padding:0_5px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
          type="button"
          onClick={a.openPrio}
          disabled={a.readOnly}
          aria-label={"Priority: " + (a.priority ?? "")}
          data-tip={a.priority}
        >
          <IconMytasksview3 fill={a.prioColor} stroke={a.prioColor} d={flagPath} />
        </button>
        <button
          className="zt-cell min-w-0 [height:26px] flex items-center [gap:6px] [padding:0_6px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] cursor-pointer whitespace-nowrap"
          style={{ color: a.dueColor, fontWeight: a.dueWeight }}
          type="button"
          onClick={a.openDue}
          disabled={a.readOnly}
          aria-label="Due date"
          data-tip={a.dueTitle}
        >
          {a.hasDue ? <span className="overflow-hidden text-ellipsis">{a.due}</span> : <IconCalendar5 />}
        </button>
        {!!a.noDept && !a.readOnly && (
          <button
            className="zt-cell shrink-0 [height:26px] flex items-center [padding:0_5px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
            type="button"
            onClick={(r) => {
              r.stopPropagation();
              a.openDept(r);
            }}
            aria-label={"Add department for " + a.name}
            data-tip="Add department"
          >
            <IconAddDepartment />
          </button>
        )}
        {!!a.hasSubs && !!a.subsToggle && (
          <button
            type="button"
            className="zt-cell shrink-0 [height:20px] flex items-center [gap:4px] [padding:0_6px] [margin-left:2px] [border-radius:6px] [font-size:11px] font-semibold font-sans cursor-pointer"
            style={{
              border: "1px solid " + (a.subsOpen ? "#CCE7FF" : "#E5E7EB"),
              background: a.subsOpen ? "#E6F4FF" : "transparent",
              color: a.subsOpen ? "#0060AD" : "#6B7280",
            }}
            onClick={a.toggleSubs}
            aria-expanded={a.subsOpenStr as "true" | "false"}
            aria-label={(a.subsOpen ? "Hide subtasks, " : "Show subtasks, ") + a.subBadge + " done"}
            data-tip={a.subsOpen ? "Hide subtasks" : "Show subtasks"}
          >
            <IconSubtasksDone>{subPaths}</IconSubtasksDone>
            {a.subBadge}
          </button>
        )}
        {!!a.hasSubs && !a.subsToggle && (
          <span
            className="shrink-0 [height:20px] flex items-center [gap:4px] [padding:0_6px] [margin-left:2px] [border:1px_solid_#E5E7EB] [border-radius:6px] [font-size:11px] font-semibold [color:#6B7280]"
            aria-label={"Subtasks: " + a.subBadge + " done"}
            data-tip="Subtasks done"
          >
            <IconSubtasksDone>{subPaths}</IconSubtasksDone>
            {a.subBadge}
          </span>
        )}
        <button
          className="zt-cell shrink-0 ml-auto [height:28px] flex items-center [padding:0_3px] [margin-right:-4px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
          type="button"
          onClick={a.openAssignee}
          disabled={a.readOnly}
          aria-label={"Assignee: " + (a.avName ?? "")}
          data-tip={a.avName}
        >
          <span
            className="[width:24px] [height:24px] [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
            style={{ background: a.avBg, color: a.avFg }}
          >
            {a.avIni}
          </span>
        </button>
      </span>
    </div>
  );
}

/** Inline "Add task" form at the bottom of a board column (project pages). */
function BoardAdd({ e }: { e: MyTasksViewVals }) {
  return (
    <div
      className="zt-inline-task shrink-0 box-border flex flex-col [gap:8px] [padding:10px] [border:1px_solid_#0091FF] [border-radius:10px] [background:#FFFFFF] font-sans"
      onClick={e.stop}
    >
      <input
        className="w-full [height:32px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_10px] font-sans [font-size:13px] [color:#111827] outline-none [background:#FFFFFF]"
        aria-label="New task name"
        value={e.mt.draft}
        onChange={e.mt.typeDraft}
        onKeyDown={e.mt.draftKey}
        autoFocus={true}
        placeholder="Task name"
      />
      <span className="flex items-center [gap:2px] [margin-left:-5px]">
        <button
          className="zt-cell shrink-0 [height:26px] flex items-center [padding:0_5px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
          type="button"
          onClick={e.mt.newPrio}
          aria-label={"Priority: " + (e.mt.newPrioLabel ?? "")}
          data-tip={e.mt.newPrioLabel}
        >
          <IconMytasksview3 fill={e.mt.newPrioColor} stroke={e.mt.newPrioColor} d={flagPath} />
        </button>
        <button
          className="zt-cell min-w-0 [height:26px] flex items-center [padding:0_6px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] [color:#374151] cursor-pointer whitespace-nowrap"
          type="button"
          onClick={e.mt.newDue}
          aria-label="Due date"
          data-tip="Due date"
        >
          {e.mt.newHasDue ? e.mt.newDueLabel : <IconCalendar6 />}
        </button>
        <button
          className="zt-cell shrink-0 ml-auto [height:28px] flex items-center [padding:0_3px] [margin-right:-4px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
          type="button"
          onClick={e.mt.newAssignee}
          aria-label={"Assignee: " + (e.mt.newAvName ?? "")}
          data-tip={e.mt.newAvName}
        >
          <span
            className="[width:24px] [height:24px] [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
            style={{ background: e.mt.newAvBg, color: e.mt.newAvFg }}
          >
            {e.mt.newAvIni}
          </span>
        </button>
      </span>
      <span className="flex [justify-content:flex-end] [gap:8px]">
        <button
          className="zt-btn [height:30px] shrink-0 [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
          type="button"
          onClick={e.mt.cancelAdd}
        >
          Cancel
        </button>
        <button
          className="[height:30px] shrink-0 [padding:0_14px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold"
          style={{ background: e.mt.saveBg, cursor: e.mt.saveCursor }}
          type="button"
          onClick={e.mt.saveAdd}
          aria-disabled={e.mt.saveOffStr as "true" | "false"}
        >
          Save
        </button>
      </span>
    </div>
  );
}

/**
 * Board view: one column per group (follows Group by). Cards can be dragged
 * to another column when grouped by status, priority, assignee or department
 * (that value is set on the task). Subtasks: "Separate" shows them as their
 * own cards; otherwise open subtasks ("Expanded", or toggled with the card's
 * subtask badge) are cards right under their parent's card, indented per
 * level like the list's rows.
 */
function TaskBoard({ e }: { e: MyTasksViewVals }) {
  const mt = e.mt;
  const [dragId, setDragId] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  // Rows come in list order (a task, then its open subtasks); the column's
  // count is its tasks, not the open subtask cards under them.
  const cols = (mt.boardGroups || []).map((t) => {
    const cards = t.rows || [];
    return { t, cards, count: cards.filter((a) => !a.depth).length };
  });
  const end = () => {
    setDragId(null);
    setOverKey(null);
  };
  const start = (r: React.DragEvent, id: string) => {
    r.stopPropagation();
    r.dataTransfer.effectAllowed = "move";
    try {
      r.dataTransfer.setData("text/plain", id);
    } catch {
      // Some browsers refuse drag data; the drag id in state is enough.
    }
    setDragId(id);
  };
  const empty = !!mt.empty && (
    <div className="shrink-0 box-border [border:1px_solid_#EEF0F3] [border-radius:12px] [padding:40px_20px] flex flex-col items-center [gap:6px] text-center">
      <span className="[font-size:15px] font-semibold [color:#111827]">{mt.emptyTitle}</span>
      <span className="[font-size:13px] [color:#6B7280]">{mt.emptyText}</span>
    </div>
  );
  // No tasks: like the list (which keeps a project's empty status
  // groups), the columns still show (0 and "No tasks") under the message. Only
  // no columns at all (e.g. My Tasks, or by Due date) shows the message alone.
  if (!cols.length) {
    return empty;
  }
  return (
    <Fragment>
      {empty}
      <div className="zt-board [flex:1_1_auto] min-h-0 flex items-stretch [gap:12px] overflow-x-auto overflow-y-hidden [padding-bottom:4px]">
        {cols.map(({ t, cards, count }) => {
          const target =
            !!dragId && mt.boardDrag && t.canDrop && (!mt.canMoveTo || mt.canMoveTo(dragId, t.key));
          const over = target && overKey === t.key;
          return (
            <section
              key={t.key}
              className="zt-bcol [width:280px] shrink-0 min-h-0 box-border flex flex-col [border:1px_solid_#EEF0F3] [border-radius:12px] [background:#FAFBFC] [transition:background_0.12s_ease,_border-color_0.12s_ease]"
              style={over ? { background: "#F0F7FF", borderColor: "#B3DBFF" } : undefined}
              aria-label={t.label + ", " + count + (count === 1 ? " task" : " tasks")}
              onDragOver={(r) => {
                if (!target) return;
                r.preventDefault();
                r.dataTransfer.dropEffect = "move";
                if (overKey !== t.key) setOverKey(t.key);
              }}
              onDragLeave={(r) => {
                if (overKey === t.key && !r.currentTarget.contains(r.relatedTarget as Node | null)) setOverKey(null);
              }}
              onDrop={(r) => {
                if (!target) return;
                r.preventDefault();
                const id = dragId || r.dataTransfer.getData("text/plain");
                end();
                if (id) mt.moveTask(id, t.key);
              }}
            >
              {!!t.showHead && (
                <div className="shrink-0 [height:44px] flex items-center [gap:8px] [padding:0_12px] min-w-0">
                  <GroupTitle t={t} />
                  <span className="shrink-0 [font-size:13px] font-medium [color:#6B7280]">
                    {count}
                  </span>
                  {!!t.modeLabel && <span className="shrink-0 ml-auto [font-size:12px] [color:#9CA3AF]">{t.modeLabel}</span>}
                </div>
              )}
              <div className="zt-scroll grow min-h-0 overflow-y-auto flex flex-col [gap:8px] [padding:0_8px_8px]">
                {/* A subtask card sits in its parent's column, so its own status
                    isn't the column's: it keeps its status circle. */}
                {cards.map((a) => (
                  <BoardCard
                    key={a.id}
                    a={a}
                    e={e}
                    drag={mt.boardDrag}
                    hideStatus={mt.boardByStatus && !a.depth}
                    dragging={dragId === a.id}
                    onDragStart={start}
                    onDragEnd={end}
                  />
                ))}
                {!cards.length && !t.adding && (
                  <div
                    className="shrink-0 [height:72px] box-border flex items-center justify-center [border:1px_dashed_#E5E7EB] [border-radius:10px] [font-size:12px] [color:#9CA3AF]"
                    style={over ? { borderColor: "#B3DBFF", color: "#0060AD" } : undefined}
                  >
                    {target ? "Drop here" : "No tasks"}
                  </div>
                )}
                {!!t.adding && <BoardAdd e={e} />}
                {!!t.showAdd && (
                  <button
                    className="zt-row shrink-0 w-full [height:34px] flex items-center [gap:8px] [padding:0_8px] [border:0] [border-radius:8px] [background:transparent] font-sans [font-size:13px] font-medium [color:#6B7280] text-left cursor-pointer"
                    type="button"
                    onClick={t.startAdd}
                  >
                    <IconPlus4 />
                    Add task
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </Fragment>
  );
}

export function MyTasksView({ v: e }: { v: MyTasksViewVals }) {
  return (
    <Fragment>
      {!!e.mt.show && (
        <Fragment>
          <main className="zt-page zt-page-tasklist grow min-h-0 box-border [padding:24px_32px_28px] flex flex-col [gap:16px]">
            <div className="flex flex-wrap items-center justify-between [gap:16px]">
              <div className="zt-filter-bar flex flex-wrap items-center [gap:8px] min-w-0">
                <ViewSwitch mt={e.mt} pj={e.pjv} />
                {/* The Workflow view is always grouped by status. */}
                {e.mt.view !== "workflow" && (
                  <button
                    className="zt-btn shrink-0 [height:32px] flex items-center [gap:6px] [padding:0_10px] [border-radius:8px] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                    style={{
                      border: "1px solid " + (e.mt.groupBorder ?? ""),
                      background: e.mt.groupBtnBg,
                      color: e.mt.groupFg,
                      fontWeight: e.mt.groupWeight,
                    }}
                    type="button"
                    onClick={e.mt.openGroupBy}
                    onKeyDown={(t) => {
                      if ((t.key === "ArrowDown" || t.key === "ArrowUp") && !e.mt.optOpen) {
                        t.preventDefault();
                        e.mt.openGroupBy(t);
                      }
                    }}
                    data-zt-group-btn=""
                    aria-haspopup="menu"
                    aria-expanded={e.mt.groupOpenStr as "true" | "false"}
                    aria-label={"Group and sort: " + (e.mt.groupLabel ?? "")}
                    data-tip={e.mt.groupTip}
                  >
                    <IconLayers />
                    {e.mt.groupLabel}
                    <IconChevronDown10 />
                  </button>
                )}
                {/* Icon toggles, same look as the dashboard's My Tasks card. */}
                <div
                  className="shrink-0 [height:30px] box-border flex items-center [border-radius:6px] overflow-hidden"
                  style={{
                    border: e.fl.wrapBorder,
                    background: e.fl.wrapBg,
                  }}
                >
                  <button
                    className="zt-icon [width:28px] [height:28px] [border:0] [border-radius:5px] flex items-center justify-center cursor-pointer [padding:0]"
                    style={{
                      background: e.fl.bg,
                      color: e.fl.fg,
                    }}
                    type="button"
                    onClick={e.mt.openFilter}
                    aria-haspopup="dialog"
                    aria-expanded={e.mt.filterOpenStr as "true" | "false"}
                    aria-label="Filter tasks"
                    data-tip="Filter"
                  >
                    <IconFilter />
                  </button>
                  {!!e.mt.filterActive && (
                    <Fragment>
                      <button
                        className="zt-flx [width:24px] [height:28px] [border:0] [border-left:1px_solid_#CCE7FF] [border-radius:0] [background:transparent] [color:#6B9FCC] flex items-center justify-center cursor-pointer [padding:0]"
                        type="button"
                        onClick={e.mt.clearFilters}
                        aria-label="Clear filters"
                        data-tip="Clear filters"
                      >
                        <IconClose />
                      </button>
                    </Fragment>
                  )}
                </div>
                <SubtaskModeMenu mt={e.mt} closeMenus={e.closeMenus} />
                <button
                  className="zt-icon shrink-0 [width:28px] [height:28px] [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
                  style={{
                    background: e.mt.closedBg,
                    color: e.mt.closedFg,
                  }}
                  type="button"
                  onClick={e.mt.toggleDone}
                  aria-pressed={e.mt.doneStr as "true" | "false"}
                  aria-label={e.mt.doneLabel}
                  data-tip={e.mt.doneLabel}
                >
                  <IconCheckCircle />
                </button>
                {/* Puts the whole toolbar back to default at once: Group,
                    filters, Subtasks and show completed. Same link as the
                    menus' "Reset". */}
                {!!e.mt.resetAllShow && (
                  <button
                    className="zt-cell shrink-0 [height:26px] [padding:0_8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:12px] font-medium [color:#0070C9] cursor-pointer whitespace-nowrap"
                    type="button"
                    onClick={e.mt.resetAll}
                    data-tip="Reset group, filters and subtasks"
                  >
                    Reset all
                  </button>
                )}
              </div>
              <div className="zt-task-search-actions flex items-center [gap:8px] ml-auto">
                <label className="[width:240px] [height:34px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] flex items-center [gap:8px] [padding:0_10px] [color:#6B7280]">
                  <IconSearch5 />
                  <input
                    className="grow min-w-0 [border:0] outline-none font-sans [font-size:13px] [color:#111827] [background:transparent] [padding:0]"
                    type="search"
                    aria-label={e.mt.searchPh}
                    placeholder={e.mt.searchPh}
                    value={e.mt.query}
                    onChange={e.mt.setQuery}
                  />
                </label>
                <button
                  className="zt-create-task [height:34px] flex items-center [gap:6px] [padding:0_14px] [border:0] [border-radius:8px] [background:#0070C9] [color:#FFFFFF] font-sans [font-size:13px] font-semibold cursor-pointer whitespace-nowrap"
                  type="button"
                  onClick={e.openCreate}
                  disabled={!e.canCreateTask}
                  hidden={!e.canCreateTask}
                  aria-label="Create task"
                >
                  <IconPlus5 />
                  {/* Very narrow phones show the short label. */}
                  <span className="zt-create-full">Create task</span>
                  <span className="zt-create-short" aria-hidden="true">
                    New
                  </span>
                </button>
              </div>
            </div>
            {!!e.mt.isBoard && <TaskBoard e={e} />}
            {!!e.mt.workflowSetup && <WorkflowSetup onSetUp={e.mt.setUpWorkflow} />}
            {!e.mt.isBoard && !e.mt.workflowSetup && (
            <section className="[flex:0_1_auto] min-h-0 box-border [border:1px_solid_#EEF0F3] [border-radius:12px] flex flex-col overflow-hidden">
              <div className="zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto">
                <div className="zt-task-heading [position:sticky] [top:0] [z-index:2] [height:38px] shrink-0 box-border [padding:0_12px_0_20px] grid [grid-template-columns:minmax(0,_1fr)_var(--mt-cols)_28px] [gap:12px] items-center [background:#FAFBFC] [border-bottom:1px_solid_#EEF0F3] [font-size:12px] font-medium [color:#6B7280]">
                  <span className="[padding-left:26px]">Name</span>
                  <span>Assignee</span>
                  <span>Priority</span>
                  <span>Due date</span>
                  <span>Department</span>
                  <span />
                </div>
                {(e.mt.groups || []).map((t, n) => (
                  <Fragment key={t.id ?? n}>
                    <div className="[border-bottom:1px_solid_#EEF0F3]">
                      {!!t.showHead && (
                        <Fragment>
                          <button
                            className="zt-group w-full [height:44px] flex items-center [gap:10px] [padding:0_20px] [border:0] [background:transparent] font-sans cursor-pointer text-left"
                            type="button"
                            onClick={t.toggle}
                            aria-expanded={t.expanded as "true" | "false"}
                          >
                            <IconCaretDown
                              style={{
                                transform: t.chev,
                              }}
                            />
                            {!!t.hasFlag && <IconFlag5 fill={t.flag} stroke={t.flag} />}
                            {!!t.hasAv && (
                              <span
                                className="[width:22px] [height:22px] shrink-0 [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
                                style={{
                                  background: t.avBg,
                                  color: t.avFg,
                                }}
                                aria-hidden="true"
                              >
                                {t.avIni}
                              </span>
                            )}
                            {!!t.chip && (
                              <span
                                className="[height:24px] [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold flex items-center whitespace-nowrap"
                                style={{
                                  background: t.bg,
                                  color: t.fg,
                                }}
                              >
                                {t.label}
                              </span>
                            )}
                            {!!t.plain && (
                              <span
                                className="min-w-0 [font-size:13px] font-semibold whitespace-nowrap overflow-hidden text-ellipsis"
                                style={{
                                  color: t.fg,
                                }}
                              >
                                {t.label}
                              </span>
                            )}
                            {!!t.hasNote && (
                              <Fragment>
                                <span className="[font-size:12px] [color:#9CA3AF]">{t.note}</span>
                              </Fragment>
                            )}
                            <span className="[font-size:13px] font-medium [color:#6B7280]">
                              {t.count}
                            </span>
                          </button>
                        </Fragment>
                      )}
                          {!!t.open && (
                            <Fragment>
                              <div className="flex flex-col">
                                {(t.rows || []).map((a, i) => (
                                  <Fragment key={a.id ?? i}>
                                    <div
                                      className="zt-task-card zt-row [height:44px] shrink-0 box-border [padding:0_12px_0_20px] grid [grid-template-columns:minmax(0,_1fr)_var(--mt-cols)_28px] [gap:12px] items-center [border-top:1px_solid_#F3F4F6] cursor-pointer"
                                      data-task-id={a.id}
                                      data-task-depth={a.depth || 0}
                                      style={
                                        {
                                          "--zt-task-indent": `${Math.min(a.depth || 0, 4)}rem`,
                                        } as React.CSSProperties
                                      }
                                      role="button"
                                      tabIndex={0}
                                      onClick={a.open}
                                      onKeyDown={a.key}
                                    >
                                      <span className="zt-card-name min-w-0 flex items-center [gap:8px] [padding-left:26px]">
                                        <button
                                          className="zt-cell [width:24px] [height:24px] shrink-0 [margin-left:-5px] flex items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                                          type="button"
                                          onClick={a.openStatus}
                                          disabled={a.readOnly}
                                          aria-label={"Status: " + (a.statusLabel ?? "")}
                                          data-tip={a.statusLabel}
                                        >
                                          <span
                                            className="[width:14px] [height:14px] box-border [border-radius:50%] flex items-center justify-center"
                                            style={{
                                              border: "2px solid " + (a.statusColor ?? ""),
                                              background: a.statusFill,
                                            }}
                                          />
                                        </button>
                                        {!!a.isSub && (
                                          <Fragment>
                                            <span className="shrink-0 flex">
                                              <IconSubtask2 ariaLabel={"Subtask of " + (a.parentName ?? "")} />
                                            </span>
                                          </Fragment>
                                        )}
                                        {!!a.renaming && (
                                          <Fragment>
                                            <input
                                              className="grow min-w-0 [height:30px] box-border [border:1px_solid_#0091FF] [border-radius:6px] [padding:0_8px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                                              aria-label="Task name"
                                              value={a.draft}
                                              onChange={a.typeName}
                                              onKeyDown={a.nameKey}
                                              onBlur={a.saveName}
                                              onClick={e.stop}
                                              autoFocus={true}
                                            />
                                          </Fragment>
                                        )}
                                        {!!a.notRenaming && (
                                          <Fragment>
                                            <span
                                              className="min-w-0 [font-size:14px] font-medium whitespace-nowrap overflow-hidden text-ellipsis"
                                              style={{
                                                color: a.nameColor,
                                              }}
                                            >
                                              {a.name}
                                            </span>
                                          </Fragment>
                                        )}
                                        {!!a.run && <RunChip run={a.run} />}
                                        {!!a.hasSubs && !!a.subsToggle && (
                                          <button
                                            type="button"
                                            className="zt-cell shrink-0 [height:20px] flex items-center [gap:4px] [padding:0_6px] [border-radius:6px] [font-size:11px] font-semibold cursor-pointer"
                                            style={{
                                              border:
                                                "1px solid " + (a.subsOpen ? "#CCE7FF" : "#E5E7EB"),
                                              background: a.subsOpen ? "#E6F4FF" : "transparent",
                                              color: a.subsOpen ? "#0060AD" : "#6B7280",
                                            }}
                                            onClick={a.toggleSubs}
                                            aria-expanded={a.subsOpenStr as "true" | "false"}
                                            aria-label={
                                              (a.subsOpen ? "Hide subtasks, " : "Show subtasks, ") +
                                              a.subBadge +
                                              " done"
                                            }
                                            data-tip={a.subsOpen ? "Hide subtasks" : "Show subtasks"}
                                          >
                                            <IconSubtask3 />
                                            {a.subBadge}
                                          </button>
                                        )}
                                        {!!a.hasSubs && !a.subsToggle && (
                                          <Fragment>
                                            <span className="shrink-0 [height:20px] flex items-center [gap:4px] [padding:0_6px] [border:1px_solid_#E5E7EB] [border-radius:6px] [font-size:11px] font-semibold [color:#6B7280]">
                                              <IconSubtask3 />
                                              {a.subBadge}
                                            </span>
                                          </Fragment>
                                        )}
                                      </span>
                                      <span
                                        className="zt-card-field flex"
                                        data-field-label="Assignee"
                                      >
                                        <button
                                          className="zt-cell [height:32px] flex items-center [padding:0_6px] [margin-left:-6px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                                          type="button"
                                          onClick={a.openAssignee}
                                          disabled={a.readOnly}
                                          aria-label={"Assignee: " + (a.avName ?? "")}
                                          data-tip={a.avName}
                                        >
                                          <span
                                            className="[width:26px] [height:26px] [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
                                            style={{
                                              background: a.avBg,
                                              color: a.avFg,
                                            }}
                                          >
                                            {a.avIni}
                                          </span>
                                        </button>
                                      </span>
                                      <span
                                        className="zt-card-field flex"
                                        data-field-label="Priority"
                                      >
                                        <button
                                          className="zt-cell [height:30px] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
                                          type="button"
                                          onClick={a.openPrio}
                                          disabled={a.readOnly}
                                          aria-label={"Priority: " + (a.priority ?? "")}
                                        >
                                          <IconFlag fill={a.prioColor} stroke={a.prioColor} />
                                          {`${a.priority ?? ""}
`}
                                        </button>
                                      </span>
                                      <span
                                        className="zt-card-field flex min-w-0"
                                        data-field-label="Due date"
                                      >
                                        <button
                                          className="zt-cell min-w-0 [height:30px] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
                                          style={{
                                            color: a.dueColor,
                                            fontWeight: a.dueWeight,
                                          }}
                                          type="button"
                                          onClick={a.openDue}
                                          disabled={a.readOnly}
                                          aria-label="Due date"
                                        >
                                          {!!a.hasDue && (
                                            <span className="min-w-0 overflow-hidden text-ellipsis">{a.due}</span>
                                          )}
                                          {!!a.noDue && (
                                            <Fragment>
                                              <IconCalendar7 />
                                            </Fragment>
                                          )}
                                        </button>
                                      </span>
                                      <span
                                        className="zt-card-field flex min-w-0"
                                        data-field-label="Department"
                                      >
                                        <button
                                          type="button"
                                          onClick={(r) => {
                                            r.stopPropagation();
                                            a.openDept(r);
                                          }}
                                          disabled={a.readOnly}
                                          aria-label={"Change department for " + a.name}
                                          className="zt-val zt-dept min-w-0 [max-width:100%] [height:30px] flex items-center [padding:0] border-0 rounded-md bg-transparent font-sans whitespace-nowrap cursor-pointer"
                                        >
                                          {!!a.hasDept && (
                                            <Fragment>
                                              <span
                                                className="zt-dchip min-w-0 [height:24px] flex items-center [padding:0_8px] [border-radius:6px] [font-size:12px] font-semibold"
                                                style={{
                                                  background: a.deptBg,
                                                  color: a.deptFg,
                                                }}
                                              >
                                                <span className="min-w-0 overflow-hidden text-ellipsis">
                                                  {a.deptLabel}
                                                </span>
                                              </span>
                                            </Fragment>
                                          )}
                                          {!!a.noDept && (
                                            <Fragment>
                                              <span className="zt-dempty [height:28px] flex items-center [padding:0_8px] [border-radius:6px] [font-size:13px] [color:#9CA3AF]">
                                                Empty
                                              </span>
                                            </Fragment>
                                          )}
                                        </button>
                                      </span>
                                      <button
                                        className="zt-card-menu zt-icon [width:28px] [height:28px] [border:0] [border-radius:6px] flex items-center justify-center cursor-pointer [padding:0]"
                                        style={{
                                          background: a.moreBg,
                                          color: a.moreFg,
                                        }}
                                        type="button"
                                        onClick={a.openMenu}
                                        aria-haspopup="menu"
                                        aria-label="Task options"
                                        data-tip="More options"
                                      >
                                        <IconMoreHorizontal />
                                      </button>
                                    </div>
                                  </Fragment>
                                ))}
                                {!!t.adding && (
                                  <Fragment>
                                    <div
                                      className="zt-inline-task [height:52px] box-border [padding:0_12px_0_20px] grid [grid-template-columns:minmax(0,_1fr)_var(--mt-cols)_28px] [gap:12px] items-center [border-top:1px_solid_#F3F4F6]"
                                      onClick={e.stop}
                                    >
                                      <span className="min-w-0 flex items-center [gap:8px] [padding-left:26px]">
                                        <span className="[width:24px] [height:24px] shrink-0 [margin-left:-5px] flex items-center justify-center">
                                          <span className="[width:14px] [height:14px] box-border [border-radius:50%] [border:2px_dashed_#D1D5DB]" />
                                        </span>
                                        <input
                                          className="grow min-w-0 w-full [height:34px] box-border [border:1px_solid_#0091FF] [border-radius:8px] [padding:0_10px] font-sans [font-size:14px] [color:#111827] outline-none [background:#FFFFFF]"
                                          aria-label="New task name"
                                          value={e.mt.draft}
                                          onChange={e.mt.typeDraft}
                                          onKeyDown={e.mt.draftKey}
                                          autoFocus={true}
                                          placeholder="Task name"
                                        />
                                      </span>
                                      <span className="flex">
                                        <button
                                          className="zt-cell [height:32px] flex items-center [padding:0_6px] [margin-left:-6px] [border:0] [border-radius:6px] [background:transparent] cursor-pointer"
                                          type="button"
                                          onClick={e.mt.newAssignee}
                                          aria-label={"Assignee: " + (e.mt.newAvName ?? "")}
                                          data-tip={e.mt.newAvName}
                                        >
                                          <span
                                            className="[width:26px] [height:26px] [border-radius:50%] font-sans [font-size:10px] font-bold flex items-center justify-center"
                                            style={{
                                              background: e.mt.newAvBg,
                                              color: e.mt.newAvFg,
                                            }}
                                          >
                                            {e.mt.newAvIni}
                                          </span>
                                        </button>
                                      </span>
                                      <span className="flex">
                                        <button
                                          className="zt-cell [height:30px] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
                                          type="button"
                                          onClick={e.mt.newPrio}
                                          aria-label={"Priority: " + (e.mt.newPrioLabel ?? "")}
                                        >
                                          <IconFlag fill={e.mt.newPrioColor} stroke={e.mt.newPrioColor} />
                                          {e.mt.newPrioLabel}
                                        </button>
                                      </span>
                                      <span className="flex">
                                        <button
                                          className="zt-cell [height:30px] flex items-center [gap:6px] [padding:0_8px] [margin-left:-8px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:13px] [color:#374151] cursor-pointer whitespace-nowrap"
                                          type="button"
                                          onClick={e.mt.newDue}
                                          aria-label="Due date"
                                          data-tip="Due date"
                                        >
                                          {!!e.mt.newHasDue && (
                                            <Fragment>{e.mt.newDueLabel}</Fragment>
                                          )}
                                          {!!e.mt.newNoDue && (
                                            <Fragment>
                                              <IconCalendar8 />
                                            </Fragment>
                                          )}
                                        </button>
                                      </span>
                                      <span className="[grid-column:span_2] flex [justify-content:flex-end] [gap:8px]">
                                        <button
                                          className="zt-btn [height:34px] shrink-0 [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
                                          type="button"
                                          onClick={e.mt.cancelAdd}
                                        >
                                          Cancel
                                        </button>
                                        <button
                                          className="[height:34px] shrink-0 [padding:0_14px] [border:0] [border-radius:8px] [color:#FFFFFF] font-sans [font-size:13px] font-semibold"
                                          style={{
                                            background: e.mt.saveBg,
                                            cursor: e.mt.saveCursor,
                                          }}
                                          type="button"
                                          onClick={e.mt.saveAdd}
                                          aria-disabled={e.mt.saveOffStr as "true" | "false"}
                                        >
                                          Save
                                        </button>
                                      </span>
                                    </div>
                                  </Fragment>
                                )}
                                {!!t.showAdd && (
                                  <Fragment>
                                    <button
                                      className="zt-row w-full [height:40px] flex items-center [gap:8px] [padding:0_20px_0_46px] [border:0] [border-top:1px_solid_#F3F4F6] [background:transparent] font-sans [font-size:13px] font-medium [color:#6B7280] text-left cursor-pointer"
                                      type="button"
                                      onClick={t.startAdd}
                                    >
                                      <IconPlus4 />
                                      {`
Add task
`}
                                    </button>
                                  </Fragment>
                                )}
                              </div>
                            </Fragment>
                          )}
                    </div>
                  </Fragment>
                ))}
                {!!e.mt.empty && (
                  <Fragment>
                    <div className="[padding:56px_20px] flex flex-col items-center [gap:6px] text-center">
                      <span className="[font-size:15px] font-semibold [color:#111827]">
                        {e.mt.emptyTitle}
                      </span>
                      <span className="[font-size:13px] [color:#6B7280]">{e.mt.emptyText}</span>
                    </div>
                  </Fragment>
                )}
              </div>
            </section>
            )}
          </main>
        </Fragment>
      )}
    </Fragment>
  );
}
