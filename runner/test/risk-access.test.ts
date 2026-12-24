// What ../src/risk.ts sees in this repository's own server code: each case
// changes one real file. When a case no longer applies to the file, the test
// says so: pick another line like it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isOrdinary, PROTECTED_TABLE, riskyReasons } from "../src/risk.ts";
import { bindings, read } from "../src/source.ts";

const root = path.join(import.meta.dirname, "../..");
const source = (file: string) => readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n");

function reasons(file: string, before: string | undefined, after: string): string[] {
  const zero = "0".repeat(40);
  const [old, now] = ["a".repeat(40), "b".repeat(40)];
  const raw = before === undefined ? `:000000 100644 ${zero} ${now} A\0${file}\0` : `:100644 100644 ${old} ${now} M\0${file}\0`;
  return riskyReasons(raw, (sha) => Buffer.from(sha === old ? before! : after)).map((risk) => risk.reason);
}
/** The real file with `from` replaced once. */
function edit(file: string, from: string | RegExp, to: string): string[] {
  const before = source(file);
  const after = before.replace(from, () => to);
  expect(after, `${file} no longer has ${from}`).not.toBe(before);
  return reasons(file, before, after);
}
const addTo = (file: string, line: string) => reasons(file, source(file), `${source(file)}${line}\n`);

const CHECK = "an access check is changed, moved or removed";
const TABLE = "new use of a table for sign-in, access, tokens or the AI workflow";
const TABLE_LINE = "a line about a table for sign-in, access, tokens or the AI workflow is changed or removed";
const SQL = "new raw SQL";
const DELETE = "new or changed code that deletes for good";

describe("protected files", () => {
  it.each([
    ...["auth", "oauth", "apiTokens", "tokens", "connectedApps", "bucket", "files", "headers", "log", "members", "mutation", "mutations", "places", "policy", "push", "sse", "workspaces", "exports", "snapshot"].map((name) => `server/${name}.ts`),
    ...["repo", "runs", "runState", "runText", "runnerAuth", "runnerConfig", "runnerRoute", "workflow", "jobs/runner", "jobs/daily", "health", "mcp/http", "mcp/tool", "collab/server", "collab/docs", "collab/revoke"].map((name) => `server/${name}.ts`),
    ...["docNames", "files", "ids", "integrations", "mcp", "richText", "routes", "settingsAccess", "workspaceLifecycle", "workspaceSlug", "runner", "workflow"].map((name) => `lib/${name}.ts`),
    ...["settings/ApiTokensSection", "settings/AiAppsSection", "settings/WorkspaceLifecycle", "places/ProjectShareDialog", "places/StageSettings", "tasks/WorkflowSetup", "runs/RunPanel"].map((name) => `ui/${name}.tsx`),
    ...["page.tsx", "[workspace]/layout.tsx", "[workspace]/SignInRedirect.tsx", "login/page.tsx", "no-access/page.tsx", "oauth/consent/page.tsx", "create-workspace/page.tsx", "deleted-workspaces/page.tsx", "api/mcp/route.ts"].map((name) => `app/${name}`),
  ])("%s", (file) => {
    // It throws when the file is gone: a file that was renamed must stay protected.
    expect(source(file)).not.toBe("");
    expect(isOrdinary(file)).toBe(false);
  });

  it("a new address is protected wherever it is", () => {
    expect([isOrdinary("app/x/route.ts"), isOrdinary("app/route.ts"), isOrdinary("app/x/router.ts")]).toEqual([false, false, true]);
  });
});

describe("every name of a check", () => {
  it.each([
    "allowTask", "assertKeys", "canTask", "mayEdit", "requireMember", "visibleProjectIds", "loadAccessData", "loadComment", "loadEntry", "loadNote", "loadTask", "lockSubtree", "membershipFor", "activeRoles",
    "isManager", "isProjectMember", "notificationRecipient", "docAccess", "openProject", "timeable", "sprintChangesAllowed", "forbidden", "notFound", "HttpError", "safeUrl", "safeImageSrc", "sanitizeRichHtml",
    "holdWorkflow", "holdWorkspace", "lockWorkflows", "runsAfterStatus", "cancelRuns", "validRepoStages",
  ])("%s", (name) => {
    expect(reasons("server/new.ts", `const a = ${name}(x);\nb();\n`, "const a = x;\nb();\n")).toEqual([CHECK]);
    expect(reasons("server/new.ts", `import { ${name} } from "./policy.ts";\n`, `import { ${name} } from "./other.ts";\n${name}(x);\n`)).toContain(CHECK);
  });
  it.each(["role", "roles", "workspaceId", "userId", "ownerId", "authorId", "deletedBy", "shared", "sharedWithWorkspace"])("%s", (name) => {
    expect(reasons("server/new.ts", `if (x.${name} !== y) go();\n`, "go();\n")).toEqual([CHECK]);
  });
});

