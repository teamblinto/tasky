// The calls to GitHub that Phase 3 makes, as the App (docs/ai-workflow-phase3-plan.md).
// Only for repositories on REPO_ALLOWLIST. Nothing is tried again here: the
// error says whether that could help (`passing`), and each step has its own time
// limit. No error holds the key or a token.
//
// What callers must do themselves: remove secrets from a text before it gets
// here, and from a log that comes back.
import { createPrivateKey, sign } from "node:crypto";
import type { GitHubSettings } from "./config.ts";
import { redactor as redactorOf, type Redactor } from "./redact.ts";

const API = "https://api.github.com";
const TIMEOUT = 30_000;
/** A token is renewed this long before its end. */
const RENEW_BEFORE = 5 * 60_000;
/** More of a list than this is an error: a cut list of reviews could hide a refusal. */
const MAX_PAGES = 30;
/** Of a job's log, the end. */
const MAX_LOG = 100_000;
const MAX_TITLE = 200;
/** GitHub's limit for a pull request's text. */
const MAX_TEXT = 65_000;

export class GitHubError extends Error {
  /** 0: no answer. */
  readonly status: number;
  /** Whether the same call can work later. Otherwise it is refused for good. */
  readonly passing: boolean;
  constructor(status: number, passing: boolean, message: string) {
    super(message);
    this.status = status;
    this.passing = passing;
  }
}

/**
 * Claude's words, before they go to GitHub: nothing in them skips CI, mentions
 * somebody or closes an issue.
 */
