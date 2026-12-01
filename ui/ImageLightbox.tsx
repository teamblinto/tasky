"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconClose2, IconDownload } from "@/ui/icons";

/**
 * Full-size image viewer for images in comments and descriptions (`.zt-rich
 * img`) and comment attachment thumbnails (`[data-lightbox]`). Escape, the
 * close button or a click outside the image closes it. Mount once.
 */
export function ImageLightbox() {
  const [image, setImage] = useState<{ src: string; name: string } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || event.defaultPrevented) return;
      const el = (event.target as Element | null)?.closest?.<HTMLElement>("[data-lightbox], .zt-rich img");
      if (!el || (!el.hasAttribute("data-lightbox") && el.closest("a"))) return;
      const src = el.getAttribute("data-lightbox") || el.getAttribute("src");
      if (!src) return;
      event.preventDefault();
      event.stopPropagation();
      opener.current = el.closest<HTMLElement>("button, a, [tabindex]") || el;
      setImage({ src, name: el.getAttribute("data-name") || el.getAttribute("alt") || "" });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  useEffect(() => {
    if (!image) return;
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setImage(null);
      } else if (event.key === "Tab") {
        // Keep focus on the viewer's buttons.
        const items = [...document.querySelectorAll<HTMLElement>("[data-zt-lightbox] a, [data-zt-lightbox] button")];
        if (items.length && !items.includes(document.activeElement as HTMLElement)) {
          event.preventDefault();
          items[0].focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener.current?.isConnected) opener.current.focus?.({ preventScroll: true });
    };
  }, [image]);
  if (!image) return null;
  const iconBtn =
    "[width:36px] [height:36px] [border:0] [border-radius:8px] [background:rgba(255,255,255,0.14)] [color:#FFFFFF] flex items-center justify-center cursor-pointer [padding:0]";
  return createPortal(
    <div
      data-zt-lightbox
      role="dialog"
      aria-modal="true"
      aria-label={image.name || "Image"}
      className="fixed inset-0 z-[160] flex items-center justify-center bg-[rgba(17,24,39,0.72)] [padding:56px_24px_24px] font-sans"
      onClick={() => setImage(null)}
    >
      <div className="absolute top-[12px] right-[12px] flex items-center [gap:8px]">
        <a
          className={iconBtn}
          href={image.src}
          download={image.name || "image"}
          onClick={(event) => event.stopPropagation()}
          aria-label="Download"
          data-tip="Download"
        >
          <IconDownload />
        </a>
        <button
          ref={close}
          className={iconBtn}
          type="button"
          onClick={() => setImage(null)}
          aria-label="Close"
          data-tip="Close"
        >
          <IconClose2 />
        </button>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element -- user content of any origin and size, shown as is */}
      <img
        src={image.src}
        alt={image.name}
        className="max-w-full max-h-full object-contain [border-radius:8px] [background:#FFFFFF] [box-shadow:0_24px_64px_rgba(0,0,0,0.35)]"
        onClick={(event) => event.stopPropagation()}
      />
    </div>,
    document.body,
  );
}
