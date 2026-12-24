// The GitHub client against a local fake. No call leaves this machine, and the
// key is made here for this run of the tests.
import { generateKeyPairSync, verify } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clean, cleanTitle, codeOf, createGitHub, GitHubError, type GitHub } from "../src/github.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const REPO = "acme/app";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const settings = { appId: "1234", keyPem: PEM, repos: [REPO], approvers: [{ login: "alice", id: 7 }, { login: "bob", id: 8 }] };

type Seen = { method: string; path: string; auth: string; body: unknown };
type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };

let server: Server;
let base: string;
let seen: Seen[];
let kept: string[];
let clock: number;
let issued: number;
let answer: (seen: Seen) => Answer | undefined;
let github: GitHub;

beforeEach(async () => {
  seen = [];
  kept = [];
  clock = Date.parse("2026-01-01T00:00:00Z");
  issued = 0;
  answer = () => undefined;
  server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const call = { method: req.method!, path: req.url!, auth: req.headers.authorization ?? "", body: body ? JSON.parse(body) : undefined };
    seen.push(call);
    const own = answer(call) ?? usual(call);
    res.writeHead(own.status ?? 200, { "content-type": "application/json", ...own.headers });
    res.end(typeof own.body === "string" ? own.body : JSON.stringify(own.body ?? {}));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  github = createGitHub({ settings, redactor: { keep: (secret) => kept.push(secret) }, api: base, now: () => clock });
});
afterEach(() => new Promise((done) => server.close(done)));

function usual(call: Seen): Answer {
  if (call.path === `/repos/${REPO}/installation`) return { body: { id: 55 } };
  if (call.path === "/app/installations/55/access_tokens") return { status: 201, body: { token: `ghs_token${++issued}abcdefgh`, expires_at: new Date(clock + 3_600_000).toISOString() } };
  if (call.path === "/app") return { body: { slug: "tasky-runner" } };
  return { body: {} };
}
const calls = (part: string) => seen.filter((c) => c.path.includes(part));
const failure = async (promise: Promise<unknown>) => (await promise.then(() => Promise.reject(new Error("did not fail")), (e: unknown) => e)) as GitHubError;

