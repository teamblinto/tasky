// Decides on every tool call of a run before it happens: only the listed tools,
// only files in the run's own folder, only the web it may use. It stands on its
// own: neither the permission mode nor Claude Code's settings are counted on.
//
// Left to others: where a host's name leads (the server's firewall), redirects
// (WebFetch asks again before it goes to another host), and the inputs of
// Tasky's own tools. It looks at a path before the tool opens it, so nothing may
// make a link in between: a shell needs `createGate`. Tasky's tools run beside a
// command: one that opens a path has to do it without following a link at any
// step and look at what it opened, as `readOutput` does.
import { lstatSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import type { HookJSONOutput, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";

/**
 * `dir` is the task's folder. `tools`: exact names, those of MCP tools too. `domains`: "any" is the open web.
 * `repo`: repo/ in it, where Claude works in a run with a repository. Unset, that is `dir`.
 */
export type GuardContext = { dir: string; tools: ReadonlySet<string>; domains: readonly string[] | "any"; repo?: string };
/** What a run with a repository may write. The attached files, beside them, it may only read. */
export const WRITABLE = ["repo", "outputs", "tmp"];

type Kind = "path" | "glob" | "url" | "number" | "free";
/** Every input of the tools a run can have. A tool or an input that isn't here is refused. "number" is a yes/no too. */
const INPUTS = new Map<string, Map<string, Kind>>(
  Object.entries({
    Read: { file_path: "path", offset: "number", limit: "number", pages: "free", allow_large: "number" },
    Write: { file_path: "path", content: "free" },
    Edit: { file_path: "path", old_string: "free", new_string: "free", replace_all: "number" },
    Glob: { pattern: "glob", path: "path" },
    // Its pattern is a regular expression, not a path.
    Grep: {
      ...{ pattern: "free", path: "path", glob: "glob", type: "free", output_mode: "free" },
      ...{ "-A": "number", "-B": "number", "-C": "number", context: "number", "-n": "number", "-i": "number", "-o": "number", head_limit: "number", offset: "number", multiline: "number" },
    },
    WebFetch: { url: "url", prompt: "free" },
    // `mode` is missing in the SDK's types.
    WebSearch: { query: "free", mode: "free", allowed_domains: "free", blocked_domains: "free" },
  } satisfies Record<string, Record<string, Kind>>).map(([tool, inputs]) => [tool, new Map<string, Kind>(Object.entries(inputs))]),
);

// The guard blocks the process that all runs share, so a call may cause only a
// little work: each step of each folder is looked up on the disk.
const MAX_LENGTH = 4096;
const MAX_PATTERN = 1000;
const MAX_STEPS = 64;
/** Of the braces in a pattern, and of the folders it starts in. */
const MAX_ALTERNATIVES = 50;

/** The message is for Claude. It never repeats the input. */
class Refused extends Error {}

const denied = (why: string): HookJSONOutput => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `Refused: ${why}` } });
const isDenied = (out: HookJSONOutput) => "hookSpecificOutput" in out && out.hookSpecificOutput?.hookEventName === "PreToolUse" && out.hookSpecificOutput.permissionDecision === "deny";

const FILE_TOOLS = new Set(["Read", "Write", "Edit", "Glob", "Grep"]);

export type Gate = ReturnType<typeof createGate>;

/**
 * `guard` for a run with a shell: a command never runs beside a file tool, or it could swap in a
 * link after the guard has looked. `begin` is called as a command is let through. It gives what
 * ends the command with all it left, and no call gets through before that is done. If either
 * fails, `stuck` is called: the run has to end.
 */
