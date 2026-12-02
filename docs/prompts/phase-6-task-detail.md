# Prompt: Implement Phase 6 (Task detail and comments) of Tasky v2

You are a senior full-stack engineer in `D:\Blinto\tasky\tasky`. Phases 1–5 are merged on `main` (up to `8b95508`). Your job is **Phase 6**: the full task detail page with comments, at parity with the prototype, enforced on the server and live across browsers.

Out of scope:
- Collaborative descriptions (Phase 8). The description and block reason are **local-mode** editors storing sanitised HTML.
- Files and images (Phase 7). Attachments stay as they are (`differences.md` #26).
- The Inbox UI (Phase 10). Only the `notify()` helper and its rows land here.
- Timers and time logging (Phase 11).

This is a large (L) phase. If it runs long, stop cleanly after package D, report, and continue in a second run.

## 1. Read first

1. `docs/implementation-plan.md` **§4 Phase 6 (your spec)**, §5, R3, R6 (mentions in comments only).
2. `docs/feature-inventory.md` **A §2.4, §2.6, §2.7, §2.9, §2.11, §2.12, §3.1–3.6, §3.9**, E.5.
3. `docs/architecture.md` **§7.1** (editor mapping), §4.2 (`comments`, `comment_likes`, `activity`, `notifications`, `task_followers`), §5.2–5.3.
4. `docs/security.md` §5 (task and comment rows), **§6.6** (sanitising HTML), **§6.7** (mention notifications), §8.2–8.5, and §7 findings on convert, comments and mentions.
5. The prototype's `TaskDetailView`, `ConvertTaskDialog`, comment components and `RichTextEditor` (paths in the inventory), at `D:\Blinto\tasky\tasky-app` @ `07e43a7`. **Read-only.**

**Reuse; don't rebuild:**
- Task writes: `lib/taskMutations.ts`, `lib/tasks.ts`, `lib/repeat.ts`, `lib/links.ts`, `server/tasks.ts`. Convert-to-subtask/parent already exists as one server operation (`differences.md` #17); the dialog only calls it. Copy the pattern for comment writes into `server/comments.ts`.
- Lazy task fields: the snapshot omits `desc_*`, `block_note_html`, links, `pm_estimate`, `last_done` and the creator (spike S8 note). Load them from one detail read next to `app/api/w/[ws]/tasks` (same policy, 404 for a task the caller can't open).
- `server/policy.ts`, `server/events.ts` routing, `lib/live.ts` (add a comment refetch scope), `lib/store.ts`.
- UI: `ui/RichTextEditor.tsx` (the local `.zt-rte` field that this phase upgrades), `ui/tasks/{TaskMenu,SubtaskMenu,LinkMenu,DatePickerPopover,CreateTaskProjectMenu}.tsx`, `ui/DateTimePickers.tsx`, `ui/SelectMenu.tsx`, `ui/hooks/*`, `ui/shell/UnsavedChangesDialog.tsx` and the existing guard (`differences.md` #8).
- `lib/richText.ts` (`sanitizeRichHtml`, `markdownToHtml`): the server sanitiser for comments and local fields.

## 2. Gate: spike S4 (the editor), run first

Phase 6 needs the local-mode `<Editor>`, which S4 was meant to settle. S4 never ran, and no TipTap package is installed. Run the parts of S4 this phase needs:
- With StarterKit plus our custom nodes (architecture §7.1: `Quote`, `Checklist`/`CheckItem`, `BlockAttrs`, comment-only `Mention`) and only our input rules, does TipTap reproduce the prototype's editor markup, toolbar and slash menu?
- Does every seed comment and description round-trip, HTML → editor → HTML, to `sanitizeRichHtml(original)`?

Pass: add the §13 TipTap packages (exact pins) and build `<Editor>` on them. That editor is also Phase 8's. Fail: the plan's fallback, a ProseMirror node written directly for the failing feature. Re-estimate Phase 8 in the note. Write the result under architecture §16 "Spike results". The Yjs and hostile-update parts of S4 stay for Phase 8.

## 3. Work packages (in order; each ends with its check green)

**A. Editor.** The local-mode `<Editor>` from the S4 result: block shortcuts, toolbar, slash menu, link popup with validation, checklist, Markdown paste, and the `@` mention popup (comments only, R6; pasted chips elsewhere render but notify no one). Replace `ui/RichTextEditor.tsx` usage. *Check:* the seed round-trip test; Vitest for link validation and Markdown paste.

**B. Server: comments, notify, detail read.**
- Comment mutations: write, edit (author only), delete (author, or manager/owner with access), reply, like. The server sets `author_id`, sanitises the HTML, records `activity`, and emits routed events.
- `notify()` stores rows for comments, mentions and assignment. Mentions notify only active users who can open the project (security §6.7).
- The detail read.
- Repeat on completion inside the status transaction.

*Check:* SEC-5, SEC-17 (a crafted `javascript:` link and `<script>` come back inert) and SEC-18 as DB tests. Extend the SEC-1 table with comment rows.

**C. Task detail.** `TaskDetailView` at `/tasks/{id}`: every field, the estimate editor, repeat rules, subtasks, links, block reason, the activity feed, the task, subtask and link menus, and `ConvertTaskDialog` (plus "Convert to subtask" in the row menu). Row, card and Dashboard clicks (and Enter/Space) open it. Copy markup, class strings, copy text, `data-*` and ARIA **verbatim**; write logic fresh.

**D. Comments UI and drafts.** The comment list, composer, replies, likes, edit and delete; the `#comment-{id}` deep link with its flash; text drafts for the task name and other non-collaborative fields wired into the unsaved-changes guard (inventory §2.11). Then update `differences.md`: remove #24, #25, the estimate and editor parts of #26, and the text-draft part of #8; add entries for any security-driven change.

**E. Parity.** `captures.ts` rows (`phase: 6`) × 4 roles × 3 viewports, for:
- `/tasks/{id}` across field states
- every task, subtask, link and comment menu
- the convert dialog
- the toolbar and slash menu in a comment
- the mention popup

Behaviour scripts on both apps:
- edit each field
- add and complete a subtask
- comment, reply, like, edit and delete
- `#comment-` flashes the comment
- the unsaved prompt on Back and on a sidebar click while the task name is dirty
- each rich-text block shortcut, slash filter, link validation, checklist toggle and Markdown paste

Two-browser check (new app only): a comment and a field edit show in the other browser in < 1 s.

## 4. Rules

- Dependencies: only the TipTap packages architecture §13 lists, and only if S4 passes. Use exact pins.
- Conflicts: `security.md` beats other docs. List them in the report; don't edit docs to fit the code (spike notes excepted).
- Branch `phase-6-task-detail`, one commit per package. Don't push or open a PR unless asked.

## 5. Done when

- [ ] S4 (editor part) has a written pass/fail note with pinned versions.
- [ ] SEC-5, SEC-17 and SEC-18 pass. SEC-1 (comment rows) and SEC-4 are still green.
- [ ] The Phase 6 `captures.ts` rows and behaviour scripts are green against the prototype (pixel compares in CI), and the two-browser check is green.
- [ ] Selector parity is still green.
- [ ] `pnpm typecheck`, `lint`, `test`, `build` and `test:e2e` are green locally.

## 6. Report (your last message)

1. The S4 result and any fallback.
2. What you built, per package, with file paths.
3. The commands you ran for each done item, with their real output. Don't claim a check you didn't run.
4. `differences.md` entries added or removed, security fixes, and doc conflicts.
5. What you skipped or left for a second run, and why.
