// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its toolActivity.ts, at 2d4fe89052.
//
// What people read about a tool call while a run works. The caller removes
// secrets from both texts, so nothing is cut here.
import path from "node:path";

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Relative to the task's folder. Of a path outside it only the name. */
function shown(given: string, dir: string): string {
  if (!given) return "";
  const relative = path.relative(dir, path.resolve(dir, given));
  return relative.split(path.sep)[0] === ".." ? path.basename(given) : relative;
}

function host(url: string): string {
  return URL.canParse(url) ? new URL(url).hostname : "";
}

/** `detail` only where the label leaves something out. */
export function toolLabel(tool: string, input: unknown, dir: string): { label: string; detail: string } {
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const file = shown(text(args.file_path), dir);
  const plain = (label: string) => ({ label, detail: "" });
  switch (tool) {
    case "Read":
    case "Write":
    case "Edit":
      return plain(`${tool} ${file || "a file"}`);
    case "Glob":
      return plain(`Find files ${text(args.pattern)}`.trim());
    case "Grep": {
      const where = shown(text(args.path), dir) || text(args.glob);
      return plain(`Search for ${text(args.pattern) || "text"}${where ? ` in ${where}` : ""}`);
    }
    case "WebSearch":
      return plain(`Search the web${text(args.query) ? ` for ${text(args.query)}` : ""}`);
    case "WebFetch":
      return { label: `Open ${host(text(args.url)) || "a web page"}`, detail: text(args.url) };
    case "StructuredOutput":
      return plain("Write the result");
    case "mcp__tasky__get_task":
      return plain("Read the task");
    case "mcp__tasky__list_comments":
      return plain("Read the comments");
    case "mcp__tasky__read_attachment":
      return plain("Get an attached file");
    case "mcp__tasky__post_progress":
      return plain("Send an update");
    case "mcp__tasky__save_output":
      return plain(`Save ${shown(text(args.path), dir) || "a file"}`);
    default:
      return plain(tool);
  }
}
