// A task's rich text as the AI runner gets it (server/runs.ts): plain text that
// keeps what Claude needs to read it right: where each block, list item and
// code block is, which checklist items are done, and where a link goes. Only
// for the runner: lib/richText.ts richTextToPlain is what the app shows and
// searches. Time is in proportion to the text.
import { toRichHtml } from "../lib/richText.ts";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (x) => ENTITIES[x]);

const BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "blockquote", "hr"]);
/** Deeper lists are indented no further, so the text can't grow with the square of the depth. */
const MAX_INDENT = 8;

export function runText(value: unknown): string {
  const out: string[] = [];
  /** The open lists. `count`: the number of a numbered list's last item. No `start`: the sanitiser drops it. */
  const lists: { check: boolean; numbered: boolean; count: number }[] = [];
  let atStart = true;
  /** What the next text of a list item starts with. */
  let marker = "";
  let pre = false;
  let link: { href: string; label: string } | null = null;
  const newline = () => {
    out.push("\n");
    atStart = true;
  };
  const block = () => {
    if (!atStart) newline();
  };
  const write = (s: string) => {
    out.push(marker + s);
    marker = "";
    atStart = false;
    if (link) link.label += s;
  };
  // Sanitised HTML: a "<" or ">" in a text or an attribute is an entity.
  for (const part of toRichHtml(value).split(/(<[^<>]*>)/)) {
    const tag = /^<(\/?)([a-z0-9]+)/.exec(part);
    if (!tag) {
      let s = decode(part);
      if (!pre) {
        s = s.replace(/\s+/g, " ");
        if (atStart) s = s.trimStart();
      }
      if (!s) continue;
      write(s);
      if (pre) atStart = s.endsWith("\n");
      continue;
    }
    const [, closing, name] = tag;
    if (name === "br") newline();
    else if (BLOCKS.has(name)) block();
    else if (name === "ul" || name === "ol") {
      block();
      if (closing) lists.pop();
      else lists.push({ check: part.includes('class="zt-check"'), numbered: name === "ol", count: 0 });
    } else if (name === "li") {
      if (closing && marker) write("");
      block();
      marker = "";
      if (!closing) {
        const list = lists.at(-1);
        const bullet = list?.numbered ? `${++list.count}. ` : "- ";
        const box = list?.check ? (part.includes("data-done=") ? "[x] " : "[ ] ") : "";
        marker = `${"  ".repeat(Math.min(Math.max(lists.length - 1, 0), MAX_INDENT))}${bullet}${box}`;
      }
    } else if (name === "pre") {
      block();
      pre = !closing;
      write("```");
      newline();
    } else if (name === "code") {
      if (!pre) write("`");
    } else if (name === "a") {
      if (!closing) link = { href: decode(/ href="([^"]*)"/.exec(part)?.[1] ?? ""), label: "" };
      else if (link) {
        const { href, label } = link;
        link = null;
        const said = label.trim();
        if (href && !said) write(href);
        else if (href && said !== href && `mailto:${said}` !== href) write(` (${href})`);
      }
    }
  }
  return out
    .join("")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}
