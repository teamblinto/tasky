"use client";

// Prototype components/views/AllSprintsView.jsx: Sidebar → Sprints, the
// workspace's sprints (shared by every project, usually 10 working days)
// with the tasks of every project you can open (`v.asp`, sprintValues.ts).
// One sprint at a time, picked in the sprint dropdown (the active one by
// default; upcoming and previous ones too). It opens on your own tasks in
// it ("My tasks"); "Team" shows each person's occupied hours, with their
// tasks and estimates on click. Owners and managers create, start, edit and
// complete sprints here; anyone who can edit a task adds it from the
// backlog. Markup, class strings, copy and ARIA are the prototype's.
import { Fragment, useState, type ReactNode } from "react";
import { plannedLevel, type PlanLimits } from "@/lib/sprints";
import { formatDate } from "@/lib/dateFormat";
import type { PersonLoad, SprintPerson } from "@/lib/selectors/sprints";
import { Avatar, Check, CompleteDialog, ConfirmDelete, hoursLabel, Icon, menuOpt, menuTitle, popover, primary, btn, SprintDialog, SprintMenu, TaskRow, toolbarBtn, toolbarStyle, useDismiss } from "./SprintsView";
import { PRIORITY_COLOR, SprintTaskTable, statusChip } from "./SprintTaskTable";
import type { OpenTaskRow, SprintRowV, SprintVals } from "./sprintValues";

type Asp = Extract<SprintVals, { show: true }>;
type Item = SprintPerson & { key: string; count: number; label: string; icon: ReactNode };

/**
 * A filter that scales to a large team: one button ("Assignee: Everyone"),
 * opening a searchable list of `items` ({ key, label, count, icon }) with
 * their task counts. Used for Assignee and Department.
 */
function FilterDropdown({ title, allLabel, search, items, total, value, onChange, plainValue }: { title: string; allLabel: string; search: string; items: Item[]; total: number; value: string; onChange: (key: string) => void; plainValue: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useDismiss(open, setOpen);
  const current = items.find((p) => p.key === value);
  const label = (p: Item) => p.label;
  const needle = q.trim().toLowerCase();
  const shown = items.filter((p) => !needle || label(p).toLowerCase().includes(needle));
  const pick = (key: string) => {
    onChange(key);
    setOpen(false);
    setQ("");
  };
  const opt = menuOpt;
  return (
    <span className="relative inline-flex" ref={ref}>
      <button
        type="button"
        className={toolbarBtn}
        // Light blue when it narrows the page (not for `plainValue`, the default pick).
        style={toolbarStyle(!!current && value !== plainValue, open)}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span style={{ color: current && value !== plainValue ? "#0060AD" : "#6B7280" }}>{title}:</span>
        {current?.icon}
        <span className="font-medium max-w-[160px] truncate">{current ? label(current) : allLabel}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="zt-popover absolute right-0 top-[38px] z-[50] w-[280px] box-border rounded-[12px] border border-solid border-[#E5E7EB] bg-white shadow-[0_12px_32px_rgba(17,24,39,0.12)] flex flex-col font-sans">
          <div className="p-[8px] border-b border-solid border-x-0 border-t-0 border-[#F3F4F6]">
            <label className="h-[34px] box-border flex items-center gap-[8px] px-[10px] rounded-[8px] border border-solid border-[#0091FF]">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-3.5-3.5" />
              </svg>
              <input
                autoFocus
                className="grow min-w-0 border-0 outline-none p-0 font-sans text-[13px] text-[#111827] bg-transparent"
                placeholder={search}
                aria-label={search}
                value={q}
                onChange={(ev) => setQ(ev.target.value)}
                onKeyDown={(ev) => ev.key === "Enter" && shown[0] && pick(shown[0].key)}
              />
            </label>
          </div>
          <div className="zt-scroll max-h-[280px] overflow-y-auto p-[6px] flex flex-col gap-[2px]" role="listbox" aria-label={title}>
            {!needle && (
              <button type="button" role="option" aria-selected={!value} className={opt} style={{ background: !value ? "#F3F4F6" : undefined }} onClick={() => pick("")}>
                <span className="grow">{allLabel}</span>
                <span className="tabular-nums text-[12px] text-[#9CA3AF]">{total}</span>
                {!value && <Check />}
              </button>
            )}
            {shown.map((p) => (
              <button key={p.key} type="button" role="option" aria-selected={value === p.key} className={opt} style={{ background: value === p.key ? "#F3F4F6" : undefined }} onClick={() => pick(p.key)}>
                {p.icon}
                <span className="grow min-w-0 truncate">{label(p)}</span>
                <span className="tabular-nums text-[12px] text-[#9CA3AF]">{p.count}</span>
                {value === p.key && <Check />}
              </button>
            ))}
            {!shown.length && <span className="px-[8px] py-[14px] text-center text-[13px] text-[#9CA3AF]">Nothing matches “{q}”.</span>}
          </div>
        </div>
      )}
    </span>
  );
}

/**
 * Footer at the bottom of a task table: whose it is, a bar filled to `pct`, and
 * the hours (children). As wide as the table, with the hours under its last
 * column (Department; `--mt-cols`, as in SprintTaskTable).
 */
