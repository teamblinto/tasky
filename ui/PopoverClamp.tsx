"use client";
import { useEffect } from "react";

const GAP = 8;

/**
 * Keeps every open menu/popover (`.zt-popover`) on screen and next to the
 * button that opened it, at every screen size. Many menus are placed with
 * fixed coordinates, so near an edge (a narrow screen, a short laptop, a
 * button low on the page) they can end up partly off screen; this nudges them
 * back inside, and opens them above their button when there's no room below.
 * Menus that already fit are never touched. Mount once.
 */
export function PopoverClamp() {
  useEffect(() => {
    // Live list: lets every DOM change skip the work while no menu is open.
    const open = document.getElementsByClassName("zt-popover");
    let anchor: DOMRect | null = null;
    // The button a menu opens from: the one pressed, or the focused one a key
    // (Enter, Space, ↑ ↓) opens it from.
    const remember = (event: Event) => {
      if (event.type === "keydown" && !["Enter", " ", "ArrowDown", "ArrowUp"].includes((event as KeyboardEvent).key)) {
        return;
      }
      const el = (event.target as Element | null)?.closest?.("button, [role=button], a, input");
      if (el && !el.closest(".zt-popover")) {
        anchor = el.getBoundingClientRect();
      }
    };
    const fit = (pop: HTMLElement) => {
      const r = pop.getBoundingClientRect();
      if (!r.width || !r.height) {
        return;
      }
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let dx = 0;
      let dy = 0;
      if (r.right > vw - GAP) {
        dx = vw - GAP - r.right;
      }
      if (r.left + dx < GAP) {
        dx = GAP - r.left;
      }
      if (r.bottom > vh - GAP) {
        // Prefer opening above the button it opened from, else just pull it up.
        const nested = !!pop.parentElement?.closest(".zt-popover");
        if (!nested && anchor && anchor.top - 4 - r.height >= GAP && r.top >= anchor.top) {
          dy = anchor.top - 4 - r.height - r.top;
        } else {
          dy = Math.max(GAP - r.top, vh - GAP - r.bottom);
        }
      }
      if (r.top + dy < GAP) {
        dy = GAP - r.top;
      }
      if (!dx && !dy) {
        return;
      }
      const cs = getComputedStyle(pop);
      if (cs.position !== "absolute" && cs.position !== "fixed") {
        return;
      }
      // Convert screen pixels to the popover's own coordinates (the app root can be scaled).
      const scale = pop.offsetWidth ? r.width / pop.offsetWidth : 1;
      const left = parseFloat(cs.left) || 0;
      const top = parseFloat(cs.top) || 0;
      if (dx) pop.style.left = `${left + dx / scale}px`;
      // Menus opened upwards are placed by their bottom edge: move that one.
      const byBottom = pop.style.bottom && pop.style.bottom !== "auto";
      if (dy && byBottom) {
        pop.style.bottom = `${(parseFloat(cs.bottom) || 0) - dy / scale}px`;
      } else if (dy) {
        pop.style.top = `${top + dy / scale}px`;
      }
    };
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      if (!open.length) return;
      frame = requestAnimationFrame(() => {
        // Outer menus first, so nested sub-menus are measured after their parent moved.
        Array.from(open as HTMLCollectionOf<HTMLElement>).forEach(fit);
      });
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    document.addEventListener("pointerdown", remember, true);
    document.addEventListener("keydown", remember, true);
    window.addEventListener("resize", check);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("pointerdown", remember, true);
      document.removeEventListener("keydown", remember, true);
      window.removeEventListener("resize", check);
    };
  }, []);
  return null;
}
