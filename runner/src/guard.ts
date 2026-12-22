// Decides on every tool call of a run before it happens: only the listed tools,
// only files in the run's own folder, only the web it may use. It stands on its
// own: neither the permission mode nor Claude Code's settings are counted on.
//
// Left to others: where a host's name leads (the server's firewall), redirects
// (WebFetch asks again before it goes to another host), and the inputs of
// Tasky's own tools (they check them). It counts on no tool being able to make
// a link: whoever adds a shell has to look at this file again.
import { lstatSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import type { HookJSONOutput, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";

/** `tools`: exact names, those of MCP tools too. `domains`: "any" is the open web. */
export type GuardContext = { dir: string; tools: ReadonlySet<string>; domains: readonly string[] | "any" };

type Kind = "path" | "glob" | "url" | "free";
/** Every input of the tools a run can have. A tool or an input that isn't here is refused. */
const INPUTS = new Map<string, Map<string, Kind>>(
  Object.entries({
    Read: { file_path: "path", offset: "free", limit: "free", pages: "free", allow_large: "free" },
    Write: { file_path: "path", content: "free" },
    Edit: { file_path: "path", old_string: "free", new_string: "free", replace_all: "free" },
    Glob: { pattern: "glob", path: "path" },
    // Its pattern is a regular expression, not a path.
    Grep: { pattern: "free", path: "path", glob: "glob", type: "free", output_mode: "free" },
    WebFetch: { url: "url", prompt: "free" },
    // `mode` is missing in the SDK's types.
    WebSearch: { query: "free", mode: "free", allowed_domains: "free", blocked_domains: "free" },
  } satisfies Record<string, Record<string, Kind>>).map(([tool, inputs]) => [tool, new Map<string, Kind>(Object.entries(inputs))]),
);

const MAX_LENGTH = 4096;
const MAX_ALTERNATIVES = 200;

/** The message is for Claude. It never repeats the input. */
class Refused extends Error {}

export function guard(input: PreToolUseHookInput, ctx: GuardContext): HookJSONOutput {
  try {
    const updatedInput = check(input, ctx);
    return updatedInput ? { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } } : {};
  } catch (error) {
    const why = error instanceof Refused ? error.message : "This call could not be checked.";
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `Refused: ${why}` } };
  }
}

/** Throws to refuse. Returns the input to use instead, if it must change. */
function check(input: PreToolUseHookInput, { dir, tools, domains }: GuardContext): Record<string, unknown> | undefined {
  const tool = input.tool_name;
  // The SDK's own, for the result.
  if (tool === "StructuredOutput") return;
  if (!tools.has(tool)) throw new Refused("This tool is not available.");
  if (tool.startsWith("mcp__")) return;

  const known = INPUTS.get(tool);
  const args = input.tool_input;
  if (!known || !args || typeof args !== "object" || Array.isArray(args)) throw new Refused("This tool or its input is not known here.");
  const values = new Map<string, unknown>(Object.entries(args));

  for (const [name, value] of values) {
    if (value === undefined) continue;
    const kind = known.get(name);
    if (kind === "free") continue;
    // A new input may well be a path. A number or a yes/no can't be.
    if (!kind) {
      if (typeof value === "number" || typeof value === "boolean") continue;
      throw new Refused("The call has an input that is not known here.");
    }
    const text = plain(value);
    if (kind === "path" && !inside(text, dir) && !(tool === "Read" && isSavedResult(text, input))) throw new Refused("Only the current folder can be used, by a path without .. or ~.");
    if (kind === "glob" && !globInside(text, values.get("path"), dir)) throw new Refused("A pattern must stay in the current folder: no .., ~ or backslash, and no other folder's path.");
  }

  if (tool === "WebFetch" && !hostAllowed(plain(values.get("url")), domains)) throw new Refused("This address can't be fetched here.");
  if (tool === "WebSearch" && domains !== "any") {
    // An empty list would mean no limit.
    if (!domains.length) throw new Refused("Web search is not available.");
    // It doesn't go together with an allowed list.
    values.delete("blocked_domains");
    return { ...Object.fromEntries(values), allowed_domains: [...domains] };
  }
}

/**
 * Text that a tool reads the way it is checked here. Tools trim: a value that
 * would change by that is refused, not repaired.
 */
function plain(value: unknown): string {
  if (typeof value !== "string" || value.length > MAX_LENGTH || value !== value.trim() || /[\p{Cc}\p{Surrogate}]/u.test(value)) {
    throw new Refused("A path, pattern or address must be plain text without spaces around it.");
  }
  return value;
}