function BarFooter({ icon, title, pct, color = "#0091FF", label, children }: { icon: ReactNode; title: string; pct: number; color?: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-[12px] gap-y-[6px] pl-[46px] pr-[20px] py-[12px] border-t border-solid border-x-0 border-b-0 border-[#EEF0F3] rounded-b-[12px] bg-[#FAFBFC] md:grid md:[grid-template-columns:minmax(0,_1fr)_var(--mt-cols)]">
      <span className="grow basis-[200px] min-w-0 flex items-center gap-[12px] md:[grid-column:1/5]">
        {icon}
        <span className="min-w-0 truncate text-[13px] font-medium text-[#111827]">{title}</span>
        <span className="grow min-w-[60px] h-[8px] rounded-full bg-[#F1F3F5] overflow-hidden" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${title}: ${label}`}>
          <span className="block h-full rounded-full" style={{ width: pct + "%", background: color }} />
        </span>
      </span>
      <span className="text-[12px] tabular-nums text-[#6B7280]">{children}</span>
    </div>
  );
}

// Planned hours above the maximum are red, below the minimum amber (Settings → Sprints).
const LEVEL_TEXT: Record<string, string> = { over: "#B91C1C", under: "#B45309" };
const LEVEL_BAR: Record<string, string> = { over: "#DC2626", under: "#F59E0B" };
/** "above 100%" / "below 70%"; "" when within the limits. */
const levelNote = (level: string, limits: PlanLimits) => (level === "over" ? `above ${limits.max}%` : level === "under" ? `below ${limits.min}%` : "");
const levelTip = (level: string, limits: PlanLimits) => (level === "over" ? `Above the ${limits.max}% maximum` : level === "under" ? `Below the ${limits.min}% minimum` : undefined);

/**
 * "94h 45m free" in the team's sum row: a button opening who has free time in the
 * sprint (most free first: free hours, planned of their own time). Picking someone
 * filters the page to them.
 */
function FreePeople({ text, sprint, people, onPick }: { text: string; sprint: SprintRowV; people: PersonLoad[]; onPick: (uid: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, setOpen);
  const free = people.filter((p) => p.freeMins > 0).sort((a, b) => b.freeMins - a.freeMins || a.name.localeCompare(b.name));
  return (
    <span className="shrink-0 relative inline-block" ref={ref}>
      <button
        type="button"
        className="border-0 bg-transparent p-0 font-sans text-[12px] font-medium text-[#0060AD] underline decoration-dotted underline-offset-[3px] cursor-pointer tabular-nums"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {text}
      </button>
      {open && (
        <div role="dialog" aria-label={`Who has free time in ${sprint.name}`} className={popover + " left-0 bottom-[26px] w-[300px]"}>
          <div className={menuTitle}>
            Free time in {sprint.name} · {free.length} {free.length === 1 ? "person" : "people"}
          </div>
          <ul className="zt-scroll m-0 p-0 list-none max-h-[280px] overflow-y-auto flex flex-col gap-[2px]">
            {free.map((p) => (
              <li key={p.uid}>
                <button
                  type="button"
                  className={menuOpt + " py-[6px]"}
                  onClick={() => {
                    setOpen(false);
                    onPick(p.uid);
                  }}
                  data-tip={`Show ${p.name.split(/\s+/)[0]}'s tasks`}
                >
                  <Avatar person={p} size={24} />
                  <span className="grow min-w-0 flex flex-col">
                    <span className="truncate text-[13px] text-[#111827]">{p.name}</span>
                    <span className="text-[11px] text-[#9CA3AF] tabular-nums">
                      {hoursLabel(p.planned)} of {hoursLabel(p.capacity)} planned
                    </span>
                  </span>
                  <span className="shrink-0 text-[13px] font-semibold text-[#166534] tabular-nums">{hoursLabel(p.freeMins)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </span>
  );
}

/**
 * The picked person's load on a sprint (page filtered to one assignee): planned
 * hours against their own time in the sprint, with a note when that's outside
 * the limits.
 */
function PersonLoadBar({ sprint, person }: { sprint: SprintRowV; person: PersonLoad | undefined }) {
  if (!person) return null;
  const { planned, capacity, level } = person;
  const pct = capacity ? Math.round((planned / capacity) * 100) : 0;
  return (
    <BarFooter icon={<Avatar person={person} size={22} />} title={person.name} pct={Math.min(100, pct)} color={LEVEL_BAR[level] || "#0091FF"} label={`${hoursLabel(planned)} of ${hoursLabel(capacity)} planned`}>
      <span style={{ color: LEVEL_TEXT[level] || "#111827", fontWeight: 600 }}>{hoursLabel(planned)}</span>
      {" / "}
      {hoursLabel(capacity)}
      {level && " · " + levelNote(level, sprint.limits)}
    </BarFooter>
  );
}

/**
 * The picked person's out of sprint work: the estimates of their finished
 * tasks against all they estimated.
 */
function OutOfSprintProgress({ person }: { person: PersonLoad | undefined }) {
  if (!person?.planned) return null;
  const { planned, completed } = person;
  return (
    <BarFooter icon={<Avatar person={person} size={22} />} title={person.name} pct={Math.round((completed / planned) * 100)} label={`${hoursLabel(completed)} of ${hoursLabel(planned)} completed`}>
      <span style={{ color: "#111827", fontWeight: 600 }}>{hoursLabel(completed)}</span>
      {" / "}
      {hoursLabel(planned)}
    </BarFooter>
  );
}

const daysLabel = (n: number) => n + (n === 1 ? " day" : " days");

const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

/** Progress cell: a bar and the percentage (`label` says it in words; `barClass` can hide the bar on phones). */
function ProgressBar({ completed, planned, label, barClass = "" }: { completed: number; planned: number; label: string; barClass?: string }) {
  const pct = percent(completed, planned);
  return (
    <span className="min-w-0 flex items-center gap-[10px]">
      <span className={"grow min-w-0 h-[8px] rounded-full bg-[#F1F3F5] overflow-hidden " + barClass} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
        <span className="block h-full rounded-full bg-[#0091FF]" style={{ width: pct + "%" }} />
      </span>
      <span className="shrink-0 w-[34px] text-right text-[12px] text-[#6B7280] tabular-nums">{pct}%</span>
    </span>
  );
}

/** A number with what it is, like the Dashboard's (`tip` explains it on hover). */
function StatTile({ value, label, tip }: { value: ReactNode; label: string; tip?: string }) {
  return (
    <div className="min-h-[64px] box-border px-[20px] py-[10px] rounded-[12px] border border-solid border-[#EEF0F3] bg-white flex items-center gap-[10px]" data-tip={tip}>
      <span className="shrink-0 text-[26px] leading-[30px] font-semibold tracking-[-0.02em] text-[#111827]">{value}</span>
      <span className="min-w-0 text-[13px] font-medium text-[#6B7280]">{label}</span>
    </div>
  );
}

const DEPT_GRID =
  "grid [grid-template-columns:14px_minmax(0,1fr)_64px_44px] gap-[8px] sm:[grid-template-columns:14px_minmax(0,1.2fr)_100px_minmax(0,1fr)] sm:gap-[12px] items-center px-[20px]";

/** Done and Progress of a department or a person. */
function DoneCells({ name, count }: { name: string; count: { done: number; total: number } }) {
  return (
    <Fragment>
      <span className="text-[13px] text-[#374151] tabular-nums">
        {count.done} of {count.total}
      </span>
      <ProgressBar completed={count.done} planned={count.total} label={`${name}: ${count.done} of ${count.total} tasks completed`} barClass="hidden sm:block" />
    </Fragment>
  );
}

type Depts = SprintRowV["stats"]["sprintDepts"];

/**
 * Sprint overview: how much of some tasks each department has completed.
 * Clicking a department shows its people. `depts` null: not recorded (a sprint
 * completed earlier).
 */
function DepartmentTable({ title, depts, emptyText }: { title: string; depts: Depts; emptyText: string }) {
  const [openDepts, setOpenDepts] = useState<string[]>([]);
  return (
    <section className="shrink-0 rounded-[12px] border border-solid border-[#EEF0F3] bg-white overflow-hidden" aria-label={title}>
      <header className="p-[14px_20px]">
        <h3 className="m-0 text-[15px] font-semibold text-[#111827]">{title}</h3>
      </header>
      {!!depts?.length && (
        <div className={"h-[38px] bg-[#FAFBFC] text-[12px] font-medium text-[#6B7280] border-t border-solid border-x-0 border-b-0 border-[#EEF0F3] " + DEPT_GRID}>
          <span />
          <span>Department</span>
          <span>Done</span>
          <span className="text-right sm:text-left">
            <span className="sr-only sm:not-sr-only">Progress</span>
          </span>
        </div>
      )}
      {(depts || []).map((d) => {
        const name = d.dept || "No department";
        const isOpen = openDepts.includes(d.dept);
        return (
          <div key={d.dept} className="border-t border-solid border-x-0 border-b-0 border-[#F3F4F6]">
            <button
              type="button"
              className={"zt-row w-full h-[44px] border-0 bg-transparent font-sans text-left cursor-pointer " + DEPT_GRID}
              aria-expanded={isOpen}
              onClick={() => setOpenDepts((now) => (isOpen ? now.filter((x) => x !== d.dept) : [...now, d.dept]))}
            >
              <svg className="relative pointer-events-none max-w-none transition-transform" style={{ transform: isOpen ? "none" : "rotate(-90deg)" }} width="16" height="16" viewBox="0 0 24 24" fill="#6B7280" stroke="#6B7280" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 10l5 5 5-5z" />
              </svg>
              <span className="truncate text-[14px] text-[#111827]">{name}</span>
              <DoneCells name={name} count={d} />
            </button>
            {isOpen && (
              <ul className="m-0 p-0 list-none bg-[#FAFBFC]">
                {d.people.map((p) => (
                  <li key={p.uid} className={"h-[44px] border-t border-solid border-x-0 border-b-0 border-[#EEF0F3] " + DEPT_GRID}>
                    <span />
                    <span className="min-w-0 flex items-center gap-[10px]">
                      <Avatar person={p} size={24} />
                      <span className="truncate text-[13px] text-[#111827]">{p.name}</span>
                    </span>
                    <DoneCells name={p.name} count={p} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
      {!depts?.length && (
        <p className="m-0 px-[20px] py-[14px] text-[13px] text-[#9CA3AF] border-t border-solid border-x-0 border-b-0 border-[#F3F4F6]">{depts ? emptyText : "Not recorded for this sprint."}</p>
      )}
    </section>
  );
}

const OUTCOME_GRID =
  "grid [grid-template-columns:minmax(0,1fr)_44px] gap-[8px] sm:[grid-template-columns:minmax(0,1fr)_104px_24px_76px_110px] sm:gap-[12px] lg:[grid-template-columns:minmax(0,1fr)_110px_160px_90px_220px] items-center px-[20px]";

type OutcomeV = NonNullable<SprintRowV["stats"]["outcomes"]>[number];

/** Status, assignee and due date of an outcome (hidden on phones). */
function OutcomeCells({ row }: { row: OutcomeV }) {
  const [bg, fg] = statusChip(row.status, row.statusColor);
  return (
    <Fragment>
      <span className="hidden sm:flex min-w-0">
        {row.statusLabel && (
          <span className="h-[24px] px-[8px] rounded-[6px] text-[12px] font-semibold inline-flex items-center min-w-0" style={{ background: bg, color: fg }}>
            <span className="truncate">{row.statusLabel}</span>
          </span>
        )}
      </span>
      <span className="hidden sm:flex min-w-0 items-center gap-[8px]" data-tip={row.assignee.name}>
        <Avatar person={row.assignee} size={24} />
        <span className="sr-only lg:not-sr-only lg:truncate text-[13px] text-[#374151]">{row.assignee.name}</span>
      </span>
      <span className="hidden sm:block truncate text-[13px] whitespace-nowrap" style={{ color: row.overdue ? "#B91C1C" : "#374151", fontWeight: row.overdue ? 600 : 400 }}>
        {row.dueLabel || <span className="text-[#C4C9D1]">—</span>}
      </span>
    </Fragment>
  );
}

/** The name of an outcome, opening its task (unless the task is gone). */
function OutcomeName({ row }: { row: OutcomeV }) {
  const text = "min-w-0 max-w-full truncate text-[14px] text-[#111827]";
  if (!row.open) return <span className={text}>{row.name}</span>;
  return (
    <button type="button" onClick={row.open} className={text + " border-0 bg-transparent p-0 font-sans text-left cursor-pointer hover:underline"}>
      {row.name}
    </button>
  );
}

/**
 * Sprint overview: what the sprint is for. Each of its main tasks with Outcome
 * set to Yes, with how many of its steps (subtasks in the sprint) are done.
 * `outcomes` null: not recorded (a sprint completed earlier).
 */
function OutcomeTable({ sprint, outcomes }: { sprint: SprintRowV; outcomes: SprintRowV["stats"]["outcomes"] }) {
  const sum = (key: "stepsTotal" | "stepsDone") => (outcomes || []).reduce((n, o) => n + o[key], 0);
  const steps = sum("stepsTotal");
  const stepsDone = sum("stepsDone");
  return (
    <section className="shrink-0 rounded-[12px] border border-solid border-[#EEF0F3] bg-white overflow-hidden" aria-label="Sprint outcome">
      <header className="flex flex-wrap items-center justify-between gap-x-[24px] gap-y-[10px] p-[14px_20px]">
        <h3 className="min-w-0 m-0 text-[15px] font-semibold text-[#111827]">{sprint.name} outcome</h3>
        {!!outcomes?.length && (
          <div className="flex items-center gap-[12px]">
            <span className="text-[13px] font-medium text-[#374151]">Achieved</span>
            <span className="w-[180px] flex">
              <span className="grow min-w-0">
                <ProgressBar completed={stepsDone} planned={steps} label={`Achieved: ${stepsDone} of ${steps} steps done`} />
              </span>
            </span>
          </div>
        )}
      </header>
      {!!outcomes?.length && (
        <div className={"h-[38px] bg-[#FAFBFC] text-[12px] font-medium text-[#6B7280] border-t border-solid border-x-0 border-b-0 border-[#EEF0F3] " + OUTCOME_GRID}>
          <span>Outcome</span>
          <span className="hidden sm:block">Status</span>
          <span className="hidden sm:block">
            <span className="sr-only lg:not-sr-only">Assignee</span>
          </span>
          <span className="hidden sm:block">Due date</span>
          <span className="text-right sm:text-left">Steps</span>
        </div>
      )}
      {(outcomes || []).map((o) => (
        <div key={o.id} className={"min-h-[44px] box-border border-t border-solid border-x-0 border-b-0 border-[#F3F4F6] " + OUTCOME_GRID}>
          <span className="min-w-0 flex">
            <OutcomeName row={o} />
          </span>
          <OutcomeCells row={o} />
          <span className="min-w-0 flex items-center justify-end sm:justify-start gap-[10px]">
            <span
              className="hidden sm:block grow min-w-0 h-[8px] rounded-full bg-[#F1F3F5] overflow-hidden"
              role="meter"
              aria-valuemin={0}
              aria-valuemax={o.stepsTotal}
              aria-valuenow={o.stepsDone}
              aria-label={`${o.name}: ${o.stepsDone} of ${o.stepsTotal} steps done`}
            >
              <span className="block h-full rounded-full bg-[#0091FF]" style={{ width: percent(o.stepsDone, o.stepsTotal) + "%" }} />
            </span>
            <span className="shrink-0 w-[34px] text-right text-[13px] text-[#374151] tabular-nums">
              {o.stepsDone}/{o.stepsTotal}
            </span>
          </span>
        </div>
      ))}
      {!outcomes?.length && (
        <p className="m-0 px-[20px] py-[14px] text-[13px] text-[#9CA3AF] border-t border-solid border-x-0 border-b-0 border-[#F3F4F6]">
          {outcomes ? "No outcomes yet. Set a task’s Outcome to Yes to list it here." : "Not recorded for this sprint."}
        </p>
      )}
    </section>
  );
}

/**
 * Sprint overview (owners): all the work in the sprint's dates (its own tasks
 * and the out of sprint ones) with how much is completed, the out of sprint
 * tasks with how much of them is, what came of its main tasks, and both kinds
 * by department and person.
 */
function SprintOverview({ sprint }: { sprint: SprintRowV }) {
  const { total, done, out, outDone, sprintDepts, outDepts, outcomes } = sprint.stats;
  // A sprint completed before these were recorded shows what it has ("—" otherwise).
  const missing = "Not recorded for this sprint";
  const all = total + (out ?? 0);
  return (
    <Fragment>
      <div className="shrink-0 grid grid-cols-2 lg:grid-cols-4 gap-[16px]">
        <StatTile value={all} label={all === 1 ? "Total task" : "Total tasks"} tip={out === null ? "Out of sprint tasks weren't recorded for this sprint" : undefined} />
        <StatTile value={outDone === null ? "—" : percent(done + outDone, all) + "%"} label="Completed" tip={outDone === null ? missing : undefined} />
        <StatTile value={out ?? "—"} label="Out of sprint" tip={out === null ? missing : undefined} />
        <StatTile value={outDone === null || !out ? "—" : percent(outDone, out) + "%"} label="Out of sprint completed" tip={outDone === null ? missing : !out ? "No out of sprint tasks" : undefined} />
      </div>
      <DepartmentTable key={"sprint-" + sprint.id} title="Sprint tasks" depts={sprintDepts} emptyText="No tasks in this sprint yet." />
      {/* An upcoming sprint has none yet. */}
      {!sprint.isPlanned && <DepartmentTable key={"out-" + sprint.id} title="Out of sprint tasks" depts={outDepts} emptyText="No out of sprint tasks." />}
      <OutcomeTable key={"outcome-" + sprint.id} sprint={sprint} outcomes={outcomes} />
    </Fragment>
  );
}

/**
 * The sum row of a sprint's Team view (no person picked): how much of the whole
 * sprint is completed, and everyone's planned hours (every member, and guests
 * with work in the sprint) against the sum of each one's own time in it,
 * narrowed to a department when the page is filtered by one (by each person's
 * own). Its free time opens who has it.
 */
function TeamTotal({ sprint, dept, onPickPerson }: { sprint: SprintRowV; dept: string; onPickPerson: (uid: string) => void }) {
  // Every member (even with nothing planned yet), and anyone else with work in it (e.g. a guest).
  const people = sprint.load.filter((p) => (p.member || p.planned > 0) && (!dept || (p.dept || "~") === dept));
  if (!people.length) return null;
  const sum = (key: "planned" | "capacity" | "freeMins" | "completed") => people.reduce((s, p) => s + (p[key] || 0), 0);
  const label = dept ? (dept === "~" ? "No department" : dept) : "Team";
  const planned = sum("planned");
  const capacity = sum("capacity");
  const free = sum("freeMins");
  const level = capacity ? plannedLevel(sprint.limits, planned, capacity) : "";
  return (
    <div className={"min-h-[46px] box-border px-[20px] py-[6px] border-t border-solid border-x-0 border-b-0 border-[#EEF0F3] rounded-b-[12px] bg-[#FAFBFC] " + TEAM_GRID}>
      <span />
      <span className="min-w-0 flex items-center gap-[10px]">
        <span className="shrink-0 w-[24px] h-[24px] rounded-full bg-[#E6F4FF] text-[#0060AD] inline-flex items-center justify-center" aria-hidden="true">
          <Icon d={["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"]} size={13} />
        </span>
        <span className="min-w-0 flex flex-wrap items-center gap-x-[10px] gap-y-[2px]">
          <span className="text-[13px] font-medium text-[#111827] whitespace-nowrap">
            {label} · {people.length} {people.length === 1 ? "person" : "people"}
          </span>
          {free > 0 && <FreePeople text={hoursLabel(free) + " free"} sprint={sprint} people={people} onPick={onPickPerson} />}
        </span>
      </span>
      <span />
      <span />
      <ProgressBar completed={sum("completed")} planned={planned} label={`${label}: ${hoursLabel(sum("completed"))} of ${hoursLabel(planned)} completed`} />
      <span className="text-right text-[13px] tabular-nums" data-tip={levelTip(level, sprint.limits)}>
        <span style={{ color: LEVEL_TEXT[level] || "#111827", fontWeight: 600 }}>{hoursLabel(planned)}</span>
        <span className="text-[#9CA3AF]"> / {hoursLabel(capacity)}</span>
      </span>
    </div>
  );
}

/**
 * Add tasks to a sprint: the backlog (open tasks in no sprint) across every
 * project you can open, narrowed by the page's Assignee / Department filters
 * and a search, with checkboxes.
 */
function AddTasksDialog({ sprint, rows, filterNote, onAdd, onClose }: { sprint: SprintRowV; rows: OpenTaskRow[]; filterNote: string; onAdd: (ids: string[]) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const needle = q.trim().toLowerCase();
  const shown = rows.filter(
    (r) => r.canMove && (!needle || r.name.toLowerCase().includes(needle) || r.projectName.toLowerCase().includes(needle) || r.assignee.name.toLowerCase().includes(needle)),
  );
  const all = shown.length > 0 && shown.every((r) => picked.includes(r.id));
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={onClose} onKeyDown={(ev) => ev.key === "Escape" && (ev.stopPropagation(), onClose())}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Add tasks to ${sprint.name}`}
        className="zt-fluid-dialog w-[600px] max-w-[calc(100vw-32px)] max-h-[min(640px,calc(100dvh-48px))] box-border rounded-[16px] border border-solid border-[#e5e7eb] bg-white font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)] flex flex-col overflow-hidden"
        onClick={(ev) => ev.stopPropagation()}
      >
        <div className="p-[20px_20px_12px] flex flex-col gap-[10px]">
          <div>
            <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Add tasks to {sprint.name}</h2>
            <p className="m-0 mt-[2px] text-[13px] text-[#6B7280]">From the backlog of every project{filterNote ? ` · ${filterNote}` : ""}</p>
          </div>
          <label className="h-[36px] box-border flex items-center gap-[8px] px-[10px] rounded-[8px] border border-solid border-[#D1D5DB] focus-within:border-[#0091FF]">
            <Icon d={["M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "m20 20-3.5-3.5"]} />
            <input
              autoFocus
              className="grow min-w-0 border-0 outline-none p-0 font-sans text-[14px] text-[#111827] bg-transparent"
              placeholder="Search tasks, projects or people"
              aria-label="Search backlog tasks"
              value={q}
              onChange={(ev) => setQ(ev.target.value)}
            />
          </label>
        </div>
        <div className="flex items-center gap-[10px] px-[20px] h-[36px] border-t border-solid border-x-0 border-b-0 border-[#F1F3F5] text-[12px] text-[#6B7280]">
          {shown.length > 0 && (
            <input
              type="checkbox"
              className="w-[15px] h-[15px] m-0 accent-[#0070C9] cursor-pointer"
              checked={all}
              onChange={() => setPicked(all ? picked.filter((id) => !shown.some((r) => r.id === id)) : [...new Set([...picked, ...shown.map((r) => r.id)])])}
              aria-label="Select all shown tasks"
            />
          )}
          {shown.length} {shown.length === 1 ? "task" : "tasks"} in the backlog
        </div>
        <ul className="zt-scroll m-0 p-0 px-[8px] list-none grow min-h-[120px] overflow-y-auto">
          {shown.map((row) => (
            <TaskRow key={row.id} row={row} showProject selected={picked.includes(row.id)} onSelect={toggle} />
          ))}
          {!shown.length && <li className="px-[12px] py-[28px] text-center text-[13px] text-[#9CA3AF]">{rows.length ? "No backlog tasks match." : "The backlog is empty: every open task is in a sprint."}</li>}
        </ul>
        <div className="flex items-center justify-end gap-[8px] p-[12px_20px] border-t border-solid border-x-0 border-b-0 border-[#F1F3F5]">
          <button type="button" className={btn + " h-[36px]"} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={primary + " h-[36px]"}
            disabled={!picked.length}
            onClick={() => {
              onAdd(picked);
              onClose();
            }}
          >
            {picked.length ? `Add ${picked.length} ${picked.length === 1 ? "task" : "tasks"}` : "Add tasks"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Sprint picker: the sprint the page shows. The active one is picked when the
 * page opens; upcoming and previous (completed) sprints are in the list too.
 */
function SprintPicker({ sprints, value, onPick }: { sprints: SprintRowV[]; value: string; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, setOpen);
  const current = sprints.find((s) => s.id === value);
  const sections = (
    [
      ["Active", sprints.filter((s) => s.isActive)],
      ["Upcoming", sprints.filter((s) => s.isPlanned)],
      ["Previous", sprints.filter((s) => s.isDone)],
    ] as [string, SprintRowV[]][]
  ).filter(([, list]) => list.length);
  return (
    <span className="relative inline-flex" ref={ref}>
      <button type="button" className={toolbarBtn} style={toolbarStyle(false, open)} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="font-medium text-[#111827]">{current ? current.name : "Pick a sprint"}</span>
        {/* The active sprint is the usual one, so only the others are labelled. */}
        {current && !current.isActive && (
          <span className="h-[20px] inline-flex items-center px-[8px] rounded-full text-[11px] font-semibold" style={{ background: current.statusBg, color: current.statusFg }}>
            {current.statusLabel}
          </span>
        )}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.2" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className={popover + " zt-scroll left-0 top-[38px] w-[280px] max-h-[360px] overflow-y-auto"} role="listbox" aria-label="Sprint">
          {sections.map(([title, list]) => (
            <Fragment key={title}>
              <div className={menuTitle}>{title}</div>
              {list.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="option"
                  aria-selected={s.id === value}
                  className={menuOpt + " py-[6px]"}
                  style={{ background: s.id === value ? "#F3F4F6" : undefined }}
                  onClick={() => {
                    onPick(s.id);
                    setOpen(false);
                  }}
                >
                  <span className="grow min-w-0 flex flex-col">
                    <span className="truncate text-[#111827]">{s.name}</span>
                    <span className="text-[12px] text-[#9CA3AF]">{s.rangeLabel}</span>
                  </span>
                  {s.id === value && <Check />}
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </span>
  );
}

// Team view grid, shared by the person rows and their task breakdown so the
// columns line up: chevron · Person / Name · Tasks / Due date · Available /
// Priority · Progress · Hours / Estimate (right-aligned).
// (The 14px chevron column and the gap put Person where the task table has Name.)
const TEAM_GRID = "grid [grid-template-columns:14px_minmax(0,1.2fr)_100px_90px_minmax(0,1fr)_140px] gap-[12px] items-center";

/** Due date, Priority and Estimate cells of a breakdown row. */
function BreakdownCells({ row, estimate }: { row: OpenTaskRow; estimate: string }) {
  return (
    <Fragment>
      <span className="min-w-0 truncate text-[12px] tabular-nums" style={{ color: row.overdue ? "#B91C1C" : "#6B7280", fontWeight: row.overdue ? 600 : 400 }}>
        {row.dueLabel || <span className="text-[#C4C9D1]">—</span>}
      </span>
      <span className="min-w-0 flex items-center gap-[6px] text-[12px] text-[#374151] whitespace-nowrap">
        {row.priority ? (
          <Fragment>
            <svg className="shrink-0" width="12" height="12" viewBox="0 0 24 24" fill={PRIORITY_COLOR[row.priority] || "#9CA3AF"} stroke={PRIORITY_COLOR[row.priority] || "#9CA3AF"} strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 21V4h11l-2 4 2 4H5" />
            </svg>
            <span className="truncate">{row.priority}</span>
          </Fragment>
        ) : (
          <span className="text-[#C4C9D1]">—</span>
        )}
      </span>
      <span />
      <span className="min-w-0 truncate text-right text-[13px] tabular-nums text-[#374151]">{estimate || <span className="text-[#C4C9D1]">—</span>}</span>
    </Fragment>
  );
}

type LeaveDeps = { set: (uid: string, days: string[], leave: boolean) => void; prefs: Parameters<typeof formatDate>[1] };

/**
 * A person's Available days in the Team view, and their leave: the sprint's
 * working days to tick as leave (it takes those days out of their available
 * hours). Their own, or anyone's for owners and managers; others see the list.
 */
function LeaveCell({ person: p, deps }: { person: PersonLoad; deps: LeaveDeps }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, setOpen);
  const on = new Set(p.leave);
  const away = p.leave.length;
  return (
    <span className="relative min-w-0 inline-flex" ref={ref}>
      <button
        type="button"
        className="zt-cell h-[28px] -ml-[6px] px-[6px] rounded-[6px] border-0 bg-transparent font-sans text-[13px] text-[#374151] tabular-nums cursor-pointer inline-flex items-center gap-[4px] whitespace-nowrap"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${p.name}: ${daysLabel(p.days)} available${away ? `, ${daysLabel(away)} on leave` : ""}. ${p.canSetLeave ? "Edit leave" : "Show leave"}`}
        data-tip={away ? `${daysLabel(away)} on leave` : undefined}
        onClick={() => setOpen(!open)}
      >
        {daysLabel(p.days)}
        {away > 0 && <span className="h-[18px] px-[5px] rounded-[4px] bg-[#FEF3C7] text-[#92400E] text-[11px] font-medium inline-flex items-center">−{away}</span>}
      </button>
      {open && (
        <div role="dialog" aria-label={`${p.name}’s leave`} className={popover + " left-[-6px] top-[32px] w-[260px] cursor-default"}>
          <div className={menuTitle}>Leave · {p.name}</div>
          <p className="m-0 px-[8px] pb-[6px] text-[12px] leading-[17px] text-[#6B7280]">
            {p.canSetLeave ? "Tick the days off. They don’t count toward the available hours." : "Days off in this sprint. They don’t count toward the available hours."}
          </p>
          <ul className="zt-scroll m-0 p-0 list-none max-h-[280px] overflow-y-auto flex flex-col gap-[2px]">
            {p.dates.map((d) => (
              <li key={d}>
                <label className={menuOpt + (p.canSetLeave ? "" : " cursor-default")}>
                  <input
                    type="checkbox"
                    className="m-0 w-[15px] h-[15px] accent-[#0070C9]"
                    checked={on.has(d)}
                    disabled={!p.canSetLeave}
                    onChange={(ev) => deps.set(p.uid, [d], ev.target.checked)}
                  />
                  <span className="flex-1">{formatDate(d, deps.prefs, { weekday: true })}</span>
                  {on.has(d) && <span className="text-[12px] text-[#92400E]">Leave</span>}
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-[4px] px-[8px] pt-[8px] pb-[4px] border-t border-solid border-x-0 border-b-0 border-[#F3F4F6] flex items-center justify-between text-[12px] text-[#6B7280] tabular-nums">
            <span>{daysLabel(p.days)} available</span>
            <span className="font-semibold text-[#111827]">{p.capLabel}</span>
          </div>
        </div>
      )}
    </span>
  );
}

/**
 * Team view of a sprint: one row per person with how much of their work is
 * completed (estimates of finished tasks of all they have in it) and the hours
 * they're occupied (planned of their own time in the sprint). Clicking a row shows the
 * breakdown: each of their tasks with its estimate, and their manager time on
 * tasks they manage. `estimateOnly` (out of sprint work, which isn't planned
 * against anyone's hours): just the estimated time, no bar or capacity.
 */
function TeamTable({
  sprint,
  dept,
  estimateOnly = false,
  emptyText = "No one in this department.",
  leave,
}: {
  sprint: SprintRowV;
  dept: string;
  estimateOnly?: boolean;
  emptyText?: string;
  /** The Available cell's leave editor (the sprint's own table only). */
  leave?: LeaveDeps;
}) {
  const [openIds, setOpenIds] = useState<string[]>([]);
  const people = sprint.load.filter((p) => (p.member || p.planned > 0) && (!dept || (p.dept || "~") === dept)).sort((a, b) => b.planned - a.planned || a.name.localeCompare(b.name));
  if (!people.length) {
    return <p className="m-0 px-[20px] py-[14px] text-[13px] text-[#9CA3AF] border-t border-solid border-x-0 border-b-0 border-[#EEF0F3]">{emptyText}</p>;
  }
  const grid = TEAM_GRID;
  return (
    <div className="border-t border-solid border-x-0 border-b-0 border-[#EEF0F3]">
      <div className={"h-[38px] px-[20px] bg-[#FAFBFC] border-b border-solid border-x-0 border-t-0 border-[#EEF0F3] text-[12px] font-medium text-[#6B7280] " + grid}>
        <span />
        <span>Person</span>
        <span>Tasks</span>
        <span>{estimateOnly ? "" : "Available"}</span>
        <span>{estimateOnly ? "" : "Progress"}</span>
        <span className="text-right">{estimateOnly ? "Estimated time" : "Hours"}</span>
      </div>
      {people.map((p) => {
        const isOpen = openIds.includes(p.uid);
        const assigned = sprint.tasks.filter((r) => r.assignee.uid === p.uid);
        const managed = sprint.tasks.filter((r) => r.pmUid === p.uid && r.pmEstimate > 0);
        // Their tasks with the estimate, then the ones they manage with their own time on it.
        const breakdown: [string, OpenTaskRow, string, boolean?][] = [...assigned.map((r): [string, OpenTaskRow, string] => [r.id, r, r.estLabel]), ...managed.map((r): [string, OpenTaskRow, string, boolean] => ["pm-" + r.id, r, hoursLabel(r.pmEstimate), true])];
        return (
          <div key={p.uid} className="border-b border-solid border-x-0 border-t-0 border-[#F3F4F6] last:border-b-0">
            {/* The row opens the breakdown (a button behind its cells); the Available cell has its own leave button. */}
            <div className={"zt-row relative w-full h-[44px] px-[20px] box-border font-sans text-left " + grid}>
              <button
                type="button"
                className="absolute inset-0 w-full h-full border-0 bg-transparent p-0 cursor-pointer"
                aria-expanded={isOpen}
                aria-label={(isOpen ? "Hide " : "Show ") + p.name + "’s tasks"}
                onClick={() => setOpenIds(isOpen ? openIds.filter((x) => x !== p.uid) : [...openIds, p.uid])}
              />
              <svg className="max-w-none transition-transform" style={{ transform: isOpen ? "none" : "rotate(-90deg)" }} width="16" height="16" viewBox="0 0 24 24" fill="#6B7280" stroke="#6B7280" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
                <path d="M7 10l5 5 5-5z" />
              </svg>
              <span className="relative pointer-events-none min-w-0 flex items-center gap-[10px]">
                <Avatar person={p} size={24} />
                <span className="truncate text-[14px] text-[#111827]">{p.name}</span>
              </span>
              <span className="relative pointer-events-none text-[13px] text-[#374151] tabular-nums">{p.tasks}</span>
              {estimateOnly ? (
                <span />
              ) : leave ? (
                <LeaveCell person={p} deps={leave} />
              ) : (
                <span className="relative pointer-events-none text-[13px] text-[#374151] tabular-nums">{daysLabel(p.days)}</span>
              )}
              {estimateOnly ? (
                <span />
              ) : (
                <span className="relative pointer-events-none">
                  <ProgressBar completed={p.completed} planned={p.planned} label={`${p.name}: ${hoursLabel(p.completed)} of ${hoursLabel(p.planned)} completed`} />
                </span>
              )}
              <span className="relative pointer-events-none text-right text-[13px] tabular-nums" data-tip={estimateOnly ? undefined : levelTip(p.level, sprint.limits)}>
                <span style={{ color: (!estimateOnly && LEVEL_TEXT[p.level]) || "#111827", fontWeight: 600 }}>{p.plannedLabel}</span>
                {!estimateOnly && <span className="text-[#9CA3AF]"> / {p.capLabel}</span>}
              </span>
            </div>
            {isOpen && (
              <div className="bg-[#FAFBFC] border-t border-solid border-x-0 border-b-0 border-[#F3F4F6]">
                {!breakdown.length ? (
                  <p className={"m-0 h-[40px] px-[20px] text-[13px] text-[#9CA3AF] " + TEAM_GRID}>
                    <span />
                    <span>No tasks in this sprint yet.</span>
                  </p>
                ) : (
                  <ul className="m-0 p-0 list-none">
                    <li aria-hidden="true" className={"h-[32px] px-[20px] text-[12px] font-medium text-[#6B7280] " + TEAM_GRID}>
                      <span />
                      <span>Name</span>
                      <span>Due date</span>
                      <span>Priority</span>
                      <span />
                      <span className="text-right">Estimate</span>
                    </li>
                    {breakdown.map(([key, r, estimate, manages]) => (
                      <li key={key}>
                        <button type="button" onClick={r.open} className={"zt-cell w-full h-[40px] px-[20px] border-0 border-t border-solid border-[#EEF0F3] bg-transparent font-sans text-left cursor-pointer " + TEAM_GRID}>
                          <span />
                          <span className="min-w-0 flex items-center gap-[10px]">
                            <span
                              className="shrink-0 w-[12px] h-[12px] box-border rounded-full"
                              style={{ border: "2px solid " + r.statusColor, background: r.done ? r.statusColor : "transparent" }}
                              aria-label={"Status: " + r.statusLabel}
                              role="img"
                            />
                            <span className="min-w-0 truncate text-[13px]" style={{ color: r.done ? "#9CA3AF" : "#111827", textDecoration: r.done ? "line-through" : "none" }}>
                              {r.name}
                            </span>
                            {manages && <span className="shrink-0 h-[18px] px-[6px] rounded-[4px] bg-[#F3F4F6] text-[#6B7280] text-[11px] inline-flex items-center">Manager</span>}
                          </span>
                          <BreakdownCells row={r} estimate={estimate} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The sprint the page opens on: the active one, else the next planned one, else the latest completed. */
const defaultSprintId = (asp: Asp) => (asp.sprints.find((s) => s.isActive) || asp.sprints.find((s) => s.isPlanned) || asp.completed[0])?.id || "";

type Dialog = { type: "new"; draft: ReturnType<Asp["newDraft"]> } | { type: "edit" | "complete" | "delete" | "add"; id: string };

export function AllSprintsView({ asp }: { asp: Asp }) {
  // The sprint shown ("" = the default one).
  const [picked, setPicked] = useState("");
  // Whose tasks: your own by default; "" = the whole team; otherwise an assignee's uid ("~" = unassigned).
  const [who, setWho] = useState(asp.me);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const overview = overviewOpen && asp.isOwner;
  // Department filter: not shown for now ("" = every department; the views below still take one).
  const dept = "";
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const whoKey = (row: OpenTaskRow) => row.assignee.uid || "~";
  const deptKey = (row: OpenTaskRow) => row.dept || "~";
  const byWho = (row: OpenTaskRow) => !who || whoKey(row) === who;
  const byDept = (row: OpenTaskRow) => !dept || deptKey(row) === dept;
  const team = !who;

  const find = (id: string) => asp.sprints.find((s) => s.id === id);
  const sprint = find(picked) || find(defaultSprintId(asp)) || null;
  const sprintRows = sprint ? sprint.tasks : [];
  const rows = sprintRows.filter((r) => byWho(r) && byDept(r));
  // Unplanned work in the sprint's dates, shown in its own table below.
  const outAll = sprint?.outOfSprint || [];
  const outRows = outAll.filter((r) => byWho(r) && byDept(r));
  const outDone = outRows.filter((r) => r.done).length;

  // Each list counts tasks within the other filter (people in the picked
  // department, departments of the picked person).
  const countBy = (list: OpenTaskRow[], key: (r: OpenTaskRow) => string) => {
    const m = new Map<string, number>();
    for (const r of list) m.set(key(r), (m.get(key(r)) || 0) + 1);
    return m;
  };
  const peopleCounts = countBy([...sprintRows, ...outAll].filter(byDept), whoKey);
  const people: Item[] = asp.people
    .map((p) => {
      const key = p.uid || "~";
      return { ...p, key, count: peopleCounts.get(key) || 0, label: p.uid ? p.name : "Unassigned", icon: <Avatar person={p} size={22} /> };
    })
    .filter((p) => p.count > 0 || p.key === who)
    // You first, then by name; Unassigned last.
    .sort((a, b) => (a.uid === asp.me ? -1 : b.uid === asp.me ? 1 : 0));

  const editing = dialog?.type === "edit" ? find(dialog.id) : null;
  const completing = dialog?.type === "complete" ? find(dialog.id) : null;
  const deleting = dialog?.type === "delete" ? find(dialog.id) : null;
  const adding = dialog?.type === "add" ? find(dialog.id) : null;
  const close = () => setDialog(null);
  const filterNote = [who && "Assignee: " + (people.find((p) => p.key === who)?.label || ""), dept && "Department: " + (dept === "~" ? "None" : dept)].filter(Boolean).join(" · ");
  const openDialog = (type: "edit" | "complete" | "delete" | "add") => () => setDialog({ type, id: sprint!.id });
  const newSprint = () => setDialog({ type: "new", draft: asp.newDraft() });
  const done = rows.filter((r) => r.done).length;
  const mine = who === asp.me && !overview;
  const show = (person: string) => {
    setWho(person);
    setOverviewOpen(false);
  };
  const seg = (on: boolean) =>
    "h-[28px] px-[10px] rounded-[6px] border-0 font-sans text-[13px] font-medium cursor-pointer " + (on ? "bg-white text-[#111827] shadow-[0_1px_2px_rgba(17,24,39,0.08)]" : "bg-transparent text-[#6B7280]");

  return (
    <main className="zt-page zt-page-all-sprints zt-scroll grow min-h-0 overflow-y-auto [scrollbar-gutter:stable] box-border [padding:24px_32px_40px] flex flex-col [gap:16px]">
      <div className="flex flex-wrap items-center justify-between gap-[12px]">
        <div className="flex flex-wrap items-center gap-[10px]">
          {asp.sprints.length > 0 && <SprintPicker sprints={asp.sprints} value={sprint?.id || ""} onPick={setPicked} />}
          {asp.canManage && (
            <button type="button" className={primary} onClick={newSprint}>
              <Icon d={["M12 5v14", "M5 12h14"]} />
              New sprint
            </button>
          )}
        </div>
        {sprint && (
          <div className="flex flex-wrap items-center gap-[8px]">
            {!overview && (who !== asp.me || dept) && (
              <button
                type="button"
                className="zt-cell h-[32px] px-[8px] rounded-[6px] border-0 bg-transparent font-sans text-[13px] font-medium text-[#0070C9] cursor-pointer"
                onClick={() => {
                  setWho(asp.me);
                }}
                data-tip="Back to my tasks"
              >
                Reset
              </button>
            )}
            {!overview && (people.length > 0 || who) && (
              <FilterDropdown title="Assignee" allLabel="Everyone" search="Search people" items={people} total={[...sprintRows, ...outAll].filter(byDept).length} value={who} onChange={setWho} plainValue={asp.me} />
            )}
            {/* Last, so it stays in place whatever is beside it. */}
            <div role="group" aria-label="Show" className="shrink-0 h-[32px] box-border inline-flex items-center gap-[2px] p-[2px] rounded-[8px] bg-[#F1F3F5]">
              <button type="button" className={seg(mine)} aria-pressed={mine} onClick={() => show(asp.me)}>
                My tasks
              </button>
              <button type="button" className={seg(team && !overview)} aria-pressed={team && !overview} onClick={() => show("")}>
                Team
              </button>
              {asp.isOwner && (
                <button type="button" className={seg(overview)} aria-pressed={overview} onClick={() => setOverviewOpen(true)}>
                  Sprint overview
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {sprint && overview && <SprintOverview sprint={sprint} />}
      {sprint && !overview && (
        <section className="shrink-0 rounded-[12px] border border-solid border-[#EEF0F3] bg-white" aria-label={sprint.name}>
          <header className="flex flex-wrap items-start gap-[12px] p-[14px_16px]">
            <div className="grow min-w-[220px] flex flex-col gap-[12px]">
              <h3 className="m-0 text-[15px] font-semibold text-[#111827]">{sprint.name}</h3>
              <div className="flex flex-wrap items-center gap-x-[16px] gap-y-[4px] text-[12px] text-[#6B7280] tabular-nums">
                <span className="text-[#374151] font-medium">
                  {sprint.isDone && team && !dept
                    ? `${sprint.doneCount} of ${sprint.total} done`
                    : who === asp.me
                      ? `${done} of your ${rows.length} ${rows.length === 1 ? "task" : "tasks"} done`
                      : `${done} of ${rows.length} done`}
                </span>
                <span data-tip={sprint.excludedDays.length ? "Excluded: " + sprint.excludedDays.map((d) => formatDate(d, asp.datePrefs)).join(", ") : undefined}>
                  {sprint.rangeLabel} · {daysLabel(sprint.days)}
                  {sprint.excludedDays.length > 0 && ` (${sprint.excludedDays.length} excluded)`}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-[8px] shrink-0">
              {asp.canManage && sprint.isPlanned && (
                <button type="button" className={primary} disabled={!sprint.canStart} onClick={() => asp.start(sprint.id)} data-tip={sprint.startBlocked ? "Complete the active sprint first" : undefined}>
                  Start sprint
                </button>
              )}
              {(asp.canManage || !sprint.isDone) && (
                <SprintMenu
                  key={sprint.id}
                  sprint={sprint}
                  onAdd={!sprint.isDone && openDialog("add")}
                  onEdit={asp.canManage && !sprint.isDone && openDialog("edit")}
                  onComplete={asp.canManage && sprint.isActive && openDialog("complete")}
                  onDelete={asp.canManage && openDialog("delete")}
                />
              )}
            </div>
          </header>
          {team ? (
            <TeamTable key={sprint.id} sprint={sprint} dept={dept} leave={{ set: asp.setLeave, prefs: asp.datePrefs }} />
          ) : (
            <SprintTaskTable
              key={sprint.id}
              rows={rows}
              emptyText={
                who === asp.me
                  ? sprint.isDone
                    ? "You had no tasks in this sprint."
                    : "You have no tasks in this sprint yet."
                  : !sprint.isDone
                    ? "No tasks here yet. Use “Add tasks” in the ⋯ menu to plan this sprint."
                    : "No tasks."
              }
            />
          )}
          {!sprint.isDone && (team ? <TeamTotal sprint={sprint} dept={dept} onPickPerson={setWho} /> : who !== "~" && <PersonLoadBar sprint={sprint} person={sprint.load.find((p) => p.uid === who)} />)}
        </section>
      )}

      {/* Out of sprint: same tables as the sprint's own, for its dates' unplanned work. */}
      {sprint && !overview && (sprint.isActive || (sprint.isDone && outAll.length > 0)) && (
        <section className="shrink-0 rounded-[12px] border border-solid border-[#EEF0F3] bg-white" aria-label="Out of sprint">
          <header className="flex flex-col gap-[12px] p-[14px_16px]">
            <h3 className="m-0 text-[15px] font-semibold text-[#111827]">Out of sprint</h3>
            <div className="flex flex-wrap items-center gap-x-[16px] gap-y-[4px] text-[12px] text-[#6B7280] tabular-nums">
              <span className="text-[#374151] font-medium">{who === asp.me ? `${outDone} of your ${outRows.length} ${outRows.length === 1 ? "task" : "tasks"} done` : `${outDone} of ${outRows.length} done`}</span>
            </div>
          </header>
          {team ? (
            <TeamTable key={sprint.id} sprint={{ ...sprint, tasks: outAll, load: sprint.outLoad || [] }} estimateOnly dept={dept} emptyText="No out of sprint tasks." />
          ) : (
            <SprintTaskTable key={sprint.id} rows={outRows} emptyText={who === asp.me ? "You have no out of sprint tasks." : "No out of sprint tasks."} />
          )}
          {!team && who !== "~" && <OutOfSprintProgress person={(sprint.outLoad || []).find((p) => p.uid === who)} />}
        </section>
      )}

      {!sprint && (
        <div className="rounded-[12px] border border-dashed border-[#D1D5DB] bg-[#FAFAFB] p-[28px] text-center flex flex-col items-center gap-[8px]">
          <h2 className="m-0 text-[15px] font-semibold text-[#111827]">Plan your first sprint</h2>
          <p className="m-0 max-w-[440px] text-[13px] leading-[20px] text-[#6B7280]">
            A sprint is shared by every project, usually the next {asp.sprintDays} working days. Create one, add tasks from the backlog, then start it.
          </p>
          {asp.canManage ? (
            <button type="button" className={primary + " mt-[4px]"} onClick={newSprint}>
              Create the first sprint
            </button>
          ) : (
            <p className="m-0 text-[13px] text-[#9CA3AF]">Owners and managers create sprints.</p>
          )}
        </div>
      )}

      {dialog?.type === "new" && (
        <SprintDialog
          title="New sprint"
          saveLabel="Create sprint"
          initial={dialog.draft}
          error={asp.draftError}
          endFor={asp.endFor}
          daysFor={asp.daysFor}
          isWorkDay={asp.isWorkDay}
          excludedFor={asp.excludedFor}
          prefs={asp.datePrefs}
          onSave={(d) => {
            // `create` returns the new sprint's id: show it.
            const id = asp.create(d);
            if (id) setPicked(id);
            return !!id;
          }}
          onClose={close}
        />
      )}
      {editing && (
        <SprintDialog
          title={`Edit ${editing.name}`}
          saveLabel="Save"
          initial={{ name: editing.name, goal: editing.goal, start: editing.start, end: editing.end, excludedDays: editing.excludedDays }}
          error={asp.draftError}
          endFor={asp.endFor}
          daysFor={asp.daysFor}
          isWorkDay={asp.isWorkDay}
          excludedFor={asp.excludedFor}
          prefs={asp.datePrefs}
          onSave={(d) => asp.update(editing.id, d)}
          onClose={close}
        />
      )}
      {completing && <CompleteDialog sprint={completing} planned={asp.open.filter((p) => p.isPlanned && p.id !== completing.id)} onComplete={(to) => asp.complete(completing.id, to)} onClose={close} />}
      {deleting && (
        <ConfirmDelete
          sprint={deleting}
          onDelete={() => {
            asp.remove(deleting.id);
            setPicked("");
          }}
          onClose={close}
        />
      )}
      {adding && <AddTasksDialog sprint={adding} rows={asp.backlog.filter((r) => byWho(r) && byDept(r))} filterNote={filterNote} onAdd={(ids) => asp.moveTasks(ids, adding.id)} onClose={close} />}
    </main>
  );
}
