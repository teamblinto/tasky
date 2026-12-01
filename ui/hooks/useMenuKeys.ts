"use client";
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";

// Keyboard for the app's popup menus (and listboxes, like the time picker):
// when it opens, focus moves into it (a search field, else the checked /
// selected item, else the first one); ↑ ↓ (← → too with `grid`) move between
// the items, Home / End to the first / last, Enter or Space pick one, Tab and
// Escape close it. When it closes, focus goes back to the button that opened
// it (unless something else took focus meanwhile). Keys are consumed with
// preventDefault, so AppRoot's document shortcuts skip them.

const ITEMS = '[role^="menuitem"], [role="option"]';
const CHECKED = '[aria-checked="true"], [aria-selected="true"], [aria-pressed="true"]';
// A view without items (e.g. a delete confirmation): its own buttons.
const CONTROLS = 'input, button, [href], [tabindex="0"]';

const usable = (el: HTMLElement) => !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0;
const all = (menu: HTMLElement, selector: string) => [...menu.querySelectorAll<HTMLElement>(selector)].filter(usable);
const isField = (el: EventTarget | null) =>
  !!(el as Element | null)?.matches?.('input, textarea, select, [contenteditable="true"]');

export interface MenuKeysOptions {
  /** Closes the menu. */
  close: () => void;
  /** The button that opened it, or a function finding it (default: what had focus as it opened). */
  trigger?: HTMLElement | null | (() => HTMLElement | null | undefined);
  /** For a menu kept in the page while closed. */
  open?: boolean;
  /** Changes when the menu shows other content or moves to another button (focus moves in again if it was lost). */
  view?: unknown;
  /** Selector of the items. */
  items?: string;
  /** ← → move too. */
  grid?: boolean;
}

/** `ref`: the menu element. Returns the menu's onKeyDown. */
export function useMenuKeys(
  ref: RefObject<HTMLElement | null>,
  { close, trigger, open = true, view, items = ITEMS, grid = false }: MenuKeysOptions,
): (event: KeyboardEvent) => void {
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const menu = ref.current;
    if (!open || !menu) {
      return undefined;
    }
    const active = document.activeElement as HTMLElement | null;
    const from = typeof trigger === "function" ? trigger() : trigger;
    if (from || (active && active !== document.body && !menu.contains(active))) {
      opener.current = from || active;
    }
    let frame = 0;
    let tries = 0;
    const focus = () => {
      if (menu.contains(document.activeElement)) {
        return;
      }
      const list = all(menu, items);
      const el =
        all(menu, "input")[0] || list.find((x) => x.matches(CHECKED)) || list[0] || all(menu, CONTROLS)[0];
      el?.focus({ preventScroll: true });
      // Popovers stay hidden until they're placed (usePopoverPosition): try
      // again on the next frames.
      if (el && document.activeElement !== el && ++tries < 5) {
        frame = requestAnimationFrame(focus);
      }
    };
    focus();
    return () => cancelAnimationFrame(frame);
  }, [ref, open, view, trigger, items]);
  // Layout cleanup: the menu is still in the page, so it can tell whether it
  // had focus.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!open || !menu) {
      return undefined;
    }
    return () => {
      const now = document.activeElement;
      const to = opener.current;
      if (to?.isConnected && (!now || now === document.body || menu.contains(now))) {
        to.focus({ preventScroll: true });
      }
    };
  }, [ref, open]);
  return (event) => {
    const menu = ref.current;
    if (!menu || event.defaultPrevented || event.nativeEvent?.isComposing) {
      return;
    }
    const key = event.key;
    const list = all(menu, items);
    if (key === "Escape" || (key === "Tab" && list.length)) {
      event.preventDefault();
      close();
      return;
    }
    if (key === "Tab") {
      // No items (a confirmation): Tab stays among its buttons.
      const controls = all(menu, CONTROLS);
      const i = controls.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      controls[(i + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
      return;
    }
    // A search field keeps its own keys.
    if (isField(event.target) || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const i = list.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (key === "ArrowDown" || (grid && key === "ArrowRight")) {
      next = list[(i + 1) % list.length];
    } else if (key === "ArrowUp" || (grid && key === "ArrowLeft")) {
      next = list[(i < 0 ? list.length : i) - 1] || list.at(-1);
    } else if (key === "Home") {
      next = list[0];
    } else if (key === "End") {
      next = list.at(-1);
    } else if ((key === "Enter" || key === " ") && i >= 0) {
      event.preventDefault();
      list[i].click();
      return;
    }
    if (next) {
      event.preventDefault();
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: "nearest" });
    }
  };
}