describe("signing in", () => {
  it("signs a short-lived token of the App with its key", async () => {
    await github.pull(REPO, 3);
    const jwt = seen[0].auth.replace("Bearer ", "");
    const [head, claims, signature] = jwt.split(".");
    const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
    expect(read(head)).toEqual({ alg: "RS256", typ: "JWT" });
    const now = clock / 1000;
    expect(read(claims)).toEqual({ iss: "1234", iat: now - 60, exp: now + 540 });
    expect(verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("asks for a token of this repository only, and uses it", async () => {
    await github.pull(REPO, 3);
    expect(calls("access_tokens")[0].body).toEqual({ repositories: ["app"] });
    expect(seen.at(-1)).toMatchObject({ path: `/repos/${REPO}/pulls/3`, auth: "Bearer ghs_token1abcdefgh" });
    expect(await github.token(REPO)).toBe("ghs_token1abcdefgh");
    expect(kept).toEqual(["ghs_token1abcdefgh"]);
  });

  it("renews the token 5 minutes before its end, not sooner", async () => {
    await github.token(REPO);
    clock += 55 * 60_000 - 1;
    expect(await github.token(REPO)).toBe("ghs_token1abcdefgh");
    clock += 1;
    expect(await github.token(REPO)).toBe("ghs_token2abcdefgh");
    expect(kept).toHaveLength(2);
  });

  it("asks once for calls at the same time", async () => {
    await Promise.all([github.pull(REPO, 1), github.pull(REPO, 2)]);
    expect(issued).toBe(1);
  });

  it("gets a new token once when GitHub refuses the one it has", async () => {
    answer = (c) => (c.auth.includes("token1") ? { status: 401, body: { message: "Bad credentials" } } : undefined);
    await github.pull(REPO, 3);
    expect(issued).toBe(2);
    answer = (c) => (c.path.includes("/pulls/") ? { status: 401 } : undefined);
    expect(await failure(github.pull(REPO, 3))).toMatchObject({ status: 401, passing: false });
    expect(issued).toBe(3);
  });

  it("tries again after a failed sign-in", async () => {
    answer = (c) => (c.path.includes("installation") ? { status: 500 } : undefined);
    expect(await failure(github.pull(REPO, 3))).toMatchObject({ passing: true });
    answer = () => undefined;
    await github.pull(REPO, 3);
  });

  it("knows the App's name in the history", async () => {
    expect(await github.botLogin()).toBe("tasky-runner[bot]");
    expect(seen[0].auth).toMatch(/^Bearer eyJ/);
  });
});

describe("the allowlist", () => {
  it.each(["acme/other", "other/app", "acme/app/../other", "acme/app?x=1", ""])("never calls GitHub for %j", async (repo) => {
    for (const call of [
      () => github.token(repo),
      () => github.pull(repo, 1),
      () => github.createPull(repo, { head: "tasky/a-1", title: "t", body: "b" }),
      () => github.merge(repo, 1, { sha: SHA, title: "t", message: "m" }),
      () => github.rules(repo),
      () => github.jobLog(repo, 1),
    ])
      expect((await failure(call())).message).toContain("REPO_ALLOWLIST");
    expect(seen).toEqual([]);
  });

  it("does not tell capitals apart, as GitHub does not", async () => {
    await github.pull("Acme/App", 1);
  });
});

describe("failures", () => {
  it.each([
    ["500", { status: 500 }],
    ["502 from a proxy, with no JSON", { status: 502, body: "<html>" }],
    ["408", { status: 408 }],
    ["429", { status: 429 }],
    ["a used-up rate limit", { status: 403, headers: { "x-ratelimit-remaining": "0" } }],
    ["retry-after", { status: 403, headers: { "retry-after": "60" } }],
    ["the secondary limit", { status: 403, body: { message: "You have exceeded a secondary rate limit." } }],
    ["a 200 that is not JSON", { status: 200, body: "<html>sign in" }],
  ] as [string, Answer][])("takes %s for passing", async (_, own) => {
    answer = (c) => (c.path.includes("/pulls/") ? own : undefined);
    expect(await failure(github.pull(REPO, 3))).toMatchObject({ passing: true, status: own.status });
  });

  it.each([301, 403, 404, 405, 409, 422])("takes %i for a refusal for good", async (status) => {
    answer = (c) => (c.path.includes("/pulls/") ? { status, body: { message: "Nope", errors: [{ message: "because" }] } } : undefined);
    const error = await failure(github.merge(REPO, 3, { sha: SHA, title: "t", message: "m" }));
    expect(error).toBeInstanceOf(GitHubError);
    expect(error).toMatchObject({ passing: false, status });
    expect(error.message).toContain("Nope; because");
  });

  it("takes a network failure for passing", async () => {
    const dead = createGitHub({ settings, redactor: { keep() {} }, api: "http://127.0.0.1:1" });
    expect(await failure(dead.pull(REPO, 3))).toMatchObject({ passing: true, status: 0 });
  });

  it("gives a call up after 30 seconds", async () => {
    const hanging = createGitHub({ settings, redactor: { keep() {} }, api: base, timeout: 20 });
    server.removeAllListeners("request").on("request", () => {});
    expect(await failure(hanging.pull(REPO, 3))).toMatchObject({ passing: true, status: 0 });
    server.closeAllConnections();
  });

  it("never puts a token or the key into an error", async () => {
    answer = (c) => (c.path.includes("/pulls/") ? { status: 422, body: { message: `bad ${c.auth} ${PEM.split("\n")[1]}` } } : undefined);
    const error = await failure(github.pull(REPO, 3));
    const whole = `${error.message} ${error.stack} ${JSON.stringify(error)}`;
    expect(whole).not.toContain("ghs_token1");
    expect(whole).not.toContain(PEM.split("\n")[1]);
  });
});

describe("lists", () => {
  it("reads all pages", async () => {
    answer = (c) => {
      if (!c.path.includes("/reviews")) return;
      const page = Number(new URL(c.path, base).searchParams.get("page") ?? 1);
      return { body: [{ id: page }], headers: page < 3 ? ({ link: `<${base}/repos/${REPO}/pulls/3/reviews?per_page=100&page=${page + 1}>; rel="next"` } as Record<string, string>) : {} };
    };
    expect((await github.reviews(REPO, 3)).map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("reads all pages of a list inside an object", async () => {
    answer = (c) => {
      if (!c.path.includes("check-runs")) return;
      const second = c.path.includes("page=2");
      return { body: { total_count: 2, check_runs: [{ id: second ? 2 : 1 }] }, headers: second ? undefined : { link: `<${base}/repos/${REPO}/commits/abc/check-runs?page=2>; rel="next"` } };
    };
    expect((await github.checkRuns(REPO, "abc")).map((r) => r.id)).toEqual([1, 2]);
  });

  it("never follows a next page to another host", async () => {
    answer = (c) => (c.path.includes("/reviews") ? { body: [], headers: { link: '<http://other.invalid/x>; rel="next"' } } : undefined);
    expect(await failure(github.reviews(REPO, 3))).toMatchObject({ passing: false });
  });
});

describe("a job's log", () => {
  it("follows the redirect without the token and keeps the end", async () => {
    answer = (c) => {
      if (c.path.endsWith("/logs")) return { status: 302, headers: { location: `${base}/signed` } };
      if (c.path === "/signed") return { body: `${"x".repeat(300_000)}the end` };
    };
    const log = await github.jobLog(REPO, 9);
    expect(log.endsWith("the end")).toBe(true);
    expect(log.length).toBe(100_000);
    expect(calls("/signed")[0].auth).toBe("");
  });
});

describe("answers that are no success", () => {
  it.each([
    ["pull", (g: GitHub) => g.pull(REPO, 3)],
    ["merge", (g: GitHub) => g.merge(REPO, 3, { sha: SHA, title: "t", message: "m" })],
    ["rerun", (g: GitHub) => g.rerunFailedJobs(REPO, 3)],
  ] as [string, (g: GitHub) => Promise<unknown>][])("a redirect fails a %s", async (_, call) => {
    answer = (c) => (/pulls|rerun/.test(c.path) ? { status: 302, headers: { location: `${base}/elsewhere` } } : undefined);
    expect(await failure(call(github))).toMatchObject({ status: 302, passing: false });
  });

  it("an empty answer is no merge", async () => {
    answer = (c) => (c.path.includes("/merge") ? { status: 200, body: "" } : undefined);
    expect(await failure(github.merge(REPO, 3, { sha: SHA, title: "t", message: "m" }))).toMatchObject({ passing: true });
  });

  it.each([undefined, "", "abc", "main", `${SHA}0`])("never merges without the exact commit: %j", async (sha) => {
    expect(await failure(github.merge(REPO, 3, { sha: sha as string, title: "t", message: "m" }))).toMatchObject({ passing: false });
    expect(seen).toEqual([]);
  });

  it.each([
    ["retry-after", { status: 429, headers: { "retry-after": "90" } }, 90_000],
    ["a used-up limit", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.parse("2026-01-01T00:02:00Z") / 1000) } }, 120_000],
    ["no hint", { status: 500 }, undefined],
  ] as [string, Answer, number | undefined][])("says how long to wait after %s", async (_, own, wait) => {
    answer = (c) => (c.path.includes("/pulls/") ? own : undefined);
    expect((await failure(github.pull(REPO, 3))).retryAfter).toBe(wait);
  });

  it("takes a failure at the log's address for passing: asking again gives a new one", async () => {
    answer = (c) => {
      if (c.path.endsWith("/logs")) return { status: 302, headers: { location: `${base}/signed` } };
      if (c.path === "/signed") return { status: 403 };
    };
    expect(await failure(github.jobLog(REPO, 9))).toMatchObject({ passing: true, status: 403 });
  });

  it("reads a log at no address that is not https", async () => {
    answer = (c) => (c.path.endsWith("/logs") ? { status: 302, headers: { location: "http://other.invalid/log" } } : undefined);
    const error = await failure(github.jobLog(REPO, 9));
    expect(error).toMatchObject({ passing: false });
    expect(error.message).toContain("no address");
  });

  it("does not cut a long list short", async () => {
    let page = 1;
    answer = (c) => (c.path.includes("/reviews") ? { body: [], headers: { link: `<${base}/repos/${REPO}/pulls/3/reviews?page=${++page}>; rel="next"` } } : undefined);
    expect(await failure(github.reviews(REPO, 3))).toMatchObject({ passing: false });
    expect(calls("/reviews")).toHaveLength(30);
  });

  it("does not take what is no list for an empty one", async () => {
    answer = (c) => (c.path.includes("/reviews") ? { body: { message: "?" } } : undefined);
    expect(await failure(github.reviews(REPO, 3))).toMatchObject({ passing: true });
  });

  it("limits how long a text can be", async () => {
    await github.comment(REPO, 3, "x".repeat(100_000));
    expect((seen.at(-1)!.body as { body: string }).body).toHaveLength(65_000);
  });
});

describe("what is sent", () => {
  const dirty = "fixes #12 [skip ci] @alice";
  const tidy = "fixes issue 12 (skip ci) alice";

  it("cleans titles and texts", async () => {
    await github.createPull(REPO, { head: "tasky/a-1", title: `${dirty}\nmore`, body: dirty });
    await github.updatePull(REPO, 3, { title: dirty, body: dirty });
    await github.updatePull(REPO, 3, { state: "closed" });
    await github.merge(REPO, 3, { sha: SHA, title: dirty, message: dirty });
    await github.comment(REPO, 3, dirty);
    await github.comment(REPO, 3, dirty, { approvers: true });
    expect(seen.filter((c) => c.method !== "GET" && !c.path.includes("access_tokens")).map((c) => [c.method, c.path.replace(`/repos/${REPO}`, ""), c.body])).toEqual([
      ["POST", "/pulls", { head: "tasky/a-1", base: "main", title: `${tidy} more`, body: tidy }],
      ["PATCH", "/pulls/3", { title: tidy, body: tidy }],
      ["PATCH", "/pulls/3", { state: "closed" }],
      ["PUT", "/pulls/3/merge", { sha: SHA, merge_method: "squash", commit_title: tidy, commit_message: tidy }],
      ["POST", "/issues/3/comments", { body: tidy }],
      ["POST", "/issues/3/comments", { body: `@alice @bob\n\n${tidy}` }],
    ]);
  });

  it("always passes a title and a message to the merge", async () => {
    await github.merge(REPO, 3, { sha: SHA, title: "", message: "" });
    expect(seen.at(-1)!.body).toMatchObject({ commit_title: "Change", commit_message: "" });
  });
});

it("gives each change a code of its own that is easy to type, and that needs the key", () => {
  const codes = Array.from({ length: 2000 }, (_, i) => github.code(`${i}`));
  expect(new Set(codes).size).toBe(2000);
  // Nothing that looks like another one: 0 O Q, 1 I L, 2 Z, 5 S, 6 G, 8 B, U V.
  for (const code of codes) expect(code).toMatch(/^[3479CDFGHJKMNPRTVWXY]{8}$/);
  expect(github.code("1")).toBe(codes[1]);
  expect(codeOf("another key", "1")).not.toBe(codes[1]);
});

describe("the calls", () => {
  it.each([
    ["pulls of a branch", (g: GitHub) => g.pulls(REPO, "tasky/a-1"), "GET", `/pulls?head=acme%3Atasky%2Fa-1&base=main&state=all&per_page=100`],
    ["review comments", (g: GitHub) => g.reviewComments(REPO, 3), "GET", "/pulls/3/comments?per_page=100"],
    ["comments", (g: GitHub) => g.comments(REPO, 3), "GET", "/issues/3/comments?per_page=100"],
    ["workflow runs of a commit", (g: GitHub) => g.workflowRuns(REPO, { head_sha: "abc" }), "GET", "/actions/runs?head_sha=abc&per_page=100"],
    ["jobs", (g: GitHub) => g.jobs(REPO, 4), "GET", "/actions/runs/4/jobs?filter=latest&per_page=100"],
    ["failed jobs again", (g: GitHub) => g.rerunFailedJobs(REPO, 4), "POST", "/actions/runs/4/rerun-failed-jobs"],
    ["rules of main", (g: GitHub) => g.rules(REPO), "GET", "/rules/branches/main?per_page=100"],
    ["a ruleset", (g: GitHub) => g.ruleset(REPO, 5), "GET", "/rulesets/5"],
    ["an environment", (g: GitHub) => g.environment(REPO, "test"), "GET", "/environments/test"],
    ["its branches", (g: GitHub) => g.environmentBranches(REPO, "test"), "GET", "/environments/test/deployment-branch-policies?per_page=100"],
  ] as [string, (g: GitHub) => Promise<unknown>, string, string][])("%s", async (_, call, method, path) => {
    answer = (c) => {
      if (c.path.includes("installation")) return;
      if (c.path.includes("/actions/runs?")) return { body: { workflow_runs: [] } };
      if (c.path.includes("/jobs")) return { body: { jobs: [] } };
      if (c.path.includes("policies")) return { body: { branch_policies: [] } };
      if (c.path.includes("?")) return { body: [] };
    };
    await call(github);
    expect(seen.at(-1)).toMatchObject({ method, path: `/repos/${REPO}${path}` });
  });
});

describe("cleaning", () => {
  const MARKERS = /\[(skip ci|ci skip|no ci|skip actions|actions skip)\]|skip-checks: ?true/i;

  it.each(["[skip @ci]", "[@skip ci]", "skip-@checks: true", "[skip &#64;ci]", "[skip \u200bci]", "[skip <!--ci]", "skip-checks\u0000: true"])("does not make a marker out of %j", (text) => {
    expect(clean(text)).not.toMatch(MARKERS);
  });

  it.each(["&#64;alice", "&#x40;alice", "&commat;alice", "@\u200balice"])("removes the mention written as %j", (text) => {
    expect(clean(text)).toBe("alice");
  });

  it.each(["fixes <https://github.com/acme/app/issues/5>", "fixes &#35;5", "fixes &num;5", "fixes https://www.github.com/acme/app/issues/5"])("keeps %j from closing an issue", (text) => {
    expect(clean(text)).toBe("fixes issue 5");
  });

  it("removes what hides text or turns it around", () => {
    expect(clean("a\u202e b\u2066 c\u0007\r\n<!-<!--- d")).toBe("a b c\n d");
  });

  it.each(["[skip ci]", "[ci skip]", "[no ci]", "[skip actions]", "[actions skip]", "[SKIP CI]", "[ skip  ci ]", "[skip-ci]", "skip-checks: true", "skip-checks:true"])("takes the force out of %j", (word) => {
    expect(clean(`a ${word} b`)).not.toMatch(/\[\s*(skip|no|ci|actions)[\s_-]*(ci|actions|skip)\s*\]|skip-checks\s*:\s*true/i);
  });

  it.each([
    ["@alice", "alice"],
    ["(@acme/team)", "(acme/team)"],
    ["@@alice", "alice"],
    ["hi,@alice", "hi,alice"],
    ["mail a@example.com", "mail a@example.com"],
  ])("removes the mention in %j", (from, to) => expect(clean(from)).toBe(to));

  it.each(["close", "Closes", "closed", "fix", "Fixes", "fixed", "resolve", "resolves", "RESOLVED"])("keeps %s from closing an issue", (word) => {
    for (const ref of ["#5", ": #5", " acme/app#5", " GH-5", " https://github.com/acme/app/issues/5"]) {
      const out = clean(`${word}${ref.startsWith(":") ? "" : " "}${ref.trim()} done`);
      expect(out).toContain("issue 5");
      expect(out).not.toMatch(/#5|GH-5|\/issues\//);
    }
  });

  it("leaves ordinary text alone", () => {
    const text = "fix: warn before #5\n\nSee issue #5, the CI and `a[0]`. Fixed width.";
    expect(clean(text)).toBe(text);
  });

  it("is quick on a long row of separators, and still finds what follows it", () => {
    const at = Date.now();
    clean(`fix${"_".repeat(60_000)}`);
    expect(Date.now() - at).toBeLessThan(500);
    expect(clean(`fixes${" ".repeat(50)}#12`)).not.toContain("#12");
  });

  it("makes a title one short line", () => {
    expect(cleanTitle("  a\n\nb  ")).toBe("a b");
    expect(cleanTitle("x".repeat(400))).toHaveLength(200);
    expect(cleanTitle(`${"x".repeat(199)}\u{1f600}tail`)).toBe(`${"x".repeat(199)}\u{1f600}`);
    expect(cleanTitle("   ")).toBe("Change");
    expect(cleanTitle("<!-- &#64;")).toBe("Change");
  });
});
