"use client";
// Settings → Trash (components/shared/TrashSection.jsx, TrashDeleteDialog.jsx;
// feature-inventory A §1.10, B3 §12). Markup and classes are the
// prototype's. The list is read from GET /api/w/:ws/trash (only entries the
// caller may manage) when the tab opens, after each action, and again when
// the workspace's tasks or notes change (a restore or delete elsewhere).
// Restore, Delete forever and Delete all are immediate (no save bar).
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { DateFormatPrefs } from "@/lib/dateFormat";
import type { Mutation } from "@/lib/store";
import { daysLeftLabel, deletedLabel, deletedTip, TRASH_DAYS, TRASH_TYPE_LABEL, type TrashEntry } from "@/lib/trash";
import type { Snapshot } from "@/server/snapshot";
import { InfoTip } from "@/ui/InfoTip";
import { restoreMutation } from "@/ui/shell/undo";

export type TrashVals = {
  slug: string;
  /** The workspace's tasks and notes: when either changes, the list is read again. */
  stamp: [unknown, unknown];
  prefs: DateFormatPrefs;
  personName: (uid: string | null) => string;
  mutate: (m: Mutation<Snapshot>) => Promise<boolean>;
};

const purge = (name: "trash.delete" | "trash.deleteAll", args: { id: string } | { ids: string[] }): Mutation<Snapshot> => ({ name, args, apply: (s) => s });

function TrashIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
    </svg>
  );
}

type Ask = { all: true } | { all: false; id: string; name: string };

