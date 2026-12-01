import { useSyncExternalStore } from "react";

// Keyboard shortcuts: the platform's modifier key and the list shown in the
// "Keyboard shortcuts" dialog (the keys themselves are handled in AppRoot).
// Port of the prototype's lib/shortcuts.js.

export interface Shortcut {
  label: string;
  /** Alternatives; each one a list of keys. */
  keys: string[][];
  /** Keys pressed one after the other ("then"), not together. */
  seq?: boolean;
}

export interface ShortcutGroup {
  title: string;
  /** The dialog's column: 1 left, 2 right. */
  col: 1 | 2;
  items: Shortcut[];
}

/** Whether this is a Mac / iPhone / iPad (⌘ instead of Ctrl). */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = uaData?.platform || navigator.platform || navigator.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

const noSubscribe = () => () => {};

/** "⌘" on a Mac, "Ctrl" elsewhere ("Ctrl" while rendering on the server). */
export function useModKey(): string {
  return useSyncExternalStore(
    noSubscribe,
    () => (isMacPlatform() ? "⌘" : "Ctrl"),
    () => "Ctrl",
  );
}

const NON_TEXT_INPUTS = ["button", "checkbox", "radio", "range", "color", "file", "submit", "reset"];

/**
 * Whether a key press happens while typing: in a text field, a select or a
 * rich text editor (single-key shortcuts must leave those alone).
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || (target as Node).nodeType !== 1) {
    return false;
  }
  const el = target as HTMLElement;
  if (el.isContentEditable || el.closest("[contenteditable='true'], [data-rte]")) {
    return true;
  }
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (tag === "INPUT") {
    return !NON_TEXT_INPUTS.includes(((el as HTMLInputElement).type || "").toLowerCase());
  }
  return false;
}

/**
 * Whether a key press happens in a toolbar, menu or list (e.g. the "+" text
 * formatting toolbar), whose letter keys are its own.
 */
export function isWidgetTarget(target: EventTarget | null): boolean {
  return (
    !!target &&
    (target as Node).nodeType === 1 &&
    !!(target as Element).closest('[role="toolbar"], [role="menu"], [role="menubar"], [role="listbox"]')
  );
}

/**
 * The shortcuts, grouped as the dialog lists them. Each shortcut is a list of
 * alternatives; each alternative a list of keys ("then" between two keys
 * pressed one after the other is marked with `seq`). "Mod" is ⌘ / Ctrl;
 * "Alt" and "Shift" show as ⌥ and ⇧ on a Mac. `col`: the dialog's column (1 left,
 * 2 right); on narrow screens column 1 comes first.
 */
export function shortcutGroups({ canCreate = true }: { canCreate?: boolean } = {}): ShortcutGroup[] {
  return [
    {
      title: "General",
      col: 1,
      items: [
        { label: "Search", keys: [["/"], ["Mod", "K"]] },
        ...(canCreate ? [{ label: "Create task", keys: [["C"]] }] : []),
        { label: "New note", keys: [["N"]] },
        { label: "Keyboard shortcuts", keys: [["?"]] },
        // While the Undo toast shows (UndoToast).
        { label: "Undo", keys: [["Mod", "Z"]] },
        { label: "Close menu or dialog", keys: [["Esc"]] },
      ],
    },
    {
      title: "Navigation",
      col: 2,
      items: [
        { label: "Go to Dashboard", keys: [["G", "D"]], seq: true },
        { label: "Go to Inbox", keys: [["G", "I"]], seq: true },
        { label: "Go to My Tasks", keys: [["G", "M"]], seq: true },
        { label: "Go to Managed by Me", keys: [["G", "R"]], seq: true },
        { label: "Go to Timesheet", keys: [["G", "T"]], seq: true },
        { label: "Go to Workload", keys: [["G", "W"]], seq: true },
      ],
    },
    {
      title: "Task lists",
      col: 1,
      items: [
        { label: "Next task", keys: [["J"], ["↓"]] },
        { label: "Previous task", keys: [["K"], ["↑"]] },
        { label: "Open task", keys: [["Enter"]] },
      ],
    },
    {
      title: "Task",
      col: 1,
      items: [
        { label: "Edit title", keys: [["E"]] },
        { label: "Write a comment", keys: [["M"]] },
        { label: "Close task", keys: [["Esc"]] },
      ],
    },
    {
      title: "Calendars",
      col: 1,
      items: [
        { label: "Previous / next day", keys: [["←", "→"]] },
        { label: "Previous / next week", keys: [["↑", "↓"]] },
        { label: "Previous / next month", keys: [["PgUp", "PgDn"]] },
        { label: "Start / end of week", keys: [["Home", "End"]] },
        { label: "Pick date", keys: [["Enter"], ["Space"]] },
      ],
    },
    {
      // Handled by the editors themselves (richTextBehavior).
      title: "Text editor",
      col: 2,
      items: [
        { label: "Bold", keys: [["Mod", "B"]] },
        { label: "Italic", keys: [["Mod", "I"]] },
        { label: "Underline", keys: [["Mod", "U"]] },
        { label: "Link", keys: [["Mod", "K"]] },
        { label: "Text", keys: [["Mod", "Alt", "0"]] },
        { label: "Heading 1–4", keys: [["Mod", "Alt", "1–4"]] },
        { label: "Code block", keys: [["Mod", "Alt", "C"]] },
        { label: "Quote", keys: [["Mod", "Shift", "."]] },
        { label: "Numbered list", keys: [["Mod", "Shift", "7"]] },
        { label: "Bulleted list", keys: [["Mod", "Shift", "8"]] },
        { label: "Checklist", keys: [["Mod", "Shift", "9"]] },
        { label: "Align left", keys: [["Mod", "Shift", "L"]] },
        { label: "Align center", keys: [["Mod", "Shift", "E"]] },
        { label: "Align right", keys: [["Mod", "Shift", "R"]] },
        { label: "Indent / outdent list", keys: [["Tab"], ["Shift", "Tab"]] },
        { label: "Turn into or insert", keys: [["/"]] },
      ],
    },
  ];
}
