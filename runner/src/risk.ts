// Which changes a person must approve before they merge
// (docs/ai-workflow-phase3-plan.md, section 3): a list of ordinary files,
// without the ones that decide who may do what. Whatever isn't ordinary is
// risky, also a file in a place nobody thought of.
// The content rules catch the usual cases; they are no proof.
import { isBuiltin } from "node:module";
import path from "node:path";
import { bindings, read as readSource, type Source } from "./source.ts";

export type Risk = { file: string; reason: string };

/** A file or folder name that doesn't begin with a dot. */
const NAME = "[^/.][^/]*";
/** One with no dot at all. */
const BARE = "[^/.]+";
const ORDINARY = [
  `ui/(?:${BARE}/)*${BARE}\\.(?:tsx?|css)`,
  `lib/(?:${BARE}/)*${BARE}\\.ts`,
  `server/(?:${BARE}/)*${BARE}\\.ts`,
  // Also in a folder such as [[...path]].
  `app/(?:(?:${BARE}|\\[?\\[\\.\\.\\.${BARE})/)*${BARE}\\.(?:tsx?|css)`,
  // Coding agents take these two for instructions.
  `docs/(?:${NAME}/)*(?!(?:AGENTS|CLAUDE)\\.md$)${NAME}\\.md`,
  `public/(?:${NAME}/)*${NAME}\\.(?:png|woff2)`,
  `tests/(?:${NAME}/)*${NAME}\\.(?:test|spec)\\.ts`,
].map((pattern) => new RegExp(`^${pattern}$`));

const PROTECTED: [RegExp, string][] = [
  // Every address of the API says itself who may call it.
  [/^app\/(?:(?:api|login|no-access|oauth|create-workspace|deleted-workspaces)\/|page\.tsx$|\[workspace\]\/(?:layout|SignInRedirect)\.tsx$|(?:.*\/)?route\.ts$)/, "sign-in, access or the API"],
  [/^server\/(?:(?:apiTokens|auth|bucket|connectedApps|files|headers|log|members|mutation|mutations|oauth|places|policy|push|sse|tokens|workspaces)\.ts$|collab\/|mcp\/(?:http|tool)\.ts$)/, "sign-in, access or tokens"],
  // What each person gets to see.
  [/^server\/(?:exports|snapshot)\.ts$/, "what each person gets to see"],
  [/^ui\/(?:settings\/(?:ApiTokensSection|AiAppsSection|WorkspaceLifecycle)|places\/ProjectShareDialog)\.tsx$/, "sign-in, access or tokens"],
  // richText.ts cleans what people write; ids.ts and docNames.ts check the names a request may use.
  [/^lib\/(?:docNames|files|ids|integrations|mcp|richText|routes|settingsAccess|workspaceLifecycle|workspaceSlug)\.ts$/, "sign-in, access or tokens"],
  [/^(?:server\/(?:repo|run\w*|workflow|jobs\/runner)\.ts$|lib\/(?:runner|workflow)\.ts$|ui\/(?:runs\/|places\/StageSettings\.tsx$|tasks\/WorkflowSetup\.tsx$))/, "the AI workflow's own code"],
  // The deploy asks health.ts whether the new version works; daily.ts deletes for good.
  [/^server\/(?:health|jobs\/daily)\.ts$/, "the deploy's check or the daily clean-up"],
];

/** Why a file of an ordinary folder needs a person all the same. */
const guarded = (file: string): string | undefined => PROTECTED.find(([pattern]) => pattern.test(file))?.[1];
export const isOrdinary = (file: string): boolean => ORDINARY.some((pattern) => pattern.test(file)) && !guarded(file);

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

