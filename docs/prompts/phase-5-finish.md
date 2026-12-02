# Prompt: Finish Phase 5 (packages E and F) of Tasky v2

You are a senior full-stack engineer in `D:\Blinto\tasky\tasky`. Phase 5 packages A–D are merged on `main` (PR #10, `7f89e1b`): task domain, spike S8 (PASS), scoped task snapshot and live refetch, selectors with selector parity, and the task views in `ui/tasks/`. Your job is to **finish Phase 5**: package E (dialogs and pickers) and package F (parity). Phase 6 starts only after this.

The spec is unchanged: `docs/prompts/phase-5-task-lists.md` §3 E–F and §5, and `docs/implementation-plan.md` §4 Phase 5 and §5. Read those first. Don't redo A–D.

Out of scope: task detail, `ConvertTaskDialog` and comments (Phase 6), and sprints UI (Phase 12). `differences.md` #24 (row click opens nothing) stays.

## 1. Read first

- `docs/feature-inventory.md` **A §2.5** (dates, times, repeat; `DatePickerPopover`), **§2.13** (statuses; `StatusEditorDialog`), the Create task parts of **§4**, E.2, E.4.
- The prototype's `CreateTaskDialog`, `DatePickerPopover` and `StatusEditorDialog` (paths in the inventory), at `D:\Blinto\tasky\tasky-app` @ `07e43a7`. **Read-only.**
- `parity/differences.md` #7, #10, #11, #19 and #25.

**Reuse; don't rebuild:**
- The writes already exist. `lib/taskMutations.ts`, `lib/tasks.ts` and `lib/repeat.ts` hold the shared rules (status inheritance, `todo` on create/move, repeat). `server/tasks.ts` holds the mutations, including the status-list edit. If a dialog needs a write that doesn't exist, add it there in the same pattern, with its test.
- `ui/tasks/taskActs.ts` (optimistic writes) and `ui/tasks/taskValues.ts` (view values). The range calendar in `ui/tasks/FilterPanel.tsx` and `lib/dates.ts`/`lib/dateFormat.ts` cover the date picker's calendar and date math; don't write a second calendar.
- `ui/ProjectSearch.tsx` for the create dialog's project menu. `ui/SelectMenu.tsx`, `ui/PopoverClamp.tsx`, `ui/hooks/*` (`useModalFocus`, `useMenuKeys`, `usePopoverPosition`).
- `ui/places/SpaceMenu.tsx` "Edit task statuses" and the `c` shortcut in the keyboard layer: wire them; they're already present.
- Draft tasks stay in the browser until created (`differences.md` #19). The dialog follows that.
- Description: a local-mode field stored as sanitised HTML (`lib/richText.ts`). It becomes the first Y.Doc state in Phase 8.

## 2. Work packages

**E. Dialogs and pickers.** Build `CreateTaskDialog` (with its project menu), `DatePickerPopover` (with the date/time pickers and the repeat rules from §2.5), and `StatusEditorDialog` (space, folder and project lists, inherited from the parent). Wire them to the Create task button, `c`, the due-date cells and SpaceMenu. Copy markup, class strings, copy text, `data-*` and ARIA **verbatim**; write logic fresh. Then update `differences.md`: drop #11, the task part of #7 and the dialog and picker parts of #25. Check #10 and #4, and shrink them to what's still a placeholder.
*Check:* Vitest for any new pure logic (time parsing, repeat preview). The SEC-4 coverage test passes for any new mutation.

**F. Parity.** Add `captures.ts` rows, `phase: 5`, × 4 roles × 3 viewports, for:
- `/my-tasks` and `/managed`
- `/projects/{id}` in list and in board
- `/dashboard`, and an empty Dashboard (`fixture: "empty"`)
- the filter panel open
- every grouping
- the date picker open
- the create dialog open
- the status editor open

Add the `action`s these need to `tests/e2e/parity/harness.ts`.

Add behaviour scripts to `tests/e2e/parity/behaviour.spec.ts`. Each runs on both apps:
- create a task with `c` and with the button, then edit and complete it
- drag reorder in a list, and drag to the Priority List
- apply and clear filters
- drag a card between statuses on the board
- set a due date through the picker
- edit a status list

Extend `tests/e2e/live/task-views.spec.ts` with a two-browser check: a task created with the dialog shows in the other browser in < 1 s.
*Check:* run each new row and script locally against both apps. Pixel compares run in CI only.

## 3. Rules

- No new dependencies.
- Every mask or remaining difference needs a reason in `differences.md`. Anything else that differs is a bug: fix it.
- Conflicts: `security.md` beats other docs. List them in the report; don't edit docs to fit the code.
- Branch `phase-5-finish`, one commit per package. Don't push or open a PR unless asked.

## 4. Done when (this closes Phase 5)

- [ ] The dialogs and pickers are wired to every entry point. `differences.md` #11 is gone, and #7, #10 and #25 are trimmed.
- [ ] Phase 5 `captures.ts` rows and behaviour scripts are green against the prototype (CI for pixels). The two-browser check is green.
- [ ] Selector parity, SEC-1 (task rows) and SEC-4 are still green.
- [ ] `pnpm typecheck`, `lint`, `test`, `build` and `test:e2e` are green locally.

## 5. Report (your last message)

1. What you built, with file paths.
2. The commands you ran for each done item, with their real output. Don't claim a check you didn't run.
3. `differences.md` entries added, trimmed or removed, and doc conflicts.
4. Anything you skipped, and why.
