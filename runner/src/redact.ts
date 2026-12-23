// Copied from T3 Code (MIT License, Copyright (c) 2026 T3 Tools Inc.)
// Adapted from its scrubFeedback.ts, at 2d4fe89052: the patterns and redactAll.
//
// Removes secrets from everything that leaves this server. Remove them first
// and cut a text after that: half a token is not recognised.
//
// Not found: a secret in parts, inside an image, a PDF or an archive that
// packs its contents, encoded twice, with a line break in it, or with HTML
// entities or \u escapes for ordinary characters.
import { closeSync, fstatSync, openSync, readSync, statSync, type BigIntStats } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const REDACTED = "[redacted]";
/** Of the login file's texts, those with fewer characters are no secrets but words such as "max". */
const MIN_SECRET = 16;
/** These fields of the login file hold no secret: what the login may do, and the plan. */
const NOT_SECRET = new Set(["scopes", "subscriptionType", "rateLimitTier"]);
const MAX_LOGIN_FILE = 1024 * 1024;
/** Each new sign-in brings a few. The old ones stay valid for a while. */
const MAX_KNOWN = 200;
/** Of the secrets told by `keep`, the last ones: a token is dead after an hour, and each slows every search. */
const MAX_TOLD = 10;

// Each pattern must stay fast on a long text made to slow it down: no match may
// start at many places of a run that it then reads to its end.
const TOKEN_PREFIX = /(?<![A-Za-z0-9])(?:sk-|sk_live_|pk_live_|rk_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|xapp-|npm_|hf_|AIza|AKIA|ASIA|tskr_)[A-Za-z0-9_-]{8,}/gu;
/** Such as npm_config_registry. */
const PLAIN_NAME = /^(?:npm|hf)(?:_[a-z]+)+$/u;
/** Ordinary names begin like that too, such as sk-learn or npm_package. */
const COMMON_PREFIX = /^(?:sk-(?!ant-)|npm_|hf_)/u;
/** In the base64 of a picture anything turns up. Keys have a form of their own that is longer. */
const CLOUD_KEY = /^(?:(?:AKIA|ASIA)[A-Z0-9]{16}$|AIza[A-Za-z0-9_-]{35})/u;
const LONG_BASE64 = /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{200,}/gu;
/** What may hold a JWT: three parts with dots between them, the first starting with eyJ. */
const DOTTED = /[A-Za-z0-9_.-]{16,}/gu;
const JWT_START = /\beyJ[A-Za-z0-9_-]/u;
/** A user and a password. Commas, quotes and the like end it, or a table's row with a link and an address would match. */
const CREDENTIAL_URL = /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/@?#:,;"'<>|]*:[^\s/@?#,"'<>|]+@\S+/giu;
/** Keys, hashes and ids. Without - and _, which join the words of a file's name or a link. */
const LONG_RUN = /[A-Za-z0-9+=]{32,}/gu;

/** The first line of a key in PEM. For `isIn` only: in a text the line alone tells nothing. */
const PEM_KEY = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/u;

/** A text is searched in windows: a pattern on much more at once can run out of stack, and blocks all runs meanwhile. */
const WINDOW = 1024 * 1024;
/** What two windows share, so that nothing up to this length is missed between them. */
const SHARED = 4096;

const entropy = (value: string) => {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    bits -= probability * Math.log2(probability);
  }
  return bits;
};
const looksRandom = (value: string) => (value.match(/\d/gu)?.length ?? 0) >= 2 && /[A-Za-z]/u.test(value) && entropy(value) >= 3.5;

type Span = [start: number, end: number];

/** Replaces the union of the spans, so overlaps are redacted whole. */
function redactAll(text: string, found: Span[]): string {
  let result = "";
  let at = 0;
  for (const [start, end] of found.sort(([a], [b]) => a - b)) {
    if (start < at) {
      at = Math.max(at, end);
      continue;
    }
    result += `${text.slice(at, start)}${REDACTED}`;
    at = end;
  }
  return result + text.slice(at);
}

const spanOf = (match: RegExpExecArray): Span => [match.index, match.index + match[0].length];

