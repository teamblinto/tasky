// The merge gate and the approval, with a real git: whatever isn't certain says no.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approval, gate } from "../src/gate.ts";
import { GitHubError } from "../src/github.ts";
import { GitError, type Repo } from "../src/repo.ts";
import { REQUIRED_CHECKS } from "../src/ship.ts";
import { BOB, EVE, NAME, never, reviewRun, rulesOfMain, SECRET, world, type World } from "./fake-github.ts";

const BRANCH = "tasky/task123456-1";
const ANN = { id: 9, login: "ann" };
let w: World;
let repo: Repo;
let ready: string;
beforeEach(async () => {
  w = world();
  w.open({ "ui/a.ts": "export const a = 2;\nexport const b = 2;\n" });
  repo = w.clone();
  ready = w.headOf(BRANCH);
  await repo.fetch("t");
});
afterEach(() => w.close());

const pass = (more: object = {}) => gate({ github: w.github, repo, name: NAME, number: 1, approvers: [BOB, ANN], branch: BRANCH, ready, fetch: () => repo.fetch("t"), ...more });
/** Makes the change risky. */
async function risky(files: Record<string, string> = { "runner/x.ts": "x\n" }) {
  ready = w.push(BRANCH, files);
  await repo.fetch("t");
}

it("lets an ordinary, reviewed and green change through", async () => {
  expect(await pass()).toMatchObject({ is: "open", pull: { number: 1 } });
});

