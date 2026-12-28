# Tasky v2: Architecture

Status: architecture for the v2 rebuild, written 2026-11-30. It replaces the earlier "keep the frontend, swap DemoStore, Cloudflare D1" design, which is obsolete.

The new product is a fresh codebase. The prototype at `D:\Blinto\tasky\tasky-app` is the spec for UI and behaviour; its stylesheet, design values, fonts and SVG markup are ported, while component, state and logic code are written fresh.

Companion documents:
- [feature-inventory.md](feature-inventory.md): what the product does, with code references. Product questions are in its [open product decisions](feature-inventory.md#open-product-decisions-consolidated).
- [security.md](security.md): threat model, authorization matrix and security requirements. Where this document and security.md overlap, security.md sets the requirement and this document says how it is built.

**Conventions.** Prototype paths are relative to `src/`. Abbreviations:
- TM = `model/TaskyModel.js`
- TMB = `model/TaskyModelBase.js`
- P = `model/permissions.js`
- RTB = `lib/richTextBehavior.js`
- TDV = `components/views/TaskDetailView.jsx`

Library facts were checked on 2026-11-30 against npm and the official docs: `next` 16.4.6, `@hocuspocus/server` 4.9.0, `better-auth` 1.7.29, `@tiptap/*` 3.35.1, `yjs` 13.6.33. Anything not confirmed is marked **Unverified** and has a spike in §16.

---

## 1. Summary

| Layer | Choice |
|---|---|
| App | One Next.js 16 app (App Router, TypeScript, React 19, Tailwind v4 pinned to the prototype's version), run as **one long-running Node 22 process** in a container |
| Entry point | A small custom `server.ts`: it serves Next, the SSE stream `/api/events`, and the Hocuspocus WebSocket `/api/collab`, all on one port |
| Client data | One normalised client store (~150 lines, no dependency), hydrated from a server-scoped workspace snapshot. Mutations are optimistic and go to route handlers |
| Live updates | **Two channels:** SSE for "changed {type,id}" invalidations, and a Hocuspocus WebSocket only for open documents |
| Collaborative editing | Yjs + Hocuspocus 4 + TipTap 3 for notes and task descriptions. One Y.Doc per document, stored as binary in Postgres with a derived HTML and text copy |
| Database | Managed PostgreSQL 16+ with Drizzle ORM; Drizzle Kit migrations |
| Auth | Better Auth, Google only, DB sessions in an httpOnly cookie. Roles and project access live in our own tables |
| Files | A private S3-compatible bucket (Cloudflare R2), uploaded and downloaded through the server |
| Jobs | In-process timers under Postgres advisory locks |
| Hosting | Render (web service + Render Postgres) plus R2. The owner decides (§15) |
| Tests | Vitest; Playwright for E2E and for **visual parity against the running prototype** with the same seed |

### What changed from the prototype

| Prototype | v2 |
|---|---|
| All data in one localStorage blob (`demo/DemoStore.js`) | Postgres, behind route handlers that apply a single policy module |
| Every client holds the whole workspace; guest scoping is client-only (`scopeStateToGuest`, P:172-280) | The server sends each user only what they may read ([security.md F1, F2](security.md#7-findings)) |
| Side effects run in `TM.setState` (TM:717-1568) in the browser | The same rules run on the server, inside one transaction per action |
| Cross-tab sync through `storage` events (`components/TaskyDemo.jsx:385-404`) | SSE invalidations from the server to every allowed client |
| Rich text: a `contentEditable` wrapper plus RTB, saved as drafts on blur or after 30 s | TipTap on Yjs: concurrent typing merges and is always saved |
| Mock sign-in and an account switcher | Google sign-in through Better Auth, with an invite-only gate |
| Projects, trash owners and favourites matched by **name** in several places | Every reference is a foreign key **id** |
| Inline images and small attachments kept as data URLs | Files in a private bucket; documents hold URL nodes only |
| Repeats caught up every 60 s in the visible tab (`TaskyDemo.jsx:367-382`); trash purged on load (`DemoStore.js:406-409`) | Server jobs |

---

## 2. System overview

### 2.1 Diagram and process model

```
 Browser
   │  HTTPS: pages, /api/w/:ws/* JSON, /api/files/*    ─┐
   │  SSE:   GET /api/events     (invalidations)         │ same origin, same port
   │  WSS:   /api/collab         (Yjs, only while an     │
   │          editor is open)                            ─┘
   ▼
 ┌──────────────────── one Node 22 process (container) ────────────────────┐
 │ server.ts                                                               │
 │  ├─ http.createServer                                                   │
 │  │   ├─ GET /api/events  → sse.ts (plain Node res.write, not Next)      │
 │  │   └─ everything else  → next.getRequestHandler()                     │
 │  ├─ 'upgrade' /api/collab → Origin + session check → Hocuspocus         │
 │  ├─ jobs.ts: setInterval(60 s) → runDueJobs() under pg advisory locks   │
 │  └─ globalThis.__tasky = { bus, hocuspocus, collabRegistry }            │
 │ Next App Router: pages, route handlers (/api/w/...), Better Auth route  │
 └─────────────────────────────────────────────────────────────────────────┘
        │ Drizzle (node-postgres pool)              │ aws4fetch (SigV4)
        ▼                                           ▼
   Managed Postgres (PITR)                  R2 private bucket
```

**One process does everything, except Claude's work.** At 30–100 users one instance is plenty: no Redis and no queue service. The one separate worker is the optional AI runner: a program on its own server that asks for work over `/api/runner/*` ([§10.1](#101-the-ai-runners-queue)) and never touches the database. Horizontal scaling (a Redis extension for Hocuspocus and the event bus) is "later".

**Why two live channels.** Hocuspocus stateless messages belong to a document (`onStateless({document})`). Pushing workspace-wide invalidations through them would need a dummy "control" document per user, open on every page even when no editor is, and coupled to Hocuspocus v4 internals. SSE is about 60 lines of our own code, reconnects on its own through `EventSource`, and lives independently of editors. Both channels run in the same process and share the same session check and policy.

**The Next.js custom server** is still supported with the App Router: <https://nextjs.org/docs/app/guides/custom-server> (updated 2026-08-24). What it costs:
- **No standalone output.** The docs say standalone mode "does not trace custom server files … These cannot be used together." The image ships the normal `.next` build plus production `node_modules`. That is bigger, and acceptable at this scale.
- **Next does not compile `server.ts`.** Build it with `tsc` (`tsx` in dev).
- Headers set after `handle(req,res)` are silently dropped.

**Module singletons.** `server.ts` and the Next bundle are separate module graphs, so an imported singleton would exist twice. The event bus, the Hocuspocus instance and the collab connection registry live on `globalThis.__tasky`. Route handlers reach them through one accessor, `runtime()`.

### 2.2 Upgrade routing: the Next upgrade-handler gotcha

Verified in Next's source, not in its docs:
- On the first request, Next attaches its own `upgrade` listener to the server (`setupWebSocketHandler`; the handler is in `packages/next/src/server/lib/router-server.ts`, ~762–856).
- That handler resolves the URL against the route table and calls `socket.end()` if any route matches.
- Our `app/[workspace]/[[...path]]` route matches every path, so Next would close `/api/collab` sockets right after we accept them.

**Fix:** `server.ts` wraps `server.emit` so that `upgrade` events for `/api/collab` go only to our handler. Everything else, including dev HMR at `/_next/hmr` (the path in `next` 16.4.6), falls through to Next. This is about 5 lines, with an E2E test: load a page, open a document, type, reload, and check the text is still there.

The `/api/collab` upgrade handler then:
1. Rejects any `Origin` other than the app origin with a 403 and destroys the socket (CSWSH; [security.md §4.5](security.md#45-csrf-and-origin-checks)).
2. Validates the session from the cookie, `auth.api.getSession({ headers })`, and rejects if there is none.
3. Hands the socket to Hocuspocus with `{userId, sessionId}` in the connection context.

**Hocuspocus on an existing server.** "When you don't call `listen()` on Hocuspocus, it will not start a WebSocket server itself" (<https://tiptap.dev/docs/hocuspocus/server/examples>). In v4, `hocuspocus.handleConnection(ws, request: Request, ctx)` takes a web `Request`, and the server is built on crossws (<https://tiptap.dev/docs/hocuspocus/server/usage>). We accept the upgrade with the crossws Node adapter, which Hocuspocus already depends on. The wiring is copied from Hocuspocus's own `Server` (`packages/server/src/Server.ts` in 4.9.0): `crossws({ serverOptions: { maxPayload }, hooks: { open: peer → handleConnection(peer.websocket, peer.request, ctx), message → handleMessage, close → handleClose } })`, then `handleUpgrade(req, socket, head)`. Because we don't use that `Server`, its `websocketOptions` setting does nothing for us: `maxPayload` goes in our own crossws `serverOptions` (§7.8). The `onRequest`, `onUpgrade` and `onListen` hooks don't fire in this mode, and we don't need them. Spike S1 still proves it end to end.

**Reserved slugs.** `/api/...` cannot collide with a workspace slug: `api` is already in `RESERVED_SLUGS` (`lib/routes.js:21`). Port that list unchanged.

### 2.3 Request paths

| Path | Flow |
|---|---|
| **Page load** | `app/[workspace]/layout.tsx` (Server Component) reads the session and the membership for the slug. With no session it redirects to `/login?next=`; with no membership it renders `/no-access`. It then builds the scoped snapshot and passes it as `initialSnapshot` to the client `<WorkspaceApp>`, so first paint needs no second round trip. |
| **Mutation** | The client applies the change to its store and renders at once, then sends `POST /api/w/:ws/m/:name`. The handler authenticates, checks membership and Origin, validates with zod, runs one transaction, and publishes events after commit. On error the client rolls back and shows `SyncNotice`. |
| **Live event** | After commit, `bus.publish({type,id,op})` goes to each SSE connection whose user may read the item. The client refetches that entity, or the snapshot for coarse types, and swaps it into the store. |
| **Document edit** | Opening a note or description opens a `HocuspocusProvider` on `/api/collab` for `ws:<workspaceId>:note:<id>` or `ws:<workspaceId>:task:<id>`. `onAuthenticate` runs the policy. Keystrokes sync within ~50 ms. The store is debounced 2–10 s and writes the Y.Doc plus derived HTML and text, then publishes a `note` or `task` invalidation for lists and previews. |

---

## 3. Frontend

### 3.1 How the prototype produces its look

| Aspect | Facts (measured) |
|---|---|
| Stylesheet | `app/globals.css`, 3,595 lines. It imports only Tailwind's `theme.css` and `utilities.css`, with **no preflight** (`globals.css:1-5`). 263 distinct `.zt-*` selectors, 114 `!important`. No dark theme anywhere in `src`. |
| Breakpoints | 380, 767, 1023, 1279, 1439 and 1799 px, plus `(hover: none)`, `(pointer: coarse)` and `prefers-reduced-motion`. CSS variables are layout-only (`--mt-cols`, `--zt-gutter`, `--zt-bottom`, `--zt-task-indent`). |
| Class strings | Inline in JSX: 2,558 `className=` in `components/`, 1,582 Tailwind arbitrary-value tokens (`h-[32px]`, `[color:#374151]`), 522 of them with a hex value. |
| Inline styles | 455 `style={{…}}`, with values from the view model, e.g. `toolbarStyle()` (`components/views/SprintsView.jsx:21-27`). |
| `renderVals()` | TMB:164 runs to the end of the class at :13015, one method of about 12,850 lines, extended at TM:1782. It holds 606 hex literals. Across all JS/JSX there are 2,984 hex literals but only **114 distinct** values. `AppRoot.jsx:56` calls it on every render and every page receives the result as one `v` prop. |
| Fonts | Self-hosted Inter woff2 at 400/500/600/700 (`public/fonts/*`, `globals.css:11-39`). `next/font` is not used. |
| Icons | No icon set: 393 inline `<svg>` in 76 files, plus about 20 SVG strings in RTB. |
| Root DOM | `<div id="root">` (`app/layout.jsx:20`); focus management and the comment-anchor observer depend on it. `themeColor` is `#EEF0F3`. |

### 3.2 Parity strategy

**Copy the visual layer byte for byte, and rewrite only the behaviour layer.** Pixels come from three inputs: CSS, class strings and computed inline styles. If all three are identical and Tailwind generates the same utilities, the pixels are identical.

| What | Approach |
|---|---|
| `globals.css` | Port verbatim, minus the demo rules (§3.6). Same `@import` header, no preflight. A unit test diffs the port against the prototype file minus an explicit list of removed ranges. |
| Fonts, logo | Copy `public/fonts/*.woff2` and `tasky-logo.svg` with the same `@font-face`. **No `next/font`:** it renames the family and injects fallback metrics, which shifts layout. |
| Class strings, DOM | Copy each `className` verbatim. Keep DOM nesting, element types, `zt-*` names, `data-*` hooks (`data-tip`, `data-task-id`, `data-nav-row`, `data-sort-id`, `data-zt-root`, `data-mode`) and ARIA attributes. CSS and behaviour select on them. |
| Colours | **Copied as-is, with no token layer.** There is no second theme, so tokens would add churn and risk with no user benefit. An ESLint `no-restricted-syntax` rule fails on any hex outside the 114-value allow-list extracted from the prototype. The palettes that are data (priority TMB:169-175, `TEAM_COLORS` and `NOTE_COLORS` in `lib/colors.js:1-27`) go in one `ui/palette.ts`. |
| Computed styles | `renderVals` becomes typed per-view selectors that return the **same literal values** for the same state. Selector-parity tests compare them with the prototype's `renderVals()` on the seed (§12). |
| SVG icons | Markup moves to `ui/icons.tsx` as named components, attributes and paths copied character for character. Deduplicating 393 copies is the only refactor here that pays for itself. |
| Copy text | All visible strings, `aria-label`s, `data-tip` texts, placeholders and toast texts are copied verbatim. They are spec. |
| Tailwind | Keep v4, pinned to the version the prototype resolves (`^4.3.3`) along with `@tailwindcss/postcss`. Rewriting ~1,580 arbitrary-value classes as CSS would be the largest and riskiest diff in the project. |

### 3.3 Routing

`lib/routes.js` is the authoritative URL table. The README table leaves out `/sprints` and `settings/tasks|imports|api`.

| URL | Prototype source | Guard (`routes.js`) |
|---|---|---|
| `/` | `app/page.jsx` → `components/RootRedirect.jsx:9-20` (last workspace / `/create-workspace` / `/no-access` / `/login`) | — |
| `/login?next=`, `/no-access`, 404 (`app/not-found.jsx`) | `app/login`, `app/no-access` | — |
| `/create-workspace` | `app/create-workspace/page.jsx` | approved creators only |
| `/{ws}` → dashboard; uppercase → lowercase redirect | `app/[workspace]/layout.jsx:7-22`, `[[...path]]/page.jsx:7-14` | slug check `routes.js:139-141` |
| `/{ws}/dashboard`, `inbox`, `inbox/{id}`, `my-tasks`, `managed` (alias `assigned`), `notes`, `notes/{id}[?owner={uid}]`, `timesheet`, `workload`, `sprints` | `routes.js:144-161, 290-299, 344-345`; shared note `TaskyDemo.jsx:104-118` | — |
| `/{ws}/team`, `team/{teamId\|default}` | `routes.js:300-306` | not member/guest |
| `/{ws}/settings/{profile, notifications, preferences, workspaces, trash, general, tasks, departments, work-schedule, sprints, team, imports, api}` | `routes.js:164-179, 307-314` | `departments/sprints/imports`: not member/guest; `api`: not guest; `workspaces`: `showsWorkspacesTab` |
| `/{ws}/spaces/{id}`, `projects/{id}`, `projects/{id}/notes[/{noteId}]` | `routes.js:315-343` | project access |
| `/{ws}/tasks/{id}` (+ `#comment-{id}`) | `routes.js:225-227, 277-284`; anchor `AppRoot.jsx:157-185` | real, non-draft task |

**Mapping.** Keep the prototype's structure, which is already minimal:
- `app/[workspace]/layout.tsx` is a Server Component that does the session and membership check (today on the client, `TaskyDemo.jsx:64-100`) and renders the redirect, `notFound()` or `AccessMessage` on the server.
- It mounts one client `<WorkspaceApp>` with `ssr: false` and the same `LoadingScreen` fallback ("Loading your workspace…", `components/WorkspaceClient.jsx:9-12`).
- `routes.ts` is a typed port of `routes.js`: `pathFromState`/`stateFromPath`, `CLOSED_PANELS`, `RESERVED_SLUGS`.
- URL↔state sync uses `history.pushState`/`replaceState` exactly as `TaskyDemo.jsx:199-252` does. App Router keeps `usePathname` in sync with native `pushState` (added in Next 14.1; **Unverified** for every case on Next 16, spike S7).

**Why not one App Router route per page:**
1. A task opens over the current page when clicked inside the app, but over My Tasks on a fresh load (`routes.js:279-284`).
2. The unsaved-changes guard must veto navigation (TM:717-760, `TaskyDemo.jsx:276-348`), and App Router has no blocking API.
3. The shell must stay mounted, keeping the timer, sidebar scroll and open menus.

### 3.4 Client store

The prototype keeps one state object. `StateContainer.setState` merges into it (`model/StateContainer.js:7-14`), `TM.setState` runs every side effect synchronously, and `renderVals()` derives every view from the whole state. Every interaction is local, so the parity bar is "zero visible latency".

**Decision: one normalised client store**, about 150 lines on `useSyncExternalStore`, with no new dependency. It is the only option that keeps the prototype's model of one store with pure derived views. Selectors that read across all tasks (Dashboard, My Tasks, Workload, Sprints) read one store, the way `renderVals` does. (TanStack Query was considered and rejected, §14.)

**Shape:**
- `server`: the normalised, server-scoped data: `tasks`, `projects`, `folders`, `spaces`, `sprints`, `notes`, `inbox`, `people`, `settings`, my `profile`, `prefs` and `timer`. It is hydrated from the snapshot (§5.1). Lazy slices merge into the same store when they arrive.
- `pending`: a queue of optimistic mutations, each `{clientMutationId, name, args, apply(state)}`.
- `ui`: page, panels, menus, filters and drafts (the `CLOSED_PANELS`/`NAVIGATION_KEYS` keys, `routes.js:191-215`, `model/drafts.js:9-37`). Per-person preferences in `PER_ACCOUNT_KEYS` (`demo/mockData.js:222-283`) are saved to the server; transient UI state stays local.
- What the user sees is `pending.reduce(apply, server)`. Selectors are memoised per slice.

**Lazy data**, fetched when first needed and merged in: comments, activity (`MAX_TASK_ACTIVITY` 200, `model/history.js:16`), task attachments and file lists, time entries by date range, trash, import history, and Y.Doc content (which only the editor loads, over `/api/collab`). The snapshot carries counts where a list shows them.

**Mutation flow:**
1. Run the pure `apply` (shared code in `shared/mutations/*.ts`, also used by the server) and render immediately.
2. `POST /api/w/:ws/m/:name` with zod-validated `args` and the `clientMutationId`.
3. On success, drop the entry and merge the returned rows into `server`.
4. On failure, drop it and show `SyncNotice` ("Changes couldn't be saved / Retry saving / Discard changes", `components/SyncNotice.jsx:1-55`). That UI already exists.

**Ids are generated by the client** with the prototype's `createId` (`lib/ids.js:1-13`: 10 chars, base36). The URL can move to `/tasks/{id}` at once, as today. The server validates the format `^[0-9a-z]{10}$` and the primary key rejects duplicates; on a 409 the client regenerates and retries once.

**Invalidation handling:**
- An event `{type, id}` triggers a scoped refetch of that entity (e.g. `GET /api/w/:ws/tasks/:id`). `access`, `member` and `settings` events refetch the snapshot.
- Events are coalesced over 100 ms.
- Pending mutations re-apply on top, so in-flight edits never flicker.
- While a drag is in progress (`.zt-sorting`, `lib/sortable.js`) or a field is focused, the new value is held and applied when the gesture ends.
- **On SSE reconnect the client re-fetches the full snapshot.** There is no replay log.

**Trade-offs:**
- The shared `apply` functions duplicate server logic. Parity tests assert that client apply and server results match on the seed.
- The snapshot is O(workspace). That is fine at this size; it is measured in spike S8.
- Server-only side effects (notifications, activity, repeats) arrive one event later than in the prototype.

### 3.5 Component and build slices

| Slice | Contents |
|---|---|
| 0 Foundation | `globals.css` port, fonts, `ui/icons.tsx`, `ui/palette.ts` and the hex lint; the `routes.ts` port; the store and the mutation and invalidation plumbing; the parity harness (§12) |
| 1 Shared primitives | Popover positioning (`hooks/usePopoverPosition.js:42-46`, `components/PopoverClamp.jsx:5-94`: a global MutationObserver nudges every `.zt-popover`); menus (`hooks/useMenuKeys.js:3-25`); `Tooltip` (`components/Tooltip.jsx:4-82`: one delegated `[data-tip]` listener, 350 ms delay); `InfoTip`; modal focus trap (`hooks/useModalFocus.js:5-163`: a global observer over `#root` with `inert`); `SortableList` (`lib/sortable.js:55-292`: pointer drag, overlay clone, edge auto-scroll); date picker (`components/views/DatePickerPopover.jsx`, 734 lines, `hooks/useCalendarKeys.js`); `SelectMenu`; time pickers; `Kbd`/`ShortcutsDialog`; `ImageLightbox` |
| 2 Shell | `AppShell`, `Sidebar` (1,114 lines), `Topbar` (474), `SearchDialog`, `UndoToast`, `SyncNotice`, `UnsavedChangesDialog`, `ErrorBoundary`, `LoadingScreen`, `AccessMessage`, `LoginPage`, `CreateWorkspacePage`, `WorkspaceSwitcher` |
| 3 Tasks | `MyTasksView` (1,492; also Managed by Me and project views), `TaskDetailView` (1,857), `CreateTaskDialog` (691), task/subtask/link/member menus, filters, `StatusEditorDialog`, `ConvertTaskDialog`, comments and attachments, `SpaceView`, `ProjectShareDialog` |
| 4 Rich text and notes | the editor (§7), `RichText`, `NotesView` (388), `NoteEditorDialog`, `SharedNoteDialog`, note menus |
| 5 Inbox and dashboard | `InboxView` (811), `Dashboard` (525) |
| 6 Time | `TimerControls`, `LogTimeDialog`, `TimeEntryEditor`, `EstimateEditor`, `TimesheetView` (580), `WorkloadView`, `TimeReport` |
| 7 Sprints | `AllSprintsView` (1,368), `SprintsView`, `SprintTaskTable` |
| 8 Team and settings | `TeamView` (776), invite and team menus, `SettingsView` (1,741, with the slide-up save bar), its sections including `ApiTokens`, `Trash`, `Imports`, `Workspaces` |

Keep the global DOM-observer primitives (`PopoverClamp`, `useModalFocus`, `Tooltip`) as they are. Turning them into per-component hooks would behave subtly differently.

**`lib/` and `model/`:**
- **Pure modules are ported to TypeScript in `shared/`** with Vitest tests, because client and server both use them: dates, estimates, `workSchedule`, `search`, `tasks`, `timeEntries`, `richText`, `mentions`, `statuses`, `defaults`, `folders`, `links`, `sprints`, `sprintRules`, `managerTime`, `timeReport` and `permissions`.
- **Side-effect code becomes server mutations:** `TM.setState`, the deletion half of `history.js`, `projectNotes` saves and `integrations.runExport`.
- **`drafts.js` stays client-side** for the fields that keep draft semantics (task name, block reason, comments, settings). The title of a note is a special case (§7.3).

### 3.6 Global behaviours to reproduce

| Behaviour | Where | Notes |
|---|---|---|
| Keyboard shortcuts | `AppRoot.jsx:207-300` (Mod+K, priority-ordered Escape), `:309-500` (single keys, `g`-sequences with a 1 s window); list in `lib/shortcuts.js:67-145` | Escape closes exactly one layer in a fixed order. Full detail in [feature-inventory Part E](feature-inventory.md#part-e--parity-critical-details). |
| Search | `SearchDialog.jsx`, `AppRoot.jsx:73-145`, `lib/search.js` | **Stays client-side over the snapshot.** It covers tasks, projects, personal notes and project notes (`search.js:12-60`), so the snapshot carries those (§5.1). |
| Undo toast | `UndoToast.jsx:1-130`, 6000 ms (`history.js:13`), TM:1613-1645 | Pauses on hover and focus; Mod+Z outside text fields. Undo calls the server (§5.4). |
| Unsaved-changes guard | `TaskyDemo.jsx:276-348, 535-549`; TM:745-760; `UnsavedChangesDialog.jsx` | Drafts only. For collaborative documents its meaning narrows (§7.7). |
| Header timer | `TimerControls.jsx:85-150`, `lib/timer.js` | Timer state moves to the server per person; other tabs and devices follow through an event. |
| Responsive | `hooks/useIsMobile.js` at 1023 px → drawer (`AppShell.jsx:151-200`) | Mostly CSS; ported as is. |
| Accessibility | 30 `aria-modal`, 29 `role=menu`, 20 `role=listbox`, 9 `aria-activedescendant`, 8 `aria-live`, 9 `inert`, reduced-motion CSS | Part of the DOM contract; keep all of it. |
| Global DOM listeners | AppRoot, Tooltip, PopoverClamp, useModalFocus, ImageLightbox, UndoToast, sortable, `useCompactDates`, `#comment-` observer (`AppRoot.jsx:157-185`), document title (`TaskyDemo.jsx:505-528`), `pagehide`/`visibilitychange` flush (`:353-366`) | Installed once in `WorkspaceApp`. The `storage` cross-tab listener (`:385-404`) is replaced by SSE. |
| Sync notice, loading, errors | `SyncNotice.jsx`, `LoadingScreen.jsx`, `AppShell` "Loading page…", `ErrorBoundary.jsx`, `AccessMessage` | Kept; now driven by real network failures ([feature-inventory decisions 24–25](feature-inventory.md#open-product-decisions-consolidated)). |

### 3.7 What to drop

| Drop | Where | Replacement |
|---|---|---|
| `DemoStore`, `demoSession`, `workspaces.js` (`APPROVED_CREATORS`, last workspace), `mockData.js`, `sampleTime.js` | `demo/*` | The snapshot, Better Auth and a `creator_allowlist` table. `mockData` survives only as the source of the test seed (§12). |
| `hrms.js` days off | `demo/hrms.js` | Leave recorded in Tasky (`leave_days`, set in Sprints → Team; O14 decided 2026-12-07). The sample stays on preview and test builds ([feature-inventory decision 21](feature-inventory.md#open-product-decisions-consolidated)). |
| `AccountSwitcher`, `DemoControls`, the Sidebar demo entry | `components/AccountSwitcher.jsx`, `DemoControls.jsx`, `Sidebar.jsx:1080-1108` | A real profile control (new UI, §3.8). |
| `.demo-*` CSS | `globals.css:3328-3519`, `:2304, :2348-2358` | — |
| Mock sign-in, client membership check, localStorage persistence | `components/TaskyDemo.jsx` | The server layout and the store. The URL-sync part is ported. |
| Demo avatars | `public/avatars/demo-*.svg` | Google profile images; demo avatars only in test fixtures. |

Partly real features:
- **Imports** are mocked: finishing one only toasts "available in the full version" (`model/integrations.js:8-24, 291-296`). Build the UI and keep the toast ([feature-inventory decision 4](feature-inventory.md#open-product-decisions-consolidated)).
- **Export** is real client-side CSV. It moves to the server, scoped and with the formula-injection fix (`integrations.js:178`; [security.md F17](security.md#7-findings)).
- **API tokens** have real UI and state but no API behind them (§5.5).

### 3.8 New UI that needs design sign-off

The requirements force a few elements the prototype doesn't have. Build each one at the minimum described here until signed off ([feature-inventory Part D.4](feature-inventory.md#part-d--real-time-collaboration-new-the-prototype-has-none), decision 34).
1. **Remote carets and selections** in notes and descriptions (§7.5). No avatar stack or "n people editing" chip.
2. **Reconnecting state** in an editor: the existing `textError` slot shows "Reconnecting… your changes will be saved" (§7.9).
3. **Remote-change effects:**
   - An open task is deleted or access is lost: close it and fall back to the dashboard, the same path as a dead link (`TaskyDemo.jsx:239-243`).
   - A row with an open menu disappears: close the menu.
   - An open document is deleted or access is lost: make the editor read-only and show "This note/task is no longer available to edit." in the existing error line ([feature-inventory decision 32](feature-inventory.md#open-product-decisions-consolidated)).
4. **A profile control** to replace `AccountSwitcher`.
5. **Sign-in errors** (Google denied, session expired, not invited): new copy on the existing `AccessMessage` and `LoginPage` layouts.

---

## 4. Data model

### 4.1 Decisions

**Ids.** `text` primary keys of 10 random base36 characters, generated by the client and validated by the server (§3.4). URLs stay identical (`/noor-studio/tasks/p8w4n1zr6t`), and the parity seed reuses the fixed ids in `demo/mockData.js:89-181`. 36¹⁰ ≈ 3.6·10¹⁵ is plenty for one office. Better Auth's own tables keep Better Auth's ids.

**Multi-workspace: yes, the prototype supports it.** See `workspacesFor` (`demo/workspaces.js:116`), the WorkspaceSwitcher, Settings → Workspaces, slug rules (`lib/routes.js:10-140`: 3–24 chars, reserved words, no `tasky*` prefix), and the "last workspace" landing (`workspaces.js:121-141`). Creation is limited to approved emails (`workspaces.js:22, 118`). So every domain row carries `workspace_id`, and users are global. Whether production keeps more than one workspace is [security.md D10](security.md#9-open-decisions-for-the-owner).

**References are stored by id**, even where the prototype matches by name. Parity is about behaviour, not about how data is stored. The prototype's name joins are:
- `task.project` (P:139-141 matches the name first; [security.md F11](security.md#7-findings))
- a personal note's `project`
- `favPlaces: "pj:<name>"` (`mockData.js:378`)
- the trash owner by display name (TM:606; F8)
- the rename fan-out in `setState` (TM:866-872)

All of these become foreign keys. A rename is a one-row update and the fan-out code is deleted.

**Columns vs jsonb.** Anything that is queried, permission-checked or joined is a column: project, assignee, pm, status, due, sprint, parent, deleted. jsonb holds free-form settings and per-person UI preferences that only their owner reads (`PER_ACCOUNT_KEYS`, `mockData.js:222-283`).

### 4.2 Tables

All tables have `created_at timestamptz default now()`. "ws" means `workspace_id text not null references workspaces on delete cascade`.

**Better Auth** (generated by its CLI): `user`, `session`, `account`, `verification`.

**Tenancy and people:**

| Table | Key columns | Constraints and notes |
|---|---|---|
| `workspaces` | id, slug, name, owner_id→user, settings jsonb, statuses jsonb, timezone | `unique(slug)`. `settings` is the workspace part of `DEFAULT_SETTINGS` (`model/defaults.js:98-148`): company, logo_file_id, departments, teams, team photos (`teamPhotos`: team id, or `default`, to file id; apart from the team list, which is saved whole), work schedule, sprint rules, default priority, billable default, subtask levels. `timezone` is captured from the creator's browser and not shown in the UI. "Today" for jobs needs it; the prototype uses the browser's date (`lib/tasks.js` `todayIso`). |
| `creator_allowlist` | email | PK. Replaces `APPROVED_CREATORS` ([security.md F22](security.md#7-findings)). |
| `memberships` | ws, user_id→user null, email, role enum(owner, manager, member, guest), status enum(invited, active), invited_by, profile jsonb, prefs jsonb, priority_order text[], timer jsonb, last_seen_at | `unique(workspace_id, lower(email))`, `unique(workspace_id, user_id)`. **This is the invite list:** an invited row has `user_id null` and is linked on first sign-in. `profile` holds `PERSONAL_SETTING_KEYS` (P:26-36). `priority_order` is a column because managers read it on the Team page (TMB:8508-8512). |

**Places and access:**

| Table | Key columns | Notes |
|---|---|---|
| `spaces` | id, ws, name, position, statuses jsonb null | `unique(workspace_id, name)` (P:441-442) |
| `folders` | id, ws, space_id, name, position, statuses jsonb null | `unique(space_id, name)` |
| `projects` | id, ws, space_id, folder_id null, name, position, statuses jsonb null, deleted_at | `unique(workspace_id, name) where deleted_at is null`. Statuses inherit project → folder → space → workspace (`model/folders.js:4-13`). |
| `place_access` | ws, place_type enum(space, folder, project), place_id, user_id, kind enum(grant, revoke), added_by | PK(place_type, place_id, user_id). One table for the prototype's six share lists (P:38-59): `grant` is a guest's `memberIds`/`shareIds`, `revoke` is a member's or manager's `removedIds`/`shareRemovedIds`. A role change deletes the user's rows (`clearProjectAccess`, P:342). |

**Work:**

| Table | Key columns | Notes |
|---|---|---|
| `tasks` | id, ws, project_id, parent_id null, name, status, priority, assignee_id, pm_id, dept, due, start, start_time, time, estimate jsonb, pm_estimate, repeat jsonb null, sprint_id null, out_of_sprint null, outcome, block_note_html, links jsonb, completed_at, last_done, created_by, desc_ydoc bytea, desc_html, desc_text, deleted_at, trash_id | Indexes on (workspace_id, project_id) where not deleted, (assignee_id) and (sprint_id). Fields follow the task factory (`mockData.js:403-421`); `pm_estimate` is the manager's estimate (`model/managerTime.js:11`). Draft tasks (`task.draft`) stay client-only ([security.md F12](security.md#7-findings)). |
| `task_followers` | task_id, user_id, added_by | PK(task_id, user_id) (TM:767-790) |
| `favorites` | user_id, ws, target_type enum(task, space, folder, project), target_id | Replaces `favs` and `favPlaces` |
| `comments` | id, task_id, author_id, reply_to null, html, text, edited_at, run_id null, deleted_at, deleted_batch | `author_id` is set by the server ([security.md F4](security.md#7-findings)) |
| `comment_likes` | comment_id, user_id | PK both |
| `time_entries` | id, ws, task_id, user_id, date, time, mins, work_mins, note, billable, deleted_at, deleted_batch | Index (workspace_id, user_id, date). These were `task.logs`; they are a table because Timesheet, Workload and the time report query across tasks (`model/timeReport.js`). |
| `sprints` | id, ws, name, goal, start, end, status enum(planned, active, done), started_at, done_at, done_stats jsonb, created_by | Partial unique index: one active sprint per workspace (`model/sprints.js:11-13, 30-31`) |
| `activity` | id, ws, task_id, actor_id, type, from jsonb, to jsonb, sub_id, run_id null, at | Index (task_id, at). Append-only. Shapes from `model/history.js` and `mockData.js:1271-1330`. |

**Notes (collaborative):**

| Table | Key columns | Notes |
|---|---|---|
| `notes` | id, ws, owner_id, project_id null, kind enum(personal, project), title, color, pinned, position, shared_with_workspace, body_ydoc bytea, body_html, body_text, updated_by, updated_at, deleted_at, trash_id | Personal notes (`pnotes`, `mockData.js:349-372`) use `project_id` as a plain tag. Project notes (`projNotes`, `mockData.js:1233-1260`) follow project access. A personal note with `shared_with_workspace` is readable through its link (`TaskyDemo.jsx:255-270`). |

**Inbox, trash, tokens, files, audit:**

| Table | Key columns | Notes |
|---|---|---|
| `notifications` | id, ws, recipient_id, actor_id, kind, task_id, comment_id null, parts jsonb, dedupe_key null, read_at, cleared_at | `unique(recipient_id, dedupe_key)` for job-made rows. Shape from `mockData.js:1008-1021`. There is no `threads` table: inbox threads are the task's comments (`mockData.js:1432-1434`). |
| `trash` | id, ws, type enum(task, note, projnote), root_id, name, project_id, owner_id, deleted_by, deleted_at, deleted_batch, priority_ids text[], favorite_ids text[] | One row per visible trash entry (`mockData.js:1365-1378`). Trashed rows stay in their own tables with `deleted_at` and `trash_id`. Personal-note entries are served to their owner only ([security.md F7](security.md#7-findings)). |
| `api_tokens` | id, ws, user_id, description, token_hash bytea, last4, scopes, expires_at, last_used_at, revoked_at | `unique(token_hash)`. Max 50 live per user per workspace (`model/integrations.js:27`). |
| `files` | id, ws, key, name, size, mime, uploaded_by, owner_type enum(task, comment, note, taskdesc, logo, avatar, teamphoto), owner_id, run_id null, deleted_at, deleted_batch | Access follows the owner row (§9) |
| `imports` | id, ws, kind, by, at, status, total, done, failed, error, meta jsonb | Import history (`mockData.js:1379-1424`) |
| `audit_log` | id, ws, actor_id, via enum(session, token, job, mcp, ai), action, target_type, target_id, at, ip_hash, details jsonb | Events listed in [security.md §8.5](security.md#85-audit-log). Not for task edits, which `activity` covers. |
| `push_subscriptions` | id, user_id, session_id, endpoint, p256dh, auth, created_at | `unique(endpoint)`. One browser's Web Push subscription. Deleted with its session, so signing out ends push there. |
| `push_deliveries` | subscription_id, recipient_id, notification_id, attempts, next_at, created_at | PK (subscription_id, notification_id). The queue of pushes to send, written in the notification's own transaction; a row goes once sent, refused or no longer visible to its recipient. |
| `job_runs` | job, day | PK both; makes once-a-day jobs idempotent |

**AI workflow** (migration `0008`; stages and settings are used by the status editor and Workflow view; runs start only when `RUNNER_TOKEN_HASH` is set; see [the plan](ai-workflow-implementation-plan.md)):

| Table | Key columns | Notes |
|---|---|---|
| `project_workflows` | project_id, ws, enabled, instruction, model null, daily_run_limit, shell, network (restricted, open), repo_url null, updated_by, updated_at | PK(project_id). A project's AI settings; no row means no workflow. A check refuses `shell` together with open network. |
| `workflow_stages` | project_id→project_workflows, status_id, ws, mode (ai, manual, off_path), instruction, approve_before, approve_after, model null, limits jsonb | PK(project_id, status_id). No row means a manual stage. |
| `ai_runs` | id, ws, project_id, task_id, status_id, state, started_by, config jsonb, session_id, remote_session_id, remote_url, remote_state, attempt, lease_token, lease_until, next_at, wait_reason, result jsonb, error jsonb, usage jsonb, started_at, finished_at | Also the runner's queue. Partial unique index: one active run per task. `comments`, `activity` and `files` have a `run_id` (set null when the run goes) for what a run made. |
| `ai_run_events` | run_id, seq, kind, payload jsonb | PK(run_id, seq). What a run did, in order. |
| `ai_run_requests` | id, run_id, ws, kind (start, result, input, tool), payload jsonb, state, decided_by, decided_at, response | A run's approvals and questions. Partial unique index: one pending per run. |
| `ai_runner_status` | id, last_seen, version, login jsonb, usage jsonb, paused_until, state (ok, offline, login, limit) | One row at most (`id = 'runner'`), without `created_at`. The runner's last report. |

---

## 5. API

### 5.1 Read path

**One rule:** every query goes through `server/policy.ts` ([security.md §8.1](security.md#81-one-policy-module)). Nothing outside `policy.ts` and `queries/*` writes an access `WHERE`.
- `ctx = await requireMember(req, slug)` returns `{userId, workspaceId, role, via}`. No membership row, or an inactive one, is a 403. A role is never defaulted ([security.md F3](security.md#7-findings)).
- `visibleProjectIds(ctx)` implements `canAccessProject` (P:131-136) as one CTE over `place_access`: the owner sees everything; a guest sees grants on project ∪ folder ∪ space; members and managers see everything minus revokes.
- Alongside it: `taskAccess`, `docAccess`, `canManageTrash`, `canDeleteComment`, `notificationRecipients`, `eventRecipients` and the rest of the security.md list.

**The snapshot** (`GET /api/w/:ws/snapshot`, also built server-side for first paint) is scoped by policy and holds:
- me, my membership, prefs, favourites, follows and timer;
- people: guests see only people who share a project with them, without emails ([security.md F2](security.md#7-findings));
- workspace settings, statuses, spaces, folders and visible projects;
- **all visible, non-deleted tasks**, without `desc_*`, with comment and attachment counts. Client-side search and the cross-task views need them, as the prototype has them;
- sprints (without `done_stats` for non-owners, [security.md F21](security.md#7-findings));
- my personal notes and the visible project notes, with `body_html` for cards and search, but not `body_ydoc`;
- my inbox (bounded: newest 200 plus all unread, as `DemoStore.js:162-170`);
- per visible project, `workflow`: whether it is on and the stages that aren't manual, never instructions;
- per task, `run`: the newest AI run of its current status, unless that one succeeded;
- `aiRunner`: the runner's state and Claude's usage; null with no runner set up and for guests.

**Lazy reads:** `GET /tasks/:id` (with description html, links, followers, the newest 50 AI runs), `/runs/:id` and `/runs/:id/events?after=<seq>` (an AI run, and what it did, 500 events at a time), `/tasks/:id/comments`, `/tasks/:id/activity`, `/tasks/:id/files`, `/time-entries?from&to&user`, `/trash`, `/imports`, and per-entity reads for invalidation refetches (`/tasks/:id`, `/notes/:id`, `/projects/:id`, …).

### 5.2 Write path

**Route handlers, not Server Actions.** They are plain HTTP, so they can be tested with Vitest and Postman, and they pair one-to-one with the store's named mutations.

Each mutation is `POST /api/w/:ws/m/:name`. The `action(name, schema, fn)` wrapper does, in order:
1. Authenticate with the session cookie.
2. Require `Content-Type: application/json` and an exact `Origin` match ([security.md §4.5](security.md#45-csrf-and-origin-checks)).
3. `requireMember`.
4. `schema.strict().parse` (zod). Unknown fields are rejected ([security.md §8.2](security.md#82-validation-zod-at-every-boundary)).
5. `db.transaction(tx => fn(ctx, input, tx))`, which returns `{result, events[], closes[]}`.
6. After commit: `bus.publish(events)` and the collab revocations in `closes`.

There is one transaction per user action, so completing a sprint moves N tasks atomically. A PATCH-style mutation sends only changed fields, and the last write wins per field, as in the prototype's merge.

**Server-owned fields** are not in any input schema: workspace_id, created_by/at, author_id, user_id on time entries, completed_at, last_done, done_stats, deleted_*, trash_id, out_of_sprint, activity, notifications, and all derived document HTML and text ([security.md §8.3](security.md#83-server-owned-fields)). Client-generated ids are the one exception, validated as in §3.4.

### 5.3 Side effects

The prototype derives these in `TM.setState` (TM:717-860). On the server they are domain functions called inside the same transaction.

| Prototype (TM line) | v2 server |
|---|---|
| A subtask joins its parent's sprint, `withParentSprints` (733) | Create or move sets `sprint_id` from the parent |
| Out-of-sprint marking, `withOutOfSprint` (736) | Computed on task write against the active sprint |
| Status must exist in the project's list (1335-1343) | Validated against the inherited list; a new or moved task gets `todo` |
| Subtask depth limit (918-930) | Checked against `settings.subtaskLevels` |
| Notifications: assign, status, due, comment, mention, reply (no like notifications exist, [feature-inventory decision 2](feature-inventory.md#open-product-decisions-consolidated)); recipient's `notif` prefs; never self; active members only (1225-1265, 1350-1365, 1398-1425) | `notify(tx, …)` inside the transaction, filtered through `notificationRecipients` so only people who can open the item get one ([security.md F10](security.md#7-findings)). Mentions are found as the prototype does (`lib/mentions.js:25-50`): mention chips plus a typed `@Firstname`, in comments only. Unlike the prototype, only people who can open the task are notified (security fix, [security.md F10](security.md#7-findings)). |
| Completing a repeating task creates the next one (1374-1381, `nextOccurrence` 365) | Same function in `domain/repeat.ts`, ported with Vitest cases |
| Activity lines, `recordActivity` (1514-1530) | `activity.record(tx, before, after, actor)` diffs the row. Note and description edits record nothing ([feature-inventory decision 35](feature-inventory.md#open-product-decisions-consolidated)). |
| Role change or leaving clears access (856-861) | Delete the user's `place_access` rows; revoke sockets (§8) |
| A deleted project sends its tasks and notes to Trash (1170-1222) | One trash row per root; soft deletes in the same transaction |
| "Convert to parent task" (TMB:4665-4671) | The set-parent mutation checks the old and new parent like a move ([security.md F18](security.md#7-findings)) |
| Sprint complete moves unfinished tasks and stores `doneStats` (`sprints.js:586-631`) | `sprint.complete {moveTo}`, one transaction |
| "Quiet" app-made changes (724-726) | Job writes pass `{quiet: true}`: no notifications |

### 5.4 Undo

The prototype's toast lasts 6 s (`model/history.js:13`). It covers trash entries plus items deleted without trash: comments, time entries, links and attachments (`history.js:78-150`, TM:1613-1640).
- Every delete stamps one `deleted_batch` id on everything it soft-deletes (trash rows, comments, entries, files) and returns `{batchId, label}` for the toast.
- Undo calls `POST /api/w/:ws/m/undo {batchId}`. That restores rows where `deleted_by = me` and `deleted_batch = batchId`, under the same permission checks, and notifies nobody (TM:728-730).
- Links are jsonb on the task, so undoing a link removal is a normal update back to the previous array, which the client still has.
- Undo is the same code path as Trash → Restore, so it keeps working after the toast closes.
- "Delete all" in Trash takes explicit ids and re-filters by policy ([security.md F9](security.md#7-findings)).

### 5.5 API tokens

The UI is `components/shared/ApiTokensSection.jsx` with rules in `model/integrations.js:20-27, 330-388`: per person per workspace, none for guests, a maximum of 50, description ≤100 chars, expiry never/30d/90d/1y, shown once, listed as `tsk_••••••••last4` with last use. The requirements are in [security.md §8.6](security.md#86-api-tokens). In short:
- Format `tsk_` + 128 random bits (keep `newToken`). Store `sha256(token)` only; lookup is an indexed equality.
- Scope is `read`. The only documented API is read-only (`docs/api/sprints.md`).
- Each call runs as the token owner's **current** membership through the same policy and `queries/*` as the UI.
- Creating a token needs a fresh session (≤10 min); otherwise the UI re-runs Google sign-in ("you'll be asked to sign in again", `ApiTokensSection.jsx:125`).
- `last_used_at` is updated at most once a minute. Rate limit: an in-memory token bucket per token (120/min, as `docs/api/sprints.md` proposes) and a per-IP cap on failed lookups.
- Tokens are revoked on removal and on demotion to guest.
- We don't use Better Auth's api-key plugin. Its extras aren't needed, and our table is about 40 lines.

### 5.6 AI apps (MCP)

AI apps use `/api/mcp` with OAuth, not API tokens: [mcp.md](mcp.md).

---

## 6. Live updates (SSE)

**Endpoint:** `GET /api/events?ws=<slug>`, served directly by `server.ts` and not by Next, because Next's response compression can buffer streams.
- Auth: `auth.api.getSession({ headers: fromNodeHeaders(req.headers) })` (`better-auth/node`), then the membership for the workspace. One stream serves one workspace.
- Headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`. A heartbeat comment every 25 s.
- Every 5 minutes the server re-checks the session and membership and ends the stream if either is gone ([security.md §6.1](security.md#61-websocket-authentication-and-revocation) item 5).

**Event shape** (ids only, never field data, [security.md §6.5](security.md#65-invalidation-events)):
```json
{"type":"task","id":"p8w4n1zr6t","op":"upd","tab":"k3x9"}
```
- `type` is one of task, comment, project, space, folder, note, sprint, member, settings, inbox, trash, timer, access, run. For `run` the `id` is the run's; the client refetches nothing for it and hands it to the open run panel at once (nothing publishes it yet).
- `tab` echoes the `X-Tab-Id` of the request that caused it, so the originating tab can skip its own change.

**Fan-out.** The bus holds `Map<workspaceId, Set<{userId, role, visible: Set<projectId>, res}>>`.
- `visible` is loaded at connect time and refreshed on any `access`, `member` or `project` event for that user.
- The publisher attaches the routing data (project id, or a single recipient for personal items such as inbox, timer and personal notes) on the server side. It is never sent.
- An event goes to a connection only if its project is in `visible`, or it is addressed to that user, or it is workspace-wide (settings, member, space, sprint).
- Moves, unshares and deletes publish for the old **and** the new project, so people who could read the item before also drop it.

**Client:** a scoped refetch (§3.4), coalesced over 100 ms. **On reconnect, a full re-snapshot.**

**Revoked access mid-session** (removed, demoted, taken off a project):
1. The write commits and sends `{type: "access"}` to the affected user.
2. Their client re-snapshots, drops data for projects no longer listed, and leaves a now-forbidden page through the prototype's no-access path.
3. The server closes their collab connections on documents they lost (§7.4).
4. On removal from the workspace their SSE stream for it ends, and later requests get 403 → `/no-access`. Sessions are handled as [security.md §4.4](security.md#44-revocation-on-removal-and-demotion) says.

**Deploy overlap.** The bus is in-process. During a rolling deploy, a write on the new instance doesn't reach streams still held by the old one. When the old instance stops, those clients reconnect and re-snapshot, so the gap closes within seconds.

---

## 7. Collaborative editing

Notes (personal and project) and task descriptions are collaborative documents. What the user sees change is in [feature-inventory Part D](feature-inventory.md#part-d--real-time-collaboration-new-the-prototype-has-none). The security requirements are in [security.md §6](security.md#6-real-time-controls).

### 7.1 Parity target and editor mapping

The prototype editor is a thin `contentEditable` wrapper, `components/shared/RichTextEditor.jsx` (288 lines), plus RTB, a 3,577-line document-level behaviour layer installed once (`TaskyDemo.jsx:534`). **RTB is the real spec.**

What the prototype editor does:
- **Formatting surfaces (no fixed toolbar):**
  - selection toolbar `.zt-fbar` on any non-collapsed selection (RTB:1876-1909, buttons RTB:1686-1709): Turn into (Text, H1–H4, Code block, Quote), B/I/U/S, inline code, lists (bulleted, numbered, checklist), alignment and indent, link, divider, image;
  - the "+" button that pins the same toolbar (RTB:1381-1406);
  - the slash menu `.zt-slash` (RTB:3083-3096, 3413-3456; no H4);
  - the link card `.zt-lcard` (RTB:2954-3030).
  Links allow http, https and mailto only ("Use an http, https or mailto link.", RTB:1734-1741).
- **Keyboard** (RTB:1931-2316): Mod+B/I/U; Mod+Alt+0…4; Mod+Alt+C; Mod+Shift+7/8/9/.; Mod+Shift+L/E/R; Tab/Shift+Tab indent up to 6; Mod+K link. Block conversion on Space after `#`, `-`, `1.`, `>`, `[]`, and on Enter after ```` ``` ```` or `---`. **No shortcut for strikethrough or inline code, and no inline markdown rules while typing.**
- **Paste and drop** (RTB:2338-2504): images are inserted; HTML is sanitised; plain text goes through `markdownToHtml` (`lib/richText.js:145-206`); inside code, paste is plain text.
- **Inline images** (`readInlineImage`, `lib/attachments.js:44-95`): png, jpeg, gif and webp; scaled to ≤1200 px wide; PNG/GIF become PNG while the data URL is ≤400×1024 characters, else JPEG at 0.85; shrunk until the data URL is ≤ `ATTACHMENT_INLINE_LIMIT` = **1 MiB** (`attachments.js:8`). The 400 KB figure is only the PNG→JPEG switch point.
- **Checklists:** `ul.zt-check > li[data-done]`, toggled by a mousedown in the left 24 px (RTB:2317-2337).
- **Allowed HTML** (`lib/richText.js:25-122`): p, h1–h4, ul, ol, li, blockquote, pre, code, b/strong, i/em, u, s/strike/del, a, br, span (mention only), img, hr; `data-align`, `data-indent` 1–6; links forced to `target=_blank rel="noopener noreferrer"`; no inline styles.
- **Empty state:** `.is-empty` plus `data-placeholder` (`globals.css:844-849`).

**Mentions:** only comment editors have the `@` popup (TDV:1696, 1782; `InboxView.jsx:666, 744`), and only new comments notify (TM:1406-1412). **Notes and descriptions get no mentions**: no popup and no notifications. The node stays in the schema so pasted chips still render.

**Stack:** `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-collaboration`, `@tiptap/extension-collaboration-caret`, `@tiptap/extension-image`, `@tiptap/extension-mention` (with `@tiptap/suggestion`), `@hocuspocus/provider`, `yjs`. Feature → extension:

| Prototype feature | Extension |
|---|---|
| p, h1–h4, marks, hr, br, lists | StarterKit with `heading.levels [1,2,3,4]`, `trailingNode: false` (v3 adds a trailing paragraph the prototype doesn't), `undoRedo: false` in collab mode, link `openOnClick: false` and `autolink: false`. Override the keyboard shortcuts so only the §7.1 set exists (drop Mod+Shift+S/X, Mod+E, Mod+Shift+B, Mod+Alt+5/6). |
| Quote is **one inline block** `<blockquote>text</blockquote>` | A small custom `Quote` node (`inline*`). TipTap's blockquote holds `<p>`, which changes Enter (RTB:2303-2308) and margins. |
| Code block that exits on Enter on an empty last line | StarterKit `codeBlock` plus a ~10-line keymap (TipTap exits on a triple Enter) |
| Checklist `ul.zt-check > li[data-done]` | Small custom `Checklist`/`CheckItem` nodes. TaskList emits `<label><input>` markup that the ported CSS doesn't style. |
| `data-align`, `data-indent` | One custom `BlockAttrs` extension (~60 lines). Not `extension-text-align`, which emits `style`. |
| Links | StarterKit link with `isAllowedUri` = the ported `safeUrl`, plus our own check in `renderHTML` |
| Images | `extension-image` with `inline: true`, `allowBase64: false`, and `renderHTML` that passes only `/api/files/<id>` |
| Mention chip | `extension-mention` rendering `span.zt-mention[data-mention-uid]`; the popup only where a `mentions` list is passed (comments) |
| Slash menu | `@tiptap/suggestion` with `char: '/'` |
| Toolbars, link popup, link card | React components calling editor commands. Markup, SVGs and classes are copied from RTB:835-897 and 1526-1709; positioning is ported from RTB:1805-1860. No BubbleMenu. |
| Block shortcuts | `enableInputRules: false`, `enablePasteRules: false`, plus our own exact rules |
| Paste and drop | `editorProps.handlePaste`/`handleDrop`, ported from RTB:2340-2370 |

**One `<Editor mode="collab|local">` component.** Collab mode binds a Y.Doc. Local mode keeps `value`/`onChange` HTML and `undoRedo`, and serves comments, comment edit, Block reason (TDV:921-931), the create-task description (`CreateTaskDialog.jsx:132`) and the note composer (`NotesView.jsx:145`). None of those are collaborative ([feature-inventory decision 29](feature-inventory.md#open-product-decisions-consolidated)).

**DOM and CSS parity:**
- Port `globals.css:831-1121` and `:1265-1300` verbatim.
- Give the ProseMirror root `class="zt-rte …"`, `role=textbox`, `aria-multiline` and `data-placeholder`.
- Toggle `is-empty` from `editor.isEmpty`, extended with the img/hr/mention test (`richText.js:287-306`).
- Known structural differences, covered by the visual diff: TipTap list items hold `<p>` (add `.zt-rte li>p{margin:0}`); code renders `<pre><code>` (CSS already exists at `globals.css:968`); `strong`/`em` replace `b`/`i` (same CSS).

### 7.2 Document lifecycle

**Names:** `ws:<workspaceId>:note:<id>` (personal and project notes, one table) and `ws:<workspaceId>:task:<id>` (task descriptions), as [security.md §3](security.md#3-tenant-and-workspace-isolation) requires. The server parses the name strictly, checks the row's `workspace_id` matches, and trusts nothing else the client sends.

**Storage:** columns on the owning row, not a separate table, so trash, purge and list queries stay single-table: `body_ydoc` / `desc_ydoc` (`Y.encodeStateAsUpdate`), the sanitised `*_html`, `*_text` for search and previews, plus `updated_at` and `updated_by`.

**Creation.** Notes are born from the composer, a local-mode editor, as in TMB:5863-5892 ([feature-inventory decision 30](feature-inventory.md#open-product-decisions-consolidated)).
- On close, a non-empty composer posts `note.create {id, title, color, pinned, projectId, body}`, where `body` is a base64 Y update from the composer's provider-less Y.Doc.
- The server applies it to a fresh Y.Doc, validates it (§7.8), derives HTML and text, and inserts the row.
- The create-task description works the same way.
- Nothing is collaborative until the row exists. If the request fails, the composer stays open with an error and nothing is lost.

**Load:** `onLoadDocument` reads the Y.Doc column after authorisation. It is never NULL: the row and an empty Y.Doc are created together, and the seed script builds Y.Docs for seeded rows (there is no migrated data; production starts empty). So the server never parses HTML and needs no DOM.

**Store:**
- Hocuspocus `debounce: 2000`, `maxDebounce: 10000` (the defaults): at most one write every 2–10 s per active doc.
- `onStoreDocument` runs one UPDATE: state, derived HTML and text, `updated_at`, and `updated_by` from `lastContext`.
- It merges with the stored state under `SELECT … FOR UPDATE`: `Y.applyUpdate(document, storedState)` into the live doc first (so its clients receive anything the other process saved), then encodes and derives from that doc. Two processes during a deploy overlap can never overwrite each other's edits, and the HTML never lags the stored state.
- After commit it publishes a `note` or `task` invalidation, so cards, "Edited just now" and shared-link viewers refresh.

**Derivation, with no server DOM and no starter-kit on the server:**
1. `yXmlFragmentToProsemirrorJSON(doc.getXmlFragment('body'))` from `@tiptap/y-tiptap` (export confirmed in 3.3.1). The client sets `Collaboration.configure({ field: 'body' })` to match.
2. Our own JSON→HTML serialiser (~80 lines) that emits exactly the prototype's tags. Unknown node types are logged and skipped.
3. The ported `sanitizeRichHtml`, with `safeImageSrc` narrowed to `/api/files/<id>`.
4. Text via the ported `richTextToPlain`.

**Compaction:** storing `encodeStateAsUpdate` with `gc: true` (the Yjs default) writes a merged snapshot each time, so no update log builds up and no compaction job is needed.

**Trash, restore, purge:** a delete soft-deletes the row and closes that doc's sockets (§7.4); `onAuthenticate` refuses rows with `deleted_at` set. Restore clears the flag. Purge deletes the row, and the state goes with it.

**Close-empty parity:** closing an emptied note deletes it outright (TMB:6172-6185; `projectNotes.js:409-416`). The server does this only if the derived text **and** the title are empty **and** no other connection is open on the doc. Otherwise it keeps the note.

### 7.3 Title, colour, project, pinned

These stay ordinary columns saved by mutation, outside the Y.Doc:
1. The title is a plain `<input>` with draft and blur semantics (`NoteEditorDialog.jsx:32-39`). Binding it to Y.Text needs custom caret-preserving code that nothing else uses.
2. Lists, search, links, Trash and `SharedNoteDialog.jsx:32` read the title, so a column keeps all of those plain SQL.
3. Concurrent edits of one line are rare. Last writer wins on blur, plus the live invalidation, is enough.

The title keeps the prototype's draft rules (commit on blur, after 30 s idle, and on close) and keeps the "Someone changed this field…" conflict message (`drafts.js:268-270`) for the title only. Colour, pin and project are immediate mutations (TMB:6219-6228). Task names follow the same rule.

**This differs from feature-inventory's proposed default** for decision 28 (title collaborative). It is listed as open decision 3 in §15.

### 7.4 Permissions

| Document | Read-write socket | Read-only | No access |
|---|---|---|---|
| **Personal note** (`TaskyDemo.jsx:255-259`) | The owner only, so collaboration means the owner's own tabs and devices | Shared-link viewers get **no socket**. They render the derived HTML and refetch on the invalidation, which is live within the 2–10 s store. This also means no presence for read-only readers ([security.md D3](security.md#9-open-decisions-for-the-owner) recommendation). | Everyone else, or anyone once unshared |
| **Project note** (`projectNotes.js:15-31, 61-62`) | Anyone for whom `canAccessProject(project)` holds (P:131-136) | none | everyone else |
| **Task description** (TM:354-356, `drafts.js:203`) | `canAccessProject` of the task's project, by **project id** | none | everyone else |

The full matrix is in [security.md §5](security.md#5-authorization-matrix). Whether guests may open shared personal-note links is [security.md D3](security.md#9-open-decisions-for-the-owner).

**On connect** (`onAuthenticate`): parse the name, load the row, check `deleted_at IS NULL`, and run `policy.docAccess(actor, doc)` → write / read / none. Throw on none and set `connection.readOnly` on read. `connection.readOnly` stays as defence in depth (e.g. a task in Trash), even though v1 has no read-only socket case ([security.md D4](security.md#9-open-decisions-for-the-owner)). Hocuspocus 4.9.0 already refuses both sync step 2 and update messages on a read-only connection (`MessageReceiver.ts`); `beforeHandleMessage` also throws (close 4403) on any update from a read-only context, as security.md §6.2 asks.

**Revocation.** A registry `Map<userId, Set<{documentName, workspaceId, conn}>>` is filled in `onConnect` and emptied on disconnect. Every mutation that can remove access lists `closes` (§5.2), and after commit `revoke(...)` re-runs the check and closes failing connections with 4403. That covers removal, demotion, unshare and take-off, trash and purge, note unshare, and sign-out ([security.md §6.1](security.md#61-websocket-authentication-and-revocation)). `closeConnections(documentName?)` does exist in 4.9.0, but it closes everyone on a doc; the registry is what lets us close one user's sockets. A periodic re-check every 5 minutes catches anything missed. The client reacts to 4403 by destroying the provider, refetching, and showing the read-only state from §3.8.

### 7.5 Presence

The prototype has **no presence UI**, so remote carets are new and **need design sign-off** ([feature-inventory decision 34](feature-inventory.md#open-product-decisions-consolidated)). Keep them minimal:
- `CollaborationCaret` with `{name: first name, color}`, a 2 px caret and an 11 px label; selection tint at about 20% opacity.
- Colour comes from the existing member-avatar palette (TMB:8780-8787), picked the same way: `(email.charCodeAt(0) + email.length) % 6` (TMB:8915).
- No avatar stack and no "n people editing" chip.
- Awareness carries only `{userId, name, color}`, never email ([security.md §6.4](security.md#64-awareness-and-presence-leakage)).

### 7.6 Undo

- In collab mode, StarterKit's `undoRedo` is off. `Collaboration` supplies the Y.UndoManager on Mod+Z / Mod+Y / Mod+Shift+Z. It undoes **only your own changes** ([feature-inventory decision 33](feature-inventory.md#open-product-decisions-consolidated)).
- The prototype's separate attribute undo stack (RTB:657-708) disappears, because align, indent and check changes are ordinary Y transactions.
- The Undo toast already ignores Mod+Z inside typing targets (`UndoToast.jsx:49-56`), so it doesn't conflict. It keeps covering deletes only.

### 7.7 Save semantics

| Prototype affordance (`model/drafts.js:195-277`) | Collaborative body |
|---|---|
| Commit after 30 s idle, on blur, or on Save | Gone. Changes are sent within ~50 ms and stored within 2–10 s. |
| "Someone changed this field…" | Gone for the body, because the CRDT merges. Kept for the title. |
| Close button (`NoteEditorDialog.jsx:145-151`) | Unchanged; it closes immediately. |
| `UnsavedChangesDialog` | Shown only when (a) the title draft is dirty, or (b) the provider has **unacknowledged updates** (offline or reconnecting). In case (b), "Save" waits for sync up to 10 s and then shows an error in the dialog's `error` slot; "Discard" leaves anyway. Same dialog and copy. |
| `beforeunload` (`TaskyDemo.jsx:535-549`) | Fed by the same condition (b). |

"Discard" can no longer revert typed text, because others already have it. The guard narrows to "not yet reached the server" ([feature-inventory decision 26](feature-inventory.md#open-product-decisions-consolidated)). The 4.9.0 provider exposes `unsyncedChanges` and `hasUnsyncedChanges`, which drive condition (b).

### 7.8 Limits

Values from [security.md §6.3](security.md#63-size-and-rate-limits):

| Limit | Value | Where |
|---|---|---|
| WebSocket message | 1 MiB (`maxPayload`; the `ws` default is 100 MiB) | our crossws adapter's `serverOptions` (§2.2); Hocuspocus's `websocketOptions` is unused without `listen()` |
| Encoded doc | 2 MiB; above it the store is refused, the socket closed with 4413, and the editor's `textError` slot shows "This note is too large" | `onStoreDocument` |
| Update rate | 60 messages/s burst, 20/s sustained; then close 4429 | `beforeHandleMessage` |
| Open docs per user / sockets per user | 20 / 10 | registry, upgrade handler |
| Awareness state | 2 KiB | `beforeHandleMessage` |
| Pre-auth | `maxPendingDocuments` ~20; other queue limits at defaults | Hocuspocus config |
| Image | 1 MiB per image after client-side scaling, as the prototype (§9) | upload endpoint |

Docs hold text only, because images are URL nodes. A job logs any doc over 1 MiB.

### 7.9 Failure modes

- **Brief disconnect:** the provider reconnects with backoff, and local edits stay in the in-memory Y.Doc and merge. Nothing is shown unless the disconnect lasts over 3 s **with** unsynced changes. Then `textError` shows "Reconnecting… your changes will be saved" and §7.7(b) arms the guards.
- **Tab closed while offline:** unsynced edits are lost, as with the prototype's unsaved drafts, and `beforeunload` warns. `y-indexeddb` would fix this for one dependency; deferred (§14).
- **Server crash:** at most `maxDebounce` (10 s) of edits are lost on the server. Clients still hold them and resend on reconnect through Yjs sync, so only edits from clients that also went away are lost.
- **Deploy or SIGTERM:** stop accepting upgrades and HTTP; flush every loaded doc (`hocuspocus.flushPendingStores()` in 4.9.0 runs the debounced stores now; it doesn't return a promise, so await our own in-flight store promises); close sockets with 1012; exit within the grace period (~10 s). Clients reconnect to the new instance and resync. Expect a 5–20 s blip and no loss.
- **DB down during a store:** keep the doc loaded, retry with backoff, and never unload a doc whose last store failed.

---

## 8. Auth (Better Auth)

Requirements: [security.md §4](security.md#4-authentication-with-better-auth). Docs: <https://www.better-auth.com/docs/integrations/next>, <https://www.better-auth.com/docs/adapters/drizzle>, <https://www.better-auth.com/docs/authentication/google>.

**Setup:**
- `app/api/auth/[...all]/route.ts` → `toNextJsHandler(auth)`.
- `database: drizzleAdapter(db, {provider: "pg"})` from `@better-auth/drizzle-adapter`, which is now a separate package.
- `socialProviders.google` with scopes `openid email profile`, `prompt: "select_account"`, and an explicit `baseURL` (otherwise the callback can default to localhost). Redirect URI `https://<host>/api/auth/callback/google`. Separate OAuth clients for production and preview.
- DB sessions in an httpOnly cookie, 7 days sliding, `updateAge` 1 day, **`cookieCache` off** so revocation is immediate. We never parse the cookie ourselves; we always call `auth.api.getSession({headers})`.

**Reading the session outside Next:**
- SSE: `getSession({ headers: fromNodeHeaders(req.headers) })`.
- `/api/collab`: once at upgrade (§2.2), with the result passed into the Hocuspocus context. In v4 `onAuthenticate` gets `requestHeaders` as a web `Headers`, so it can re-check if needed.

**Invite-only gate.** The prototype rule: a person may enter a workspace only if they own it or are on its Settings → Team list, matched by email (`workspaces.js:83-113`). Otherwise they land on onboarding if they are an approved creator, else on `/no-access` (`homeFor`, :129-141). v2, per [security.md §4.1](security.md#41-google-provider-and-the-invite-only-gate):
- `user.validateUserInfo` rejects an identity unless Google says `email_verified` and `lower(email)` has an invited or active `memberships` row, or is in `creator_allowlist`. No user row and no session is created, and the browser lands on `/no-access`.
- In 1.7.29, `validateUserInfo` runs with `source.action` = `create-user`, `link-account` **and** `sign-in` (`dist/oauth2/link-account.mjs`), so the same check also stops a removed returning user. No session hook is needed for the gate.
- `databaseHooks.session.create.after` links `memberships.user_id` and flips `invited → active` for every row with that email.
- Every request still checks membership per workspace. The gate only stops strangers from getting accounts.
- It returns `{error}` or throws, which becomes a 403 `APIError`. **Unverified:** the browser's redirect target after that error in the OAuth callback (spike S2).

**Removal and demotion** follow [security.md §4.4](security.md#44-revocation-on-removal-and-demotion): removal deletes the user's sessions unless they belong to another workspace; demotion keeps the session; both revoke sockets (§7.4) and send an `access` event (§6).

---

## 9. Files

Requirements: [security.md §8.7](security.md#87-file-uploads).

- **Bucket:** a private R2 bucket. Each upload attempt has its own object key, `ws/<workspaceId>/<fileId>-<random>`, saved in `files.key`; reads and purges use the row's key (older and seeded rows have no random part). No public URLs. The client never supplies a URL.
- **Upload:** `POST /api/w/:ws/files?ownerType=&ownerId=` with the raw body, streamed through the server to the bucket.
  - The policy checks that the user can edit the owner (task, comment, note, task description, logo, avatar or team photo).
  - The server sniffs the magic bytes against a type allowlist and enforces the size limit while streaming.
  - It inserts the `files` row and returns `{id}`.
  - Through the server is simpler than presigned PUTs: one round trip, magic bytes checked before anything is stored, and no pending-upload cleanup job. At 30–100 users the bandwidth is trivial.
- **Download:** `GET /api/files/:id`. The policy checks access to the owner row on every request, and the server streams the object with `X-Content-Type-Options: nosniff`, `Cache-Control: private` and `Content-Disposition: attachment` (inline only for png, jpeg, gif and webp). It is same-origin and cookie-authenticated, so it works in `<img>` under the CSP's `img-src 'self'` ([security.md §8.8](security.md#88-security-headers-and-csp)). A 302 to a presigned bucket URL would need the bucket host in `img-src`.
- **Limits:**
  - Attachments: **decision for the owner** (25 MB proposed). The prototype's 1 MB rule (`lib/attachments.js:8, 19`) is a localStorage artefact.
  - Editor images keep the prototype's client-side processing verbatim (§7.1): ≤1200 px wide, the PNG→JPEG switch at 400 KB, and a **1 MiB cap per image** (the data-URL equivalent of `ATTACHMENT_INLINE_LIMIT`), but uploaded as a Blob instead of a data URL. The server enforces 1 MiB.
  - Avatars, logo and team photos: the same flow with `ownerType = avatar | logo | teamphoto`, up to 2 MB. The owner of a logo or a team photo is the workspace.
- **Editor images:**
  1. A pasted, dropped or picked image is scaled client-side and uploaded with `ownerType = note | taskdesc`.
  2. The client inserts `image {src: '/api/files/<id>', alt}` at the position saved before upload, mapped through remote changes with a Y relative position.
  3. Pasted HTML with `data:` images is uploaded the same way. Remote `https:` images are dropped (RTB:2353-2361).
  4. No base64 ever enters a Y.Doc. `renderHTML`, the sanitiser and `onStoreDocument` drop any other `src` ([security.md F19](security.md#7-findings)).
- **Lifetime:** files live until their owner row is purged, because in-editor undo can bring a removed image back. The seed import converts the prototype's data-URL images to bucket files.

---

## 10. Scheduled jobs

All jobs run from one `setInterval(60 s)` in `server.ts`. Each one:
- takes a session-level `pg_try_advisory_lock(<jobId>)` for the whole run (released at the end), so a deploy overlap with two containers runs it once even though it commits one transaction per item;
- is idempotent by its WHERE clause or a unique key;
- records `job_runs(job, day)` if it runs once a day;
- uses the workspace timezone for "today".

| Prototype behaviour | Evidence | v2 job | Idempotency |
|---|---|---|---|
| "On schedule" repeats: when a due date passes, create the next occurrence and catch up missed periods | TM:427-481; run every 60 s and on tab focus (`TaskyDemo.jsx:367-382`) | `repeats`, every minute: `status <> 'done' and due < today and repeat->>'when' = 'schedule'`. One transaction per task with `FOR UPDATE SKIP LOCKED`; quiet. | The old task's `repeat` is cleared (or moved on, for "reopen") in the same transaction |
| Completion-triggered repeat | TM:1374-1381 | Not a job; it happens in the status-change transaction | — |
| Trash purge after 30 days | `lib/trash.js:4-21`; on load in `DemoStore.js:406-409` | `trash-purge`, daily: hard-delete trash roots older than 30 days with their rows, files and bucket objects, plus batch-deleted comments and entries older than 30 days. Closes sockets on purged docs. | Deleting is idempotent; deleting a missing bucket key is fine |
| Inbox cap: newest 200 plus unread | `DemoStore.js:162-170` | `inbox-cap`, daily, per recipient | Idempotent |
| Sprint start and complete | Manual only (`model/sprints.js:578-590`) | **No job.** The prototype has no auto-rollover, so none is built. | — |
| Due-date reminders | Settings toggle (TMB:10532) with no generating code | `due-reminders`, daily from 08:00 workspace time: the assignee of an open task due today, and again the day after it was missed | `unique(recipient, dedupe_key)`, `due:<task>:<due>:<day>` |
| Daily digest | Preference (TMB:10550) with no UI and no generating code | **No job** ([feature-inventory decision 2](feature-inventory.md#open-product-decisions-consolidated)) | — |
| — (v2 only) | — | Queued pushes left by a failure or a restart, every minute (`server/pushSend.ts`) | Rows are leased with `FOR UPDATE SKIP LOCKED` |
| — (v2 only) | — | `run-sweep`, every minute: cancels active AI runs that no longer fit their task, stage or workflow, and all of them without a runner (`server/runState.ts`) | Cancelled runs don't match again |
| — (v2 only) | — | `run-requeue`, every minute, once the app has been up for 90 seconds: AI runs whose lease ran out go back to the queue, or fail at the third loss (`server/runs.ts`) | One transaction per run, `SKIP LOCKED`; the lease is cleared |
| — (v2 only) | — | `repo-watch`, every minute, once the app has been up for 90 seconds: a change that merges without a word from the runner for 6 hours is `stopped`, and a repository run that waited 48 hours without a known end fails, its task Blocked (`server/repo.ts`) | One transaction per task, checked again with its locks held |
| — (v2 only) | — | `run-events-purge`, daily: deletes what AI runs did more than 30 days ago (`ai_run_events`). Runs keep their result | Deleting is idempotent; `SKIP LOCKED` |
| — (v2 only) | — | `runner-status`, every minute: the AI runner is `offline` after 2 minutes without a call. One row for all workspaces | The state is then already `offline` |
| — (v2 only) | — | Expired sessions and verifications, daily | Idempotent |
| — (v2 only) | — | Log docs over 1 MiB, daily | — |

Jobs emit invalidations through the same recipient function as requests.

### 10.1 The AI runner's queue

`ai_runs` is the queue. The runner calls `POST /api/runner/claim` (`server/runs.ts`) every few seconds. Each call:
1. saves the runner's report in `ai_runner_status`. The state is `login` without a Claude login, `limit` while a usage window is at 85% or more, else `ok`. Only `ok` gets work.
2. picks the next due run: the most urgent task first, then the oldest run. A run waits while an earlier run of the same task still holds a lease.
3. puts the run off until the workspace's next midnight if its project is at its daily limit. Resumed runs don't count.
4. gives it out under a lease of 60 seconds, with a new token. The settings are saved in `config` at the first claim and stay the same for the whole run.

While it works, the runner calls `POST /api/runner/runs/:id/events` at least every 5 seconds. Each call:
1. renews the lease for 60 seconds. A run that was only requeued goes back to its old runner, as long as nobody claimed it since.
2. saves the new events (each number once), Claude's session, the link to the Claude app and the usage.
3. tells the task's current project after the commit, with ids only: `run` when something is new, `task` when the card changes.
4. answers `cancel: true` when the run was cancelled meanwhile, or given up at its third lost lease.

To do the work, the runner reads `GET /api/runner/runs/:id/task` and `GET .../files?id=`, and saves outputs with `POST .../files`. All three need the lease of a running run and reach that run's task only ([security.md §8.15](security.md#815-ai-runs)).

When a run ends, the runner calls `POST /api/runner/runs/:id/finish` (`finishRun`). One transaction saves everything that follows:
- **done:** the result, a comment by Claude, and the task moves to its next stage, where the next run starts for the same person (`advance`). It waits for approval instead when the stage asks for it, or when that person is a guest, left, or can't open the project any more.
- **a question:** the questions as a request and a comment.
- **a usage limit, a pause or a refused login:** back to the queue, without costing an attempt.
- **an error:** back to the queue up to the third attempt if it may pass, else failed.

The same finish again gets the run's state and changes nothing. A run that went back to the queue has no lease any more, so there a repeat gets 409.

In a project with a repository (`server/repo.ts`) a task's change has a state of its own, `tasks.repo`:
- Most changes merge without a person. `runner/src/risk.ts` names those that wait for one: sign-in, access and tokens, code that deletes for good, anything but an addition to the database, packages, deploy and settings, the AI workflow itself, and removed tests (`runner/README.md`, "What waits for a person").
- `GET /api/runner/repo` lists the pull requests the runner looks at, and those to close: of deleted and completed tasks, and of a repository that isn't their project's any more. `POST` reports a new state, or asks "may I merge?". Both need the runner's token only, since a change outlives its run and its lease. The same report again changes nothing.
- A finish can also be `changes` (back to the code stage) or `blocked`. A run that failed for good moves its task to Blocked.
- Only a change that is `live` completes the task. While it is `merging`, no end of a run moves the task.
- A report locks its project's workflow `for update`, so only one change of a repository gets "go", and only a review run does.

Lock order for everything that touches runs: places, workspace, workflow, tasks by `seq`, runs (`server/runState.ts`). Saving a run's file takes the workspace, the task and the run. The claim and `run-requeue` lock with `SKIP LOCKED`, so they never wait for another change. Saving events waits for its run while it holds nothing else. Finishing takes the whole order from the workspace on. While a project's workflow is being saved, its runs are passed over until the next call.

---

## 11. Hosting, environments, backups, observability

**Shape:**
- one container image (`node:22-slim`, `next build` plus `tsc server.ts`);
- managed Postgres 16+ with PITR;
- one private R2 bucket;
- two environments, **prod** and **preview**. Preview uses one shared DB seeded from the parity seed, with fake data only and behind access control ([security.md D11](security.md#9-open-decisions-for-the-owner)).

**Migrations:** `drizzle-kit migrate` runs as the pre-deploy command, not at boot. Migrations are additive first, because two containers overlap during a deploy.

**Deploy:** rolling, with a health check. On SIGTERM: stop accepting connections, flush Hocuspocus documents (§7.9), end SSE streams (clients reconnect to the new instance and re-snapshot), then exit.

**Secrets** live only in the platform's env vars: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID/SECRET`, `S3_ENDPOINT/BUCKET/KEY/SECRET`. Separate values per environment ([security.md §8.9](security.md#89-secrets)).

**Observability:**
- One JSON log line per request and per job run, with `console.log(JSON.stringify(...))`; pino isn't needed at this scale. Log ids, action, status and timing; never document content, emails, tokens or cookies ([security.md §8.12](security.md#812-logging-without-personal-data)).
- `audit_log` in the DB for security events.
- `GET /healthz` returns `select 1` and the event-loop lag; `/readyz` waits for the first DB connection.

**Backups** ([security.md §8.10](security.md#810-backups) requires ≥30 days):
- provider PITR (7 days on Render's Pro workspace tier);
- a nightly `pg_dump` to R2, kept 30 days, which covers the 30-day requirement and is a second copy;
- bucket object versioning;
- one restore drill before go-live.

**Provider: the owner decides.** Recommendation: **Render** (web service + Render Postgres in the same region) with **Cloudflare R2** for files, because it has the fewest moving parts, documented WebSockets, PITR and preview environments, and R2 has no egress fees. Confirm prices and limits at decision time.

| Option | Postgres PITR | Preview envs | Notes |
|---|---|---|---|
| **Render** | Paid DBs: 3 d Hobby / 7 d Pro, restores to a new instance ([docs](https://render.com/docs/postgresql-backups)) | Built in | Least ops |
| Railway | WAL archiving to a bucket ([docs](https://docs.railway.com/volumes/point-in-time-recovery)) | PR environments | Postgres on a volume, not fully managed |
| Fly.io + Fly Managed Postgres | **Unverified** | DIY | More knobs |
| VPS + Docker + Neon/Supabase | From the DB vendor | DIY | Cheapest; we own patching, TLS and deploys |

---

## 12. Testing and the parity harness

> **Removed 2026-12-03 (owner decision):** the prototype submodule and all parity testing (visual, markup, selector and behaviour comparisons, and the generators for the seed, hex allow-list and icons) are gone. `fixtures/seed.json`, `lint/hex-allowlist.json` and `ui/icons.tsx` stay and are maintained by hand; the E2E suite is guards, spikes and live tests against the app; intentional differences are recorded in `docs/differences.md`. The rest of this section is historical.

**Seed (the same data in both apps):**
1. A Node script imports `createDemoState(OMAR)` and `createAccountState` (`demo/mockData.js:335, 398`) with a frozen `Date.now` and `todayIso`: the seed is relative to "today" and has some random ids (`mockData.js:351, 363`; `DemoStore.js:141`).
2. It writes `fixtures/seed.json` once, and the file is committed.
3. **Prototype:** Playwright `addInitScript` writes the blob into the prototype's localStorage key (`dataKeyFor(slug)`, `DemoStore.js:379`) and session key (`demo/demoSession.js:3`) before load.
4. **New app:** `pnpm db:seed fixtures/seed.json` maps the blob to rows with the same ids and converts data-URL images to bucket files. A test-only auth bypass signs in as one seed user per role (Omar, Amina, Yusuf, Ibrahim).

**Determinism:** `page.clock.install` in both apps; wait for `document.fonts.ready` and for "Loading page…" to clear; `reducedMotion: 'reduce'` plus a CSS kill-switch for carets and `zt-logo-breathe`; one pinned Chromium on Linux in CI.

**Visual parity:** every route in §3.3 × {1440×900, 1024×768, 390×844} × {owner, manager, member, guest}, plus every menu, popover and dialog open, search with results, the undo toast, both SyncNotice variants, empty states, board vs list, the mobile drawer, and every rich-text fixture with the toolbar, slash menu and link card open. Compared with `toHaveScreenshot` against **the prototype's live capture**, not a stored golden: `maxDiffPixelRatio: 0.001`, `threshold: 0.1`.

**Selector parity:** load `seed.json` into the prototype's `TaskyModel`, snapshot `renderVals()` per view, and diff against the new selectors. This catches most drift before pixels do.

**Behavioural parity** (the same Playwright script against both apps, asserting DOM text and URL): create, edit, complete, delete and undo a task (Mod+Z and the button); drag reorder in a list and the sidebar; timer start, pause and stop, then log time; keyboard (`/`, Mod+K, `c`, `n`, `g` sequences, J/K/Enter, Esc layering); the unsaved-changes prompt on Back and on a sidebar click; sprint create, start and complete; share a project with a guest and confirm the guest sees only it; the Settings save bar; the deep link `/tasks/{id}#comment-{id}`.

**Collaboration (Playwright, two browser contexts as two users):**
- concurrent typing at the same spot converges, with a visible remote caret label;
- a format change by A is seen by B;
- an image insert appears as an `/api/files/` src;
- undo affects only one's own text;
- B removed from the project while editing gets 4403 and a read-only editor;
- a shared-note viewer has no socket and sees the update after the store;
- a raw provider with a non-member cookie or a cross-site Origin is refused; a forced read-only update is rejected and the DB is unchanged;
- restart test: kill the server mid-typing, restart, and assert no loss.

**Vitest:**
- the policy, table-driven per [security.md §5](security.md#5-authorization-matrix) row × persona;
- domain side effects (§5.3), repeats and sprint rules;
- client `apply` vs server result on the seed;
- Yjs convergence fuzz (two or three docs, random ops, random delivery order);
- serialiser golden tests: seed HTML → editor → Y → derived HTML equals `sanitizeRichHtml(original)`, modulo the documented `li>p` and `b→strong` normalisation;
- size and rate limits;
- the CSS port diff and the hex allow-list lint.

The security gate before real data goes in is [security.md §10](security.md#10-acceptance-checklist-gate-before-real-data-goes-in).

---

## 13. Dependencies

| Package | Why |
|---|---|
| `next`, `react`, `react-dom` | Required; the same majors as the prototype |
| `tailwindcss`, `@tailwindcss/postcss` (pinned) | About 1,580 arbitrary-value classes depend on it generating identical utilities |
| `drizzle-orm`, `pg`, `drizzle-kit` (dev) | Typed SQL and migrations |
| `better-auth`, `@better-auth/drizzle-adapter` | Google OAuth, sessions and cookies without hand-rolled crypto |
| `@hocuspocus/server`, `@hocuspocus/provider`, `yjs` | Yjs sync, awareness and persistence hooks; our own load and store hooks replace the database extension |
| `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-collaboration`, `@tiptap/extension-collaboration-caret`, `@tiptap/extension-image`, `@tiptap/extension-mention` | The editor; each maps to a prototype feature in §7.1 |
| `@tiptap/y-tiptap` | Peer of the collaboration extension; also gives the server Y→JSON without a DOM |
| `zod` | Validation at every trust boundary |
| `aws4fetch` | SigV4 for any S3-compatible bucket in ~2 KB, instead of the AWS SDK |
| `sanitize-html` | Already the prototype's sanitiser; used server-side on comment and derived document HTML |
| `tsx`, `vitest`, `@playwright/test` (dev) | Run `server.ts` in dev; tests |

Not added: TanStack Query, Zustand or Redux, `@hocuspocus/extension-database`, `@hocuspocus/transformer` (it pulls starter-kit onto the server), `@tiptap/extension-text-align` (emits `style`), `y-indexeddb`, pino, Redis.

---

## 14. Decisions and rejected alternatives

| Alternative | Why not |
|---|---|
| TanStack Query as the client cache | A task change touches many query keys, and the cross-task views would have to join several caches; one store with selectors matches the prototype and adds no dependency. |
| RSC and Server Actions for views and writes | Every interaction would round-trip to the server, breaking the "instant" bar; Server Actions can't serve API tokens or be tested as plain HTTP. |
| A full-state sync engine | More machinery, and it brings back "full state to every client". |
| Polling | The prototype never polled; SSE costs about the same code and is instant. |
| Hocuspocus stateless messages for invalidations | They are bound to a document, so they need a per-user control doc held open on every page (§2.1). |
| Cloudflare Workers + Durable Objects + D1 | More platform concepts, OpenNext friction, Better Auth on D1, no Postgres, and a Durable Object per document. |
| Liveblocks | A hosted vendor for core data: per-MAU cost, data residency, lock-in. Yjs + Hocuspocus does the same self-hosted. |
| Supabase Realtime | A second auth and RLS model next to Better Auth; change streams leak rows unless RLS mirrors `policy.ts` exactly. |
| Convex | Replaces Postgres, Drizzle and our API with a proprietary backend; Yjs doesn't fit its model. |
| tRPC | Another layer and dependency; route handlers + zod already give typed inputs. |
| Redis, a queue, a worker | One process and advisory locks are enough; "later" if we ever scale out. |
| UUIDs | Would change every URL and the seed for no benefit. |
| Colour tokens / CSS variables | No second theme; tokens add churn and risk. The allow-list lint keeps values consistent. |
| `next/font` | Renames the family and injects fallback metrics, which shifts layout. |
| One App Router route per page | Can't reproduce the task-over-current-page behaviour or the navigation veto (§3.3). |
| Note title inside the Y.Doc | Needs custom input binding; lists and search read it as a column (§7.3). Open decision 3. |
| Presigned PUT uploads | Can't check magic bytes before storing and need a cleanup job (§9). |
| Better Auth api-key plugin | Its extras aren't needed; our table is ~40 lines. |
| `y-indexeddb` offline persistence | Deferred: one more dependency for the rare "tab closed while offline" case (§7.9). |

---

## 15. Open decisions for the owner

Product behaviour questions are in [feature-inventory.md, open product decisions](feature-inventory.md#open-product-decisions-consolidated). Security and permission questions (D1–D11) are in [security.md §9](security.md#9-open-decisions-for-the-owner). Until decided, the server reproduces the prototype except where security.md marks a fix. The decisions this architecture adds or sharpens:

1. **Hosting provider.** Recommended: Render + R2 (§11).
2. **Attachment size limit.** Proposed: 25 MB. The prototype has no limit that applies to real storage (§9).
3. **Note title outside the Y.Doc** (last writer wins, draft semantics kept) (§7.3). Recommended default; feature-inventory decision 28 now agrees.
4. **Narrowed unsaved-changes guard** for collaborative documents: "Discard" can't revert typed text (§7.7; feature-inventory decision 26).
5. **Presence UI:** minimal carets, palette-based, no avatar stack (§7.5; feature-inventory decision 34).
6. **Document size limits:** 2 MiB per doc and 1 MiB per message (§7.8).
7. **Close-empty deletion** while someone else has the note open: this design keeps the note (§7.2).
8. **Workspace timezone:** a hidden column needed for server "today", with no prototype equivalent (§4.2).
9. **Snapshot holds all non-deleted tasks** for search and cross-task parity. If spike S8 shows it is too large, older done tasks move to lazy reads and search needs a server half.
10. **Public API paths:** `docs/api/sprints.md` proposes `/v1/workspaces/{workspace}/...`; this design serves reads under `/api/w/:ws/...`. Choose one.

---

## 16. Uncertainties and spikes to run first

The spikes are numbered as in [implementation-plan.md Phase 0](implementation-plan.md#3-phase-0-spikes-and-decisions-s), and all of them run before Phase 1. Already settled from the published 4.9.0 / 1.7.29 / 3.3.1 packages: the crossws wiring (§2.2), read-only dropping sync step 2 and updates, `closeConnections`, `flushPendingStores`, the provider's `unsyncedChanges` (§7.4, §7.7, §7.9), the `validateUserInfo` actions (§8) and the `yXmlFragmentToProsemirrorJSON` export (§7.2).

1. **S1: custom server and upgrade routing.** The `server.emit` filter that keeps Next from `socket.end()`-ing `/api/collab`, our crossws `maxPayload`, dev HMR, and a `tsc`-built `server.ts`. *Confirm:* a spike app with a `[workspace]` catch-all route, where two browsers edit one doc, reload, and the text persists, in both dev and production builds.
2. **S2: Better Auth gate.** The redirect target when `validateUserInfo` rejects, whether `email_verified` maps into `user.emailVerified`, the cookie name and flags. *Confirm:* an integration test where an uninvited account, a removed user and `email_verified=false` each end on `/no-access` with no user or session row.
3. **S3: Hocuspocus runtime.** Whether awareness passes through `beforeHandleMessage`; whether the server can rewrite awareness; SIGTERM flush with nothing lost; the store merge under deploy overlap (§7.2), with two instances on one DB editing the same doc. *Confirm:* one test per item against 4.9.0.
4. **S4: TipTap markup and pixel parity.** That v3 Link `renderHTML` re-checks hrefs arriving through Yjs; how unknown node types from a hostile client are handled; toolbar, slash menu, link card, list and quote markup against RTB. *Confirm:* the serialiser round-trip and the rich-text visual fixtures (§12) at the parity threshold.
5. **S5: seed export with a frozen clock** (§12).
6. **S6: SSE and WebSockets through the host's proxy, plus provider facts** (Render tiers and PITR window, Fly MPG PITR).
7. **S7: Next 16 `usePathname` with manual `history.pushState`** in every case the prototype relies on (`TaskyDemo.jsx:212`). *Confirm:* behavioural parity tests for back and forward, task-over-page and the navigation veto.
8. **S8: snapshot size.** All visible tasks plus note HTML, for 30–100 users. *Confirm:* gzipped size and server build time on a realistic import (the import history shows 319 tasks, `mockData.js:1381-1389`) scaled ×10.

**Known limitation, not a spike:** concurrent edits of the same non-document field (e.g. a task name) silently keep the later write, as the prototype's merge does.

### Spike results

**S1: Next 16 custom server + Hocuspocus 4 upgrade routing. PASS** (run 2026-12-02, Phase 8). Pinned `@hocuspocus/server` and `@hocuspocus/provider` **4.8.0** (4.9.0, which this document cites, was under two weeks old; every 4.9.0 feature relied on here exists in 4.8.0: `flushPendingStores`, `closeConnections`, read-only refusal of sync step 2 and updates, the provider's `unsyncedChanges`), `yjs` 13.6.33, `y-protocols` 1.0.7 (a required peer), `next` 16.4.6. crossws 0.4.17 is Hocuspocus's own dependency: `server/collab/server.ts` resolves `crossws/adapters/node` from `@hocuspocus/server`'s location (`createRequire`), so we add no package. Probe scripts against the real `server.ts`, in dev (`tsx`) and on the production build (`pnpm build`, `node dist/server.js`), with the `[workspace]` catch-all present:
- After a page request (which attaches Next's own `upgrade` listener), `/api/collab` with a foreign Origin answers **403** and with no session **401**, both from our handler; an upgrade on a catch-all path (`/noor-studio/anything`) is still `socket.end()`-ed by Next with no response, as §2.2 predicts. So `server.emit` filtering works and Next never sees `/api/collab`.
- Two clients (Amina and Maryam, Node `HocuspocusProvider`s with the app's Origin and session cookie) co-edit one project note through the real server: both edits on both clients in 31 ms (dev) / 34 ms (prod); a new client after both disconnected (a reload) has both. SIGTERM logs `shutting down` → `stopped` in both modes.
- Dev HMR: `/_next/hmr` upgrades (101), sends `turbopack-connected`, and sends `built` after a source file is edited. Next 16 dev refuses HMR from an Origin that isn't `localhost` (its `allowedDevOrigins` check, "Blocked cross-origin request … from 127.0.0.1"); that is Next's own rule, unrelated to the filter, so use `http://localhost:<port>` in dev.
- `maxPayload` in our crossws `serverOptions` is honoured: a 2 MiB frame and a 5 MiB frame each close the socket with 1009 (`tests/db/collab.test.ts`, SEC-14). Hocuspocus's `websocketOptions` is unused.
- No fallback needed.

**S2: Better Auth invite gate. PASS** (run 2026-12-01, Phase 2). Pinned `better-auth` 1.7.29, `@better-auth/drizzle-adapter` 1.7.29, `drizzle-orm` 0.45.4, Postgres 16. Test: `tests/db/auth-gate.test.ts`, which drives Better Auth's real `/sign-in/social` and `/callback/google` endpoints against Postgres. Only Google's token endpoint is stubbed, and it returns an ID token for a fake profile.
- `user.validateUserInfo` runs on `create-user`, `link-account` and `sign-in`. Rejecting returns a 403 `APIError` inside the callback, which redirects to `onAPIError.errorURL` (the sign-in call's `errorCallbackURL` wins if one is given) with `?error=<code>`. We set it to `/no-access`. Results: an uninvited email gets no user row and no session; `email_verified=false` is refused the same way; a removed returning user gets no new session.
- `email_verified` maps to `user.emailVerified` (parsed as a boolean) in the Google provider's `getUserInfo`. The gate checks it itself.
- No fallback was needed. As a second line, a `databaseHooks.session.create.before` hook applies the same rule to every session creation, so `internalAdapter.createSession` for a removed user returns `null` and writes no row (tested).
- Cookie: `better-auth.session_token`, with the `__Secure-` prefix when the base URL is https, and `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`. `expiresIn` 7 d and `updateAge` 1 d are set explicitly. `getSession` returns the same user from web `Headers` and from `fromNodeHeaders(...)`. The WS upgrade read is not exercised until Phase 8.
- Finding: Better Auth turns its Origin check **off** when `NODE_ENV=test` or `TEST` is set (`skipOriginCheck` default in `context/create-context`). We pin `advanced.disableOriginCheck: false`. With that set, Origin is checked only on POSTs that carry a cookie, and `callbackURL`/`errorCallbackURL` are checked on every POST. Better Auth also adds `baseURL` to `trustedOrigins`, so the distinct set is the app origin only.

**S3: Hocuspocus read-only, revocation, limits, shutdown, overlap. PASS** (run 2026-12-02, Phase 8). Same pins as S1. Test: `tests/db/collab.test.ts` (13 cases) runs `createCollab()` (`server/collab/server.ts`) on a real http server against Postgres 16, with `HocuspocusProvider` clients over real WebSockets carrying Origin and session cookies.
- **Read-only:** a member opening a shared personal note is authenticated with scope `readonly`. An update it sends is refused: our `beforeHandleMessage` belt (`Y.snapshotContainsUpdate` on sync step 2 and updates) closes the socket with 4403 before Hocuspocus's own refusal runs; the owner's view and the row (`body_ydoc` still NULL, `body_html` unchanged) never see it.
- **Awareness** passes through `beforeHandleMessage` like every message (address, then message type 1), so the 2 KiB cap is checked there. 4.8.0 also has `beforeHandleAwareness`, whose `states` map the server may rewrite: we replace every state with `{user: {userId, name, color, light}, cursor}` from the session, so a client claiming another name, user id or an email is overwritten, and read-only connections' states are dropped (SEC-15). No fallback needed.
- **Closing:** throwing from a hook only detaches Hocuspocus's per-document `Connection` (the provider sees a Close message with code 1000); to carry 4403/4413/4429 to the client we also close the raw socket with the code. Our registry (`Map<Connection, entry>`) does both. An `access.set` unshare through the real mutation route closes the member's socket with **4403 in < 1 s**, and the reconnect is refused; `task.delete` closes both editors in < 1 s; deleting a session row and running the re-check closes that socket.
- **SIGTERM flush:** with a 30 s debounce nothing is stored while typing; `shutdown()` (what `server.ts` runs on SIGTERM) calls `flushPendingStores()`, waits until no store is pending, running or holding the save mutex, then closes sockets with 1012 and waits again. The row then holds exactly the client's text (20 lines typed, 20 stored).
- **Two instances on one DB:** clients on two `createCollab()` instances type into one note; each store merges the stored state into its live doc under `SELECT … FOR UPDATE` before encoding, so the row ends with both edits, and each instance's clients receive the other's edits after its next store.
- **Limits:** 150 messages at once on one socket close it with 4429 (60 burst, 20/s); a document that passes 2 MiB is not stored and its editors are closed with 4413; the server keeps serving other clients throughout.
- **First state:** a row whose Y state is still NULL (seeded or created before Phase 8) loads from its stored HTML through `htmlToYUpdate`, built with client id 0 so two processes converting the same row produce the same update and merge as one.

**S4: TipTap reproduces the prototype's markup (editor part). PASS** (run 2026-12-02, Phase 6). Pinned `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-mention`, `@tiptap/suggestion` (the mention extension's required peer) and `@tiptap/extension-image`, all 3.34.0 (3.35.x was under two weeks old); Chromium from Playwright 1.65.1. Schema: `ui/editor/schema.ts`; test: `tests/e2e/spikes/s4-roundtrip.spec.ts` against `app/%5F%5Fspike/s4` (test builds only).
- **Round trip:** all 40 distinct rich-text values in `fixtures/seed.json` (comments, descriptions, block reasons, personal and project notes) plus 6 fixtures (headings 1–4; every mark; bullet, numbered and ticked/unticked checklist; one-block quote; multi-line `<pre>`; divider; `<br>`; links incl. `&amp;` and mailto; https and data-URL images with sizes; `data-align`/`data-indent` on p, h2, ul, blockquote and pre; a mention chip with `&nbsp;`; a `javascript:` link and a `<script>`) go HTML → editor → HTML equal to `sanitizeRichHtml(original)`. Normalisations, all documented: `li > p` (TipTap list items hold a paragraph; `.zt-rte li > p { margin: 0 }` in `ui/editor/editor.css`), `b → strong`, `i → em`, `strike`/`del → s`, attribute order, and a link the sanitiser left without an href comes out as plain text. The hostile values come out inert (no `<script>`, no `javascript:`).
- **Markup:** StarterKit (headings 1–4, `trailingNode`, `blockquote`, `codeBlock`, `strike` and `code` off; link with `isAllowedUri` = `safeUrl`, `openOnClick`/`autolink`/`linkOnPaste` off, `rel="noopener noreferrer"`) plus small nodes that emit RTB's markup exactly: a one-block `Quote` (`<blockquote>text</blockquote>`), a `CodeBlock` rendering `<pre>` with no `<code>` (so the "pre code" difference listed in §7.1 is gone), `Checklist` (`ul.zt-check`, items are TipTap list items with a `done` attribute → `data-done="1"`), `BlockAttrs` (`data-align`, `data-indent`, never `style`), the mention node rendering `span.zt-mention[data-mention-uid][contenteditable=false]`, an inline image limited to `safeImageSrc`, and plain `Strike`/`Code` marks without StarterKit's extra shortcuts (Mod+Shift+S, Mod+E). Input and paste rules are off; `injectCSS` is off.
- **Toolbar, slash menu, link popup and card:** ported as RTB's own DOM (`ui/editor/behavior.ts`, markup strings verbatim), driving TipTap commands; no BubbleMenu, and the slash menu and @ list are our own (the suggestion plugin isn't used). The editor root is the ProseMirror element itself (`element: { mount }`), so there is no wrapper div.
- Local mode only. The Yjs parts of S4 (Y → ProseMirror JSON → derived HTML, and a crafted Yjs update with `javascript:` hrefs and unknown nodes) stay for Phase 8; the schema above is the one they will use. No fallback was needed, so Phase 8 keeps its estimate.

**S4, Yjs half. PASS** (run 2026-12-02, Phase 8). Pinned `@tiptap/extension-collaboration` and `@tiptap/extension-collaboration-caret` 3.34.0 (matching the other TipTap packages), `@tiptap/y-tiptap` 3.3.0 (3.3.1 was under two weeks old). Derivation (`server/collab/richdoc.ts`): `yXmlFragmentToProsemirrorJSON(doc.getXmlFragment("body"))` → our serialiser (each node and mark as the editor's `renderHTML`, marks nested in schema rank order: link, bold, italic, underline, strike, code) → `sanitizeRichHtml` → `richTextToPlain`. No DOM, no TipTap schema and no StarterKit on the server.
- Every seed value (40) and the 6 S4 fixtures: HTML → **server** parse → Y → derived HTML equals `sanitizeRichHtml(original)` (`tests/unit/collab-richdoc.test.ts`), and HTML → **TipTap's** parse in Chromium → `prosemirrorJSONToYXmlFragment` → Y → derived HTML equals it too (`tests/e2e/spikes/s4y-collab.spec.ts`). The same documented normalisations as the editor part (`li > p`, `b → strong`, …). For those values plus three that exercise ProseMirror's own rules (whitespace collapse, code excluding other marks, implicit paragraphs, empty lists, a newline after `<pre>`), the server parse and TipTap's give identical derived HTML.
- The server's HTML → Y parser exists because rows created before Phase 8 (and the seed) hold HTML only; it mirrors ProseMirror's DOMParser for this schema (whitespace, implicit paragraph and list-item wrapping, mark exclusion) on sanitiser output, and is checked against TipTap as above.
- A crafted Y update (a `link` mark with `javascript:` and `data:` hrefs and `target=_self`, unknown `blink` and hashed marks, `script` and `iframe` elements, a `heading` with `level="9\"><script>"`, an `image` with `javascript:`/`data:` sources, a `mention` with a quoting uid, a paragraph with `onclick`, raw `<script>` text) derives inert HTML without throwing: no `<script`, `javascript:`, `data:`, event handlers or `style`; the unknown elements are reported (`script`, `iframe`) and dropped with their content; the text is escaped (SEC-17).
- No fallback needed; Phase 8 keeps its estimate.

**S7: `usePathname` with manual `history.pushState`. PASS** (run 2026-12-01, Phase 2). Pinned `next` 16.4.6, `react` 19.3.0, Playwright 1.65.1 (Chromium). Test: `tests/e2e/spikes/s7-history.spec.ts` against `app/__spike/s7` in the test build. `pushState`/`replaceState` from an effect keeps `usePathname` in step. A scripted run over 6 routes (forward through them, Back ×5, Forward ×5, then a new push after Back) keeps the URL, `usePathname` and the rendered page in agreement at every step. A Navigation API `navigate` listener that calls `preventDefault()` on a cancelable `traverse` vetoes Back: the URL, `usePathname` and the page all stay put. No fallback: URL↔store sync uses `usePathname` as the prototype does.

**S8: Snapshot size. PASS** (run 2026-12-01, Phase 5). Postgres 16 (embedded, local), `drizzle-orm` 0.45.4, Node 22, Chromium from Playwright 1.65.1, on a 1-vCPU ARM dev box (slower than a mid laptop). Scripts: `scripts/spike-s8.ts` (synthesises the workspace and times `buildSnapshot`, then deletes it) and `scripts/spike-s8-hydrate.ts` (client half). Data: 100 people (1 owner, 9 managers, 80 members, 10 guests with 2 projects each), 6 spaces, 12 folders, 60 projects, 5,000 open tasks (25% subtasks, 80% with a due date, half with an estimate) and 3,960 done tasks completed over the last 30 days (90 staff × 2 a working day × 22 days). The snapshot's task slice carries every task column except `desc_*`, `block_note_html`, links, `pm_estimate`, `last_done` and the creator (lazy, Phase 6).
- **Owner** (all 8,960 tasks): 3,296 KB JSON, **293 KB gzipped**; `buildSnapshot` + `JSON.stringify` median **195 ms**, max 245 ms over 5 warm runs. A member (nothing taken off) is the same: 293 KB, 199 ms.
- **Guest** (2 projects, 285 tasks): 111 KB JSON, 6 KB gzipped, 19 ms.
- **Client hydrate** (owner JSON in Chromium): `JSON.parse` plus one pass that indexes tasks by project and assignee and sorts the caller's open tasks by due date, median **44 ms**, max 65 ms over 7 runs.
- All three budgets hold (< 1 MB gzipped, < 300 ms server, < 200 ms hydrate), so no fallback: done tasks stay in the snapshot and no fields were trimmed. Headroom is about 3× on size and 1.5× on server time; server time is the first budget to go, roughly linearly with task count.
- Follow-ups, not failures: the page's first paint carries the snapshot in the RSC payload and the SSE `onopen` then re-reads it (Phase 4's resync), so a page load builds it twice; and `?only=places` now skips the task query, while task events refetch only the changed ids (`GET /api/w/:ws/tasks?ids=`), not the snapshot.

## 17. Phase 17 notes

- **Rate limits are per process.** The API token buckets (120 requests a minute per token, 20 failed lookups per IP per 10 minutes: `server/apiTokens.ts`), Better Auth's limiter (on when `NODE_ENV=production`, its default memory storage: 3 requests per 10 s per IP on `/sign-in*`, 100 per 10 s elsewhere, keyed on `X-Forwarded-For`) and the collaboration limits (`server/collab/limits.ts`: 10 sockets per user, new sockets 30 at once then 1 a second, 20 documents per user) all live in the server's memory. With one Render instance that is the whole picture; with more than one, each instance counts on its own, so the effective limit multiplies by the instance count. Moving them to Postgres (or Redis) is the upgrade if the service is ever scaled out. A restart resets them.
- **`TASKY_JOBS=off`** stops the scheduled jobs in a process (`server/jobs/runner.ts`), for a second server sharing a database with one that runs them (the E2E harness's production build). A host with `TASKY_DEPLOYED=1` ignores it, so purges and caps can't be switched off by mistake there.
- **CSP rollout.** `proxy.ts` (Next 16's middleware) gives every page request a fresh nonce and the §8.8 policy; `server.ts` sets the fixed headers on every response and the policy, without a nonce, on `/api/*` (left out of the proxy: it buffers request bodies, which would cut 25 MB uploads). The policy ships as `Content-Security-Policy-Report-Only`; browsers post violations to `/api/csp-report`, logged as `csp violation` with the directive, the blocked origin and the page path only. After a week with none, set `TASKY_CSP=enforce` to send it as `Content-Security-Policy`.
- **Logs.** `server/log.ts` `redactConsole()` (installed first thing in `server.ts`) scrubs emails, bearer and `tsk_` tokens and Better Auth cookie values from everything printed through `console`, including library and Next route errors; Better Auth's own logger goes through `logLine` with the message only.