export function createGate(begin: () => () => Promise<void>, stuck: () => void) {
  let command: { id: string; over: boolean; end: () => Promise<void> } | undefined;
  let ending: Promise<void> | undefined;
  const files = new Set<string>();
  /** Calls that wait for the end of the last command, and whether they were interrupted meanwhile. */
  const waiting = new Map<string, boolean>();
  /** One for all calls that wait: a second one could end the next command. */
  const end = (over: NonNullable<typeof command>) => (ending ??= over.end().then(() => void (command = undefined)).finally(() => (ending = undefined)));

  return {
    /** From a command's start until nothing of it is left. */
    busy: () => command !== undefined,
    async check(input: PreToolUseHookInput, ctx: GuardContext): Promise<HookJSONOutput> {
      const { tool_name: tool, tool_use_id: id } = input;
      let interrupted: boolean | undefined;
      if (command?.over) {
        waiting.set(id, false);
        try {
          await end(command);
        } catch {
          stuck();
          return denied("The last command could not be ended.");
        } finally {
          interrupted = waiting.get(id);
          waiting.delete(id);
        }
        // Nothing would release it any more.
        if (interrupted) return denied("This call was interrupted.");
      }
      // No await from here on: another call may be waiting too.
      const isCommand = tool === "Bash" && ctx.tools.has(tool);
      const out = isCommand ? checkCommand(input.tool_input) : guard(input, ctx);
      if (isDenied(out)) return out;
      if (isCommand) {
        if (command || files.size) return denied("Another call is still running. Make this one again after it.");
        try {
          command = { id, over: false, end: begin() };
        } catch {
          stuck();
          return denied("No command can run now.");
        }
      } else if (FILE_TOOLS.has(tool)) {
        if (command) return denied("A command is still running. Make this call again after it.");
        files.add(id);
      }
      return out;
    },
    /** The call with this id is over, however it ended. Fine to call twice, or for one that was refused. */
    release(id: string): void {
      if (waiting.has(id)) waiting.set(id, true);
      files.delete(id);
      if (command?.id === id) command.over = true;
    },
  };
}

/** Nothing else goes through: one input turns the sandbox off, another lets the command go on beside the next calls. */
function checkCommand(args: unknown): HookJSONOutput {
  const { command, description = "", timeout = 0, ...others } = (args ?? {}) as Record<string, unknown>;
  const known = typeof command === "string" && typeof description === "string" && typeof timeout === "number" && !Object.keys(others).length;
  return known ? {} : denied("Only command, description and timeout can be given.");
}

export function guard(input: PreToolUseHookInput, ctx: GuardContext): HookJSONOutput {
  try {
    const updatedInput = check(input, ctx);
    return updatedInput ? { hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput } } : {};
  } catch (error) {
    return denied(error instanceof Refused ? error.message : "This call could not be checked.");
  }
}

