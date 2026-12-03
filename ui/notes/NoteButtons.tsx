"use client";

// Prototype components/shared/NoteButtons.jsx: the note card, composer and
// editor buttons. Markup, class strings and copy verbatim.
import type { MouseEvent } from "react";

type Click = ((event: MouseEvent<HTMLButtonElement>) => void) | null | undefined;

export function NoteOptionsButton({ onClick }: { onClick: Click }) {
  return (
    <button
      className="zt-kbtn flex h-[32px] w-[32px] items-center justify-center rounded-full border-0 bg-transparent p-0 text-[#4B5563] cursor-pointer"
      type="button"
      onClick={onClick ?? undefined}
      aria-label="Note options"
      aria-haspopup="menu"
      data-tip="Note options"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="5" cy="12" r="1.8" />
        <circle cx="12" cy="12" r="1.8" />
        <circle cx="19" cy="12" r="1.8" />
      </svg>
    </button>
  );
}

export function NoteFormatButton({ onClick }: { onClick: Click }) {
  return (
    <button
      type="button"
      aria-label="Format note"
      data-tip="Text formats"
      onClick={onClick ?? undefined}
      className="zt-kbtn flex size-8 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-[#4B5563]"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M4 5h16M12 5v15M8 20h8" />
      </svg>
    </button>
  );
}

export function NoteColorButton({ onClick }: { onClick: Click }) {
  return (
    <button
      type="button"
      className="zt-kbtn flex size-8 items-center justify-center rounded-full border-0 bg-transparent p-0 text-[#4B5563] cursor-pointer"
      aria-label="Change note color"
      data-tip="Change color"
      onClick={onClick ?? undefined}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.4-3.4c-.8-.8-.2-2.1.9-2.1H17a4 4 0 0 0 4-4A9 9 0 0 0 12 3Z" />
        <circle cx="7.5" cy="10" r=".8" />
        <circle cx="10" cy="6.8" r=".8" />
        <circle cx="14" cy="6.8" r=".8" />
        <circle cx="17" cy="10" r=".8" />
      </svg>
    </button>
  );
}

/** A personal note shared by "Copy link" (⋯ → Stop sharing undoes it). */
export function NoteSharedBadge({ size = 14 }: { size?: number }) {
  const tip = "Shared: anyone in the workspace with the link can view";
  return (
    <span className="flex shrink-0 items-center text-[#6B7280]" role="img" aria-label={tip} data-tip={tip}>
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
        <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
      </svg>
    </span>
  );
}

/** The pin button's icon (cards, composer, editor). */
export function PinIcon({ size, fill }: { size: number; fill: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

/** The "Add to project" button (personal notes only). */
export function NoteProjectButton({ onClick }: { onClick: Click }) {
  return (
    <button
      className="zt-kbtn [width:32px] [height:32px] [border:0] [border-radius:50%] [background:transparent] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]"
      type="button"
      onClick={onClick ?? undefined}
      aria-label="Project"
      data-tip="Add to project"
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <path d="M7 8h10M7 12h10M7 16h6" />
      </svg>
    </button>
  );
}
