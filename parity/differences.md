# Intentional differences from the prototype

The parity harness compares the new app with the prototype at `07e43a7`
(implementation-plan §5). Anything that differs and isn't listed here is a bug.

## Rules (implementation-plan §5.6)

- Each entry points to its reason:
  - a security fix in [security.md §7](../docs/security.md#7-findings),
  - collaboration ([feature-inventory Part D](../docs/feature-inventory.md#part-d--real-time-collaboration-new-the-prototype-has-none)),
  - or an owner decision (O1–O16, D1–D11, or the consolidated product decisions).
- Each entry names the captures, behaviour scripts or selector fields it affects.
- A screenshot mask for an entry goes in `parity/masks.ts` with the same reason.
- The owner signs off the list before launch (Phase 17).

## Entries

| # | What differs | Where (captures / scripts / selectors) | Reason (pointer) | Phase |
|---|---|---|---|---|
| 1 | The demo AccountSwitcher at the bottom of the sidebar is replaced by a profile control: the WorkspaceSwitcher's styles, the person's name and role, and a menu with their email and "Sign out". It keeps the demo switcher's footprint. | `shell` captures and the Phase 3 `sidebar`, `space-page`, `project-page` and `space-menu` captures, masked: `.demo-account-switcher, [data-profile-control]` (reason `profile-control`) | Owner decision O16 (default taken, needs design sign-off); architecture.md §3.7, §3.8 item 4 | 2 |
| 2 | No demo controls: the floating "Demo" button and the drawer's "Demo controls" item are gone. Prototype captures hide them with `PROTOTYPE_ONLY_CSS` (tests/e2e/parity/harness.ts). | every capture; `mobile-drawer-open` | architecture.md §3.7 (demo code dropped); security.md §10 (no demo code), SEC-27 | 2 |
| 3 | Avatar images: the prototype shows the seed's `/avatars/demo-*.svg`, the new app the Google profile photo URL. | `shell` (`.zt-pav > span:first-child`), `create-workspace` (`section[aria-label="Signed-in account"] img`), the Phase 3 `sidebar`, `space-page`, `project-page` and `space-menu` captures (as `shell`) and `share-dialog` (each person's picture), masked (reason `avatar-url`) | implementation-plan §5.2 (avatar masks); architecture.md §3.7 (demo avatars only in fixtures) | 2 |
| 4 | Pages that later phases build (Dashboard, Inbox, My Tasks, Managed by Me, Notes, Timesheet, Workload, Sprints, Team, Settings) show a placeholder line in the content area. The `shell` rows compare the sidebar and header regions only, not the content area. | `shell` rows (`regions`); behaviour script "G then a letter" asserts URL and tab title only | implementation-plan §4 Phase 2 (stub pages until each phase lands). Temporary: each phase's rows cover its page | 2 |
| 5 | Sign-in is real Google OAuth through Better Auth. The prototype's mock steps ("Verifying access…", "Loading your workspace…" after the button) are not shown; the button reads "Opening Google…" while it redirects. New sign-in error copy on `/login` ("Google sign-in was cancelled…", "Sign-in didn't work…", "Couldn't reach Google…"). | `/login` after clicking (not captured) | architecture.md §3.8 item 5 (new copy, needs sign-off); security.md §4.1 | 2 |
| 6 | Header search shows no results dropdown yet (typing works, Escape and Mod+K behave as in the prototype). | behaviour: Escape order | implementation-plan §4 Phase 14 (search). Temporary | 2 |
| 7 | `c` (Create task) and `n` (new note) do not open their dialogs yet; `n` opens the Notes page placeholder. | keyboard layer | Phases 5 and 8 build those dialogs. Temporary | 2 |
| 8 | The unsaved-changes prompt is driven by changes the server hasn't confirmed (pending or refused mutations), not by text drafts (there are none yet). Same dialog, copy and Back/Forward veto. | `ui/shell/WorkspaceApp.tsx` | architecture.md §3.4 (store) and §3.6; drafts arrive with Phase 6. Temporary scope | 2 |
| 10 | The project page shows the view switch (Notes, List, Board) and a placeholder line where the task list, board and project notes go. The `project-page` rows compare the sidebar and header regions only. | `project-page` rows (`regions`) | implementation-plan §4 Phase 3 ("project tabs render a placeholder only where later phases fill them"); Phases 5 and 8. Temporary | 3 |
| 11 | SpaceMenu's "Edit task statuses" item shows (same menu) but opens nothing: the status editor is Phase 5. | `space-menu` captures (item present); no script | implementation-plan §4 Phase 5 (`StatusEditorDialog`). Temporary | 3 |
| 12 | Renaming a space or folder to a name another space (or a folder in the same space) already has is ignored, as a taken project name already is. The prototype allowed duplicate space and folder names on rename (feature-inventory §1.12 #3). | inline rename; `tests/db/places.test.ts` (409 `name_taken`) | architecture.md §4.2: `unique(workspace_id, name)` on spaces, `unique(space_id, name)` on folders (P:441-442). Needs owner sign-off | 3 |
| 13 | A manager taken off a project can't delete or move the folder or space it is in, nor reorder next to it (they still manage everything else). In the prototype a trimmed view's change was checked only for hidden places it named (TM:842-855). | `tests/unit/place-policy.test.ts`, `tests/db/places.test.ts` | security.md §5 ("Spaces/folders … ✓ (not where taken off)", "Project: create, rename, move, delete — Mg proj") and §8.1 (writes check old and new state). Security fix | 3 |
| 14 | Sidebar layout state (collapsed spaces and folders, the Folders and Projects sections, each project's last tab, list vs board) lasts for the session; the prototype saves it per person. | none (captures load fresh) | Personal preference saving arrives with Settings → Preferences (implementation-plan §4 Phase 9). Temporary | 3 |
| 15 | A project note link (`/projects/{id}/notes/{noteId}`) opens the project's Notes tab without the note. | URL sync | Project notes are Phase 8. Temporary | 3 |
| 16 | Escape in an inline rename box (space, folder or project) discards the typed name. In the prototype the box's blur, fired as it unmounts, still saves it, so Escape keeps the new name. | inline rename; behaviour script "create a space, a project in it, then rename the project" stops before Escape | feature-inventory §1.2.2 ("Escape cancels (`spRen:null`)"): the documented intent. Needs owner sign-off | 3 |