describe("each rule alone holds it back", () => {
  it.each<[string, () => unknown]>([
    ["1: it is closed", () => (w.pulls[0].state = "closed")],
    ["1: someone else made it", () => (w.pulls[0].user = EVE)],
    ["1: it comes from a fork", () => (w.pulls[0].head.repo = { full_name: "eve/app" })],
    ["1: its repository is gone", () => (w.pulls[0].head.repo = null)],
    ["1: it goes to another branch", () => (w.pulls[0].base.ref = "other")],
    ["1: it comes from another branch", () => { w.push("tasky/other12345-1", {"ui/b.ts": "1\n"}, "main"); w.pulls[0].head.ref = "tasky/other12345-1"; }],
    ["1: it comes from another branch with the same commit", () => { w.git(`${w.root}/seed`, "push", "--quiet", "origin", `${ready}:refs/heads/tasky/other12345-1`); w.pulls[0].head.ref = "tasky/other12345-1"; }],
    ["2: the head is another commit", () => w.push(BRANCH, { "ui/c.ts": "export {};\n" })],
    ["3: a check failed", () => (w.set.ci = () => "failure")],
    ["3: a check isn't finished", () => (w.set.ci = () => null)],
    ["3: a check was skipped", () => (w.set.ci = () => "skipped")],
    ["3: a check is missing", () => (w.set.checks = (all) => all.slice(1))],
    ["3: a check is of another App", () => (w.set.checks = (all) => all.map((c, i) => (i ? c : { ...c, app: { slug: "eve" } })))],
    ["3: a check is of no App", () => (w.set.checks = (all) => all.map((c, i) => (i ? c : { ...c, app: null })))],
    ["3: a newer run of a check failed", () => (w.set.checks = (all) => [{ ...all[0], id: 99, conclusion: "failure" }, ...all])],
    ["3: a newer run of a check is another App's", () => (w.set.checks = (all) => [...all, { ...all[0], id: 99, app: { slug: "eve" } }])],
    ["4: main has a commit that the branch hasn't", () => w.push("main", { "ui/z.ts": "export {};\n" })],
  ])("%s", async (_, act) => {
    act();
    expect(await pass()).toEqual({ is: "again" });
  });

  it("an approval never counts for another commit of a submodule, whatever .gitmodules says", async () => {
    const at = (head: string) => ((ready = head), repo.fetch("t").then(() => repo.checkout(head)));
    await at(w.pushSubmodule(BRANCH, "a".repeat(40)));
    w.review(BOB, "APPROVED");
    expect(await pass()).toMatchObject({ is: "open" });
    await at(w.pushSubmodule(BRANCH, "b".repeat(40)));
    expect(await pass()).toMatchObject({ is: "risky" });
  });

  it("5: another commit of a submodule is risky, whatever .gitmodules says", async () => {
    w.pushSubmodule("main", "a".repeat(40));
    w.git(`${w.root}/seed`, "push", "--quiet", "origin", `:refs/heads/${BRANCH}`);
    w.pushSubmodule(BRANCH, "b".repeat(40), "main");
    ready = w.push(BRANCH, { "ui/a.ts": "export const a = 3;\n" });
    await repo.fetch("t");
    await repo.checkout(ready);
    expect(await pass()).toEqual({ is: "risky", risks: [expect.objectContaining({ file: "lib" })] });
  });

  it("an empty change is never merged, also when it is approved", async () => {
    ready = w.push(BRANCH, { "ui/a.ts": w.inRemote("show", "main:ui/a.ts") + "\n" });
    w.review(BOB, "APPROVED");
    expect(await pass()).toMatchObject({ is: "refused", reason: expect.stringContaining("empty") });
  });

  const checks = () => rulesOfMain()[1].parameters as { strict_required_status_checks_policy: unknown; required_status_checks: { context: string; integration_id?: number }[] };
  it.each<[string, () => unknown, string]>([
    ["no ruleset", () => (w.set.rules = []), "a pull request"],
    ["no rule for a pull request", () => (w.set.rules = rulesOfMain().slice(1)), "a pull request"],
    ["no rule for checks", () => (w.set.rules = rulesOfMain().slice(0, 1)), REQUIRED_CHECKS[0]],
    ["branches may be behind", () => (w.set.rules = [rulesOfMain()[0], { type: "required_status_checks", parameters: { ...checks(), strict_required_status_checks_policy: false } }]), "up to date"],
    ["one check isn't asked for", () => (w.set.rules = [rulesOfMain()[0], { type: "required_status_checks", parameters: { ...checks(), required_status_checks: checks().required_status_checks.slice(0, 2) } }]), REQUIRED_CHECKS[2]],
    ["a check of any App will do", () => (w.set.rules = [rulesOfMain()[0], { type: "required_status_checks", parameters: { ...checks(), required_status_checks: checks().required_status_checks.map(({ context }) => ({ context })) } }]), "GitHub Actions"],
    ["any branch may deploy", () => (w.set.policy = null), "environment"],
    ["protected branches may deploy", () => (w.set.policy = { protected_branches: true, custom_branch_policies: false }), "environment"],
    ["another branch may deploy too", () => w.set.branches.push({ name: "tasky/*", type: "branch" }), "environment"],
    ["a tag called main may deploy", () => (w.set.branches = [{ name: "main", type: "tag" }]), "environment"],
    ["no branch is named", () => (w.set.branches = []), "environment"],
  ])("6: %s, and it says what to set", async (_, act, words) => {
    act();
    expect(await pass()).toEqual({ is: "refused", reason: expect.stringContaining(words) });
  });

  const mapped = (id?: number) => rulesOfMain().map((rule, i) => (i ? { ...rule, ruleset_id: id } : rule));
  it.each<[string, () => unknown]>([
    ["the App may always pass over the rules", () => (w.set.bypass = { 5: "always" })],
    ["it may in pull requests", () => (w.set.bypass = { 5: "pull_requests_only" })],
    ["it may, by a word nobody knows yet", () => (w.set.bypass = { 5: "exempt" })],
    ["GitHub doesn't say whether it may", () => (w.set.bypass = { 5: undefined })],
    ["it may pass over one of two rulesets", () => ((w.set.rules = mapped(6)), (w.set.bypass = { 5: "never", 6: "pull_requests_only" }))],
    ["GitHub says nothing about one of two rulesets", () => ((w.set.rules = mapped(6)), (w.set.bypass = { 5: "never" }))],
    ["GitHub doesn't say which ruleset a rule is from", () => (w.set.rules = mapped())],
  ])("6: %s, and it says what to set", async (_, act) => {
    act();
    expect(await pass()).toEqual({ is: "refused", reason: expect.stringContaining("bypass list") });
  });

  it("6: two rulesets, and the App may pass over neither", async () => {
    w.set.rules = mapped(6);
    w.set.bypass = { 5: "never", 6: "never" };
    expect(await pass()).toMatchObject({ is: "open" });
  });

  it("6: the App may not read a ruleset; without an answer it is no verdict at all", async () => {
    const failing = (status: number, passing: boolean) => ({ github: { ...w.github, ruleset: async () => Promise.reject(new GitHubError(status, passing, `GitHub answered ${status}`)) } });
    expect(await pass(failing(403, false))).toEqual({ is: "refused", reason: expect.stringMatching(/bypass list.*403/) });
    await expect(pass(failing(503, true))).rejects.toThrow();
  });

  it("6: the environment is missing; without an answer it is no verdict at all", async () => {
    const failing = (status: number, passing: boolean) => ({ github: { ...w.github, environment: async () => Promise.reject(new GitHubError(status, passing, "no")) } });
    expect(await pass(failing(404, false))).toMatchObject({ is: "refused" });
    await expect(pass(failing(503, true))).rejects.toThrow();
  });

  it("5: a file that isn't ordinary, with those of the database first", async () => {
    await risky({ "other/x.ts": "x\n", "db/schema.ts": "x\n", "runner/x.ts": "x\n" });
    expect(await pass()).toMatchObject({ is: "risky", risks: [{ file: "db/schema.ts" }, { file: "other/x.ts" }, { file: "runner/x.ts" }] });
  });
  it("5: what an ordinary file holds", async () => {
    await risky({ "ui/x.ts": "export const x = process.env.X;\n" });
    expect(await pass()).toMatchObject({ is: "risky", risks: [{ file: "ui/x.ts", reason: expect.stringContaining("process.env") }] });
  });
  it.each(["diff", "cat-file"])("5: git %s fails, as for one that is too large", async (command) => {
    const broken = { ...repo, git: async (...args: string[]) => (args[0] === command ? Promise.reject(new GitError("maxBuffer")) : repo.git(...args)) };
    expect(await pass({ repo: broken })).toMatchObject({ is: "risky", risks: [{ reason: "the diff can't be read" }] });
  });
});

