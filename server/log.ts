import type { IncomingMessage, ServerResponse } from "node:http";

// One JSON line per request (architecture.md §11, security.md §8.12).
// Logged: method, path (no query string: it can carry tokens or emails),
// status and duration. Never headers, cookies, bodies or IPs.

export type LogFields = Record<string, string | number | boolean | null>;

export function logLine(fields: LogFields): void {
  console.log(JSON.stringify({ t: new Date().toISOString(), ...fields }));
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
