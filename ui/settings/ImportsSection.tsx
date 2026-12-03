"use client";
// Settings → Imports / Exports (components/shared/ImportsSection.jsx;
// feature-inventory B3 §13). Markup and classes are the prototype's.
// - The History and each project's comment count are read from
//   GET /api/w/:ws/exports when the tab opens and after an export.
// - Export and a History row's Download are the export.run and
//   export.download mutations: the server builds the CSV from what the caller
//   can open, neutralises formulas and audits it; the browser saves the file.
// - Imports stop at the prototype's "available in the full version" toast
//   (inventory #4): no OAuth, no file is read, no History row.
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { formatDateTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { fileSizeLabel } from "@/lib/files";
import {
  EXTRA_PARTS,
  PART_NAMES,
  SOURCE_NAMES,
  exportPlaces,
  partsOf,
  placeNames,
  placesText,
  projectIdOf,
  type ImportView,
  type PlaceRow,
} from "@/lib/integrations";
import type { Snapshot } from "@/server/snapshot";
import { useMenuKeys } from "@/ui/hooks/useMenuKeys";
import { usePopoverPosition } from "@/ui/hooks/usePopoverPosition";
import { InfoTip } from "@/ui/InfoTip";
import { ProjectSearchField } from "@/ui/ProjectSearch";
import { offerUndo } from "@/ui/shell/undo";
import { CANCEL_CLASS, SettingsDialog, postMutation, primaryClass } from "./SettingsDialog";

export type ImportsVals = {
  slug: string;
  prefs: DateFormatPrefs;
  server: Pick<Snapshot, "spaces" | "folders" | "projects" | "tasks" | "time" | "people">;
};

type CsvFile = { name: string; text: string };

// Status icon colours (the dots of Team → Status).
const STATUS_STYLE: Record<string, { dot: string }> = {
  done: { dot: "#12B76A" },
  failed: { dot: "#F04438" },
  progress: { dot: "#0091FF" },
};

const CHIP = "shrink-0 rounded-[6px] bg-[#F3F4F6] px-[6px] py-[1px] text-[11px] font-semibold text-[#4B5563]";
const PILL = "flex h-[22px] items-center rounded-[11px] px-[8px] text-[12px] font-medium whitespace-nowrap";

function Svg({ size = 18, width = 1.8, children }: { size?: number; width?: number; children: React.ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

/** A spreadsheet (a sheet with a header row and columns). */
const SheetIcon = ({ size }: { size?: number }) => (
  <Svg size={size}>
    <rect x="4" y="3.5" width="16" height="17" rx="2" />
    <path d="M4 9h16M4 14.5h16M10 9v11.5" />
  </Svg>
);

/** ClickUp: a plain mark of our own (an upward chevron over an arc), not the ClickUp logo. */
const ClickUpIcon = ({ size }: { size?: number }) => (
  <Svg size={size} width={2.2}>
    <path d="m7.5 11 4.5-4 4.5 4" />
    <path d="M6.5 15.5c1.5 1.7 3.4 2.5 5.5 2.5s4-.8 5.5-2.5" />
  </Svg>
);

const ExportIcon = ({ size }: { size?: number }) => (
  <Svg size={size}>
    <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />
  </Svg>
);

const SOURCE_ICON: Record<string, { Icon: (p: { size?: number }) => React.ReactNode; bg: string; fg: string }> = {
  spreadsheet: { Icon: SheetIcon, bg: "#ECFDF3", fg: "#067647" },
  clickup: { Icon: ClickUpIcon, bg: "#EDE9FE", fg: "#5B21B6" },
  export: { Icon: ExportIcon, bg: "#E6F4FF", fg: "#0060AD" },
};

function SourceIcon({ kind, size = 36 }: { kind: string; size?: number }) {
  const { Icon, bg, fg } = SOURCE_ICON[kind] || SOURCE_ICON.spreadsheet;
  return (
    <span className="flex shrink-0 items-center justify-center rounded-[8px]" style={{ width: size, height: size, background: bg, color: fg }}>
      <Icon size={Math.round(size / 2)} />
    </span>
  );
}

/** Saves a made file through the browser's download. */
function saveFile(file: CsvFile | null) {
  if (!file) return;
  const url = URL.createObjectURL(new Blob([file.text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// Status as an icon only (its name in the tooltip).
const STATUS_ICON: Record<string, React.ReactNode> = {
  done: (
    <Svg size={18} width={2}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8.5 12.2 2.4 2.4 4.6-4.9" />
    </Svg>
  ),
  failed: (
    <Svg size={18} width={2}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.8v5M12 16.2h.01" />
    </Svg>
  ),
  progress: (
    <Svg size={18} width={2}>
      <path d="M12 3a9 9 0 1 0 9 9" />
    </Svg>
  ),
};

type HistoryRowView = {
  id: string;
  kind: string;
  name: string;
  byName: string;
  status: string;
  statusLabel: string;
  error: string;
  when: string;
  summary: string;
  failed: number;
  detail: string;
  download: (() => void) | null;
};

const count = (n: number | null) => (n || 0).toLocaleString("en-US");
const items = (n: number | null) => `${count(n)} ${n === 1 ? "item" : "items"}`;

function HistoryRow({ row }: { row: HistoryRowView }) {
  const st = STATUS_STYLE[row.status] || STATUS_STYLE.done;
  const statusTip = row.error ? `${row.statusLabel}: ${row.error}` : row.statusLabel;
  return (
    <div className="zt-row flex flex-wrap items-center gap-x-[16px] gap-y-[10px] border-0 border-t border-solid border-[#f3f4f6] px-[24px] py-[14px]">
      <span className="flex min-w-0 flex-[1_1_260px] items-center gap-[14px]">
        <SourceIcon kind={row.kind} />
        <span className="flex min-w-0 flex-col gap-[6px]">
          {/* What it covered (e.g. which places) is in the tooltip. */}
          <span className="truncate text-[14px] font-medium text-[#111827]" data-tip={row.detail || undefined}>
            {row.name}
          </span>
          <span className="flex flex-wrap items-center gap-[6px]">
            <span className={`${PILL} bg-[#F3F4F6] text-[#4B5563]`}>{row.summary}</span>
            {row.failed > 0 && <span className={`${PILL} bg-[#FEF2F2] text-[#B91C1C]`}>{row.failed.toLocaleString("en-US")} failed</span>}
          </span>
        </span>
      </span>
      <span className="flex items-center gap-x-[16px]">
        {/* Who and when, as plain text. */}
        <span className="flex w-[180px] min-w-0 flex-col gap-[2px]">
          <span className="truncate text-[13px] text-[#374151]">{row.byName}</span>
          <span className="truncate text-[12px] text-[#6b7280]">{row.when}</span>
        </span>
        <span className="flex h-[28px] w-[28px] shrink-0 items-center justify-center" style={{ color: st.dot }} role="img" aria-label={statusTip} data-tip={statusTip} tabIndex={0}>
          {STATUS_ICON[row.status] || STATUS_ICON.done}
        </span>
        <span className="flex w-[28px] shrink-0 justify-end">
          {row.download && (
            <button
              type="button"
              onClick={row.download}
              className="zt-icon flex h-[28px] w-[28px] cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[#6B7280]"
              aria-label="Download this export"
              data-tip="Download (with today’s data)"
            >
              <ExportIcon size={16} />
            </button>
          )}
        </span>
      </span>
    </div>
  );
}

function SourceCard({ kind, name, sub, chips, onPick }: { kind: string; name: string; sub: string; chips: string[]; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick} className="zt-btn flex min-w-0 cursor-pointer items-center gap-[14px] rounded-[10px] border border-solid border-[#e5e7eb] bg-white px-[16px] py-[14px] text-left font-sans">
      <SourceIcon kind={kind} size={40} />
      <span className="flex min-w-0 grow flex-col gap-[4px]">
        <span className="truncate text-[14px] font-semibold text-[#111827]">{name}</span>
        <span className="flex flex-wrap items-center gap-[6px]">
          {!!sub && <span className="text-[12px] text-[#6b7280]">{sub}</span>}
          {chips.map((c) => (
            <span key={c} className={CHIP}>
              {c}
            </span>
          ))}
        </span>
      </span>
      <span className="shrink-0 text-[#9CA3AF]">
        <Svg size={16} width={2}>
          <path d="m9 6 6 6-6 6" />
        </Svg>
      </span>
    </button>
  );
}

/** ClickUp: connect first; spaces and lists are picked after that. */
function ClickUpDialog({ onClose, onConnect }: { onClose: () => void; onConnect: () => void }) {
  return (
    <SettingsDialog
      title="Connect your ClickUp workspace"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={CANCEL_CLASS} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={primaryClass(false)} onClick={onConnect}>
            Connect ClickUp
          </button>
        </>
      }
    >
      <div className="flex items-center gap-[14px]">
        <SourceIcon kind="clickup" size={40} />
        <p className="m-0 text-[13px] leading-[20px] text-[#374151]">Sign in to ClickUp and allow Tasky to read your workspace. Tasks and their comments come in as tasks in Tasky.</p>
      </div>
      <ol className="m-0 flex flex-col gap-[10px] p-0 [list-style:none]">
        {["Connect your ClickUp account", "Pick the spaces and lists to import", "Choose where they go in Tasky"].map((step, i) => (
          <li key={step} className="flex items-center gap-[10px] text-[13px] text-[#374151]">
            <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-[#F3F4F6] text-[12px] font-semibold text-[#4B5563]">{i + 1}</span>
            {step}
          </li>
        ))}
      </ol>
      <p className="m-0 text-[12px] text-[#6b7280]">You’ll pick the spaces and lists to import after connecting.</p>
    </SettingsDialog>
  );
}

const SHEET_TYPES = /\.(csv|xlsx|xls)$/i;

/** Spreadsheet: pick (or drop) the file; mapping its columns comes next. The file is never read. */
function SpreadsheetDialog({ onClose, onContinue }: { onClose: () => void; onContinue: () => void }) {
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const take = (f: File | undefined | null) => {
    if (!f) return;
    if (!SHEET_TYPES.test(f.name)) {
      setError("Choose a CSV or Excel file (.csv, .xlsx or .xls).");
      return;
    }
    setError("");
    setFile({ name: f.name, size: f.size });
  };
  return (
    <SettingsDialog
      title="Import from a spreadsheet"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={CANCEL_CLASS} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={primaryClass(!file)} aria-disabled={!file || undefined} data-tip={file ? undefined : "Choose a file first"} onClick={() => file && onContinue()}>
            Continue
          </button>
        </>
      }
    >
      <label
        className="relative flex cursor-pointer flex-col items-center gap-[6px] rounded-[10px] border border-dashed px-[16px] py-[28px] text-center"
        style={{ borderColor: over ? "#0091FF" : "#D1D5DB", background: over ? "#F5FAFF" : "#FAFBFC" }}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          take(event.dataTransfer?.files?.[0]);
        }}
      >
        <input
          type="file"
          className="absolute h-[1px] w-[1px] opacity-0"
          accept=".csv,.xlsx,.xls,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(event) => {
            take(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
        <span className="text-[#6b7280]">
          <SheetIcon size={22} />
        </span>
        <span className="text-[13px] text-[#374151]">
          Drop a CSV or Excel file, or <span className="font-medium text-[#0070C9]">browse</span>
        </span>
      </label>
      {!!error && (
        <p className="m-0 text-[13px] text-[#B91C1C]" role="alert">
          {error}
        </p>
      )}
      {!!file && (
        <div className="flex items-center gap-[12px] rounded-[10px] border border-solid border-[#e5e7eb] px-[12px] py-[10px]">
          <SourceIcon kind="spreadsheet" size={32} />
          <span className="flex min-w-0 grow flex-col gap-[2px]">
            <span className="truncate text-[13px] font-medium text-[#111827]">{file.name}</span>
            <span className="text-[12px] text-[#6b7280]">{fileSizeLabel(file.size)}</span>
          </span>
          <button
            type="button"
            className="zt-icon flex h-[28px] w-[28px] shrink-0 cursor-pointer items-center justify-center rounded-[6px] border-0 bg-transparent p-0 text-[#6B7280]"
            aria-label="Remove file"
            data-tip="Remove"
            onClick={() => setFile(null)}
          >
            <Svg size={14} width={2}>
              <path d="M6 6l12 12M18 6 6 18" />
            </Svg>
          </button>
        </div>
      )}
      <div className="flex items-center gap-[10px] text-[13px] text-[#6b7280]">
        <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-[#F3F4F6] text-[12px] font-semibold text-[#4B5563]">2</span>
        <span className="flex items-center gap-[2px]">
          Next: map columns
          <InfoTip text="Match your file’s columns to task fields: name, status, assignee, due date and more." />
        </span>
      </div>
    </SettingsDialog>
  );
}

type Check = "on" | "off" | "mixed";

/** A tree row's checkbox (as in Share dialogs): on, off, or "mixed" (some of it). */
function TreeCheck({ state }: { state: Check }) {
  const on = state !== "off";
  return (
    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border border-solid ${on ? "border-[#0070C9] bg-[#0070C9] text-white" : "border-[#D1D5DB] bg-white"}`}>
      {state === "on" && (
        <Svg size={12} width={3}>
          <path d="m5 12 4 4L19 6" />
        </Svg>
      )}
      {state === "mixed" && (
        <Svg size={12} width={3}>
          <path d="M6 12h12" />
        </Svg>
      )}
    </span>
  );
}

/** A space's tile (its initial), a folder or a project, as in the sidebar. */
function PlaceIcon({ row }: { row: PlaceRow }) {
  return (
    <span className="flex w-[18px] shrink-0 items-center justify-center">
      {row.kind === "space" ? (
        <span className="flex h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-[#E6F4FF] text-[10px] font-bold text-[#0060AD]">{row.ini}</span>
      ) : row.kind === "folder" ? (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="#E5E7EB" stroke="#6B7280" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#6B7280" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M7 8h10M7 12h10M7 16h6" />
        </svg>
      )}
    </span>
  );
}

const LINK_BTN = "zt-btn h-[24px] cursor-pointer rounded-[6px] border-0 bg-transparent px-[6px] font-sans text-[12px] font-medium text-[#0070C9] disabled:cursor-default disabled:text-[#C4C9D1]";

/**
 * The Location menu: search, "Browse" with Select all / Clear, and the tree
 * of spaces → folders → projects, each with a checkbox. Ticking a space or
 * folder ticks everything in it; `picked` holds the ticked projects' keys.
 * Keys as in the app's other searchable menus; Escape, Tab or a click outside close it.
 */
function LocationMenu({ anchor, places, picked, onPick, onClose }: { anchor: HTMLElement; places: PlaceRow[]; picked: string[]; onPick: (keys: string[]) => void; onClose: () => void }) {
  const { ref: popRef, style: popStyle } = usePopoverPosition(anchor, "export-location");
  const fieldRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // The highlighted row (-1: the first match while searching, -2: none).
  const [hover, setHover] = useState(-1);
  // Whether ↑ ↓ moved the highlight since the last typing (then Space ticks).
  const [nav, setNav] = useState(false);
  const onKeyDown = useMenuKeys(popRef, { close: onClose, trigger: anchor });

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!popRef.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [anchor, onClose, popRef]);

  // Search: rows whose name matches, what's inside them, and their parents.
  const q = query.trim().toLowerCase();
  const byKey = new Map(places.map((r) => [r.key, r]));
  let shown = places;
  if (q) {
    const keep = new Set<string>();
    for (const r of places) {
      let up: PlaceRow | undefined = r;
      while (up && !up.name.toLowerCase().includes(q)) up = up.parent ? byKey.get(up.parent) : undefined;
      if (up) for (let a: PlaceRow | undefined = r; a; a = a.parent ? byKey.get(a.parent) : undefined) keep.add(a.key);
    }
    shown = places.filter((r) => keep.has(r.key));
  }
  const active = hover >= 0 && hover < shown.length ? hover : hover === -1 && q && shown.length ? 0 : -1;

  useEffect(() => {
    listRef.current?.querySelector(`[data-place-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const set = new Set(picked);
  const stateOf = (r: PlaceRow): Check => {
    const n = r.projects.filter((k) => set.has(k)).length;
    return !n ? "off" : n === r.projects.length ? "on" : "mixed";
  };
  const toggle = (r: PlaceRow) => onPick(stateOf(r) === "on" ? picked.filter((k) => !r.projects.includes(k)) : [...new Set([...picked, ...r.projects])]);
  const shownKeys = shown.filter((r) => r.kind === "project").map((r) => r.key);
  const allOn = shownKeys.every((k) => set.has(k));

  const search = {
    query,
    setQuery: (event: ChangeEvent<HTMLInputElement>) => {
      setQuery(event.target.value);
      setHover(-1);
      setNav(false);
    },
    key: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (shown.length) {
          const step = event.key === "ArrowDown" ? 1 : -1;
          setHover(active < 0 ? (step > 0 ? 0 : shown.length - 1) : (active + step + shown.length) % shown.length);
          setNav(true);
        }
      } else if (event.key === "Enter" || (event.key === " " && nav && active >= 0)) {
        event.preventDefault();
        if (shown[active]) toggle(shown[active]);
      }
    },
  };

  const root = anchor.closest("[data-zt-root]");
  if (!root) return null;
  return createPortal(
    <div
      ref={popRef}
      style={{ ...popStyle, width: anchor.offsetWidth }}
      className="zt-popover absolute [z-index:50] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] [padding:6px] flex flex-col [gap:2px] font-sans"
      role="menu"
      aria-label="Choose locations"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {/* The field reads only query, setQuery and key from its search state. */}
      <ProjectSearchField s={search as never} inputRef={fieldRef} placeholder="Search…" />
      {places.length ? (
        <>
          <div className="flex items-center justify-between gap-[8px] [padding:4px_2px_2px_8px]">
            <span className="[font-size:11px] font-semibold [letter-spacing:0.04em] [text-transform:uppercase] [color:#9CA3AF]">Browse</span>
            <span className="flex items-center gap-[2px]">
              <button type="button" role="menuitem" className={LINK_BTN} disabled={!shownKeys.length || allOn} onFocus={() => setHover(-2)} onClick={() => onPick([...new Set([...picked, ...shownKeys])])}>
                Select all
              </button>
              <button type="button" role="menuitem" className={LINK_BTN} disabled={!picked.length} onFocus={() => setHover(-2)} onClick={() => onPick([])}>
                Clear
              </button>
            </span>
          </div>
          <div ref={listRef} className="zt-scroll min-h-0 overflow-y-auto flex flex-col [gap:2px]" style={{ maxHeight: 280 }}>
            {shown.map((r, i) => {
              const st = stateOf(r);
              return (
                <button
                  key={r.key}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={st === "mixed" ? "mixed" : st === "on"}
                  aria-label={`${r.name}, ${r.kind}`}
                  data-place-index={i}
                  className={`zt-opt flex h-[32px] shrink-0 cursor-pointer items-center gap-[10px] rounded-[6px] border-0 pr-[8px] text-left font-sans text-[13px] ${r.kind === "space" ? "font-medium text-[#111827]" : "text-[#374151]"}`}
                  style={{ paddingLeft: 8 + r.depth * 20, background: active === i ? "#F3F4F6" : "transparent" }}
                  onMouseMove={() => active !== i && setHover(i)}
                  onFocus={() => setHover(i)}
                  onClick={() => toggle(r)}
                >
                  <PlaceIcon row={r} />
                  <span className="min-w-0 grow truncate">{r.name}</span>
                  <TreeCheck state={st} />
                </button>
              );
            })}
            {!shown.length && <span className="[padding:16px_8px] [font-size:13px] [color:#9CA3AF] text-center">No locations found</span>}
          </div>
        </>
      ) : (
        <span className="[padding:16px_8px] [font-size:13px] [color:#9CA3AF] text-center">No projects to export yet</span>
      )}
    </div>,
    root,
  );
}

type ExportModel = {
  places: PlaceRow[];
  placesLabel: (keys: string[]) => string;
  sizes: (keys: string[]) => Record<"tasks" | "time" | "comments", number>;
  runExport: (keys: string[], extras: string[]) => void;
};

/** Export: a CSV of the picked locations' tasks, with their time entries and comments if ticked; downloads and adds a History row. */
function ExportDialog({ im, onClose }: { im: ExportModel; onClose: () => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [extras, setExtras] = useState<string[]>(() => [...EXTRA_PARTS]);
  // The Location button while its menu is open.
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const sizes = im.sizes(picked);
  const label = im.placesLabel(picked);
  const off = !label;
  const toggle = (p: string) => setExtras((list) => (list.includes(p) ? list.filter((x) => x !== p) : [...list, p]));
  return (
    <SettingsDialog
      title="Export workspace data"
      onClose={onClose}
      width={420}
      footer={
        <>
          <button type="button" className={CANCEL_CLASS} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={primaryClass(off)}
            aria-disabled={off || undefined}
            aria-describedby={off ? "zt-export-why" : undefined}
            data-tip={off ? "Select a location first" : undefined}
            onClick={() => {
              if (off) return;
              im.runExport(picked, extras);
              onClose();
            }}
          >
            Export
          </button>
          {off && (
            <span id="zt-export-why" hidden>
              Select a location first
            </span>
          )}
        </>
      }
    >
      <p className="m-0 text-[13px] leading-[20px] text-[#6b7280]">Get a CSV export of your Workspace data.</p>
      <div className="flex flex-col gap-[6px]">
        <span className="flex items-center gap-[2px] text-[13px] font-medium text-[#374151]">
          <span id="zt-export-location">Location</span>
          <InfoTip text="Only the spaces, folders and projects you can access are listed. Their tasks are always exported." />
        </span>
        <button
          autoFocus
          type="button"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          aria-labelledby="zt-export-location zt-export-location-value"
          onClick={(event) => setMenu(menu ? null : event.currentTarget)}
          className="zt-btn flex h-[40px] w-full min-w-0 cursor-pointer items-center gap-[8px] rounded-[8px] border border-solid bg-white px-[12px] text-left font-sans text-[14px]"
          style={{ borderColor: menu ? "#0091FF" : "#E5E7EB" }}
        >
          <span id="zt-export-location-value" className={`min-w-0 grow truncate ${label ? "text-[#111827]" : "text-[#9CA3AF]"}`}>
            {label || "Select location…"}
          </span>
          <svg className="shrink-0" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#9CA3AF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
        {menu && <LocationMenu anchor={menu} places={im.places} picked={picked} onPick={setPicked} onClose={closeMenu} />}
      </div>
      <div className="flex flex-col gap-[2px]" role="group" aria-label="Also include">
        {EXTRA_PARTS.map((key) => (
          <label key={key} className="zt-opt flex h-[32px] cursor-pointer items-center gap-[10px] rounded-[6px] px-[6px] text-[13px] text-[#111827]">
            <input type="checkbox" className="m-0 h-[15px] w-[15px] [accent-color:#0091FF]" checked={extras.includes(key)} onChange={() => toggle(key)} />
            Include {PART_NAMES[key].toLowerCase()}
            <span className="ml-auto text-[12px] text-[#9CA3AF]">{(sizes[key] || 0).toLocaleString("en-US")}</span>
          </label>
        ))}
      </div>
    </SettingsDialog>
  );
}

function SwapIcon() {
  return (
    <Svg size={20}>
      <path d="M7 4v13M3.5 13.5 7 17l3.5-3.5M17 20V7M13.5 10.5 17 7l3.5 3.5" />
    </Svg>
  );
}

const SOURCES: [string, { kind: string; name: string; sub: string; chips: string[] }[]][] = [
  ["Import from local files", [{ kind: "spreadsheet", name: "Spreadsheet", sub: "CSV, Excel", chips: ["Tasks"] }]],
  ["Import from apps", [{ kind: "clickup", name: "ClickUp", sub: "", chips: ["Tasks", "Comments"] }]],
];

/** Settings → Imports / Exports (owners and managers: the tab isn't offered to anyone else). */
export function ImportsSection({ im }: { im: ImportsVals }) {
  const { slug, prefs, server } = im;
  // "history" (the list) or "sources" (Select source of import).
  const [view, setView] = useState<"history" | "sources">("history");
  // The open dialog.
  const [dialog, setDialog] = useState<"clickup" | "spreadsheet" | "export" | null>(null);
  const [data, setData] = useState<{ history: ImportView[]; comments: Record<string, number> }>({ history: [], comments: {} });
  const close = useCallback(() => setDialog(null), []);

  const load = useCallback(async () => {
    const res = await fetch(`/api/w/${encodeURIComponent(slug)}/exports`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setData((await res.json()) as typeof data);
  }, [slug]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the History from the server when the tab opens
    void load();
  }, [load]);

  // Where an export can come from: the places this person can open (the snapshot is scoped).
  const places = exportPlaces(server.spaces, server.folders, server.projects);
  const projectKeys = places.filter((r) => r.kind === "project").map((r) => r.key);
  const allowed = (keys: readonly string[]) => projectKeys.filter((k) => keys.includes(k));
  const model: ExportModel = {
    places,
    placesLabel: (keys) => {
      const names = placeNames(places, allowed(keys));
      return names.length === 1 ? names[0] : names.length ? `${names.length} locations` : "";
    },
    sizes: (keys) => {
      const ids = new Set(allowed(keys).map(projectIdOf));
      const tasks = new Set(Object.values(server.tasks).filter((t) => ids.has(t.projectId)).map((t) => t.id));
      return {
        tasks: tasks.size,
        time: Object.values(server.time.entries).filter((e) => tasks.has(e.taskId)).length,
        comments: [...ids].reduce((n, id) => n + (data.comments[id] ?? 0), 0),
      };
    },
    runExport: (keys, extras) => {
      void postMutation<CsvFile>(slug, "export.run", { projects: allowed(keys).map(projectIdOf), extras }).then((res) => {
        if (res.ok) saveFile(res.result);
        void load();
      });
    },
  };

  const person = (uid: string | null) => (uid && server.people.find((p) => p.id === uid)?.name) || "Someone";
  const history: HistoryRowView[] = data.history.map((e) => {
    const exp = e.kind === "export";
    const parts = partsOf(e.parts);
    // Older exports kept no places: they were of everything.
    const keys = exp ? (e.projects ? allowed(e.projects) : projectKeys) : [];
    return {
      id: e.id,
      kind: e.kind,
      name: SOURCE_NAMES[e.kind] || "Import",
      byName: person(e.by),
      status: e.status,
      statusLabel: e.status === "failed" ? "Failed" : e.status === "progress" ? "In progress" : "Completed",
      error: e.error || "",
      when: formatDateTime(Date.parse(e.at), prefs),
      summary: exp ? `Exported ${items(e.total)}` : `Imported ${count(e.done)} of ${items(e.total)}`,
      // "1 failed" next to a finished import (a failed one fails as a whole).
      failed: exp || e.status !== "done" ? 0 : e.failed || 0,
      detail: exp ? [placesText(e.places || []), parts.map((p) => PART_NAMES[p as keyof typeof PART_NAMES]).join(", ")].filter(Boolean).join(" · ") : "",
      download: exp && e.status === "done" && keys.length ? () => void postMutation<CsvFile>(slug, "export.download", { id: e.id }).then((res) => res.ok && saveFile(res.result)) : null,
    };
  });

  const finish = (kind: "clickup" | "spreadsheet") => {
    close();
    offerUndo(kind === "clickup" ? "Connecting to ClickUp is available in the full version." : "Importing spreadsheets is available in the full version.");
  };
  const exportBtn = (label: string) => (
    <button
      type="button"
      onClick={() => setDialog("export")}
      className="zt-btn flex h-[34px] shrink-0 cursor-pointer items-center gap-[6px] rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[12px] text-[13px] font-medium text-[#374151]"
    >
      <ExportIcon size={14} />
      {label}
    </button>
  );

  return (
    <>
      {dialog === "clickup" && <ClickUpDialog onClose={close} onConnect={() => finish("clickup")} />}
      {dialog === "spreadsheet" && <SpreadsheetDialog onClose={close} onContinue={() => finish("spreadsheet")} />}
      {dialog === "export" && <ExportDialog im={model} onClose={close} />}
      {view === "sources" ? (
        <div className="flex max-w-[760px] shrink-0 flex-col gap-[12px]">
          <button
            type="button"
            onClick={() => setView("history")}
            className="zt-btn flex h-[30px] cursor-pointer items-center gap-[6px] self-start rounded-[8px] border-0 bg-transparent px-[8px] text-[13px] font-medium text-[#374151]"
          >
            <Svg size={15} width={2}>
              <path d="M15 6l-6 6 6 6" />
            </Svg>
            Back to imports
          </button>
          <section className="shrink-0 overflow-hidden rounded-[12px] border border-solid border-[#e5e7eb] bg-white">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-[24px] pt-[20px] pb-[16px]">
              <div className="flex min-h-[34px] min-w-0 flex-[1_1_240px] items-center gap-[4px]">
                <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Select source of import</h2>
                <InfoTip text="Where your data comes from. You choose what to bring in on the next step." />
              </div>
              {exportBtn("Export instead")}
            </div>
            {SOURCES.map(([group, list]) => (
              <div key={group} className="flex flex-col gap-[10px] border-0 border-t border-solid border-[#f3f4f6] px-[24px] pt-[16px] pb-[20px]">
                <span className="text-[13px] font-medium text-[#374151]">{group}</span>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,_240px),_1fr))] gap-[12px]">
                  {list.map((s) => (
                    <SourceCard key={s.kind} {...s} onPick={() => setDialog(s.kind as "clickup" | "spreadsheet")} />
                  ))}
                </div>
              </div>
            ))}
          </section>
        </div>
      ) : (
        <section className="max-w-[760px] shrink-0 overflow-hidden rounded-[12px] border border-solid border-[#e5e7eb] bg-white">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-[24px] pt-[20px] pb-[16px]">
            <div className="flex min-h-[34px] min-w-0 flex-[1_1_240px] items-center gap-[4px]">
              <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Imports / Exports</h2>
              <InfoTip text="Bring in data from ClickUp or a spreadsheet, or export your workspace data for backup." />
            </div>
            <span className="flex shrink-0 items-center gap-[8px]">
              {exportBtn("Export")}
              <button
                type="button"
                onClick={() => setView("sources")}
                className="zt-primary flex h-[34px] shrink-0 cursor-pointer items-center gap-[6px] rounded-[8px] border-0 bg-[#0070C9] px-[12px] text-[13px] font-medium text-white"
              >
                <Svg size={14} width={2.2}>
                  <path d="M12 20V9M7.5 13.5 12 9l4.5 4.5M5 4.5h14" />
                </Svg>
                Import
              </button>
            </span>
          </div>
          {history.length ? (
            <>
              <div className="border-0 border-t border-solid border-[#eef0f3] px-[24px] py-[10px] text-[12px] font-medium text-[#6b7280]">History</div>
              {history.map((row) => (
                <HistoryRow key={row.id} row={row} />
              ))}
            </>
          ) : (
            <div className="flex items-center justify-center border-0 border-t border-solid border-[#f3f4f6] px-[24px] pt-[48px] pb-[56px]">
              <div className="flex flex-col items-center gap-[6px] text-center">
                <span className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-[#f3f4f6] text-[#6b7280]">
                  <SwapIcon />
                </span>
                <span className="mt-[6px] text-[15px] font-semibold text-[#111827]">No imports or exports yet</span>
                <span className="text-[13px] text-[#6b7280]">Imports from ClickUp or a spreadsheet, and your exports, show up here.</span>
              </div>
            </div>
          )}
        </section>
      )}
    </>
  );
}
