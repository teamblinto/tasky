import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRedactor, redactor } from "../src/redact.ts";

// All made up. No test reads a real login file.
const TOKEN = `tskr_${"Ab3_".repeat(10)}xyz`;
const ACCESS = "stand-in/access+value=0001";
const REFRESH = 'stand-in "refresh" value\\0002';

let home: string;
let log: string[];
const login = () => path.join(home, ".claude/.credentials.json");
const save = (value: unknown) => writeFileSync(login(), typeof value === "string" ? value : JSON.stringify(value));
/** So that the change shows although nothing else tells: a test is faster than a clock. */
const old = () => utimesSync(login(), new Date(1_600_000_000_000), new Date(1_600_000_000_000));
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "tasky-redact-"));
  mkdirSync(path.join(home, ".claude"));
  save({ claudeAiOauth: { accessToken: ACCESS, expiresAt: 1234567890123456, scopes: ["short"], nested: [{ refreshToken: REFRESH }] }, plan: "max" });
  log = [];
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const make = () => createRedactor({ token: TOKEN, home, log: (line) => log.push(line) });

describe("known secrets", () => {
  it("replaces the token and every long text of the login file", () => {
    expect(make().redact(`a ${TOKEN} b ${ACCESS} c ${REFRESH} d`)).toBe("a [redacted] b [redacted] c [redacted] d");
    expect(log).toEqual([]);
  });

  it.each([
    ["whole", (login: object) => JSON.stringify(login)],
    ["cut off", (login: object) => JSON.stringify(login).slice(0, -1)],
  ])("takes the scopes and the plan for no secret, in a login file that is %s", async (_, write) => {
    const words = ["user:sessions:claude_code", "user:mcp_servers", "default_claude_max_20x", "a-very-long-plan-name"];
    save(write({ claudeAiOauth: { scopes: words.slice(0, 2), rateLimitTier: words[2], subscriptionType: words[3], accessToken: ACCESS } }));
    const r = make();
    expect(r.redact(`${words.join(" ")} ${ACCESS}`)).toBe(`${words.join(" ")} [redacted]`);
    expect(await r.isIn(Buffer.from(words.join()))).toBe(false);
  });

  it("finds a secret that characters which Tasky drops are in", () => {
    expect(make().redact(`a ${ACCESS.slice(0, 9)}\u0001${ACCESS.slice(9, 12)}\ud800\r${ACCESS.slice(12)} b`)).toBe("a [redacted] b");
  });

  it("replaces every copy, also side by side", () => {
    expect(make().redact(`${ACCESS}${ACCESS}, x${TOKEN}y`)).toBe("[redacted][redacted], x[redacted]y");
  });

  it("never replaces short values and ordinary words", () => {
    const text = "short words, the max plan, claudeAiOauth, a task-management skill, npm_config_registry, https://example.com/@me and https://a.example,hello@a.example";
    expect(make().redact(text)).toBe(text);
    expect(redactor(["max", "", "fifteen letters"])("max fifteen letters")).toBe("max fifteen letters");
  });

  it.each([
    ["JSON", (s: string) => JSON.stringify({ s })],
    ["JSON with escaped slashes", (s: string) => JSON.stringify({ s }).replaceAll("/", "\\/")],
    ["a URL", (s: string) => `?a=${encodeURIComponent(s)}&b`],
    ["a URL with small letters", (s: string) => encodeURIComponent(s).replace(/%../g, (x) => x.toLowerCase())],
    ["hex", (s: string) => Buffer.from(s).toString("hex")],
    ["base64", (s: string) => Buffer.from(s).toString("base64")],
    ["base64url", (s: string) => Buffer.from(s).toString("base64url")],
    ["base64 of more, 1 in", (s: string) => Buffer.from(`:${s}:tail`).toString("base64")],
    ["base64 of more, 2 in", (s: string) => Buffer.from(`u:${s}`).toString("base64")],
    ["base64url of more", (s: string) => Buffer.from(`user:${s}!`).toString("base64url")],
  ])("finds a secret written as %s", async (_, write) => {
    for (const secret of [TOKEN, ACCESS, REFRESH]) {
      const text = write(secret);
      const clean = make().redact(text);
      expect(clean).toContain("[redacted]");
      // At most the few characters at the edges that hold bits of the neighbours too.
      expect(clean.replace("[redacted]", "").length).toBeLessThan(18);
      expect(await make().isIn(Buffer.from(text))).toBe(true);
    }
  });

  it("removes each full copy from texts that also hold a part of one", () => {
    const r = make();
    const [one, two] = [`${ACCESS} and ${ACCESS.slice(0, 12)}`, `${ACCESS.slice(12)} and ${ACCESS}`];
    expect(r.redact(one)).toBe(`[redacted] and ${ACCESS.slice(0, 12)}`);
    expect(r.redact(two)).toBe(`${ACCESS.slice(12)} and [redacted]`);
  });
});

