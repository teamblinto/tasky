# Tasky v2: Implementation Plan

Status: plan for the fresh-codebase rebuild, written 2026-11-30. Nothing has started.
Companion docs: [architecture.md](architecture.md) · [security.md](security.md) · [feature-inventory.md](feature-inventory.md). The prototype at commit `07e43a7` is the spec for UI and behaviour.

## 1. Strategy

- We write a new Next.js 16 app from scratch. From the prototype we copy only `globals.css`, fonts, SVG markup, class strings, colour values and copy text. All logic is new and reads the prototype only as a spec.
- **Phase 0** removes the technical unknowns with timeboxed spikes and collects the owner decisions. **Phase 1** builds the foundation and the parity harness. Every later phase is a **vertical slice**: schema, policy, route handlers, events, UI and tests. Each slice ends in something demoable on the preview environment, at parity with the prototype for the screens it covers.
- **Parity is measured, not judged by eye.** Every phase adds its routes and states to the visual diff and its flows to the behaviour scripts (§5). A phase is done only when those are green against the prototype.
- **Security ships with each slice, not at the end.** Each phase lists the [security.md §10](security.md#10-acceptance-checklist-gate-before-real-data-goes-in) checklist items it must tick. This plan numbers them **SEC-1 … SEC-27** in the order they appear in that list. Phase 17 re-runs all of them.

### Lead's resolutions (these override the architecture drafts)

| # | Resolution | What it means for the plan |
|---|---|---|
| R1 | One normalised client store, hydrated from a scoped snapshot. Optimistic mutations go through route handlers. An SSE invalidation triggers a scoped refetch, and an SSE reconnect triggers a re-snapshot. **No TanStack Query.** | The store and mutation plumbing land in Phase 2. Every slice adds its `apply` functions and refetch handlers. |
| R2 | SSE at `/api/events` for app events, and a Hocuspocus WebSocket at **`/api/collab`** for Y.Docs, both in one Node process. | Spikes S1 and S6. `api` is already in `RESERVED_SLUGS` (`lib/routes.js:21`). |
| R3 | IDs use the prototype's 10-char base36 format (`lib/ids.js`). The **client** generates them and the server validates the format (`^[a-z0-9]{10}$`) and uniqueness. | A PK conflict returns 409 and the client regenerates the ID. Doc names are `ws:<workspaceId>:note:<id>` and `ws:<workspaceId>:task:<id>` (security.md §3). File URLs are `/api/files/<id>`. |
| R4 | References are by ID, never by name. | `project_id` foreign keys everywhere. The prototype's rename fan-out is not built. |
| R5 | Colours are copied verbatim, enforced by a lint allow-list. No tokens. | The ESLint hex allow-list ships in Phase 1. |
| R6 | No mentions in notes or descriptions. | The `@` popup exists in comment editors only. Pasted chips render but notify no one. |
| R7 | Images go in the bucket. Docs hold URL nodes. | Phase 7 (Files) comes before Phase 8 (Collab). No `data:` images enter a Y.Doc. |
| R8 | Hosting: Render + Cloudflare R2 recommended, pending the owner's decision. | Decision O1 blocks the Phase 1 deploy skeleton. Spike S6 runs on Render. |

Where the drafts disagree, this plan follows security.md. Two cases:
- **API tokens are read-only (GET only)**, per security.md §8.6.
- **The invite gate** goes in `user.validateUserInfo`, which in 1.7.29 also runs on sign-in for existing users (architecture §8). Spike S2 tests it.

## 2. Phase overview

Sizes assume one engineer: **S** ≤ 1 week, **M** 1–2 weeks, **L** 2–4 weeks.

| Phase | Slice | Depends on | Size |
|---|---|---|---|
| 0 | Spikes and owner decisions | — | S |
| 1 | Foundation: repo, CI, ported CSS/fonts/icons, parity harness, DB, deploy skeleton | 0 | M |
| 2 | Auth, workspaces, app shell, client store | 1 | L |
| 3 | Hierarchy and sharing | 2 | M |
| 4 | Live updates (SSE) | 2 | S |
| 5 | Task lists, create task, Dashboard | 3, 4 | L |
| 6 | Task detail and comments | 5 | L |
| 7 | Files | 6 | M |
| 8 | Collaborative editing (notes and descriptions) | 4, 6, 7 | L |
| 9 | Settings, members, departments, teams | 3, 7 (logo/avatar only) | L |
| 10 | Inbox and notifications | 6, 9 | M |
| 11 | Time tracking, Timesheet, Workload, Team page, Time report | 6, 9 | L |
| 12 | Sprints | 6, 9 | M |
| 13 | Trash and undo | 6, 8, 9 | M |
| 14 | Search | 5, 8 | S |
| 15 | API tokens, export, imports UI | 9 | M |
| 16 | Scheduled jobs | 7, 10, 13 | S |
| 17 | Hardening and launch | all | M |

### Dependency graph

```mermaid
graph LR
  P0[0 Spikes] --> P1[1 Foundation] --> P2[2 Auth + shell]
  P2 --> P3[3 Hierarchy] & P4[4 Live updates]
  P3 --> P5[5 Task lists] & P9[9 Settings/members]
  P7 --> P9
  P4 --> P5
  P5 --> P6[6 Task detail]
  P6 --> P7[7 Files] & P10[10 Inbox] & P11[11 Time] & P12[12 Sprints]
  P9 --> P10 & P11 & P12 & P15[15 Tokens/export]
  P4 & P7 --> P8[8 Collab editing]
  P6 --> P8
  P8 --> P13[13 Trash/undo] & P14[14 Search]
  P9 --> P13
  P5 --> P14
  P7 & P10 & P13 --> P16[16 Jobs]
  P16 & P11 & P12 & P14 & P15 --> P17[17 Launch]
```

These sets of phases can run in parallel, given enough people:
- **3 ∥ 4**, once Phase 2 is done.
- **9** runs alongside **5 → 6**. It needs only the hierarchy.
- After Phase 6: **7 → 8**, **10**, **11** and **12** in parallel. **15** can start any time after 9.
- After Phase 8: **13 ∥ 14**.

The critical path is 0 → 1 → 2 → 3 → 5 → 6 → 7 → 8 → 13 → 16 → 17.

## 3. Phase 0: spikes and decisions (S)

**Goal:** turn every **Unverified** item in the drafts and in security.md into a pass/fail fact, and get the owner decisions that block the early phases. Spikes are throwaway code in a scratch repo. Each one ends with a short note in architecture.md: the result, the pinned versions, and any fallback taken.

| ID | Spike | Timebox | Pass criterion | If it fails |
|---|---|---|---|---|
| S1 | **Next 16 custom server + Hocuspocus v4 upgrade routing.** `server.ts` serves Next, accepts upgrades on `/api/collab` through the crossws Node adapter and `handleConnection`, and wraps `server.emit` so Next's own upgrade handler never sees `/api/collab` (otherwise the `[workspace]` catch-all `socket.end()`s it). | 1 d | With the catch-all route present, two browsers co-edit one Y.Doc over `/api/collab`. A reload keeps the text. `next dev` HMR still connects. The production build runs with a `tsc`-compiled `server.ts`. `maxPayload` in our crossws adapter's `serverOptions` is honoured (a 2 MiB frame is rejected); Hocuspocus's `websocketOptions` is not used without `listen()`. | Accept upgrades with `ws` in `noServer` mode and pass a constructed `Request` to `handleConnection`. As a last resort, pin Hocuspocus v3. |
| S2 | **Better Auth invite gate and session read in the WS upgrade.** Confirm `validateUserInfo` refuses an OAuth identity on both `create-user` and `sign-in`, and where Better Auth then redirects. Check `email_verified` mapping, cookie name, prefix and flags, and `updateAge`. Read the session via `getSession` with `fromNodeHeaders` (SSE) and web `Headers` (`onAuthenticate`). | 1 d | An integration test against a fake Google profile proves all of these: an uninvited email creates **no user row and no session** and lands on `/no-access`; a removed user gets no new session; `email_verified=false` is refused; the cookie is `HttpOnly; Secure; SameSite=Lax` with the asserted name; the upgrade handler and SSE resolve the same user. | Gate in `databaseHooks.session.create.before`: delete the just-created user in the same hook and redirect. The rule is "no session is ever issued", and the test enforces it. |
| S3 | **Hocuspocus read-only, revocation, limits, shutdown, overlap.** The 4.9.0 source already shows read-only refusing sync step 2 and updates, `closeConnections`, `flushPendingStores` and the provider's `unsyncedChanges`; test them anyway. Open: does awareness pass through `beforeHandleMessage`, with readable message types? Does `connection.close()` work for our own registry? Can the server overwrite awareness `{userId,name,color}`? Does the `onStoreDocument` merge (architecture §7.2) lose nothing with two instances on one DB? | 1 d | A raw provider client marked read-only sends an update, and the DB state is unchanged. A revoke closes the socket in < 1 s with code 4403. SIGTERM flushes all loaded docs with nothing lost (kill mid-typing, restart, compare). Two instances editing one doc both end up in the DB. | Use a belt-and-braces `beforeHandleMessage` throw on any update from a read-only socket. Iterate `hocuspocus.documents` and call our store. If awareness can't be rewritten, cap it at 1–2 KiB and accept the risk (security.md §6.4). |
| S4 | **TipTap reproduces the prototype's markup.** StarterKit plus the custom `Quote` (inline content), `Checklist`/`CheckItem`, `BlockAttrs` (`data-align`, `data-indent`), an inline `Image` (bucket src only), comment-only `Mention`, and our input rules only. Server derivation goes Y → ProseMirror JSON (`@tiptap/y-tiptap` or `y-prosemirror` export) → our serialiser → the ported `sanitizeRichHtml`. | 2 d | Every rich-text value in the seed round-trips: HTML → editor → Y → derived HTML equals `sanitizeRichHtml(original)`, apart from the documented `li>p` and `b→strong` normalisations. 5 fixtures (headings, lists, checklist, quote, code, link, image, aligned and indented) diff within the §5 threshold against the prototype's `RichText`. A crafted Yjs update with `javascript:` hrefs and unknown nodes derives inert HTML without throwing. | Re-estimate Phase 8. Drop TipTap's node for that feature and write a ProseMirror node directly. |
| S5 | **Seed export with a frozen clock.** A Node script imports `createDemoState`/`createAccountState` (`src/demo/mockData.js`) with `Date.now`, `todayIso` and `Math.random` frozen or seeded. It writes `fixtures/seed.json`. Playwright `addInitScript` injects the seed into the prototype's localStorage and demo-session keys. | 1 d | Two runs produce byte-identical JSON. The prototype, booted twice from the seed under `page.clock.install`, gives 0-pixel diffs on 5 routes. | Patch the random-ID helper through a module alias in the export script only. The prototype source is never edited. |
| S6 | **SSE through the host's proxy (Render).** Deploy a hello `server.ts` with `/api/events` (25 s heartbeat, `no-transform`, `X-Accel-Buffering: no`) and one WebSocket echo. | 0.5 d | Over 30 minutes, event latency p95 is < 500 ms, there's no buffering and no proxy idle cut. Both SSE and WS reconnect within 20 s after a redeploy. Render facts are confirmed: WS support, PITR tier, preview environments, region near the office. | Try the next host on the list (architecture §11). If no host passes, carry events on a per-user Hocuspocus stateless doc. That changes R2, so the lead must sign it off. |
| S7 | **History API under Next 16.** Manual `history.pushState`/`replaceState` keeps `usePathname` in sync, and the Navigation API traverse veto plus `beforeunload` behave as in the prototype (`TaskyDemo.jsx:199-252, 327-348`). | 0.5 d | A scripted Back/Forward run over 6 routes keeps the URL, `usePathname` and the rendered page in agreement. The guard vetoes Back. | Drive the URL from our own store and use `usePathname` nowhere. |
| S8 | **Snapshot size.** Synthesise 100 users, 5,000 open tasks and 30 days of done tasks, then build the scoped snapshot query. | 0.5 d | < 1 MB gzipped, < 300 ms server time, < 200 ms client hydrate on a mid laptop. | Move done tasks to lazy reads. Trim the snapshot fields. |

**Owner decisions.** Until the owner answers, the default is the prototype's behaviour, except for security fixes. The [consolidated list](feature-inventory.md#open-product-decisions-consolidated) has 35 items, and security.md §9 has D1–D11. The ones below block a phase, so get them answered before that phase starts.

| # | Decision | Default if no answer | Needed before |
|---|---|---|---|
| O1 | Hosting provider (R8) and region | Render + R2 | Phase 1 |
| O2 | Multi-workspace in production (D10 / #23) | Keep the code path. Seed one workspace. The creator allow-list holds only the owner. | Phase 2 |
| O3 | Staff domain `hd` per role (D8); guests on Gmail | No `hd` check | Phase 2 |
| O4 | Session length and retention (D9) | 7-day sliding sessions; audit log kept 1 year | Phase 2 |
| O5 | Guest and manager powers: guests deleting tasks, managers editing managers, "Delete all" (D1, D2, #17, #18) | Prototype behaviour. Convert-to-parent gets the security fix. | Phases 5, 9 |
| O6 | Collaborative note **title** or plain field? The inventory default (#28: collaborative) conflicts with architecture §7.3 (plain field, last write wins). | Plain field. It's less code, and the title is read in lists, search and Trash. | Phase 8 |
| O7 | Save model and narrowed unsaved-changes guard for docs (#26, #27, architecture §7.7) | Docs never trigger the guard except for unsynced updates | Phase 8 |
| O8 | Remote carets, presence and reconnect UI design (#34, D.4) | Minimal carets using the avatar palette. No avatar stack. Reuse the `textError` slot. | Phase 8 |
| O9 | Shared personal notes: may guests read them, and does presence show (D3, #31) | Guests may read. No presence for read-only readers. | Phase 8 |
| O10 | Doc, message and image size limits | 2 MiB per doc, 1 MiB per message, 1 MiB per inline image (the prototype's limit, enforced by the server), 25 MB per attachment | Phases 7, 8 |
| O11 | Due-date reminders: build the job, or keep parity (none)? Digest: not built (#2) | Parity: none | Phase 16 |
| O12 | Workspace timezone column for "today" in jobs | Add it hidden, captured at workspace creation | Phase 16 |
| O13 | API token default expiry (D7) | "Never", as in the prototype | Phase 15 |
| O14 | HRMS days-off source (#21, D5) | Decided 2026-12-07: leave recorded in Tasky (`leave_days`, Sprints → Team), set by the person or an owner/manager; the seed's sample days stay in preview and test builds | Phase 12 |
| O15 | Preview environment access (D11) | Behind platform auth; seed data only | Phase 1 |
| O16 | Profile control replacing the demo AccountSwitcher (needs a design) | Reuse the WorkspaceSwitcher's menu styles with "Sign out" | Phase 2 |

**Acceptance:** S1–S8 each have a written pass or fail with pinned versions. O1–O4, O15 and O16 are answered. The rest have an owner and a due date. Covers: [Open product decisions](feature-inventory.md#open-product-decisions-consolidated), [D.6](feature-inventory.md#d6-uncertainties-collaboration).

## 4. Phases 1–17

### Phase 1: Foundation (M)
- **Goal:** an empty app that already looks like the prototype, deploys, and can be compared with it pixel by pixel.
- **Deliverables:**
  - Repo: Next 16, React 19, TypeScript strict, pnpm, `server.ts` from S1, and `tsx` in dev.
  - **Exact pins:** Tailwind `4.3.x` and `@tailwindcss/postcss` at the prototype's resolved versions, plus one Playwright and Chromium version.
  - CI on GitHub Actions: typecheck, ESLint (including the **hex allow-list** of the prototype's 114 values), Vitest, Playwright, `npm audit --omit=dev`, Dependabot.
  - Ported assets: `globals.css` verbatim minus the `.demo-*` ranges (a Vitest test diffs it against the prototype minus the listed ranges); Inter woff2 and `@font-face` (**no `next/font`**); `tasky-logo.svg`; `ui/icons.tsx` (SVG paths copied verbatim); `ui/palette.ts`.
  - Shared pure modules ported to TS with Vitest: `ids`, dates and `dateFormat`, `routes` (`RESERVED_SLUGS` unchanged), `richText` (sanitiser, `markdownToHtml`, `richTextToPlain`).
  - Drizzle schema for the whole data model in architecture.md §4. The full schema goes in now because later phases only add columns. Every row has `workspace_id`. Delete columns are `deleted_at` + `deleted_batch`. Migrations run with `drizzle-kit migrate` as a pre-deploy step.
  - `pnpm db:seed fixtures/seed.json` maps the S5 seed into Postgres with the same IDs.
  - **Parity harness:**
    - Playwright runs the prototype (a pinned read-only copy at `07e43a7`, seeded through localStorage) and the new app (seeded through the DB) side by side.
    - A shared `captures.ts` lists routes × roles × viewports × states. The harness compares new-app captures with prototype captures (§5).
    - A test-only sign-in as any seed user. It is compiled out of production builds, and a test asserts it returns 404 in prod.
    - A selector-parity runner: load the seed into the prototype `TaskyModel`, dump the `renderVals()` fields per view, and diff them against the new selectors.
  - Deploy skeleton on the O1 host: prod and preview services, managed Postgres with PITR, an R2 bucket, `/healthz` and `/readyz`, secrets in the host store, and preview behind access control (O15).
- **Dependencies:** Phase 0.
- **Acceptance:**
  - The CSS-diff test passes.
  - A static page that renders the prototype's `LoadingScreen` markup matches the prototype at all three viewports.
  - The harness runs in CI and fails on purpose when one hex value is changed.
  - A seed → DB → JSON round-trip is lossless.
  - Preview deploys on every merge to `main`.
  - SEC-24 (secrets in the host store only; backups on), SEC-25 (audit clean, Dependabot on), SEC-27 (no demo code: lint ban on `demo/` imports and on `localStorage` outside the allowed per-viewer keys).
- **Covers:** [Part C §7 Responsive and accessibility](feature-inventory.md#7-responsive-and-accessibility), [E.7](feature-inventory.md#e7-responsive-breakpoints), [E.9](feature-inventory.md#e9-url-formats).

### Phase 2: Auth, workspaces, app shell, client store (L)
- **Goal:** a real person signs in with Google, lands in their workspace, and sees the prototype's shell with an empty or seeded workspace.
- **Deliverables:**
  - Better Auth (Google only, DB sessions, `cookieCache` off, `trustedOrigins` set to prod only) with the S2 gate. `creator_allowlist` and `memberships` tables, and invited→active linking on first sign-in.
  - Pages: `/login`, `/`, `/no-access`, `/create-workspace`, 404, and the server-side `[workspace]/layout.tsx` (session and membership check, uppercase redirect, `AccessMessage`).
  - `server/policy.ts` with `requireMember`. A role is never defaulted. Also `visibleProjectIds`.
  - The mutation wrapper: Origin check, JSON only, zod `.strict()`, one transaction, events after commit.
  - The scoped `GET /api/w/:ws/snapshot`.
  - Client store (R1): `server` + `pending` + `ui`, `useSyncExternalStore`, the `apply`/rollback queue, and `SyncNotice` on failure.
  - Shell: `AppShell`, `Sidebar` (the static parts), `Topbar`, `WorkspaceSwitcher`, the profile control (O16), `LoadingScreen`, `ErrorBoundary`, `UnsavedChangesDialog`, the global keyboard layer, URL↔store sync (S7) and the tab title.
  - Shared primitives: popover positioning and `PopoverClamp`, `useMenuKeys`, Tooltip, InfoTip, `useModalFocus`, `SelectMenu`, `SortableList`, Kbd, `ShortcutsDialog`, `ImageLightbox`.
- **Dependencies:** Phase 1.
- **Acceptance:**
  - Visual parity for `/login`, `/no-access`, 404, `/create-workspace` and the empty-workspace shell × 4 roles × 3 viewports, plus open states for the shortcuts dialog, the workspace switcher and the mobile drawer.
  - Behaviour scripts: Esc layering, `?` dialog, `g` + key sequences (with stub pages where needed), a primitive harness page for menu and sortable keyboard handling.
  - SEC-3 (no defaulted role; 403 without membership), SEC-4 (zod `.strict()` on every mutation; a schema-coverage test), SEC-6 (invite gate tests), SEC-7 (cookie flags), SEC-8 (`trustedOrigins`), SEC-9 (foreign or missing Origin rejected; no GET side effects).
- **Covers:** [B1.1](feature-inventory.md#b11-auth-session-and-onboarding), [B1.2](feature-inventory.md#b12-routing--srclibroutesjs), [B1.3](feature-inventory.md#b13-roles-and-permissions--srcmodelpermissionsjs), [Part C](feature-inventory.md#part-c--app-shell-ui-primitives-and-interactions), [E.1](feature-inventory.md#e1-keyboard), [E.6](feature-inventory.md#e6-timings-and-animation), [E.8](feature-inventory.md#e8-focus).

### Phase 3: Hierarchy and sharing (M)
- **Goal:** spaces, folders and projects work as they do in the prototype, with server-enforced access.
- **Deliverables:**
  - CRUD for spaces, folders and projects, keyed by ID (R4).
  - The sidebar spaces tree, section collapse, nav-item hiding, and drag reorder.
  - `SpaceMenu` (copy link, move, delete with in-popover confirm, soft-delete with a `deleted_batch`), `SpaceDialog`, favourites, `SpaceView`, and the project tabs.
  - `place_access` grants and revokes, plus `ProjectShareDialog`.
  - Table-driven policy tests for `canAccessProject` (owner; manager; member; guest; manager taken off; removed user).
  - Project page tabs render a placeholder only where later phases fill them.
- **Dependencies:** Phase 2.
- **Acceptance:**
  - Visual parity for `/spaces/{id}`, `/projects/{id}`, every SpaceMenu, SpaceDialog and share-dialog state, and the sidebar with favourites, × 4 roles × 3 viewports.
  - Behaviour scripts: create, rename, move and reorder a space or project; share a project with a guest, then confirm (as the guest) that only that project shows.
  - SEC-1 (policy tests for the §5 hierarchy rows), SEC-2 (a guest snapshot has no other emails and no unshared places).
- **Covers:** [A §1.1](feature-inventory.md#11-data-model-of-the-hierarchy), [§1.2](feature-inventory.md#12-sidebar), [§1.3](feature-inventory.md#13-space--folder--project--menu-spacemenu), [§1.4](feature-inventory.md#14-create-space--folder--project-dialog-spacedialog), [§1.5](feature-inventory.md#15-favourites-favplaces), [§1.6](feature-inventory.md#16-spaceview-space-page), [§1.7](feature-inventory.md#17-project-page-tabs), [§1.8](feature-inventory.md#18-sharing-spaces-folders-projects--projectsharedialog).

### Phase 4: Live updates (S)
- **Goal:** other people's changes appear without a reload.
- **Deliverables:**
  - `GET /api/events` in `server.ts`: a session check, a 25 s heartbeat, and a per-connection `visible` set refreshed on `access`, `member` and `project` events.
  - Event bus fan-out with the recipient rule "can read now, or could read before".
  - Client: events coalesced over 100 ms, a scoped refetch per `{type,id}`, a full re-snapshot on reconnect and on `access`, held refetches while a drag or a focused field is active, and own-tab echo ignored through `X-Tab-Id`.
  - Retrofit the Phase 3 mutations to emit events. From here on, every mutation lists the events it emits, and every phase's acceptance includes the two-browser check.
- **Dependencies:** Phase 2. Runs in parallel with Phase 3.
- **Acceptance:**
  - Two-browser E2E: a project rename and a share appear in < 1 s.
  - A guest's socket never receives an event for an unshared project. The test fails if a single event ID leaks.
  - Killing the server and restarting it reconnects and re-snapshots.
  - SEC-16 (events are IDs only and reach readers only).
- **Covers:** [D.5](feature-inventory.md#d5-live-updates-outside-the-documents-no-new-ui).

### Phase 5: Task lists, create task, Dashboard (L)
- **Goal:** the main work screens: My Tasks, Managed by me, the project list and board, Create task, and the Dashboard.
- **Deliverables:**
  - Task writes with the server domain rules: status in the inherited list (a new or moved task gets `todo`), subtask depth, sprint inheritance and out-of-sprint marking (sprint UI comes later), and activity recording.
  - `MyTasksView` in all modes: list, board, grouping, subtask modes, filter panel, row reorder, J/K navigation.
  - `CreateTaskDialog` and its project menu (local-mode description; the HTML becomes the first Y.Doc state in Phase 8).
  - `DatePickerPopover` and the date and time pickers.
  - `StatusEditorDialog`.
  - Dashboard (priority list, widgets).
  - Selectors that replace `renderVals` for these views, with selector-parity snapshots.
- **Dependencies:** Phases 3 and 4.
- **Acceptance:**
  - Visual parity for `/my-tasks`, `/managed`, `/projects/{id}` (list and board), `/dashboard`, the empty Dashboard, the filter panel, every grouping, the date picker and the create dialog, × 4 roles × 3 viewports.
  - Selector parity for these views is green.
  - Behaviour scripts: create, edit and complete a task; drag reorder in a list and to the priority list; `c` to create; filters; board drag between statuses.
  - The two-browser check passes.
  - SEC-1 (task rows), SEC-4.
- **Covers:** [A §2.0–2.3](feature-inventory.md#20-task-data-model-fields-in-statetasksid), [§2.5](feature-inventory.md#25-dates-times-and-repeat-datepickerpopoverjsx-vm-vdp--lb-tmb1199-1790), [§2.13](feature-inventory.md#213-statuses-srcmodelstatusesjs-statuseditordialogjsx-vm-vsed--tn-tmb11730-12190), [§4](feature-inventory.md#4-list-views-and-dashboard) (all of §4.1–4.12), [E.2](feature-inventory.md#e2-dates-times-and-locale), [E.3](feature-inventory.md#e3-sort-orders), [E.4](feature-inventory.md#e4-empty-states-verbatim).

### Phase 6: Task detail and comments (L)
- **Goal:** the full task detail with comments, at parity. The description stays a local-mode editor until Phase 8.
- **Deliverables:**
  - `TaskDetailView`: all fields, the estimate editor, repeat rules (with completion-triggered repeats in the status transaction), and subtasks.
  - `ConvertTaskDialog` with the missing permission check fixed.
  - Task menus and links. Block reason (local editor with draft semantics).
  - Text drafts and the unsaved-changes guard for non-collaborative fields.
  - The activity feed.
  - Comments: write, edit, delete, replies, likes. The server sets `author_id`.
  - The `#comment-` deep link.
  - The **local-mode `<Editor>`** from S4, used for comments, with the `@` mention popup (R6: comments only).
  - The server-side `notify()` helper is written here so comment and assignment notifications are stored. Phase 10 builds the Inbox UI on top of it.
- **Dependencies:** Phase 5.
- **Acceptance:**
  - Visual parity for `/tasks/{id}` across field states, every task, subtask, link and comment menu, the convert dialog, the toolbar and slash menu in a comment, and the mention popup, × 4 roles × 3 viewports.
  - Behaviour scripts: edit each field; add and complete a subtask; comment, reply, like, edit and delete; `/tasks/{id}#comment-{id}` flashes the comment; the unsaved prompt on Back and on a sidebar click while a task name is dirty.
  - SEC-5 (comment authorship; delete rules), SEC-17 (comment HTML sanitised on the server; a crafted `javascript:` link is inert), SEC-18 (mention notifications only for active users with access).
- **Covers:** [A §2.4](feature-inventory.md#24-task-detail-view-taskdetailviewjsx-vm-vdt--tl-tmb3297-4069-overridden-in-tm2028-2030-2296-2349-2445-2455-2517-2523-2567-2635-2855-2857-2906-2909), [§2.6](feature-inventory.md#26-subtask-levels-and-conversion-srcmodellinksjs172-256-converttaskdialogjsx-tmconverttosubtask-tm570), [§2.7](feature-inventory.md#27-task-menus), [§2.9](feature-inventory.md#29-links-create-dialog-and-detail-_b-add-yb-editmenu-fb-display-vl-validation-tmb2714-2986), [§2.11](feature-inventory.md#211-text-drafts-and-unsaved-changes-srcmodeldraftsjs), [§2.12](feature-inventory.md#212-task-history--activity-srcmodelhistoryjs202-437-recorded-in-tmsetstate-tm1515-1535), [§3.1–3.6](feature-inventory.md#31-task-comments-data-model), [§3.9](feature-inventory.md#39-rich-text-editor-richtexteditorjsx-librichtextjs-librichtextbehaviorjs), [E.5](feature-inventory.md#e5-truncation-and-limits).

### Phase 7: Files (M)
- **Goal:** task and comment attachments, inline images, the logo and avatars, all in the private bucket.
- **Deliverables:**
  - `POST /api/w/:ws/files?ownerType=&ownerId=`: the raw body streams through the server to a server-chosen key; magic bytes and size are checked while streaming (architecture §9; no presigned PUTs).
  - `GET /api/files/:id`: a per-request policy check, then the object is streamed with `nosniff`, `Cache-Control: private` and `Content-Disposition` rules.
  - `TaskAttachments` and `CommentAttachments`.
  - The client `readInlineImage` port (1200 px, JPEG 0.85, 1 MiB) producing a Blob.
  - Image insert in local-mode editors as `/api/files/<id>` (R7).
- **Dependencies:** Phase 6.
- **Acceptance:**
  - Visual parity for attachment lists, the lightbox, and an image inside a comment.
  - Behaviour scripts: attach, open, remove and undo.
  - An SVG or HTML upload is refused or forced to download. A guest without access gets 403 on the file URL.
  - SEC-19 (all files items).
- **Covers:** [A §2.10](feature-inventory.md#210-task-attachments-taskattachmentsjsx-srclibattachmentsjs), [§3.7](feature-inventory.md#37-comment-attachments-commentattachmentsjsx), [§3.8](feature-inventory.md#38-attachment-limits-libattachmentsjs).

### Phase 8: Collaborative editing (L)
- **Goal:** notes and task descriptions are Google-Docs-style documents. Everything else about the editor looks and behaves as in the prototype.
- **Deliverables:**
  - Hocuspocus on `/api/collab`. The upgrade handler checks Origin and session. `onAuthenticate` parses `ws:<workspaceId>:note:<id>`/`ws:<workspaceId>:task:<id>` and runs the policy (`write`/`read`/`none`). `onStoreDocument` (`debounce` 2 s, `maxDebounce` 10 s) writes the Y state, derived HTML and text in one UPDATE, then emits an event.
  - The connection registry plus `revoke()`, called after every access-removing commit; the 5-minute re-check; limits per O10; graceful SIGTERM flush (S3).
  - Collab-mode `<Editor>` with `Collaboration` and `CollaborationCaret`, styled per O8.
  - Notes: `NotesView` (composer in local mode, creating the doc on close), `NoteEditorDialog`, `SharedNoteDialog` (no socket; refetch on event), the note menus, and the project notes tab.
  - The description switches to collab mode.
  - The guard narrows per O7, and close-empty deletion follows architecture §7.2.
- **Dependencies:** Phases 4, 6 and 7.
- **Acceptance:**
  - Visual parity for `/notes`, `/notes/{id}`, `/notes/{id}?owner=`, `/projects/{id}/notes[/{id}]`, the note dialog, the toolbar, slash menu and link card in a note, and the empty states. Remote carets are masked (new UI).
  - Two-context E2E: concurrent typing converges; formatting is seen remotely; an image appears as `/api/files/`; undo affects only your own text; restart mid-typing loses nothing.
  - Behaviour scripts for single-user flows (create, edit, pin, recolour, copy link, close-empty) match the prototype.
  - SEC-10 (upgrade rejects a foreign Origin or no session), SEC-11 (every `onAuthenticate` rejection case), SEC-12 (read-only update not persisted), SEC-13 (revocation closes sockets in < 1 s; re-check), SEC-14 (5 MB message and 100 msg/s flood leave the server responsive), SEC-15 (no email in awareness; no presence for read-only), SEC-17 (crafted Yjs update renders inert everywhere).
- **Covers:** [Part D](feature-inventory.md#part-d--real-time-collaboration-new-the-prototype-has-none), [D.1](feature-inventory.md#d1-which-editors-are-collaborative), [D.2](feature-inventory.md#d2-what-the-prototype-does-today-save-dirty-and-conflict-semantics), [D.3](feature-inventory.md#d3-what-changes-for-the-user), [D.4](feature-inventory.md#d4-new-ui-this-needs-all-new-needs-design-sign-off), [A §3.14](feature-inventory.md#314-personal-notes-notes-page--nb-base5773-6457-model2138-2182), [§3.15](feature-inventory.md#315-shared-note-view-sharednotedialogjsx), [§3.16](feature-inventory.md#316-project-notes-modelprojectnotesjs), [§3.9](feature-inventory.md#39-rich-text-editor-richtexteditorjsx-librichtextjs-librichtextbehaviorjs).

### Phase 9: Settings, members, departments, teams (L)
- **Goal:** every Settings tab except Trash, Imports and API, plus member administration, which is how real users get invited.
- **Deliverables:**
  - The `SettingsView` shell, tab routing and fallback, the save bar and settings drafts, and the leave guard.
  - Tabs: Profile, Notifications, Preferences (date and time, sidebar items), Workspaces, General, Tasks, Departments, Work schedule, Sprints rules, and Team and roles (members, invites, role picker, teams).
  - Role change and removal clear `place_access`, revoke sessions (removal) and tokens (demotion to guest), close sockets via `revoke()`, and write an `audit_log` row.
- **Dependencies:** Phase 3, and Phase 7 for logo and avatar upload (or stub those two controls until Phase 7 lands). Runs alongside Phases 5–6.
- **Acceptance:**
  - Visual parity for every `/settings/*` route × 4 roles × 3 viewports, plus the save bar, member, department and team menus, and the colour picker.
  - Behaviour scripts: Settings save and discard; invite an email, then sign in as that email and become active; change a role and see the UI change live in the other browser.
  - SEC-1 (settings and member rows), SEC-13 (removal and demotion close sockets), SEC-22 (audit rows for role, member and settings changes).
- **Covers:** [Part B3](feature-inventory.md#part-b3--settings-every-section) §0–11 and [§15](feature-inventory.md#15-unsaved-changes-guard-leaving-settings), [B2 §5](feature-inventory.md#5-members-roles-departments-teams-settings-and-related-dialogs-and-menus), [B1.3.4](feature-inventory.md#b134-role--capability-matrix-as-experienced-in-the-ui).

### Phase 10: Inbox and notifications (M)
- **Goal:** the Inbox at parity, delivered live.
- **Deliverables:**
  - Every notification trigger from the prototype (assign, status, due change, comment, mention, reply), honouring personal prefs. Never notify yourself, and only active members.
  - `InboxView`: groups, unread and cleared filters, the conversation pane with the comment editor, and the unread badge.
  - `inbox` events to a single recipient.
  - Read state stored on the server.
- **Dependencies:** Phases 6 and 9.
- **Acceptance:**
  - Visual parity for `/inbox`, `/inbox/{id}` and its three empty states.
  - Behaviour scripts: A assigns B, and B's badge and list update live; mark read, clear, reply from the Inbox.
  - A notification about a task B can't see is never created (test).
  - SEC-18.
- **Covers:** [A §3.10](feature-inventory.md#310-notifications-generation--delivery), [§3.11](feature-inventory.md#311-settings--notifications-personal), [§3.12](feature-inventory.md#312-inbox-inboxviewjsx-base12227-12658), [§3.13](feature-inventory.md#313-follow--unfollow), [§2.14](feature-inventory.md#214-notifications-and-follow-triggered-by-task-changes-summary-full-details-in-the-inbox-inventory).

### Phase 11: Time tracking, Timesheet, Workload, Team page (L)
- **Goal:** the timer, time entries and every time view.
- **Deliverables:**
  - The `time_entries` table and endpoints (own entries only; managers and owners may delete). Breaks and working time. Manager time and billable.
  - The server-side per-person timer with live cross-device updates. `HeaderTimer`, `LogTimeDialog`, `TimeEntryEditor` and `DurationSuggest`.
  - `TimesheetView` (grid and entries views), `WorkloadView`, `WorkWeekPopover`, the Team page (team list, priorities, team workload and timesheet, logged vs estimate, report), and `TimeReport`.
- **Dependencies:** Phases 6 and 9.
- **Acceptance:**
  - Visual parity for `/timesheet`, `/workload` and `/team[/{id}]` in every tab and week state, × 4 roles × 3 viewports.
  - Selector parity for the time views.
  - Behaviour scripts: start, pause and stop the timer, then log time; edit a cell; add and remove a timesheet row; the timer stops in tab B when stopped in tab A.
  - SEC-5 (time entry rules), SEC-1.
- **Covers:** [B1.4](feature-inventory.md#b14-time-tracking-core), [Part B2](feature-inventory.md#part-b2--timesheet-workload-team-time-report-sample-time-people-menus) §0–4.

### Phase 12: Sprints (M)
- **Goal:** sprint planning, start and complete at parity.
- **Deliverables:**
  - Sprints CRUD with one active sprint (a partial unique index).
  - `POST /m/sprint.start` and `POST /m/sprint.complete`, each in one transaction, with `done_stats` and moving unfinished tasks.
  - `AllSprintsView`, `SprintsView` and `SprintTaskTable`.
  - Load and capacity, out of sprint, outcome, and the project sprint filter.
  - Days off from the seed in preview only (O14).
- **Dependencies:** Phases 6 and 9.
- **Acceptance:**
  - Visual parity for `/sprints` and every sprint dialog.
  - Selector parity for the load formulas.
  - Behaviour script: create, start and complete a sprint, moving tasks.
  - Sprint overview visibility follows the O5 answer. `done_stats` visibility follows D5.
  - SEC-1, SEC-22 (sprint complete audited).
- **Covers:** [B1.5](feature-inventory.md#b15-sprints), [A §2.8](feature-inventory.md#28-sprint-and-outcome-fields-taskplanningfieldsjsx-sprintsjs678-760).

### Phase 13: Trash and undo (M)
- **Goal:** Trash, Restore and the 6-second Undo toast across tasks, notes, comments, entries, links and attachments.
- **Deliverables:**
  - `trash` rows written by every delete path, which has already been stamping `deleted_batch` since Phase 1.
  - `POST /m/undo {batchId}` and `POST /m/trash.restore`, both under policy.
  - `POST /m/trash.deleteAll` with explicit ids, restricted per O5.
  - `UndoToast` (pause on hover and focus, Mod+Z outside text fields) and Settings → Trash with `TrashDeleteDialog`.
  - Restoring a doc re-allows sockets. Trashing one closes them.
- **Dependencies:** Phases 6, 8 and 9.
- **Acceptance:**
  - Visual parity for `/settings/trash` × 4 roles and the toast states.
  - Behaviour scripts: delete a task, then undo with the button and with Mod+Z; delete a note and restore it from Trash; delete a comment, then undo.
  - A personal note's trash entry is visible only to its owner.
  - SEC-1 (trash rows), SEC-13 (trash closes sockets), SEC-22 ("Delete all" audited).
- **Covers:** [A §1.10](feature-inventory.md#110-trash), [§1.11](feature-inventory.md#111-undo-toast), [§2.16](feature-inventory.md#216-undo-toast-for-task-deletions-historyjs5-200-tmundotoast-tm1613), [B3 §12](feature-inventory.md#12-trash-settabtrash).

### Phase 14: Search (S)
- **Goal:** header search at parity over scoped data.
- **Deliverables:**
  - Client-side search over the scoped snapshot, as in the prototype (architecture §3.6): tasks, projects, personal notes and project notes, with the prototype's ranking, caps (5/4/4) and snippet rules from the ported `search.ts`. No search endpoint unless S8 moves done tasks out of the snapshot.
  - `SearchDialog` with `aria-activedescendant`.
- **Dependencies:** Phases 5 and 8.
- **Acceptance:**
  - Visual parity for search with results, no results, and a note snippet.
  - Behaviour script: `/` then type, arrow, Enter opens the item.
  - A guest's search never returns an unshared item. Ranking unit tests match `search.js` on the seed.
- **Covers:** [A §1.9](feature-inventory.md#19-global-search).

### Phase 15: API tokens, export, imports UI (M)
- **Goal:** the Integrations tabs at parity, with the API made real and read-only.
- **Deliverables:**
  - `api_tokens`: `tsk_` + random bytes, stored as a SHA-256 hash, `last4`, max 50, expiry enforced, re-auth within 10 minutes before creation, scope `read`, revoked on removal or demotion, rate limited, `last_used_at` updated at most once a minute.
  - Bearer auth on GET routes only.
  - Export runs on the server, scoped, with the CSV formula injection fixed (`integrations.js:178`), and is audited.
  - The Imports UI is built as in the prototype and still ends in its "available in the full version" toast (inventory #4).
- **Dependencies:** Phase 9.
- **Acceptance:**
  - Visual parity for `/settings/api` and `/settings/imports`, every dialog, and the shown-once token state.
  - Behaviour scripts: create, copy and revoke a token; an export downloads.
  - A token can't call a POST, can't manage tokens, and stops working after the user is demoted to guest. A CSV cell starting with `=` is neutralised.
  - SEC-20, SEC-21, SEC-22.
- **Covers:** [B3 §13](feature-inventory.md#13-imports--exports-settabimports-integrations), [B3 §14](feature-inventory.md#14-tasky-api-tokens-settabapi-integrations).

### Phase 16: Scheduled jobs (S)
- **Goal:** the prototype's time-driven behaviour runs on the server.
- **Deliverables:** one 60 s `setInterval` running these jobs under a session-level `pg_try_advisory_lock` per job (architecture §10), with `job_runs` rows for daily jobs:
  - `repeats` (on-schedule repeats with catch-up; quiet; `FOR UPDATE SKIP LOCKED`)
  - `trash-purge` (30 days, including the purged rows' files and bucket objects)
  - `inbox-cap` (newest 200 plus all unread)
  - `doc-size-log` (log docs over 1 MiB, security.md §6.8)
  - session and verification cleanup
  - `due-reminders` only if O11 says build it
- **Dependencies:** Phases 7, 10 and 13.
- **Acceptance:**
  - Vitest with a fake clock: each job is idempotent across two runs and two overlapping processes.
  - A repeating task due yesterday produces its next copy exactly once, and the other browser sees it live.
  - SEC-16 (job events use the same recipient rule).
- **Covers:** [A §2.5](feature-inventory.md#25-dates-times-and-repeat-datepickerpopoverjsx-vm-vdp--lb-tmb1199-1790) (repeat), [A §1.10](feature-inventory.md#110-trash) (purge), [A §3.10](feature-inventory.md#310-notifications-generation--delivery) (cap).

### Phase 17: Hardening and launch (M)
- **Goal:** pass the full security gate and the parity definition of done, then go live.
- **Deliverables:**
  - CSP shipped report-only, fixed, then enforced, with HSTS and the other security.md §8.8 headers.
  - Log redaction (no doc content, emails, tokens or cookies). Rate limits on Better Auth, the API and the WS.
  - A restore drill from PITR and from the nightly `pg_dump`.
  - A load check: 100 SSE connections and 20 concurrent docs on one instance, with event-loop lag p95 < 50 ms.
  - The full parity suite and the full SEC-1…SEC-27 run.
  - The launch runbook (§6).
- **Dependencies:** all phases.
- **Acceptance:**
  - Every item in [security.md §10](security.md#10-acceptance-checklist-gate-before-real-data-goes-in) is ticked with a linked test or evidence, including SEC-23 (headers), SEC-24 (restore drill done) and SEC-26 (logs checked).
  - The §5 definition of done is met.
  - The owner signs off the new UI (D.4) and the intentional-differences list.
- **Covers:** [Feature map](feature-inventory.md#feature-map-top-level-checklist) (every row ticked).

## 5. Definition of done for parity

1. **Same data:**
   - The prototype is seeded from `fixtures/seed.json` through localStorage, and the new app through `pnpm db:seed`. Both use the same IDs, a frozen clock (`page.clock.install`), `reducedMotion: 'reduce'`, and a CSS kill-switch for carets and `zt-logo-breathe`.
   - Captures wait for `document.fonts.ready` and for "Loading page…" to clear.
2. **Pixel threshold:**
   - Playwright `toHaveScreenshot` compares each new-app capture with **the prototype's capture of the same state**, not with a stored golden. Settings: `maxDiffPixelRatio: 0.001`, `threshold: 0.1`.
   - Captures run only in CI, in one pinned Chromium on Linux.
   - Masks are allowed only for:
     - new UI (remote carets and presence)
     - the profile control that replaces the demo AccountSwitcher
     - avatar images whose URLs differ
   - Each mask is listed in `parity/masks.ts` with a reason.
3. **Matrix:**
   - **Every route** in [B1.2.1](feature-inventory.md#b121-url-table) × **4 roles** (owner, manager, member, guest: the four seed users) × **3 viewports** (1440×900, 1024×768, 390×844). A role that can't open a route is captured on the access result instead (redirect or `AccessMessage`).
   - Add **state captures**: every menu, popover and dialog open; search with results; the undo toast; both SyncNotice variants; every verbatim empty state in [E.4](feature-inventory.md#e4-empty-states-verbatim); board vs list; the mobile drawer open; the guest with nothing shared.
   - `captures.ts` is the single list. A phase owns the rows for its routes.
4. **Selector parity:** for each view, the selector output on the seed equals the prototype's `renderVals()` output for the same fields.
5. **Behaviour scripts:**
   - The same Playwright script runs against both apps and asserts DOM text, URL and focus, not pixels.
   - The minimum set:
     - create, edit, complete and delete a task, then undo (button and Mod+Z)
     - drag reorder in a list and in the sidebar
     - start, pause and stop the timer, then log time
     - keyboard: `/`, Mod+K, `c`, `n`, `?`, `g d`/`g i`/`g m`/`g r`/`g t`/`g w`, J/K/Enter, the Esc order in [E.1](feature-inventory.md#e1-keyboard)
     - the unsaved-changes prompt on Back and on a sidebar click
     - sprint create, start and complete
     - share with a guest, then the guest sees only that project
     - Settings save bar: save and discard
     - the `#comment-` deep link flashes the comment
     - rich text: each block shortcut, slash menu filter, link popup validation, checklist toggle, paste of Markdown
   - Scripts that the prototype can't run (two-user live updates and collaboration) run against the new app only and are labelled that way.
6. **Intentional differences:** each one is listed in `parity/differences.md` with a pointer to security.md §7 (a security fix), Part D (collaboration) or an owner decision. Anything not on the list is a bug.

A phase is done when its rows in `captures.ts`, its behaviour scripts and its SEC items are green in CI on `main`, and the slice is demoed on preview.

## 6. Launch plan

**Data: start empty.**
- The prototype has no server data. `DemoStore` persists to each browser's localStorage (`src/demo/DemoStore.js:370, 699`), and the deployed build is a static OpenNext Worker (`wrangler.jsonc`) with no storage binding.
- Anything a person typed into the demo exists only in their own browser, and most of it is seed sample data. **We migrate nothing.**
- If the owner names a browser that holds real work, the Phase 1 seed importer can load that one exported blob as a one-off. This is a Later item, not launch scope.

**Steps:**
1. **Prod bootstrap:** run migrations. A one-off SQL script adds the owner's email to `creator_allowlist` (O2). The owner signs in, creates the workspace at `/create-workspace`, and sets up spaces, projects, departments, teams, work schedule and sprint rules.
2. **Pilot (week 1):** the owner adds 5 staff in Settings → Team. There's no email, as in the prototype (inventory #22), so the owner sends the URL in the office chat. Each pilot user signs in with Google and is linked to their invite. Daily check: error logs, event-loop lag, the audit log, and any parity bug reports.
3. **Go/no-go for everyone:** no open Sev-1 or Sev-2 bugs, a clean week of logs, and a restore drill done (SEC-24).
4. **Full rollout (week 2):** invite the remaining ~25 people in one batch. Hold a 15-minute walkthrough covering what's new: live updates, co-editing, and "nothing needs saving in notes".
5. **Guests last (week 3):** invite guests only after a test guest account has confirmed it sees nothing outside its shared project.

**Rollback:**
- **Bad deploy:** redeploy the previous image on the host (one click on Render). Migrations are additive-first, so the previous image runs on the new schema. A destructive migration ships only in a later release, after the code that stopped using the column is live.
- **Bad data:** use Postgres PITR to a new instance and repoint `DATABASE_URL`. Y.Doc state lives in Postgres, so documents roll back with it. The bucket has object versioning on.
- **Collab broken in prod:** an env flag `COLLAB_READONLY=1` makes `onAuthenticate` return read-only for everyone. Docs stay readable while we fix it, and no data is lost.
- **Abandon:** the prototype was never the system of record, so there is nothing to roll back to. A failed launch means staying on the current tools until we fix the problem.

## 7. Risks

| # | Risk | Likelihood / impact | Mitigation |
|---|---|---|---|
| 1 | The `renderVals` rewrite (~12,850 lines with minified names) drifts from the prototype | High / High | Selector-parity snapshots per view. A phase isn't done until they're green. Each minified `renderVals` field needs a hand-written name mapping to the new selector; budget roughly 10–20% extra on every UI phase for it. |
| 2 | TipTap can't match the 3,577-line `richTextBehavior.js` at pixel level | Medium / High | Spike S4 first. Custom nodes where TipTap's don't match. Phase 8 sized L with a re-estimate gate. |
| 3 | Custom server + Hocuspocus v4 upgrade routing breaks on a Next or Hocuspocus upgrade | Medium / High | S1 plus a permanent E2E (open socket, type, reload). Pin exact versions and upgrade deliberately. |
| 4 | Revocation misses a path and a removed user keeps a live socket | Medium / High | One `revoke()` called from every access-removing mutation, the 5-minute re-check, and SEC-13 tests. |
| 5 | Tailwind or Chromium drift changes pixels | Medium / Medium | Exact pins. Diffs in CI only. Upgrade only with a full parity run. |
| 6 | The host proxy buffers SSE or cuts idle connections | Low / Medium | S6 before committing to a host. Heartbeats. Reconnect triggers a re-snapshot. |
| 7 | The snapshot grows past budget | Low / Medium | S8 budget. Done tasks older than 30 days are lazy, and search then gets a server half. |
| 8 | Optimistic `apply` and server results diverge | Medium / Medium | Shared pure `apply` modules. Tests assert client-apply equals the server result on the seed. |
| 9 | Owner decisions arrive late and block phases | Medium / Medium | Defaults reproduce the prototype. Decisions are gated per phase (§3). |
| 10 | One process is a single point of failure | Low / Medium | Health checks and fast restart. Clients hold unsynced edits and resend. A deploy blip of 5–20 s is accepted. |
| 11 | The test-only sign-in leaks into production | Low / High | Compiled out of prod builds. A prod smoke test asserts 404. |
| 12 | Global DOM-observer primitives get "improved" into per-component hooks and behave differently | Medium / Low | Port them as they are. Behaviour scripts cover menus, focus and tooltips. |

## 8. Later (not in this plan)

- **Horizontal scale:** Redis for Hocuspocus and the event bus, more than one instance, and sticky sessions. Not needed at 30–100 users.
- **Offline documents** across reloads (`y-indexeddb`).
- **Mentions in notes and descriptions** (needs its own design).
- **Due-date reminder job and digest emails** (unless O11 says build reminders). Any email delivery, including invite emails.
- **Real imports** (ClickUp, spreadsheet) and a **write** API.
- **HRMS integration** for days off.
- An audit-log screen for the owner (SQL query until then).
- Following tasks UI, calendar view, bulk actions, ownership transfer and workspace deletion. All are absent in the prototype (inventory #1, #5).
- A one-off import of a prototype localStorage blob, if the owner asks for it.
- Dark theme and design tokens (R5 deliberately has none).
