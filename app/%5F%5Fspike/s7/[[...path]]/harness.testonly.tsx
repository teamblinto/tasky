"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const BASE = "/__spike/s7";
export const S7_PAGES = ["dashboard", "inbox", "my-tasks", "notes", "timesheet", "workload"] as const;
type NavigateEvent = Event & { navigationType: string; cancelable: boolean; destination: { url: string; key: string } };
type Navigation = EventTarget & { traverseTo(key: string): unknown };

export function S7Harness() {
  const pathname = usePathname();
  // The store: the open page. The URL follows it, and Back/Forward drive it.
  const [page, setPage] = useState(() => pathname.slice(BASE.length + 1) || "dashboard");
  const [dirty, setDirty] = useState(false);
  const [vetoed, setVetoed] = useState(0);
  const synced = useRef<string | null>(null);

  // App -> URL (pushState, as TaskyDemo.jsx:212-226).
  useEffect(() => {
    const url = `${BASE}/${page}`;
    if (url === synced.current) return;
    const first = synced.current === null;
    synced.current = url;
    if (window.location.pathname !== url) window.history[first ? "replaceState" : "pushState"](null, "", url);
  });
  // URL -> app (Back/Forward), through usePathname (TaskyDemo.jsx:228-252).
  useEffect(() => {
    if (pathname === synced.current) return;
    const next = pathname.slice(BASE.length + 1) || "dashboard";
    synced.current = pathname;
    setPage(next);
  }, [pathname]);
  // The guard: veto a history traverse while dirty (TaskyDemo.jsx:327-348).
  useEffect(() => {
    const nav = (window as unknown as { navigation?: Navigation }).navigation;
    if (!nav) return;
    const onNavigate = (event: Event) => {
      const e = event as NavigateEvent;
      if (e.navigationType !== "traverse" || !e.cancelable || !dirty) return;
      e.preventDefault();
      setVetoed((n) => n + 1);
    };
    nav.addEventListener("navigate", onNavigate);
    return () => nav.removeEventListener("navigate", onNavigate);
  }, [dirty]);

  return (
    <main data-s7 data-page={page} data-pathname={pathname} data-vetoed={vetoed}>
      {S7_PAGES.map((p) => (
        <button key={p} type="button" onClick={() => setPage(p)}>
          {p}
        </button>
      ))}
      <label>
        <input type="checkbox" checked={dirty} onChange={(e) => setDirty(e.target.checked)} /> dirty
      </label>
      <h1>{page}</h1>
    </main>
  );
}
