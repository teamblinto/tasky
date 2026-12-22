"use client";

// What a run did, for members and above: messages, a row per tool, progress,
// files and what was said from the Claude app. All of it is plain text. New
// lines aren't announced. On a computer a long feed scrolls in its own box,
// which follows new lines only while it is at its end; on a phone it scrolls
// with the page (app/globals.css).
import { memo, useLayoutEffect, useRef, useState } from "react";
import { fileUrl } from "@/lib/files";
import { isValidId } from "@/lib/ids";
import type { RunEventsPage } from "@/lib/workflow";
import { addToFeed, EMPTY_FEED, type FeedItem } from "./runValues";

const TEXT = "m-0 whitespace-pre-wrap [overflow-wrap:anywhere]";
const QUIET = "text-[#6B7280]";
const TOOL_STATES = { started: "Running", done: "Done", failed: "Failed" };

/** `running`: whether a tool that hasn't ended is still at it. */
export function RunFeed({ events, running }: { events: RunEventsPage["events"]; running: boolean }) {
  const [feed, setFeed] = useState(() => addToFeed(EMPTY_FEED, events));
  if (feed.count !== events.length) setFeed(addToFeed(feed, events));
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [feed]);
  return (
    <div
      ref={box}
      // Scrolled with the keyboard too.
      tabIndex={0}
      role="group"
      aria-label="What Claude did"
      onScroll={(event) => {
        const el = event.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="zt-run-feed border-0 [border-top:1px_solid_#EEF0F3] pt-[8px] text-[13px] leading-[19px]"
    >
      <ol className="m-0 flex list-none flex-col [gap:8px] p-0">
        {feed.items.map((item) => (
          <Row key={item.key} item={item} running={running} />
        ))}
      </ol>
    </div>
  );
}

const Row = memo(function Row({ item, running }: { item: FeedItem; running: boolean }) {
  if (item.kind === "tool") {
    return (
      <li className="min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium text-[#374151]">{item.label}</span>
        {(item.state !== "started" || running) && <span className={item.state === "failed" ? "text-[#B91C1C]" : QUIET}> · {TOOL_STATES[item.state]}</span>}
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
