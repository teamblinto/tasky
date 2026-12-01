# Prompt: Implement Phase 4 (Live updates over SSE) of Tasky v2

You are a senior full-stack engineer in `D:\Blinto\tasky\tasky`. Phases 1–3 are merged on `main` (up to `de4d62a`). Your job is **Phase 4**: other people's changes show up without a reload, and nobody receives an event for something they can't read.

This is a small (S) phase. Out of scope: Hocuspocus and `/api/collab` (Phase 8), new product UI, and the prototype has no live updates to match, so there are no new captures.

## 1. Read first

1. `docs/architecture.md` **§6 (your design)**, §3.4 (store: scoped refetch, re-snapshot), §2.1–2.3 (why SSE is served by `server.ts`, not Next).
2. `docs/implementation-plan.md` **§4 Phase 4 (your spec)**, R1, R2.
3. `docs/security.md` **§6.1 item 5** (periodic re-check), **§6.5** (invalidation events), §4.4 (revocation).
4. `docs/feature-inventory.md` D.5.

**Reuse what exists; don't rebuild it:**
- `server/events.ts`: `AppEvent`, `publish`, `setPublisher`. Phase 4 plugs the real fan-out into `setPublisher`. Keep `publish`'s call sites.
- `server/mutation.ts` already collects `emit(...)` events per transaction and publishes them after commit with the request's `x-tab-id`. `lib/store.ts`'s `httpTransport` already sends `x-tab-id`. The store already re-applies pending changes on a server-slice replace.
- `server/places.ts`: Phase 3's mutations already emit `{type,id,op}`.
- `server/policy.ts`: `visibleProjectIds`, `canAccessProject`, `membershipFor`. Recipient filtering uses these. No second access rule.
- `server/snapshot.ts` and `app/api/w/[ws]/snapshot`.
- `server.ts`: the `TODO(Phase 4)` markers for the `/api/events` route and SIGTERM.
- `better-auth/node` `fromNodeHeaders` (S2 proved it resolves the same user as web `Headers`).

## 2. Gap to close first

`publish` today carries only `{type,id,op}`, but routing needs to know **which project** an event belongs to, or **which single user** it is for. Add that routing data on the server side only (e.g. `emit(event, { projectIds } | { userId } | "workspace")`). It is **never** written to the stream. Moves, unshares and deletes route to both the old and the new project (§6 fan-out). Update every Phase 3 `emit` call.

## 3. Work packages (in order; each ends with its check green)

**A. Bus and route.** `GET /api/events?ws=<slug>` handled in `server.ts` with plain `res.write`: session + membership check (401/403, no defaulted role), the §6 headers, a 25 s heartbeat, a 5-minute session/membership re-check that ends the stream, and an `id`-only payload `{type,id,op,tab}`. The bus is `Map<workspaceId, Set<conn>>`. Each conn's `visible` set is loaded at connect time and refreshed on `access`, `member` or `project` events. SIGTERM ends all streams. *Check:* a DB/integration test that a guest connection gets **zero** events for an unshared project (fails if one ID leaks), and receives one after being shared. This is SEC-16.

**B. Client.** One `EventSource` per workspace tab. Coalesce over 100 ms, skip events whose `tab` is ours, refetch scoped per `{type,id}` (add the smallest read endpoint(s) needed, scoped with the same policy as the snapshot), and re-snapshot fully on reconnect and on any `access` event. Hold refetches while a drag or a focused field is active, then flush. On lost access, leave the page through the existing `AccessMessage`/no-access path. *Check:* Vitest for coalescing, own-tab skip and the held-refetch flush.

**C. E2E.** Two browser contexts (the test-only sign-in, two personas): a project rename and a share appear in the other browser in < 1 s; the guest, once shared, sees the project appear. Kill and restart the server: the client reconnects and re-snapshots. Label these "new app only" (the prototype can't run them, plan §5.5).

## 4. Rules

- No new dependencies. No Redis or other cross-instance bus: deploy overlap is covered by reconnect + re-snapshot (§6).
- Logs carry no emails, cookies or event payloads beyond `type`.
- From now on, every mutation lists the events it emits, and every later phase's done list includes the two-browser check. Add one line saying so to the mutation definition's doc comment.
- Conflicts: `security.md` beats other docs. List them in the report; don't edit docs to fit the code.
- Branch `phase-4-live-updates`, one commit per package. Don't push or open a PR unless asked.

## 5. Done when

- [ ] SEC-16: events are `{type,id,op,tab}` only and reach only users who can read the item, now or before (test).
- [ ] Two-browser rename and share land in < 1 s. Restart → reconnect → re-snapshot (E2E).
- [ ] `pnpm typecheck`, `lint`, `test`, `build` and `test:e2e` are green locally.

## 6. Report (your last message)

1. What you built, per package, with file paths, and the routing shape you chose.
2. The commands you ran for each done item, with their real output. Don't claim a check you didn't run.
3. Spike S6 (SSE through Render's proxy) still hasn't run on a real deploy. Say what the owner must check once preview is provisioned.
4. Doc conflicts, and what you skipped and why.
