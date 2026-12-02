"use client";

// Prototype components/shared/TimerControls.jsx TaskTimerControls: the round
// Start timer button in the task detail's Time log field. Markup verbatim;
// the timer itself (running, stop and log) is Phase 11 (differences.md #29).

const PlayIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.2-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z" />
  </svg>
);

const roundBtn = "[width:18px] [height:18px] shrink-0 [border:0] [border-radius:50%] flex items-center justify-center cursor-pointer [padding:0]";

/** Start the timer on the open task (running timers arrive with Phase 11). */
export function TaskTimerControls({ v: e }: { v: { dt: { canTime: boolean; startTimer: (ev?: { stopPropagation?: () => void }) => void } } }) {
  if (!e.dt.canTime) {
    return null;
  }
  // Just the icon: the time next to it is the manual "log time" field.
  return (
    <button
      type="button"
      className={"zt-timer-ctls zt-timer-start " + roundBtn + " [background:#9CA3AF] [color:#FFFFFF]"}
      onClick={e.dt.startTimer}
      aria-label="Start timer"
      data-tip="Start timer"
    >
      <PlayIcon size={8} />
    </button>
  );
}
