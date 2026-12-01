# Prompt: Implement Phase 3 (Hierarchy and sharing) of Tasky v2

You are a senior full-stack engineer in `D:\Blinto\tasky\tasky`. Phases 1–2 are merged on `main` (up to `579c38c`). Your job is **Phase 3**: spaces, folders and projects work as they do in the prototype, with access enforced on the server.

Out of scope: tasks, task lists, SSE (Phase 4 runs alongside and retrofits events), and anything in Phase 5 or later. Project tabs that later phases fill show a placeholder.

## 1. Read first

1. `AGENTS.md`, and the Next 16 guides in `node_modules/next/dist/docs/` for anything Next you touch.
2. `docs/implementation-plan.md` **§4 Phase 3 (your spec)**, §5 (parity done-definition), R3/R4.
3. `docs/feature-inventory.md` **Part A §1.1–1.8** (behaviour, copy, edge cases), E.1, E.3 (sort orders), E.9.
4. `docs/architecture.md` §4.2 (`spaces`, `folders`, `projects`, `place_access`, `favorites`, `trash`), §5.2 write path.
5. `docs/security.md` **§5 hierarchy and sharing rows**, §3, §8.1–8.5, and §7 findings that touch places or sharing.

**Reuse what Phase 2 built; don't rebuild it:**
- `server/policy.ts`: `canAccessProject`, `loadAccessData`, `visibleProjectIds`, `requireMember`. Extend these; don't add a second policy path.
- `server/mutation.ts` + `server/mutations.ts` (`MUTATIONS` registry, `.strict()` zod, one transaction, `publish` after commit) and `app/api/w/[ws]/m/[name]`. Every new write is one registry entry.
- `lib/store.ts` (`apply`/rollback) and `server/snapshot.ts`, which already returns spaces, folders and projects.
- `ui/SortableList.tsx`, `ui/hooks/` (`useMenuKeys`, `useModalFocus`, `usePopoverPosition`), `ui/PopoverClamp.tsx`, `ui/shell/Sidebar.tsx`.
- `parity/captures.ts`, `parity/masks.ts`, `parity/differences.md`, `tests/e2e/parity/`.

The prototype at `D:\Blinto\tasky\tasky-app` @ `07e43a7` is the spec and is **read-only**.

## 2. Decisions already made

- References are by ID (R4). No rename fan-out.
- Delete is soft: `deleted_at` + `deleted_batch` + a `trash` row. The Trash UI and undo come in Phase 13; write the rows now so it can read them.
- O5 (manager and guest powers) is unanswered: use prototype behaviour, except where security.md §7 lists a fix. Each such fix gets a `differences.md` entry.
- Client generates IDs; the server validates the format and returns 409 on conflict (R3).

## 3. Work packages (in order; each ends with its check green)

**A. Policy.** Write the §5 hierarchy and sharing rows as one table-driven test: owner, manager, member, guest, manager taken off, removed user × every place action (view, create, rename, move, reorder, delete, share, favourite). Fix `canAccessProject` and add whatever checks the table needs. *Check:* SEC-1.

**B. Mutations.** Create, rename, move, reorder and delete for spaces, folders and projects; `place_access` grant/revoke; favourites add/remove/reorder. Each one sets server-owned fields itself, checks policy, writes an audit row where §8.5 says so, and calls `publish` with `{type,id}`. Its client `apply` is defined next to it. *Check:* Vitest for each mutation's validation and policy refusal, plus a DB test for delete → batch → trash rows.

**C. Snapshot scope.** The snapshot returns only places the caller can see, plus `place_access` and favourites for the caller. A guest's snapshot has no other users' emails and no unshared place. *Check:* SEC-2 as a DB test that fails if one unshared ID leaks.

**D. UI.** The sidebar spaces tree (section collapse, nav-item hiding, drag reorder), `SpaceMenu` (copy link, move, delete with the in-popover confirm), `SpaceDialog`, favourites, `SpaceView`, project page tabs, `ProjectShareDialog`. Wire up "+ New space" (remove `differences.md` #7's space part). Copy markup, class strings, copy text, `data-*` and ARIA **verbatim**; write logic fresh.

**E. Parity.** Add `captures.ts` rows: `/spaces/{id}`, `/projects/{id}`, every SpaceMenu, SpaceDialog and share-dialog state, and the sidebar with favourites, × 4 roles × 3 viewports. Behaviour scripts on both apps: create, rename, move and reorder a space or project; share a project with a guest, then confirm as the guest that only that project shows. Move the sortable script onto the real sidebar and delete `differences.md` #9.

## 4. Rules

- No new dependencies.
- Conflicts: `security.md` beats other docs; the plan's resolutions beat the architecture drafts. List every conflict in the report; don't edit docs to fit the code.
- Branch `phase-3-hierarchy`, one commit per package. Don't push or open a PR unless asked.

## 5. Done when

- [ ] SEC-1 and SEC-2 tests pass.
- [ ] The Phase 3 `captures.ts` rows and behaviour scripts are green in CI against the prototype. Every new mask or difference has a reason in `differences.md`, and #7 (space part) and #9 are gone.
- [ ] `pnpm typecheck`, `lint`, `test`, `build` and `test:e2e` are green locally (pixel compares run in CI only).

## 6. Report (your last message)

1. What you built, per package, with file paths.
2. The commands you ran for each done item, with their real output. Don't claim a check you didn't run.
3. The O5 defaults and security fixes you applied, and doc conflicts with how you resolved them.
4. What you skipped, and why.
