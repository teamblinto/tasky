"use client";
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

// Port of the prototype's hooks/usePopoverPosition.js (with lib/position.js's
// computePopoverPosition inlined: its only use here).

export type PopoverPlacement = "auto" | "auto-end" | "above" | "side";

interface Point {
  left: number;
  top: number;
}

/**
 * Screen position for a popover of size `pop` next to `anchor`, `gap` away,
 * at least `margin` inside `viewport`. "auto" opens below unless only above
 * fits (or has more room); "above" prefers above; "auto-end" aligns right
 * edges; "side" opens to the right, else the left.
 */
function computePopoverPosition(
  anchor: DOMRect,
  pop: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 4,
  margin = 8,
  placement: PopoverPlacement = "auto",
): Point {
  const clamp = (value: number, max: number) => Math.max(margin, Math.min(value, Math.max(margin, max)));
  if (placement === "side") {
    const right = anchor.right + gap;
    const left = anchor.left - pop.width - gap;
    const rightFits = right + pop.width <= viewport.width - margin;
    const leftFits = left >= margin;
    const useLeft = !rightFits && (leftFits || anchor.left > viewport.width - anchor.right);
    return {
      left: clamp(useLeft ? left : right, viewport.width - pop.width - margin),
      top: clamp(anchor.top, viewport.height - pop.height - margin),
    };
  }
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - pop.height;
  const belowFits = below + pop.height <= viewport.height - margin;
  const aboveFits = above >= margin;
  const moreRoomBelow = viewport.height - anchor.bottom >= anchor.top;
  const useAbove = placement === "above" ? aboveFits || (!belowFits && !moreRoomBelow) : !belowFits && (aboveFits || !moreRoomBelow);
  return {
    left: clamp(placement === "auto-end" ? anchor.right - pop.width : anchor.left, viewport.width - pop.width - margin),
    top: clamp(useAbove ? above : below, viewport.height - pop.height - margin),
  };
}

/**
 * Places a popover rendered inside the scaled app root (`[data-zt-root]`)
 * next to `anchor`, kept on screen and re-placed on resize and scroll.
 * `deps` re-runs the placement when the content changes. Spread the returned
 * `ref` and `style` on the popover.
 */
export function usePopoverPosition<T extends HTMLElement = HTMLDivElement>(
  anchor: HTMLElement | null | undefined,
  deps?: unknown,
  placement: PopoverPlacement = "auto",
): { ref: RefObject<T | null>; style: CSSProperties } {
  const ref = useRef<T | null>(null);
  const [position, setPosition] = useState<Point | null>(null);
  useLayoutEffect(() => {
    const pop = ref.current;
    const root = pop?.closest<HTMLElement>("[data-zt-root]");
    if (!pop || !root || !anchor) {
      return;
    }
    const place = () => {
      if (!anchor.isConnected) {
        setPosition(null);
        return;
      }
      const rootRect = root.getBoundingClientRect();
      const scaleX = rootRect.width / root.offsetWidth || 1;
      const scaleY = rootRect.height / root.offsetHeight || 1;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      pop.style.maxHeight = `${Math.max(0, (viewport.height - 16) / scaleY)}px`;
      // Never wider than the screen (small phones), so it can always be clamped inside.
      pop.style.maxWidth = `${Math.max(0, (viewport.width - 16) / scaleX)}px`;
      const next = computePopoverPosition(anchor.getBoundingClientRect(), pop.getBoundingClientRect(), viewport, 4, 8, placement);
      next.left = (next.left - rootRect.left) / scaleX - root.clientLeft + root.scrollLeft;
      next.top = (next.top - rootRect.top) / scaleY - root.clientTop + root.scrollTop;
      setPosition((prev) => (prev?.left === next.left && prev?.top === next.top ? prev : next));
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(pop);
    observer.observe(root);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, deps, placement]);
  return {
    ref,
    style: {
      left: position?.left ?? 0,
      top: position?.top ?? 0,
      visibility: position ? "visible" : "hidden",
      overflowY: "auto",
    },
  };
}
