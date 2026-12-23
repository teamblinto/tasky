// Which changes a person must approve before they merge
// (docs/ai-workflow-phase3-plan.md, section 3): a list of ordinary files;
// whatever isn't on it is risky, also a file nobody thought of.
// The content rules catch the usual cases; they are no proof.
import { isBuiltin } from "node:module";
import path from "node:path";

export type Risk = { file: string; reason: string };

/** A file or folder name that doesn't begin with a dot. */
const NAME = "[^/.][^/]*";
/** One with no dot at all. */
const BARE = "[^/.]+";
const ORDINARY = [
  `ui/(?:${BARE}/)*${BARE}\\.tsx?`,
  "lib/(?:live|richTextEditing|shortcuts|sortable|store)\\.ts",
  `lib/selectors/(?:${BARE}/)*${BARE}\\.ts`,
  // Coding agents take these two for instructions.
  `docs/(?:${NAME}/)*(?!(?:AGENTS|CLAUDE)\\.md$)${NAME}\\.md`,
  `public/(?:${NAME}/)*${NAME}\\.(?:png|woff2)`,
  `tests/(?:${NAME}/)*${NAME}\\.(?:test|spec)\\.ts`,
].map((pattern) => new RegExp(`^${pattern}$`));

export const isOrdinary = (file: string): boolean => ORDINARY.some((pattern) => pattern.test(file));

// Comments may stand anywhere inside an import.
// A block comment ends at its first `*/`; a lazy `*?` here backtracks exponentially.
const BLOCK = String.raw`/\*(?:(?!\*/)[\s\S])*\*/`;
const GAP = String.raw`(?:\s|${BLOCK}|//[^\n]*\n)*`;
// Also a quoted export name: `"a b" as c`, `as "a b"`.
const QUOTED = String.raw`(?:"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*')(?=${GAP}(?:(?:as|from)(?![\w$])|[,}]))`;
const CLAUSE = String.raw`(?:${BLOCK}|//[^\n]*\n|${QUOTED}|[^;'"\x60()=/])*?`;
// The name of a module, with its escapes: one that has any is refused.
const SPEC = String.raw`(["'])((?:\\[\s\S]|(?!\1)[^\\\n])*)\1`;
/** `import` or `require`, also spread. */
const CALLEE = String.raw`(?:(?<![\w$.])|(?<=\.\.\.))`;
// Each pattern looks ahead, so a match that begins in a comment can't swallow a real one.
const STATIC = new RegExp(
  String.raw`${CALLEE}(?=(?:import|export)(?!${GAP}type(?:\s*[{*]|\s+(?!from\b)[\w$]))(?:${CLAUSE}(?<![\w$])from(?![\w$]))?${GAP}${SPEC})`,
  "g",
);
const CALL = new RegExp(String.raw`${CALLEE}(?=(?:import|require)${GAP}\(${GAP}(?:${SPEC}(?=${GAP}(?:,${GAP})?\)))?)`, "g");
const ATTRIBUTES = new RegExp(String.raw`(?<![\w$])with(?![\w$])${GAP}(?::${GAP})?\{[^}]*\}?`, "g");

