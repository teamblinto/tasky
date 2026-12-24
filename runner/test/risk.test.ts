import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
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
    "Dockerfile.dockerignore", "styles.css", "lib/pwa/install.tsx", "unknown/x.ts", "runner/src/risk.ts", "ui/x.testonly.tsx", "ui/a.b/x.ts",
    "ui/.hidden/x.ts", "UI/x.ts", "ui/x.TS", "lib/Store.config.ts", "lib/selectors/x.config.ts", "public/sw.js", "public/x.svg", "public/offline.html",
    "public/.x/a.png", "docs/.claude/a.md", "docs/a/CLAUDE.md", "docs/AGENTS.md", "docs/a.txt", "tests/e2e/support/app-server.mjs",
    "tests/unit/helpers.ts", "app/x/page.testonly.tsx", "server/AGENTS.md", "server/a.mjs", "server.ts", "proxy.ts",
    "next.config.ts", "package.json", "pnpm-lock.yaml", "db/client.ts", "db/migrate.ts", "db/seed/db.ts", "db/migrations/x.sql", "scripts/a.ts",
    "lint/rules/a.mjs", "deploy/start.sh", ".github/workflows/ci.yml",
  ])("%s is risky", (file) => expect(added(file)).toEqual([{ file, reason: "not on the list of ordinary files" }]));

  it.each([
    "ui/Tooltip.tsx", "ui/tasks/dialogValues.ts", "ui/editor/editor.css", "app/globals.css", "app/layout.tsx", "app/[workspace]/[[...path]]/page.tsx",
    "app/[workspace]/WorkspaceClient.tsx", "lib/dates.ts", "lib/settings.ts", "lib/tasks.ts", "lib/taskMutations.ts", "lib/pwa/install.ts", "server/tasks.ts",
    "server/jobs/due.ts", "server/mcp/tools/read.ts", "server/new.ts", "lib/live.ts", "lib/richTextEditing.ts", "lib/shortcuts.ts", "lib/sortable.ts",
    "lib/store.ts", "lib/selectors/a/b.ts", "docs/a/b.md", "public/icons/a.png", "public/a.woff2", "tests/unit/a.test.ts", "tests/e2e/a.spec.ts",
  ])("%s is ordinary", (file) => expect(added(file)).toEqual([]));

  it.each([
    ["sign-in, access or the API", ["app/api/w/[ws]/snapshot/route.ts", "app/.well-known/a/route.ts", "app/api/new/route.ts", "app/api/auth/[...all]/route.ts", "app/login/page.tsx", "app/login/new.tsx", "app/oauth/consent/page.tsx", "app/no-access/page.tsx", "app/page.tsx", "app/[workspace]/layout.tsx"]],
    ["sign-in, access or tokens", ["server/auth.ts", "server/policy.ts", "server/mutation.ts", "server/mutations.ts", "server/files.ts", "server/members.ts", "server/places.ts", "server/collab/new.ts", "server/mcp/http.ts", "lib/settingsAccess.ts", "lib/richText.ts", "ui/settings/ApiTokensSection.tsx"]],
    ["the AI workflow's own code", ["server/runs.ts", "server/runState.ts", "server/runnerAuth.ts", "server/runnerNew.ts", "server/repo.ts", "server/workflow.ts", "server/jobs/runner.ts", "lib/runner.ts", "lib/workflow.ts", "ui/runs/RunPanel.tsx", "ui/places/StageSettings.tsx"]],
    ["the deploy's check or the daily clean-up", ["server/health.ts", "server/jobs/daily.ts"]],
  ])("%s", (reason, files) => {
    for (const file of files) expect(added(file)).toEqual([{ file, reason }]);
  });

  it("a deleted ordinary file passes, a deleted or renamed test doesn't", () => {
    expect(reasons({ path: "ui/a.ts", before: "x" })).toEqual([]);
    expect(reasons({ path: "tests/unit/a.test.ts", before: "x" }, { path: "tests/unit/b.test.ts", after: "x" })).toEqual([
      { file: "tests/unit/a.test.ts", reason: "a test is removed or renamed" },
    ]);
  });
});

