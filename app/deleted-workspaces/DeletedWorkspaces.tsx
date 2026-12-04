"use client";
// The list on /deleted-workspaces: each workspace with the day it goes for
// good and a Restore button (workspace.restore, then into the workspace).
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Row = { id: string; slug: string; name: string; deletedAt: string; purgeAt: string };

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const ERRORS: Record<string, string> = {
  expired: "It’s past its restore date and can’t be brought back.",
  not_found: "It can’t be restored any more.",
};

export function DeletedWorkspaces({ list, home }: { list: Row[]; home: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const restore = async (row: Row) => {
    if (busy) return;
    setBusy(row.id);
    try {
      const res = await fetch("/api/m/workspace.restore", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: row.id }) });
      const body = (await res.json().catch(() => ({}))) as { result?: { slug?: string }; error?: string };
      if (res.ok && body.result?.slug) return router.push(`/${body.result.slug}/dashboard`);
      setErrors({ ...errors, [row.id]: ERRORS[body.error ?? ""] ?? "Couldn’t restore it. Try again." });
    } catch {
      setErrors({ ...errors, [row.id]: "Couldn’t restore it. Try again." });
    }
    setBusy("");
  };
  return (
    <div className="min-h-[100vh] box-border bg-[#F9FAFB] flex justify-center px-[16px] py-[48px] font-sans">
      <main className="w-full max-w-[640px] flex flex-col gap-[20px]">
        <div className="flex flex-col gap-[6px]">
          <h1 className="m-0 text-[24px] leading-[32px] font-semibold tracking-[-0.02em] text-[#111827]">Deleted workspaces</h1>
          <p className="m-0 text-[14px] leading-[21px] text-[#4B5563]">Workspaces you own can be restored for 30 days after they’re deleted. Everything comes back as it was, for everyone.</p>
        </div>
        <section className="rounded-[12px] border border-solid border-[#E5E7EB] bg-white overflow-hidden" aria-label="Deleted workspaces">
          {list.length === 0 && <p className="m-0 px-[24px] py-[20px] text-[14px] text-[#6B7280]">You have no deleted workspaces to restore.</p>}
          {list.map((row, i) => (
            <div key={row.id} className={"flex flex-wrap items-center gap-[12px] px-[24px] py-[16px]" + (i ? " border-0 border-t border-solid border-[#F3F4F6]" : "")}>
              <span className="min-w-0 flex-[1_1_240px] flex flex-col gap-[2px]">
                <span className="truncate text-[14px] font-medium text-[#111827]">{row.name}</span>
                <span className="text-[12px] text-[#6B7280]">
                  Deleted {day(row.deletedAt)} · deleted for good on {day(row.purgeAt)}
                </span>
                {errors[row.id] && (
                  <span className="text-[12px] text-[#B91C1C]" role="alert">
                    {errors[row.id]}
                  </span>
                )}
              </span>
              <button
                type="button"
                className="h-[34px] shrink-0 cursor-pointer rounded-[8px] border-0 bg-[#0070C9] px-[14px] text-[13px] font-semibold text-white disabled:opacity-60 disabled:cursor-default"
                disabled={!!busy}
                onClick={() => void restore(row)}
              >
                {busy === row.id ? "Restoring…" : "Restore"}
              </button>
            </div>
          ))}
        </section>
        {home && (
          <Link className="self-start text-[13px] font-medium text-[#0060AD]" href={home}>
            Back to Tasky
          </Link>
        )}
      </main>
    </div>
  );
}
