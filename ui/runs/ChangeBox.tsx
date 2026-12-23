// A task's pull request in the project's repository, above Claude's work in the
// task's detail. What to show: `changeView` (ui/runs/runValues.ts). The
// runner's reasons are plain text.
import type { ChangeView } from "./runValues";

const MUTED = "m-0 text-[13px] leading-[20px] text-[#6B7280]";

export function ChangeBox({ v }: { v: ChangeView }) {
  return (
    <section aria-label="Pull request" className="box-border flex flex-col [gap:8px] rounded-[10px] border border-solid border-[#E5E7EB] bg-white p-[12px_14px] text-[14px] leading-[21px] text-[#111827] [overflow-wrap:anywhere]">
      <p className="m-0 flex flex-wrap items-center [column-gap:10px] text-[13px]">
        {v.link && (
          <a href={v.link.href} target="_blank" rel="noopener noreferrer" className="zt-run-link font-semibold text-[#0060AD]">
            {v.link.text}
          </a>
        )}
        <span aria-live="polite" className="text-[#374151]">
          {v.line}
        </span>
      </p>
      {v.reason && <p className={`${MUTED} whitespace-pre-wrap`}>{v.reason}</p>}
      {v.risky && (
        <>
          <p className="m-0 text-[13px] font-semibold text-[#92400E]">
            This goes to the live site.
            {v.risky.permanent && " This can’t be undone automatically."}
          </p>
          {v.risky.reasons.length > 0 && (
            <ul aria-label="Why it is risky" className="m-0 flex flex-col [gap:4px] pl-[20px] text-[13px]">
              {v.risky.reasons.map((r, i) => (
                <li key={i}>
                  <span className="font-semibold">{r.file}</span>: {r.reason}
                </li>
              ))}
            </ul>
          )}
          {v.link && (
            <div className="zt-run-actions">
              <a href={v.link.href} target="_blank" rel="noopener noreferrer" className="zt-run-btn box-border inline-flex min-h-[34px] items-center justify-center rounded-[8px] bg-[#0070C9] px-[14px] text-[13px] font-medium text-white no-underline">
                Review on GitHub
              </a>
            </div>
          )}
        </>
      )}
    </section>
  );
}
