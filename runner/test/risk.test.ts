import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { riskyReasons } from "../src/risk.ts";

/** A diff as git prints it with `--raw -z --no-renames --no-abbrev`, and the blobs it names. */
type Change = { path: string; before?: string | Buffer; after?: string | Buffer; modes?: [string, string]; status?: string };
function reasons(...changes: Change[]): { file: string; reason: string }[] {
  const blobs = new Map<string, Buffer>();
  const sha = (content: string | Buffer | undefined) => {
    if (content === undefined) return "0".repeat(40);
    const id = (blobs.size + 1).toString(16).padStart(40, "a");
    blobs.set(id, Buffer.from(content));
    return id;
  };
  const raw = changes.map((c) => {
    const status = c.status ?? (c.before === undefined ? "A" : c.after === undefined ? "D" : "M");
    const [from, to] = c.modes ?? [c.before === undefined ? "000000" : "100644", c.after === undefined ? "000000" : "100644"];
    return `:${from} ${to} ${sha(c.before)} ${sha(c.after)} ${status}\0${c.path}\0`;
  });
  return riskyReasons(raw.join(""), (id) => blobs.get(id));
}
const added = (file: string, after = "export const a = 1;\n") => reasons({ path: file, after });
const changed = (file: string, before: string, after: string) => reasons({ path: file, before, after });

describe("the list of ordinary files", () => {
  it.each([
    "next.config.js", "eslint.config.js", "ui/.gitignore", "ui/package.json", "ui/AGENTS.md", "ui/x.cjs", "ui/x.config.ts",
    "Dockerfile.dockerignore", "styles.css", "app/globals.css", "ui/editor/editor.css", "lib/pwa/install.tsx", "lib/pwa/install.ts",
    "unknown/x.ts", "runner/src/risk.ts", "ui/x.testonly.tsx", "ui/a.b/x.ts", "ui/.hidden/x.ts", "UI/x.ts", "ui/x.TS", "lib/Store.ts",
    "lib/dates.ts", "lib/selectors/x.config.ts", "public/sw.js", "public/.x/a.png", "docs/.claude/a.md", "docs/a/CLAUDE.md",
    "docs/AGENTS.md", "docs/a.txt", "tests/e2e/support/app-server.mjs", "tests/unit/helpers.ts", "server/a.ts", "app/page.tsx",
    "db/schema.ts", ".github/workflows/ci.yml",
  ])("%s is risky", (file) => expect(added(file)).toEqual([{ file, reason: "not on the list of ordinary files" }]));

  it.each([
    "ui/Tooltip.tsx", "ui/tasks/dialogValues.ts", "lib/live.ts", "lib/richTextEditing.ts", "lib/shortcuts.ts", "lib/sortable.ts",
    "lib/store.ts", "lib/selectors/a/b.ts", "docs/a/b.md", "public/icons/a.png", "public/a.woff2", "tests/unit/a.test.ts", "tests/e2e/a.spec.ts",
  ])("%s is ordinary", (file) => expect(added(file)).toEqual([]));

  it("a deleted ordinary file passes, a deleted or renamed test doesn't", () => {
    expect(reasons({ path: "ui/a.ts", before: "x" })).toEqual([]);
    expect(reasons({ path: "tests/unit/a.test.ts", before: "x" }, { path: "tests/unit/b.test.ts", after: "x" })).toEqual([
      { file: "tests/unit/a.test.ts", reason: "a test is removed or renamed" },
    ]);
  });
});