/** What has the form of a secret, whoever's it is. */
function* shaped(text: string, isToken = (value: string) => !PLAIN_NAME.test(value)): Generator<Span> {
  for (const match of text.matchAll(TOKEN_PREFIX)) if (isToken(match[0])) yield spanOf(match);
  for (const match of text.matchAll(DOTTED)) {
    const parts = match[0].split(".");
    let at = match.index;
    for (const [n, part] of parts.entries()) {
      const from = part.search(JWT_START);
      if (from >= 0 && parts[n + 1] && parts[n + 2]) yield [at + from, at + [part, parts[n + 1], parts[n + 2]].join(".").length];
      at += part.length + 1;
    }
  }
  for (const match of text.matchAll(CREDENTIAL_URL)) yield spanOf(match);
}

/**
 * For a file, which can't be delivered if this is wrong. In a text a word too
 * many is replaced rather than a token missed.
 */
function surelyToken(value: string): boolean {
  if (COMMON_PREFIX.test(value)) return value.split(/[-_]/).some((part) => part.length >= 16 && /\d/.test(part) && /[A-Za-z]/.test(part));
  return !/^A[KSI]/.test(value) || CLOUD_KEY.test(value);
}

/** Those, and long random runs. */
function* suspicious(text: string): Generator<Span> {
  for (let from = 0; from === 0 || from + SHARED < text.length; from += WINDOW) {
    const window = text.slice(from, from + WINDOW + SHARED);
    // What starts with a window may be the end of a word. The window before has it whole.
    for (const [start, end] of shaped(window)) if (start || !from) yield [from + start, from + end];
    for (const run of window.matchAll(LONG_RUN)) if (looksRandom(run[0])) yield [from + run.index, from + run.index + run[0].length];
  }
}

function* copies(text: string, forms: Iterable<string>): Generator<Span> {
  for (const form of forms) for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + form.length)) yield [at, at + form.length];
}

