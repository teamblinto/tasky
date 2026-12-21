// Security headers (security.md §8.8). server.ts sets the fixed ones on every
// response and the CSP (without a nonce) on /api/*; proxy.ts sets the CSP
// with a per-request nonce on pages, which Next stamps on its own scripts.
// The CSP ships report-only (§8.8: fix violations first); TASKY_CSP=enforce
// sends it as Content-Security-Policy. Reports go to /api/csp-report.

export const FIXED_HEADERS: Readonly<Record<string, string>> = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export const CSP_REPORT_PATH = "/api/csp-report";

/** Which header carries the policy: report-only until the owner enforces it. */
export const cspHeaderName = (): string => (process.env.TASKY_CSP === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only");

/** The collaboration socket's exact origin (§8.8 "WebSocket"), from the deployment's own URL. */
function socketOrigin(): string {
  try {
    const u = new URL(process.env.BETTER_AUTH_URL ?? "");
    return ` ${u.protocol === "https:" ? "wss" : "ws"}://${u.host}`;
  } catch {
    return "";
  }
}

/** The §8.8 policy; scripts only with this request's nonce (none: no scripts at all). */
export function contentSecurityPolicy(nonce?: string): string {
  // React's dev build needs eval for its error overlays; production never does.
  const dev = process.env.NODE_ENV !== "production" ? " 'unsafe-eval'" : "";
  return [
    "default-src 'self'",
    `script-src 'self'${nonce ? ` 'nonce-${nonce}'` : ""} 'strict-dynamic'${dev}`,
    // Without it the service worker falls under script-src, where 'strict-dynamic' ignores 'self'.
    "worker-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: https://lh3.googleusercontent.com",
    `connect-src 'self'${socketOrigin()}`,
    "font-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self' https://accounts.google.com",
    "object-src 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
  ].join("; ");
}
