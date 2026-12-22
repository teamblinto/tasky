// Prototype components/SyncNotice.jsx, markup and copy verbatim. Driven by
// the client store: a mutation the server refused (or a load failure). Not in
// the prototype: a task that has moved since, without Retry (differences.md).
export type SyncState = { error: string | null; errorSource?: "save" | "load"; moved?: boolean; pending: number };

export function SyncNotice({ sync, retry, discard }: { sync: SyncState; retry: () => void; discard: () => void }) {
  if (!sync.error) return null;
  const load = sync.errorSource === "load";
  return (
    <aside
      className="zt-sync-notice fixed bottom-4 right-5 z-[100] w-[440px] max-w-[calc(100%-40px)] rounded-xl border border-solid border-[#E5E7EB] bg-white p-4 font-sans text-[#111827] shadow-[0_8px_24px_rgba(17,24,39,0.12)]"
      role="alert"
      aria-label="Workspace notice"
    >
      <div className="flex gap-3 items-start">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FEF3C7] text-[#B45309]">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v6" />
            <path d="M12 17h.01" />
          </svg>
        </span>
        <div className="min-w-0 grow">
          <p className="m-0 text-[14px] font-semibold leading-5">{load ? "Workspace updates paused" : "Changes couldn’t be saved"}</p>
          <p className="mb-0 mt-1 text-[13px] leading-5 text-[#6B7280] break-words">{sync.error}</p>
        </div>
      </div>
      <div className="mt-4 flex justify-end gap-2">
        {!load && sync.pending > 0 && (
          <button
            className="zt-btn h-8 rounded-lg border border-solid border-[#E5E7EB] bg-white px-3 font-sans text-[13px] font-medium text-[#374151] cursor-pointer"
            type="button"
            onClick={discard}
          >
            Discard changes
          </button>
        )}
        {!sync.moved && (
          <button
            className="h-8 rounded-lg border-0 bg-[#0070C9] px-4 font-sans text-[13px] font-semibold text-white cursor-pointer hover:bg-[#0063B3]"
            type="button"
            onClick={retry}
          >
            {load ? "Reload workspace" : "Retry saving"}
          </button>
        )}
      </div>
    </aside>
  );
}