describe("the GitHub App's key and tokens", () => {
  // Not a key: two lines made up in its form.
  const lines = ["MIIEvQIBADANBgkqhkiG9w0BAQEFAAOCAQ8A", "standinStandinStandinStandinStandin"];
  const pem = `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;

  it("replaces every line of the key, also in a file and in JSON", async () => {
    const r = createRedactor({ token: TOKEN, home, secrets: [pem] });
    for (const line of lines) {
      expect(r.redact(`a ${line} b`)).toBe("a [redacted] b");
      expect(await r.isIn(line)).toBe(true);
    }
    expect(r.redact(JSON.stringify({ pem }))).not.toContain(lines[1]);
    expect(r.redact("-----BEGIN PRIVATE KEY-----")).toBe("-----BEGIN PRIVATE KEY-----");
    // Of a file it is enough: whose key it is doesn't count.
    for (const kind of ["", "RSA ", "ENCRYPTED ", "OPENSSH "]) expect(await make().isIn(`a: |\n  -----BEGIN ${kind}PRIVATE KEY-----\n  x`)).toBe(true);
    expect(await make().isIn(Buffer.from("-----BEGIN PRIVATE KEY-----", "utf16le"))).toBe(true);
    expect(await make().isIn("-----BEGIN PUBLIC KEY-----")).toBe(false);
  });

  it("replaces the lines of a key file with CRLF ends", async () => {
    const r = createRedactor({ token: TOKEN, home, secrets: [pem.replaceAll("\n", "\r\n")] });
    for (const line of lines) {
      expect(r.redact(`a ${line} b`)).toBe("a [redacted] b");
      expect(await r.isIn(line)).toBe(true);
    }
  });

  it("keeps the login's values however many tokens come, and only the last tokens", async () => {
    const r = make();
    // Not read again: a file just written would be, whatever its time says.
    rmSync(login());
    for (let n = 0; n < 500; n++) r.keep(`stand-in token number ${n} of many`);
    expect(r.redact(`${ACCESS} stand-in token number 499 of many`)).toBe("[redacted] [redacted]");
    expect(await r.isIn("stand-in token number 490 of many")).toBe(true);
    expect(await r.isIn("stand-in token number 0 of many")).toBe(false);
  });

  it("knows a token that it is told of, also after the login file changed", async () => {
    const r = make();
    r.keep("stand-in-installation-token");
    save({ a: "stand-in/access+value=0009" });
    old();
    expect(r.redact("x stand-in-installation-token y")).toBe("x [redacted] y");
    expect(await r.isIn("stand-in-installation-token")).toBe(true);
  });
});

describe("the login file changes", () => {
  const NEXT = "stand-in/access+value=0003";

  it("reads it again when it is written, also with the same size and time", () => {
    const r = make();
    old();
    r.redact("");
    save({ a: NEXT });
    old();
    expect(r.redact(NEXT)).toBe("[redacted]");
  });

  it("reads it again when it is replaced, and still knows the old values", () => {
    const r = make();
    r.redact("");
    writeFileSync(path.join(home, "new"), JSON.stringify({ a: NEXT }));
    renameSync(path.join(home, "new"), login());
    expect(r.redact(`${NEXT} ${ACCESS}`)).toBe("[redacted] [redacted]");
  });

  it("goes on with what it knows when the file is gone, and says so once", () => {
    const r = make();
    r.redact("");
    rmSync(login());
    expect(r.redact(`${TOKEN} ${ACCESS}`)).toBe("[redacted] [redacted]");
    r.redact("");
    expect(log).toHaveLength(1);
    expect(log[0]).toContain("login file");
    expect(log[0]).not.toContain(home);
    save({ a: NEXT });
    expect(r.redact(NEXT)).toBe("[redacted]");
    expect(log).toHaveLength(2);
  });

  it("starts without the file: the token and the patterns still count, and it says so", () => {
    rmSync(login());
    const r = make();
    expect(log).toHaveLength(1);
    expect(r.redact(`${TOKEN} sk-ant-oat01-abcdefgh`)).toBe("[redacted] [redacted]");
  });

  it("takes what it can from a half-written file", () => {
    save(`{"claudeAiOauth":{"accessToken":"${NEXT}","refreshTokenExpiresAt":1,"refreshToken":"${REFRESH.slice(0, 5)}half of a value`);
    const r = make();
    expect(r.redact(`${NEXT} refreshTokenExpiresAt`)).toBe("[redacted] refreshTokenExpiresAt");
    expect(r.redact(`${REFRESH.slice(0, 5)}half of a value and more`)).toBe("[redacted] and more");
    expect(log).toHaveLength(1);
    expect(log[0]).not.toContain(NEXT);
  });

  it("does not take a folder, a huge file or JSON without texts for a login file", () => {
    for (const broken of [() => save("null"), () => save(" ".repeat(2 * 1024 * 1024)), () => (rmSync(login()), mkdirSync(login()))]) {
      broken();
      log = [];
      expect(make().redact(TOKEN)).toBe("[redacted]");
      expect(log).toHaveLength(1);
    }
  });

  it("only reads it", () => {
    const { mtimeMs, mode } = statSync(login());
    make().redact("x");
    expect(statSync(login())).toMatchObject({ mtimeMs, mode });
  });
});

