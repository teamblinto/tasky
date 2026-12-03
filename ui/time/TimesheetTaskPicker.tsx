"use client";

// Prototype components/views/TimesheetTaskPicker.jsx: the Timesheet's "Add
// task" menu (`menu: {type: "tspick"}`, timesheetValues.ts openPicker): my
// open tasks and the ones I manage that aren't a row this week. Picking one
// adds it as a row for this week only. Markup, copy and ARIA are the prototype's.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { TimesheetVals } from "./timesheetValues";

type Ts = Extract<TimesheetVals, { show: true }>;

export function TimesheetTaskPicker({ ts }: { ts: Ts }) {
  const items = ts.pickItems;
  // Keyboard highlight (Up / Down, Enter picks), as in the project search.
  const [active, setActive] = useState(-1);
  const listRef = useRef<HTMLDivElement | null>(null);
  // A new search (or opening again) starts with nothing highlighted.
  const listKey = (ts.pickOpen ? "open:" : "closed:") + ts.pickQuery;
  const [lastKey, setLastKey] = useState(listKey);
  if (lastKey !== listKey) {
    setLastKey(listKey);
    setActive(-1);
  }
  useEffect(() => {
    listRef.current?.querySelector(`[data-pick-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const key = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.nativeEvent.isComposing) return;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (items.length) {
        const m = ev.key === "ArrowDown" ? 1 : -1;
        setActive(active < 0 ? (m > 0 ? 0 : items.length - 1) : (active + m + items.length) % items.length);
      }
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      items[active]?.pick();
    }
  };
  if (!ts.pickOpen) return null;
  return (
    <div
      className="zt-popover absolute [z-index:50] [width:320px] box-border [background:#FFFFFF] [border:1px_solid_#E5E7EB] [border-radius:12px] [box-shadow:0_12px_32px_rgba(17,_24,_39,_0.12)] flex flex-col overflow-hidden font-sans"
      style={{ left: ts.pickLeft, top: ts.pickTop, bottom: ts.pickBottom, maxHeight: ts.pickMaxH }}
      role="menu"
      aria-label="Choose a task"
      onClick={ts.stop}
    >
      <div className="[padding:8px] [border-bottom:1px_solid_#F3F4F6]">
        <input
          className="w-full [height:34px] box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [padding:0_10px] font-sans [font-size:13px] [color:#111827] outline-none"
          aria-label="Search tasks"
          value={ts.pickQuery}
          onChange={ts.setPickQuery}
          onKeyDown={key}
          autoFocus={true}
          placeholder="Search your tasks"
        />
      </div>
      <div ref={listRef} className="zt-scroll [flex:0_1_auto] min-h-0 overflow-y-auto [padding:6px] flex flex-col [gap:2px]">
        {items.map((t, n) => (
          <button
            key={t.id}
            className="zt-opt [min-height:44px] flex flex-col justify-center [align-items:flex-start] [gap:2px] [padding:4px_8px] [border:0] [border-radius:6px] font-sans text-left cursor-pointer"
            style={{ background: active === n ? "#F3F4F6" : "transparent" }}
            type="button"
            role="menuitem"
            data-pick-index={n}
            onMouseMove={() => {
              if (active !== n) setActive(n);
            }}
            onClick={t.pick}
          >
            <span className="[max-width:100%] [font-size:13px] font-medium [color:#111827] whitespace-nowrap overflow-hidden text-ellipsis">{t.name}</span>
            <span className="[max-width:100%] [font-size:12px] [color:#6B7280] whitespace-nowrap overflow-hidden text-ellipsis">{t.project}</span>
          </button>
        ))}
        {ts.pickEmpty && <span className="[padding:16px_8px] [font-size:13px] [color:#9CA3AF] text-center">No tasks found</span>}
      </div>
    </div>
  );
}