describe("the database", () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, "../../db/migrations", file), "utf8");
  const journal = (...entries: object[]) => JSON.stringify({ version: "7", dialect: "postgresql", entries });
  const old = { idx: 9, version: "7", when: 100, tag: "0009_a", breakpoints: true };
  const next = { idx: 10, version: "7", when: 200, tag: "0010_b", breakpoints: true };
  const add = 'ALTER TABLE "tasks" ADD COLUMN "color" text;';
  const migration = (sql: string, o: { journal?: string; schema?: [string, string] } = {}): Change[] => [
    { path: "db/migrations/0010_b.sql", after: sql },
    { path: "db/migrations/meta/0010_snapshot.json", after: "{}" },
    { path: "db/migrations/meta/_journal.json", before: journal(old), after: o.journal ?? journal(old, next) },
    { path: "db/schema.ts", before: o.schema?.[0] ?? "a\nb\n", after: o.schema?.[1] ?? "a\nnew\nb\n" },
  ];
  const all = (reason: string, changes: Change[]) => changes.map((c) => ({ file: c.path, reason }));
  const more = "a migration that does more than add a table, a column or an index";
  const secret = "a migration of a table for sign-in, access, tokens or the AI workflow";
  const single = "a change of the database without exactly one new migration";
  const table = 'CREATE TABLE "labels" (\n\t"id" text PRIMARY KEY NOT NULL,\n\t"task_id" text NOT NULL,\n\t"at" timestamp with time zone DEFAULT now() NOT NULL,\n\tCONSTRAINT "labels_uq" UNIQUE("task_id","id")\n);\n--> statement-breakpoint\n';

  it.each([
    add, 'ALTER TABLE "tasks" ADD COLUMN "n" integer DEFAULT 0 NOT NULL;', `ALTER TABLE "tasks" ADD COLUMN "t" jsonb DEFAULT '{}'::jsonb NOT NULL;`,
    `ALTER TABLE "tasks" ADD COLUMN "t" text DEFAULT 'it''s; fine';`, 'CREATE INDEX "a_idx" ON "tasks" USING btree ("due","id" DESC NULLS LAST);', `${add}--> statement-breakpoint\n${add}`,
    `${table}ALTER TABLE "labels" ADD CONSTRAINT "a_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint\nCREATE UNIQUE INDEX "b_uq" ON "labels" USING btree ("task_id");`,
  ])("goes through: %s", (sql) => expect(reasons(...migration(sql))).toEqual([]));

  it.each([
    'ALTER TABLE "tasks" DROP COLUMN "color";', 'DROP TABLE "tasks";', "DELETE FROM tasks;", 'ALTER TABLE "tasks" ADD COLUMN "n" integer NOT NULL;', 'ALTER TABLE "tasks" ADD COLUMN "n" text DEFAULT now();',
    'ALTER TABLE "tasks" ADD COLUMN "n" text DEFAULT gen_random_uuid();', 'ALTER TABLE "tasks" ADD COLUMN "n" text UNIQUE;', 'ALTER TABLE "tasks" ALTER COLUMN "n" SET NOT NULL;',
    'CREATE UNIQUE INDEX "a" ON "tasks" USING btree ("due");', 'CREATE INDEX "a" ON "tasks" USING btree (lower("due"));', 'CREATE INDEX "a" ON "tasks" USING btree ("due") WHERE true;',
    'ALTER TABLE "tasks" ADD CONSTRAINT "a" FOREIGN KEY ("x") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;', `ALTER TYPE "public"."x" ADD VALUE 'a';`,
    `${add} DROP TABLE "tasks";`, `${add}\nDROP TABLE "tasks";`, `${add}--> statement-breakpoint\nDROP TABLE "tasks";`, `-- x\n${add}`, `/* */${add}`, "", `${add}--> statement-breakpoint\n`,
    'CREATE TABLE "labels" (\n\t"id" text CHECK (f("id"))\n);', 'CREATE TABLE "labels" AS SELECT 1;', 'CREATE TABLE "labels" (\n\t"id" text\n); DROP TABLE "x" (\n\t"id" text\n);',
  ])("stops: %s", (sql) => {
    const changes = migration(sql);
    expect(reasons(...changes)).toEqual(all(more, changes));
  });

  it.each([
    'ALTER TABLE "session" ADD COLUMN "a" text;', 'ALTER TABLE "memberships" ADD COLUMN "a" text;', 'ALTER TABLE "ai_runs" ADD COLUMN "a" text;', 'CREATE INDEX "a" ON "api_tokens" USING btree ("id");', 'CREATE TABLE "oauth_x" (\n\t"id" text\n);',
    `${table}ALTER TABLE "labels" ADD CONSTRAINT "a" FOREIGN KEY ("id") REFERENCES "public"."session"("id") ON DELETE cascade ON UPDATE no action;`,
  ])("stops at a protected table: %s", (sql) => {
    const changes = migration(sql);
    expect(reasons(...changes)).toEqual(all(secret, changes));
  });

  it("the migrations there are", () => {
    const why = (file: string) => reasons(...migration(read(file)))[0]?.reason;
    expect(why("0004_pm_estimate_days_leave.sql")).toBeUndefined();
    expect(["0005_sprint_tasks.sql", "0009_repo_columns.sql", "0001_task_seq.sql"].map(why)).toEqual([more, more, more]);
    expect(why("0006_push.sql")).toBe(secret);
  });

  it("only as one new migration", () => {
    const [sql, snapshot, log, schema] = migration(add) as [Change, Change, Change, Change];
    const second = { path: "db/migrations/0011_c.sql", after: add };
    const changedOne = { path: "db/migrations/0009_a.sql", before: add, after: `${add}\n` };
    const deleted = { path: "db/migrations/0009_a.sql", before: add };
    for (const changes of [[schema], [log], [sql], [sql, snapshot], [sql, log, schema], [sql, snapshot, log, schema, second], [changedOne], [deleted], [sql, snapshot, log, deleted], [sql, snapshot, log, { path: "db/migrations/meta/0009_snapshot.json", before: "{}", after: "[]" }]]) {
      expect(reasons(...changes)).toEqual(all(single, changes));
    }
    expect(reasons(sql, snapshot, log)).toEqual([]);
  });

  it("only as the next one in the journal", () => {
    const day = 86_400_000;
    for (const log of [journal(next), journal(old), journal(old, { ...next, when: 100 }), journal(old, { ...next, when: Date.now() + 2 * day }), journal(old, { ...next, tag: "0010_c" }), journal(old, { ...next, idx: 11 }), journal({ ...old, when: 99 }, next), journal(old, next, next), "x"]) {
      const changes = migration(add, { journal: log });
      expect(reasons(...changes)).toEqual(all("a migration that isn't simply the next one in the journal", changes));
    }
  });

  it("the schema only gets lines, and its code is read too", () => {
    const changes = migration(add, { schema: ["a\nb\n", "a\nc\n"] });
    expect(reasons(...changes)).toEqual(all("the schema doesn't only get new lines", changes));
    expect(reasons(...migration(add, { schema: ["a\n", "a\nprocess.env.X;\n"] }))).toEqual([
      { file: "db/schema.ts", reason: "new process.env" },
      { file: "db/migrations/0010_b.sql", reason: "it only adds to the database, but that stays, also if the change is taken back" },
    ]);
  });

  it("asks for every blob in the first pass", () => {
    const asked: string[] = [];
    const zero = "0".repeat(40);
    const raw = [["1", "A", "db/migrations/0010_b.sql"], ["2", "A", "db/migrations/meta/0010_snapshot.json"], ["3", "M", "db/migrations/meta/_journal.json"], ["4", "M", "db/schema.ts"]]
      .map(([n, status, file]) => `:${status === "A" ? "000000" : "100644"} 100644 ${status === "A" ? zero : "a".repeat(39) + n} ${"b".repeat(39) + n} ${status}\0${file}\0`).join("");
    riskyReasons(raw, (sha) => void asked.push(sha));
    expect(new Set(asked).size).toBe(6);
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

  describe("a database test that is skipped without a database", () => {
    const db = "tests/db/a.test.ts";
    const vitest = 'import { describe, expect, it } from "vitest";\n';
    const has = "const hasDb = !!process.env.DATABASE_URL;\n";
    const guard = 'if (!hasDb && process.env.REQUIRE_DB === "1") throw new Error("REQUIRE_DB=1 but DATABASE_URL is not set");\n';
    const start = `${vitest}\n${has}${guard}\n`;
    const usual = 'describe.skipIf(!hasDb)("leave days", () => {\n';
    const rest = '  it("a", f);\n});\n';
    const file = `${start}${usual}${rest}`;
    const skipped = (path: string) => one(path, "a test is skipped or singled out");

    it("the usual line passes, in a new file and in an old one", () => {
      expect(added(db, file)).toEqual([]);
      expect(added(db, file.replace("() =>", "async () =>"))).toEqual([]);
      expect(added(db, file.replaceAll("\n", "\r\n"))).toEqual([]);
      expect(changed(db, file, `${file}\n${usual.replace("leave", "more")}${rest}`)).toEqual([]);
      expect(added(db, file.replace(has, `${has}const hasS3 = !!process.env.S3_ENDPOINT;\n`))).toEqual([]);
      expect(added(db, file.replace(guard, 'if (process.env.REQUIRE_DB === "1" && !hasDb) throw new Error("no database");\n'))).toEqual([]);
      expect(added(db, file.replace(has, `${has}const hasS3 = !!process.env.S3_ENDPOINT;\n`).replace("(!hasDb && process.env.REQUIRE_DB === \"1\")", '(process.env.REQUIRE_DB === "1" && (!hasDb || !hasS3))'))).toEqual([]);
    });

    it.each(["tests/unit/a.test.ts", "tests/e2e/a.spec.ts", "tests/db/x/a.test.ts", "tests/db/a.spec.ts"])("not in %s", (path) => {
      expect(added(path, file)).toEqual(skipped(path));
    });

    it.each([
      ["it", 'it.skipIf(!hasDb)("a", f);\n'],
      ["another condition", 'describe.skipIf(!hasDb || !hasS3)("a", () => {\n'],
      ["the opposite", 'describe.skipIf(hasDb)("a", () => {\n'],
      ["always", 'describe.skipIf(true)("a", () => {\n'],
      ["runIf", 'describe.runIf(hasDb)("a", () => {\n'],
      [".only before", 'describe.only.skipIf(!hasDb)("a", () => {\n'],
      [".only after", 'describe.skipIf(!hasDb).only("a", () => {\n'],
      ["more on the line", 'describe.skipIf(!hasDb)("a", () => { it.skip("b", f);\n'],
      [".skip in the name", 'describe.skipIf(!hasDb)("a .skip", () => {\n'],
      ["options", 'describe.skipIf(!hasDb)("a", { retry: 3 }, () => {\n'],
      ["inside something", '  describe.skipIf(!hasDb)("a", () => {\n'],
    ])("another shape: %s", (_, line) => {
      expect(added(db, start + line + rest)).toEqual(skipped(db));
      expect(changed(db, file, file + line + rest)).toEqual(skipped(db));
    });

    it.each([
      ["never a database", file.replace(has, "const hasDb = false;\n")],
      ["let", file.replace("const hasDb", "let hasDb")],
      ["imported", file.replace(has, 'import { hasDb } from "./helper";\n')],
      ["imported, without the check", `${vitest}import { hasDb } from "./helper";\n${usual}${rest}`],
      ["no check", file.replace(guard, "")],
      ["a check that never fails", file.replace('=== "1"', '=== "2"')],
      ["a check that only warns", file.replace("throw new Error", "console.warn")],
      ["a check in a comment", file.replace(guard, `// ${guard}`)],
      ["a check that comes too late", file.replace(guard, `delete process.env.REQUIRE_DB;\n${guard}`)],
      ["a second hasDb", `${start}{ const hasDb = false;\n${usual}${rest}}\n`],
      ["a second hasDb, spelled with an escape", `${start}{ const h\\u0061sDb = false;\n${usual}${rest}}\n`],
      ["the environment changed before", file.replace(has, `delete process.env.REQUIRE_DB;\n${has}`)],
      ["another environment before", file.replace(has, `process.env = {};\n${has}`)],
      ["the environment changed by hoisted code", `${file}vi.hoisted(() => { process.env = {}; });\n`],
      ["another describe", file.replace(vitest, 'import { describe } from "./helper";\nimport { it } from "vitest";\n')],
      ["the import in a comment", file.replace(vitest, `/*\n${vitest}*/\nconst describe = { skipIf: () => () => {} };\n`)],
      ["describe as another name", file.replace("{ describe,", "{ suite as describe,")],
    ])("another start: %s", (_, after) => {
      expect(after).not.toBe(file);
      expect(added(db, after)).toEqual(skipped(db));
      expect(changed(db, file, after)).toContainEqual(skipped(db)[0]);
    });

    it("the start stays also in a file with another shape", () => {
      const s3 = file.replace(has, `${has}const hasS3 = !!process.env.S3_ENDPOINT;\n`).replace("skipIf(!hasDb)", "skipIf(!hasDb || !hasS3)");
      expect(changed(db, s3, `${s3}// more\n`)).toEqual([]);
      expect(changed(db, s3, s3.replace(has, "const hasDb = false;\n"))).toEqual(skipped(db));
      expect(changed(db, s3, s3.replace(guard, ""))).toEqual(skipped(db));
      expect(changed(db, s3, s3.replace("!!process.env.S3_ENDPOINT", "false"))).toEqual(skipped(db));
    });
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
    'import fs from "node:fs";', 'import cp from "cluster";', 'import a from "/etc/a";', 'import a from "data:text/javascript,1";',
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

  it.each([
    ["const k = process.env.KEY;", "process.env"], ['"use server";', '"use server"'], ["el.innerHTML = a;", "raw HTML"], ["<p dangerouslySetInnerHTML={a} />", "dangerouslySetInnerHTML"],
    ["eval(a);", "code made from text"], ['<script src="https://a.example" />', "script on the page"], ["(0, eval)(a);", "code made from text"], ["new Function(a)();", "code made from text"], ["Function (a)();", "code made from text"],
    ['process.getBuiltinModule("vm");', "way to start a program"], ['const a = "child_process";', "way to start a program"],
    ["tx.execute(sql.raw(a));", "raw SQL or change of a table"], ["tx.execute(sql`DROP  TABLE tasks`);", "raw SQL or change of a table"],
  ])("new everywhere but in tests: %s", (line, what) => {
    for (const file of ["ui/a.tsx", "lib/a.ts", "server/a.ts", "app/a.tsx"]) expect(changed(file, "const a = 1;\n", `const a = 1;\n${line}\n`)).toContainEqual({ file, reason: `new ${what}` });
  });

  it.each([
    'import { getSessionUser } from "./auth.ts";', 'import { requireReader } from "../server/apiTokens.ts";', 'import { canTask } from "./policy.ts";', 'import { a } from "./runs.ts";',
    'import fs from "node:fs";', 'import cp from "child_process";', 'import vm from "node:vm";', 'import a from "../runner/src/risk.ts";', 'import a from "../scripts/a.ts";',
    'import a from "../db/migrate.ts";', 'import a from "../ui/a.ts";', 'import a from "@/server/auth";', "await import(name);",
  ])("a new import in server/: %s", (line) => {
    expect(changed("server/a.ts", "const a = 1;\n", `const a = 1;\n${line}\n`).map((r) => r.reason)).toContain("new import of protected code, or from outside server/, lib/, db/ and packages");
  });

  it("server/ may import ordinary server code, lib/, the database and packages", () => {
    const after = 'import { z } from "zod";\nimport { eq } from "drizzle-orm";\nimport { getDb } from "../db/client.ts";\nimport * as schema from "../db/schema.ts";\nimport { a } from "./tasks.ts";\nimport { b } from "../lib/tasks.ts";\nimport type { Role } from "./policy.ts";\n';
    expect(added("server/a.ts", after)).toEqual([]);
  });

  it.each(['import { getDb } from "@/db/client";', 'import a from "@/server/tasks";', 'import a from "node:fs";'])("a new import in app/: %s", (line) => {
    expect(added("app/a/page.tsx", `${line}\n`)).toEqual(one("app/a/page.tsx", "new import from outside app/, ui/, lib/ and packages"));
    expect(added("app/a/page.tsx", 'import a from "../b.tsx";\nimport b from "@/ui/a";\nimport c from "@/lib/a";\nimport d from "next/link";\n')).toEqual([]);
  });

  describe("access checks in ordinary files", () => {
    const f = "server/tasks.ts";
    const stop = one(f, "an access check is changed, moved or removed");
    const check = '  if (!canTask(actorOf(ctx), "edit", t.projectId, w.data)) throw forbidden();\n';
    const before = `async function a() {\n${check}  await save();\n}\n`;

    it.each([
      ["removed", before.replace(check, "")],
      ["changed", before.replace("if (!canTask", "if (false && !canTask")],
      ["made a comment", before.replace("  if (!canTask", "  // if (!canTask")],
      ["put inside a condition", before.replace(check, `  if (x) {\n  ${check}  }\n`)],
      ["moved", `async function b() {\n${check}}\nif (ctx.role) x();\n`],
    ])("%s", (_, after) => {
      const from = _ === "moved" ? `if (ctx.role) x();\nasync function b() {\n${check}}\n` : before;
      expect(changed(f, from, after)).toEqual(stop);
    });

    it("a check over several lines", () => {
      const long = 'const ok = canTask(\n  actor,\n  "delete",\n  id,\n);\n';
      expect(changed(f, long, long.replace('"delete"', '"view"'))).toEqual(stop);
    });

    it("a condition over several lines", () => {
      const long = '  if (\n    !canTask(a)\n  )\n    throw x;\n';
      expect(changed(f, long, long.replace("    !can", "    false &&\n    !can"))).toEqual(stop);
      expect(changed(f, '  const ok = ctx.role === "owner"\n    || a;\n', '  const ok = ctx.role === "owner"\n    || true;\n')).toEqual(stop);
    });

    it.each([
      ["  const t = await loadTask(tx, ctx, w, input.id);\n", "  const t = await find(input.id);\n"],
      ["  .where(and(eq(a.id, id), eq(a.workspaceId, ctx.workspaceId)))\n", "  .where(eq(a.id, id))\n"],
      ['  if (ctx.role === "guest") return null;\n', '  if (ctx.role === "nobody") return null;\n'],
      ["  if (await holdWorkflow(tx, id)) return;\n", ""],
      ["  const html = sanitizeRichHtml(input.html);\n", "  const html = input.html;\n"],
    ])("%s", (from, to) => {
      expect(changed(f, from, to)).toEqual(stop);
      expect(changed("lib/sprints.ts", from, to)).toHaveLength(1);
    });

    it("a long file of open checks is read fast", () => {
      const started = performance.now();
      changed(f, "", "canTask(\n".repeat(20_000));
      expect(performance.now() - started).toBeLessThan(5_000);
    });
    it("a file with checks is deleted", () => expect(reasons({ path: f, before })).toEqual(stop));
    it("new checks and other lines pass", () => {
      expect(changed(f, before, `${before}async function b() {\n${check}  await copy();\n}\n`)).toEqual([]);
      expect(changed(f, before, before.replace("save()", "store()"))).toEqual([]);
    });
  });

  it.each(["await tx.insert(schema.placeAccess).values(a);", "await tx.update(schema.memberships).set(a);", "tx.select().from(schema.session);", "tx.select().from(schema.aiRuns);", "const { apiTokens } = schema;"])(
    "a new use of a protected table: %s",
    (line) => expect(changed("server/tasks.ts", "", `${line}\n`)).toEqual(one("server/tasks.ts", "new use of a table for sign-in, access, tokens or the AI workflow")),
  );

  it.each(['@import "x.css";', '@plugin "./a.js";', '@config "./a.js";', '@source "../server";', "a { background: url(https://a.example/x.png); }", 'a { background: url("//a.example"); }', 'a { background: image-set("https://a.example/x.png" 1x); }', "a { background: url(\n'https:x'); }", "@\\69mport 'x';"])(
    "a stylesheet that loads something: %s",
    (line) => expect(changed("app/globals.css", "a { color: red; }\n", `a { color: red; }\n${line}\n`)).toEqual(one("app/globals.css", "a stylesheet loads something new, or has a new escape")),
  );
  it("other styles pass", () => expect(changed("app/globals.css", '@import "a.css";\na { color: red; }\n', '@import "a.css";\na { color: blue; background: url("/fonts/a.woff2"); }\n')).toEqual([]));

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