describe("content rules", () => {
  const one = (file: string, reason: string) => [{ file, reason }];
  const t = "tests/unit/a.test.ts";

  it("fewer tests", () => {
    const two = 'it("a", f);\ntest.each([1])("b %s", f);\n';
    expect(changed(t, two, 'it("a", f);\n')).toEqual(one(t, "fewer tests than before"));
    expect(changed(t, two, 'it("a", f);\n// test("b", f);\n')).toEqual(one(t, "fewer tests than before"));
    expect(changed(t, two, two + 'it("c", () => /x/.test("x"));\n')).toEqual([]);
    expect(changed(t, 'it("a", () => /x/.test("x"));\n', 'it("a", f);\n')).toEqual([]);
  });

  it.each(["skip", "only", "todo", "fixme", "skipIf", "runIf"])("a new .%s", (word) => {
    expect(changed(t, 'it("a", f);\n', `it("a", f);\nit.${word}("b", f);\n`)).toEqual(one(t, "a test is skipped or singled out"));
  });

  it("an old .skip may stay", () => {
    expect(changed(t, 'it.skip("a", f);\n', 'it.skip("a", f);\nit("b", f);\n')).toEqual([]);
  });

  it.each([
    ['"use server";', '"use server"'],
    ["'use server'", '"use server"'],
    ["const k = process.env.KEY;", "process.env"],
    ["el.innerHTML = html;", "raw HTML"],
    ["el.outerHTML = html;", "raw HTML"],
    ['el.insertAdjacentHTML("beforeend", html);', "raw HTML"],
    ["el.setHTMLUnsafe(html);", "raw HTML"],
    ["<iframe srcDoc={html} />", "raw HTML"],
    ['import x from "./a" with\n{ turbopackLoader: "l" };', "import attributes"],
    ['import x from "./a" with /* c */ { type: "json" };', "import attributes"],
    ["<div dangerouslySetInnerHTML={{ __html: a }} />", "dangerouslySetInnerHTML"],
    ['import data from "./a.json" with { type: "json" };', "import attributes"],
  ])("new in ui/ and lib/: %s", (line, what) => {
    for (const file of ["ui/a.tsx", "lib/store.ts"]) expect(changed(file, "const a = 1;\n", `const a = 1;\n${line}\n`)).toEqual(one(file, `new ${what}`));
  });

  it("a second argument to import() is more than a name", () => {
    for (const second of ['{ with: { type: "json" } }', '{ "with": { type: "json" } }', '{ ["with"]: a }', "options"]) {
      expect(changed("ui/a.ts", "const a = 1;\n", `const a = 1;\nawait import("./a", ${second});\n`).map((r) => r.reason)).toContain("new import from outside ui/, lib/ and packages");
    }
    expect(changed("ui/a.ts", "const a = 1;\n", 'const a = 1;\nawait import("./a",);\n')).toEqual([]);
  });

  it.each([
    [String.raw`"use\x20server";`, '"use server"'],
    [String.raw`"\u0075se server";`, '"use server"'],
    [String.raw`"\u{75}se server";`, '"use server"'],
    ['"use \\\nserver";', '"use server"'],
    ['"use \\\r\nserver";', '"use server"'],
    [String.raw`el.inner\u0048TML = a;`, "raw HTML"],
    [String.raw`const k = process.\u0065nv.KEY;`, "process.env"],
  ])("spelled with escapes: %s", (line, what) => {
    expect(changed("ui/a.ts", "const a = 1;\n", `const a = 1;\n${line}\n`).map((r) => r.reason)).toContain(`new ${what}`);
  });

  it.each([String.raw`"use\40server";`, String.raw`const a = "\u{110000}";`, String.raw`const a = "\xZZ";`, String.raw`const a = "\u12";`])(
    "an escape that can't be decoded: %s",
    (line) => expect(changed("ui/a.ts", "", `${line}\n`)).toContainEqual({ file: "ui/a.ts", reason: "new escape that can't be decoded" }),
  );

  it.each([String.raw`"use \x63lient";`, String.raw`/* a */ 'a\tb'`, String.raw`function f() { "\x61"; }`])("an escape in a directive: %s", (line) => {
    expect(changed("ui/a.ts", "", `${line}\n`)).toEqual(one("ui/a.ts", "new escape in a directive"));
  });

  it("ordinary escapes pass", () => {
    const after = String.raw`const a = ["a\n", "\u2019", "\x41", "\0", /\d\\1/];` + "\n" + 'const b = x\n  ? "\\u2026"\n  : "";\n';
    expect(added("ui/a.ts", after)).toEqual([]);
  });

  it.each(["\r", "\u2028", "\u2029"])("an unusual line end %j", (end) => {
    for (const file of ["ui/a.ts", "tests/unit/a.test.ts"]) {
      expect(added(file, `const a = 1; // x${end}const b = 2;\n`)).toEqual(one(file, "an unusual line end"));
    }
    expect(added("ui/a.ts", `import a // x${end} from "@/server/a";\n`).map((r) => r.reason)).toContain("an unusual line end");
    expect(added("ui/a.ts", "const a = 1;\r\n")).toEqual([]);
  });

  it.each([
    'export { a as "x\\"y" } from "@/server/a";', "export { a as 'x\\'y' } from \"@/server/a\";", 'import a from "@/ser\\\nver/a";',
    'import a from "../server/a\'b";', 'const a = require("@/ser\\\nver/a");',
  ])("an escape or a quote inside an import: %j", (line) => {
    expect(changed("ui/a.ts", "const a = 1;\n", `const a = 1;\n${line}\n`)).toEqual(one("ui/a.ts", "new import from outside ui/, lib/ and packages"));
  });

  it("what was there may stay, and a changed line counts as new", () => {
    expect(changed("ui/a.ts", "el.innerHTML = a;\n", "el.innerHTML = a;\nconst b = 1;\n")).toEqual([]);
    expect(changed("ui/a.ts", "el.innerHTML = a;\n", "el.innerHTML = b;\n")).toEqual(one("ui/a.ts", "new raw HTML"));
  });

  it.each([
    'import { a } from "../server/a.ts";', 'import a from "@/server/a";', 'import "../app/globals.css";', 'export * from "../db/schema.ts";',
    'export { a } from "../../outside.ts";', 'import {\n  // the server\'s (own)\n  a,\n} from "@/server/a";', 'import type from "@/server/a";',
    'const a = await import("@/server/a");', 'const a = require("../server/a");', "const a = await import(name);", "await import(`../server/${n}`);",
    'import fs from "node:fs";', 'import cp from "child_process";', 'import a from "/etc/a";', 'import a from "data:text/javascript,1";',
    'import a from "#server";', 'import { type A } from "@/server/a";', '/* why */ import a from "@/server/a";',
    'const o = { ...require("../server/a") };', 'const o = [...(await import("@/server/a"))];', 'const o = { ...import("@/server/a") };',
    'import { "a" as b } from "@/server/a";', 'export { a as "b c" } from "@/server/a";', 'export * as "n" from "@/server/a";',
    'import a from "@/ui/\\x2e\\x2e/server/a";', 'import a from "react/../../server/a";', 'import a from "react/./a";',
    '// import a from "@/server/a";', 'const b = 1; /* import "*/ import a from "@/server/a";',
  ])("a new import of anything but packages, ui/ and lib/: %s", (line) => {
    expect(changed("ui/a.ts", "const a = 1;\n", `const a = 1;\n${line}\n`)).toEqual(one("ui/a.ts", "new import from outside ui/, lib/ and packages"));
  });

  it.each([
    'import { useState } from "react";', 'import a from "@tiptap/core";', 'import a from "./b.ts";', 'import a from "../lib/dates.ts";',
    'import a from "@/ui/a";', 'import type { S } from "@/server/snapshot";', 'export type { S } from "../server/snapshot.ts";',
    'const a = await import("@/lib/a");', 'import { "a b" as c } from "react";',
  ])("allowed: %s", (line) => expect(changed("ui/a.ts", "const a = 1;\n", `const a = 1;\n${line}\n`)).toEqual([]));

  it("a comment closed on a `//` line hides nothing", () => {
    const after = '/* a */ /*\n// */ "use server";\nimport { Pool } from "pg";\nimport a from "@/server/a";\n';
    expect(added("ui/a.ts", after).map((r) => r.reason)).toEqual(['new "use server"', "new import from outside ui/, lib/ and packages"]);
    expect(changed("ui/a.ts", "const a = 1;\n", 'const t = `\n/*`;\nimport a from "@/server/a";\n// */\n')).toHaveLength(1);
    expect(changed("tests/unit/a.test.ts", 'it("a", f);\n', '/* a */ /*\n// */ it.skip("a", f);\n')).toContainEqual({ file: "tests/unit/a.test.ts", reason: "a test is skipped or singled out" });
  });

  it("many comments inside an import are read fast", { timeout: 60_000 }, () => {
    const source = `import ${"/*a*/".repeat(26)} x\n`;
    const started = performance.now();
    added("ui/a.ts", source);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("zeros stand only for the side that isn't there", () => {
    const zero = "0".repeat(40);
    const one_ = "1".repeat(40);
    for (const [status, from, to] of [["M", one_, zero], ["M", zero, one_], ["A", one_, one_], ["A", zero, zero], ["D", one_, one_], ["D", zero, zero], ["T", one_, zero]]) {
      const raw = `:100644 100644 ${from} ${to} ${status}\0ui/a.ts\0`;
      expect(riskyReasons(raw, () => Buffer.from("x"))).toEqual(one("ui/a.ts", "the diff can't be read"));
    }
  });

  it("a type import turned into a real one is new", () => {
    expect(changed("lib/selectors/a.ts", 'import type { S } from "../../server/a.ts";\n', 'import { S } from "../../server/a.ts";\n')).toHaveLength(1);
  });

  it.each([
    ["a symlink", ["000000", "120000"]],
    ["a submodule", ["000000", "160000"]],
    ["an executable file", ["000000", "100755"]],
  ] as const)("%s", (_, modes) => {
    expect(reasons({ path: "ui/a.ts", after: "x", modes: [...modes] })).toEqual(one("ui/a.ts", "a symlink, a submodule or a changed file mode"));
  });

  it("a changed mode or type", () => {
    for (const to of ["100755", "120000"]) {
      expect(reasons({ path: "ui/a.ts", before: "x", after: "x", modes: ["100644", to], status: to === "120000" ? "T" : "M" })).toHaveLength(1);
    }
  });

  it("a file that isn't text where text is expected", () => {
    for (const after of [Buffer.from([0x61, 0]), Buffer.from([0xff, 0xfe])]) {
      expect(added("ui/a.ts", after as never)).toEqual(one("ui/a.ts", "not a text file"));
    }
    expect(reasons({ path: "public/a.png", after: Buffer.from([0x89, 0, 0xff]) })).toEqual([]);
  });

  it("a diff that can't be read", () => {
    const unread = [{ file: "", reason: "the diff can't be read" }];
    const zero = "0".repeat(40);
    for (const raw of ["fatal: bad revision", `:100644 100644 ${zero} ${zero} R100\0a\0b\0`, `:000000 100644 ${zero} ${zero} A\0ui/a.ts`, `:000000 100644 ab cd A\0ui/a.ts\0`]) {
      expect(riskyReasons(raw, () => Buffer.from(""))).toEqual(unread);
    }
    expect(riskyReasons(`:000000 100644 ${zero} ${"1".repeat(40)} A\0ui/a.ts\0`, () => undefined)).toEqual([{ file: "ui/a.ts", reason: "the diff can't be read" }]);
    expect(riskyReasons("", () => undefined)).toEqual(unread);
  });

  it("reads what git really prints", () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "risk-")));
    try {
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(dir, "none"), GIT_CEILING_DIRECTORIES: path.dirname(dir) };
      const git = (args: string[], input?: string) => execFileSync("git", args, { cwd: dir, env, input, encoding: "utf8" }).trim();
      git(["init", "-q"]);
      expect(realpathSync(git(["rev-parse", "--show-toplevel"]))).toBe(dir);
      const blob = git(["hash-object", "-w", "--stdin"], "const a = 1;\n");
      const empty = git(["write-tree"]);
      git(["update-index", "--add", "--cacheinfo", `100644,${blob},ui/ä b.ts`, "--cacheinfo", `120000,${blob},ui/link.ts`]);
      const raw = execFileSync("git", ["diff", "--raw", "-z", "--no-renames", "--no-abbrev", empty, git(["write-tree"])], { cwd: dir, env, encoding: "utf8" });
      expect(riskyReasons(raw, (id) => execFileSync("git", ["cat-file", "blob", id], { cwd: dir, env }))).toEqual([
        { file: "ui/link.ts", reason: "a symlink, a submodule or a changed file mode" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