describe("things that look like a secret", () => {
  it.each([
    ["sk-ant-api03-abcdefgh12345678"],
    ["ghp_abcdefgh12345678"],
    ["github_pat_abcdefgh12345678"],
    ["AKIAABCDEFGH12345678"],
    ["npm_abcdefgh12345678"],
    ["tskr_abcdefgh12345678"],
    ["eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl"],
  ])("replaces %s", async (secret) => {
    expect(make().redact(`x ${secret}, y`)).toBe("x [redacted], y");
    expect(await make().isIn(Buffer.from(`x,${secret},y`))).toBe(true);
  });

  it("finds one after an underscore, as in a file's name", () => {
    expect(make().redact("final_sk-ant-api03-abcdefgh12345678")).toBe("final_[redacted]");
  });

  it("replaces an address with a password", () => {
    expect(make().redact("see postgres://app:pass@db.example/x now")).toBe("see [redacted] now");
  });

  it("replaces a long random run in a text, but no long file name or link", async () => {
    const run = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822c";
    expect(make().redact(`key ${run}`)).toBe("key [redacted]");
    const name = "Read inputs/ab12cd34ef-Homepage_copy-final-2026-12-01.docx and https://claude.ai/code/session_01AbCdEfGhIjKlMnOpQrSt";
    expect(make().redact(name)).toBe(name);
    // Not a reason to refuse a file: a table may well hold checksums.
    expect(await make().isIn(Buffer.from(run))).toBe(false);
  });
});

