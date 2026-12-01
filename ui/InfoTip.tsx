"use client";
import { IconInfo, IconLock } from "@/ui/icons";

/**
 * Small info icon placed after a heading or label. Its explanation shows in
 * the app tooltip on hover, keyboard focus or tap, instead of a line of
 * helper text on the page. `lock` swaps the "i" for a padlock (view-only
 * notes).
 *
 * A focusable span with the button role rather than a <button>, so it still
 * works inside a disabled (view-only) fieldset, and can sit in a row that is
 * itself clickable.
 */
export function InfoTip({ text, lock = false, className = "" }: { text?: string | null; lock?: boolean; className?: string }) {
  if (!text) return null;
  return (
    <span
      role="button"
      tabIndex={0}
      className={
        "zt-info inline-flex [width:20px] [height:20px] shrink-0 items-center justify-center [padding:0] [border:0] [border-radius:6px] [background:transparent] [color:#9CA3AF] hover:[color:#6B7280] focus-visible:[color:#6B7280] cursor-help [vertical-align:middle] [pointer-events:auto] " +
        className
      }
      aria-label={text}
      data-tip={text}
      data-tip-wide=""
      // Stays inside rows and labels that react to clicks or keys.
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {lock ? <IconLock /> : <IconInfo />}
    </span>
  );
}
