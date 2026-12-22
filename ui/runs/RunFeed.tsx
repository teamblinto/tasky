"use client";

// What a run did, for members and above: messages, a row per tool, progress,
// files and what was said from the Claude app. All of it is plain text. New
// lines aren't announced. The newest 50 rows show, with "Show earlier" for
// more; rows someone asked for, opened or is reading stay. On a computer a long
// feed scrolls in its own box, which follows new lines only while it is at its
// end; on a phone it scrolls with the page (app/globals.css).
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { fileUrl } from "@/lib/files";
import { isValidId } from "@/lib/ids";
import type { RunEventsPage } from "@/lib/workflow";
import { addToFeed, EMPTY_FEED, FEED_ROWS, feedStart, type FeedItem } from "./runValues";

const TEXT = "m-0 whitespace-pre-wrap [overflow-wrap:anywhere]";
const QUIET = "text-[#6B7280]";
const TOOL_STATES = { started: "Running", done: "Done", failed: "Failed", stopped: "" };

/** `running`: whether a tool that hasn't ended is still at it. */
export function RunFeed({ events, running }: { events: RunEventsPage["events"]; running: boolean }) {
  const [feed, setFeed] = useState(() => addToFeed(EMPTY_FEED, events));
  if (feed.count !== events.length) setFeed(addToFeed(feed, events));
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [feed]);
  // The row the list starts at, when it doesn't just follow the newest. `held`:
  // asked for with the button, so it stays also back at the end.
  const [pin, setPin] = useState<{ from: number; held: boolean } | null>(null);
  const start = feedStart(feed.items, pin?.from ?? null);
  const first = feed.items[start]?.key ?? 0;

  const settle = () => {
    const el = box.current!;
    const end = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    atEnd.current = end;
    setPin((now) => (end ? (now?.held ? now : null) : (now ?? { from: first, held: false })));
  };
  // Opening or closing "Thinking" moves the end; what is opened isn't dropped. `toggle` doesn't bubble.
  useEffect(() => {
    const el = box.current!;
    const toggled = (event: Event) => {
      settle();
      if ((event.target as HTMLDetailsElement).open) setPin((now) => now ?? { from: first, held: false });
    };
    el.addEventListener("toggle", toggled, true);
    return () => el.removeEventListener("toggle", toggled, true);
  });

  // Earlier rows go in above what is being read, which stays where it is.
  const before = useRef<{ row: HTMLElement; top: number; scroller: Element | null; at: number } | null>(null);
  const showEarlier = () => {
    const el = box.current!;
    const row = el.querySelector("li")!;
    const scroller = scrollerOf(el);
    before.current = { row, top: row.offsetTop, scroller, at: scroller?.scrollTop ?? 0 };
    // The button may go.
    el.focus({ preventScroll: true });
    setPin({ from: feed.items[Math.max(0, start - FEED_ROWS)].key, held: true });
  };
  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    if (was?.scroller) was.scroller.scrollTop = was.at + was.row.offsetTop - was.top;
  }, [pin]);
  return (
    <div
      ref={box}
      // Scrolled with the keyboard too.
      tabIndex={0}
      role="group"
      aria-label="What Claude did"
      onScroll={settle}
      className="zt-run-feed border-0 [border-top:1px_solid_#EEF0F3] pt-[8px] text-[13px] leading-[19px]"
    >
      {start > 0 && (
        <button type="button" onClick={showEarlier} className="zt-run-btn mb-[8px] cursor-pointer border-0 bg-transparent p-0 font-sans text-[13px] font-medium text-[#0060AD]">
          Show earlier
        </button>
      )}
      <ol className="m-0 flex list-none flex-col [gap:8px] p-0">
        {feed.items.slice(start).map((item) => (
          <Row key={item.key} item={item} running={running} />
        ))}
      </ol>
    </div>
  );
}

/** What scrolls `el` into view: its own box on a computer, the task's page on a phone. */
function scrollerOf(el: Element | null): Element | null {
  while (el && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  return el;
}

const Row = memo(function Row({ item, running }: { item: FeedItem; running: boolean }) {
  if (item.kind === "tool") {
    return (
      <li className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium text-[#374151]">{item.label}</span>
        {item.state !== "stopped" && (item.state !== "started" || running) && <span className={item.state === "failed" ? "text-[#B91C1C]" : QUIET}> · {TOOL_STATES[item.state]}</span>}
        {item.detail && <p className={`${TEXT} ${QUIET}`}>{item.detail}</p>}
      </li>
    );
  }
  if (item.kind === "file") {
    return (
      <li className="min-w-0 [overflow-wrap:anywhere]">
        <span className={QUIET}>File: </span>
        {item.fileId && isValidId(item.fileId) ? (
          <a href={fileUrl(item.fileId)} target="_blank" rel="noopener noreferrer" className="zt-run-link text-[#0060AD]">
            {item.name}
          </a>
        ) : (
          <>
            {item.name}
            <span className={QUIET}> · {item.reason || "Not saved"}</span>
          </>
        )}
      </li>
    );
  }
  if (item.kind === "thinking") {
    return (
      <li className="min-w-0">
        <details>
          <summary className={`zt-run-thinking cursor-pointer ${QUIET}`}>Thinking</summary>
          <p className={`${TEXT} ${QUIET}`}>{item.text}</p>
        </details>
      </li>
    );
  }
  if (item.kind === "human") {
    return (
      <li className="min-w-0 rounded-[8px] bg-[#F0F7FF] p-[6px_10px]">
        <span className="font-medium text-[#0060AD]">From the Claude app</span>
        <p className={TEXT}>{item.text}</p>
      </li>
    );
  }
  return (
    <li className="min-w-0">
      <p className={`${TEXT} ${item.kind === "note" ? QUIET : item.kind === "progress" ? "font-medium text-[#374151]" : ""}`}>{item.text}</p>
    </li>
  );
});