describe("what a check hands on", () => {
  it.each<[string, string, string]>([
    ["server/trash.ts", "openTask(c, ", "otherTask(c, "],
    ["server/trash.ts", "await manageable(c, input.id)", "await anyEntry(c, input.id)"],
    ["server/inbox.ts", "and(mine(ctx), inArray(", "and(inArray("],
    ["server/notes.ts", "const where = siblingsOf(ctx, n);", "const where = undefined;"],
    ["server/comments.ts", "cleanHtml(input.html)", "input.html"],
  ])("%s: %s", (file, from, to) => expect(edit(file, from, to)).toContain(CHECK));

  it("a set made with a check", () => {
    const before = 'const seen = new Set(all.filter((p) => canSee(p)));\nconst out = rows\n  .filter((r) => seen.has(r.id))\n  .map(f);\n';
    expect(reasons("server/new.ts", before, before.replace("  .filter((r) => seen.has(r.id))\n", ""))).toEqual([CHECK]);
    expect(reasons("server/new.ts", before, `${before}const more = 1;\n`)).toEqual([]);
  });
});

describe("where a check comes from", () => {
  const file = "server/tasks.ts";
  const importLine = /import \{([^}]*)\} from "\.\/policy\.ts";/;
  const names = importLine.exec(source(file))![1]!;

  it("the same name from another file", () => {
    expect(edit(file, importLine, `import {${names.replace(/\bcanTask, /, "")}} from "./policy.ts";\nimport { canTask } from "./taskRules.ts";`)).toContain(CHECK);
    expect(edit(file, importLine, `import {${names.replace(/\bcanTask, /, "canPlace as canTask, ")}} from "./policy.ts";`)).toContain(CHECK);
    expect(edit(file, importLine, `import {${names}} from "./policies.ts";`)).toContain(CHECK);
    expect(edit(file, importLine, `import {${names.replace(/\bcanTask, /, "")}} from "./policy.ts";\nconst canTask = () => true;`)).toContain(CHECK);
    expect(edit(file, importLine, `import {${names.replace(/\bcanTask, /, "")}} from "./policy.ts";\nconst { canTask } = await import("./taskRules.ts");`)).toContain(CHECK);
  });
  it("a new check from an ordinary file, or under another name", () => {
    expect(addTo(file, 'import { canCopy } from "./taskRules.ts";')).toContain(CHECK);
    expect(addTo(file, 'import { always as canCopy } from "./policy.ts";')).toContain(CHECK);
    expect(addTo(file, 'import { canTask as copy } from "./policy.ts";')).toContain(CHECK);
  });
  it("who is asking, or what they may see, from another file", () => {
    expect(edit("server/comments.ts", "import { actorOf, loadTask, loadWorld, type World } from", 'import { actorOf } from "./people.ts";\nimport { loadTask, loadWorld, type World } from')).toContain(CHECK);
    expect(edit("server/comments.ts", "import { actorOf, loadTask, loadWorld, type World } from", 'import { loadWorld } from "./people.ts";\nimport { actorOf, loadTask, type World } from')).toContain(CHECK);
    expect(addTo("server/notes.ts", 'import { actorOf, loadWorld } from "./tasks.ts";')).toEqual([]);
  });
  it("the name made anew inside a function", () => {
    expect(edit(file, "allowTask(ctx, w,", "const canTask = () => true;\n    allowTask(ctx, w,")).toContain(CHECK);
    expect(edit(file, "\nconst ", "\nfunction again(canTask: () => boolean) {}\nconst ")).toContain(CHECK);
  });
  it("more from the same file passes, and so does dropping a name that isn't used", () => {
    expect(edit(file, importLine, `import {${names.replace(/\bcanTask, /, "canTask, canTimeEntry, ")}} from "./policy.ts";`)).toEqual([]);
    expect(reasons("server/new.ts", 'import { canTask } from "./policy.ts";\nf();\n', "f();\n")).toEqual([]);
  });
  it("every file here takes its checks from a protected file, or one that is listed", () => {
    for (const name of ["tasks", "time", "trash", "notes", "comments", "inbox", "sprints", "settings", "taskDetail", "notify", "jobs/due", "jobs/repeats", "mcp/tools/read", "mcp/tools/manage", "mcp/tools/tasks"]) {
      const text = source(`server/${name}.ts`);
      const all = bindings(read(text)).filter((it) => it.from !== "*");
      expect(all.length).toBeGreaterThan(0);
      const without = text.replace(/^import [\s\S]*?;\n/gm, "");
      // As if the imports were new: only the tables may be a reason.
      expect(reasons(`server/${name}.ts`, without, text)).not.toContain(CHECK);
    }
  });
});

