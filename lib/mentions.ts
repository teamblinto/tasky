// @mentions (prototype lib/mentions.js): the query being typed after "@",
// the people the popup lists, and who a comment mentions. Comment editors
// only (R6); the server runs mentionedPeople on the sanitised HTML before
// it notifies anyone (security.md §6.7). Pure: no DOM.
import { richTextToPlain, sanitizeRichHtml } from "./richText.ts";

/** "@" at the start, after a space or "(", then up to 60 letters, digits, `_`, `.` or `-` (mentions.js:3-13). */
export function findMentionQuery(textBeforeCaret: string): { query: string; length: number } | null {
  const m = /(?:^|[\s(])@([\p{L}\p{N}_.-]{0,60})$/u.exec(textBeforeCaret);
  return m ? { query: m[1], length: m[1].length + 1 } : null;
}

/** Up to 8 active people whose name or email contains `query` (mentions.js:15-23). */
export function filterMentionPeople<P extends { uid: string; name: string; email?: string; status?: string }>(people: P[], query: string): P[] {
  const q = query.toLocaleLowerCase();
  return people.filter((p) => p.uid && (p.status ?? "active") === "active" && `${p.name} ${p.email ?? ""}`.toLocaleLowerCase().includes(q)).slice(0, 8);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The uids of `people` a comment mentions (mentions.js:25-50): a mention
 * chip, or "@" and any word of their name typed out (outside chips and
 * images), case-insensitive.
 */
export function mentionedPeople(html: string, people: { uid: string; name: string }[]): string[] {
  const clean = sanitizeRichHtml(html);
  const chips = new Set([...clean.matchAll(/data-mention-uid="([\w-]+)"/g)].map((m) => m[1]));
  let typed: string | null = null;
  return people
    .filter((p) => {
      if (chips.has(p.uid)) return true;
      typed ??= richTextToPlain(clean.replace(/<span\b[^>]*data-mention-uid="[\w-]+"[^>]*>[\s\S]*?<\/span>/g, "").replace(/<img\b[^>]*>/gi, "")).toLocaleLowerCase();
      return String(p.name || "")
        .split(/\s+/)
        .filter(Boolean)
        .some((word) => new RegExp(`(?:^|[\\s(])@${escapeRe(word.toLocaleLowerCase())}(?=$|[\\s.,!?;:)])`, "u").test(typed!));
    })
    .map((p) => p.uid);
}
