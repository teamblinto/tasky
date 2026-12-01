// The prototype runner for the parity harness.
//
//   node parity/prototype.mjs prepare   build the prototype once
//   node parity/prototype.mjs serve     prepare, then `next start` on PROTOTYPE_PORT (3200)
//
// The prototype (read-only spec) is the vendor/tasky-app submodule pinned to
// PROTOTYPE_COMMIT. It is never built in place: the commit is exported with
// `git archive` into .parity/prototype, which is installed (npm ci) and
// built there. A marker file skips the work when that build is current.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export const PROTOTYPE_COMMIT = "07e43a7";
const root = path.resolve(import.meta.dirname, "..");
const submodule = path.join(root, "vendor/tasky-app");
const dir = path.join(root, ".parity/prototype");
const marker = path.join(dir, ".parity-built");
const port = process.env.PROTOTYPE_PORT || "3200";

// shell on Windows: npm/npx are .cmd shims there.
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32", ...opts });

function prepare() {
  if (existsSync(marker) && readFileSync(marker, "utf8").trim() === PROTOTYPE_COMMIT) return;
  const head = execFileSync("git", ["-C", submodule, "rev-parse", "--short=7", "HEAD"], { encoding: "utf8" }).trim();
  if (head !== PROTOTYPE_COMMIT) throw new Error(`vendor/tasky-app is at ${head}, expected ${PROTOTYPE_COMMIT}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const archive = execFileSync("git", ["-C", submodule, "archive", "--format=tar", PROTOTYPE_COMMIT], { maxBuffer: 1 << 30 });
  execFileSync("tar", ["-x", "-C", dir], { input: archive });
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };
  // No install scripts: the build needs none (wrangler/workerd are deploy tools).
  run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, env });
  run("npx", ["--no-install", "next", "build"], { cwd: dir, env });
  writeFileSync(marker, PROTOTYPE_COMMIT + "\n");
}

const command = process.argv[2];
if (command === "prepare") prepare();
else if (command === "serve") {
  prepare();
  const child = spawn("npx", ["--no-install", "next", "start", "-p", port], {
    cwd: dir,
    shell: process.platform === "win32",
    stdio: "inherit",
    env: { ...process.env, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
  });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  console.error("usage: node parity/prototype.mjs prepare|serve");
  process.exit(2);
}