const within = (p: string, folder: string) => p === folder || p.startsWith(folder + path.sep);

/** Where `p` really is, or would be made. Throws for a link that leads nowhere. */
function realTarget(p: string): string {
  const rest: string[] = [];
  let at = p;
  // lstat, not stat: such a link is there, and realpath then throws.
  while (!lstatSync(at, { throwIfNoEntry: false })) {
    rest.unshift(path.basename(at));
    at = path.dirname(at);
  }
  return path.join(realpathSync(at), ...rest);
}

/** False for a file with a second name, which may be outside, and for a pipe or device. */
function ordinary(real: string): boolean {
  const stat = lstatSync(real, { throwIfNoEntry: false });
  return !stat || stat.isDirectory() || (stat.isFile() && stat.nlink === 1);
}

function inside(value: string, dir: string): boolean {
  if (value.startsWith("~") || value.split("/").includes("..")) return false;
  const root = realpathSync(dir);
  // Tools may look for the composed form of a name.
  return [value, value.normalize("NFC")].every((p) => {
    const written = path.resolve(dir, p);
    // As written too: /proc/self is this process here and Claude's in the tool.
    if (!within(written, path.resolve(dir)) && !within(written, root)) return false;
    const real = realTarget(written);
    return within(real, root) && ordinary(real);
  });
}

/**
 * A long result of a tool that Claude Code saved for this session and tells
 * Claude to read: <projects>/<session>/tool-results/<file>, beside the
 * session's transcript.
 */
function isSavedResult(value: string, { session_id, transcript_path }: PreToolUseHookInput): boolean {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(session_id) || !path.isAbsolute(transcript_path) || path.basename(transcript_path) !== `${session_id}.jsonl`) return false;
  if (value.split("/").includes("..")) return false;
  const project = path.dirname(transcript_path);
  const results = path.join(session_id, "tool-results");
  if (!within(value, path.join(project, results))) return false;
  const real = realpathSync(value);
  // No link on the way below the project's folder.
  return within(real, path.join(realpathSync(project), results)) && lstatSync(real).isFile() && ordinary(real);
}

/** Every pattern that the braces in `pattern` stand for. */
function alternatives(pattern: string): string[] {
  const done: string[] = [];
  const todo = [pattern];
  for (let p = todo.pop(); p !== undefined; p = todo.pop()) {
    const braces = /\{([^{}]*)\}/.exec(p);
    if (!braces) done.push(p);
    else for (const part of braces[1].split(",")) todo.push(p.slice(0, braces.index) + part + p.slice(braces.index + braces[0].length));
    if (done.length + todo.length > MAX_ALTERNATIVES) throw new Refused("The pattern has too many alternatives.");
  }
  return done;
}

function globInside(pattern: string, base: unknown, dir: string): boolean {
  // Other ways to write a dot, a slash or alternatives: \. and [.] and @(a|b).
  if (/\\|\[[^\]./~]*[./~]|[@!+?*]\(/.test(pattern)) return false;
  const all = alternatives(pattern);
  if (all.some((p) => p.includes("..") || /[{}]/.test(p))) return false;
  // Grep takes several patterns, parted by spaces and commas. "!" leaves files out.
  const parts = new Set(all.flatMap((p) => p.split(/[\s,]+/)).map((p) => p.replace(/^!+/, "")));
  /** The folders where the search would start: each pattern up to its first wildcard. */
  const starts = new Set<string>();
  for (const part of parts) {
    if (part.startsWith("~")) return false;
    const steps = part.split("/");
    const wild = steps.findIndex((s) => /[*?[]/.test(s));
    starts.add(wild < 0 ? part : steps.slice(0, wild).join("/") || (part.startsWith("/") ? "/" : "."));
  }
  if (starts.size > MAX_ALTERNATIVES) throw new Refused("The pattern has too many alternatives.");
  const from = path.resolve(dir, base === undefined ? "." : plain(base));
  return [...starts].every((start) => inside(path.resolve(from, start), dir));
}

function hostAllowed(address: string, domains: readonly string[] | "any"): boolean {
  // Programs disagree on what a backslash means.
  if (address.includes("\\")) return false;
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
  // The parser has already turned every way to write an IPv4 address into the usual one.
  const host = url.hostname.replace(/\.+$/, "");
  if (isIP(host.replace(/^\[|\]$/g, "")) || /(^|\.)localhost$/.test(host)) return false;
  if (domains !== "any") return domains.some((d) => host === d || host.endsWith(`.${d}`));
  // Names that only a local network knows.
  return host.includes(".") && !/\.(local|internal|home\.arpa)$/.test(host);
}
