// Drag to reorder (pointer and keyboard) for a list's direct children marked
// `data-sort-id`, dragged by their `[data-sort-handle]`. Port of the
// prototype's lib/sortable.js.

export interface SortableOptions {
  /** Moves `fromId` to where `toId` is. */
  onReorder?: (fromId: string, toId: string) => void;
  disabled?: boolean;
  /** Called when a drag starts. */
  onStart?: () => void;
}

interface Span {
  top: number;
  bottom: number;
}

/** `list` with `from` moved to where `to` is; the same array when either is missing or they're equal. */
export function moveItem<T>(list: T[], from: T, to: T): T[] {
  const fromIndex = list.indexOf(from);
  const toIndex = list.indexOf(to);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
    return list;
  }
  const next = list.slice();
  next.splice(toIndex, 0, next.splice(fromIndex, 1)[0]);
  return next;
}

/**
 * While item `from` of `rects` is dragged with its centre at `y`: the index
 * it would drop at (`to`, the item whose centre is nearest), and each item's
 * vertical offset so the others make room (gaps kept as between the first two).
 */
export function computeSortOffsets(rects: Span[], from: number, y: number): { to: number; offsets: number[] } | null {
  if (!rects.length || from < 0 || from >= rects.length) {
    return null;
  }
  let to = from;
  let best = Math.abs(y - (rects[from].top + rects[from].bottom) / 2);
  rects.forEach((rect, index) => {
    const distance = Math.abs(y - (rect.top + rect.bottom) / 2);
    if (distance < best) {
      to = index;
      best = distance;
    }
  });
  const order = rects.map((_, index) => index).filter((index) => index !== from);
  order.splice(to, 0, from);
  const gap = rects.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
  const offsets = rects.map(() => 0);
  let top = rects[0].top;
  for (const index of order) {
    offsets[index] = top - rects[index].top;
    top += rects[index].bottom - rects[index].top + gap;
  }
  return { to, offsets };
}

/** Pixels per frame to scroll `box` while the pointer is at (x, y): up to 14, within 36px of its top or bottom edge. */
export function autoScrollSpeed(box: Pick<DOMRect, "left" | "right" | "top" | "bottom">, x: number, y: number): number {
  if (x < box.left || x > box.right || y < box.top - 36 || y > box.bottom + 36) {
    return 0;
  } else if (y < box.top + 36) {
    return -Math.min(14, Math.max(0, (box.top + 36 - y) / 3));
  } else if (y > box.bottom - 36) {
    return Math.min(14, Math.max(0, (y - box.bottom + 36) / 3));
  } else {
    return 0;
  }
}

type SavedStyle = Record<"transform" | "transition" | "opacity" | "willChange", string>;

interface Drag {
  nodes: HTMLElement[];
  rects: Span[];
  ids: string[];
  from: number;
  to: number;
  handle: HTMLElement;
  pointerId: number;
  startY: number;
  y: number;
  left: number;
  axisX: number;
  offsetY: number;
  height: number;
  scaleX: number;
  scaleY: number;
  scroll: HTMLElement | null;
  scrollTop: number;
  active: boolean;
  styles: SavedStyle[];
  overlay?: HTMLElement;
}

const SAVED_STYLES = ["transform", "transition", "opacity", "willChange"] as const;

/**
 * Makes `list` sortable. `options()` returns the current options (read on
 * every event). Returns the cleanup.
 */
