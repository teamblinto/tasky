// Revocation entry point for code in the Next bundle (mutations). The
// collaboration server lives in server.ts's module graph, so it installs its
// revoke() on globalThis (architecture.md §2.1 "module singletons"); until
// it does (tests, a build without the custom server) this is a no-op.

/** Which sockets to re-check: a whole workspace, one person in it, one document, or (sign-out) one session in any workspace. */
export type RevokeSpec = { workspaceId: string; userId?: string; documentName?: string; sessionId?: string } | { sessionId: string };

type Holder = { __taskyCollabRevoke?: (spec: RevokeSpec) => Promise<number> };
const holder = globalThis as typeof globalThis & Holder;

/**
 * Re-runs the access check for the matching open sockets now and closes
 * each one that fails with 4403. Resolves to the number closed. Called after
 * commit by every mutation that can remove access (security.md §6.1 step 4).
 */
export function revoke(spec: RevokeSpec): Promise<number> {
  return holder.__taskyCollabRevoke?.(spec) ?? Promise.resolve(0);
}

export function setRevoker(fn: Holder["__taskyCollabRevoke"]): void {
  holder.__taskyCollabRevoke = fn;
}
