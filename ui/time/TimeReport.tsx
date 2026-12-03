"use client";

// Prototype components/shared/TimeReport.jsx (feature-inventory B2 §4):
// period controls, filters, summary tiles and a person / project table
// whose rows open to their tasks. Markup verbatim; `r` is the report's
// values (ui/time/teamValues.ts). The Project and Person menus keep their
// open state here (Dropdown), as the prototype's do.
import { Fragment, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { InfoTip } from "@/ui/InfoTip";
import { ProjectSearchField, useProjectSearch } from "@/ui/ProjectSearch";
import type { ReportVals } from "./teamValues";

/** lib/keyboard.js activateOnKey: Enter or Space on the element itself. */
const activateOnKey = (handler: () => void) => (event: KeyboardEvent) => {
  if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
    event.preventDefault();
    handler();
  }
};

const chevPath = (d: string) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

const check = (
  <svg className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0070C9" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m5 12 5 5 9-10" />
  </svg>
);

type SegItem = { id: string; label: string; onStr: "true" | "false"; bg: string; shadow: string; fg: string; weight: number; pick: () => void };

/** Pill segmented control (same look as Settings → Preferences). */
export function Segmented({ items, label }: { items: SegItem[]; label: string }) {
  return (
    <span className="shrink-0 [height:32px] box-border flex items-center [gap:2px] [padding:2px] [border-radius:8px] [background:#F1F3F5]" role="group" aria-label={label}>
      {items.map((o) => (
        <button
          key={o.id}
          className="[height:28px] flex items-center [padding:0_10px] [border:0] [border-radius:6px] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
          style={{ background: o.bg, boxShadow: o.shadow, fontWeight: o.weight, color: o.fg }}
          type="button"
          onClick={() => o.pick()}
          aria-pressed={o.onStr}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

/** Previous / next, the period's name and "This week / This month". */
function PeriodControls({ r }: { r: ReportVals }) {
  return (
    <div className="zt-week-controls flex items-center [gap:4px]">
      <button
        className="zt-icon [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
        type="button"
        onClick={() => r.prev()}
        aria-label={r.prevLabel}
        data-tip={r.prevLabel}
      >
        {chevPath("m15 18-6-6 6-6")}
      </button>
      <button
        className="zt-icon [width:32px] [height:32px] [border:0] [border-radius:8px] [background:transparent] [color:#374151] flex items-center justify-center cursor-pointer [padding:0]"
        type="button"
        onClick={() => r.next()}
        aria-label={r.nextLabel}
        data-tip={r.nextLabel}
      >
        {chevPath("m9 18 6-6-6-6")}
      </button>
      <span
        className="zt-report-period [height:36px] flex items-center [padding:0_10px] [margin-left:4px] [font-size:18px] font-semibold [letter-spacing:-0.01em] [color:#111827] whitespace-nowrap"
        aria-live="polite"
      >
        {r.label}
      </span>
      {r.notCurrent && (
        <button
          className="zt-btn [height:32px] [margin-left:8px] [padding:0_12px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] font-sans [font-size:13px] font-medium [color:#374151] cursor-pointer"
          type="button"
          onClick={() => r.reset()}
        >
          {r.resetLabel}
        </button>
      )}
    </div>
  );
}

/** Toolbar dropdown: button + popover that closes on outside click / Esc. */
function Dropdown({ label, active, tip, icon, width = 240, children }: { label: string; active: boolean; tip: string; icon: ReactNode; width?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    const keys = (event: globalThis.KeyboardEvent) => {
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
  // A pick made with the keyboard (Enter in the project search) closes too.
  const [shown, setShown] = useState(label);
  if (shown !== label) {
    setShown(label);
    setOpen(false);
  }
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <div className="relative shrink-0 flex min-w-0" ref={wrap}>
      <button
        ref={button}
        className="zt-btn [max-width:240px] [height:32px] flex items-center [gap:6px] [padding:0_10px] [border-radius:8px] font-sans [font-size:13px] cursor-pointer whitespace-nowrap"
        style={{
          border: "1px solid " + (active ? "#CCE7FF" : "#E5E7EB"),
          background: active ? "#E6F4FF" : open ? "#F3F4F6" : "#FFFFFF",
          color: active ? "#0060AD" : "#374151",
          fontWeight: active ? 500 : 400,
        }}
        type="button"
        // The click reaches the app root on purpose: it closes any app menu
        // that's open, so only one menu shows at a time.
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={tip}
      >
        {icon}
        <span className="min-w-0 overflow-hidden text-ellipsis">{label}</span>
        <svg className="shrink-0" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div
          className="zt-popover absolute [left:0] [top:calc(100%_+_6px)] [z-index:60] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
          style={{ width: width, maxWidth: "calc(100vw - 32px)" }}
          role="menu"
          aria-label={tip}
          onClick={(event) => {
            event.stopPropagation();
            // Picking an option closes the menu.
            if ((event.target as Element).closest('[role^="menuitem"]')) close();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function ProjectMenu({ r }: { r: ReportVals }) {
  const { ref, listRef, ...s } = useProjectSearch(r.projectSpaces);
  // Search first, then "All projects" (hidden while searching), then the
  // projects grouped by space, each with the project icon.
  return (
    <Fragment>
      <ProjectSearchField s={s} inputRef={ref} />
      {!s.query.trim() && (
        <Fragment>
          <button
            className="zt-opt [height:32px] shrink-0 flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] font-medium [color:#374151] text-left cursor-pointer"
            style={{ background: !r.project ? "#F0F7FF" : "transparent" }}
            type="button"
            role="menuitemradio"
            aria-checked={!r.project}
            onClick={() => r.pickAllProjects()}
          >
            <span className="flex [color:#6B7280]">{allIcon}</span>
            <span className="grow">All projects</span>
            {!r.project && check}
          </button>
          <div className="[height:1px] shrink-0 [background:#F3F4F6] [margin:4px_0_0]" />
        </Fragment>
      )}
      {/* ui/ProjectSearch.tsx ProjectSearchList's list, here so "All projects" can hide while searching. */}
      <div ref={listRef} className="zt-scroll min-h-0 overflow-y-auto flex flex-col [gap:2px]" style={{ maxHeight: "260px" }}>
        {s.spaces.map((g, i) => (
          <Fragment key={g.name ?? i}>
            {!!g.name && <span className="[padding:8px_8px_4px] [font-size:11px] font-semibold [letter-spacing:0.04em] [text-transform:uppercase] [color:#9CA3AF]">{g.name}</span>}
            {g.projects.map((n) => {
              const c = s.index(n);
              return (
                <button
                  key={n.id}
                  className="zt-opt [height:32px] shrink-0 flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#374151] text-left cursor-pointer"
                  data-project-index={c}
                  onMouseMove={() => {
                    if (s.active !== c) s.hover(c);
                  }}
                  style={{ background: s.active === c ? "#F3F4F6" : n.rowBg } as CSSProperties}
                  type="button"
                  role="menuitemradio"
                  aria-checked={n.checkedStr}
                  onClick={() => n.pick()}
                >
                  <span className="flex [color:#9CA3AF]">{projectIcon}</span>
                  <span className="grow min-w-0 whitespace-nowrap overflow-hidden text-ellipsis">{n.name}</span>
                  {n.checked && check}
                </button>
              );
            })}
          </Fragment>
        ))}
        {s.empty && <span className="[padding:16px_8px] [font-size:13px] [color:#9CA3AF] text-center">No projects found</span>}
      </div>
    </Fragment>
  );
}

const projectIcon = (
  <svg className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {/* Board, the project icon used in the sidebar. */}
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M7 8h10M7 12h10M7 16h6" />
  </svg>
);

// "All projects": a stack of layers.
const allIcon = (
  <svg className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m12 3 9 5-9 5-9-5z" />
    <path d="m3 13 9 5 9-5" />
  </svg>
);

const personIcon = (
  <svg className="shrink-0" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="8" r="4" />
    <path d="M4 21a8 8 0 0 1 16 0" />
  </svg>
);

function ProjectFilter({ r }: { r: ReportVals }) {
  return (
    <Dropdown label={r.projectLabel} active={!!r.project} tip="Project" icon={projectIcon} width={260}>
      <ProjectMenu r={r} />
    </Dropdown>
  );
}

function PersonFilter({ r }: { r: ReportVals }) {
  return (
    <Dropdown label={r.personLabel} active={!!r.person} tip="Person" icon={personIcon} width={240}>
      <div className="zt-scroll [max-height:300px] overflow-y-auto flex flex-col [gap:2px]">
        {r.personOptions.map((o) => (
          <button
            key={o.key || "all"}
            className="zt-opt [height:36px] shrink-0 flex items-center [gap:10px] [padding:0_8px] [border:0] [border-radius:6px] font-sans [font-size:13px] [color:#111827] text-left cursor-pointer"
            style={{ background: o.checked ? "#F0F7FF" : "transparent" }}
            type="button"
            role="menuitemradio"
            aria-checked={o.checked}
            onClick={() => o.pick()}
          >
            {!!o.key && (
              <span className="[width:24px] [height:24px] shrink-0 [border-radius:50%] [font-size:10px] font-bold flex items-center justify-center" style={{ background: o.avBg, color: o.avFg }}>
                {o.ini}
              </span>
            )}
            <span className="grow min-w-0 whitespace-nowrap overflow-hidden text-ellipsis">{o.name}</span>
            {o.checked && check}
          </button>
        ))}
      </div>
    </Dropdown>
  );
}

function Num({ value, fg, small, tip }: { value: string; fg?: string; small?: boolean; tip?: string }) {
  return (
    <span
      className="flex items-center justify-center [padding:0_12px] [border-left:1px_solid_#F3F4F6] whitespace-nowrap"
      style={{ fontSize: small ? 12 : 14, fontWeight: small ? 400 : 600, color: fg || (small ? "#4B5563" : "#111827") }}
      data-tip={tip}
    >
      {value}
    </span>
  );
}

function ReportTable({ r }: { r: ReportVals }) {
  const grid = { gridTemplateColumns: r.cols, ...r.colVars } as CSSProperties;
  return (
    <section className="zt-report-table [flex:0_1_auto] min-h-0 box-border [border:1px_solid_#E5E7EB] [border-radius:12px] flex flex-col overflow-hidden [background:#FFFFFF]">
      <div className="zt-week-scroll zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto">
        <div className="zt-week-grid zt-week-head [position:sticky] [top:0] [z-index:2] [height:44px] grid [background:#FFFFFF] [border-bottom:1px_solid_#E5E7EB]" style={grid}>
          <span className="flex items-center [gap:4px] [padding:0_20px] [font-size:13px] font-medium [color:#374151]">
            {r.firstHead}
            <InfoTip text={r.note} />
          </span>
          {["Logged", "Billable", "Non-billable"].concat(r.withEst ? ["Estimate"] : []).map((h) => (
            <span key={h} className="flex items-center justify-center [border-left:1px_solid_#F3F4F6] [font-size:13px] font-medium [color:#374151] whitespace-nowrap">
              {h}
            </span>
          ))}
          <span className="flex items-center [padding:0_16px] [border-left:1px_solid_#F3F4F6] [font-size:13px] font-medium [color:#374151]" data-tip="Billable (blue) and non-billable (grey) time">
            Billable split
          </span>
        </div>
        {!r.empty &&
          r.rows.map((t) => (
            <Fragment key={t.key || "none"}>
              <div
                className="zt-row zt-week-grid [min-height:56px] grid [border-bottom:1px_solid_#F3F4F6]"
                style={{ ...grid, cursor: t.hasTasks ? "pointer" : "default" }}
                role={t.hasTasks ? "button" : undefined}
                tabIndex={t.hasTasks ? 0 : undefined}
                aria-expanded={t.hasTasks ? t.expandedStr : undefined}
                aria-label={t.hasTasks ? (t.expanded ? "Hide " : "Show ") + t.name + " tasks" : undefined}
                onClick={t.hasTasks ? () => t.toggle() : undefined}
                onKeyDown={t.hasTasks ? activateOnKey(() => t.toggle()) : undefined}
              >
                <span className="min-w-0 flex items-center [gap:8px] [padding:0_16px_0_12px]">
                  <svg
                    className="shrink-0 [transition:transform_.15s]"
                    style={{ transform: t.chev, visibility: t.hasTasks ? "visible" : "hidden" }}
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="#6B7280"
                    aria-hidden="true"
                  >
                    <path d="M10 7l5 5-5 5z" />
                  </svg>
                  {t.isPerson ? (
                    <span className="[width:30px] [height:30px] shrink-0 [border-radius:50%] [font-size:11px] font-bold flex items-center justify-center" style={{ background: t.avBg, color: t.avFg }}>
                      {t.ini}
                    </span>
                  ) : (
                    <span className="[width:30px] [height:30px] shrink-0 [border-radius:8px] [background:#F1F3F5] [color:#6B7280] flex items-center justify-center">{projectIcon}</span>
                  )}
                  <span className="min-w-0 flex flex-col [gap:1px]">
                    <span className="[font-size:14px] font-semibold [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
                    {!!t.title && <span className="[font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{t.title}</span>}
                  </span>
                </span>
                <Num value={t.logged} fg={t.loggedFg} />
                <Num value={t.billable} fg={t.loggedFg === "#111827" ? "#374151" : t.loggedFg} />
                <Num value={t.non} fg={t.loggedFg === "#111827" ? "#374151" : t.loggedFg} />
                {r.withEst && <Num value={t.est.label} fg={t.est.fg} tip={t.est.tip} />}
                <span className="flex items-center [padding:0_16px] [border-left:1px_solid_#F3F4F6]">
                  <span className="w-full [height:6px] [border-radius:3px] [background:#EEF0F3] overflow-hidden flex" data-tip={t.bar.tip}>
                    <span className="h-full [background:#66B8FF]" style={{ width: t.bar.billW }} />
                    <span className="h-full [background:#C4C9D0]" style={{ width: t.bar.nonW }} />
                  </span>
                </span>
              </div>
              {t.expanded &&
                t.tasks.map((k) => (
                  <div key={k.id} className="zt-row zt-week-grid zt-week-sub [min-height:44px] grid [border-bottom:1px_solid_#F3F4F6] [background:#FAFBFC]" style={grid}>
                    <button
                      type="button"
                      className="min-w-0 flex flex-col justify-center [gap:1px] [padding:0_16px_0_60px] [border:0] [background:transparent] text-left font-sans cursor-pointer"
                      onClick={() => k.open()}
                      aria-label={"Open " + k.name}
                    >
                      <span className="[max-width:100%] [font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{k.name}</span>
                      <span className="[max-width:100%] [font-size:11px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{k.sub}</span>
                    </button>
                    <Num small value={k.logged} fg={k.loggedFg} />
                    <Num small value={k.billable} fg={k.billFg} />
                    <Num small value={k.non} fg={k.nonFg} />
                    {r.withEst && <Num small value={k.est.label} fg={k.est.fg} tip={k.est.tip} />}
                    <span className="[border-left:1px_solid_#F3F4F6]" />
                  </div>
                ))}
            </Fragment>
          ))}
        {r.empty && (
          <div className="[padding:40px_20px_32px] flex flex-col items-center [gap:6px] text-center">
            <span className="[font-size:15px] font-semibold [color:#111827]">{r.emptyTitle}</span>
            <span className="[font-size:13px] [color:#6B7280]">{r.emptyText}</span>
          </div>
        )}
      </div>
    </section>
  );
}

function ReportSummary({ r }: { r: ReportVals }) {
  return (
    <div className="zt-dashboard-stats zt-report-stats grid [grid-template-columns:repeat(var(--zt-stats),_minmax(0,_1fr))] [gap:16px]" style={{ "--zt-stats": r.summary.length } as CSSProperties}>
      {r.summary.map((s) => (
        <div key={s.label} className="min-w-0 box-border [border:1px_solid_#E5E7EB] [border-radius:12px] [padding:12px_16px] flex flex-col [gap:2px] [background:#FFFFFF]">
          {/* Label on top, value below: durations like "3h 46m 8s" are long. */}
          <span className="min-w-0 [font-size:13px] font-medium [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{s.label}</span>
          <span className="[font-size:22px] [line-height:28px] font-semibold [letter-spacing:-0.02em] [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{s.value}</span>
          {!!s.sub && <span className="min-w-0 [font-size:12px] [color:#9CA3AF] whitespace-nowrap overflow-hidden text-ellipsis">{s.sub}</span>}
        </div>
      ))}
    </div>
  );
}

/**
 * The whole report. `team`: Person filter, Billable filter and Group by.
 * `modeSwitch` replaces the Week | Month control.
 */
export function TimeReport({ r, team, modeSwitch }: { r: ReportVals; team?: boolean; modeSwitch?: ReactNode }) {
  return (
    <Fragment>
      <div className="zt-week-toolbar flex flex-wrap items-center justify-between [gap:16px]">
        <PeriodControls r={r} />
        <div className="ml-auto flex items-center [gap:16px]">{modeSwitch || <Segmented items={r.modes} label="Period" />}</div>
      </div>
      <div className="zt-report-filters flex flex-wrap items-center justify-between [gap:8px_16px]">
        <div className="zt-filter-bar flex flex-wrap items-center [gap:8px] min-w-0">
          <ProjectFilter r={r} />
          {team && <PersonFilter r={r} />}
          {team && <Segmented items={r.bills} label="Billable" />}
        </div>
        {team && (
          <div className="flex items-center [gap:8px]">
            <span className="[font-size:13px] [color:#6B7280] whitespace-nowrap">Group by</span>
            <Segmented items={r.groups} label="Group by" />
          </div>
        )}
      </div>
      <ReportSummary r={r} />
      <ReportTable r={r} />
    </Fragment>
  );
}
