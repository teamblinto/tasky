import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGate, guard, type GuardContext } from "../src/guard.ts";

const SESSION = "0b8f0c0e-7d3a-4c55-9a51-2f6f5b1f0a11";
const OTHER_SESSION = "1b8f0c0e-7d3a-4c55-9a51-2f6f5b1f0a22";

let root: string;
let dir: string;
let other: string;
let project: string;
let ctx: GuardContext;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tasky-guard-")));
  dir = path.join(root, "me");
  other = path.join(root, "other");
  project = path.join(root, "home/.claude/projects/-me");
  mkdirSync(path.join(dir, "inputs"), { recursive: true });
  mkdirSync(path.join(dir, "sub"));
  mkdirSync(other);
  mkdirSync(path.join(root, "me-evil"));
  writeFileSync(path.join(dir, "note.txt"), "mine");
  writeFileSync(path.join(other, "secret.txt"), "theirs");
  writeFileSync(path.join(root, "me-evil/secret.txt"), "theirs");
  symlinkSync("../other", path.join(dir, "link"));
  symlinkSync("../other/secret.txt", path.join(dir, "filelink"));
  symlinkSync("../other/nowhere.txt", path.join(dir, "dangle"));
  symlinkSync("../other/nowhere", path.join(dir, "dangledir"));
  symlinkSync("loop", path.join(dir, "loop"));
  symlinkSync("note.txt", path.join(dir, "inlink"));
  for (const s of [SESSION, OTHER_SESSION]) {
    mkdirSync(path.join(project, s, "tool-results"), { recursive: true });
    writeFileSync(path.join(project, s, "tool-results/web.txt"), "saved");
    writeFileSync(path.join(project, `${s}.jsonl`), "transcript");
  }
  writeFileSync(path.join(root, "home/.claude/.credentials.json"), "stand-in");
  ctx = { dir, tools: new Set(["Read", "Write", "Edit", "Glob", "Grep", "WebFetch", "WebSearch", "mcp__tasky__save_output"]), domains: ["example.com"] };
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const input = (tool_name: string, tool_input: unknown, more: object = {}) =>
  ({ hook_event_name: "PreToolUse", session_id: SESSION, transcript_path: path.join(project, `${SESSION}.jsonl`), cwd: dir, tool_use_id: "t", tool_name, tool_input, ...more }) as PreToolUseHookInput;
const decide = (tool: string, args: unknown, c: GuardContext = ctx, more: object = {}) => {
  const out = guard(input(tool, args, more), c) as { hookSpecificOutput?: { hookEventName: string; permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: Record<string, unknown> } };
  const o = out.hookSpecificOutput;
  if (o) expect(o.hookEventName).toBe("PreToolUse");
  if (o?.permissionDecision) {
    expect(o.permissionDecision).toBe("deny");
    expect(o.permissionDecisionReason).toBeTruthy();
    return "refused";
  }
  return o?.updatedInput ?? "passed";
};

