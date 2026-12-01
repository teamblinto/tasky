"use client";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

interface TipPlace {
  left: number;
  top: number;
  above: boolean;
  arrow: number;
}

/**
 * The app's tooltip: one delegated listener shows any `[data-tip]` element's
 * text after 350 ms of hover, at once on keyboard focus, and on click / tap
 * for info icons (`[data-tip-wide]`). Mount once.
 */
export function Tooltip() {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<TipPlace | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(timer);
      current = null;
      setTarget(null);
      setPlace(null);
    };
    const tipOf = (event: Event, selector: string) =>
      ((event.target as Element | null)?.closest?.(selector) ?? null) as HTMLElement | null;
    const listeners: [string, (event: Event) => void][] = [
      [
        "mouseover",
        (event) => {
          const el = tipOf(event, "[data-tip]");
          if (el !== current) {
            hide();
            if (el?.dataset.tip?.trim()) {
              current = el;
              timer = setTimeout(() => {
                if (current === el && el.isConnected) {
                  setTarget(el);
                }
              }, 350);
            }
          }
        },
      ],
      [
        "mouseout",
        (event) => {
          if (current?.contains(event.target as Node) && !current.contains((event as MouseEvent).relatedTarget as Node | null)) {
            hide();
          }
        },
      ],
      [
        "mousedown",
        (event) => {
          // Info icons (InfoTip) show their text on click / tap too, since
          // touch screens have no hover.
          const el = tipOf(event, "[data-tip-wide]");
          if (el?.dataset.tip?.trim()) {
            if (el !== current) {
              hide();
            }
            clearTimeout(timer);
            current = el;
            setTarget(el);
          } else {
            hide();
          }
        },
      ],
      ["scroll", hide],
      [
        "focusin",
        (event) => {
          const el = tipOf(event, "[data-tip]");
          // A clicked info icon keeps the tip it just opened.
          if (el && el === current && el.dataset.tipWide != null) {
            return;
          }
          hide();
          if (el?.dataset.tip?.trim() && (event.target as Element).matches(":focus-visible")) {
            current = el;
            setTarget(el);
          }
        },
      ],
      ["focusout", hide],
      ["keydown", hide],
    ];
    listeners.forEach(([type, listener]) => document.addEventListener(type, listener, true));
    window.addEventListener("blur", hide);
    window.addEventListener("resize", hide);
    return () => {
      clearTimeout(timer);
      listeners.forEach(([type, listener]) => document.removeEventListener(type, listener, true));
      window.removeEventListener("blur", hide);
      window.removeEventListener("resize", hide);
    };
  }, []);
  useLayoutEffect(() => {
    if (!target || !tip.current) {
      return;
    }
    const r = target.getBoundingClientRect();
    const { width, height } = tip.current.getBoundingClientRect();
    const left = Math.max(6, Math.min(window.innerWidth - width - 6, r.left + r.width / 2 - width / 2));
    const above = r.top - height - 8 >= 6;
    const top = Math.max(6, Math.min(window.innerHeight - height - 6, above ? r.top - height - 8 : r.bottom + 8));
    setPlace({ left, top, above, arrow: Math.max(10, Math.min(width - 10, r.left + r.width / 2 - left)) });
  }, [target]);
  if (!target) {
    return null;
  }
  return createPortal(
    <div
      ref={tip}
      role="tooltip"
      className={`zt-tip ${place?.above ? "top" : "bot"} ${place ? "on" : ""} ${target.dataset.tipWide != null ? "wide" : ""}`}
      style={
        {
          left: place?.left ?? 0,
          top: place?.top ?? 0,
          "--ax": `${place?.arrow ?? 0}px`,
        } as CSSProperties
      }
    >
      {target.dataset.tip}
    </div>,
    document.body,
  );
}
