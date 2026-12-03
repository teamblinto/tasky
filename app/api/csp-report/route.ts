// POST /api/csp-report: the browser's CSP violation reports (security.md §8.8:
// report-only first, fix what this logs, then enforce). Writes one log line
// per violation and nothing else, so it needs no session or Origin check
// (browsers send reports without either). Logged: the directive, where the
// blocked thing came from (scheme and host, or the keyword) and the page's
// path; never full URLs, which can carry tokens or emails (§8.12).
import { logLine } from "@/server/log";

const MAX_BYTES = 16 * 1024;

type Report = Record<string, unknown>;

/** "inline", "eval", "data" as sent; a URL as its origin only. */
function source(v: unknown): string {
  if (typeof v !== "string" || !v) return "";
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" || u.protocol === "ws:" || u.protocol === "wss:" ? u.origin : u.protocol.replace(/:$/, "");
  } catch {
    return v.slice(0, 40);
  }
}
function pagePath(v: unknown): string {
  try {
    return typeof v === "string" ? new URL(v).pathname : "";
  } catch {
    return "";
  }
}

/** The old `report-uri` shape ({"csp-report": {...}}) and the Reporting API's ([{type, body}]). */
function reportsOf(json: unknown): Report[] {
  if (Array.isArray(json)) return json.map((r) => (r as { body?: Report })?.body).filter((b): b is Report => !!b && typeof b === "object");
  const one = (json as { "csp-report"?: Report })?.["csp-report"];
  return one && typeof one === "object" ? [one] : [];
}

/** The body, or null once it passes MAX_BYTES (stops reading there). */
async function capped(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES || !request.body) return request.body ? null : "";
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function POST(request: Request): Promise<Response> {
  const text = await capped(request).catch(() => null);
  if (text === null) return new Response(null, { status: 413 });
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  for (const r of reportsOf(json).slice(0, 20)) {
    logLine({
      level: "warn",
      msg: "csp violation",
      directive: String(r["effective-directive"] ?? r.effectiveDirective ?? r["violated-directive"] ?? "").slice(0, 40),
      blocked: source(r["blocked-uri"] ?? r.blockedURL),
      page: pagePath(r["document-uri"] ?? r.documentURL),
      disposition: String(r.disposition ?? "").slice(0, 20),
    });
  }
  return new Response(null, { status: 204 });
}
