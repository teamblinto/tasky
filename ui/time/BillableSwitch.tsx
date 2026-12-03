"use client";

// Prototype components/shared/BillableSwitch.jsx: the small "$" switch for
// time entries (on = billable). Markup verbatim.

export function BillableSwitch({ on, onToggle }: { on: boolean; onToggle: (e?: { stopPropagation?: () => void }) => void }) {
  // The tooltip says the state; screen readers get a stable name plus aria-checked.
  const label = on ? "Billable" : "Non-billable";
  return (
    <button
      className="[width:36px] [height:22px] shrink-0 box-border [border:0] [border-radius:11px] [padding:2px] flex items-center cursor-pointer [transition:background_.15s]"
      style={{ background: on ? "#0091FF" : "#D1D5DB", justifyContent: on ? "flex-end" : "flex-start" }}
      type="button"
      role="switch"
      aria-checked={on ? "true" : "false"}
      aria-label="Billable"
      data-tip={label}
      onClick={onToggle}
    >
      <span
        className="[width:18px] [height:18px] [border-radius:50%] [background:#FFFFFF] [box-shadow:0_1px_2px_rgba(17,_24,_39,_0.2)] flex items-center justify-center font-sans [font-size:11px] font-bold [line-height:1]"
        style={{ color: on ? "#0091FF" : "#9CA3AF" }}
        aria-hidden="true"
      >
        $
      </span>
    </button>
  );
}
