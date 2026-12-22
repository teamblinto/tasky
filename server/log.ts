import type { IncomingMessage, ServerResponse } from "node:http";
import { format } from "node:util";

// One JSON line per request (architecture.md §11, security.md §8.12).
// Logged: method, path (no query string: it can carry tokens or emails),
// status and duration. Never headers, cookies, bodies or IPs.

export type LogFields = Record<string, string | number | boolean | null>;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** API tokens (tsk_…), runner tokens (tskr_…), bearer values and Better Auth cookies (name=value). */
const SECRET = /\btskr?_[A-Za-z0-9_-]+|\b(Bearer)\s+[^\s"',;]+|((?:__Secure-)?better-auth\.[a-z_]+)=[^\s"',;]+/gi;

/** Emails, tokens and session cookies scrubbed from text we didn't write (security.md §8.12). */
export function redact(text: string): string {
  return text.replace(EMAIL, "[email]").replace(SECRET, (_m, bearer?: string, cookie?: string) => (bearer ? `${bearer} [token]` : cookie ? `${cookie}=[redacted]` : "[token]"));
}

export function logLine(fields: LogFields): void {
  const clean = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, typeof v === "string" ? redact(v) : v]));
  console.log(JSON.stringify({ t: new Date().toISOString(), ...clean }));
}

/**
 * Scrubs everything printed through console (Next's route errors, library
 * warnings): a database error's message can quote a row, such as the email
 * in a unique-key violation. server.ts installs it once, at start.
 */
export function redactConsole(): void {
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const write = console[level].bind(console);
    console[level] = (...args: unknown[]) => write(redact(format(...args)));
  }
}

/** Path without the query string or fragment. */
export function pathOnly(url: string | undefined): string {
  if (!url) return "/";
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

export function logRequests(req: IncomingMessage, res: ServerResponse): void {
  const start = process.hrtime.bigint();
  res.once("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    logLine({
      level: "info",
      msg: "request",
      method: req.method ?? "",
      path: pathOnly(req.url),
      status: res.statusCode,
      ms: Math.round(ms * 10) / 10,
    });
  });
}