/** Without the lines that are only a comment. For counting tests; the other rules read everything. */
const code = (source: string) => source.replace(/^[ \t]*\/\/.*$|^[ \t]*\/\*[\s\S]*?\*\//gm, "");

/** What a source loads; `import type` loads nothing. No `spec`: a call that doesn't name it as plain text. */
export function imports(source: string): { spec: string | undefined; dynamic: boolean; line: string }[] {
  const found = (pattern: RegExp, dynamic: boolean) =>
    [...source.matchAll(pattern)].map((match) => ({ spec: match[2], dynamic, line: source.slice(match.index).split("\n", 1)[0]!.trim() }));
  return [...found(STATIC, false), ...found(CALL, true)];
}

/** A package, ui/ or lib/. Node's own modules are none of these. */
function allowed(file: string, spec: string): boolean {
  const local = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(file), spec) : undefined;
  // An escape can spell `..`; so can a path inside a package.
  if (spec.includes("\\")) return false;
  if (local !== undefined) return /^(?:ui|lib)\//.test(path.posix.normalize(local));
  return !/^[/#]|:|(?:^|\/)\.\.?(?:\/|$)/.test(spec) && !isBuiltin(spec);
}

/** What `after` has more often than `before`. */
function more(before: string[], after: string[]): boolean {
  const left = new Map<string, number>();
  for (const item of before) left.set(item, (left.get(item) ?? 0) + 1);
  return after.some((item) => {
    const count = left.get(item) ?? 0;
    left.set(item, count - 1);
    return count < 1;
  });
}

// What makes a source read differently from how it looks.
const UNUSUAL_LINE_END = /\r(?!\n)|[\u2028\u2029]/;
/** Octal, or a `\x` or `\u` without its code. */
const UNDECODABLE = /(?<!\\)(?:\\\\)*\\(?:x(?![\da-fA-F]{2})|u(?![\da-fA-F]{4}|\{0*(?:10[\da-fA-F]{4}|[\da-fA-F]{1,5})\})|[1-9]|0\d)/;
/** A string that stands as a statement, such as `"use server"`, with an escape in it. */
const ESCAPED_DIRECTIVE = /(?:^|[;{}]|\*\/)[ \t]*(["'])(?:(?!\1)[^\\\n])*\\[\s\S](?:\\[\s\S]|(?!\1)[^\\\n])*\1[ \t\r]*(?=;|$|\/\/|\/\*)/gm;
/** The source with its escapes spelled out. */
const plain = (source: string) =>
  source.replace(
    /\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{0*(10[\da-fA-F]{4}|[\da-fA-F]{1,5})\}|\r?\n|([\s\S]))/g,
    (_, x?: string, u?: string, long?: string, other?: string) => other ?? (x || u || long ? String.fromCodePoint(parseInt((x ?? u ?? long)!, 16)) : ""),
  );

const lines = (source: string, pattern: RegExp) => source.split("\n").map((line) => line.trim()).filter((line) => pattern.test(line));
const tests = (source: string) => code(source).match(/(?<![\w$.])(?:it|test)(?:\.(?:each|for|only|skip|concurrent|sequential|serial|fails))?\s*[(`]/g)?.length ?? 0;

const NEW_IN_CODE: [RegExp, string][] = [
  [/["']use server["']/, '"use server"'],
  [/\bprocess\.env\b/, "process.env"],
  [/\b(?:innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|srcDoc)\b/, "raw HTML"],
  [/\bdangerouslySetInnerHTML\b/, "dangerouslySetInnerHTML"],
];

function content(file: string, before: string, after: string): string[] {
  const reasons: string[] = [];
  if (UNUSUAL_LINE_END.test(after)) reasons.push("an unusual line end");
  if (file.startsWith("tests/")) {
    if (tests(after) < tests(before)) reasons.push("fewer tests than before");
    const skip = /\.(?:skip|only|todo|fixme|skipIf|runIf)\b/;
    if (more(lines(before, skip), lines(after, skip))) reasons.push("a test is skipped or singled out");
  }
  if (/^(?:ui|lib)\//.test(file)) {
    for (const [pattern, what] of NEW_IN_CODE) {
      if ([(source: string) => source, plain].some((as) => more(lines(as(before), pattern), lines(as(after), pattern)))) reasons.push(`new ${what}`);
    }
    if (more(lines(before, UNDECODABLE), lines(after, UNDECODABLE))) reasons.push("new escape that can't be decoded");
    const directives = (source: string) => source.match(ESCAPED_DIRECTIVE)?.map((found) => found.trim()) ?? [];
    if (more(directives(before), directives(after))) reasons.push("new escape in a directive");
    const attributes = (source: string) => source.match(ATTRIBUTES) ?? [];
    if (more(attributes(before), attributes(after))) reasons.push("new import attributes");
    const outside = (source: string) => imports(source).filter((i) => i.spec === undefined || !allowed(file, i.spec)).map((i) => i.spec ?? i.line);
    if (more(outside(before), outside(after))) reasons.push("new import from outside ui/, lib/ and packages");
  }
  return reasons;
}

const UNREADABLE = "the diff can't be read";
/** `:<mode> <mode> <sha> <sha> <status>`, NUL, path, NUL. */
const ENTRY = /:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([AMDT])\0([^\0]+)\0/y;
const utf8 = new TextDecoder("utf-8", { fatal: true });

const zero = (sha: string) => /^0+$/.test(sha);

/** A blob's text, or why there is none. */
function text(sha: string, read: (sha: string) => Buffer | undefined): { text: string } | { reason: string } {
  if (zero(sha)) return { text: "" };
  try {
    const blob = read(sha);
    if (!blob) return { reason: UNREADABLE };
    return blob.includes(0) ? { reason: "not a text file" } : { text: utf8.decode(blob) };
  } catch (error) {
    // `decode` throws a TypeError; anything else is `read` failing.
    return { reason: error instanceof TypeError ? "not a text file" : UNREADABLE };
  }
}

/**
 * Why a change needs a person, by file; empty when it may merge by itself.
 * `raw` is the output of `git diff --raw -z --no-renames --no-abbrev <base>...<head>`,
 * `read` gives a blob's bytes (`git cat-file blob <sha>`). The caller checks
 * that git succeeded. Empty output is refused: an empty change has nothing to merge.
 */
export function riskyReasons(raw: string, read: (sha: string) => Buffer | undefined): Risk[] {
  if (!raw) return [{ file: "", reason: UNREADABLE }];
  const risks: Risk[] = [];
  ENTRY.lastIndex = 0;
  const entries: RegExpExecArray[] = [];
  for (let end = 0; end < raw.length; end = ENTRY.lastIndex) {
    const entry = ENTRY.exec(raw);
    if (!entry) return [{ file: "", reason: UNREADABLE }];
    entries.push(entry);
  }
  for (const entry of entries) {
    const [, from, to, oldSha, newSha, status, file] = entry as unknown as [string, string, string, string, string, string, string];
    const risk = (reason: string) => risks.push({ file, reason });
    // Zeros stand for the side that isn't there, and only for it.
    if (zero(oldSha) !== (status === "A") || zero(newSha) !== (status === "D")) risk(UNREADABLE);
    else if (!isOrdinary(file)) risk("not on the list of ordinary files");
    else if ((status !== "A" && from !== "100644") || (status !== "D" && to !== "100644")) risk("a symlink, a submodule or a changed file mode");
    else if (status === "D") {
      if (file.startsWith("tests/")) risk("a test is removed or renamed");
    } else if (/\.(?:tsx?|md)$/.test(file)) {
      const before = text(oldSha, read);
      const after = text(newSha, read);
      if ("reason" in after) risk(after.reason);
      else if ("reason" in before) risk(before.reason);
      else content(file, before.text, after.text).forEach(risk);
    }
  }
  return risks;
}
