import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const TOKEN = `tskr_${"a".repeat(43)}`;
const base = { TASKY_URL: "https://tasky.example", RUNNER_TOKEN: TOKEN };
const system = { uid: 1000, node: "22.18.0", home: tmpdir() };
const load = (env: Record<string, string> = {}, sys = system) => loadConfig({ ...base, ...env }, sys);

describe("loadConfig", () => {
  it("fills in the defaults", () => {
    expect(load()).toEqual({ url: "https://tasky.example", token: TOKEN, maxRuns: 2, webDomains: [], runMemoryMax: "2G" });
  });

  it("reads the settings", () => {
    const config = load({ TASKY_URL: "https://tasky.example/", MAX_RUNS: "3", WEB_ALLOWED_DOMAINS: " Example.com, docs.example.org ,", RUN_MEMORY_MAX: "512M" });
    expect(config).toMatchObject({ url: "https://tasky.example", maxRuns: 3, webDomains: ["example.com", "docs.example.org"], runMemoryMax: "512M" });
  });

  it("treats an empty optional setting as not set", () => {
    expect(load({ MAX_RUNS: "", WEB_ALLOWED_DOMAINS: "", RUN_MEMORY_MAX: "" })).toMatchObject({ maxRuns: 2, webDomains: [], runMemoryMax: "2G" });
  });

  it("takes domains with digits, hyphens and encoded endings", () => {
    const domains = ["a-b.example.com", "1.example.org", "xn--bcher-kva.xn--p1ai"];
    expect(load({ WEB_ALLOWED_DOMAINS: domains.join() }).webDomains).toEqual(domains);
  });

  it("accepts http only for this machine", () => {
    expect(load({ TASKY_URL: "http://localhost:3000" }).url).toBe("http://localhost:3000");
    expect(load({ TASKY_URL: "http://127.0.0.1:3000" }).url).toBe("http://127.0.0.1:3000");
  });

  it.each(["", "tasky.example", "http://tasky.example", "http://localhost.evil.example", "http://127.0.0.1.evil.example", "ftp://tasky.example", "https://user:hunter2@tasky.example", "https://tasky.example/?key=hunter2", "https://tasky.example/#hunter2", "https://tasky.example/?", "https://tasky.example/#"])(
    "refuses TASKY_URL %j and does not repeat it",
    (url) => {
      const error = (() => {
        try {
          load({ TASKY_URL: url });
        } catch (e) {
          return e as Error;
        }
      })();
      expect(error?.message).toContain("TASKY_URL");
      expect(error?.message).not.toMatch(/hunter2|evil/);
    },
  );

  it("requires TASKY_URL and RUNNER_TOKEN", () => {
    expect(() => loadConfig({ RUNNER_TOKEN: TOKEN }, system)).toThrow("TASKY_URL");
    expect(() => loadConfig({ TASKY_URL: base.TASKY_URL }, system)).toThrow("RUNNER_TOKEN");
  });

  it.each(["", "tskr_short", `tsk_${"a".repeat(43)}`, `${TOKEN}\n`, `${TOKEN}x`])("refuses RUNNER_TOKEN %j and does not repeat it", (token) => {
    expect(() => load({ RUNNER_TOKEN: token })).toThrow("RUNNER_TOKEN");
    try {
      load({ RUNNER_TOKEN: token });
    } catch (e) {
      if (token) expect((e as Error).message).not.toContain(token.trim());
    }
  });

  it.each(["0", "11", "1.5", "two"])("refuses MAX_RUNS %j", (value) => expect(() => load({ MAX_RUNS: value })).toThrow("MAX_RUNS"));
  it.each(["https://example.com", "exa mple.com", "*.example.com", "169.254.169.254", "1.2.3.4", "127.1", "0x7f.0x1", "-a.com", "a-.com", "localhost"])("refuses WEB_ALLOWED_DOMAINS %j", (value) =>
    expect(() => load({ WEB_ALLOWED_DOMAINS: value })).toThrow("WEB_ALLOWED_DOMAINS"),
  );
  it.each(["lots", "2GB", "-1G"])("refuses RUN_MEMORY_MAX %j", (value) => expect(() => load({ RUN_MEMORY_MAX: value })).toThrow("RUN_MEMORY_MAX"));

  it("refuses root", () => {
    expect(() => load({}, { ...system, uid: 0 })).toThrow("root");
  });

  it.each(["20.19.0", "22.17.9"])("refuses Node %s", (node) => expect(() => load({}, { ...system, node })).toThrow("22.18"));
  it.each(["22.18.0", "22.23.5", "24.2.0"])("accepts Node %s", (node) => expect(load({}, { ...system, node }).maxRuns).toBe(2));

  describe.each([
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
    "CLAUDE_CODE_DISABLE_FEATURE_FLAGS",
    "DISABLE_GROWTHBOOK",
  ])("%s", (name) => {
    it.each(["hunter2", "0", ""])("is refused when set to %j", (value) => {
      expect(() => load({ [name]: value })).toThrow(name);
      expect(() => load({ [name]: value })).not.toThrow("hunter2");
    });
  });
});