it("lets an approved change through, by rule 5 and no other", async () => {
  await risky();
  w.review(BOB, "APPROVED");
  expect(await pass()).toMatchObject({ is: "open" });
  w.set.ci = () => "failure";
  expect(await pass()).toEqual({ is: "again" });
});

describe("an approval", () => {
  const on = () => ({ github: w.github, repo, name: NAME, number: 1, approvers: [BOB, ANN] });
  const approved = async () => (await approval(on(), ready)).approved;
  beforeEach(() => risky());

  it.each<[string, boolean, () => unknown]>([
    ["by an approver", true, () => w.review(BOB, "APPROVED")],
    ["by an approver with a new name", true, () => w.review({ ...BOB, login: "robert" }, "APPROVED")],
    ["by nobody", false, () => {}],
    ["by someone else", false, () => w.review(EVE, "APPROVED")],
    ["by someone else with the approver's name", false, () => w.review({ id: 99, login: "bob" }, "APPROVED")],
    ["by a deleted account", false, () => w.review(null, "APPROVED")],
    ["that was dismissed", false, () => w.review(BOB, "DISMISSED")],
    ["that is only a comment", false, () => w.review(BOB, "COMMENTED")],
    ["that isn't sent yet", false, () => w.review(BOB, "PENDING")],
    ["before a comment", true, () => (w.review(BOB, "APPROVED"), w.review(BOB, "COMMENTED"))],
    ["before a dismissed review", false, () => (w.review(BOB, "APPROVED"), w.review(BOB, "DISMISSED"))],
    ["after a refusal", true, () => (w.review(BOB, "CHANGES_REQUESTED"), w.review(BOB, "APPROVED"))],
    ["before a refusal", false, () => (w.review(BOB, "APPROVED"), w.review(BOB, "CHANGES_REQUESTED"))],
    ["dismissed after a refusal", false, () => (w.review(BOB, "CHANGES_REQUESTED"), w.review(BOB, "DISMISSED"), w.review(ANN, "APPROVED"))],
    ["while another approver refuses", false, () => (w.review(BOB, "APPROVED"), w.review(ANN, "CHANGES_REQUESTED"))],
    ["while someone else refuses", true, () => (w.review(BOB, "APPROVED"), w.review(EVE, "CHANGES_REQUESTED"))],
    ["begun after a refusal that was sent later", false, () => (w.review(BOB, "CHANGES_REQUESTED", { submitted_at: "2026-02-01T00:00:00Z" }), w.review(BOB, "APPROVED"))],
    ["at no known time", false, () => w.review(BOB, "APPROVED", { submitted_at: undefined })],
    ["of a commit that is gone", false, () => w.review(BOB, "APPROVED", { commit_id: "0".repeat(39) + "1" })],
    ["while a refusal is of a commit that is gone", false, () => (w.review(BOB, "APPROVED"), w.review(ANN, "CHANGES_REQUESTED", { commit_id: "0".repeat(39) + "1" }))],
  ])("%s: %s", async (_, yes, act) => {
    act();
    expect(await approved()).toBe(yes);
  });

  it.each<[string, boolean, (code: string) => string]>([
    ["alone", true, (code) => code],
    ["in small letters", true, (code) => code.toLowerCase()],
    ["among other words and lines", true, (code) => `Looks good.\n\n(${code}), thanks!`],
    ["as code", true, (code) => `_\`${code}\`_`],
    ["missing", false, () => ""],
    ["missing, with other words", false, () => "LGTM"],
    ["cut", false, (code) => code.slice(0, -1)],
    ["inside a longer word", false, (code) => `x${code}`],
    ["before more signs", false, (code) => `${code}7`],
    ["in two pieces", false, (code) => `${code.slice(0, 4)} ${code.slice(4)}`],
    ["of another change", false, () => w.github.code("another")],
  ])("with the code %s: %s", async (_, yes, body) => {
    w.review(BOB, "APPROVED", { body: body(w.codeAt()) });
    expect(await approved()).toBe(yes);
  });

  it("without a text at all doesn't count", async () => {
    w.review(BOB, "APPROVED", { body: null as unknown as string });
    expect(await approved()).toBe(false);
  });

  it("doesn't count with the code of an older change, whatever commit GitHub notes", async () => {
    const body = w.codeAt();
    await risky({ "package.json": "{}\n" });
    const { id } = w.review(BOB, "APPROVED", { body });
    expect(w.reviews[0].commit_id).toBe(ready);
    expect(await approval(on(), ready)).toMatchObject({ approved: false, ignored: [{ id }], code: w.codeAt() });
    w.review(BOB, "APPROVED");
    expect(await approval(on(), ready)).toMatchObject({ approved: true, ignored: [] });
  });

  it("without the code isn't told of when it is of an older change: that has had its own question", async () => {
    w.review(BOB, "APPROVED", { body: "" });
    await risky({ "package.json": "{}\n" });
    expect(await approval(on(), ready)).toMatchObject({ approved: false, ignored: [] });
  });

  it("without the code takes back neither an earlier refusal nor an earlier approval's place", async () => {
    w.review(BOB, "CHANGES_REQUESTED");
    w.review(BOB, "APPROVED", { body: "" });
    w.review(ANN, "APPROVED");
    expect(await approved()).toBe(false);
    w.review(BOB, "APPROVED");
    expect(await approved()).toBe(true);
    w.reviews.length = 0;
    w.review(BOB, "APPROVED");
    w.review(BOB, "APPROVED", { body: "" });
    expect(await approved()).toBe(false);
  });

  it("counts for a change whose diff can't be read, by the code of its commit", async () => {
    repo = { ...repo, changeHash: async () => Promise.reject(new GitError("maxBuffer")) };
    w.review(BOB, "APPROVED");
    expect(await approved()).toBe(false);
    w.review(BOB, "APPROVED", { body: w.github.code(ready) });
    expect(await approved()).toBe(true);
  });

  it("without the code keeps an earlier refusal of a commit that is gone in doubt", async () => {
    w.review(BOB, "CHANGES_REQUESTED", { commit_id: "0".repeat(39) + "1" });
    w.review(BOB, "APPROVED", { body: "" });
    w.review(ANN, "APPROVED");
    expect(await approved()).toBe(false);
  });

  it("doesn't count beside a refusal of an older commit while the diff of the head can't be read", async () => {
    const { changeHash } = repo;
    w.review(ANN, "CHANGES_REQUESTED", { commit_id: w.headOf("main") });
    w.review(BOB, "APPROVED", { body: w.github.code(ready) });
    repo = { ...repo, changeHash: async (commit) => (commit === ready ? Promise.reject(new GitError("maxBuffer")) : changeHash(commit)) };
    expect(await approved()).toBe(false);
  });

  it("doesn't count for an older change, nor does a refusal of one", async () => {
    w.review(BOB, "APPROVED");
    const refused = w.review(ANN, "CHANGES_REQUESTED");
    await risky({ "runner/x.ts": "y\n" });
    expect(await approved()).toBe(false);
    w.review(BOB, "APPROVED");
    expect(await approved()).toBe(true);
    refused.commit_id = ready;
    expect(await approved()).toBe(false);
  });

  it("holds when main changed other files, and not when it changed the same", async () => {
    w.push("main", { "runner/x.ts": "1\n2\n3\n4\n5\n6\n7\n8\n9\n" });
    const merge = async () => {
      await repo.fetch("t");
      const { conflicts } = await repo.mergeMain(BRANCH, { name: "r", email: "r@example.com" });
      expect(conflicts).toEqual([]);
      ready = await repo.push(BRANCH, "t");
    };
    w.git(`${w.root}/seed`, "push", "--quiet", "--force", "origin", `main:refs/heads/${BRANCH}`);
    // A change of the last line, of a file that main has too.
    w.push(BRANCH, { "runner/x.ts": "1\n2\n3\n4\n5\n6\n7\n8\nnine\n" }, "main");
    await repo.fetch("t");
    ready = w.headOf(BRANCH);
    w.review(BOB, "APPROVED");
    w.push("main", { "ui/other.ts": "export {};\n" });
    await merge();
    expect(await approved()).toBe(true);
    w.push("main", { "runner/x.ts": "one\n2\n3\n4\n5\n6\n7\n8\n9\n" });
    await merge();
    expect(await approved()).toBe(false);
  });
});

it("keeps a secret out of the reasons a review run gives", async () => {
  w.open({ "ui/a.ts": "x\n" }, { task: "task999999" });
  w.change("task999999");
  const failing = async () => Promise.reject(new GitHubError(403, false, `GitHub answered 403: ${SECRET}`));
  const end = await reviewRun(w, { task: "task999999", github: { pull: failing } }).begin(never());
  expect(end).toMatchObject({ outcome: "blocked", reason: expect.stringContaining("403") });
  expect(JSON.stringify(end)).not.toContain(SECRET);
});
