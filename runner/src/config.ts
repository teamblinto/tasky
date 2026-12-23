// The runner's settings, all from the environment. Anything that would make a
// run unsafe or unable to work stops the start. A message names the variable
// and never repeats its value: it may be a key or a token.

import { createPrivateKey } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export type GitHubSettings = {
  appId: string;
  /** The key itself, read once. */
  keyPem: string;
  /** `owner/name` in lower case. No other repository is ever called. */
  repos: string[];
  /** Whose approval on GitHub counts, by `id`; `login` is for mentions. */
  approvers: { login: string; id: number }[];
};

export type Config = {
  url: string;
  token: string;
  maxRuns: number;
  webDomains: string[];
  runMemoryMax: string;
  /** Unset: no repository work, as before. */
  github?: GitHubSettings;
};

/** Each would sign Claude in as someone other than the server's own login, or send it elsewhere. */
const OTHER_LOGIN = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];
const BREAKS_REMOTE_CONTROL = ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_DISABLE_FEATURE_FLAGS", "DISABLE_GROWTHBOOK"];

export function loadConfig(env: NodeJS.ProcessEnv, system = { uid: process.getuid?.(), node: process.versions.node, home: homedir() }): Config {
  if (system.uid === 0) throw new Error("The runner must not run as root. Give it a user of its own.");
  const [major, minor] = system.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 18)) throw new Error(`The runner needs Node 22.18 or later, this is ${system.node}.`);
  // Set at all, also to nothing.
  for (const name of OTHER_LOGIN) if (env[name] !== undefined) throw new Error(`Unset ${name}: runs use the Claude login of this user only.`);
  for (const name of BREAKS_REMOTE_CONTROL) if (env[name] !== undefined) throw new Error(`Unset ${name}: it breaks Remote Control.`);

  const token = env.RUNNER_TOKEN ?? "";
  if (!/^tskr_[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("RUNNER_TOKEN must be set to the runner's token: tskr_ and 43 characters.");

  const maxRuns = Number(env.MAX_RUNS || 2);
  if (!Number.isInteger(maxRuns) || maxRuns < 1 || maxRuns > 10) throw new Error("MAX_RUNS must be a whole number from 1 to 10.");

  const webDomains = (env.WEB_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  // A name never ends in a number, so no IP address gets through.
  const domain = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,}|xn--[a-z0-9-]+)$/;
  if (!webDomains.every((d) => domain.test(d))) throw new Error("WEB_ALLOWED_DOMAINS must be domain names separated by commas, such as example.com.");

  const runMemoryMax = env.RUN_MEMORY_MAX || "2G";
  if (!/^[1-9]\d*[KMGT]?$/.test(runMemoryMax)) throw new Error("RUN_MEMORY_MAX must be a size such as 2G or 512M.");

  const github = githubSettings(env, system.home);
  return { url: taskyUrl(env.TASKY_URL), token, maxRuns, webDomains, runMemoryMax, ...(github && { github }) };
}

const GITHUB = ["GITHUB_APP_ID", "GITHUB_APP_KEY_FILE", "REPO_ALLOWLIST", "REPO_APPROVERS"] as const;

function githubSettings(env: NodeJS.ProcessEnv, home: string): GitHubSettings | undefined {
  const unset = GITHUB.filter((name) => !env[name]);
  if (unset.length === GITHUB.length) return undefined;
  if (unset.length) throw new Error(`Set ${unset.join(", ")} too, or none of ${GITHUB.join(", ")}.`);
  const [appId, keyFile, allowlist, approverList] = GITHUB.map((name) => env[name]!);
  const items = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);

  if (!/^[1-9]\d*$/.test(appId)) throw new Error("GITHUB_APP_ID must be the App's id, a number.");
  const repos = items(allowlist);
  if (!repos.length || !repos.every((r) => /^[A-Za-z0-9-]+\/(?!\.\.?$)[A-Za-z0-9._-]+$/.test(r))) throw new Error("REPO_ALLOWLIST must be repositories as owner/name, separated by commas.");
  const approvers = items(approverList).map((item) => {
    const [, login, id] = /^([A-Za-z0-9-]+):([1-9]\d*)$/.exec(item) ?? [];
    if (!login) throw new Error("REPO_APPROVERS must be login:id of GitHub users, separated by commas.");
    return { login, id: Number(id) };
  });
  if (!approvers.length) throw new Error("REPO_APPROVERS must name somebody.");
  // GitHub doesn't tell capitals apart.
  return { appId, keyPem: readKey(keyFile, home), repos: repos.map((r) => r.toLowerCase()), approvers };
}

/** No message of this quotes the path or what is in the file. */
function readKey(file: string, home: string): string {
  let pem: string;
  let hidden = false;
  try {
    const stat = statSync(file);
    // Windows has no such modes; the runner itself runs on Linux.
    if (process.platform !== "win32" && stat.mode & 0o077) throw new Error("open");
    pem = readFileSync(file, "utf8");
    if (createPrivateKey(pem).asymmetricKeyType !== "rsa") throw new Error("type");
    // The sandbox of a run hides the home folder, but not the run's own folders in these two.
    const within = (folder: string) => existsSync(folder) && realpathSync(file).startsWith(realpathSync(folder) + path.sep);
    hidden = within(home) && !["projects", "git"].some((name) => within(path.join(home, name)));
  } catch (error) {
    if ((error as Error).message === "open") throw new Error("GITHUB_APP_KEY_FILE can be read or written by others: chmod 600 it.");
    throw new Error("GITHUB_APP_KEY_FILE must be a file with the App's private key, readable by the runner.");
  }
  if (!hidden) throw new Error("GITHUB_APP_KEY_FILE must be in the home folder of the runner's user, and not in projects/ or git/ there: a run's commands could read it.");
  return pem;
}

function taskyUrl(value: string | undefined): string {
  const url = value && URL.canParse(value) ? new URL(value) : null;
  // The token goes with every call: in the clear only within this machine.
  const safe = url && (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)));
  if (!url || !safe || url.username || url.password || /[?#]/.test(url.href)) {
    throw new Error("TASKY_URL must be Tasky's https address (http only for localhost or 127.0.0.1), with no user, password or query.");
  }
  return url.href.replace(/\/+$/, "");
}
