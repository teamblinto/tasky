"use client";

// Prototype components/shared/TimerControls.jsx: the ticking clock, the
// Resume / Stop buttons, the header pill, the task detail's timer button and
// the "Switch timer?" dialog. Markup verbatim; the model side is
// ui/time/timeValues.ts (timerVals, startTimer, stopTimer).
import { useEffect, useRef, useState } from "react";
import { formatClock, timerElapsedMs, type Timer } from "@/lib/timeEntries";
import type { TimeVals } from "@/ui/time/timeValues";

const PlayIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5.6v12.8a1 1 0 0 0 1.5.86l10.2-6.4a1 1 0 0 0 0-1.72L9.5 4.74A1 1 0 0 0 8 5.6z" />
  </svg>
);

const StopIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </svg>
);

const ClockIcon = ({ size = 15 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 2h4" />
    <path d="m12 14 3-3" />
    <circle cx="12" cy="14" r="8" />
  </svg>
);

const iconBtn = "zt-icon [width:28px] [height:28px] shrink-0 [border:0] [border-radius:6px] [background:transparent] [color:#4B5563] flex items-center justify-center cursor-pointer [padding:0]";

/** The current time, every second while `on` (lib/timer.js useTimerNow). */
function useTimerNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const tick = () => setNow(Date.now());
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

/** "0:42:10", updated every second while running. Not a live region. */
function TimerClock({ timer, className = "" }: { timer: Timer | null; className?: string }) {
  const now = useTimerNow(!!timer && !timer.paused);
  return (
    <span role="timer" aria-live="off" className={"tabular-nums " + className}>
      {formatClock(timerElapsedMs(timer, now))}
    </span>
  );
}

type T = TimeVals["timer"];

/** Resume (paused timer only) and Stop for the active timer. */
function TimerButtons({ t }: { t: T }) {
  return (
    <>
      {/* No Pause button: a timer is paused when Stop opens Log time and that
          dialog is closed without saving (Escape or a click elsewhere); it can
          then be resumed. */}
      {!!t.paused && (
        <button type="button" className={iconBtn + " zt-timer-ctl"} onClick={t.togglePause} aria-label="Resume timer" data-tip="Resume timer">
          <PlayIcon />
        </button>
      )}
      <button type="button" className={iconBtn + " zt-timer-ctl"} onClick={t.stop} aria-label="Stop timer and log time" data-tip="Stop and log time">
        <StopIcon />
      </button>
    </>
  );
}

/** Header pill: "⏱ 0:42:10 · Task name" with Resume and Stop. */
export function HeaderTimer({ v: e }: { v: { timer: T } }) {
  const t = e.timer;
  // Quietly drop a timer whose task was deleted or can't be opened any more.
  useEffect(() => {
    if (t.stale) t.clearStale();
  }, [t.stale]); // eslint-disable-line react-hooks/exhaustive-deps
  // Announce state changes (not the ticking clock) to screen readers.
  const [said, say] = useState("");
  const prev = useRef<string | null>(null);
  const now = t.active ? `${t.taskId}:${t.paused ? "p" : "r"}` : "";
  useEffect(() => {
    const was = prev.current;
    prev.current = now;
    if (was === null || was === now) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the announcement follows the timer's state change, as in the prototype
    if (!now) say("Timer stopped");
    else if (!was || was.split(":")[0] !== t.taskId) say(`Timer started for ${t.taskName}`);
    else say(t.paused ? "Timer paused" : "Timer resumed");
  }, [now]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
      {!!t.active && (
        <div
          data-timer-anchor=""
          className="zt-timer-pill [height:38px] min-w-0 box-border [border:1px_solid_#E5E7EB] [border-radius:8px] [background:#FFFFFF] flex items-center [gap:2px] [padding:0_4px_0_8px]"
        >
          <button
            type="button"
            className="zt-timer-open min-w-0 [height:30px] flex items-center [gap:6px] [padding:0_6px_0_2px] [border:0] [border-radius:6px] [background:transparent] font-sans [font-size:14px] cursor-pointer whitespace-nowrap"
            onClick={t.openTask}
            aria-label={`Open task ${t.taskName} (timer ${t.paused ? "paused" : "running"})`}
            data-tip={t.taskName}
          >
            <span className="flex" style={{ color: t.paused ? "#9CA3AF" : "#0091FF" }}>
              <ClockIcon />
            </span>
            <TimerClock timer={t.data} className={"font-semibold " + (t.paused ? "[color:#6B7280]" : "[color:#111827]")} />
            <span className="zt-timer-name min-w-0 [max-width:160px] overflow-hidden text-ellipsis [color:#6B7280]">
              <span aria-hidden="true">· </span>
              {t.taskName}
            </span>
          </button>
          <TimerButtons t={t} />
        </div>
      )}
    </>
  );
}

// Round buttons in the task detail timer pill.
const roundBtn = "[width:18px] [height:18px] shrink-0 [border:0] [border-radius:50%] flex items-center justify-center cursor-pointer [padding:0]";

/**
 * Task detail "Time log" row: a small round Start button, or one pill while
 * this task is timed: red Stop · running time.
 */
export function TaskTimerControls({
  v: e,
}: {
  v: { timer: T; dt: { canTime: boolean; timerHere: boolean; startTimer: (ev?: { stopPropagation?: () => void }) => void } };
}) {
  const t = e.timer;
  if (e.dt.timerHere) {
    return (
      <span className="zt-timer-ctls shrink-0 [height:30px] box-border inline-flex items-center [gap:8px] [padding:0_8px_0_0]">
        <button
          type="button"
          className={roundBtn + " [background:#EF4444] [color:#FFFFFF] hover:[background:#DC2626]"}
          onClick={t.stop}
          aria-label="Stop timer and log time"
          data-tip="Stop and log time"
        >
          <StopIcon size={8} />
        </button>
        <TimerClock timer={t.data} className="[font-size:14px] [color:#111827]" />
      </span>
    );
  }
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

/** "Switch timer?" — another task's timer is running. */
export function TimerSwitchDialog({ v: e }: { v: { timerSwitch: TimeVals["timerSwitch"] } }) {
  const s = e.timerSwitch;
  if (!s.open) {
    return null;
  }
  const act = (fn: () => void) => (ev: { stopPropagation: () => void }) => {
    ev.stopPropagation();
    fn();
  };
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={act(s.cancel)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="zt-timer-switch-title"
        aria-describedby="zt-timer-switch-text"
        className="zt-fluid-dialog w-[420px] rounded-[16px] border border-solid border-[#e5e7eb] bg-white p-[24px] font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)]"
        onClick={(ev) => ev.stopPropagation()}
        onKeyDown={(ev) => {
          if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            s.cancel();
          }
        }}
      >
        <h2 id="zt-timer-switch-title" className="m-0 text-[16px] font-semibold text-[#111827]">
          Switch timer?
        </h2>
        <p id="zt-timer-switch-text" className="mt-[12px] mb-[24px] text-[13px] leading-[20px] text-[#6b7280]">
          {`The timer on “${s.from}” has ${s.worked} worked. Log that time before starting “${s.to}”, or discard it.`}
        </p>
        <div className="flex flex-wrap justify-end gap-[8px]">
          <button
            autoFocus={true}
            type="button"
            onClick={act(s.cancel)}
            className="zt-btn h-[36px] cursor-pointer rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[14px] text-[13px] font-medium text-[#374151]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={act(s.discard)}
            className="zt-btn h-[36px] cursor-pointer rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[14px] text-[13px] font-medium text-[#374151]"
          >
            Discard and switch
          </button>
          <button type="button" onClick={act(s.logFirst)} className="h-[36px] cursor-pointer rounded-[8px] border-0 bg-[#0070C9] px-[14px] text-[13px] font-semibold text-white">
            Log time and switch
          </button>
        </div>
      </div>
    </div>
  );
}