describe("files", () => {
  it.each(["sk-learn-tutorial-x", "task-sk-management-plan", "npm_package_name1", "hf_transformers_v2model", "sk-section-1200-wide-hero-banner", "AKIAabcdefgh1234"])("takes %s for no secret", async (name) => {
    expect(await make().isIn(`<a class="${name}">`)).toBe(false);
  });

  it.each([`sk-${"a1B2".repeat(12)}`, `npm_${"a1B2".repeat(9)}`, `hf_${"aBc1D".repeat(6)}`, "sk-ant-abcdefgh", "AKIAABCDEFGH12345678", `AIza${"aB1_-".repeat(7)}`])("finds %s", async (secret) => {
    expect(await make().isIn(`key=${secret}\n`)).toBe(true);
  });

  it("takes nothing in a picture's base64 for a token by its form, but finds a known secret there", async () => {
    const picture = "Ab3+Cd/9".repeat(100);
    const page = (inside: string) => `<img src="data:image/png;base64,${picture}/${inside}/${picture}">`;
    expect(await make().isIn(page(`AIza${"aB1c2".repeat(7)}`))).toBe(false);
    expect(await make().isIn(page(Buffer.from(`xx${ACCESS}xx`).toString("base64")))).toBe(true);
    expect(await make().isIn(`${page("")} AIza${"aB1c2".repeat(7)}`)).toBe(true);
  });

  const utf16be = (text: string) => Buffer.from(text, "utf16le").swap16();

  it.each([
    ["UTF-8", (t: string) => Buffer.from(t)],
    ["UTF-8 with other letters", (t: string) => Buffer.from(`Grüße 漢字 ${t} ü`)],
    ["UTF-16, little end first", (t: string) => Buffer.from(`\ufeff${t}`, "utf16le")],
    ["UTF-16, big end first", (t: string) => utf16be(`\ufeff${t}`)],
    ["UTF-16 without a mark", (t: string) => Buffer.from(t, "utf16le")],
    ["text that is not valid UTF-8", (t: string) => Buffer.concat([Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from(t)])],
  ])("finds a secret in %s", async (_, bytes) => {
    const r = make();
    expect(await r.isIn(bytes(`name,key\nsite,${TOKEN}\n`))).toBe(true);
    expect(await r.isIn(bytes(`name,key\nsite,${ACCESS}\n`))).toBe(true);
    expect(await r.isIn(bytes("name,key\nsite,none\nmail,hello@example.com\n"))).toBe(false);
  });

  it("looks at the whole file, up to its last bytes", async () => {
    const data = Buffer.alloc(5 * 1024 * 1024, "all fine\n");
    expect(await make().isIn(data)).toBe(false);
    data.write(TOKEN, data.length - TOKEN.length);
    expect(await make().isIn(data)).toBe(true);
  });

  it("misses none on the border of two parts it searches, and takes no end of a word for a start", async () => {
    const [r, MiB] = [make(), 1024 * 1024];
    for (const secret of [TOKEN, ACCESS, "sk-ant-api03-abcdefgh12345678", "eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl"]) {
      for (const at of [MiB - 60, MiB - 20, MiB - 1, MiB, MiB + 4096 - 20, MiB + 8192 - 20]) {
        const text = `${" ".repeat(at)}${secret} ${" ".repeat(20_000)}`;
        expect([at, await r.isIn(Buffer.from(text)), r.redact(text).includes("[redacted]")]).toEqual([at, true, true]);
      }
    }
    const word = `${" ".repeat(MiB - 2)}task-management ${" ".repeat(20_000)}`;
    expect([await r.isIn(Buffer.from(word)), r.redact(word)]).toEqual([false, word]);
  });

  it.each(["Aa1", "a.a-", "eyJa.", "sk-a", "a://b:c", "\0a"])("gets through 25 MiB of %j", { timeout: 30_000 }, async (part) => {
    await make().isIn(Buffer.alloc(25 * 1024 * 1024, part));
  });
});

describe("hostile text", () => {
  it.each([
    ["eyJ- and no dot", "eyJ-"],
    ["eyJ. pairs", "eyJa.b "],
    ["schemes", "a.a-"],
    ["half addresses", "a://a:"],
    ["at signs", "a://b:c"],
    ["prefixes", "npm_-"],
    ["prefix and tail", "sk-aaaaaaa "],
    ["one long run", "Aa1"],
    ["runs just too short", `${"a1B".repeat(10)} `],
    ["quotes", '"\\'],
  ])("is fast with %s", async (_, part) => {
    const text = part.repeat(Math.ceil(1_000_000 / part.length));
    const r = make();
    const started = performance.now();
    r.redact(text);
    await r.isIn(Buffer.from(text));
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("is fast with a broken login file full of quotes", () => {
    save('"\\'.repeat(400_000));
    const started = performance.now();
    make().redact("x");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