/** What each folder may import, next to packages. Node's own modules are none. */
const IMPORTS: [RegExp, RegExp, string][] = [
  [/^(?:ui|lib)\//, /^(?:ui|lib)\//, "new import from outside ui/, lib/ and packages"],
  [/^app\//, /^(?:app|ui|lib)\//, "new import from outside app/, ui/, lib/ and packages"],
  [/^(?:server|db)\//, /^(?:server|lib)\/|^db\/(?:client|schema)\.ts$/, "new import of protected code, or from outside server/, lib/, db/ and packages"],
];

/** The path an import names, if it is one of this repository. */
const localPath = (file: string, spec: string) => (spec.startsWith("@/") ? path.posix.normalize(spec.slice(2)) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(file), spec) : undefined);

function allowed(file: string, spec: string, places: RegExp): boolean {
  const name = localPath(file, spec);
  // An escape can spell `..`; so can a path inside a package.
  if (spec.includes("\\")) return false;
  if (name !== undefined) {
    return places.test(name) && (!name.startsWith("server/") || isOrdinary(name));
  }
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

const SKIP = /\.(?:skip|only|todo|fixme|skipIf|runIf)\b/;
// Every database test begins with these lines. CI sets REQUIRE_DB, so without
// a database the test fails there; only elsewhere it is skipped.
const DB_TEST = /^tests\/db\/[^/]+\.test\.ts$/;
const DB_START = /^const hasDb = !!process\.env\.DATABASE_URL;\n(?:const hasS3 = !!process\.env\.S3_ENDPOINT;\n)?if \((?:!hasDb && process\.env\.REQUIRE_DB === "1"|process\.env\.REQUIRE_DB === "1" && (?:!hasDb|\(!hasDb \|\| !hasS3\)))\) throw new Error\("[^"\\\n]*"\);$/m;
const DB_START_LINE = /^(?:const has(?:Db|S3) =|if \(.*\bREQUIRE_DB\b)/;
const DB_DESCRIBE = /^describe\.skipIf\(!hasDb\)\("[^"\\]*", (?:async )?\(\) => \{$/;
const VITEST = /^import \{ (?:\w+, )*describe(?:, \w+)* \} from "vitest";$/m;

/** Whether `hasDb` is what it is in every database test: nothing else sets it, or changes the environment before it is read. */
function usualStart(source: string): boolean {
  const start = DB_START.exec(source);
  if (!start) return false;
  const before = readSource(source.slice(0, start.index)).code.join("\n");
  const rest = plain(before + source.slice(start.index + start[0].length)).replace(/\bskipIf\(!hasDb\b/g, "");
  return VITEST.test(before) && !/\bprocess\b/.test(plain(before)) && !/hasDb|REQUIRE_DB|\bvi\.mock\b|\bhoisted\b/.test(rest);
}

/** The lines that skip tests or single them out. */
function skips(file: string, raw: string): string[] {
  const source = raw.replaceAll("\r\n", "\n");
  const usual = DB_TEST.test(file) && usualStart(source);
  return lines(source.split("\n").filter((line) => !(usual && DB_DESCRIBE.test(line) && !SKIP.test(line.slice("describe.skipIf".length)))).join("\n"), SKIP);
}

/** All of `before` still there, in its order. */
function kept(before: string[], after: string[]): boolean {
  let found = 0;
  for (const item of after) if (found < before.length && item === before[found]) found++;
  return found === before.length;
}

// Who may do what is also decided inside ordinary files: by these calls, by
// whose row it is, and by the holds on the AI workflow.
const CALLS = String.raw`(?:allow|assert|can|may|require|visible)[A-Z][\w$]*|load(?:AccessData|Comment|Entry|Note|Task)|lockSubtree|membershipFor|activeRoles|isManager|isProjectMember|notificationRecipient|docAccess|openProject|timeable|sprintChangesAllowed|forbidden|notFound|HttpError|safeUrl|safeImageSrc|sanitizeRichHtml|hold(?:Workflow|Workspace)|lockWorkflows|runsAfterStatus|cancelRuns|validRepoStages`;
const ACCESS_NAME = new RegExp(`^(?:${CALLS}|actorOf|loadWorld)$`);
const WORDS = String.raw`\b(?:role|roles|workspaceId|userId|ownerId|authorId|deletedBy|shared|sharedWithWorkspace)\b`;
// An AI app that may only read doesn't get the tools of another kind.
const KIND = /\bkind\b.*["'](?:read|write|danger)["']/;
/** Access names that ordinary files export. All others come from protected ones. */
const HOMES = new Set(["loadTask server/tasks", "loadWorld server/tasks", "actorOf server/tasks", "canSetLeave lib/sprints", "canSetLeave lib/sprintMutations", "canNestUnder lib/tasks"]);
/** The protected files whose functions check access or clean what people write. */
const CHECKERS = /^(?:server\/(?:files|members|places|policy)|lib\/(?:richText|settingsAccess))\.ts$/;
/** Of one check, so that a file made to be slow is not. */
const MAX_LINES = 100;

const withEnd = (name: string) => (/\.tsx?$/.test(name) ? name : `${name}.ts`);
const isGuarded = (file: string, spec: string) => {
  const name = localPath(file, spec);
  return name !== undefined && (guarded(withEnd(name)) !== undefined || guarded(`${name}.tsx`) !== undefined);
};
const word = (names: Iterable<string>) => [...names].map((name) => name.replaceAll("$", "\\$")).join("|");

/** The names that check access in a file as it was: the known ones, those from the files that check it, and its own small functions around them. */
function checkNames(file: string, before: Source): RegExp {
  const names = new Set(bindings(before).filter(({ spec }) => CHECKERS.test(withEnd(localPath(file, spec) ?? ""))).map(({ name }) => name).filter((name) => /^[\w$]+$/.test(name)));
  const pattern = () => new RegExp(`(?<![\\w$])(?:${[CALLS, word(names)].filter(Boolean).join("|")})\\s*\\(|${WORDS}`);
  for (let size = -1; size !== names.size; ) {
    size = names.size;
    const check = pattern();
    before.code.forEach((line, at) => {
      const name = /^\s*(?:export )?(?:(?:async )?function|const) ([\w$]+)/.exec(line)?.[1];
      if (!name || names.has(name)) return;
      const indent = /^\s*/.exec(line)![0];
      let end = at + 1;
      while (end < before.code.length && end - at < SMALL && (!before.code[end]!.trim() || before.code[end]!.startsWith(`${indent} `))) end++;
      const isFunction = /function |=>|= new Set\(/.test(line);
      if (isFunction && end - at < SMALL && before.code.slice(at, end).some((inside) => check.test(inside))) names.add(name);
    });
  }
  return new RegExp(`${pattern().source}|(?<![\\w$.])(?:${word(names) || "(?!)"})\\.has\\(`);
}
/** Lines of a function that is little more than a check. */
const SMALL = 20;

/**
 * The lines that check access, as they are indented, each with the rest of
 * its condition, up to its last closing bracket, and with what stands around it.
 */
function checks(source: Source, check: RegExp): string[] {
  const all = source.code;
  return all.flatMap((line, at) => {
    const kind = KIND.test(line);
    if (!kind && !check.test(line)) return [];
    let start = at;
    for (let above = at - 1; above >= Math.max(0, at - MAX_LINES); above--) {
      const text = all[above]!;
      if (!text.trim()) continue;
      // An unfinished condition, or an `if (...)`, `else` or `=>` without a brace.
      if (!/(?:[(!?=]|&&|\|\||=>|\belse)\s*$/.test(text) && !(/\)\s*$/.test(text) && !/^\s*[.?:&|)]/.test(all[start]!))) break;
      start = above;
    }
    let end = start;
    for (let open = 0; end < Math.min(all.length, at + MAX_LINES); end++) {
      open += all[end]!.split("(").length - all[end]!.split(")").length;
      if (end >= at && open <= 0 && !/^\s*(?:&&|\|\||\?|:)/.test(all[end + 1] ?? "")) break;
    }
    const tool = kind ? all.slice(Math.max(0, at - 10), at).findLast((above) => /\bname:/.test(above)) : "";
    return [[source.around[start], tool, ...all.slice(start, end + 1)].join("\n")];
  });
}

/** Whether a check may be another function than before, under the same name. */
function replaced(file: string, before: Source, after: Source): boolean {
  const key = ({ name, from, spec }: { name: string; from: string; spec: string }) => `${name} ${from} ${localPath(file, spec) ?? spec}`;
  const was = bindings(before);
  const is = bindings(after);
  const known = new Set(is.map(key));
  const text = after.code.join("\n");
  const used = (name: string) => new RegExp(`(?<![\\w$])${name.replaceAll("$", "\\$")}(?![\\w$])`).test(text);
  const access = was.filter(({ name, from, spec }) => ACCESS_NAME.test(name) || ACCESS_NAME.test(from) || isGuarded(file, spec));
  if (access.some((it) => !known.has(key(it)) && used(it.name))) return true;
  const old = new Set(was.map(key));
  const home = (spec: string) => (localPath(file, spec) ?? "").replace(/\.ts$/, "");
  if (is.some((it) => !old.has(key(it)) && (ACCESS_NAME.test(it.name) || ACCESS_NAME.test(it.from)) && !(it.name === it.from && (isGuarded(file, it.spec) || HOMES.has(`${it.name} ${home(it.spec)}`))))) return true;
  // The name of a check anywhere but in its call: given to something else, or handed on.
  const names = word(new Set(access.map(({ name }) => name).filter((name) => /^[a-z][\w$]*$/.test(name))));
  if (!names) return false;
  const other = new RegExp(`(?<![\\w$.])(?:${names})(?![\\w$]|\\s*\\()|\\bfunction\\*?\\s+(?:${names})\\b`);
  const rest = (source: Source) => source.code.join("\n").replace(/(?<![\w$.])import\s[^"';()]{1,3000}?from\s*(["'])[^"'\n]+\1/g, "").split("\n").map((line) => line.trim()).filter((line) => other.test(line));
  return more(rest(before), rest(after));
}

const NEW_IN_CODE: [RegExp, string][] = [
  [/["']use server["']/, '"use server"'],
  [/\bprocess\??\.env\b|\bprocess\s*(?:\?\.)?\[|=\s*(?:globalThis\.)?process\b(?![.?])/, "process.env"],
  [/\b(?:innerHTML|outerHTML|insertAdjacentHTML|setHTMLUnsafe|srcDoc)\b/, "raw HTML"],
  [/\bdangerouslySetInnerHTML\b/, "dangerouslySetInnerHTML"],
  [/<script\b|\bnext\/script\b/, "script on the page"],
  [/\beval\b|\bFunction\s*\(/, "code made from text"],
  [/\b(?:child_process|worker_threads|getBuiltinModule)\b/, "way to start a program"],
  [/\bsql\.raw\b|\b(?:alter|create|drop|truncate)\s+(?:column|database|index|role|schema|table|type)\b/i, "raw SQL or change of a table"],
];
/** In server/ and app/: the tables that sign-in, access, tokens and the AI workflow are kept in. */
const TABLES = /\b(?:creatorAllowlist|apiTokens|placeAccess|pushSubscriptions|memberships|oauth[A-Z]\w*|aiRun\w*|projectWorkflows|workflowStages|auditLog)\b|\bschema\.(?:user|session|account|verification|jwks)\b|\.(?:insert|update|delete)\(\s*schema\.workspaces\b/;
/** The tables under another name, which TABLES wouldn't see. */
const SCHEMA = /(?<!\bas )\bschema\b(?!\.\w|\??:)|\bschema\.(?=\W|$)/;
const RAW = /\bexecute\b|\.raw\b|\bStringChunk\b|\bgetPool\b|\$client\b|["'](?:pg|postgres)["']/;
/** In SQL, single-spaced: a statement that writes, or one of the tables above. */
const SQL_WRITES = /\b(?:insert into|delete from|merge into|update \S+(?: \w+)? set|truncate|grant|revoke|copy)\b/i;
const SQL_NAMES = /\b(?:from|join|into|update|only|table|using) (?:"?public"?\.)?"?(?:session|account|verification|jwks|oauth_\w+|creator_allowlist|memberships|workspaces|place_access|api_tokens|push_subscriptions|audit_log|ai_\w+|project_workflows|workflow_stages|user)\b/i;
const DELETE = /\.delete\s*\(|\bdelete\b\s*["'\]},:]/;

/** Every line with a delete, with the rest of its statement. */
const deletes = ({ code }: Source) =>
  code.flatMap((line, at) => {
    if (!DELETE.test(line)) return [];
    let end = at;
    for (let open = 0; end < Math.min(code.length, at + MAX_LINES); end++) {
      open += code[end]!.split("(").length - code[end]!.split(")").length;
      if (open <= 0 && !/^\s*\./.test(code[end + 1] ?? "")) break;
    }
    return [code.slice(at, end + 1).map((part) => part.trim()).join("\n")];
  });

/** Tailwind runs a stylesheet's plugins when it builds. */
const CSS_LOADS = /@(?:import|plugin|config|source|reference)|\/\/|\\|\burl\((?!["']?(?:\/|data:))/i;

/** JSX isn't read closely: there the lines count as they are. */
const readTsx = (source: string): Source => ({ ...readSource(""), code: code(source).split("\n"), templates: [], around: [] });

function access(file: string, before: string, after: string): string[] {
  const reasons: string[] = [];
  const [was, is] = [before, after].map(file.endsWith(".tsx") ? readTsx : readSource) as [Source, Source];
  if (is.open) return ["code that can't be followed"];
  const check = checkNames(file, was);
  if (!kept(checks(was, check), checks(is, check)) || replaced(file, was, is)) reasons.push("an access check is changed, moved or removed");
  if (file.startsWith("lib/")) return reasons;
  const each = (pattern: RegExp) => [(line: string) => line, plain].some((as) => more(was.code.map((line) => as(line).trim()).filter((line) => pattern.test(line)), is.code.map((line) => as(line).trim()).filter((line) => pattern.test(line))));
  const named = (source: Source) => bindings(source).filter(({ from, spec }) => from !== "*" && /^db\/schema(?:\.ts)?$/.test(localPath(file, spec) ?? "")).map(({ from }) => from);
  const sql = (source: Source, pattern: RegExp) => source.templates.filter((text) => pattern.test(plain(text)));
  if (each(TABLES) || each(SCHEMA) || more(named(was), named(is)) || more(sql(was, SQL_NAMES), sql(is, SQL_NAMES))) reasons.push("new use of a table for sign-in, access, tokens or the AI workflow");
  if (!kept(lines(was.code.join("\n"), TABLES), lines(is.code.join("\n"), TABLES))) reasons.push("a line about a table for sign-in, access, tokens or the AI workflow is changed or removed");
  if (each(RAW) || more(sql(was, SQL_WRITES), sql(is, SQL_WRITES))) reasons.push("new raw SQL");
  if (more(deletes(was), deletes(is))) reasons.push("new or changed code that deletes for good");
  return reasons;
}

/** Characters of a text file. The largest here has 164,000. */
const MAX_LENGTH = 250_000;
/** Comments that begin and never end take the longest to read. */
const unclosed = (source: string) => source.split("/*").length - source.split("*/").length > 20;

function content(file: string, before: string, after: string): string[] {
  if (after.length > MAX_LENGTH || before.length > MAX_LENGTH || unclosed(after)) return ["too large or too odd to check"];
  const reasons: string[] = [];
  if (UNUSUAL_LINE_END.test(after)) reasons.push("an unusual line end");
  if (file.startsWith("tests/")) {
    if (tests(after) < tests(before)) reasons.push("fewer tests than before");
    const start = (source: string) => (DB_TEST.test(file) ? lines(source, DB_START_LINE) : []);
    if (more(skips(file, before), skips(file, after)) || !kept(start(before), start(after))) reasons.push("a test is skipped or singled out");
  }
  if (file.endsWith(".css")) {
    if (more(lines(before, CSS_LOADS), lines(after, CSS_LOADS))) reasons.push("a stylesheet loads something new, or has a new escape");
    return reasons;
  }
  if (/^(?:server|app|lib)\//.test(file)) reasons.push(...access(file, before, after));
  const rule = IMPORTS.find(([place]) => place.test(file));
  if (rule) {
    for (const [pattern, what] of NEW_IN_CODE) {
      if ([(source: string) => source, plain].some((as) => more(lines(as(before), pattern), lines(as(after), pattern)))) reasons.push(`new ${what}`);
    }
    if (more(lines(before, UNDECODABLE), lines(after, UNDECODABLE))) reasons.push("new escape that can't be decoded");
    const directives = (source: string) => source.match(ESCAPED_DIRECTIVE)?.map((found) => found.trim()) ?? [];
    if (more(directives(before), directives(after))) reasons.push("new escape in a directive");
    const attributes = (source: string) => source.match(ATTRIBUTES) ?? [];
    if (more(attributes(before), attributes(after))) reasons.push("new import attributes");
    const outside = (source: string) => imports(source).filter((i) => i.spec === undefined || !allowed(file, i.spec, rule[1])).map((i) => i.spec ?? i.line);
    if (more(outside(before), outside(after))) reasons.push(rule[2]);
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

// A database change goes through only as drizzle-kit writes it: one new
// migration in which every statement is one of these.
const DB = /^db\/(?:schema\.ts|migrations\/\d{4}_\w+\.sql|migrations\/meta\/(?:_journal|\d{4}_snapshot)\.json)$/;
const ID = String.raw`"[a-z_][a-z0-9_]*"`;
const COLUMNS = String.raw`\(${ID}(?:, ?${ID})*\)`;
const TYPE = String.raw`(?:text|integer|bigint|smallint|boolean|jsonb|date|real|double precision|uuid|timestamp(?: with time zone)?|(?:numeric|varchar)(?:\(\d+(?:, ?\d+)?\))?|(?:"public"\.)?${ID})(?:\[\])?`;
const CONSTANT = String.raw`(?:'(?:[^'\\\n]|'')*'(?:::[a-z]+(?:\[\])?)?|-?\d+(?:\.\d+)?|true|false)`;
const SEQUENCE = String.raw`GENERATED ALWAYS AS IDENTITY \(sequence name ${ID} INCREMENT BY 1 MINVALUE 1 MAXVALUE \d+ START WITH 1 CACHE 1\)`;
const sqlOf = (pattern: string) => new RegExp(`^${pattern};?$`);
const TABLE = sqlOf(String.raw`CREATE TABLE "(\w+)" \(\n([\s\S]+)\n\)`);
const PART = new RegExp(String.raw`^\t(?:${ID} ${TYPE}(?: PRIMARY KEY)?(?: DEFAULT (?:${CONSTANT}|now\(\)))?(?: NOT NULL)?(?: ${SEQUENCE})?|CONSTRAINT ${ID} (?:PRIMARY KEY|UNIQUE)${COLUMNS})$`);
// NOT NULL needs a default: the rows that are there must fit, and the previous version must still be able to add some.
const COLUMN = sqlOf(String.raw`ALTER TABLE "(\w+)" ADD COLUMN ${ID} ${TYPE}(?: DEFAULT ${CONSTANT}(?: NOT NULL)?)?`);
const SORTED = String.raw`${ID}(?: (?:ASC|DESC))?(?: NULLS (?:FIRST|LAST))?`;
const INDEX = sqlOf(String.raw`CREATE (UNIQUE )?INDEX ${ID} ON "(\w+)" USING btree \(${SORTED}(?:,${SORTED})*\)`);
const FOREIGN = sqlOf(String.raw`ALTER TABLE "(\w+)" ADD CONSTRAINT ${ID} FOREIGN KEY ${COLUMNS} REFERENCES "public"\."(\w+)"${COLUMNS} ON DELETE (?:cascade|set null|no action|restrict) ON UPDATE no action`);
/** Sign-in, access, tokens and the AI workflow. */
export const PROTECTED_TABLE = /^(?:user|session|account|verification|jwks|oauth_\w+|creator_allowlist|memberships|workspaces|place_access|api_tokens|push_subscriptions|audit_log|ai_\w+|project_workflows|workflow_stages)$/;
/** What almost every table points at. */
const OWNERS = /^(?:user|workspaces)$/;

/** Why a migration does more than add, or nothing. */
function sqlReason(source: string): string | undefined {
  const made = new Set<string>();
  // As drizzle's migrator splits it.
  for (const statement of source.split("--> statement-breakpoint").map((part) => part.trim())) {
    const table = TABLE.exec(statement);
    const index = INDEX.exec(statement);
    const foreign = FOREIGN.exec(statement);
    const name = table?.[1] ?? COLUMN.exec(statement)?.[1] ?? index?.[2] ?? foreign?.[1];
    const understood = table ? table[2]!.split(",\n").every((part) => PART.test(part)) : index?.[1] || foreign ? made.has(name!) : name !== undefined;
    if (!understood) return "a migration that does more than add a table, a column or an index";
    if (PROTECTED_TABLE.test(name!) || (foreign && PROTECTED_TABLE.test(foreign[2]!) && !OWNERS.test(foreign[2]!))) return "a migration of a table for sign-in, access, tokens or the AI workflow";
    if (table) made.add(name!);
  }
  return undefined;
}

type Journal = { entries: { idx: number; when: number; tag: string; breakpoints: boolean }[] };
/** Whether the journal only gets this migration. The migrator skips one whose time isn't after the last one that ran. */
function isNext(before: string, after: string, tag: string): boolean {
  try {
    const old = JSON.parse(before) as Journal;
    const now = JSON.parse(after) as Journal;
    const added = now.entries.at(-1)!;
    const last = old.entries.at(-1)!;
    return (
      JSON.stringify({ ...now, entries: now.entries.slice(0, -1) }) === JSON.stringify(old) &&
      added.tag === tag && added.idx === last.idx + 1 && Number(tag.slice(0, 4)) === added.idx && added.breakpoints === true &&
      Number.isSafeInteger(added.when) && added.when > last.when && added.when < Date.now() + 86_400_000
    );
  } catch {
    return false;
  }
}

type Entry = { status: string; oldSha: string; newSha: string; file: string };
/** Why the change of the database needs a person, or nothing. */
function databaseReason(entries: Entry[], read: (sha: string) => Buffer | undefined): string | undefined {
  // All are read before anything is said: the first pass of the caller asks which blobs are needed.
  const files = new Map(entries.map(({ status, oldSha, newSha, file }) => [file, { status, before: text(oldSha, read), after: text(newSha, read) }]));
  const sql = [...files.keys()].filter((file) => file.endsWith(".sql"));
  const tag = sql[0]?.slice("db/migrations/".length, -".sql".length) ?? "";
  const expected = new Map([[`db/migrations/${tag}.sql`, "A"], [`db/migrations/meta/${tag.slice(0, 4)}_snapshot.json`, "A"], ["db/migrations/meta/_journal.json", "M"]]);
  if (sql.length !== 1 || [...expected].some(([file, status]) => files.get(file)?.status !== status) || [...files].some(([file, { status }]) => !expected.has(file) && !(file === "db/schema.ts" && status === "M"))) {
    return "a change of the database without exactly one new migration";
  }
  const read_ = (file: string) => {
    const { before, after } = files.get(file)!;
    return "text" in before && "text" in after ? { before: before.text, after: after.text } : undefined;
  };
  const [migration, snapshot, journal] = [...expected.keys()].map(read_);
  if (!migration || !snapshot || !journal) return UNREADABLE;
  if (!isNext(journal.before, journal.after, tag)) return "a migration that isn't simply the next one in the journal";
  if (files.has("db/schema.ts")) {
    const schema = read_("db/schema.ts");
    if (!schema) return UNREADABLE;
    if (!kept(schema.before.split("\n"), schema.after.split("\n"))) return "the schema doesn't only get new lines";
  }
  return sqlReason(migration.after);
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
  const database = entries.map(([, , , oldSha, newSha, status, file]) => ({ oldSha, newSha, status, file }) as Entry).filter(({ file }) => DB.test(file));
  const why = database.length ? databaseReason(database, read) : undefined;
  for (const entry of entries) {
    const [, from, to, oldSha, newSha, status, file] = entry as unknown as [string, string, string, string, string, string, string];
    const risk = (reason: string) => risks.push({ file, reason });
    const stop = DB.test(file) ? why : isOrdinary(file) ? undefined : (guarded(file) ?? "not on the list of ordinary files");
    // Zeros stand for the side that isn't there, and only for it.
    if (zero(oldSha) !== (status === "A") || zero(newSha) !== (status === "D")) risk(UNREADABLE);
    else if (stop) risk(stop);
    else if ((status !== "A" && from !== "100644") || (status !== "D" && to !== "100644")) risk("a symlink, a submodule or a changed file mode");
    else if (status === "D" && file.startsWith("tests/")) risk("a test is removed or renamed");
    else if (/\.(?:tsx?|md|css)$/.test(file)) {
      const before = text(oldSha, read);
      const after = text(newSha, read);
      if ("reason" in after) risk(after.reason);
      else if ("reason" in before) risk(before.reason);
      else content(file, before.text, after.text).forEach(risk);
    }
  }
  // So that whoever approves the rest knows.
  if (risks.length && database.length && !why) risks.push({ file: database.find(({ file }) => file.endsWith(".sql"))!.file, reason: "it only adds to the database, but that stays, also if the change is taken back" });
  return risks;
}
