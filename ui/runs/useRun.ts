"use client";

// One AI run for the run panel: the run and, for members and above, what it
// did. Read on opening, then on each `run` event of its id and after a
// reconnect, one request at a time (lib/live.ts runSignals).
import { useCallback, useEffect, useRef, useState } from "react";
import { RETRY, type RunSignals } from "@/lib/live";
import type { RunEventsPage, RunView } from "@/lib/workflow";

export type RunData = {
  run: RunView | null;
  /** Null until read, and for someone who can't read them. */
  events: RunEventsPage["events"] | null;
  /** The last read didn't get through; what was read before stays. */
  failed: boolean;
};
const EMPTY: RunData = { run: null, events: null, failed: false };

/** `url` is the run's (/api/w/:ws/runs/:id); `events` says whether to read what it did too. */
export function runReader(opts: { url: string; events: boolean; fetch: (path: string) => Promise<Response>; onChange: (data: RunData) => void }) {
  let data = EMPTY;
  let stopped = false;
  let again = false;
  let reading: Promise<void> | null = null;
  // A failed read is tried again, waiting longer each time: a run waiting for a person sends no event.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let gone = false;

  const set = (next: Partial<RunData>) => {
    data = { ...data, ...next };
    if (!stopped) opts.onChange(data);
  };
  const get = async <T,>(path: string): Promise<T | null> => {
    if (stopped) return null;
    const res = await opts.fetch(path);
    // Gone, or no longer this person's to see.
    gone = res.status === 404;
    if (gone) data = EMPTY;
    return res.ok ? ((await res.json()) as T) : null;
  };
  const read = async () => {
    const body = await get<{ run: RunView }>(opts.url);
    if (!body) return set({ failed: true });
    set({ run: body.run, failed: false });
    if (!opts.events) return;
    for (let more = true; more; ) {
      const page: RunEventsPage | null = await get<RunEventsPage>(`${opts.url}/events?after=${data.events?.at(-1)?.seq ?? 0}`);
      if (!page) return set({ failed: true });
      set({ events: [...(data.events ?? []), ...page.events] });
      more = page.more;
    }
  };

  const refresh = (): Promise<void> => {
    clearTimeout(timer);
    again = true;
    reading ??= (async () => {
      while (again && !stopped) {
        again = false;
        await read().catch(() => set({ failed: true }));
      }
      reading = null;
      if (!data.failed) failures = 0;
      else if (!gone && !stopped) timer = setTimeout(() => void refresh(), RETRY[Math.min(failures++, RETRY.length - 1)]);
    })();
    return reading;
  };

  return {
    /** Reads what is new. Asked while a read runs, it reads once more after it. */
    refresh,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** The run `runId` of this workspace, read while the caller is shown. */
export function useRun(slug: string, runId: string | null, events: boolean, signals: RunSignals): RunData & { reload: () => Promise<void> } {
  const [state, setState] = useState<{ id: string; data: RunData } | null>(null);
  const reader = useRef<ReturnType<typeof runReader> | null>(null);
  useEffect(() => {
    if (!runId) return;
    const mine = runReader({
      url: `/api/w/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}`,
      events,
      fetch: (path) => fetch(path, { cache: "no-store" }),
      onChange: (data) => setState({ id: runId, data }),
    });
    reader.current = mine;
    const off = signals.subscribe((id) => {
      if (id === null || id === runId) void mine.refresh();
    });
    void mine.refresh();
    return () => {
      off();
      mine.stop();
      reader.current = null;
    };
  }, [slug, runId, events, signals]);
  const reload = useCallback(async () => reader.current?.refresh(), []);
  // Never another run's: a read of the one shown before may have been the last.
  return { ...(state && state.id === runId ? state.data : EMPTY), reload };
}