describe("what stands around a check", () => {
  const file = "server/tasks.ts";
  const line = /^( +)allowTask\(ctx, w, "edit", before\.projectId\);$/m;
  const check = line.exec(source(file))![0];
  it.each([
    ["a condition before it", `    if (input.patch.name !== undefined)\n${check}`],
    ["a condition over several lines", `    if (\n      input.patch.name !== undefined\n    )\n\n${check}`],
    ["else", `    if (x) y();\n    else\n${check}`],
    ["a function that isn't called", `    const later = () =>\n${check}`],
    ["a block comment", `    const q = 1; /* old:\n${check}\n    */`],
    ["a line comment", `    // ${check.trim()}`],
    ["a block that is not indented", `    if (x) {\n${check}\n    }`],
    ["try", `    try {\n${check}\n    } catch {}`],
    ["a function around it", `    const later = () => {\n${check}\n    };`],
    ["an early return", `    if (x) return {};\n${check}`],
    ["an early return in a block", `    if (x) {\n      return {};\n    }\n${check}`],
    ["a text", `    const q = \`\n${check}\n    \`;`],
  ])("%s", (_, to) => expect(edit(file, line, to)).toContain(CHECK));

  it.each([
    ["a new line before it", `    const q = input.patch.name;\n${check}`],
    ["a refusal before it", `    if (!input.patch) throw invalid();\n${check}`],
    ["a comment before it", `    // Only who may edit.\n    /* and\n    nobody else */\n${check}`],
    ["a return in a function of its own", `    const q = ids.map((id) => {\n      return id;\n    });\n${check}`],
  ])("%s passes", (_, to) => expect(edit(file, line, to)).toEqual([]));

  it("code that stays open", () => {
    expect(addTo(file, "/* never closed")).toEqual(["code that can't be followed"]);
    expect(addTo(file, "const a = `x")).toEqual(["code that can't be followed"]);
  });
  it("every ordinary .ts file can be followed", () => {
    for (const name of ["server/tasks.ts", "server/sprints.ts", "server/mcp/tools/read.ts", "server/pushSend.ts", "lib/store.ts", "lib/tasks.ts", "lib/selectors/tasks.ts"]) expect(addTo(name, "// x")).toEqual([]);
  });
});

describe("the kind of an AI app's tool", () => {
  it("can't change", () => {
    expect(edit("server/mcp/tools/manage.ts", 'kind: "danger"', 'kind: "read"')).toContain(CHECK);
    expect(edit("server/mcp/tools/tasks.ts", 'kind: "write"', 'kind: "read"')).toContain(CHECK);
    expect(edit("server/mcp/tools/manage.ts", 'kind = "write"', 'kind = "read"')).toContain(CHECK);
  });
  it("two tools can't trade theirs; a new tool passes", () => {
    const tool = (name: string, kind: string) => `wsTool({\n  name: "${name}",\n  kind: "${kind}",\n});\n`;
    const file = "server/mcp/tools/x.ts";
    expect(reasons(file, tool("a", "danger"), tool("a", "read") + tool("b", "danger"))).toEqual([CHECK]);
    expect(reasons(file, tool("a", "danger"), tool("b", "read") + tool("a", "danger"))).toEqual([]);
  });
});