/** Throws to refuse. Returns the input to use instead, if it must change. */
function check(input: PreToolUseHookInput, ctx: GuardContext): Record<string, unknown> | undefined {
  const { tools, domains, repo } = ctx;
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
    if (!kind || kind === "number") {
      if (typeof value === "number" || typeof value === "boolean") continue;
      if (!kind) throw new Refused("The call has an input that is not known here.");
      if (typeof value === "string" && /^(\d{1,15}|true|false)$/.test(value)) continue;
      throw new Refused("An input that must be a number, true or false is something else.");
    }
    const text = kind === "url" ? plain(value) : plainPath(value, kind === "glob" ? MAX_PATTERN : MAX_LENGTH);
    if (kind === "path" && !inside(text, ctx, tool === "Write" || tool === "Edit") && !(tool === "Read" && isSavedResult(text, input))) {
      throw new Refused(repo ? "Only the folders named in your instructions can be used, by a path without .., ~ or .git. Files in inputs/ can only be read." : "Only the current folder can be used, by a path without .. or ~.");
    }
    if (kind === "glob" && !globInside(text, values.get("path"), ctx)) throw new Refused("A pattern must stay in the current folder: no .., ~ or backslash, and no other folder's path.");
  }

  // A command can have changed the folder that a tool starts from, so it gets the path that was checked.
  if (repo && FILE_TOOLS.has(tool)) {
    const name = known.has("file_path") ? "file_path" : "path";
    const given = values.get(name) ?? ".";
    if (typeof given === "string" && !path.isAbsolute(given)) return { ...Object.fromEntries(values), [name]: path.resolve(repo, given) };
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

function plainPath(value: unknown, max = MAX_LENGTH): string {
  const text = plain(value);
  if (text.length > max || text.split("/").length > MAX_STEPS) throw new Refused("The path or pattern is too long.");
  return text;
}

const within = (p: string, folder: string) => p === folder || p.startsWith(folder + path.sep);

/** Where `p` really is, or would be made. Throws for a link that leads nowhere. */
function realTarget(p: string): string {
  const steps = p.split(path.sep).filter(Boolean);
  let at = "/";
  let found = 0;
  // From the top, so that a long path that isn't there costs one look.
  for (; found < steps.length; found++) {
    const next = path.join(at, steps[found]);
    // lstat, not stat: a link that leads nowhere is there, and realpath then throws.
    if (!lstatSync(next, { throwIfNoEntry: false })) break;
    at = next;
  }
  return path.join(realpathSync(at), ...steps.slice(found));
}

/** False for a file with a second name, which may be outside, and for a pipe or device. */
function ordinary(real: string): boolean {
  const stat = lstatSync(real, { throwIfNoEntry: false });
  return !stat || stat.isDirectory() || (stat.isFile() && stat.nlink === 1);
}

const isGit = (step: string) => step.toLowerCase() === ".git";

function inside(value: string, { dir, repo }: GuardContext, write = false): boolean {
  if (value.startsWith("~") || value.split("/").includes("..")) return false;
  const root = realpathSync(dir);
  const folders = repo && write ? WRITABLE.map((name) => path.join(root, name)) : [root];
  // Tools may look for the composed form of a name.
  return [...new Set([value, value.normalize("NFC")])].every((p) => {
    const written = path.resolve(repo ?? dir, p);
    // As written too: /proc/self is this process here and Claude's in the tool.
    if (!within(written, path.resolve(dir)) && !within(written, root)) return false;
    const real = realTarget(written);
    // Claude Code runs git by itself, outside the sandbox: nobody but the runner says which folder it uses.
    if (repo && [written, real].some((at) => at.split(path.sep).some(isGit))) return false;
    return folders.some((folder) => within(real, folder)) && ordinary(real);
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

function globInside(pattern: string, base: unknown, ctx: GuardContext): boolean {
  // Other ways to write a dot, a slash or alternatives: \. and [.] and @(a|b).
  if (/\\|\[[^\]./~]*[./~]|[@!+?*]\(/.test(pattern)) return false;
  const all = alternatives(pattern);
  if (all.some((p) => p.includes("..") || /[{}]/.test(p))) return false;
  // Grep takes several patterns, parted by spaces and commas. "!" leaves files out.
  const given = all.flatMap((p) => p.split(/[\s,]+/));
  if (ctx.repo && given.some((p) => !p.startsWith("!") && p.split("/").some(isGit))) return false;
  // To leave .git out is fine.
  const parts = new Set(given.map((p) => p.replace(/^!+/, "")).filter((p) => !ctx.repo || !isGit(p)));
  /** The folders where the search would start: each pattern up to its first wildcard. */
  const starts = new Set<string>();
  for (const part of parts) {
    if (part.startsWith("~")) return false;
    const steps = part.split("/");
    const wild = steps.findIndex((s) => /[*?[]/.test(s));
    starts.add(wild < 0 ? part : steps.slice(0, wild).join("/") || (part.startsWith("/") ? "/" : "."));
  }
  if (starts.size > MAX_ALTERNATIVES) throw new Refused("The pattern has too many alternatives.");
  const from = path.resolve(ctx.repo ?? ctx.dir, base === undefined ? "." : plainPath(base));
  return [...starts].every((start) => inside(path.resolve(from, start), ctx));
}

/** Names of this machine or a local network, and endings that no public site has. */
const LOCAL_NAME = /\.(localhost|localdomain|local|internal|intranet|private|corp|home|lan|arpa|test|example|invalid|onion|alt)$/;

function hostAllowed(address: string, domains: readonly string[] | "any"): boolean {
  // Programs disagree on what a backslash means.
  if (address.includes("\\")) return false;
  const url = new URL(address);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return false;
  // The parser has already turned every way to write an IPv4 address into the usual one.
  const host = url.hostname.replace(/\.+$/, "");
  if (isIP(host.replace(/^\[|\]$/g, "")) || !host.includes(".") || LOCAL_NAME.test(host)) return false;
  return domains === "any" || domains.some((d) => host === d || host.endsWith(`.${d}`));
}
