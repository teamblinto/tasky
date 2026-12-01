"use client";
import { useEffect, useRef, type HTMLAttributes, type ReactNode } from "react";
import { attachSortable, type SortableOptions } from "@/lib/sortable";

export interface SortableListProps extends HTMLAttributes<HTMLDivElement> {
  /** Moves the item `fromId` to where `toId` is. */
  onReorder?: (fromId: string, toId: string) => void;
  disabled?: boolean;
  onStart?: () => void;
  children?: ReactNode;
}

/**
 * A <div> whose direct children with `data-sort-id` can be reordered by
 * dragging their `[data-sort-handle]` (or ↑ ↓ on a focused handle).
 */
export function SortableList({ onReorder, disabled = false, onStart, children, ...rest }: SortableListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const options = useRef<SortableOptions>({ onReorder, disabled, onStart });
  // Read on every event, so the listeners always see the latest props.
  useEffect(() => {
    options.current = { onReorder, disabled, onStart };
  });
  useEffect(() => attachSortable(ref.current!, () => options.current), []);
  return (
    <div {...rest} ref={ref}>
      {children}
    </div>
  );
}
