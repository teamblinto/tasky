"use client";
// Prototype hooks/useCompactDates.js: whether the task detail's date chips
// fit on one line with their times; when they don't, the times hide
// (globals.css [data-compact-dates="true"]). Re-measured on resize and once
// the fonts load. `key` changes re-measure (task, labels).
import { useLayoutEffect, useRef, useState } from "react";

export function useCompactDates(key: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let live = true;
    const measure = () => {
      if (!live || !el.isConnected) return;
      const box = el.parentElement!.getBoundingClientRect();
      const next = el.parentElement!.nextElementSibling?.getBoundingClientRect();
      const limit = next && Math.abs(next.top - box.top) < 0.5 && next.left > box.right ? box.right + (next.left - box.right) * 0.75 : box.right;
      const was = el.dataset.compactDates;
      let right: number;
      try {
        el.dataset.compactDates = "false";
        right = Math.max(...Array.from(el.children, (c) => c.getBoundingClientRect().right));
      } finally {
        el.dataset.compactDates = was;
      }
      setCompact(right > limit + 0.5);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    document.fonts?.addEventListener("loadingdone", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      live = false;
      ro.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [key]);
  return { ref, compact };
}
