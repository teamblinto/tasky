# Prompt: Implement Phase 2 (Auth, workspaces, app shell, client store) of Tasky v2

You are a senior full-stack engineer in `D:\Blinto\tasky\tasky`. Phase 1 (Foundation) is merged on `main` (commits `1a083f8`…`b377b60`). Your job is **Phase 2**: a real person signs in with Google, lands in their workspace, and sees the prototype's shell, at pixel parity, with server-enforced membership.

Don't build hierarchy, tasks, SSE, or any Phase 3+ feature. The sidebar shows only its static parts; use stub pages where `g`-key targets don't exist yet.

## 1. Read first

1. `AGENTS.md`, then the Next 16 guides you touch in `node_modules/next/dist/docs/` (route handlers, layouts, `redirect`/`notFound`, `proxy`/middleware, `cacheComponents`) **before** writing Next code.
2. `docs/implementation-plan.md`: §1 (R1, R3), **§4 Phase 2 (your spec)**, §5 (parity done-definition), §3 owner decisions O2, O3, O4, O16.
3. `docs/architecture.md`: §3.3 routing, **§3.4 client store**, §3.5–3.6, §5.1–5.2 (read and write paths), **§8 auth**.
4. `docs/security.md`: §3, **§4 (all)**, §5 (only the rows for membership), §8.1–8.4, §8.12, and the §10 checklist.
5. `docs/feature-inventory.md`: B1.1, B1.2, B1.3, Part C, E.1, E.6, E.8.
6. What Phase 1 left you: `db/schema.ts` (Better Auth placeholder tables, `creator_allowlist`, `memberships`), `app/api/test-auth/sign-in/route.testonly.ts`, `parity/` (harness, `captures.ts`, `masks.ts`, `differences.md`), `lib/routes.ts`, `ui/icons.tsx`.

The prototype at `D:\Blinto\tasky\tasky-app` @ `07e43a7` is the spec and is **read-only**.

## 2. Gates (decide before coding; record each in your report)

| Gate | Status | Action |
|---|---|---|
| **S2** Better Auth invite gate | No result note in architecture §16 | Run it as package A. Pass → gate in `user.validateUserInfo`. Fail → the plan's fallback (`databaseHooks.session.create.before`, delete the user, redirect). Either way: **no session row is ever issued** to an uninvited, removed or `email_verified=false` identity. |
| **S7** `usePathname` + manual `history.pushState` | No result note | Run it as package A. Fail → URL driven from our own store, no `usePathname`. |
| **O2/O3/O4/O16** | Unanswered | Use the plan's defaults: multi-workspace code path with the owner alone on the creator allow-list; no `hd` check; 7-day sliding sessions; profile control reuses WorkspaceSwitcher menu styles with "Sign out" (mask it, add a `differences.md` entry). |

## 3. Work packages (in order; each ends with its check green)

**A. Spikes S2 + S7.** Integration test against a fake Google profile (no real OAuth calls). Scripted Back/Forward over 6 routes plus the nav veto. Write the result notes in architecture §16 (only those notes: they're the expected output of a spike, not a doc edit to fit code).

**B. Auth.** `better-auth` + `@better-auth/drizzle-adapter` pinned exactly. Google only, DB sessions, `cookieCache` off, `trustedOrigins` = prod origin only. Generate the real Better Auth schema and replace the placeholders with an additive migration. Invited → active linking on first sign-in. Make the test-only sign-in issue a real session (still compiled out of prod; its 404 test stays). *Check:* SEC-6, SEC-7, SEC-8 tests.

**C. Server policy and plumbing.**
- `server/policy.ts`: `requireMember` (never defaults a role; 403 on no or inactive membership) and `visibleProjectIds`.
- One mutation wrapper: Origin check, JSON only, zod `.strict()`, one transaction, events queued until after commit (a no-op emitter until Phase 4).
- `GET /api/w/:ws/snapshot`, scoped per security §3/§5. A guest's response holds no emails or other users' personal data.
- *Check:* SEC-3, SEC-4 (a test that fails when a mutation route lacks a schema), SEC-9.

**D. Pages and layout.** `/login`, `/`, `/no-access`, `/create-workspace`, 404, and server-side `[workspace]/layout.tsx` (session + membership, uppercase→lowercase redirect, `AccessMessage`).

**E. Client store (R1).** `server` + `pending` + `ui`, `useSyncExternalStore`, the `apply`/rollback queue, `SyncNotice` on failure. No TanStack Query, Zustand or Redux. Vitest for apply, rollback and ID-conflict (409 → regenerate ID, R3).

**F. Shell and primitives.** `AppShell`, static `Sidebar`, `Topbar`, `WorkspaceSwitcher`, profile control, `LoadingScreen`, `ErrorBoundary`, `UnsavedChangesDialog`, the global keyboard layer, URL↔store sync (per S7), tab title. Primitives: popover positioning + `PopoverClamp`, `useMenuKeys`, Tooltip, InfoTip, `useModalFocus`, `SelectMenu`, `SortableList`, Kbd, `ShortcutsDialog`, `ImageLightbox`. Copy markup, class strings, copy text, `data-*` and ARIA **verbatim**; write logic fresh.

**G. Parity.** Add `captures.ts` rows: `/login`, `/no-access`, 404, `/create-workspace`, empty-workspace shell × 4 roles × 3 viewports, plus open states (shortcuts dialog, workspace switcher, mobile drawer). Behaviour scripts (run on both apps): Esc layering, `?`, `g`+key sequences, and a primitives harness page for menu and sortable keyboard handling.

## 4. Rules

- Dependencies: only what architecture §13 lists for this phase (`better-auth`, its drizzle adapter, `zod`). Exact pins.
- No secrets in the repo, image or logs. Log no emails, cookies or tokens.
- Conflicts: `security.md` beats other docs; the plan's resolutions beat the architecture drafts. List every conflict in the report; don't edit docs to fit the code.
- Owner-only blocker: take the documented default, keep going, report it. Never guess on security.
- Branch `phase-2-auth-shell`, one commit per package. Don't push or open a PR unless asked.

## 5. Done when

- [ ] S2 and S7 have written pass/fail notes with pinned versions.
- [ ] SEC-3, SEC-4, SEC-6, SEC-7 (cookie flags asserted in E2E against a prod build), SEC-8, SEC-9 each have a passing test.
- [ ] The Phase 2 `captures.ts` rows and behaviour scripts are green in CI against the prototype; every mask has a reason and a `differences.md` entry.
- [ ] `pnpm typecheck`, `lint`, `test`, `build`, `test:e2e` are green locally (pixel compares: CI only).

## 6. Report (your last message)

1. Gate results and fallbacks taken.
2. What you built, per package, with file paths.
3. The commands you ran for each done item and their real output. Don't claim a check you didn't run.
4. Doc conflicts and how you resolved them.
5. Owner actions: Google OAuth client, secrets, prod origin, creator allow-list entry.
6. What you skipped, and why.
