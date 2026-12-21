"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { IconCheck3, IconChevronDown4 } from "@/ui/icons";

// The menu look shared with the prototype's SprintsView (`popover`, `menuOpt`).
const popover =
  "zt-popover absolute z-[50] box-border bg-white border border-solid border-[#E5E7EB] rounded-[12px] shadow-[0_12px_32px_rgba(17,24,39,0.12)] p-[6px] flex flex-col gap-[2px] font-sans";
// A menu option: 34px, 13px text; the picked one is #F3F4F6 with a blue check.
const menuOpt =
  "zt-opt w-full min-h-[34px] flex items-center gap-[8px] px-[8px] rounded-[6px] border-0 bg-transparent font-sans text-[13px] text-[#374151] text-left cursor-pointer";

export interface SelectMenuOption {
  id: string;
  name: string;
}

export interface SelectMenuProps {
  value: string | null | undefined;
  options: SelectMenuOption[];
  onPick: (id: string) => void;
  label: string;
  placeholder?: string;
  /** The placeholder is a value that isn't among the options: shown as one, not greyed. */
  filled?: boolean;
  className?: string;
  chevron?: boolean;
}

/**
 * A dropdown with the app's own menu (instead of the browser's <select>):
 * `options` [{ id, name }], the picked `value`, and `onPick(id)`. `placeholder`
 * shows until one is picked. `className` styles the button; `chevron` adds the
 * arrow (boxed fields have one, the task's fields don't).
 */
export function SelectMenu({ value, options, onPick, label, placeholder = "", filled = false, className = "", chevron = false }: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const picked = options.find((o) => o.id === value);

  const optionEls = () => [...(list.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];

  useEffect(() => {
    if (!open) return;
    const items = optionEls();
    (items.find((el) => el.getAttribute("aria-selected") === "true") || items[0])?.focus();
    const close = (ev: MouseEvent) => {
      if (!root.current?.contains(ev.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const done = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (!open) {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (ev.key === "Escape") {
      // Closes only this menu, not the page or dialog it's in.
      ev.preventDefault();
      ev.stopPropagation();
      ev.nativeEvent.stopImmediatePropagation();
      done();
      return;
    }
    if (ev.key === "Tab") {
      setOpen(false);
      return;
    }
    const items = optionEls();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = ({ ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 } as Record<string, number>)[ev.key];
    if (to === undefined) return;
    ev.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  };

  return (
    <span className={"relative min-w-0 max-w-full " + (chevron ? "flex w-full" : "inline-flex [margin-left:-8px]")} ref={root} onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        className={className}
        aria-label={label + ": " + (picked?.name || placeholder)}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span
          className={"grow min-w-0 " + (chevron ? "truncate" : "[overflow-wrap:anywhere]")}
          style={{ color: picked || filled || placeholder === "" ? undefined : "#9CA3AF" }}
        >
          {picked?.name || placeholder}
        </span>
        {chevron && <IconChevronDown4 />}
      </button>
      {open && (
        <div
          ref={list}
          role="listbox"
          aria-label={label}
          className={popover + " left-0 top-[calc(100%+4px)] min-w-[max(100%,180px)] w-max max-w-[320px]"}
        >
          {options.map((o) => (
            <button
              key={o.id}
              type="button"
              role="option"
              aria-selected={o.id === value}
              className={menuOpt}
              style={{ background: o.id === value ? "#F3F4F6" : undefined }}
              onClick={() => {
                done();
                if (o.id !== value) onPick(o.id);
              }}
            >
              <span className="grow min-w-0 py-[6px] [overflow-wrap:anywhere] text-[#111827]">{o.name}</span>
              {o.id === value && <IconCheck3 />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
