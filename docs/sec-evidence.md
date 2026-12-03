# Security checklist evidence (Phase 17)

One row per item of security.md §10, numbered in its order (SEC-1 … SEC-27).
"Test" names the file whose tests cite that SEC number; run with `pnpm test`
(unit + DB, needs `DATABASE_URL`) or `pnpm test:e2e`. **Owner** marks what
can only be done or shown on the real deployment.

| SEC | Checklist item (security.md §10) | Evidence | Status |
|---|---|---|---|
| 1 | Policy tests per §5 row × persona | `tests/unit/{task,place,settings}-policy.test.ts`, `tests/unit/{files,sprints,trash}.test.ts`; DB: `tests/db/{tasks,places,comments,notes,settings,sprints,time,trash}.test.ts` | Test |
| 2 | No workspace blob; a guest sees no emails, unshared items, `doneStats` or personal trash | `tests/db/places.test.ts`, `tests/db/settings.test.ts` (guest snapshot and settings payloads) | Test |
| 3 | No role defaulted; no or inactive membership → 403 / closed socket | `tests/db/policy.test.ts`, `tests/db/settings.test.ts`, `tests/unit/settings-policy.test.ts`; socket side under SEC-11 | Test |
| 4 | Every mutation has a `.strict()` schema and sets server-owned fields | `tests/unit/mutations.test.ts` (every registered mutation), `tests/db/{comments,inbox,tasks,time}.test.ts` | Test |
| 5 | Comment edit author-only; delete author or manager/owner; time entries own only | `tests/db/comments.test.ts`, `tests/db/time.test.ts`, `tests/unit/time-entries.test.ts` | Test |
| 6 | Invite gate: uninvited, removed, `email_verified=false` | `tests/db/auth-gate.test.ts`; E2E `tests/e2e/guards/auth.spec.ts`, `tests/e2e/guards/invite.spec.ts` (production build, fake Google token endpoint) | Test |
| 7 | Session cookie `HttpOnly; Secure; SameSite=Lax` in production; `cookieCache` off | `tests/e2e/guards/auth.spec.ts` (production build), `tests/db/auth-gate.test.ts` | Test |
| 8 | `trustedOrigins` is only the production origin | `tests/db/auth-gate.test.ts` | Test |
| 9 | Mutations reject a foreign or missing Origin; no side effects on GET | `tests/db/policy.test.ts`, `tests/unit/mutations.test.ts` | Test |
| 10 | `/api/collab` upgrade rejects a foreign Origin and no session (raw client) | `tests/db/collab.test.ts` | Test |
| 11 | `onAuthenticate` rejects malformed names, other workspaces, others' personal notes, unshared notes, trashed docs, inaccessible descriptions | `tests/db/collab.test.ts` | Test |
| 12 | A read-only connection's update is rejected and not persisted | `tests/db/collab.test.ts` | Test |
| 13 | Removal, demotion, unshare, trash, purge close sockets within 1 s; re-check closes a deleted session | `tests/db/collab.test.ts`, `tests/db/settings.test.ts`, `tests/db/trash.test.ts`; E2E `tests/e2e/live/settings.spec.ts` | Test |
| 14 | `maxPayload` 1 MiB and doc cap 2 MiB; a 5 MB message is rejected, server stays up | `tests/db/collab.test.ts`; per-user socket and connect-rate caps (§6.3, optional) also there ("connects per user are rate limited", Phase 17) | Test |
| 15 | Awareness carries no email; read-only readers get no presence | `tests/db/collab.test.ts` | Test |
| 16 | Invalidation events are `{type,id}` and reach only readers (guest socket) | `tests/db/events.test.ts`, `tests/db/notes.test.ts`, `tests/db/jobs.test.ts` | Test |
| 17 | Derived HTML from the schema, sanitised; crafted Y update inert | `tests/unit/collab-richdoc.test.ts`, `tests/db/comments.test.ts`; E2E spike `tests/e2e/spikes/s4y-collab.spec.ts` | Test |
| 18 | Mention notifications only for active users with access | `tests/unit/mentions.test.ts`, `tests/unit/task-policy.test.ts`, `tests/db/comments.test.ts`, `tests/db/inbox.test.ts` | Test |
| 19 | Files: private bucket, type and size checked, per-request download, `nosniff`, no inline SVG/HTML, no `data:` images in new content | `tests/db/files.test.ts`, `tests/unit/mutations.test.ts`; `nosniff` on `/api/files/:id` also in `tests/e2e/guards/headers.spec.ts`. That the bucket is private on the host: **owner** | Test + owner |
| 20 | CSV export server-side, scoped, formula-neutralised, audited | `tests/db/exports.test.ts`, `tests/unit/integrations.test.ts` | Test |
| 21 | API tokens hashed, `read` scope, expiry, re-auth on create, revoked on removal or demotion; rate limits | `tests/db/tokens.test.ts` (incl. 120/min per token and failed-lookup limit), `tests/db/settings.test.ts` | Test |
| 22 | Audit log records every §8.5 event | `tests/db/{exports,settings,sprints,tokens,trash}.test.ts` | Test |
| 23 | Security headers deployed; CSP report-only, then enforced; `connect-src` has `wss://` | `tests/e2e/guards/headers.spec.ts` (a page with a per-request nonce on every script, an API route, `/api/files/:id`); violations reported to `/api/csp-report` and logged as `csp violation`. Enforcing (`TASKY_CSP=enforce`) after a clean report-only week: **owner** | Test + owner |
| 24 | Secrets only in the host's store; backups on; one restore drill | Nothing in the repo holds a secret (`.env.example` has names only). Render secret store, Postgres backups/PITR, bucket versioning and the restore drill: **owner** | Owner |
| 25 | `npm audit --omit=dev` clean in CI; Dependabot or Renovate on | `.github/workflows/ci.yml` step "Dependency audit (SEC-25)" (`pnpm audit --prod`); `.github/dependabot.yml`. **Open:** on 2026-12-03 `pnpm audit --prod` reports 1 moderate (esbuild ≤0.24.2, GHSA-67mh-4wv8-2f99, dev-server only) via better-auth → drizzle-kit → @esbuild-kit/core-utils; needs an owner decision (override or wait for upstream) | Open |
| 26 | Logs carry no doc content, emails, tokens or cookies | `tests/db/logs.test.ts` (request logger over real HTTP, the real routes, scrubbed library text); `server/log.ts` `redact`, `redactConsole` | Test |
| 27 | No demo code (account switcher, demo controls, localStorage sessions) | Lint ban in `eslint.config.*` (imports of `demo/` and the prototype, `localStorage`/`sessionStorage` outside allowed keys); `pnpm lint` passes | Lint |