export function clean(text: string): string {
  return text
    .replace(/\[\s*((?:skip|no)[\s_-]*(?:ci|actions)|(?:ci|actions)[\s_-]*skip)\s*\]/gi, "($1)")
    .replace(/(skip-checks)\s*:\s*(true)/gi, "$1 = $2")
    .replace(/(?<![A-Za-z0-9])@+(?=[A-Za-z0-9])/g, "")
    .replace(/\b(close[sd]?|fix(?:es|ed)?|resolve[sd]?)([\s:*_~`]+)(?:[\w.-]+\/[\w.-]+#|#|GH-|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/)(\d+)/gi, "$1$2issue $3");
}

/** One line, never empty. */
export const cleanTitle = (title: string) => clean(title.replace(/\s+/g, " ").trim()).slice(0, MAX_TITLE) || "Change";
const cleanText = (text: string) => clean(text).slice(0, MAX_TEXT);

export type User = { id: number; login: string };
export type Pull = {
  number: number;
  html_url: string;
  state: "open" | "closed";
  title: string;
  body: string | null;
  user: User;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string; sha: string };
  /** Not in lists; `merged_at` is. */
  merged?: boolean;
  merged_at: string | null;
  merge_commit_sha: string | null;
};
export type Review = { id: number; user: User | null; state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING"; body: string; commit_id: string; submitted_at?: string };
export type ReviewComment = { id: number; pull_request_review_id: number | null; user: User | null; path: string; line: number | null; body: string };
export type CheckRun = { id: number; name: string; status: string; conclusion: string | null; started_at: string | null; app: { slug: string } | null };
export type WorkflowRun = { id: number; name: string; path: string; head_sha: string; head_branch: string | null; event: string; status: string; conclusion: string | null; run_attempt: number; created_at: string };
export type Job = { id: number; name: string; status: string; conclusion: string | null; started_at: string | null; completed_at: string | null };
export type Rule = { type: string; parameters?: Record<string, unknown> };
export type Environment = { deployment_branch_policy: { protected_branches: boolean; custom_branch_policies: boolean } | null };
export type BranchPolicy = { name: string; type?: "branch" | "tag" };

export type GitHub = ReturnType<typeof createGitHub>;

type Call = { method?: "POST" | "PATCH" | "PUT"; body?: unknown };

export function createGitHub(o: {
  settings: GitHubSettings;
  /** Told of every token. */
  redactor: Pick<Redactor, "keep">;
  api?: string;
  now?: () => number;
  timeout?: number;
}) {
  const { settings, redactor, api = API, now = Date.now, timeout = TIMEOUT } = o;
  const key = createPrivateKey(settings.keyPem);
  const allowed = new Set(settings.repos.map((r) => r.toLowerCase()));
  const tokens = new Map<string, Promise<{ token: string; until: number }>>();

  function jwt(): string {
    const at = Math.floor(now() / 1000);
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    // Back a minute for a clock that is ahead; GitHub takes 10 minutes at most.
    const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: settings.appId, iat: at - 60, exp: at + 540 })}`;
    return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url")}`;
  }

  /** One request. A redirect isn't followed: the token would go along. */
  async function send(name: string, url: string, bearer: string | null, c: Call = {}): Promise<{ res: Response; text: string }> {
    const attempt = new AbortController();
    const timer = setTimeout(() => attempt.abort(), timeout);
    let res: Response;
    let text: string;
    try {
      res = await fetch(url, {
        method: c.method ?? "GET",
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "tasky-runner",
          "x-github-api-version": "2022-11-28",
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: c.body === undefined ? undefined : JSON.stringify(c.body),
        redirect: "manual",
        signal: attempt.signal,
      });
      text = await (bearer ? res.text() : tail(res));
    } catch (error) {
      const cause = (error as { cause?: { code?: unknown } }).cause?.code;
      throw new GitHubError(0, true, `GitHub gave no answer to ${name} (${typeof cause === "string" ? cause : (error as Error).name})`);
    } finally {
      clearTimeout(timer);
    }
    if (res.ok || (res.status === 302 && res.headers.has("location"))) return { res, text };
    let said = "";
    try {
      const body = JSON.parse(text) as { message?: string; errors?: ({ message?: string } | string)[] };
      said = [body.message, ...(body.errors ?? []).map((e) => (typeof e === "string" ? e : e.message))].filter(Boolean).join("; ");
    } catch {}
    const passing =
      [408, 429].includes(res.status) || res.status >= 500 || (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after") || /rate limit/i.test(said)));
    const safe = redactorOf([bearer ?? "", ...settings.keyPem.split("\n")])(said).slice(0, 500);
    throw new GitHubError(res.status, passing, `GitHub answered ${res.status} to ${name}${safe ? `: ${safe}` : ""}`);
  }

  function parse<T>(name: string, res: Response, text: string): T {
    try {
      return (text ? JSON.parse(text) : null) as T;
    } catch {
      // A sign-in page or a proxy's.
      throw new GitHubError(res.status, true, `GitHub's answer to ${name} can't be read`);
    }
  }

  function repoPath(repo: string): string {
    if (!allowed.has(repo.toLowerCase())) throw new GitHubError(0, false, "This repository isn't on REPO_ALLOWLIST.");
    return `/repos/${repo}`;
  }

  async function newToken(repo: string): Promise<{ token: string; until: number }> {
    const bearer = jwt();
    const found = await send("installation", `${api}${repoPath(repo)}/installation`, bearer);
    const { id } = parse<{ id: number }>("installation", found.res, found.text);
    const made = await send("access token", `${api}/app/installations/${id}/access_tokens`, bearer, { method: "POST", body: { repositories: [repo.split("/")[1]] } });
    const { token, expires_at } = parse<{ token: string; expires_at: string }>("access token", made.res, made.text);
    redactor.keep(token);
    return { token, until: Date.parse(expires_at) - RENEW_BEFORE };
  }

  /** The repository's token, for git too. */
  async function token(repo: string): Promise<string> {
    repoPath(repo);
    const id = repo.toLowerCase();
    let held = tokens.get(id);
    if (held && (await held).until > now()) return (await held).token;
    // Another call may have asked while this one looked.
    if (tokens.get(id) === held) {
      held = newToken(repo);
      tokens.set(id, held);
      held.catch(() => tokens.delete(id));
    }
    return (await tokens.get(id)!).token;
  }

  /** A call for one repository. `path` begins after its address, or is the next page's whole address. */
  async function request(repo: string, name: string, path: string, c?: Call): Promise<{ res: Response; text: string }> {
    const url = path.startsWith(api) ? path : `${api}${repoPath(repo)}${path}`;
    const used = await token(repo);
    try {
      return await send(name, url, used, c);
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 401) throw error;
      // Revoked before its end. Once with a new one.
      const held = await tokens.get(repo.toLowerCase());
      if (held?.token === used) tokens.delete(repo.toLowerCase());
      return await send(name, url, await token(repo), c);
    }
  }

  async function call<T>(repo: string, name: string, path: string, c?: Call): Promise<T> {
    const { res, text } = await request(repo, name, path, c);
    return parse<T>(name, res, text);
  }

  /** All pages. `field`: where the list is, if the answer is an object. */
  async function list<T>(repo: string, name: string, path: string, field?: string): Promise<T[]> {
    const all: T[] = [];
    let next: string | undefined = `${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    for (let page = 0; next; page++) {
      if (page === MAX_PAGES) throw new GitHubError(0, false, `${name}: more than ${MAX_PAGES} pages`);
      const { res, text } = await request(repo, name, next);
      const body = parse<unknown>(name, res, text);
      const items = field ? (body as Record<string, unknown> | null)?.[field] : body;
      if (!Array.isArray(items)) throw new GitHubError(res.status, true, `GitHub's answer to ${name} can't be read`);
      all.push(...(items as T[]));
      next = /<([^>]*)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1];
      if (next && !next.startsWith(`${api}/`)) throw new GitHubError(res.status, false, `${name}: the next page is at another address`);
    }
    return all;
  }

  const part = encodeURIComponent;
  let bot: string | undefined;

  return {
    token,
    /** The App's name in the history: the author of its pull requests. */
    async botLogin(): Promise<string> {
      if (bot) return bot;
      const { res, text } = await send("app", `${api}/app`, jwt());
      return (bot = `${parse<{ slug: string }>("app", res, text).slug}[bot]`);
    },

    /** Of one branch of this repository to `main`, open and closed. */
    pulls: (repo: string, branch: string) => list<Pull>(repo, "pulls", `/pulls?head=${part(`${repo.split("/")[0]}:${branch}`)}&base=main&state=all`),
    pull: (repo: string, number: number) => call<Pull>(repo, "pull", `/pulls/${number}`),
    createPull: (repo: string, p: { head: string; title: string; body: string }) =>
      call<Pull>(repo, "create pull", "/pulls", { method: "POST", body: { head: p.head, base: "main", title: cleanTitle(p.title), body: cleanText(p.body) } }),
    updatePull: (repo: string, number: number, p: { title?: string; body?: string; state?: "closed" }) =>
      call<Pull>(repo, "update pull", `/pulls/${number}`, {
        method: "PATCH",
        body: { title: p.title === undefined ? undefined : cleanTitle(p.title), body: p.body === undefined ? undefined : cleanText(p.body), state: p.state },
      }),
    /** A squash of exactly `sha`. */
    merge: (repo: string, number: number, p: { sha: string; title: string; message: string }) =>
      call<{ sha: string; merged: boolean }>(repo, "merge", `/pulls/${number}/merge`, {
        method: "PUT",
        body: { sha: p.sha, merge_method: "squash", commit_title: cleanTitle(p.title), commit_message: cleanText(p.message) },
      }),
    /** `approvers`: mentions them under the text. */
    comment: (repo: string, number: number, text: string, to: { approvers?: boolean } = {}) =>
      call<{ id: number }>(repo, "comment", `/issues/${number}/comments`, {
        method: "POST",
        body: { body: `${cleanText(text)}${to.approvers ? `\n\n${settings.approvers.map((a) => `@${a.login}`).join(" ")}` : ""}` },
      }),
    reviews: (repo: string, number: number) => list<Review>(repo, "reviews", `/pulls/${number}/reviews`),
    /** The comments on lines. */
    reviewComments: (repo: string, number: number) => list<ReviewComment>(repo, "review comments", `/pulls/${number}/comments`),

    checkRuns: (repo: string, sha: string) => list<CheckRun>(repo, "check runs", `/commits/${part(sha)}/check-runs`, "check_runs"),
    workflowRuns: (repo: string, by: { head_sha?: string; branch?: string }) => list<WorkflowRun>(repo, "workflow runs", `/actions/runs?${new URLSearchParams(by)}`, "workflow_runs"),
    jobs: (repo: string, runId: number) => list<Job>(repo, "jobs", `/actions/runs/${runId}/jobs?filter=latest`, "jobs"),
    /** The end of one job's log. It is at an address of its own, which gets no token. */
    async jobLog(repo: string, jobId: number): Promise<string> {
      const { res } = await request(repo, "job log", `/actions/jobs/${jobId}/logs`);
      const at = res.headers.get("location");
      if (!at || !(at.startsWith("https:") || at.startsWith(`${api}/`))) throw new GitHubError(res.status, false, "job log: no address to read it at");
      return (await send("job log", at, null)).text;
    },
    rerunFailedJobs: async (repo: string, runId: number): Promise<void> => {
      await request(repo, "rerun", `/actions/runs/${runId}/rerun-failed-jobs`, { method: "POST" });
    },

    /** What GitHub asks of `main`. */
    rules: (repo: string) => list<Rule>(repo, "rules", "/rules/branches/main"),
    environment: (repo: string, name: string) => call<Environment>(repo, "environment", `/environments/${part(name)}`),
    environmentBranches: (repo: string, name: string) => list<BranchPolicy>(repo, "environment branches", `/environments/${part(name)}/deployment-branch-policies`, "branch_policies"),
  };
}

/** The last MAX_LOG characters of an answer, without holding all of it. */
async function tail(res: Response): Promise<string> {
  let kept = "";
  const decoder = new TextDecoder();
  for await (const chunk of res.body ?? []) kept = (kept + decoder.decode(chunk, { stream: true })).slice(-MAX_LOG);
  return (kept + decoder.decode()).slice(-MAX_LOG);
}
