// The AI runner's sign-in (docs/security.md §8.15): one bearer token, stored
// here only as SHA-256 hashes in RUNNER_TOKEN_HASH. It reads the
// Authorization header and nothing else, never the session cookie. The token
// is never logged.
//
// Server code imported by both the Next bundle and server.ts: relative
// imports with .ts extensions only.
import { timingSafeEqual } from "node:crypto";
import { hashToken, take } from "./apiTokens.ts";
import { HttpError } from "./policy.ts";
import { runnerHashes } from "./runnerConfig.ts";

/** Calls a minute from the runner, all runs together. */
const PER_MINUTE = 600;

/**
 * Lets the runner through, or throws: 404 while the runner is off, 401 for a
 * missing or wrong token, 429 over the limit.
 */
export function requireRunner(request: Request): void {
  const hashes = runnerHashes();
  if (hashes.length === 0) throw new HttpError(404, "not_found");
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1];
  const given = token ? hashToken(token) : null;
  if (!given || !hashes.some((h) => timingSafeEqual(given, Buffer.from(h, "hex")))) throw new HttpError(401, "invalid_token");
  take("runner", Date.now(), PER_MINUTE);
}