/** Every way in which `secret` is looked for. */
function formsOf(secret: string): string[] {
  const text = wellFormed(secret);
  const bytes = Buffer.from(text);
  const json = JSON.stringify(text).slice(1, -1);
  const url = encodeURIComponent(text);
  const hex = bytes.toString("hex");
  const forms = [text, json, json.replaceAll("/", "\\/"), url, url.replace(/%../g, (x) => x.toLowerCase()), hex, hex.toUpperCase()];
  // In base64 of a longer text it can start at any of three places. Of each, the characters that hold nothing else.
  for (const before of [0, 1, 2]) {
    const base64 = Buffer.concat([Buffer.alloc(before), bytes]).toString("base64");
    const own = base64.slice(Math.ceil((before * 8) / 6), Math.floor(((before + bytes.length) * 8) / 6));
    forms.push(own, own.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return forms;
}

/** `toWellFormed`, which the types here don't have yet. */
const wellFormed = (text: string) => text.replace(/\p{Surrogate}/gu, "\ufffd");

const allForms = (secrets: Iterable<string>) => new Set([...secrets].filter((s) => s.trim().length >= MIN_SECRET).flatMap(formsOf));

function redactWith(raw: string, forms: Iterable<string>): string {
  // Tasky drops these from every text (lib/runner.ts), and would make the parts around them one again.
  const text = raw.replace(/[^\P{Cc}\t\n]|\p{Surrogate}/gu, "");
  return redactAll(text, [...copies(text, forms), ...suspicious(text)]);
}

/** Replaces these secrets, and all that looks like one. A secret of fewer than 16 characters is left out. */
export function redactor(secrets: string[]): (text: string) => string {
  const forms = allForms(secrets);
  return (text) => redactWith(text, forms);
}

export type Redactor = {
  /** For every event, summary, question, error message and log line, when it is made. */
  redact: (text: string) => string;
  /** Whether a file, or its name, holds a secret. Finds it in UTF-8 and UTF-16. */
  isIn: (data: Uint8Array | string) => Promise<boolean>;
  /** One more secret, such as a token that was just made. */
  keep: (secret: string) => void;
};

/**
 * Knows the runner's token, `secrets`, what `keep` is told and Claude's login, `.claude/.credentials.json` in
 * `home`, which is looked at on every call, since Claude Code renews it. What
 * was once in it stays known. While it can't be read, that goes to `log`, and
 * the token, the known values and the patterns still count.
 */
export function createRedactor({ token, secrets = [], home = homedir(), log = () => {} }: { token: string; secrets?: string[]; home?: string; log?: (line: string) => void }): Redactor {
  const file = path.join(home, ".claude", ".credentials.json");
  const known = new Set<string>();
  /** A list of their own: they must not push out the login's values. */
  const told: string[] = [];
  // Of a key in PEM, each line: a part of it is as secret as the whole.
  const fixed = [token, ...secrets.flatMap((s) => s.split(/[\r\n]+/).filter((line) => !line.startsWith("-----")))];
  let forms = allForms(fixed);
  let seen = "";
  let trouble = "";

  function look(): void {
    let now = "missing";
    let problem = "";
    try {
      const stat = statSync(file, { bigint: true });
      now = versionOf(stat);
      if (now && now === seen) return;
      const { version, values, whole } = readLogin(file);
      now = version;
      for (const value of values) {
        // Again at the end, as the newest.
        known.delete(value);
        known.add(value);
      }
      for (const value of known) {
        if (known.size <= MAX_KNOWN) break;
        known.delete(value);
      }
      forms = allForms([...fixed, ...told, ...known]);
      if (!whole) problem = "not complete";
    } catch (error) {
      problem = (error as NodeJS.ErrnoException).code ?? "not a login file";
    }
    seen = now;
    if (problem !== trouble) log(problem ? `Claude's login file can't be read (${problem}): only the login values known so far are removed from texts` : "Claude's login file can be read again");
    trouble = problem;
  }
  look();

  return {
    keep(secret) {
      told.push(secret);
      if (told.length > MAX_TOLD) told.shift();
      forms = allForms([...fixed, ...told, ...known]);
    },
    redact(text) {
      look();
      return redactWith(text, forms);
    },
    async isIn(data) {
      look();
      const bytes = typeof data === "string" ? Buffer.from(data) : data;
      const needles = [...forms].map((form) => Buffer.from(form).toString("latin1"));
      // In UTF-16 a character is two bytes.
      const shared = 2 * Math.max(SHARED, ...needles.map((n) => n.length));
      for (let from = 0; ; from += WINDOW) {
        const text = oneByteEach(bytes.subarray(from, from + WINDOW + shared));
        if (!copies(text, needles).next().done || PEM_KEY.test(text)) return true;
        const rest = text.replace(LONG_BASE64, (run) => (/[+/]/.test(run) ? " " : run));
        for (const [start] of shaped(rest, surelyToken)) if (start || !from) return true;
        if (from + WINDOW + shared >= bytes.length) return false;
        await new Promise((done) => setImmediate(done));
      }
    },
  };
}

/** Without its zeros, UTF-16 reads like UTF-8 as far as secrets go. */
function oneByteEach(bytes: Uint8Array): string {
  const kept = Buffer.from(bytes);
  if (!kept.includes(0)) return kept.toString("latin1");
  let size = 0;
  for (const byte of kept) if (byte) kept[size++] = byte;
  return kept.toString("latin1", 0, size);
}

/** Empty for a file written a moment ago: the next write could have the same time, so it is read each time. */
function versionOf(stat: BigIntStats): string {
  const fresh = Math.abs(Date.now() - Number(stat.ctimeMs)) < 2_000;
  return fresh ? "" : [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join();
}

function readLogin(file: string): { version: string; values: string[]; whole: boolean } {
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd, { bigint: true });
    const data = Buffer.alloc(MAX_LOGIN_FILE + 1);
    let size = 0;
    for (let n = 1; n > 0 && size < data.length; size += n) n = readSync(fd, data, size, data.length - size, null);
    const text = data.toString("utf8", 0, size);
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {}
    const whole = typeof json === "object" && json !== null;
    return { version: versionOf(stat), values: (whole ? textsIn(json) : quotedIn(text)).filter((value) => value.trim().length >= MIN_SECRET), whole };
  } finally {
    closeSync(fd);
  }
}

function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.entries(value).flatMap(([name, inside]) => (NOT_SECRET.has(name) ? [] : textsIn(inside))) : [];
}

/**
 * The values in JSON that is broken, such as half written: texts in quotes that
 * aren't the name of a field, the last one also without its end. That end is
 * what keeps this fast: an open quote is read through only once.
 */
function quotedIn(text: string): string[] {
  const other = text.replace(/"(?:scopes|subscriptionType|rateLimitTier)"\s{0,20}:\s{0,20}(?:"[^"]*(?:"|$)|\[(?:\s{0,20}"[^"]*(?:"|$)\s{0,20},?){0,50})/gu, "");
  return Array.from(other.matchAll(/"((?:[^"\\]+|\\.)*)(?:"|\\?$)(\s{0,20}:)?/gsu)).flatMap(([, value, field]) => {
    if (field) return [];
    try {
      return [JSON.parse(`"${value}"`) as string];
    } catch {
      return [value];
    }
  });
}
