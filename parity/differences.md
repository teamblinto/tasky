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
| 1 | The demo AccountSwitcher at the bottom of the sidebar is replaced by a profile control: the WorkspaceSwitcher's styles, the person's name and role, and a menu with their email and "Sign out". It keeps the demo switcher's footprint. | `shell` captures, masked: `.demo-account-switcher, [data-profile-control]` (reason `profile-control`) | Owner decision O16 (default taken, needs design sign-off); architecture.md §3.7, §3.8 item 4 | 2 |
| 2 | No demo controls: the floating "Demo" button and the drawer's "Demo controls" item are gone. Prototype captures hide them with `PROTOTYPE_ONLY_CSS` (tests/e2e/parity/harness.ts). | every capture; `mobile-drawer-open` | architecture.md §3.7 (demo code dropped); security.md §10 (no demo code), SEC-27 | 2 |
| 3 | Avatar images: the prototype shows the seed's `/avatars/demo-*.svg`, the new app the Google profile photo URL. | `shell` (`.zt-pav > span:first-child`), `create-workspace` (`section[aria-label="Signed-in account"] img`), masked (reason `avatar-url`) | implementation-plan §5.2 (avatar masks); architecture.md §3.7 (demo avatars only in fixtures) | 2 |
| 4 | Pages that later phases build (Dashboard, Inbox, My Tasks, Managed by Me, Notes, Timesheet, Workload, Sprints, Team, Settings) show a placeholder line in the content area. The `shell` rows compare the sidebar and header regions only, not the content area. | `shell` rows (`regions`); behaviour script "G then a letter" asserts URL and tab title only | implementation-plan §4 Phase 2 (stub pages until each phase lands). Temporary: each phase's rows cover its page | 2 |
| 5 | Sign-in is real Google OAuth through Better Auth. The prototype's mock steps ("Verifying access…", "Loading your workspace…" after the button) are not shown; the button reads "Opening Google…" while it redirects. New sign-in error copy on `/login` ("Google sign-in was cancelled…", "Sign-in didn't work…", "Couldn't reach Google…"). | `/login` after clicking (not captured) | architecture.md §3.8 item 5 (new copy, needs sign-off); security.md §4.1 | 2 |
| 6 | Header search shows no results dropdown yet (typing works, Escape and Mod+K behave as in the prototype). | behaviour: Escape order | implementation-plan §4 Phase 14 (search). Temporary | 2 |
| 7 | `c` (Create task), "+ New space" and `n` (new note) do not open their dialogs yet; `n` opens the Notes page placeholder. | keyboard layer | Phases 3, 5 and 8 build those dialogs. Temporary | 2 |
| 8 | The unsaved-changes prompt is driven by changes the server hasn't confirmed (pending or refused mutations), not by text drafts (there are none yet). Same dialog, copy and Back/Forward veto. | `ui/shell/WorkspaceApp.tsx` | architecture.md §3.4 (store) and §3.6; drafts arrive with Phase 6. Temporary scope | 2 |
| 9 | The sortable keyboard script runs on the prototype's sidebar projects but on a test-only primitives page in the new app (same row markup and handle). | behaviour: "sortable" | The sidebar tree is Phase 3, which moves the script to the real sidebar. Temporary | 2 |
