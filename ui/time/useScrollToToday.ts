"use client";

// Prototype hooks/useScrollToToday.js (feature-inventory B2 §0.8). Phones
// show only a couple of day columns of a week table at a time, so the table
// scrolls sideways to today's column ([data-today]) when it opens or the week
// changes. On a small laptop, where the table can be a little wider than the
// page, it scrolls just enough to show today. `key` changes when that should
// happen again.
import { useLayoutEffect, useRef } from "react";

export function useScrollToToday(key: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    if (window.matchMedia("(min-width: 1024px)").matches) {
      const day = box.querySelector<HTMLElement>("[data-today]");
      box.scrollLeft = day ? Math.max(0, day.offsetLeft + day.offsetWidth - box.clientWidth) : 0;
      return;
    }
    if (!window.matchMedia("(max-width: 767px)").matches) return;
    const today = box.querySelector<HTMLElement>("[data-today]");
    if (!today) {
      box.scrollLeft = 0;
      return;
    }
    // The first (task / person) column stays in place on the left.
    const sticky = today.parentElement?.firstElementChild as HTMLElement | null | undefined;
    const offset = sticky && sticky !== today ? sticky.offsetWidth : 0;
    box.scrollLeft = Math.max(0, today.offsetLeft - offset);
  }, [key]);
  return ref;
}
