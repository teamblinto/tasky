// The runner's settings, all from the environment. Anything that would make a
// run unsafe or unable to work stops the start. A message names the variable
// and never repeats its value: it may be a key or a token.

export type Config = {
  url: string;
  token: string;
  maxRuns: number;
  webDomains: string[];
  runMemoryMax: string;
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

export function loadConfig(env: NodeJS.ProcessEnv, system = { uid: process.getuid?.(), node: process.versions.node }): Config {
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

  return { url: taskyUrl(env.TASKY_URL), token, maxRuns, webDomains, runMemoryMax };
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