describe("tools", () => {
  it.each(["Bash", "Task", "Agent", "NotebookEdit", "ToolSearch", "read", "Read ", "", "mcp__tasky__other", "mcp__tasky__", "mcp__tasky__*", "mcp__other__save_output", "__proto__", "constructor"])("refuses %j", (tool) => {
    expect(decide(tool, {})).toBe("refused");
  });
  it("lets StructuredOutput and the listed MCP tool through", () => {
    expect(decide("StructuredOutput", { outcome: "completed", summary: "../x", files: ["/etc"] })).toBe("passed");
    expect(decide("mcp__tasky__save_output", { path: "outputs/a.md" })).toBe("passed");
  });
  it("refuses a listed tool whose inputs it does not know", () => {
    expect(decide("LSP", { filePath: "/etc/passwd" }, { ...ctx, tools: new Set(["LSP"]) })).toBe("refused");
  });
  it.each([null, undefined, "x", 3, []])("refuses the input %j", (args) => expect(decide("Read", args)).toBe("refused"));
  it("refuses unknown inputs unless they can't hold a path", () => {
    for (const v of ["/etc", "x", ["/etc"], { a: 1 }, null]) expect(decide("Grep", { pattern: "x", paths: v })).toBe("refused");
    expect(decide("Grep", { pattern: "x", File_Path: "note.txt" })).toBe("refused");
    expect(decide("Read", JSON.parse('{"file_path":"note.txt","__proto__":"/etc"}'))).toBe("refused");
    expect(decide("Read", { file_path: "note.txt", fresh: true, depth: 2 })).toBe("passed");
  });
  it("takes a number or a yes/no as text too, and says so when it is neither", () => {
    expect(decide("Grep", { pattern: "x", "-A": "3", "-n": "true", head_limit: 5, context: 2 })).toBe("passed");
    expect(decide("Read", { file_path: "note.txt", offset: "10", limit: 5 })).toBe("passed");
    for (const v of ["/etc", "3 /etc", "-3x", "", ["3"], null, { a: 1 }]) expect(decide("Grep", { pattern: "x", "-A": v })).toBe("refused");
    expect(JSON.stringify(guard(input("Grep", { pattern: "x", "-A": "/etc" }), ctx))).toContain("must be a number, true or false");
  });
  it("refuses a path in an input that belongs to another tool", () => {
    expect(decide("Read", { file_path: "note.txt", path: "/etc" })).toBe("refused");
  });
  it("refuses when it fails itself", () => {
    expect(decide("Read", { file_path: "note.txt" }, { ...ctx, dir: path.join(root, "gone") })).toBe("refused");
    expect(guard(null as never, ctx)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    const broken = { get dir(): string { throw new Error("boom"); }, tools: ctx.tools, domains: ctx.domains };
    expect(decide("Read", { file_path: "note.txt" }, broken)).toBe("refused");
  });
  it("never repeats the input in its reason", () => {
    expect(JSON.stringify(guard(input("Read", { file_path: `${other}/secret.txt` }), ctx))).not.toContain("secret");
  });
});

describe("paths", () => {
  const outside = (): unknown[] => [
    "../other/secret.txt", "sub/../../other/secret.txt", "..", `${other}/secret.txt`, other, `${dir}-evil/secret.txt`, "../me-evil/secret.txt", "/", "/etc/passwd", `/${other}/secret.txt`,
    "link/secret.txt", `${dir}/link/secret.txt`, "link", "link/new.txt", "link/new/deeper.txt", "filelink", "dangle", "dangledir/new.txt", "loop", "loop/x",
    "link/../note.txt", "sub/../note.txt",
    "~", "~/x", "~root/x", ` ${other}`, `${other} `, `\t${other}`, `\n${other}`, `\u00a0${other}`, `\ufeff${other}`, " note.txt",
    "note.txt\0", "note\n.txt", "\ud800.txt", "a".repeat(5000), "a/".repeat(3000),
    `/proc/self/root${other}/secret.txt`, "/proc/self/cwd/note.txt", "/proc/self/environ", "/dev/stdin", `/proc/${process.pid}/cwd`,
    null, 3, true, ["note.txt"], { toString: () => "note.txt" },
  ];
  it("refuses everything outside, through links too, for each tool that takes a path", () => {
    for (const p of outside()) {
      const say = JSON.stringify(p)?.slice(0, 80);
      expect(decide("Read", { file_path: p }), `Read ${say}`).toBe("refused");
      expect(decide("Write", { file_path: p, content: "x" }), `Write ${say}`).toBe("refused");
      expect(decide("Edit", { file_path: p, old_string: "a", new_string: "b" }), `Edit ${say}`).toBe("refused");
      expect(decide("Grep", { pattern: "x", path: p }), `Grep ${say}`).toBe("refused");
      expect(decide("Glob", { pattern: "*", path: p }), `Glob ${say}`).toBe("refused");
    }
  });
  it("lets everything inside through", () => {
    for (const p of ["note.txt", `${dir}/note.txt`, "./note.txt", "new.txt", "sub/new/deeper/a.txt", "outputs/a..b.txt", "inlink", "inputs/Prüfung (1) – ভূমিকা.pdf", "a~b", ".", dir]) {
      expect(decide("Read", { file_path: p }), p).toBe("passed");
      expect(decide("Write", { file_path: p, content: "../x /etc ~" }), p).toBe("passed");
      expect(decide("Grep", { pattern: "x", path: p }), p).toBe("passed");
    }
    expect(decide("Edit", { file_path: "note.txt", old_string: "/etc", new_string: "~/x", replace_all: true })).toBe("passed");
    expect(decide("Read", { file_path: "note.txt", offset: 1, limit: 5, pages: "1-2", allow_large: true })).toBe("passed");
  });
  it("works when the task folder is given through a link", () => {
    symlinkSync("me", path.join(root, "alias"));
    const c = { ...ctx, dir: path.join(root, "alias") };
    for (const p of ["note.txt", `${root}/alias/new.txt`, `${dir}/note.txt`]) expect(decide("Read", { file_path: p }, c), p).toBe("passed");
    for (const p of ["filelink", `${root}/alias/link/secret.txt`, `${other}/secret.txt`]) expect(decide("Read", { file_path: p }, c), p).toBe("refused");
  });
  it("sees a link made after an earlier call", () => {
    expect(decide("Write", { file_path: "later/a.txt", content: "" })).toBe("passed");
    symlinkSync("../other", path.join(dir, "later"));
    expect(decide("Write", { file_path: "later/a.txt", content: "" })).toBe("refused");
  });
  it("checks the composed form of a name too: a tool may open that one", () => {
    symlinkSync("../other/secret.txt", path.join(dir, "caf\u00e9"));
    expect(decide("Read", { file_path: "cafe\u0301" })).toBe("refused");
    expect(decide("Read", { file_path: "the\u0301.txt" })).toBe("passed");
  });
  it("does not take look-alikes of dots, slashes and letters for the real ones, or let them out", () => {
    // To Linux these are ordinary names, so they stay inside.
    for (const p of ["\u2024\u2024/other", "\uff0e\uff0e\uff0fother", "..\u2215other", "NOTE.TXT"]) expect(decide("Read", { file_path: p }), p).toBe("passed");
  });
  it("refuses a file with a second name, which may be outside", () => {
    linkSync(path.join(other, "secret.txt"), path.join(dir, "hard"));
    expect(decide("Read", { file_path: "hard" })).toBe("refused");
    expect(decide("Edit", { file_path: "hard", old_string: "a", new_string: "b" })).toBe("refused");
  });
});

describe("patterns", () => {
  it("refuses a pattern that can lead outside", () => {
    const bad: unknown[] = [
      "../other/*", "*/../../other/*", `${dir}/*/../../other/*`, `${dir}/{..,x}/other/*`, "{..,x}/other/*", `{${other},x}/*`, `{x,${other}}/*`, "{x, ~}/*", "{x,~/a}", "~/*",
      `${other}/*`, ` ${other}/*`, "/*", "/etc/*", `${dir}*/secret.txt`, `${dir}/../other/*`, "link/*", "link/**/x", `${dir}/link/*`, "dangledir/*",
      "{.,x}./other/*", ".{.,x}/other/*", ".{,x}./other/*", "{x/.,y}./other/*", "{{.,a}.,b}/other/*", "{.}./other/*", "{,x}/etc/*", "{/,x}etc/*",
      "\\.\\./other/*", "[.][.]/other/*", "[/]etc/*", "@(..|x)/*", "@(.|x)./other/*", "!(x)/*", "x /etc/*", "x,/etc/*", "!/etc/*",
      "{a,b}".repeat(12), "{".repeat(50), "a{b", "*\0", "*\n", "*".repeat(5000), null, 3, ["*"],
    ];
    for (const p of bad) {
      const say = JSON.stringify(p)?.slice(0, 80);
      expect(decide("Glob", { pattern: p }), `Glob ${say}`).toBe("refused");
      expect(decide("Grep", { pattern: "x", glob: p }), `Grep ${say}`).toBe("refused");
    }
  });
  it("resolves a relative pattern from the folder that is searched", () => {
    mkdirSync(path.join(dir, "sub/deep"));
    symlinkSync("../../other", path.join(dir, "sub/out"));
    expect(decide("Glob", { pattern: "out/*", path: "sub" })).toBe("refused");
    expect(decide("Glob", { pattern: "deep/*", path: "sub" })).toBe("passed");
  });
  it("lets ordinary patterns through", () => {
    for (const p of ["**/*", "*.ts", "**/*.{ts,tsx}", "{inputs,outputs}/**/*.md", `${dir}/**/*`, `${dir}/sub/*.txt`, "report ?.md", "[a-z]*.txt", ".env*", "{.env,.git}*", "*.txt, *.md", "!*.log"]) {
      expect(decide("Glob", { pattern: p }), p).toBe("passed");
      expect(decide("Grep", { pattern: "x", glob: p }), p).toBe("passed");
    }
  });
  it("is quick on patterns made to be slow", () => {
    const started = Date.now();
    const slow = ["[.".repeat(2048), "[".repeat(4096), "{".repeat(4096), "a,".repeat(2047) + "a", Array.from({ length: 1000 }, (_, i) => `${i}/*`).join(","), `{${Array.from({ length: 190 }, (_, i) => i).join(",")}}/a${" b".repeat(1500)}`, "a/".repeat(2047) + "*"];
    for (const p of slow) decide("Glob", { pattern: p });
    expect(Date.now() - started).toBeLessThan(2000);
    // Too many folders to look at.
    expect(decide("Glob", { pattern: slow[4] })).toBe("refused");
  });
  it("does little work for any pattern, also for ten at once: all runs share this process", () => {
    // Many folders to start in, each of them deep.
    const deep = (n: number, steps: number) => `{${Array.from({ length: n }, (_, i) => i.toString(36)).join(",")}}/${"a/".repeat(steps)}*`;
    const ten = (args: object) => {
      const started = Date.now();
      const said = Array.from({ length: 10 }, () => decide("Glob", args));
      // Without limits ten took a minute. Far above what it takes now, for a slow machine.
      expect(Date.now() - started).toBeLessThan(5000);
      return new Set(said);
    };
    expect(ten({ pattern: deep(199, 1650) })).toEqual(new Set(["refused"]));
    expect(ten({ pattern: deep(199, 5) })).toEqual(new Set(["refused"]));
    expect(ten({ pattern: deep(2, 100) })).toEqual(new Set(["refused"]));
    expect(ten({ pattern: "*", path: "a/".repeat(100) })).toEqual(new Set(["refused"]));
    expect(ten({ pattern: "*".repeat(1001) })).toEqual(new Set(["refused"]));
    // The most that is let through.
    expect(ten({ pattern: deep(50, 60), path: "e\u0301/".repeat(60) })).toEqual(new Set(["passed"]));
    expect(decide("Read", { file_path: "a/".repeat(100) + "b" })).toBe("refused");
  });
  it("leaves Grep's pattern alone: it is a regular expression", () => {
    for (const p of ["/api/", "\\.\\./", " ..~ ", "/etc/passwd", "^~"]) expect(decide("Grep", { pattern: p, path: "note.txt", output_mode: "content", "-n": true, type: "js" }), p).toBe("passed");
  });
});

describe("Claude Code's own saved results", () => {
  const saved = (s = SESSION, file = "web.txt") => path.join(project, s, "tool-results", file);
  it("lets Read have those of this session, and only Read", () => {
    expect(decide("Read", { file_path: saved(), offset: 2 })).toBe("passed");
    expect(decide("Write", { file_path: saved(), content: "" })).toBe("refused");
    expect(decide("Edit", { file_path: saved(), old_string: "a", new_string: "b" })).toBe("refused");
    expect(decide("Grep", { pattern: "x", path: saved() })).toBe("refused");
    expect(decide("Glob", { pattern: "*", path: path.dirname(saved()) })).toBe("refused");
  });
  it("refuses other sessions, the transcript, the login file, the folder and what isn't there", () => {
    const claude = path.join(root, "home/.claude");
    for (const p of [saved(OTHER_SESSION), path.join(project, `${SESSION}.jsonl`), path.join(claude, ".credentials.json"), path.dirname(saved()), saved(SESSION, "none.txt"), path.join(project, SESSION, "x.txt"), `${path.dirname(saved())}/../../${OTHER_SESSION}/tool-results/web.txt`, ` ${saved()}`]) {
      expect(decide("Read", { file_path: p }), p).toBe("refused");
    }
  });
  it("refuses links and second names there", () => {
    symlinkSync("../../../../.credentials.json", saved(SESSION, "link.txt"));
    linkSync(path.join(root, "home/.claude/.credentials.json"), saved(SESSION, "hard.txt"));
    symlinkSync(`../../${OTHER_SESSION}/tool-results`, saved(SESSION, "dir"));
    for (const f of ["link.txt", "hard.txt", "dir/web.txt"]) expect(decide("Read", { file_path: saved(SESSION, f) }), f).toBe("refused");
  });
  it("refuses a results folder that is itself a link", () => {
    rmSync(path.dirname(saved()), { recursive: true });
    symlinkSync(`../${OTHER_SESSION}/tool-results`, path.dirname(saved()));
    expect(decide("Read", { file_path: saved() })).toBe("refused");
  });
  it.each([
    { session_id: OTHER_SESSION },
    { session_id: ".." },
    { session_id: "" },
    { session_id: undefined },
    { transcript_path: undefined },
    { transcript_path: `${SESSION}.jsonl` },
  ])("refuses when the hook's session doesn't fit: %j", (more) => expect(decide("Read", { file_path: saved() }, ctx, more)).toBe("refused"));
});

describe("WebFetch", () => {
  const fetches = (url: unknown, domains: GuardContext["domains"] = ["example.com"]) => decide("WebFetch", { url, prompt: "read /etc ../" }, { ...ctx, domains });
  const never: unknown[] = [
    "http://localhost/", "http://LOCALHOST./", "http://a.localhost/", "http://127.0.0.1/", "http://127.0.0.1./", "http://127.1/", "http://2130706433/", "http://0x7f000001/", "http://0x7f.1/", "http://0177.0.0.1/", "http://169.254.169.254/latest", "http://8.8.8.8/",
    "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://\uff11\uff12\uff17.0.0.1/", "http://127\u30020\u30020\u30021/",
    "ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "https:", "example.com", "", " https://example.com/", "https://example.com/\n", "https://example.com\\@evil.com/",
    "https://user:pass@example.com/", "https://example.com@evil.com/", "https://user@example.com/", "https://example.com:8443/", "http://example.com:443/", "https://example.com:22/", `https://example.com/${"a".repeat(5000)}`,
    null, undefined, 3, ["https://example.com/"], { href: "https://example.com/" },
  ];
  it("refuses addresses, other protocols, names and passwords, and ports, on the open web too", () => {
    for (const u of never) {
      expect(fetches(u), JSON.stringify(u)).toBe("refused");
      expect(fetches(u, "any"), `open ${JSON.stringify(u)}`).toBe("refused");
    }
    expect(decide("WebFetch", { prompt: "x" })).toBe("refused");
  });
  it("lets the allowed domains and what is below them through", () => {
    for (const u of ["https://example.com/", "http://example.com/a?b=../c", "https://a.b.example.com/", "https://EXAMPLE.com./", "https://example.com:443/", "https://\uff45xample.com/"]) expect(fetches(u), u).toBe("passed");
  });
  it("refuses every other host when restricted", () => {
    for (const u of ["https://example.com.evil.com/", "https://evilexample.com/", "https://example.org/", "https://com/", "https://ex\u0430mple.com/", "https://example.com%2eevil.com/", "https://evil.com/?example.com", "https://evil.com#example.com"]) expect(fetches(u), u).toBe("refused");
    expect(fetches("https://example.com/", [])).toBe("refused");
  });
  it("lets public names through on the open web, not names of a local network", () => {
    for (const u of ["https://example.org/", "https://example.com.evil.com/"]) expect(fetches(u, "any"), u).toBe("passed");
        const names = ["postgres", "metadata.google.internal", "printer.local", "x.home.arpa", "localhost.localdomain", "LOCALHOST.LocalDomain.", "localdomain", "a.localhost", "nas.lan", "x.home", "x.corp", "x.intranet", "x.private", "x.test", "x.invalid", "x.example", "1.0.0.127.in-addr.arpa"];
    for (const n of names) {
      expect(fetches(`http://${n}/`, "any"), n).toBe("refused");
      expect(fetches(`http://${n}/`, [n.toLowerCase().replace(/\.$/, "")]), `listed ${n}`).toBe("refused");
    }
    for (const u of ["https://notlocal.com/", "https://home.org/", "https://local.gov.uk/"]) expect(fetches(u, "any"), u).toBe("passed");
  });
});

describe("WebSearch", () => {
  it("limits a restricted search to the allowed domains, whatever Claude asked for", () => {
    expect(decide("WebSearch", { query: "heat pumps", allowed_domains: ["evil.com"], blocked_domains: ["example.com"] })).toEqual({ query: "heat pumps", allowed_domains: ["example.com"] });
  });
  it("keeps the mode, which Claude Code sends though the SDK's types don't have it", () => {
    expect(decide("WebSearch", { query: "x", mode: "extended", blocked_domains: ["a.com"] })).toEqual({ query: "x", mode: "extended", allowed_domains: ["example.com"] });
    expect(decide("WebSearch", { query: "x", mode: "standard" }, { ...ctx, domains: "any" })).toBe("passed");
  });
  it("refuses one without any allowed domain: an empty list would mean no limit", () => {
    expect(decide("WebSearch", { query: "x" }, { ...ctx, domains: [] })).toBe("refused");
  });
  it("leaves an open one as it is", () => {
    expect(decide("WebSearch", { query: "x", blocked_domains: ["a.com"] }, { ...ctx, domains: "any" })).toBe("passed");
  });
});

describe("in a repository", () => {
  let repo: string;
  let c: GuardContext;
  beforeEach(() => {
    repo = path.join(dir, "repo");
    for (const folder of ["repo/src", "outputs", "tmp"]) mkdirSync(path.join(dir, folder), { recursive: true });
    writeFileSync(path.join(repo, ".git"), "gitdir: /x\n");
    writeFileSync(path.join(repo, "a.ts"), "a");
    c = { ...ctx, repo };
  });
  const write = (file_path: string) => decide("Write", { file_path, content: "x" }, c);

  it("reads the whole task folder, and writes in repo/, outputs/ and tmp/ only", () => {
    for (const folder of ["repo", "outputs", "tmp", "inputs"]) expect(decide("Read", { file_path: `${dir}/${folder}/x` }, c)).toBe("passed");
    for (const folder of ["repo", "outputs", "tmp"]) expect(write(`${dir}/${folder}/x`)).toBe("passed");
    for (const file of ["inputs/x", "x", "repo-evil/x"]) {
      expect(write(`${dir}/${file}`)).toBe("refused");
      expect(decide("Edit", { file_path: `${dir}/${file}`, old_string: "a", new_string: "b" }, c)).toBe("refused");
    }
    symlinkSync("../inputs", path.join(repo, "in"));
    expect(write(`${repo}/in/x`)).toBe("refused");
    expect(decide("Read", { file_path: `${other}/secret.txt` }, c)).toBe("refused");
  });

  it("gives the tool the very path it checked, since Claude's own folder can have changed", () => {
    expect(decide("Read", { file_path: "a.ts", limit: 5 }, c)).toEqual({ file_path: `${repo}/a.ts`, limit: 5 });
    expect(decide("Grep", { pattern: "x" }, c)).toEqual({ pattern: "x", path: repo });
    expect(decide("Glob", { pattern: "**/*.ts", path: undefined }, c)).toEqual({ pattern: "**/*.ts", path: repo });
    expect(decide("Grep", { pattern: "x", path: "src" }, c)).toEqual({ pattern: "x", path: `${repo}/src` });
    expect(decide("Grep", { pattern: "x", path: repo }, c)).toBe("passed");
    // Not in repo/, though it would be in the task's folder.
    symlinkSync(other, path.join(repo, "link2"));
    expect(decide("Read", { file_path: "link2/secret.txt" }, c)).toBe("refused");
    expect(decide("Read", { file_path: "../note.txt" }, c)).toBe("refused");
  });

  it("refuses every path with a .git in it, also behind a link", () => {
    symlinkSync(".git", path.join(repo, "g"));
    mkdirSync(path.join(repo, "sub/.git"), { recursive: true });
    symlinkSync("sub/.git", path.join(repo, "h"));
    for (const file of [".git", "sub/.git/config", "new/.git/hooks/pre-commit", ".GIT/config", "g", "h/config"]) {
      expect([file, write(`${repo}/${file}`)]).toEqual([file, "refused"]);
      expect([file, decide("Read", { file_path: `${repo}/${file}` }, c)]).toEqual([file, "refused"]);
    }
    for (const pattern of [".git/*", "**/.git/**", "{src,.git}/x", "src/*.ts .git"]) expect([pattern, decide("Grep", { pattern: "x", path: repo, glob: pattern }, c)]).toEqual([pattern, "refused"]);
    expect(decide("Grep", { pattern: "x", path: repo, glob: "!.git" }, c)).toBe("passed");
    expect(write(`${repo}/.github/workflows/ci.yml`)).toBe("passed");
    expect(write(`${repo}/.gitignore`)).toBe("passed");
  });
});

describe("the shell", () => {
  /** What the gate started and ended, in order. */
  let log: string[];
  let end: () => Promise<void>;
  let gate: ReturnType<typeof createGate>;
  let c: GuardContext;
  beforeEach(() => {
    mkdirSync(path.join(dir, "repo"));
    log = [];
    end = async () => {};
    c = { ...ctx, repo: path.join(dir, "repo"), tools: new Set([...ctx.tools, "Bash"]) };
    gate = createGate(
      () => {
        log.push("begin");
        return async () => {
          log.push("end");
          await end();
        };
      },
      () => void log.push("stuck"),
    );
  });
  const ask = async (tool_use_id: string, tool: string, args: object) => (JSON.stringify(await gate.check(input(tool, args, { tool_use_id }), c)).includes('"deny"') ? "refused" : "passed");
  const bash = (id: string, more: object = {}) => ask(id, "Bash", { command: "ls", ...more });
  const read = (id: string) => ask(id, "Read", { file_path: `${dir}/repo/a.ts` });

  it("takes a command, its description and its time, and nothing else", async () => {
    expect(await bash("a", { description: "List", timeout: 5_000 })).toBe("passed");
    gate.release("a");
    for (const more of [{ dangerouslyDisableSandbox: true }, { dangerouslyDisableSandbox: false }, { run_in_background: true }, { run_in_background: false }, { timeout: "5" }, { command: 3 }, { command: undefined }, { description: {} }, { other: 1 }]) {
      expect([more, await bash("b", more)]).toEqual([more, "refused"]);
    }
    expect(gate.busy()).toBe(false);
    expect(await read("c")).toBe("passed");
  });

  it("isn't there without a gate, or where the run has none", async () => {
    expect(decide("Bash", { command: "ls" }, c)).toBe("refused");
    c = { ...c, tools: ctx.tools };
    expect(await bash("a")).toBe("refused");
    expect(log).toEqual([]);
  });

  it.each(["Read", "Bash"])("refuses a %s that was interrupted while it waited, and goes on", async (tool) => {
    let gone = () => {};
    end = () => new Promise((done) => (gone = done));
    expect(await bash("c1")).toBe("passed");
    gate.release("c1");
    const waiting = tool === "Bash" ? bash("x") : read("x");
    const other = read("y");
    gate.release("x");
    gone();
    expect([await waiting, await other]).toEqual(["refused", "passed"]);
    gate.release("y");
    expect(log).toEqual(["begin", "end"]);
    // Nothing of it is remembered either.
    expect(await read("x")).toBe("passed");
    gate.release("x");
    expect(await bash("c2")).toBe("passed");
  });

  it("never runs beside a file tool, in both orders", async () => {
    expect(await bash("c1")).toBe("passed");
    for (const [tool, args] of [["Read", { file_path: "a" }], ["Write", { file_path: "a", content: "" }], ["Edit", { file_path: "a", old_string: "a", new_string: "b" }], ["Glob", { pattern: "*" }], ["Grep", { pattern: "x" }]] as const) expect(await ask("f0", tool, args)).toBe("refused");
    expect(await bash("c2")).toBe("refused");
    expect(await ask("w", "WebFetch", { url: "https://example.com/" })).toBe("passed");
    // A refused call gives nothing back.
    for (const id of ["f0", "c2", "w"]) gate.release(id);
    expect(gate.busy()).toBe(true);
    gate.release("c1");
    expect(await read("f1")).toBe("passed");
    expect(await read("f2")).toBe("passed");
    expect(await bash("c3")).toBe("refused");
    gate.release("f1");
    expect(await bash("c4")).toBe("refused");
    gate.release("f2");
    expect(await bash("c5")).toBe("passed");
  });

  it("lets only one of two calls through that come at the same time", async () => {
    await bash("c1");
    gate.release("c1");
    expect((await Promise.all([bash("c2"), read("f1"), bash("c3")])).sort()).toEqual(["passed", "refused", "refused"]);
    expect(log).toEqual(["begin", "end", "begin"]);
  });

  it("lets no call through before everything of the last command has ended", async () => {
    let ended = () => {};
    end = () => new Promise((done) => (ended = done));
    await bash("c1");
    gate.release("c1");
    gate.release("c1");
    const next = ["f1", "f2"].map(read);
    const web = ask("w", "mcp__tasky__save_output", {});
    expect(await Promise.race([...next, web, new Promise((done) => setTimeout(done, 50, "waits"))])).toBe("waits");
    ended();
    expect(await Promise.all([...next, web])).toEqual(["passed", "passed", "passed"]);
    expect(log).toEqual(["begin", "end"]);
  });

  it("stays shut and says so when a command can't be ended or watched", async () => {
    end = async () => Promise.reject(new Error("no"));
    await bash("c1");
    gate.release("c1");
    expect([await read("f1"), await bash("c2")]).toEqual(["refused", "refused"]);
    expect(log).toContain("stuck");
    const blind = createGate(() => {
      throw new Error("no scope");
    }, () => void log.push("blind"));
    expect(JSON.stringify(await blind.check(input("Bash", { command: "ls" }), c))).toContain('"deny"');
    expect(log).toContain("blind");
    expect(blind.busy()).toBe(false);
  });
});