export function attachSortable(list: HTMLElement, options: () => SortableOptions): () => void {
  let drag: Drag | null = null;
  let frame = 0;
  const items = () => [...list.children].filter((el): el is HTMLElement => !!(el as HTMLElement).dataset.sortId);
  const scrollParent = () => {
    for (let el: HTMLElement | null = list; el; el = el.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) {
        return el;
      }
    }
    return null;
  };
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const finish = (drop: boolean) => {
    if (!drag) {
      return;
    }
    const done = drag;
    drag = null;
    cancelAnimationFrame(frame);
    done.overlay?.remove();
    document.body.classList.remove("zt-sorting");
    done.nodes.forEach((node, index) => {
      for (const [prop, value] of Object.entries(done.styles[index])) {
        node.style[prop as keyof SavedStyle] = value;
      }
    });
    try {
      done.handle.releasePointerCapture(done.pointerId);
    } catch {}
    if (done.active) {
      // The click that ends a drag isn't one.
      document.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => document.removeEventListener("click", swallow, true), 250);
    }
    if (drop && done.active && done.to !== done.from) {
      options().onReorder?.(done.ids[done.from], done.ids[done.to]);
    }
  };
  const step = (loop = true) => {
    if (!drag?.active) {
      return;
    }
    if (
      options().disabled ||
      items()
        .map((el) => el.dataset.sortId)
        .join("\0") !== drag.ids.join("\0")
    ) {
      finish(false);
      return;
    }
    if (loop && drag.scroll) {
      drag.scroll.scrollTop += autoScrollSpeed(drag.scroll.getBoundingClientRect(), drag.axisX, drag.y);
    }
    const scrolled = ((drag.scroll?.scrollTop || 0) - drag.scrollTop) * drag.scaleY;
    const rects = drag.rects.map((rect) => ({ ...rect, top: rect.top - scrolled, bottom: rect.bottom - scrolled }));
    const sort = computeSortOffsets(rects, drag.from, drag.y - drag.offsetY + drag.height / 2)!;
    const current = drag;
    current.to = sort.to;
    current.nodes.forEach((node, index) => {
      node.style.transform = `translateY(${sort.offsets[index] / current.scaleY}px)`;
    });
    current.overlay!.style.transform = `translate3d(${current.left}px,${current.y - current.offsetY}px,0) scale(${current.scaleX},${current.scaleY})`;
    if (loop) {
      frame = requestAnimationFrame(() => step());
    }
  };
  const start = (current: Drag) => {
    current.active = true;
    const node = current.nodes[current.from];
    const overlay = node.cloneNode(true) as HTMLElement;
    overlay.removeAttribute("id");
    overlay.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
    overlay.querySelectorAll('[role="menu"], [role="listbox"]').forEach((el) => el.remove());
    overlay.setAttribute("aria-hidden", "true");
    overlay.inert = true;
    overlay.classList.add("zt-sort-overlay");
    Object.assign(overlay.style, {
      position: "fixed",
      left: "0",
      top: "0",
      margin: "0",
      width: `${node.offsetWidth}px`,
      height: `${node.offsetHeight}px`,
      opacity: "1",
      transformOrigin: "0 0",
      pointerEvents: "none",
      zIndex: "1000",
      background: node.classList.contains("zt-prow") ? "#F1F3F5" : "#FFFFFF",
      transition: "none",
    });
    document.body.appendChild(overlay);
    current.overlay = overlay;
    node.style.opacity = "0";
    current.nodes.forEach((el) => {
      el.style.transition = "transform 80ms ease-out";
      el.style.willChange = "transform";
    });
    document.body.classList.add("zt-sorting");
    options().onStart?.();
    step();
  };
  const onPointerDown = (event: PointerEvent) => {
    const handle = (event.target as Element | null)?.closest?.<HTMLElement>("[data-sort-handle]");
    if (!handle || !list.contains(handle) || options().disabled || event.button !== 0 || drag) {
      return;
    }
    const item = handle.closest<HTMLElement>("[data-sort-id]");
    const nodes = items();
    const from = item ? nodes.indexOf(item) : -1;
    if (!item || from < 0 || nodes.length < 2) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rects = nodes.map((el) => {
      const rect = el.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    const box = item.getBoundingClientRect();
    const scroll = scrollParent();
    drag = {
      nodes,
      rects,
      ids: nodes.map((el) => el.dataset.sortId!),
      from,
      to: from,
      handle,
      pointerId: event.pointerId,
      startY: event.clientY,
      y: event.clientY,
      left: box.left,
      axisX: box.left + box.width / 2,
      offsetY: event.clientY - box.top,
      height: box.height,
      scaleX: box.width / item.offsetWidth || 1,
      scaleY: box.height / item.offsetHeight || 1,
      scroll,
      scrollTop: scroll?.scrollTop || 0,
      active: false,
      styles: nodes.map(
        (el) => Object.fromEntries(SAVED_STYLES.map((prop) => [prop, el.style[prop]])) as SavedStyle,
      ),
    };
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {}
  };
  const onPointerMove = (event: PointerEvent) => {
    if (drag && event.pointerId === drag.pointerId) {
      event.preventDefault();
      drag.y = event.clientY;
      if (!drag.active && Math.abs(drag.y - drag.startY) >= 4) {
        start(drag);
      }
    }
  };
  const onPointerUp = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    drag.y = event.clientY;
    if (drag.active) {
      step(false);
    }
    // step() ends the drag if the list changed meanwhile.
    if (!drag) {
      return;
    }
    const box = list.getBoundingClientRect();
    const visible = drag.scroll?.getBoundingClientRect() || box;
    finish(
      drag.axisX >= box.left &&
        drag.axisX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom &&
        event.clientY >= visible.top &&
        event.clientY <= visible.bottom,
    );
  };
  const cancel = () => finish(false);
  const onLostCapture = (event: PointerEvent) => {
    if (drag?.pointerId === event.pointerId) {
      cancel();
    }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (drag && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
      return;
    }
    if (drag) {
      return;
    }
    const handle = (event.target as Element | null)?.closest?.("[data-sort-handle]");
    if (!handle || !list.contains(handle) || options().disabled || !["ArrowUp", "ArrowDown"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    const nodes = items();
    const at = nodes.indexOf(handle.closest("[data-sort-id]") as HTMLElement);
    const to = at + (event.key === "ArrowUp" ? -1 : 1);
    if (at >= 0 && to >= 0 && to < nodes.length) {
      options().onReorder?.(nodes[at].dataset.sortId!, nodes[to].dataset.sortId!);
    }
  };
  list.addEventListener("pointerdown", onPointerDown);
  list.addEventListener("lostpointercapture", onLostCapture, true);
  document.addEventListener("pointermove", onPointerMove, { passive: false });
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("pointercancel", cancel);
  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("blur", cancel);
  window.addEventListener("resize", cancel);
  return () => {
    cancel();
    list.removeEventListener("pointerdown", onPointerDown);
    list.removeEventListener("lostpointercapture", onLostCapture, true);
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", cancel);
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("resize", cancel);
  };
}
