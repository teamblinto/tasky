"use client";

// Prototype components/shared/ProjectSearch.jsx: the search state and the
// space-grouped list for the project pickers (SpaceMenu's "Move to…" now;
// Create task and the note project picker later). Markup verbatim.
import { Fragment, useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

export type SearchRow = { id?: string; name: string; rowBg?: string; checked?: boolean; pick?: (e?: { stopPropagation?: () => void }) => void };
export type SearchGroup<R extends SearchRow> = { id?: string; name: string; projects: R[] };
type RowProps = { "data-project-index": number; onMouseMove: () => void; style: CSSProperties };

export function useProjectSearch<R extends SearchRow>(groups: SearchGroup<R>[] | undefined, visible = true) {
  const ref = useRef<HTMLInputElement>(null);
  const before = useRef<Element | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [hover, setHover] = useState(-1);
  const q = query.trim().toLowerCase();
  const spaces = (groups || [])
    .map((g) => {
      const match = (g.name || "").toLowerCase().includes(q);
      return { ...g, projects: (g.projects || []).filter((r) => !q || match || (r.name || "").toLowerCase().includes(q)) };
    })
    .filter((g) => !q || g.projects.length);
  const flat = spaces.flatMap((g) => g.projects);
  const active = hover >= 0 && hover < flat.length ? hover : q && flat.length ? 0 : -1;
  useEffect(() => {
    if (visible && ref.current && document.activeElement !== ref.current) {
      before.current ??= document.activeElement;
      ref.current.focus({ preventScroll: true });
    }
  }, [visible]);
  useEffect(
    () => () => {
      const el = before.current as HTMLElement | null;
      if (el?.isConnected && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true });
    },
    [],
  );
  useEffect(() => {
    listRef.current?.querySelector(`[data-project-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return {
    ref,
    listRef,
    query,
    spaces,
    empty: !flat.length,
    active,
    hover: setHover,
    index: (r: R) => flat.indexOf(r),
    setQuery: (e: ChangeEvent<HTMLInputElement>) => {
      setQuery(e.target.value);
      setHover(-1);
    },
    key: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (flat.length) {
          const step = e.key === "ArrowDown" ? 1 : -1;
          setHover(active < 0 ? (step > 0 ? 0 : flat.length - 1) : (active + step + flat.length) % flat.length);
        }
      } else if (e.key === "Enter") {
        e.preventDefault();
        flat[active]?.pick?.(e);
      }
    },
  };
}

type Search<R extends SearchRow> = Omit<ReturnType<typeof useProjectSearch<R>>, "ref" | "listRef">;

export function ProjectSearchField<R extends SearchRow>({
  s,
  inputRef,
  placeholder = "Search projects",
}: {
  s: Search<R>;
  inputRef: React.RefObject<HTMLInputElement | null>;
  placeholder?: string;
}) {
  return (
    <label className="[height:32px] shrink-0 box-border flex items-center [gap:8px] [margin:0_0_4px] [padding:0_10px] [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] [color:#6B7280] focus-within:border-[#0091FF]">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        ref={inputRef}
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        value={s.query}
        onChange={s.setQuery}
        onKeyDown={s.key}
        className="grow min-w-0 [border:0] outline-none [padding:0] font-sans [font-size:13px] [color:#111827] [background:transparent]"
      />
    </label>
  );
}

// Search box + scrollable, space-grouped list of `groups` (`visible`: the
// popover shows, so the field takes focus). `row(item, props)` renders one
// button; spread `props` onto it for the keyboard highlight.
export function ProjectSearchList<R extends SearchRow>({
  groups,
  visible = true,
  row,
  maxHeight = "280px",
  placeholder,
  emptyText = "No projects found",
  top,
}: {
  groups: SearchGroup<R>[] | undefined;
  visible?: boolean;
  row: (item: R, props: RowProps) => ReactNode;
  maxHeight?: string;
  placeholder?: string;
  emptyText?: string;
  top?: ReactNode;
}) {
  const { ref, listRef, ...s } = useProjectSearch(groups, visible);
  return (
    <Fragment>
      <ProjectSearchField s={s} inputRef={ref} placeholder={placeholder} />
      {/* Optional fixed option under the search (e.g. "All projects"). */}
      {top}
      <div ref={listRef} className="zt-scroll min-h-0 overflow-y-auto flex flex-col [gap:2px]" style={{ maxHeight }}>
        {s.spaces.map((g, i) => (
          <Fragment key={g.id ?? g.name ?? i}>
            {!!g.name && <span className="[padding:8px_8px_4px] [font-size:11px] font-semibold [letter-spacing:0.04em] [text-transform:uppercase] [color:#9CA3AF]">{g.name}</span>}
            {g.projects.map((r, l) => {
              const c = s.index(r);
              return (
                <Fragment key={r.id ?? r.name ?? l}>
                  {row(r, {
                    "data-project-index": c,
                    onMouseMove: () => {
                      if (s.active !== c) s.hover(c);
                    },
                    style: {
                      // Rows without their own rowBg would show the browser's
                      // grey button background: current = light blue, else clear.
                      background: s.active === c ? "#F3F4F6" : r.rowBg || (r.checked ? "#F0F7FF" : "transparent"),
                    },
                  })}
                </Fragment>
              );
            })}
          </Fragment>
        ))}
        {!!s.empty && <span className="[padding:16px_8px] [font-size:13px] [color:#9CA3AF] text-center">{emptyText}</span>}
      </div>
    </Fragment>
  );
}