/** "Delete forever?" / "Delete all items?" (TrashDeleteDialog.jsx). Escape and the backdrop close it. */
function TrashDeleteDialog({ ask, count, close, confirm }: { ask: Ask; count: number; close: () => void; confirm: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-[rgba(17,24,39,0.28)]" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ask.all ? "Delete all trash items" : "Delete forever"}
        className="zt-fluid-dialog w-[420px] rounded-[16px] border border-solid border-[#e5e7eb] bg-white p-[24px] font-sans shadow-[0_24px_64px_rgba(17,24,39,0.18)]"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="m-0 text-[16px] font-semibold text-[#111827]">{ask.all ? "Delete all items?" : "Delete forever?"}</h2>
        <p className="mt-[12px] mb-[24px] text-[13px] leading-[20px] text-[#6b7280]">
          {ask.all ? `${count} deleted ${count === 1 ? "item" : "items"} will be permanently removed. This cannot be undone.` : `“${ask.name}” will be permanently removed.`}
        </p>
        <div className="flex justify-end gap-[8px]">
          <button
            autoFocus
            type="button"
            onClick={close}
            className="zt-btn h-[36px] cursor-pointer rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[14px] text-[13px] font-medium text-[#374151]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={!count}
            className="h-[36px] cursor-pointer rounded-[8px] border-0 bg-[#dc2626] px-[14px] text-[13px] font-semibold text-white disabled:opacity-50"
          >
            {ask.all ? "Delete all" : "Delete forever"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function TrashSection({ t }: { t: TrashVals }) {
  const [entries, setEntries] = useState<TrashEntry[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const { slug, mutate } = t;
  const [tasksStamp, notesStamp] = t.stamp;

  const load = useCallback(async () => {
    const res = await fetch(`/api/w/${encodeURIComponent(slug)}/trash`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setEntries(((await res.json()) as { entries: TrashEntry[] }).entries);
  }, [slug]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the list from the server when the tab opens or the data changes
    void load();
  }, [load, tasksStamp, notesStamp]);

  const run = async (m: Mutation<Snapshot>, optimistic: (list: TrashEntry[]) => TrashEntry[]) => {
    setEntries(optimistic);
    await mutate(m);
    await load();
  };
  const restore = (n: TrashEntry) => {
    if (n.orphaned) return;
    void run(restoreMutation("trash.restore", { id: n.id }), (list) => list.filter((x) => x.id !== n.id));
  };
  const closeAsk = useCallback(() => setAsk(null), []);
  const confirm = () => {
    if (!ask) return;
    setAsk(null);
    if (ask.all) void run(purge("trash.deleteAll", { ids: entries.map((x) => x.id) }), () => []);
    else void run(purge("trash.delete", { id: ask.id }), (list) => list.filter((x) => x.id !== ask.id));
  };

  return (
    <section className="max-w-[760px] shrink-0 overflow-hidden rounded-[12px] border border-solid border-[#e5e7eb] bg-white">
      <div className="flex items-center gap-[4px] px-[24px] pt-[20px] pb-[16px]">
        <h2 className="m-0 text-[16px] font-semibold text-[#111827]">Trash</h2>
        <InfoTip text={`Deleted tasks and notes stay here for ${TRASH_DAYS} days, then they’re deleted for good.`} />
      </div>
      {entries.length ? (
        <div className="zt-scroll min-h-0 overflow-y-auto rounded-[12px] border border-solid border-[#eef0f3] bg-white">
          <div className="flex items-center justify-between gap-3 border-0 border-b border-solid border-[#eef0f3] px-[20px] py-[14px] text-[12px] text-[#6b7280]">
            <span>
              {entries.length} deleted {entries.length === 1 ? "item" : "items"}
            </span>
            <button
              type="button"
              onClick={() => setAsk({ all: true })}
              className="zt-danger flex h-[32px] items-center gap-2 cursor-pointer rounded-[8px] border border-solid border-[#FECACA] bg-white px-[12px] text-[13px] font-medium text-[#B91C1C]"
            >
              <TrashIcon size={15} />
              Delete all
            </button>
          </div>
          {entries.map((n) => {
            const by = t.personName(n.deletedBy);
            return (
              <div className="zt-trash-row zt-row flex items-center gap-[14px] border-0 border-b border-solid border-[#f3f4f6] px-[20px] py-[16px]" key={n.id}>
                <span className="flex h-[36px] w-[36px] shrink-0 items-center justify-center rounded-[8px] bg-[#f3f4f6] text-[#6b7280]">
                  <TrashIcon size={16} />
                </span>
                <span className="flex min-w-0 grow flex-col gap-[4px]">
                  <span className="truncate text-[14px] font-medium text-[#111827]">{n.name}</span>
                  <span className="text-[12px] text-[#6b7280]">
                    {TRASH_TYPE_LABEL[n.type]} · <span data-tip={deletedTip(n.deletedAt, t.prefs)}>{deletedLabel(n.deletedAt, undefined, t.prefs)}</span>
                    {by ? ` · Deleted by ${by}` : ""} · {daysLeftLabel(n.deletedAt)}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => restore(n)}
                  aria-disabled={n.orphaned || undefined}
                  data-tip={n.orphaned ? "Its project was deleted" : undefined}
                  className={`h-[32px] rounded-[8px] border border-solid border-[#e5e7eb] bg-white px-[12px] text-[13px] font-medium text-[#374151] ${n.orphaned ? "cursor-default opacity-50" : "zt-btn cursor-pointer"}`}
                >
                  Restore
                </button>
                <button
                  type="button"
                  onClick={() => setAsk({ all: false, id: n.id, name: n.name })}
                  className="zt-danger h-[32px] cursor-pointer rounded-[8px] border-0 bg-transparent px-[10px] text-[13px] font-medium text-[#b91c1c]"
                >
                  Delete forever
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex items-center justify-center border-0 border-t border-solid border-[#f3f4f6] px-[24px] pt-[48px] pb-[56px]">
          <div className="flex flex-col items-center gap-[6px] text-center">
            <span className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-[#f3f4f6] text-[#6b7280]">
              <TrashIcon />
            </span>
            <span className="mt-[6px] text-[15px] font-semibold text-[#111827]">Trash is empty</span>
            <span className="text-[13px] text-[#6b7280]">Deleted tasks and notes show up here.</span>
          </div>
        </div>
      )}
      {ask && <TrashDeleteDialog ask={ask} count={ask.all ? entries.length : 1} close={closeAsk} confirm={confirm} />}
    </section>
  );
}
