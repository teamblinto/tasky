// The Workflow view of a project that has no workflow yet, for someone who can
// set one up (differences.md #111). Everyone else sees the Board.

export function WorkflowSetup({ onSetUp }: { onSetUp: () => void }) {
  return (
    <div className="shrink-0 box-border [border:1px_solid_#EEF0F3] [border-radius:12px] [padding:40px_20px] flex flex-col items-center [gap:12px] text-center font-sans">
      <span className="[font-size:13px] [color:#6B7280]">Set up a workflow to see this project&apos;s stages as columns.</span>
      <button
        className="[height:34px] [padding:0_14px] [border:0] [border-radius:8px] [background:#0070C9] [color:#FFFFFF] font-sans [font-size:13px] font-semibold cursor-pointer"
        type="button"
        onClick={onSetUp}
      >
        Set up workflow
      </button>
    </div>
  );
}