describe("the GitHub settings", () => {
  // Made for this run of the tests.
  const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const dir = mkdtempSync(path.join(tmpdir(), "tasky-config-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, text: string, mode = 0o600) => {
    const file = path.join(dir, name);
    writeFileSync(file, text);
    chmodSync(file, mode);
    return file;
  };
  const github = { GITHUB_APP_ID: "1234", GITHUB_APP_KEY_FILE: write("key.pem", PEM), REPO_ALLOWLIST: "acme/app, acme/other.js", REPO_APPROVERS: "alice:7, bob-2:8" };

  it("reads them", () => {
    expect(load({ ...github, REPO_ALLOWLIST: "Acme/App, acme/Other.js" }).github).toEqual({ appId: "1234", keyPem: PEM, repos: ["acme/app", "acme/other.js"], approvers: [{ login: "alice", id: 7 }, { login: "bob-2", id: 8 }] });
  });

  it("is as before without them, also when they are empty", () => {
    expect(load()).not.toHaveProperty("github");
    expect(load({ GITHUB_APP_ID: "", GITHUB_APP_KEY_FILE: "", REPO_ALLOWLIST: "", REPO_APPROVERS: "" })).not.toHaveProperty("github");
  });

  it.each(Object.keys(github))("wants all of them or none: %s missing", (name) => {
    expect(() => load({ ...github, [name]: "" })).toThrow(name);
  });

  it.each([
    ["GITHUB_APP_ID", "app-1"],
    ["REPO_ALLOWLIST", "app"],
    ["REPO_ALLOWLIST", "acme/.."],
    ["REPO_ALLOWLIST", "https://github.com/acme/app"],
    ["REPO_ALLOWLIST", " , "],
    ["REPO_APPROVERS", "alice"],
    ["REPO_APPROVERS", "@alice:7"],
    ["REPO_APPROVERS", "alice:0"],
    ["REPO_APPROVERS", " , "],
    ["GITHUB_APP_KEY_FILE", path.join(dir, "no-such-file")],
    ["GITHUB_APP_KEY_FILE", dir],
    ["GITHUB_APP_KEY_FILE", write("text.pem", "hunter2")],
    ["GITHUB_APP_KEY_FILE", write("ec.pem", generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }) as string)],
  ])("refuses %s=%j and does not repeat it", (name, value) => {
    expect(() => load({ ...github, [name]: value })).toThrow(name);
    expect(() => load({ ...github, [name]: value })).not.toThrow(/hunter2|no-such-file/);
  });

  // Windows has no file modes: every file there looks readable by all.
  if (process.platform === "win32") console.log("Skipped on Windows: the key file's modes (no POSIX file modes there). CI runs them.");
  it.skipIf(process.platform === "win32").each([0o640, 0o604, 0o620, 0o666])("refuses a key file with mode %o", (mode) => {
    const file = write(`key-${mode}.pem`, PEM, mode);
    expect(() => load({ ...github, GITHUB_APP_KEY_FILE: file })).toThrow("chmod 600");
  });

  it.skipIf(process.platform === "win32")("takes a key file that only the owner can read", () => {
    expect(load({ ...github, GITHUB_APP_KEY_FILE: write("key-400.pem", PEM, 0o400) }).github).toBeDefined();
  });

  // The sandbox of a run hides the home folder, but for the run's own folders in projects/ and git/.
  it.skipIf(process.platform === "win32")("wants the key in the home folder, outside projects/ and git/, links followed", () => {
    const home = path.join(dir, "home");
    for (const folder of ["keys", "projects/p", "git", "projects-old"]) mkdirSync(path.join(home, folder), { recursive: true });
    const at = (name: string) => () => load({ ...github, GITHUB_APP_KEY_FILE: write(name, PEM) }, { ...system, home });
    expect(at("home/keys/a.pem")).not.toThrow();
    expect(at("home/projects-old/a.pem")).not.toThrow();
    for (const name of ["outside.pem", "home/projects/p/a.pem", "home/git/a.pem"]) expect(at(name)).toThrow(/^GITHUB_APP_KEY_FILE must be in the home folder/);
    symlinkSync(path.join(dir, "outside.pem"), path.join(home, "keys/link.pem"));
    symlinkSync(path.join(home, "keys/a.pem"), path.join(dir, "in.pem"));
    const link = (file: string) => () => load({ ...github, GITHUB_APP_KEY_FILE: file }, { ...system, home });
    expect(link(path.join(home, "keys/link.pem"))).toThrow("GITHUB_APP_KEY_FILE must be in the home folder");
    expect(link(path.join(dir, "in.pem"))).not.toThrow();
    // projects/ may itself be a link.
    mkdirSync(path.join(home, "disk"));
    rmSync(path.join(home, "projects"), { recursive: true });
    symlinkSync("disk", path.join(home, "projects"));
    expect(at("home/disk/a.pem")).toThrow("GITHUB_APP_KEY_FILE must be in the home folder");
  });
});