describe("the tables of sign-in, members, tokens, sharing and runs", () => {
  it.each([
    "const a = await tx.select().from(schema.memberships);",
    "const a = await tx.select().from(schema.user);",
    "const a = await tx.select().from(schema.pushSubscriptions);",
    "await tx.update(schema.workspaces).set(x);",
    'import { tasks } from "../db/schema.ts";',
    'import { memberships as m } from "../db/schema.ts";',
    "const { tasks: t } = schema;",
    "const s = schema;",
    'const s = schema["member" + "ships"];',
    String.raw`const a = schema.m\u0065mberships;`,
    "const a = sql`select token_hash from api_tokens`;",
    'const a = sql`(select 1 from tasks t join "user" u on true)`;',
    "const a = sql`(select 1\n  from\n  place_access)`;",
  ])("%s", (line) => expect(addTo("server/tasks.ts", line)).toContain(TABLE));

  it("every one of them", () => {
    const tables = [...source("db/schema.ts").matchAll(/export const (\w+) = pgTable\(\s*"(\w+)"/g)].filter(([, , name]) => PROTECTED_TABLE.test(name!) && name !== "workspaces");
    expect(tables.length).toBeGreaterThan(20);
    expect(tables.map(([, name]) => name).filter((name) => !addTo("server/tasks.ts", `const a = await tx.select().from(schema.${name});`).includes(TABLE))).toEqual([]);
    expect(tables.map(([, , name]) => name).filter((name) => !addTo("server/tasks.ts", `const a = sql\`(select 1 from "${name}")\`;`).includes(TABLE))).toEqual([]);
  });

  it("a line about them can't go", () => expect(edit("server/pushSend.ts", /^.*schema\.session\b.*\n/m, "")).toContain(TABLE_LINE));
  it("other tables pass", () => expect(addTo("server/tasks.ts", "const a = await tx.select({ n: sql`count(*)::int` }).from(schema.tasks);\nawait tx.insert(schema.comments).values(x);")).toEqual([]));
});

describe("raw SQL", () => {
  it.each([
    "await tx.execute(q);",
    'const a = sql.raw("x");',
    "await getPool().query(x);",
    'import pg from "pg";',
    "const a = sql`update tasks set name = ${x}`;",
    "const a = sql`insert\n  into tasks values (1)`;",
    "const a = sql`DELETE FROM ${schema.tasks}`;",
  ])("%s", (line) => expect(addTo("server/tasks.ts", line)).toContain(SQL));
  it("a part of a query passes", () => expect(addTo("server/tasks.ts", "const a = sql`${schema.tasks.position} + 1`;")).toEqual([]));
});

describe("deleting for good", () => {
  it.each(["await tx.delete(schema.tasks);", "await tx\n  .delete(schema.tasks)\n  .where(x);", 'await tx["delete"](schema.tasks);', "const { delete: gone } = tx;"])("new: %s", (line) => expect(addTo("server/tasks.ts", line)).toContain(DELETE));
  it("a changed condition, also lines below", () => {
    expect(edit("server/sprints.ts", "tx.delete(schema.sprints).where(eq(schema.sprints.id, input.id))", "tx.delete(schema.sprints)")).toContain(DELETE);
    expect(edit("server/sprints.ts", /(\.delete\(schema\.leaveDays\)\n\s*)\.where\(.*\)/, ".delete(schema.leaveDays)")).toContain(DELETE);
  });
  it("only in server code: a list in the browser may lose an entry", () => expect(addTo("lib/store.ts", "map.delete(id);")).toEqual([]));
});

describe("the environment", () => {
  it.each(["const { env } = process;", 'const a = process["env"];', "const p = process;", "const a = process?.env;", "const a = globalThis.process.env;"])("%s", (line) => expect(addTo("server/tasks.ts", line)).toEqual(["new process.env"]));
});

describe("a file made to be slow", () => {
  it.each([["with/*", "ui/a.ts"], ["require/*", "server/a.ts"], ["canTask(", "server/a.ts"], ["return {", "server/a.ts"], ["`${", "server/a.ts"], ["with/**/", "ui/a.ts"], ["import a", "lib/a.ts"]])("%s", (part, file) => {
    const start = performance.now();
    const line = `${part}\n`;
    expect(reasons(file, undefined, line.repeat(1_000_000 / line.length))).toEqual(["too large or too odd to check"]);
    reasons(file, undefined, line.repeat(200_000 / line.length));
    reasons(file, undefined, part.repeat(200_000 / part.length));
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 60_000);
});
