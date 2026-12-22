// The AI run's state on a task card or row.
import type { RunLabel, RunTone } from "./runValues";

const TONES: Record<RunTone, string> = {
  blue: "bg-[#E6F4FF] text-[#0060AD]",
  amber: "bg-[#FEF3C7] text-[#92400E]",
  red: "bg-[#FEE2E2] text-[#B91C1C]",
  grey: "bg-[#F3F4F6] text-[#4B5563]",
};

export function RunChip({ run }: { run: RunLabel }) {
  return (
    <span className={`zt-run-chip inline-block min-w-0 max-w-full truncate h-[20px] leading-[20px] px-[7px] rounded-[6px] font-sans text-[11px] font-semibold ${TONES[run.tone]}`} data-tip={run.text}>
      {run.text}
    </span>
  );
}
