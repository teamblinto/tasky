"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

// Prototype hooks/useCalendarKeys.js, logic verbatim.
// Keyboard for the app's month calendars (Monday first, 6 weeks): one day is
// in the Tab order (the focused / chosen / today's date); ← → move a day,
// ↑ ↓ a week, Page Up / Page Down a month, Home / End to the week's start /
// end, Enter or Space pick (the day buttons' own click). Moving past the
// month shows the next / previous one.

const DAY = 86400000;
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const parse = (iso: string) => Date.parse(iso + "T00:00:00Z");
const monthNo = (iso: string) => +iso.slice(0, 4) * 12 + +iso.slice(5, 7) - 1;

function addMonths(iso: string, n: number) {
  const y = +iso.slice(0, 4);
  const m = +iso.slice(5, 7) - 1 + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return toIso(Date.UTC(y, m, Math.min(+iso.slice(8, 10), last)));
}

export interface CalendarKeysOptions {
  /** The grid's dates ("YYYY-MM-DD", in order). */
  days: string[];
  /** Where Tab lands first. */
  selected?: string;
  today?: string;
  /** Show the month n away (±1). */
  shift: (n: number, event: KeyboardEvent<HTMLElement>) => void;
  /** Days that can't be picked. */
  disabled?: (iso: string) => boolean;
}

export interface CalendarDayProps {
  "data-iso": string;
  tabIndex: number;
  onFocus: () => void;
}

/**
 * Returns `onKeyDown` for the element holding the days and `dayProps(iso)`
 * for each day button.
 */
export function useCalendarKeys({ days, selected, today, shift, disabled }: CalendarKeysOptions): {
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  dayProps: (iso: string) => CalendarDayProps;
} {
  const [focusIso, setFocusIso] = useState<string | null>(null);
  // A day to focus once it shows (after the month changes), and the grid
  // (the element handling the keys).
  const pending = useRef<{ iso: string; tries: number } | null>(null);
  const gridRef = useRef<HTMLElement | null>(null);
  const view = days.length > 15 ? monthNo(days[15]) : null;
  const usable = (iso: string | null | undefined): iso is string =>
    !!iso && monthNo(iso) === view && days.includes(iso) && !disabled?.(iso);
  const current = [focusIso, selected, today].find(usable) || days.find(usable) || days[15] || days[0];
  useEffect(() => {
    const p = pending.current;
    if (!p) {
      return;
    }
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-iso="${p.iso}"]`);
    if (el) {
      pending.current = null;
      el.focus();
    } else if (--p.tries <= 0) {
      pending.current = null;
    }
  });
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    gridRef.current = event.currentTarget;
    if (event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const from = (event.target as HTMLElement).closest?.<HTMLElement>("[data-iso]")?.dataset.iso;
    if (!from) {
      return;
    }
    const ms = parse(from);
    const weekday = (new Date(ms).getUTCDay() + 6) % 7;
    const moves: Record<string, () => string> = {
      ArrowLeft: () => toIso(ms - DAY),
      ArrowRight: () => toIso(ms + DAY),
      ArrowUp: () => toIso(ms - 7 * DAY),
      ArrowDown: () => toIso(ms + 7 * DAY),
      PageUp: () => addMonths(from, -1),
      PageDown: () => addMonths(from, 1),
      Home: () => toIso(ms - weekday * DAY),
      End: () => toIso(ms + (6 - weekday) * DAY),
    };
    const target = moves[event.key]?.();
    if (!target) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (disabled?.(target)) {
      return;
    }
    const diff = view === null ? 0 : monthNo(target) - view;
    setFocusIso(target);
    const el = !diff && gridRef.current?.querySelector<HTMLElement>(`[data-iso="${target}"]`);
    if (el) {
      el.focus();
      return;
    }
    pending.current = { iso: target, tries: 3 };
    if (diff) {
      shift(diff < 0 ? -1 : 1, event);
    }
  };
  const dayProps = (iso: string): CalendarDayProps => ({
    "data-iso": iso,
    tabIndex: iso === current ? 0 : -1,
    onFocus: () => setFocusIso(iso),
  });
  return { onKeyDown, dayProps };
}
