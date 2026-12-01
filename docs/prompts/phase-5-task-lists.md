# Prompt: Implement Phase 5 (Task lists, create task, Dashboard) of Tasky v2

You are a senior full-stack engineer in `D:\Blinto\tasky\tasky`. Phases 1–4 are merged on `main` (up to `6e54212`). Your job is **Phase 5**: the main work screens (My Tasks, Managed by me, the project list and board, Create task, the status editor and the Dashboard) at parity with the prototype, live across browsers.

Out of scope: the task detail panel and comments (Phase 6), sprint UI (Phase 12), timers (Phase 11), the Y.Doc for descriptions (Phase 8; store the description as sanitised HTML for now), and search results (Phase 14). A row click may open nothing yet. Add that to `differences.md`.

This is a large (L) phase. If the work runs long, stop cleanly after package D, report, and continue in a second run.

## 1. Read first

1. `docs/implementation-plan.md` **§4 Phase 5 (your spec)**, §5 (parity, incl. §5.4 selector parity), R1, R3, R4.
2. `docs/feature-inventory.md` **A §2.0–2.3, §2.5, §2.13, §4.1–4.12** (behaviour, copy, sort orders, edge cases), E.2, E.3, E.4.
3. `docs/architecture.md` §3.4 (store), §4.2 (`tasks`, `activity`, `statuses` jsonb on workspace/space/folder/project), §5.2–5.3 (write path, side effects), §6 (events), §14 item 9 (the snapshot holds all non-deleted tasks).
4. `docs/security.md` §5 **task rows**, §8.2–8.5, and §7 findings that touch tasks (convert-to-parent, status, assignee).
5. Prototype source for each view you port (paths in the inventory). It is at `D:\Blinto\tasky\tasky-app` @ `07e43a7` and is **read-only**.

**Reuse; don't rebuild:**
- `server/mutation.ts` + `server/mutations.ts` registry; `server/places.ts` is the pattern to copy (`emit(ev(...), at(...))` with server-side routing, policy check, audit, `.strict()` zod). Put task writes in `server/tasks.ts`.
- `server/policy.ts` (`canAccessProject`, `visibleProjectIds`): task access follows project access. No second rule.
- `server/snapshot.ts` (add tasks, scoped), `lib/store.ts` (`apply`/rollback), `lib/live.ts` (`liveQueue`: add a task refetch scope next to the places one).
- `ui/SortableList.tsx`, `ui/SelectMenu.tsx`, `ui/PopoverClamp.tsx`, `ui/hooks/*`, `ui/ProjectSearch.tsx`, `ui/places/ProjectPage.tsx` (fill its List/Board placeholder), `ui/places/SpaceMenu.tsx` ("Edit task statuses").
- `parity/selectors/cases.ts` + `run.ts`: add one case per `renderVals()` field you port.

## 2. Gate: spike S8 (snapshot size), run first

Tasks now enter the snapshot, and S8 never ran. Synthesise 100 users, 5,000 open tasks and 30 days of done tasks, and measure the scoped snapshot. Pass: < 1 MB gzipped, < 300 ms server, < 200 ms client hydrate. Fail: the plan's fallback (done tasks become lazy reads; trim fields). Write the result note under architecture §16 "Spike results", as S2/S7 did.

## 3. Work packages (in order; each ends with its check green)

**A. Task domain.** Pure rules in `lib/` (shared by `apply` and the server): status must be in the inherited list (a new or moved task gets `todo`), subtask depth, sprint inheritance and out-of-sprint marking, sort orders (E.3). Then server mutations: create, edit fields, complete, move, reorder, delete (soft, batch + trash row as in Phase 3), status-list edits. Each records `activity`, audits per §8.5, and emits routed events (moves route to old and new project). Apply O5 defaults (prototype behaviour) plus security §7 fixes; each fix gets a `differences.md` entry. *Check:* Vitest per rule; extend the SEC-1 table with task rows; SEC-4 coverage test still passes.

**B. Snapshot + live.** Scoped tasks in the snapshot (per S8). A task refetch scope in `liveQueue`. *Check:* a guest's snapshot and events never include a task from an unshared project (DB test).

**C. Selectors.** Pure selectors for My Tasks, Managed by me, project list/board and Dashboard, each with selector-parity cases against `renderVals()` on the seed. Build these **before** the UI and render from them. *Check:* `pnpm parity:selectors` green.

**D. Views.** `MyTasksView` in all modes (list, board, grouping, subtask modes, filter panel, row reorder, J/K), the project List and Board, Managed by me, Dashboard (priority list, widgets, empty state). Copy markup, class strings, copy text, `data-*` and ARIA **verbatim**; write logic fresh.

**E. Dialogs and pickers.** `CreateTaskDialog` and its project menu, `DatePickerPopover` and the date/time pickers, `StatusEditorDialog`. Wire `c` and SpaceMenu's "Edit task statuses". Remove `differences.md` #7 (task part), #10 (list/board part) and #11; shrink #4.

**F. Parity.** `captures.ts` rows: `/my-tasks`, `/managed`, `/projects/{id}` list and board, `/dashboard`, empty Dashboard, filter panel, every grouping, date picker, create dialog, × 4 roles × 3 viewports. Behaviour scripts on both apps: create, edit and complete a task; drag reorder in a list and to the priority list; `c` to create; filters; board drag between statuses. Two-browser check (new app only): a task created and completed in one browser shows in the other in < 1 s.

## 4. Rules

- No new dependencies.
- Conflicts: `security.md` beats other docs; the plan's resolutions beat the architecture drafts. List them in the report; don't edit docs to fit the code (spike notes excepted).
- Branch `phase-5-task-lists`, one commit per package. Don't push or open a PR unless asked.

## 5. Done when

- [ ] S8 has a written pass/fail note with numbers.
- [ ] SEC-1 (task rows) and SEC-4 pass; the guest task-leak test passes.
- [ ] Selector parity green for every ported field.
- [ ] Phase 5 `captures.ts` rows and behaviour scripts green in CI against the prototype; the two-browser check green.
- [ ] `pnpm typecheck`, `lint`, `test`, `build` and `test:e2e` green locally.

## 6. Report (your last message)

1. S8 result and any fallback.
2. What you built, per package, with file paths.
3. The commands you ran for each done item, with their real output. Don't claim a check you didn't run.
4. O5 defaults and security fixes applied, `differences.md` entries added or removed, doc conflicts.
5. What you skipped or left for a second run, and why.
