// The prototype's computePopoverPosition (lib/position.js), "auto" placement:
// below the anchor, or above when it doesn't fit, kept inside the viewport.
type Rect = { left: number; top: number; bottom: number };

export function popoverPosition(anchor: Rect, size: { width: number; height: number }, gap = 4, margin = 8): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clamp = (v: number, max: number) => Math.max(margin, Math.min(v, Math.max(margin, max)));
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - size.height;
  const fitsBelow = below + size.height <= vh - margin;
  const roomBelow = vh - anchor.bottom >= anchor.top;
  const top = !fitsBelow && (above >= margin || !roomBelow) ? above : below;
  return { left: clamp(anchor.left, vw - size.width - margin), top: clamp(top, vh - size.height - margin) };
}
