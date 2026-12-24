# Tasky — Feature & Interaction Inventory (rebuild spec)

Status: inventory of the reference prototype at commit `07e43a7`. Revised 2026-11-30 for the from-scratch rebuild; about 130 code references re-checked in that pass (see Part E intro).
Companion docs: [architecture.md](architecture.md) (how the rebuild is built) · [security.md](security.md) (prototype behaviours we change on purpose).

## How to use this document

- **The prototype is the reference implementation, not our codebase.** The rebuild is a new codebase. We port the prototype's stylesheet and design values (colours, spacing, fonts, SVG markup). We write components, state and logic fresh, and read the prototype's code only to learn what it does.
- **Every item is a parity requirement.** Unless an item says otherwise, the rebuild must look and behave exactly like this: same labels, same order, same limits, same edge cases. Don't redesign, simplify or add features. Where the prototype is ambiguous, the item says so and the question is in [Open product decisions](#open-product-decisions-consolidated).
- **Code refs show where to read the reference behaviour.** Each entry cites `path:line`. Shorthand: `TMB` / `Base` = `src/model/TaskyModelBase.js`, `TM` / `Model` = `src/model/TaskyModel.js`, `perm` = `src/model/permissions.js`; other paths are relative to `src/` unless they start with `src/`. `TMB` is de-minified, so its lines can drift by a few; search for the quoted symbol if a line doesn't match.
- **Prototype internals are pointers, not design.** Names like `setState`, `renderVals`, view-model keys (`v.ct`, `e.dt`), `DemoStore`, `enforceAccess` or `accountStates` tell you where a rule lives in the prototype. They are not structures to copy. How the rebuild enforces a rule (server checks, storage, live updates, jobs) is in architecture.md. "The model guard reverts X" in this document means "the prototype refuses X"; the rebuild must refuse it too, on the server.
- **What isn't parity:**
  - **Demo-only**: prototype scaffolding the rebuild replaces (mock sign-in, account switcher, Demo button, sample data, localStorage persistence and its "storage full" messages).
  - **New, needs design sign-off**: UI the prototype doesn't have. Only real-time collaboration adds any (Part D). Nothing else in the rebuild is new UI.
  - Behaviour that [security.md](security.md) marks as a security fix.
  - Items marked **unreachable**, **dead code** or **no effect** exist in code but can't be reached or do nothing in the UI. They're listed so nobody "restores" or "fixes" them by accident.
- **Single-user timing in the prototype is not a requirement.** The prototype keeps all data in one browser blob. It sees other people's changes only when the workspace loads, or through another tab of the same browser. The rebuild shows everyone's changes live, and notes and task descriptions become collaborative documents (Part D). Wherever an item says "on next open", "after reload" or "in another tab", that is the prototype's limit, not a rule to copy.
- **Reading order for a rebuild:** this header, then Part D (what collaboration changes), then Part E (details a rebuild most easily gets wrong), then the area you are building.
- Parts A and B were inventoried independently and cross-reference each other where they overlap (e.g. the role matrix in B1.3 is restated as an enforcement matrix in security.md).

## Feature map (top-level checklist)

| # | Area | Main screens / components | Inventory section |
|---|---|---|---|
| 1 | Sign-in, onboarding, workspaces | LoginPage, RootRedirect, CreateWorkspacePage, AccessMessage, WorkspaceSwitcher | B1.1 |
| 2 | URLs & routing | `src/lib/routes.js`, `app/[workspace]/[[...path]]` | B1.2 |
| 3 | Roles & permissions (Owner / Manager / Member / Guest) | `src/model/permissions.js` | B1.3 (matrix B1.3.4) |
| 4 | Hierarchy: spaces, folders, projects, favourites, sidebar | Sidebar, SpaceMenu, SpaceDialog, SpaceView | A §1.1–1.7 |
| 5 | Sharing (space / folder / project, guests, "taken off") | ProjectShareDialog | A §1.8 |
| 6 | Global search | SearchDialog, Topbar | A §1.9 |
| 7 | Trash & undo | TrashSection, TrashDeleteDialog, UndoToast | A §1.10–1.11, B3 §12 |
| 8 | Tasks: create, detail fields, dates & repeat, subtasks, menus, links, attachments, statuses, drafts, history | CreateTaskDialog, TaskDetailView, DatePickerPopover, TaskMenu, SubtaskMenu, ConvertTaskDialog, StatusEditorDialog | A §2 |
| 9 | Comments, replies, likes, mentions, rich text | TaskDetailView activity, CommentMenu, CommentReply, RichTextEditor | A §3.1–3.9 |
| 10 | Notifications & Inbox | InboxView, Settings → Notifications | A §3.10–3.13 |
| 11 | Notes: personal, shared, project notes | NotesView, NoteEditorDialog, SharedNoteDialog, NoteMoreMenu, NoteProjectMenu, project Notes tab | A §3.14–3.16 |
| 12 | Task lists: My Tasks, Managed by me, project list/board, filters, grouping | MyTasksView, FilterPanel, ViewSwitch | A §4.1–4.10 |
| 13 | Dashboard (priority list, widgets) | Dashboard | A §4.11 |
| 14 | Time tracking: timer, Log time, entries, breaks, estimates, billable | TimerControls, LogTimeDialog, TimeEntryEditor, EstimateEditor | B1.4 |
| 15 | Manager time | EstimateEditor, LogTimeDialog | B1.4.9 |
| 16 | Sprints: planning, team load, overview, out of sprint, outcome, rules, HRMS days off | AllSprintsView, SprintsView, SprintTaskTable | B1.5 |
| 17 | Timesheet | TimesheetView, TimesheetTaskPicker, WorkWeekPopover | B2 §1 |
| 18 | Workload | WorkloadView | B2 §2 |
| 19 | Team page & Time report | TeamView, TimeReport | B2 §3–4 |
| 20 | People admin: members, roles, departments, teams | Settings → Team, DepartmentMenu, TeamMenu | B2 §5, B3 §8, §11 |
| 21 | Settings (every tab, save bar, unsaved guard) | SettingsView + shared/*Section | B3 |
| 22 | Imports / exports, Tasky API tokens | ImportsSection, ApiTokensSection | B3 §13–14 |
| 23 | App shell, UI primitives, keyboard shortcuts, responsive, a11y | AppShell, Topbar, hooks, global listeners | Part C |
| 24 | **Real-time collaboration** (notes, task descriptions; live updates everywhere) — **new** | NoteEditorDialog, SharedNoteDialog, TaskDetailView description, UnsavedChangesDialog | Part D |
| 25 | Parity-critical details (shortcuts, dates, sorts, empty states, truncation, timings, breakpoints, focus, URLs) | — | Part E |

## Open product decisions (consolidated)

These come from Parts A–D (details and evidence in their Uncertainties sections) and from security.md. Until the owner decides otherwise, **the default is to reproduce the prototype's behaviour as-is**, except where security.md marks it as a security fix.

**Behaviour gaps that look unfinished (default: keep as-is, don't build)**
1. Following a task: data and rules exist, but there is no UI and followers get no notifications.
2. "Likes on my comments" and "Due date reminders" notification toggles do nothing (no like notifications; due reminders only fire when a date is changed). The `digest` preference has no UI.
3. Recent searches are saved but never shown. The Sort menu is never shown (sort is fixed to due date, then priority).
4. Imports (ClickUp, spreadsheet) stop at an "available in the full version" message. Should the rebuild build them? (Default: no.)
5. No calendar view, no bulk actions, no task likes, no checklist (beyond rich-text checklists), no ownership transfer, no workspace deletion.
6. Unreachable components: `InviteMemberDialog`, `TeamMemberMenu`, the global statuses menu (`gsm`), several VM-only task actions.
7. Personal-note search and project filter chips are computed but not rendered (A §3.14).

**Behaviour that may be a bug (needs a yes/no)**
8. A stopped timer under 1 minute logs 1 minute (the "drop it" branch is dead code).
9. Deleting a project or space sends its tasks to Trash, but they can't be restored from there and there is no Undo.
10. A project rename that duplicates another name (exact, case-sensitive match only; create is case-insensitive, so "Website" → "website" is allowed, TMB:10775) is silently dropped. Spaces, folders, departments and teams allow duplicate names.
11. Sprint names are `Sprint {n+1}` by list length, so names repeat after a deletion. Sprint goal is stored but has no input.
12. Estimates use two bases: labels and Workload include the break share, sprint load does not, and `pmEstimate` never does. Team Workload ignores `pmEstimate` while personal Workload counts it.
13. Unassigned tasks and logs without `who` are attributed to the viewer in Timesheet, Workload, Team and Time report.
14. Deleting a time entry and deleting a task (with all its subtasks) ask for no confirmation (only the 6-second Undo for tasks).
15. Comment links use the comment's index, so they point at the wrong comment after an earlier one is deleted (A §3.17).
16. Typed "@Firstname" in a comment notifies any active person with that name, even without project access (A §3.17).

**Permission questions (also in security.md)**
17. May a manager change or remove another manager, or themselves? (Prototype: yes.)
18. May guests create or delete tasks, and remove attachments, in shared projects? (Prototype: yes, same as members.) Related: "Convert to parent task" has no permission gate at all (A §2.7).
19. Sprint overview is owner-only, while managers manage sprints. Intended?
20. Who may see HRMS days off and other people's time entries?

**External dependencies to confirm**
21. Which HRMS provides days off, and how are HRMS employees matched to Tasky users? Are public holidays needed?
22. Is email delivery needed (invites, notifications)? The prototype has none: invites only add an email to the team list.
23. Is more than one workspace needed? (The code supports many; the office needs one.)

**Loading and failure UI (the prototype never needed it)**
24. The prototype has no loading skeletons or per-request spinners, because its data is local (Part C §5). A networked app needs some. Default: reuse the existing LoadingScreen and the "Loading page…" text; anything beyond that is **new, needs design sign-off**.
25. Save failures: the prototype's SyncNotice ("Changes couldn’t be saved" + Retry saving / Discard changes) is worded for browser storage. Default: keep the card and buttons, show it for network/server failures.

**Real-time collaboration (Part D; all new)**
26. **Save model for notes and descriptions.** The prototype saves a draft on blur or 30 s after the last keystroke, and the unsaved-changes prompt guards it (D.2). Collaborative documents are always saved. Default (matches architecture.md §7.7): the note body and task description are always saved; the note title keeps its draft (decision 28). The unsaved-changes prompt appears only for a dirty title draft or while body edits haven't reached the server yet (offline/reconnecting). "Discard" can't revert typed text. Confirm.
27. **What replaces "Someone changed this field while you were editing…"** for notes and descriptions? Default: nothing; edits merge. Keep the message for task name, block reason and other non-collaborative fields.
28. **Note title**: part of the collaborative document (live, merges) or a plain field (last write wins, keeps draft semantics)? Default: plain field with the prototype's draft semantics and conflict message (architecture.md §7.3). Concurrent title edits are rare, and lists and search read it as a column.
29. **Block reason** (`blockNote`, rich text on a task) and **comments**: stay non-collaborative? Default: yes; only notes and task descriptions are collaborative documents.
30. **Note composer** ("Take a note…"): the prototype creates the note only when the composer closes with content. Default: keep it private until then; it becomes collaborative once it exists.
31. **Shared personal notes**: the prototype shows them View Only to everyone but the owner. Default: keep read-only, but show the owner's edits live.
32. **Note or task deleted while someone has it open**: the prototype keeps the draft and shows "This note/task is no longer available to edit." on save. Default: make the open editor read-only and show that same sentence in the editor's existing error line (`role="alert"`, NoteEditorDialog.jsx:63-67; TaskDetailView.jsx:347-349).
33. **"Edited {time}" and the Undo toast**: whose edit counts as "Edited", and does Ctrl/⌘+Z undo only your own typing? Default: last edit by anyone; undo only your own changes.
34. **Remote cursors and connection state**: coloured carets with name labels (member avatar colours) and a reconnecting message are new UI. Default: no avatar stack or "who's here" list; the named carets show who is editing (architecture.md §7.5). Needs design sign-off (D.4).
35. **Do note/description edits record activity or notifications?** The prototype records neither (A §2.12). Default: no.

---

## Part A — Work items and collaboration


Source: the reference prototype at D:\Blinto\tasky\tasky-app (Next.js 16 / React 19; data in one localStorage blob).
Citation shorthand: `TMB` = src/model/TaskyModelBase.js, `TM` = src/model/TaskyModel.js, `perm` = src/model/permissions.js; other paths are relative to src/.
Each section ends with its own Uncertainties list. A combined list of the most important cross-cutting gaps is at the end.

Contents
1. Workspace hierarchy (spaces, folders, projects, tabs, favourites, sidebar, sharing), Search, Trash, Undo
2. Tasks (create, detail fields, menus, convert, links, statuses, drafts, history, attachments)
3. Comments and rich text, Inbox and notifications, Notes
4. List views (My Tasks, Managed by me, project list/board, filters) and Dashboard

### 1. Workspace hierarchy, Search, Trash, Undo

Abbreviations: `TMB` = `src/model/TaskyModelBase.js`, `TM` = `src/model/TaskyModel.js`, `perm` = `src/model/permissions.js`. "Owner/Manager" = `isManagerRole`; "limited" = member or guest (`isLimitedRole`, perm:70). In TMB's renderVals: `ce` = role, `fe` = limited (member/guest), `de` = owner or manager (TMB:316-320), `D` = the spaces visible to the person (TMB:301), `P` = every project name visible (TMB:310).

---

#### 1.1 Data model of the hierarchy

| Entity | Shape / fields | Source |
|---|---|---|
| Space | `{ id, name, projects: [project], folders?: [folder], statuses?, shareIds?, shareRemovedIds?, memberIds (derived), projectOrder? }` | folders.js:4-14, perm:44-58, links.js:65-83 |
| Folder | `{ id, name, statuses?, shareIds?, shareRemovedIds? }`, in `space.folders` (ordered) | folders.js:6 |
| Project | `{ id, name, folderId?, statuses?, memberIds?, removedIds? }` — always kept flat in `space.projects`; `folderId` places it in a folder. An unknown `folderId` = directly in the space | folders.js:8-10, perm:93-106 |
| Task → project link | `task.project` (project **name**) + `task.projectId` (synced by setState, TM:1325-1330) | TM:1320-1330 |
| Status inheritance | `project.statuses → folder.statuses → space.statuses → globalSt → DEFAULT_STATUSES` (`effectiveStatuses`) | folders.js:32-33 |
| Space `memberIds` | Derived aggregate of its projects' `memberIds` (guests), recomputed by `withMemberIds` / `setProjectMembers` | folders.js:36-39, perm:281-299 |
| UI state | `closed: {spaceId|folderId: bool}` (collapsed tree nodes), `wsSecOpen` (Spaces section), `favSecOpen`, `fdSecClosed`, `pjSecClosed`, `collapsed` (sidebar to icons), `spRen` (inline rename), `spx` (create dialog), `menu.type="spmenu"`, `projectShare`, `spaceId`, `projName`, `projTab` | defaults.js:1-30, TMB:10559-10573 |
| Uniqueness | Project names unique **workspace-wide** (case-insensitive on create); space names unique workspace-wide; folder names unique **within their space** | TMB:11525-11535 |
| IDs | `createId()` (src/lib/ids.js); URLs use ids (`/spaces/{id}`, `/projects/{id}`) | README, routes.js:243-252 |

Note: projects are matched by **name** in most of the model (tasks, favourites `pj:<name>`, filters `proj[name]`, search key `p:<name>`), by **id** in project notes, sprints, URLs, sharing.

---

#### 1.2 Sidebar

Component: `src/components/Sidebar.jsx` (Sidebar at :307). Model values from TMB renderVals (:12679-12790) plus TM overrides.

##### 1.2.1 Structure (top → bottom)
1. **Brand row** (:385-420): `WorkspaceSwitcher`; desktop collapse/expand toggle (label "Collapse sidebar"/"Expand sidebar", TMB:12717; toggles `collapsed`, TMB:12740); phones: "Close navigation" drawer button.
2. **Main nav** (`<nav aria-label="Main">`, :423-719), in this order:
   - Dashboard (always shown) — `goDash`.
   - Inbox (always shown) with unread count badge `inboxCount` when `hasInboxCount` (:455-490).
   - My Tasks (`nv.mytasks`, hideable key `mytasks`).
   - Managed by Me (`nv.managing`, key `managing`).
   - Notes — **phones only** entry (`zt-notes-entry`, :559-589); on desktop/tablet Notes opens from the header button. Not hideable.
   - Timesheet (`timesheet`), Workload (`workload`), Sprints (`sprints`) — hideable.
   - Team — only when `showTeamNav` (= not member/guest, TMB:12773); hideable (`team`); uses `tnav.goTeam`.
   - Collapsed sidebar: every nav item shows a tooltip with the page name (`navTip`, TMB:12774-12791); expanded: no tooltip.
   - Active item: `bg #F1F3F5`-style highlight, `aria-current`.
3. **Scrolling section area** (:722, `inert` while collapsed):
   - **Favorites** section (hideable `favorites`, :726-820) — see 1.5.
   - **Spaces** section (:821-1040) — see 1.2.2. Hidden for limited roles when they have only stand-alone folders/projects (`showWsSec = !limited || sideSpaces.length || (!sideFolders.length && !sideProjects.length)`, TMB:12685).
   - **Folders** section (limited roles only, folders shared without their space, :1044-1059), collapsible (`fdSecClosed`).
   - **Projects** section (limited roles only, projects shared on their own, :1061-1080), collapsible (`pjSecClosed`).
4. **Demo controls** (phones only, when `demo`) (:1083-1106) — demo-only.
5. `AccountSwitcher` (demo-only account switching).

Mobile drawer (:313-345): focus trap (Tab cycles), Escape closes (unless a popover/modal is open), restores focus on close; clicking any navigating element closes it, but not chevrons, ⋯/+ buttons, drag handles or rename inputs (:357-369).

##### 1.2.2 Spaces tree
Built in TMB:10925-11045 (`rz`).
- **Space row**: chevron + name button toggles expand/collapse (`closed[spaceId]`) — clicking a space **does not navigate** to SpaceView (TMB:10956-10962). Owner/manager-only buttons: ⋯ "Space options" (`openMenu`, shown only if `canNewSpace`, Sidebar.jsx:954-968) and "+" "New project or folder" (opens add menu, `canNewProject`, :969-995). Members/guests see no ⋯ on spaces ("so others get no empty ⋯ menu", :951-953).
- Expanded space content: folders first (each a `FolderBlock`), then projects directly in the space, in a `SortableList` (:1013-1035). Empty space (no projects and no folders) → "No projects yet" (:1025-1031).
- **Folder row** (`FolderBlock`, Sidebar.jsx:121-266; model TMB:10966-11003): folder icon, chevron toggles `closed[folderId]`; ⋯ "Folder options" **shown to everyone** (members get only "Add to favorites"); "+" "New project" (owner/manager, `canNewProject`) opens the Create project dialog preset to that folder (`newProjectIn(space, folder)`, TMB:10854-10870). Empty folder → "No projects yet" (:258-262). DOM id `zt-folder-{id}` (used by favourites scroll-to).
- **Project row** (`ProjectRow`, Sidebar.jsx:29-118; model `pjRow` TMB:10887-10912): drag handle (owner/manager only, `canReorder = de`, hidden while renaming), name button → opens project page (`page:"project", projName`, closes task detail and menus); ⋯ "Project options" (shown to everyone; opacity only while open/hovered). Active project highlighted.
- **Reorder projects**: drag handle or keyboard ArrowUp/ArrowDown (`aria-keyshortcuts`). `reorderIn(space)` → `reorderSpaceProjects(spaces, spaceId, fromKey, toKey)` (links.js:65-83) splices within `space.projects` and writes `space.projectOrder`. Each folder and the space's top level are separate `SortableList`s, so dragging only reorders within one container; moving between folders/spaces uses "Move to…" (1.3.4). Spaces and folders themselves cannot be reordered (no handle). Only owners/managers (`de`), guarded in `reorderIn` (TMB:10914-10923). Drag start closes menus (`onStart={e.closeMenus}`).
- **Inline rename** (`xN`, TMB:10790-10816; save `iz`, TMB:10749-10789): input `data-ren` autofocus+select (`tz`, TMB:10590-10600); Enter blurs (saves on blur), Escape cancels (`spRen:null`). Rules:
  - Empty trimmed value → no change.
  - Space / folder rename: **no duplicate check**.
  - Project rename: ignored if unchanged or the new name already exists (`P.indexOf(u) < 0`), silently (no error).
  - Project rename cascades (`az`, TMB:10685-10747; `renamedPersonal`, TMB:10651-10684): every task's `project`, current `projName`, the person's own and **every other account's** (`accountStates`) personal notes' project, favourites `pj:<old>`→`pj:<new>`, filter keys in `filters/mtFilters/mgFilters/pjFilters.proj`, `noteProj`, `trPrefs.project`; trashed tasks/notes keep the new project name so they restore into it.
- **Limited-role grouping** (TMB:11046-11071): for members/guests (`fe`): a space whose own Share list grants them access (guest in `space.shareIds`; member not in `space.shareRemovedIds`) stays under **Spaces**; otherwise each folder shared with them goes under **Folders**, the rest of its projects and the space's loose projects go under **Projects**. Owner/manager: Spaces tree only.
- Guest empty state: "No projects shared with you yet." in Spaces when guest has zero projects (`noSharedProjects`, TM:2783; Sidebar.jsx:880-884). Dashboard also gets `guestNothing` (AppRoot.jsx:76-80).
- "+" **New space** button in the Spaces header — owner/manager only (`canNewSpace = !fe`, TMB:12705; Sidebar.jsx:848-866; `newSpace` = `lz`, TMB:11503-11511).

##### 1.2.3 Hide / show nav items (Settings → Preferences → Sidebar)
- Component: `src/components/shared/SidebarItemsSection.jsx` (rows :4-12, render :19-58). Switches for: My Tasks (`mytasks`), Managed by Me (`managing`), Timesheet, Workload, Sprints, Team (only if `showTeamNav`), Favorites. Info tip: "Choose which pages and sections show in your sidebar. Dashboard and Inbox always show."
- Stored as personal setting `navHidden` (perm:4-35, `SETTINGS_SECTIONS.prefs`), applied only after the Preferences page's **Save changes** (settings drafts). Read in AppRoot.jsx:72-74 (`profile.navHidden || state.navHidden`); Sidebar applies via the `hidden` attribute (Sidebar.jsx:309).
- Hiding a page does not block access by URL (only the sidebar item is hidden).
- No reorder of nav items exists (only hide/show) — the "reorder" in scope refers to project drag-reorder (1.2.2).

##### 1.2.4 Section collapse state
`favSecOpen` (default false; mock true), `wsSecOpen` (default true), `fdSecClosed`, `pjSecClosed`, `closed[id]`. All personal (`favSecOpen` in synced preference keys perm:497). Creating a space/folder/project or adding a favourite force-opens the relevant section/tree node.

---

#### 1.3 Space / folder / project ⋯ menu (SpaceMenu)

Component: `src/components/views/SpaceMenu.jsx` (render :48-359). Model: `bN` TMB:11152-11420, opened by `yN(kind, spaceId, projectName|folderId, isAdd)` TMB:10818-10852 (clicking the same trigger again closes it). TM overrides: Share (TM:1905-1921), delete note text with project notes (TM:1923-1941). Positioned by `usePopoverPosition`, keyboard via `useMenuKeys`.

##### 1.3.1 Items (main view, in render order; label verbatim)
| Item | Space | Folder | Project | Visible to |
|---|---|---|---|---|
| Share | yes | yes | yes | owner/manager (`canShare = !isLimitedRole && !add`, TM:1905) |
| Rename | yes | yes | yes | owner/manager (`canEdit = !fe`) → starts inline rename (TMB:11243-11255) |
| Copy link / "Link copied" | yes | **no** (folders have no page, `canCopy:!isFd`) | yes | everyone |
| Add to favorites / Remove from favorites | **no** | yes | yes | everyone (`canFav` only pj/fd, TMB:11154) |
| Edit task statuses | yes | yes | yes | owner/manager → opens StatusEditorDialog (`sed`) with own list or inherited list (`custom` flag) (TMB:11299-11318) |
| New project | yes | yes | no | owner/manager (`canNewProject = !fe && (space||folder)`) |
| New folder | yes | no | no | owner/manager (`canNewFolder = !fe && space`) |
| Move to… | no | yes | yes | owner/manager (`canMove = de && !space`) |
| Delete space / Delete folder / Delete project (separator above, danger) | yes | yes | yes | owner/manager (`canDel = !fe`) |

Net effect for members/guests: project menu = Copy link, Add to favorites; folder menu = Add to favorites; no space menu.

**"+" add menu** (space row "+"; `menu.add`): New project, New folder (owner/manager).

##### 1.3.2 Copy link
`buildWorkspaceLink(location.href, "space"|"project", id)` → clipboard (errors swallowed); label turns "Link copied" (green `#067647`) and the menu auto-closes after 900 ms (TMB:11256-11283). Project link uses project id (falls back to name).

##### 1.3.3 Delete (confirm in the same popover)
- `askDel` switches the popover to a confirm view: title "Delete {name}?", note `delNote`, buttons Cancel / Delete (SpaceMenu.jsx:326-353).
- delNote texts (TMB:11220-11239, TM:1923-1941):
  - Folder: "Its project / Its N projects will move to {space}. No projects or tasks are deleted." or "This folder has no projects."
  - Space: "N project(s) and M task(s) will be deleted too." or "This space has no projects."
  - Project: "N task(s) in this project will be deleted too." or "This project has no tasks."
  - If the project(s) have project notes (TM override): "[N projects, ][M tasks and ]K notes[ in this project] will be deleted too."
- Behaviour (`del`, TMB:11340-11419):
  - **Folder**: `deleteFolder` (folders.js:177-205) — projects move up to the space; each keeps the folder's share lists copied onto its own (`keepInheritedAccess`); tasks whose status isn't in the new effective list go to `todo` (`remapProjectStatuses`, folders.js:67-88); `fd:<id>` dropped from everyone's favourites (`dropFavs`, TMB:10626-10649).
  - **Space**: removes space, all its projects and all their tasks; favourites `sp:`, `pj:<each>`, `fd:<each folder>` removed from every account.
  - **Project**: removes the project and its tasks; `pj:<name>` dropped from all favourites.
  - If on the deleted project page → Dashboard; open task detail closes if its task is gone.
  - Removed tasks become Trash entries (TM:1287-1305) and project notes go to Trash as `projnote` (TM:1169-1182), but their project no longer exists, so they are **orphaned**: "Restore" disabled with tip "Its project was deleted"; no Undo toast is shown (TM:1488-1505 only toasts entries whose project still exists).
  - No confirmation dialog beyond the in-popover confirm; no undo.

##### 1.3.4 Move to…
- Opens an in-menu searchable picker (`ProjectSearchList`, placeholder "Search spaces" for folders / "Search spaces and folders" for projects, empty "Nothing found"), title "Move folder to" / "Move project to" (TMB:11173-11218).
- Project: groups per space; rows "No folder" + each folder (folder icon). Folder: one flat list of spaces. Current place is checked (`menuitemradio`); picking it just closes.
- `moveProject(state, name, spaceId, folderId)` (folders.js:105-135): validates target exists; copies inherited share lists from the folder/space it leaves (`keepInheritedAccess`, folders.js:48-60) so access is unchanged; sets/clears `folderId`; recomputes `memberIds`; remaps invalid statuses to `todo`; opens target space/folder in sidebar.
- `moveFolder(state, fromId, folderId, spaceId)` (folders.js:138-174): rejects same space; folder keeps the old space's share lists; all its projects move; statuses remapped.
- Guarded: `if (fe) return` (TMB:11135).

---

#### 1.4 Create space / folder / project dialog (SpaceDialog)

Component `src/components/views/SpaceDialog.jsx` (:3-191). Model `jN`/`vN` TMB:11499-11730. State `spx = { mode: "space"|"folder"|"project", sid?, fid?, name, site?, spOpen?, tried? }`.

Entry points:
- Spaces header "+" (New space) → `mode:"space"` (TMB:11503).
- Space "+" menu / ⋯ → New project / New folder; folder "+" → New project in folder (TMB:10854-10886).
- Create task → project picker when the workspace has no projects: "Create a project" / "Create a space" (owner/manager only, `ct.canCreateProject`) (TM:1790-1802).

Fields:
- **Space** picker (project & folder modes, `isProject: yo || isFx`): button with space initial + "Space / Folder" name, dropdown listbox of spaces; for **projects** also each space's folders indented with folder icon (TMB:11674-11706). Default: requested space, else first space.
- **Name** input (autofocus): labels "Space name" / "Folder name" / "Project name"; placeholders "e.g. Client Work" / "e.g. Client sites" / "e.g. Brightline Store".
- `site` field exists in state (`setSite`) but **not rendered** (leftover).

Validation (TMB:11525-11535, 11648-11665):
- Empty → after a submit attempt, "Add a space name" / "Add a folder name" / "Add a project name".
- Duplicate (case-insensitive, trimmed): "A space with this name already exists." / "A folder with this name already exists in this space." / "A project with this name already exists." (shown live while typing).
- Submit button disabled-look (`aria-disabled`, `#99C9F0`) while empty or duplicate.
- Enter submits, Escape closes; backdrop click closes; clicking dialog body closes the space dropdown.

Result (`vN`):
- Space: appended `{id, name, projects: []}`, opens Spaces section.
- Folder: `addFolder` (folders.js:91-99) appended to the space; space expanded.
- Project: appended to `space.projects` (with `folderId` if the chosen folder still exists), space and folder expanded, and the app **navigates to the new project page**.
- Buttons: Cancel / "Create space|folder|project".

Permission: limited roles can't open it (buttons hidden) and any `spx` state change from them is rejected in setState (TM:983-986).

---

#### 1.5 Favourites (favPlaces)

- State `favPlaces: string[]` per person, keys `"sp:<spaceId>"`, `"fd:<folderId>"` (stable through renames/moves) or `"pj:<projectName>"` (TMB:10601-10611). Saved at `users/{uid}/favorites/main` with task favourites `favs` (perm:628-631). Mock: Omar has Website & Store favourites (mockData.js:384).
- Add/remove: SpaceMenu "Add to favorites" / "Remove from favorites" toggles the key and opens the Favorites section (TMB:11284-11298).
- Sidebar list `LN` (TMB:11422-11497): `sp:` keys are **filtered out** (spaces can't be favourited from UI and legacy space favourites don't show). Folder favourite → expands its space and folder in Spaces, opens Folders section, scrolls to `#zt-folder-{id}` smoothly (folders have no page). Project favourite → opens project page. Entries that no longer resolve (project/folder not visible) are hidden.
- Each item has a filled-star button (hover/focus) "Remove from favorites" (`unfav`, TMB:11410-11420).
- Empty state: "Add a project or folder to favorites to see it here" (Sidebar.jsx:813-818).
- Deleting a space/folder/project drops its keys from **everyone's** favourites; renaming a project rewrites `pj:` keys for everyone.
- Section can be hidden via Settings → Preferences → Sidebar ("Favorites").
- Distinct from **task** favourites `favs: {taskId: true}` (out of this slice).

---

#### 1.6 SpaceView (space page)

- Component `src/components/views/SpaceView.jsx` (:1-52); vals `t.space` TM:2196-2212.
- URL `/{ws}/spaces/{id}` (routes.js:251-252, 331-342); also reached from the task detail breadcrumb (space and folder crumbs both open the space page, TM:2566-2593) and Copy link. Not reachable by clicking the space in the sidebar.
- Shows: title = space name, "N project(s)" count, grid of project cards (2 cols, 3 at xl) with project icon, name, folder name (if in a folder); click → project page. Empty: "No projects in this space yet."
- No folders grouping, no task stats, no actions on this page.
- Opening sets `wsSecOpen:true` and expands the space in the sidebar. Unknown/hidden space id → route resolves to null (dashboard fallback).

---

#### 1.7 Project page tabs

- `projTab: { [projectId]: "tasks" | "notes" }` per person (`projectTab`, projectNotes.js:58). `ViewSwitch` (src/components/shared/ViewSwitch.jsx:10-…) on a project page shows a separate **Notes** button ("This project's notes") followed by List view / Board view segments; while Notes is on, List/Board are unselected and clicking one returns to tasks with that view (`projectViewVals`, projectNotes.js:208-235; `mtView.project`). Leaving Notes saves the note composer draft.
- URLs: `/projects/{id}`, `/projects/{id}/notes`, `/projects/{id}/notes/{noteId}` (routes.js:241-250).
- (Task list / board / notes content is covered in other slices.)

---

#### 1.8 Sharing (spaces, folders, projects) — ProjectShareDialog

Component `src/components/views/ProjectShareDialog.jsx` (:6-129). Vals TM:1823-2028. Model perm:37-58, 105-138, 281-345.

Access rules (`canAccessProject`, perm:131-136):
- Owner: always.
- Guest: only if in `project.memberIds` ∪ `folder.shareIds` ∪ `space.shareIds` (`projectGuestIds`, perm:109-114).
- Member/Manager: unless in `project.removedIds` ∪ `folder.shareRemovedIds` ∪ `space.shareRemovedIds` (`projectRemovedIds`, perm:117-126).
- Only the owner can take a manager off or put one back; nobody takes the owner off (enforced in setState, TM:845-854: rejected if the owner is taken off, or a non-owner's change affects a manager, or a scoped user's change touches places hidden from them).
- Role change / leaving the team clears all of that person's share entries (`clearProjectAccess`, `accessResetUids`, perm:325-382; TM:856-863).

Entry: SpaceMenu → Share (owner/manager only). `openShare(kind, id)` pre-ticks active guests who are shared and active members/managers not taken off (TM:1880-1903).

Dialog:
- Title "Share {name}"; info tip: "Ticked people can view and work on all tasks in this {project|space|folder}[ (every project in it)]. Members and managers have access by default, guests only once you add them. Only the owner can take a manager off, and the owner always has access."
- List (excludes the person sharing, only `status:"active"`): guests first, then members, then managers/owner (TM:1956-1961). Each row: avatar/initial, name, subline "{Role} · {email}" or "{Role} · Always has access" (owner) or "{Role} · Has access through {folder/space}" (guest inherited) or "{Role} · Taken off in {folder/space}" (member inherited removal). Checkbox (`role="checkbox"`).
- Disabled rows: owner; managers when the sharer isn't the owner (tooltip "Only the owner can change this"); anyone whose state is inherited from a parent folder/space (must be changed there).
- Empty: "No one else is in this workspace yet."
- Buttons Cancel / Save. Escape closes (AppRoot.jsx:256). Backdrop click closes.
- Save (TM:1992-2026): project → `setProjectMembers` (guests → `memberIds`, recomputes `space.memberIds`) + `setProjectRemoved` (`removedIds`); space/folder → `setPlaceAccess` (`shareIds`, `shareRemovedIds`) (perm:301-319). Inherited people and (for non-owner savers) managers keep their stored values.
- `noGuests` is computed but not used by the dialog.

Scoped view (`scopeStateToGuest`, perm:166-279; applied in `TM.cur()` at TM:221-228 when `needsScope`): guests and members/managers who were taken off somewhere see only accessible projects, their tasks, comments, metadata, activity, reactions, project notes, sprints; folders with nothing for them hidden (managers still see empty folders except ones they were taken off); guests don't see spaces with nothing for them; trash filtered (see 1.10); others' personal state stripped except followers. Members/guests visiting Team are redirected to dashboard.

---

#### 1.9 Global search

UI: header search field in `src/components/Topbar.jsx:155-212` (placeholder "Search tasks, projects and notes", `role="combobox"`, clear button "Clear search"); phones: icon button expands a full-width field with a "Cancel" button (Topbar.jsx:38-70, 214-222). Results popover `src/components/SearchDialog.jsx` (:62-197), 560 px wide, anchored under the field. Logic `src/lib/search.js`. Wiring `AppRoot.jsx:82-143`.

Opening / keys:
- Focus the field, `Ctrl/⌘+K` (anywhere except rich-text editors / formatting bar, not while a dialog covers the field) or `/` single-key shortcut (AppRoot.jsx:213-226, 426-476; shortcuts.js:74).
- Typing sets `searchQuery`, `searchOpen:true`, `searchIndex:0`. Popover shows only when query is non-empty.
- ArrowDown/ArrowUp cycle (wrap) through all rows; Enter opens the highlighted row and blurs; Escape closes results (keeps query); hover highlights; pointer-down outside `[data-global-search]` closes (AppRoot.jsx:120-143, 292-298). `aria-activedescendant` tracks highlight.

Matching (`searchWorkspace(state, role, uid)`, search.js:12-106):
- Case-insensitive substring on **title** only (task name, project name, note title); notes also match on body plain text.
- Sources: tasks (not drafts, not `deleted`) — from the (scoped) state, so guests only find accessible tasks; projects (all visible spaces); personal notes `pnotes`; project notes of projects the person can access (`canAccessProject`).
- Not searched: spaces, folders, comments, task descriptions, people, inbox.
- Groups and caps: "Tasks" (max 5 shown), "Projects" (4), "Notes" (4); header shows total, or "Showing N of M" when capped.
- Sort: open tasks before done tasks; then titles **starting with** the query first; otherwise source order.
- Row content: Task — status circle (filled if done, coloured by status), name, sub "Subtask of {parent}" or "{space} / {project}" ("No project" fallback), assignee avatar (photo or initials, tooltip name). Project — board icon, name, sub = space name. Note — doc icon, title ("Untitled note"), sub = snippet around the match (…prefix when match after char 30; first 80 chars otherwise); project notes: sub = "{project} · {snippet}" when the body matches, else just "{project}" (lib/search.js:77). Match highlighted with `<mark>` in title and (notes) subline.
- Empty: "No results for “{query}”" / "Try a different word, or check the spelling."

Opening a result (`searchResultState`, search.js:108-142): clears query, closes menus/inbox thread; Task → opens task detail over current page; Project → project page; personal note → Notes page with that note open (`noteEdit`); project note → project page, Notes tab, note open (`pnEdit`).

Recent searches: each opened result's key is prepended to `searchRecent` (max 6, deduped), saved as a personal preference (perm:477). **Nothing in the UI reads `searchRecent`** — no recent-searches list is displayed (see Uncertainties).

---

#### 1.10 Trash

Retention: `TRASH_DAYS = 30` (src/lib/trash.js:4). `purgeTrash` drops entries older than 30 days; entries without `deletedOn` start their countdown now (trash.js:17-21). In the prototype the purge runs only when the workspace loads (DemoStore.js:407-414). The requirement is the 30-day retention, not when the purge runs.

Entry shape (TM:1287-1305, 1430-1456; mock mockData.js:1360-1375):
- Task: `{ id, type:"task", taskId (root), projectId, createdBy, name, owner (uid), deletedBy (name), items: {taskId: task} (root + whole subtree deleted together), priorityIds (deleter's Priority List entries), favoriteIds, deletedOn }`. One entry per deleted root (subtasks deleted with their parent are inside the parent's entry; a subtask deleted alone gets its own entry).
- Personal note: `{ type:"note", name, owner, deletedBy, note, deletedOn }` — only created if the note had a title or body.
- Project note: `{ type:"projnote", name, projectId, owner, deletedBy, note, deletedOn }` — skipped if empty (`isEmptyNote`).
- Ownership: a personal note's Trash entry is private to its owner; task and project-note entries are shared (perm:617-620).
- Comments, time entries, links, attachments are **not** trashed (deleted for good; only Undo can restore them).

UI: Settings → Workspace settings → **Trash** tab (`/settings/trash`; tab visible to every role, SettingsView.jsx:1729; TMB:9142-9152). Component `src/components/shared/TrashSection.jsx` (:28-107).
- Header "Trash" + info tip "Deleted tasks and notes stay here for 30 days, then they’re deleted for good."
- Toolbar: "{N} deleted item(s)" + **Delete all** (danger). Delete all is shown to every role, even when the person can manage none of the entries (confirm is then disabled) (TrashSection.jsx:40-51).
- Row: trash icon, name, meta "Task|Project note|Note · {Today|Yesterday|date} (tooltip "Deleted {datetime}") · Deleted by {name} · {N days left|1 day left|Deletes today}" (date/tooltip: trash.js:23-36; days-left text: TrashSection.jsx:4-8), **Restore**, **Delete forever**.
- Empty: "Trash is empty" / "Deleted tasks and notes show up here."

Who sees/manages what (`canManageTrash`, TM:599-611; list filtered in AppRoot.jsx:147):
- Personal notes: only the deleter.
- Tasks & project notes: owners/managers any; members/guests only what they deleted (`owner` uid, or legacy `deletedBy` name match).
- Additionally scoped state: guests/members only see trash from accessible projects (plus their notes); managers see everything except projects hidden from them (perm:259-266).
- setState rejects removing trash entries the person can't manage (TM:1130-1136).

Restore (`restoreTrash`, TM:1568-1606): blocked if project no longer exists (`trashProject`, TM:612-621) → button `aria-disabled`, 50% opacity, tip "Its project was deleted". Task: all `items` put back; Priority List entries & favourites restored **only if the restorer is the deleter**. Project note: put back at top of the project's notes. Personal note: put back at top of `pnotes`. Restored tasks don't re-notify the assignee (TM:1340) and keep their creation metadata.

Delete forever (TrashDeleteDialog, `src/components/TrashDeleteDialog.jsx` :1-54; model TM:1646-1675):
- Single: "Delete forever?" / "“{name}” will be permanently removed." / Cancel (autofocus) / Delete forever.
- All: "Delete all items?" / "{N} deleted item(s) will be permanently removed. This cannot be undone." / Delete all. Targets = only entries the person can manage (`askDeleteAllTrash`, `trashDeletionTargets`); confirm disabled if 0.
- Escape / backdrop closes.

---

#### 1.11 Undo toast

Component `src/components/UndoToast.jsx` (:11-127). Model: `deletionToast` (history.js:89-155), set in `TM.setState` (TM:1488-1505), `undoToast` (TM:1613-1638), `dismissToast` (TM:1639-1644), vals TM:2351-2359. `TOAST_MS = 6000` (history.js:13).

- Shown bottom-left of the page area (offset right of the sidebar, recalculated on resize) after a deletion; `role="status"`, `aria-live="polite"`. State `toast` is per tab and never saved.
- Texts: "Task deleted", "Subtask deleted", "Note deleted", "Comment deleted"/"Comments deleted", "Time entry deleted"/"Time entries deleted", "Link deleted"/"Links deleted", "Attachment deleted"/"Attachments deleted"; several different kinds in one change → "{N} items deleted"; several items of the **same** kind still show the singular text (e.g. two tasks → "Task deleted") (`new Set(texts).size === 1`, history.js:151).
- Not shown for: changes flagged quiet (repeat catch-up), changes made while undoing, trash entries whose project no longer exists (project/space deletion), or when the change itself sets `toast`.
- Undo button (only when `undo` payload exists) and Ctrl/⌘+Z outside text fields: restores trash entries via `restoreTrash` (same permission rules), puts comments / logs / links / attachments back at their original indices (and reverts items edited in the same change) via `restoreLists`/`putBack`, and restores Priority List positions (`reorderRestored`). Undo records no history, sends no notifications, shows no new toast (TM:727-729).
- Auto-hides after 6 s; timer paused while hovered or focused; a new toast starts its own timer. Dismiss "×" button. Escape closes it only when nothing else (menu/dialog) is open or focus is inside the toast; Escape handlers elsewhere take precedence (AppRoot.jsx:231-276).
- Only the latest deletion is undoable (single `toast` slot).

---

#### 1.12 Uncertainties / flags (section 1)

1. **Recent searches are stored but never shown.** `searchRecent` (max 6 result keys) is written on every opened result (search.js:116) and synced as a preference, but no component renders it; empty-query focus shows nothing. Decide whether the rebuild builds a "Recent" list (keys are `t:/p:/n:/pn:` + id/name).
2. Search project key uses the project **name** (`p:{name}`), so recent entries break on rename.
3. Space and folder **rename has no duplicate-name validation**, while create enforces uniqueness; project rename duplicates are silently ignored with no error message (TMB:10757-10786).
4. Deleting a project or space hard-removes its tasks; they appear in Trash but can never be restored (orphaned) and no Undo toast is offered. Whether that is intended (vs. trashing the project itself) is unclear; there is no project/space trash or archive.
5. `gsm` (workspace "global statuses" menu, `menu.type="gsmenu"`, TMB:10970-11004) is built in renderVals but no component renders it — dead code; workspace statuses are presumably edited elsewhere (Settings → Tasks?).
6. `spx.site` / `setSite` exist in the create-project model but the field is not rendered.
7. `projectShare.noGuests` is computed (TM:1955) but unused.
8. Favourite **spaces** (`sp:` keys) are filtered out of the sidebar list and spaces have no "Add to favorites" item, yet the click handler for `sp:` still exists — legacy.
9. Clicking a space in the sidebar only expands/collapses it; SpaceView is reachable only by URL, breadcrumbs or copied link. Confirm whether the sidebar should navigate.
10. Folders cannot be reordered, spaces cannot be reordered, and projects can't be dragged across folders (only "Move to…"). `space.projectOrder` is written but `space.projects` order is what's actually used.
11. Trash purge runs only when the workspace loads in the prototype (the 30-day rule is the requirement). Trash tab is under "Workspace settings" yet visible to members/guests (filtered to their own deletions).
12. `canManageTrash` falls back to matching `deletedBy` **display name** for legacy entries — unsafe with real users (name collisions); the rebuild stores the deleter uid.
13. Search uses only names/titles; it ignores task descriptions, comments, spaces, folders, people. Confirm intended scope.
14. Hidden nav items remain reachable by URL; Team hidden for limited roles is additionally enforced by routing.
15. Project names act as identifiers in many places (tasks.project, filters, favourites, trash items); the rebuild keys by id, with names for display only.
16. Manager visibility of other people's `accountStates` is retained "as before" (perm:241-256) — a privacy decision to confirm.


---

### 2. Tasks

Abbreviations: `TMB` = `src/model/TaskyModelBase.js`, `TM` = `src/model/TaskyModel.js`, `TDV` = `src/components/views/TaskDetailView.jsx`, `CTD` = `src/components/views/CreateTaskDialog.jsx`. Line numbers refer to the files as they are now. "VM" means the view-model object returned by `renderVals()`.

#### 2.0 Task data model (fields in `state.tasks[id]`)

Tasks are a flat map `state.tasks` keyed by id (`createId()`, `src/lib/ids.js`). Keys starting with `_` are drafts that are open in an editor and are never real tasks: `_ct` (Create task dialog), `_new` (subtask quick-add), `_mtnew` (list inline add). These drafts carry `draft: true`.

| Field | Meaning / source |
|---|---|
| `name` | Required. Trimmed on create (`TMB:6690`). Blank names are rejected when committed (`drafts.js` commitText: "Task name cannot be empty."). |
| `desc` | Rich-text HTML (RichTextEditor, sanitized). |
| `project` | The project **name**, plus `projectId` (set or repaired in `TM.setState`, `TM:~1325`). |
| `parent` | Parent task id (subtask). Missing means a top-level task. |
| `status` | A status id from the project's effective status list. Default `"todo"`. |
| `prev` | The status the task had before it was set to `done` (stored on completion). |
| `completedAt` | ISO date, set when the status changes to `done` (`TM:~1372`). |
| `priority` | `"Urgent" \| "High" \| "Medium" \| "Normal" \| "Low"` (`TMB:4124`). New tasks use the workspace default `set.defPrio` (`TMB:6463`). |
| `assignee`, `pm` | User ids. Both default to the creator (`bE`, `TMB:6458`). `mine` is a legacy flag. |
| `dept` | A department name from `set.depts`, or `""`. |
| `start`, `startTime`, `due`, `time` | ISO date and `"HH:MM"` (15-minute steps). |
| `repeat` | `""` or `{every, unit: day\|week\|month\|year, skipWk, when: done\|schedule, mode: copy\|reopen, ends: never\|count\|date, count, endDate, done, day, at, custom}`. Legacy string values are `daily\|weekdays\|weekly\|monthly\|yearly` (`normalizeRepeat`, `src/lib/tasks.js:99`). |
| `estimate`, `estimateDays`, `estimateWork`, `estimateWorkDays` | Estimate text ("2h 30m", includes break time) plus a per-day split (EstimateEditor). |
| `pmEstimate` | The manager's own estimate (`src/model/managerTime.js`). |
| `logs` | Time entries `[{id, who, date, time, workMins, mins, note, billable}]`. |
| `links` | `[{url, title}]`. |
| `attachments` | `[{id, name, size, type, url(dataURL or ""), addedBy, addedOn}]`. |
| `blockNote` | Rich-text reason. Shown and edited only while the status is `blocked`. |
| `sprintId`, `outOfSprint`, `outcome` | Sprint planning (`src/model/sprints.js`). |
| `lastDone` | Set when a "reopen" repeat moves the task on. |

Related maps: `state.taskComments[taskId]` (comments), `state.commentReactions`, `state.taskActivity[taskId]` (history, see 2.12), `state.taskMetadata[taskId] = {createdBy, createdAt}` (written only by `TM.setState`, `TM:~1530`), `state.favs`, `state.order` / `state.removed` (Priority List), `state.textDrafts` (unsaved field edits, 2.11), and per-person `followed` (2.14).

#### 2.1 Permissions (apply to every task feature)

- **Access**: `canAccessProject` (`src/model/permissions.js:131`). The owner can open every project. Guests can open only projects shared with them on the project, its folder or its space (`memberIds` / `shareIds`). Members and managers can open everything except projects they were taken off (`removedIds` / `shareRemovedIds`).
- **Edit, move and delete**: `TM.canDeleteTask(id)` (`TM:346`) requires that the person can access the task's project. `canMoveTask` is the same check (`TM:354`). There is **no** per-role difference for editing tasks: a guest or member can edit, delete and move any task in a project they can open.
- **Read-only view**: `t.dt.readOnly = !canSeeInProject(...)` (`TM:2028-2029`). Read-only disables every control in Task detail and shows a "View Only" badge (`TDV:352-366`). It also applies to each subtask row (`TM:2030`) and to the subtask menu (`TM:2079`).
- **Enforced in `TM.setState`** (when `props.enforceAccess`):
  - Any changed task must be in a project the person can access. Otherwise the **whole update is dropped** (`TM:872-882`).
  - When a task moves to another project, an assignee or manager who is not an active member of the new project is replaced by the person moving it (`TM:885-901`).
  - Otherwise, setting an assignee or manager who is not an active project member drops the update (`TM:902-915`).
  - Limited roles (member, guest) cannot change `spaces`, open `spx` or open `sed` (the status editor). Deleting a task requires `canDeleteTask` (`TM:985-1008`).
  - Comments and likes are allowed only on tasks the person can open. Likes may change only the person's own entries (`TM:1018-1048`).
  - Time entries: a person may add, change or remove only their own (`who`) (`TM:1050-1062`).
  - Subtask depth limit (`TM:916-935`): see 2.6.
- **Assignee / Manager pickers** offer only active members of the task's project (`TM:1806-1824`). Drafts use the current project, or the parent's project for `_new`.
- **Create task** is allowed when `canCreateTask = !isGuestRole(role) || projects.length > 0` (`TM:2782`). The Topbar "+" button is hidden otherwise (`Topbar.jsx:246`), and the `C` shortcut is ignored (`AppRoot.jsx:477`).
- **Status editor**: hidden from limited roles (`fe`) at the entry points (`TMB:~10450, ~11080`). `TM.setState` also refuses `sed` for limited roles.

#### 2.2 Create task dialog (`CreateTaskDialog.jsx`, VM `v.ct` = `Tc`, `TMB:6475-6741`)

**Entry points**
- Topbar "+" Create task (`Topbar.jsx:246-248`, `openCreate`).
- Keyboard shortcut `C` (`AppRoot.jsx:476-479`).
- Mounted in `AppShell.jsx:252`, with its project menu at `AppShell.jsx:253`.

**Opening** (`NE`, `TMB:6727`)
- Creates `tasks._ct = bE()`, with `{name:"", desc:"", project:"", priority:set.defPrio, due:"", start:"", status:"todo", assignee:me, pm:me, dept:"", estimate:"", links:[], draft:true}` (`TMB:6458-6473`).
- On a project page, the project is pre-filled with the current project (`TMB:6734-6736`).
- Sets `ctOpen:true` and `ctTried:false`.

**Layout and fields** (in order, `CTD`)
1. Header "Create task" with a Close (X) button (`CTD:25-45`). Clicking the backdrop closes the dialog (`CTD:13-15`).
2. **"Create in"** project chip (`CTD:49-93`). The label is `"<Space> / <Project>"`, or "Choose project" when empty. It opens `CreateTaskProjectMenu` (2.3). Validation: after a failed create, a red border and the alert "Choose a project" (`CTD:94-101`).
3. **Task name** input. It has autofocus, placeholder "Task name", and is aria-required. Pressing Enter runs create (`TMB:6567-6572`). Validation alert: "Add a task name" (`CTD:106-128`).
4. **Description**: RichTextEditor `editorKey="create-task"` with placeholder "Add description…" (`CTD:132-138`).
5. **Chip row**:
   - Status (`CTD:141-156`): field picker, title "Status".
   - Assignee avatar and name (`CTD:157-174`).
   - **Manager** chip (`CTD:175-199`). Tooltip: "Manager: you will manage this task" when the manager is you, otherwise "Manager" (`TMB:6676`).
   - Start date (`CTD:200-225`) and Due date (`CTD:226-271`). Both open the shared DatePickerPopover, placed "above" for `_ct` (`TMB:1393`). The due chip shows a repeat icon, with tooltip "Repeats every …", when a repeat is set.
   - Estimate (`CTD:272-299`): opens `EstimateEditor` with `taskId="_ct"` (`CTD:672-682`).
   - Priority flag (`CTD:300-320`).
   - Department (`CTD:321-362`): a coloured chip, or a building icon plus "Department".
6. **Blocked reason**: a RichTextEditor shown only when the status is Blocked, placeholder "What is blocking this task?" (`CTD:364-381`).
7. **Links** section with a count and "Add link" (`CTD:385-641`). See 2.9.
8. **Attachments** (`TaskAttachments data={e.ct}`, `CTD:645`). See 2.10.
9. Footer: **Cancel** and **Create task** (`CTD:650-668`). Create is visually disabled (`aria-disabled`, light blue) until the name is non-blank **and** a valid accessible project is chosen (`Z0`, `TMB:6490`). Clicking it anyway still runs validation.

**Create** (`TMB:6679-6710`)
- If the name is blank or the project is not in the list of accessible projects, sets `ctTried:true`, which shows both errors.
- Otherwise creates a new id, trims the name, sets `logs:[]`, removes the `draft` flag, deletes `_ct`, closes the dialog, appends the id to `mtNew` (newly created tasks are highlighted or kept visible in lists), and expands the list group for that status (`mtClosed[draftScopeKey(... "st-"+status)] = false`).
- Then `TM.setState` runs: notification "assigned this task to you" when the assignee is someone else, `taskMetadata` (createdBy, createdAt), status validation against the project list, `projectId`, and out-of-sprint marking.

**Close / Cancel** deletes `_ct` and sets `ctOpen:false` (`TMB:6493-6504`).

**Unsaved draft guard**: `DraftManager.sources` treats an open `_ct` as dirty when it differs from its opening snapshot, has a non-blank name, or has a non-empty description. Navigating away then asks to Save (runs create) or Discard (`drafts.js` sources, `n.ctOpen && i("_ct")`).

**Empty state (no projects)**: see 2.3.

#### 2.3 Create task → project menu (`CreateTaskProjectMenu.jsx`)

- A searchable list of spaces and their projects (`ProjectSearchList` / `useProjectSearch`). Rows are `menuitemradio` with a checkmark on the selected project (`CreateTaskProjectMenu.jsx:51-96`). Picking a row sets `_ct.project` and closes the menu (`TMB:6540-6550`).
- Keys: `useMenuKeys` handles Escape and Tab to close. The search field keeps its own keys.
- **No projects** (`TM:1790-1802`):
  - Title "No projects yet".
  - For owners and managers: "Tasks live in projects. Create one first, then add your task." plus a button "Create a project" (or "Create a space" when there are no spaces). The button closes the dialog and opens the space/project creation dialog (`spx`).
  - For members and guests: "You're not in any projects yet. Ask a manager to add you to one." with no button (`CreateTaskProjectMenu.jsx:28-48`).

#### 2.4 Task detail view (`TaskDetailView.jsx`, VM `v.dt` = `Tl`, `TMB:3297-4069`, overridden in `TM:2028-2030, 2296-2349, 2445-2455, 2517-2523, 2567-2635, 2855-2857, 2906-2909`)

**Opening and closing**
- Opening sets `state.detailId` (route `/{ws}/tasks/{id}`).
- **Presentation** (`ga`, `TMB:3356`):
  - On My Tasks, Project and Managed by Me pages it is shown **inline**: a full-height panel to the right of the sidebar, starting 64px from the top. The close button reads "Back to <Project>|Managed by Me|My Tasks".
  - On other pages it is a **modal** with a backdrop (`TDV:182-186`), and the close button reads "Close".
- Close (`TMB:3981`) clears `detailId`, `_new`, link editing, the comment draft and rename state.
- Keyboard (`src/lib/shortcuts.js` "Task" group, handled in `AppRoot.jsx`):
  - `E` edits the title (focuses it and puts the cursor at the end).
  - `M` writes a comment. It un-hides Activity first and focuses the comment editor (`AppRoot.jsx:443-447`).
  - `Esc` closes the task.
  - `J`/`K` and `↓`/`↑` move through rows in task lists.

**Header**
- **Breadcrumb** (`TDV:212-247`, built in `TM:2567-2613`): Space › Folder (opens the space) › Project › ancestor tasks › current task. The current task has `aria-current="page"`.
  - Each segment is cut to 15 characters with "…", and the full name appears in a tooltip (`CRUMB_MAX`, `TDV:16-22`).
  - On phones only the project segment is shown (or the nearest parent when there is no project).
  - Ancestor names include unsaved name drafts.
- **Activity toggle** (`TDV:248-276`): "Hide activity" / "Show activity". It is saved per person (`actHidden`, `TMB:3430-3439`). When hidden, the button shows the label "Activity".
- **⋯ Task options** (`TDV:284-295`): opens the **Subtask menu** (2.7) with `from:"dt"` (`TMB:3441-3458`).
- **Close** (`TDV:299-330`).

**Phone layout**: a tab bar "Details | Activity". The Activity tab shows a comment count badge. The view opens on Activity if the URL hash is `#comment-task-…` (`TDV:119-129, 369-386`).

**Name** (`TDV:341-351`)
- An input, read-only when `readOnly`.
- Edits go through `DraftManager.editText(id,"name")` and are committed on blur or after 30 s (`TM:2619-2625`). See 2.11.
- `textError` is shown as an alert under the name (for example "Task name cannot be empty.", or the "Someone changed this field…" conflict message).

**Field grid** (two columns: left label `leftLabelW` 92/120px, right `labelW` 112/140px)

| Field | UI (`TDV`) | Behaviour / model |
|---|---|---|
| **Status** | 417-463 | A chip opens the field picker "Status". Options are the task project's effective status list in category order (`Pp`, `TMB:1869-1875`). When the new status is done, `prev` is stored (`Qa`, `TMB:4077-4089`). **Next status arrow** button, labelled "Move to <next>": next in list order; `blocked` goes to `todo`; done has no next (`jl`, `TMB:2651-2657`; handler `TMB:3822-3842`). |
| **Assignee** | 490-513 | Avatar picker titled "Assignee" (the title is hidden for person pickers, `showTitle`, `TMB:4178`). Lists active project members only (`TM:1806`). Unknown or removed users display as "Former member" (`TMB:3075-3085`). |
| **Dates** | 538-647 | A Start chip "→" a Due chip, each with an optional time. Overdue (due < today and not done) shows red and bold (`TMB:3426-3428`). A repeat icon button opens the due picker. The view switches to compact labels when narrow (`useCompactDates`). See 2.5. |
| **Manager** | 674-697 | Person picker titled "Manager". Stored in `pm`. |
| **Estimate** | 721-736 | Shows "Add estimate" when empty and opens `EstimateEditor` (2.4.1). |
| **Priority** | 759-785 | Flag picker with Urgent/High/Medium/Normal/Low (`TMB:4123-4136`). |
| **Time log** | 811-846 | `TaskTimerControls` (start/stop timer) plus a button showing the logged total, or "Add time". Opens the Log time dialog (`w0`, `TMB:3233`). Belongs to the time-tracking inventory. |
| **Department** | 873-903 | Picker with the workspace departments plus "No department" (`TMB:4158-4169`). Shows "Empty" when unset. |
| **Sprint / Outcome** | 907 → `TaskPlanningFields` | See 2.8. |

**Blocked reason** (`TDV:909-931`): appears only when the status is `blocked`. Placeholder "What is blocking this task?". Drafted and committed like the name (field `blockNote`, `TM:2627-2629`).

**Description** (`TDV:936-951`): RichTextEditor with placeholder "Add details, links or notes…". Committed on blur or after 30 s (`TM:2621-2626`).

**Subtasks section** (`TDV:958-1328`, VM `TMB:3486-3767`)
- Header "Subtasks" with a count badge `subOpenLabel` ("N open" or "All done", `TMB:3625-3636`). Clicking it collapses or expands the section (`subsClosed`, global per person, `TMB:3617-3624`).
- Table columns: Name, Assignee, Priority, Due date, and a menu column (`TDV:992-996`).
- Each row (`TMB:3486-3600`):
  - A status circle that opens the status picker for that subtask.
  - The name. Done subtasks are greyed. There are small icons when the subtask has a description or links.
  - Assignee avatar, priority flag and due date (overdue in red) as pickers. The due picker is the date picker on the due field.
  - Clicking the row or pressing Enter/Space opens the subtask in the same panel (`detailId = sub`).
  - The ⋯ menu opens the Subtask menu (2.7).
  - **Inline rename** (when `renameId === sub`) uses the same text-draft path: Enter blurs to save, Escape cancels (`TMB:3547-3580`, overridden `TM:2747-2763`).
- **Add subtask** (`TDV:1299-1328`):
  - Disabled, with tooltip "Subtasks can only go N level(s) deep", when the task is at the deepest level (`canAddSub` / `subLimitTip`, `TMB:3653-3657`).
  - Otherwise opens an inline row (`startSub`, `TMB:3658-3671`, creates `_new` from `ms()`: `{name:"New subtask", priority:set.defPrio, status:"todo", assignee:me, pm:me, draft:true}`).
  - The row has: name input (placeholder "Subtask name"), assignee picker, priority picker, due date picker (no repeat), **Cancel** and **Save**.
  - Save is disabled until the name is non-blank. Enter saves and Escape cancels (`subKey`, `TMB:3742-3751`).
  - Saved subtask (`saveSub`, `TMB:3691-3741`): `{project: parent.project, name, priority, due, time?, start?, startTime?, status:"todo", assignee, pm: me, parent, dept: parent.dept, logs: []}`. It re-checks the level limit. If the parent is in an open sprint, the subtask joins that sprint (`withParentSprints`, `sprints.js:~757`).
- History: the parent gets the events "added subtask “X”" and "completed subtask “X”" (2.12).

**Links section** (`TDV:1337-1594`): see 2.9. **Attachments** (`TDV:1599`): see 2.10.

**Activity panel** (`TDV:1602-1830`)
- Width is clamped (`actW`).
- Header line "<Name> created this task · date" from `taskMetadata`, or "Task created" (`TM:2632-2633`).
- The feed (`TM:2303-2349`) merges comments and history events in time order. Comments without a timestamp keep their place after the previous item. "Created" events are hidden unless they come from a repeat. For scoped viewers, subtask events for subtasks they cannot see are hidden.
- Scrolling: the feed opens at the newest entry and stays pinned to the bottom unless the user has scrolled up more than 24px. Sending your own comment re-pins it (`TDV:130-157, 1615-1618`).
- History lines (`ActivityLine`, `TDV:83-114`): an icon, the actor, the text, and a relative time with a full-date tooltip.
- Comments: avatar, author, time + "(edited)", ⋯ comment menu, reply quote, inline edit (Cancel/Save), rich-text body, attached files, a **Like** button (`aria-pressed`, a tooltip listing who liked, disabled when read-only), and Reply (`TDV:1633-1760`). Details are in the comments inventory.
- Composer (`TDV:1766-1830`):
  - ReplyBar, RichTextEditor with placeholder "Write a comment…" and `@mentions` of active project members (`TM:2634`).
  - Attached files, a "Format text" (+) button that opens the rich-text toolbar (`Ji`, `TMB:2855`), an attach button, the hint "Shift + Enter for new line", and a **Comment** button.
  - Enter sends unless an IME is composing (`TMB:4040-4052`).
  - Send (`Wb`, `TMB:3308-3350`) does nothing when both the text and the files are empty. Comments are stored as `{who, time:"Just now", text, replyTo?, attachments?}`.
  - Unsent drafts are kept per task (`cDrafts["task:<id>"]`, `drafts.js` keepCommentDrafts). They are never prompted about and never auto-posted.

**VM-only (not rendered)**: `toggleFav` / `favLabel` ("Add to favorites"), `toggleFull` / `fullLabel` ("Expand to full screen"), `clearDates`, `openParent` / `parentName` (`TMB:3395, 3639, 4000-4065`). The current UI does not show these. See Uncertainties.

##### 2.4.1 Estimate editor (`src/components/shared/EstimateEditor.jsx`)

- A popover form titled "Time estimate", with the info tip "Enter working time. Proportional break time is added when saved." (plus a line about days when the task spans several days).
- **Total** input: autofocus, placeholder "e.g. 2h 30m", with `DurationSuggest` suggestions.
- When the task spans more than one day, there is one input per day (placeholder "Empty"). Days are paged 31 at a time with "Previous days" / "Next days".
- **Manager row**: shown when the manager is not the assignee (`people = dt.mgr`). The manager's estimate (`pmEstimate`) is editable by the manager, owners and managers (`managerTime.js`). A combined Total is shown.
- Validation messages:
  - "Enter time like 2h or 30m."
  - "The total including break is too large. Enter a shorter duration." (when the total exceeds 5,256,000 minutes)
  - "Enter <First>'s time like 2h or 30m."
- Accepted formats (`parseEstimateInput`): `2h`, `1.5h`, `2h 30m`, `45m`, or a bare number meaning hours. Empty or `0` means 0.
- Save calls `onSave(estimateDays, estimate, {estimateWork, estimateWorkDays})`. Cancel, Escape and clicking outside all close it, and an unsaved-changes prompt appears when the form is dirty (registered as `estimate:<taskId>`).

#### 2.5 Dates, times and repeat (`DatePickerPopover.jsx`, VM `v.dp` = `Lb`, `TMB:1199-1790`)

**Opening and layout**
- `qi(id, field)` (`TMB:807`) opens the picker for the start or due field. Clicking the same chip again closes it. Clicking the other chip switches the active field.
- Two field tabs, "Start date" and "Due date". Each shows its date or "Not set" and has a clear (×) button.
- Time row: "Start time" / "Due time" with "Add time", or the chosen time plus a clear button. The time list has 96 entries in 15-minute steps (`TMB:1263-1290`).
- Month calendar with "Today", previous/next month and Mo–Su headers. Keyboard navigation through `useCalendarKeys`: arrows, PgUp/PgDn, Home/End, Enter/Space.
- A **Done** button closes the picker.

**Rules**
- Start must stay on or before Due: if a new value would put start after due, the field not being edited follows the one just set (`Od`, `TMB:1312`).
- On a draft task, picking a start date jumps the picker to the due field (`TMB:1256-1258`).
- Clearing the due date also clears the repeat (`clearDate`, `TMB:1748`).

**Repeat** (only on the due field, and not for `_new` / `_mtnew` drafts: `showRepeat`, `TMB:1395`). Fields are `Repeat` / `Never` / summary, plus "Stop repeating".
- **Frequency**: Daily, "Every weekday (Mon – Fri)", Weekly, Monthly, Yearly, "Custom…". Custom shows "Every [1–99] Days/Weeks/Months/Years".
- **When**: "When marked Complete" or "On schedule". In the custom view the wording is "When it is marked Complete" / "On schedule, even if not done".
- **Mode**: a "Create new task" checkbox (copy). Unchecked means "Reopen this task with new dates".
- **Ends**: a "Repeat forever" checkbox. Otherwise a dropdown "Repeat (times)" with a count of 1–99 times, or "End on (date)" with a calendar whose minimum is the due date. The default end date is the due date plus 1 month.
- The panel has its own Cancel / Save.
- **Save** (`rdSave`, `TMB:1714-1735`) keeps the `done` count. If the task has no due date, it sets due to the start date (when that is in the future) or today.
- Labels:
  - Short (`bb`, `TMB:1154`): "Weekdays", "Daily", "Weekly", "Monthly", "Yearly", or "Every N days".
  - Long (`Nb`, `TMB:1167`): for example "every week on Mon, skipping weekends · 3 more times · until 12/31/2026". Months say "on day N"; years say "on <month day>".
- **Next occurrence** (`TM.nextOccurrence`, `TM:365-431`; `src/lib/tasks.js nextRepeat`, line 78):
  - Months and years keep the original day of the month (Jan 31 → Feb 28 → Mar 31) through `day` / `at`.
  - Skip-weekends moves a date that falls on Saturday or Sunday to Monday.
  - Days and weeks count from the moved date.
  - The repeat ends once `done >= count` or the next date is after `endDate`.
- **On completion** (`TM:~1371-1386`):
  - Copy mode: the completed task stops repeating (`repeat:""`), and a new To Do copy is created with dates shifted, `logs:[]`, the per-day estimate split shifted, and `done+1`.
  - Reopen mode: the same task moves to the next dates and back to To Do, with `lastDone` set.
- **On schedule catch-up** (`TM.catchUpRepeats`, `TM:433`):
  - Runs at start-up and when the day changes. Only tasks the person can change are touched.
  - Overdue repeating tasks get their next occurrence. Missed periods are skipped but counted as done.
  - These changes are "quiet": no notifications, and one history line.

#### 2.6 Subtask levels and conversion (`src/model/links.js:172-256`; `ConvertTaskDialog.jsx`; `TM.convertToSubtask`, `TM:570`)

- **Limit**: `set.subtaskLevels` (Settings → Tasks), 1–5, default 3 (`subtaskLevelLimit`).
  - A task's level is its number of ancestors (`taskLevel`).
  - `canAddSubtask` is true when `level + 1 <= max`.
  - Subtasks created before the limit was lowered stay where they are but cannot get children.
  - `TM.setState` refuses any new subtask or re-parenting that would place the task plus its subtree deeper than the limit, except for Trash restores (`TM:916-935`).
- **Convert to subtask**
  - Offered in the Subtask menu only for **top-level** tasks the person can move, and only if `1 + subtreeLevels <= max` (`TM:2083-2086`).
  - Opens a dialog titled "Convert to subtask" with the text "Choose a parent for **<name>** in <project>." An InfoTip appears when some parents are excluded by the level limit: "Subtasks can only go N levels deep, so tasks too deep for this one aren't listed." (`TM:2116-2122`).
  - Search input, placeholder "Search task names". Arrow keys move the highlight; Enter picks the highlighted entry, or the first match while typing.
  - Rows show the task name and "Subtask of <parent>".
  - Empty states: "No matching tasks in this project." / "No other tasks are available in this project."
  - Candidates (`parentTaskCandidates`): tasks in the **same project**, excluding the task's own subtree, drafts, deleted tasks and `_` ids, filtered by name substring, sorted A–Z, and limited by depth.
  - Focus is trapped while open. Escape closes it and focus returns to the anchor.
  - If the chosen parent is no longer valid: "This task is no longer available as a parent. Choose another task." (`TM:570-604`).
- **Convert to parent task** (subtasks only) removes `parent` (`toParent`, `TMB:4665`).
- **Move to project**: the subtree moves with the task, and moving clears `parent` (`E0`, `TMB:4507-4522`; `MoveTaskSubmenu`).

#### 2.7 Task menus

**Subtask menu / "Task options"** (`SubtaskMenu.jsx`, VM `v.sm` = `t4`, `TMB:4497-4703`, overridden in `TM:2078-2097`). It is used by task list rows (`from:"mt"`), subtask rows, board cards and the Task detail ⋯ (`from:"dt"`). Items in order:
1. **Copy link**: copies `buildWorkspaceLink(href,"task",id)` = `/{ws}/tasks/{id}` (`links.js:31`). It sets `menu.copied`, but the label stays "Copy link" (see Uncertainties).
2. **New tab**: opens the task link in a new tab with `noopener`.
3. **Rename** (disabled when read-only). From Task detail it focuses and selects the title input. Elsewhere it starts inline rename (`renameId`).
4. **Change status** (when read-only, disabled): shown only on board cards grouped by status (`statusItem`, `TMB:5186-5187`). Opens the status picker at the same place.
5. **Add to Priority List / Remove from Priority List**: shown only from list or detail views and only for **your own** tasks (`showPrio`, `TMB:4635`). Toggles `order` / `removed` (`TMB:4643-4664`).
   - New in the app, not in the prototype: **Duplicate task** comes next ([differences.md](differences.md) #117).
6. Separator, then **Move to ›** (when `canMove`): a searchable side sub-menu "Move to project" with "Back to task options" and a checkmark on the current project. Picking the current project just closes the menu.
7. **Convert to subtask** (when `canConvert`).
8. **Convert to parent task** (when the task is a subtask). Unlike Rename/Status (disabled when read-only) and Move/Convert to subtask (`canMoveTask`), it has **no permission or read-only gate** in the menu or in `setState` (SubtaskMenu.jsx:309-334; `toParent`, TMB:4665-4671; TM:2078-2095). Likely a gap: decide.
9. Separator, then **Delete** (when `canDel`).
   - Deletes the task and its whole subtree immediately. There is no confirmation dialog.
   - Removes favourites and Priority List entries, and closes the detail view if it shows the deleted task (`TMB:4673-4702`).
   - `TM.setState` turns the deletion into one Trash entry per root task, with `items`, `priorityIds`, `favoriteIds`, `owner`, `deletedBy` and `deletedOn` (`TM:~1286-1304`).
   - Shows the toast "Task deleted" / "Subtask deleted" · **Undo** (`history.js deletionToast`, 6 s).

Keys: `useMenuKeys` (arrows, Escape, Tab). Hovering any item closes the Move sub-menu.

**Task menu (Priority List row ⋯ on Dashboard)** (`TaskMenu.jsx`, VM `v.mm` = `Kb`, `TMB:4409-4495`; opened at `TMB:~997`):
1. **Status ›**: a sub-menu "Change status" showing the current status chip. It is a radio list of the task project's statuses. It flips left or up near the screen edges (`TMB:4428-4429`). Picking **Complete** also removes the task from the Priority List (`removed += id`).
2. Separator, then **Remove from list**: hides the task from the Priority List (`removed`).

**Link menu** (`LinkMenu.jsx`, VM `v.lkm` = `eE`, `TMB:2988-3051`): **Edit** (inline edit), **Copy link** (copies the URL; `copied` is set but the label is unchanged), separator, **Delete** (removes the link, then Undo toast "Link deleted").

#### 2.8 Sprint and Outcome fields (`TaskPlanningFields.jsx`; `sprints.js:678-760`)

**Sprint** (`taskSprintVals`)
- Shown when a sprint is active or the task belongs to a sprint.
- Value:
  - The active sprint, if the task is in it.
  - "Out of sprint", if there is an active sprint, the task is in none, and either it is marked `outOfSprint` or it is open and its start/due dates overlap the sprint (`inSprintDates`).
  - Otherwise the label is the task's other sprint name, or "Empty".
- Options: only the active sprint and "Out of sprint". You cannot clear the sprint or pick an upcoming sprint here.
- Editable when there is an active sprint, the task is not read-only, and `canMoveTask` passes.
- Choosing Out of sprint deletes `sprintId` and sets `outOfSprint = active.id`.

**Outcome** (`taskOutcomeVals`)
- Shown only for top-level tasks that are in a sprint. Values Yes / No; Yes sets `outcome:true`, No deletes it.
- Read-only once the sprint is completed (`status === "done"`).

Rendering: a `SelectMenu` when editable, otherwise plain text.

#### 2.9 Links (create dialog and detail) (`_b` add, `Yb` edit/menu, `Fb` display, `vl` validation; `TMB:2714-2986`)

- **Add**: "Add link" opens an inline form with "Paste link" (URL, autofocus) and "Name (optional)", plus **Cancel** and **Add link**. Enter adds and Escape closes. Only one add form is open at a time (`lkOpen` = `"ct"` or `"dt:<id>"`).
- **Validation** (`vl`, `TMB:2714`):
  - `https://` is added when no scheme is given.
  - The URL must match `^https?://host(.tld)+(/path)?` with no spaces.
  - While invalid, the border turns amber and the hint reads "This does not look like a link yet.". Add is disabled.
- **Display** (`Fb`, `TMB:2729`):
  - Google Drive/Docs/Sheets/Slides links are titled "Google Doc", "Google Sheet", "Google Slides" or "Google Drive file", with host "Google Drive" and a green icon.
  - Image URLs (`.png`, `.jpg`, `.gif`, `.webp`, `.svg`, `.avif`, or imgur / ibb / cloudinary hosts) use the decoded file name as title, with an amber icon.
  - Figma links are titled "Figma file", with a purple icon.
  - Anything else uses the host name (without `www.`).
  - A user-supplied name overrides the title.
  - Cards open in a new tab (`noopener noreferrer`).
- **Edit** (from the link menu): inline URL and name fields with **Cancel** / **Save**, validated the same way. Enter saves, Escape cancels.
- **Delete**: via the menu. The Undo toast restores the link at its original index (`history.js putBack`).
- Unsaved add or edit forms are treated as dirty by DraftManager (prompt to save).
- No history event is recorded for links.

#### 2.10 Task attachments (`TaskAttachments.jsx`; `src/lib/attachments.js`)

- Section "Attachments" with a count, a list of file cards, a hidden `<input type=file multiple>` and an **Attach file** button (disabled when read-only).
- **Kind icon** (`attachmentKind`): image (purple), PDF (red, by MIME type or `.pdf` extension), otherwise a generic file (blue). Each card shows the name and size label ("820 KB", "1.4 MB").
- **Storage (demo only)**:
  - Files of at most 1 MB (`ATTACHMENT_INLINE_LIMIT`) are kept as data URLs and download when clicked (`download=name`).
  - Larger files keep only the name and size, are not clickable, and show the tooltip "Too large to keep in the demo".
- There is no file count limit and no type restriction.
- Remove (×, "Remove <name>") deletes the file; the Undo toast reads "Attachment deleted".
- Adding a file records the history event "attached <name>".
- Fields stored: `{id, name, size, type, url, addedBy, addedOn}` (`attachmentViewModel`, `attachments.js:~437`).

#### 2.11 Text drafts and unsaved changes (`src/model/drafts.js`)

**Task text fields** (`name`, `desc`, `blockNote`; notes use the same mechanism)
- Edits are held in `state.textDrafts["<taskId>:<field>"] = {id, kind, field, value, base, by, editedAt}` (`editText`).
- A draft is committed on blur or **30 s after the last keystroke** (`commitText`). Pending timers resume after a reload (`resume`).
- Commit fails, and the draft is kept, when:
  - the task is gone or no longer editable: "This task is no longer available to edit.";
  - the name is blank: "Task name cannot be empty.";
  - someone else changed the field since the draft started: "Someone changed this field while you were editing. Your draft is kept; discard it to use the latest version."
- Drafts typed by another account, or for a deleted task, are dropped silently (`isLive`).
- Exact sequence (drafts.js:195-326): every keystroke stores the draft and restarts a 30 s timer; a value equal to the saved one deletes the draft. Commit compares the stored value with the draft's `base`; if it changed and differs from the draft, commit fails with the "Someone changed this field…" error and keeps the draft. A successful note commit also stamps `updated` / `updatedAt` ("Edited just now") and `formatted: true`; it does not reorder notes.
- **Part D changes this for notes and task descriptions** (open decisions 26-28).

**Leave guard** (`DraftManager.sources` / `dirty` / `save` / `discard`; `resolveLeaveRequest`)
- Navigation keys (`NAVIGATION_KEYS`, for example `detailId` or `page`) trigger an unsaved-changes prompt when any source is dirty.
- Dirty sources include: text drafts, the `_ct` / `_mtnew` / `_new` drafts, the subtask name, link add/edit forms, comment edit, Log time, time entry edit, inline rename, timesheet cell, space/project create, the status editor, project share, sidebar add, space rename, and registered editors (for example the estimate editor).
- Save runs each source up to 5 passes. Failure messages: "Complete the required fields before saving, or stay here to finish editing." / "Changes couldn’t be saved. Stay here and retry, or discard the remaining changes."
- Discard clears all drafts.
- Unsent comments are never part of this prompt (`keepCommentDrafts`).

#### 2.12 Task history / Activity (`src/model/history.js:202-437`; recorded in `TM.setState`, `TM:~1515-1535`)

- **Stored as** `taskActivity[taskId] = [{id, at(ms), who, type, from, to, sub?, repeat?}]`, oldest first.
- **Limits**: at most 200 events per task (`MAX_TASK_ACTIVITY`) and 5,000 overall (`MAX_ACTIVITY`). Once over 5,000, events are trimmed to the newest 4,500.
- **Recorded events**:
  - Field changes: `status`, `assignee`, `pm`, `due`, `start`, `priority`, `name`.
  - `project` move (by project id; renaming a project is not a move).
  - `subtask` (added) and `subdone`, both recorded on the parent.
  - `time`, for each new log entry.
  - `attach`, for each new attachment.
  - `repeat` and `created` (repeat copy).
- **Not recorded**: description, department, estimate, links, block note, sprint, outcome, attachment removal, and task creation. Creation is shown from `taskMetadata` instead.
- Undo and Trash restores record nothing.
- **Display text** (`describeActivity`, `history.js:361`):
  - "completed this task", "reopened this task", "changed status from X to Y"
  - "assigned this task to P", "removed the assignee", "changed the assignee from A to B"
  - "set the manager to …", "removed the manager", "changed the manager from … to …"
  - The same three forms for due date, start date and priority
  - "renamed this task to “X”"
  - "moved this task from A to B": a project the reader cannot open is named "another project"
  - "added subtask “X”", "completed subtask “X”"
  - "logged 1h 30m", "attached file.pdf"
  - "repeated this task · next due <date>" (or "Repeated …" when done by the system)
  - "Created as the next time of a repeating task"
- Unknown statuses display as "Previous status"; unknown people as "Former member" (`TM:2310-2321`).

#### 2.13 Statuses (`src/model/statuses.js`; `StatusEditorDialog.jsx`, VM `v.sed` = `TN`, `TMB:11730-12190`)

**Categories** (`STATUS_GROUPS`)
- **Not started** (tip: "Work that hasn't started yet. New tasks start in To Do."): can add statuses.
- **Active** (tip: "Work that is under way."): can add statuses.
- **Done** (id `closed`, tip: "When a task is in this status, it is done and counts as completed."): cannot add statuses. Only Complete (`done`) lives here.

**Built-in statuses** (`DEFAULT_STATUSES`, `TMB:1818-1849`)
- To Do (`todo`, grey), In Progress (`progress`, blue), In Review (`review`, amber), Blocked (`blocked`, red), Complete (`done`, green).
- `todo` and `done` are **locked**: they cannot be moved or deleted. Their lock tooltips read "Always first: new tasks start here" and "Always last: a task here is closed".
- `progress`, `review` and `blocked` are built-in: they can be renamed, recoloured and reordered, but not deleted.
- Custom statuses can be renamed, recoloured, reordered and deleted.
- Unknown or legacy categories are treated as Active. Saved data that called Complete "Done" is renamed (`normalizeStatus`).
- Lists are always sorted by category, with To Do first (`sortStatuses`). `migrateStatuses` upgrades the workspace (`globalSt`) and every space and project list.

**Inheritance**: workspace (`globalSt`) → space (`space.statuses`) → folder (`folder.statuses`) → project (`project.statuses`). `getStatusList(projectName)` returns the effective list (`TM:631`).

**Editor** (title "Task statuses")
- **Info note** depends on scope (`TN`, `TMB:~11884`):
  - Workspace: "Every space, folder and project uses these statuses, unless it sets its own."
  - Space: "Every project in X uses these statuses, unless a folder or project sets its own."
  - Folder: "Every project in X uses these statuses, unless a project sets its own."
  - Project: "Statuses for X."
  - Every note ends with "Tasks move from Not started through Active to Done: a task in Complete is done. Drag to change the order within a group."
- One section per category. Each row has a drag handle ("Drag to reorder", also ↑/↓ keys; disabled when the group has fewer than 2 movable rows), a colour swatch ("Change color"), a name input and Remove (or a lock icon).
- **Reordering** works only within one category and never involves locked statuses (`Rh`).
- **Add status** per category: a colour swatch, input "New status name", **Add** (disabled while blank) and cancel. Enter adds; Escape closes the add row. The new status goes at the end of its category. Its default colour cycles through 8 swatches.
- **Colour popover** "Color": team colour swatches plus a native "Custom color" picker.
- **Inherit button** (not on the workspace list): "Use the default statuses instead" (space), "Use the folder's statuses instead" (project in a folder), or "Use the space's statuses instead". Saving after that deletes the scope's own list.
- **Save** is disabled while any name is blank.
- **Effect of saving**: every task in an affected project (projects without their own list, or for the workspace list also tasks with no project) whose status is no longer in the list is **reset to To Do** (`TMB:~12140-12152`).
- **Entry points**: Settings (`editGst`, workspace list, `TMB:~10450`), the workspace/sidebar menu `gsmenu` (`TMB:~11080`), and the Space/Folder/Project menu "statuses" (`TMB:~11300`, SpaceMenu). Owners and managers only.
- **Status integrity in `TM.setState`** (`TM:~1336-1345`): a new or moved task whose status is not in its project's list becomes To Do. Any other change to an unknown status is reverted (for example a board drop on My Tasks).

#### 2.14 Notifications and follow triggered by task changes (summary; full details in the Inbox inventory)

**Notifications** (`TM.setState`, `TM:~1347-1368`, using `c(to, type, taskId, text)`):
- `assign`: "assigned this task to you", sent to a new assignee (not on restore).
- `status`: "changed status to <name>", sent to the assignee and the manager.
- `due`: "set the due date to <date>" / "removed the due date", sent to the assignee.
- Comments: a mention, else a reply, else a comment on your task (one notification per person).
- Nobody is notified about their own actions. Each person's Settings → Notifications choices are respected.

**Follow**: the per-person `followed[taskId]` map exists (`defaults.js:46-47`). `TM.setState` enforces who may add or remove followers (`TM:~1065-1125`), and `permissions.js:246` mentions a "followers bell". **No component renders a Follow item or a followers bell**, so it is not reachable from the UI.

#### 2.15 `src/lib/tasks.js` helpers

| Helper | Line | What it does |
|---|---|---|
| `todayIso` | 1 | Today as an ISO date. |
| `compareByDue` | 6 | Sorts by due date + time; tasks with no due date go last. |
| `weekStartIso` | 18 | The Monday of the current week. |
| `parseDurationMinutes` | 24 | Accepts "1h 30m", "45m", "1.5h", "1h 2m 30s" or a bare number (hours). Returns 0 when invalid. |
| `skipWeekend`, `repeatAnchor`, `nextRepeat`, `nextRepeatDate`, `normalizeRepeat` | 48, 63, 78, 95, 99 | Repeat logic (see 2.5). |
| `taskStatsFor(tasks, uid)` | 130 | Top-level, non-draft tasks assigned to the user: `open`, `today`, `overdue`, and `done` (completed this week, by `completedAt`, falling back to `due`). |

#### 2.16 Undo toast for task deletions (`history.js:5-200`; `TM.undoToast`, `TM:1613`)

- The toast lasts **6 s** (`TOAST_MS`). It is local to the tab and never saved.
- **Texts**: "Task deleted", "Subtask deleted", "Comment(s) deleted", "Time entry/entries deleted", "Link(s) deleted", "Attachment(s) deleted", or "N items deleted" when the change mixes types.
- **Undo** restores Trash entries, including their Priority List order (`reorderRestored`). For list items it puts back the removed items, and items edited in the same change, at their original positions (`putBack`).
- `Mod+Z` triggers Undo while the toast is visible.

#### Uncertainties (Tasks)

1. **Follow task / followers bell**: there is state (`followed`) and permission logic, but no UI entry point. It is unclear whether this is unfinished or deliberately removed.
2. **Task-level likes**: only comments can be liked. Neither the task nor its VM has a like control, so if the requirement is "likes on tasks", it is missing.
3. **No checklist feature exists**. Subtasks are the only to-do breakdown.
4. **Favourites and full screen in Task detail**: `dt.toggleFav`, `favLabel`, `toggleFull`, `clearDates` and `openParent` exist in the VM (`TMB:3395, 3639, 4000-4065`) but are not rendered. It is unclear whether favouriting a task is a required feature and where it should appear.
5. **"Copy link" feedback**: the Subtask menu and Link menu set `menu.copied`, but their label stays "Copy link". Notes and comment menus switch to "Link copied". This looks like a missed feedback state.
6. **Delete without confirmation**: tasks and subtasks (including whole subtrees) are deleted at once, with only a 6-second Undo, then the Trash. Confirm this is intended.
7. **Edit permissions are identical for every role** that can open the project (a guest can delete, move or rename any task in a shared project). The README says guests have "the same abilities as a member", which matches, but it is worth confirming.
8. **Sprint field** cannot clear a sprint or assign an upcoming sprint (only the active sprint or Out of sprint). Upcoming planning happens on the Sprints page only. The README says this is intentional.
9. **History gaps**: changes to description, department, estimate, links, block note, sprint and outcome are not recorded. Confirm whether the rebuild should log them.
10. **Attachments are demo-only**: files over 1 MB are kept as metadata only, with no real storage, no size or type limits, and no virus scanning. The rebuild stores files for real; limits are an open decision.
11. **Project identity**: tasks store `project` by **name**, with `projectId` added later. The rebuild keys on the id. Several lookups (`projectOfTask`, the status editor's `B.name === s.pn`) depend on names.
12. **Subtask quick-add** always sets `pm = me` (`TMB:3712`), whatever the parent's manager is. The create dialog defaults `pm` to the creator too. Confirm this is intended.
13. **Status reset on save**: removing a status silently moves its tasks to To Do, with no warning in the editor.
14. **Priority options are fixed** (Urgent/High/Medium/Normal/Low) and cannot be configured. Only the default priority (`set.defPrio`) can be set.
15. `nextId` is still incremented on create (`TMB:6703, 3735`), a legacy counter, although ids come from `createId()`.


---

### 3. Comments, rich text, Inbox, Notes

Paths are relative to `src/`. "Base" = `model/TaskyModelBase.js`, "Model" = `model/TaskyModel.js` (subclass that post-processes `renderVals()` and wraps `setState`).

---

#### 3.1 Task comments (data model)

- Storage: `state.taskComments = { [taskId]: [comment] }`. A comment is
  `{ id, who (uid), time ("Just now" fallback label), createdAt (ms), text (sanitized rich HTML or ""), replyTo?, attachments?, edited? }`.
  - Created by `Wb()` Base:3308-3346 (task detail) and `zN()` Base:12495-12534 (inbox thread). Both write `who`, `time:"Just now"`, `text`, optional `replyTo`, optional `attachments`; `id` + `createdAt` are added in `Model.setState` (Model:1463-1493, only when `props.enforceAccess`). Older saved comments get ids on load (`withCommentIds`, demo/DemoStore.js:130-145).
- Likes: `state.commentReactions = { [taskId]: [{ id: "<commentId>~<uid>", commentId, uid }] }` (Model:2235-2292). A legacy per-browser `state.likes` map (`Ml()`, Base:747-773, keyed `t:<taskId>:<index>`/`n:<noteId>:<index>`) is still computed but overridden by the Model's reaction-based values (Model:2296-2300, 2361-2365).
- Inbox threads: `state.threads = { [notificationId]: taskComments[note.taskId] }` — derived, never saved (DemoStore.js:147-160, 196-201). Writing to a thread is converted into a write to `taskComments[taskId]` in `Model.setState` (Model:943-955), so **replying in the Inbox = commenting on the task**; threads are rebuilt after every comment change (Model:1490-1492).
- Per-composer unsent text: `cDraft` (task), `ibDraft` (inbox); kept per task/thread in `cDrafts["<scope>:<id>"]` by `keepCommentDrafts` (model/drafts.js:125-143) so switching tasks keeps each draft. Composer files: `cmFiles["task:<id>"|"thread:<notificationId>"]` (Model:2463-2511). `hasCommentDrafts` (drafts.js:146-150) feeds the unsaved-changes prompt.
- Reply-in-progress: `cReply = { scope: "task"|"thread", key, id }` (Model:2371-2385); cleared when that task/thread closes (Model:1553-1561) or the reply is sent.

#### 3.2 Writing a comment

- UI: Task detail Activity panel composer `RichTextEditor data-rte="dt-comment"` placeholder **"Write a comment…"**, aria "Write a comment" (components/views/TaskDetailView.jsx:1768-1784), send button **"Comment"** (TaskDetailView.jsx:~1820-1829). Inbox thread composer `data-rte="ib-reply"` placeholder **"Reply to {first name}…"** (Base:12591), button **"Reply"** (components/views/InboxView.jsx:736-800). Toolbar row: "+" **Format text** button (opens rich-text toolbar, `cf.openMenuDt/openMenuIb`, Base:2855-2883), paperclip **Attach file** (`ComposerAttachButton`, components/shared/CommentAttachments.jsx:293-322), hint **"Shift + Enter for new line"**.
- Keyboard: Enter sends, Shift+Enter newline; ignored during IME composition (`isComposing`/keyCode 229) (Base:4040-4051, 12598-12609). Global shortcut **M = "Write a comment"** (lib/shortcuts.js:110).
- Validation: sent only if text is non-empty (`isRichTextEmpty`) **or** there are pending files (Base:3314, 12501). Text is normalised with `toRichHtml` (markdown → HTML, sanitized). Send button colour reflects emptiness (`sendBg` #9CC7EA vs #0070C9, Model:2509).
- After send: draft cleared, composer files cleared, reply cleared; view auto-scrolls to bottom (TaskDetailView.jsx:154-157, InboxView.jsx:12-40).
- Permission: `canComment(taskId) = !readOnly` where readOnly = person can't `canSeeInProject` the task (Model:2028-2029, 2369). `setState` refuses comment changes on tasks a limited role (member/guest) or a scoped manager can't open (Model:956-982, 1018-1030). The composer's attach button is disabled when `readOnly` (CommentAttachments.jsx:302).
- Activity feed: comments are interleaved with task history lines in time order (`t.dt.feed`, Model:2301-2350); comments without timestamps keep position after the previous one. The panel can be hidden/shown per person (`actHidden`, labels "Hide activity"/"Show activity", Base:3429-3437); on phones a Details | Activity switch with comment count badge (TaskDetailView.jsx:119-128, 384-385). The feed starts with "{name} created this task" + date (Model:2631-2632).
- Comment timestamp: relative ("5 minutes ago"… "Just now"), tooltip with full date/time in the person's format (`commentTime`/`relativeTime`, model/permissions.js:682-720). Edited comments show " · Edited" (Base:578).

#### 3.3 Comment ⋯ menu (CommentMenu)

- Entry: "Comment options" ⋯ button on each comment (TaskDetailView.jsx:1668; InboxView.jsx:636-639), handler `openMenu` (Base:633-660) positions a 200px popover; second click closes. Menu: components/views/CommentMenu.jsx.
- Items (verbatim, in order):
  1. **Reply** (aria "Reply to this comment") — only if `canReply` (comment has id and person can comment) (CommentMenu.jsx:23-45; Model:2527-2534).
  2. **Copy link** → changes to **"Link copied"** for 900ms then menu closes (Base:673-697). Link = current URL with search stripped and hash `#comment-{task|thread}-{key}-{index}` (`buildCommentLink`, model/links.js:1-23).
  3. **Edit comment** — only the author (`canEdit = who === me`, Base:666, 671).
  4. divider + **Delete comment** (danger) — author, or anyone who is not member/guest (i.e. owner/manager can delete anyone's) (`canDel`, Base:672; `fe` = member||guest, Base:319). No confirmation; Undo toast "Comment deleted"/"Comments deleted" (model/history.js:107-121; CommentMenu.jsx:120).
- Keyboard: `useMenuKeys` arrow navigation/Escape (CommentMenu.jsx:5-6).
- Opening a comment link: `#comment-task-<id>-<n>` opens the task (page mytasks) and `#comment-thread-<id>-<n>` opens the inbox item (Model:154-168); on phones it opens on the Activity tab (TaskDetailView.jsx:126).
- Comments are addressed by id where possible (`cmIx`/`isCm`, Base:550-563) so edits/menus survive concurrent deletions.

#### 3.4 Editing a comment

- `edit` puts `cmEdit = { scope, key, ix, cid, text }` (Base:698-720). Inline `RichTextEditor` aria "Edit comment", autofocus, @mentions enabled, buttons **Cancel** / **Save** (TaskDetailView.jsx:1685-1720; InboxView.jsx:664-680). Escape cancels (`editKey`, Base:624-632).
- Save rules (Base:587-615): if the comment was deleted meanwhile → just closes. Empty text allowed only if the comment has attachments (text becomes ""). Only the author can save; sets `edited: true`.

#### 3.5 Replies (CommentReply.jsx, lib/commentReplies.js)

- Start reply: round **Reply** button next to Like (hover, always on touch; `ReplyButton`, CommentReply.jsx:55-70) or ⋯ → Reply. Sets `cReply` and focuses the composer caret-at-end (`focusComposer`, commentReplies.js:38-51).
- Composer shows **"Replying to {name}"** + one-line snippet + ✕ **Cancel reply** (`ReplyBar`, CommentReply.jsx:73-108, aria-live polite). Escape in an *empty* composer cancels the reply (Model:2435-2444).
- Sent reply stores `replyTo` only if the target still exists (Base:3317-3325).
- Rendering: quote above reply `ReplyQuote` (CommentReply.jsx:24-52): "{who}: {snippet}" button (tooltip "Show original comment", aria "Go to {who}'s comment") which scrolls + flashes the original (`flashComment`, commentReplies.js:19-30, css class `zt-comment-flash`). If deleted: **"Original comment was deleted"**.
- Snippet: plain text, whitespace collapsed, max 90 chars with "…"; "Image" if only an image; else attachment name or "{n} files" (commentReplies.js:4-16).
- Flat thread (no nesting); any number of replies to any comment.

#### 3.6 Likes / reactions

- One reaction type (Like, thumbs-up icon). Button shows count or "Like"; liked state amber stroke (Model:2252-2292; TaskDetailView.jsx:~1736; InboxView.jsx:703-706).
- Toggle adds/removes `{commentId~uid}`. aria "Like"/"Unlike" + ". Liked by you, Amina Rahman and 2 others" (more than 3 names → first 2 + "N others"), tooltip = liked-by text (Model:2213-2233).
- Permission: members/guests may only change their own reaction and only on tasks they can open (Model:1033-1049); scoped managers same task check (Model:971-981). Comments without an id can't be liked (Model:2269).

#### 3.7 Comment attachments (CommentAttachments.jsx)

- Add: paperclip (multi-file input) or drop/paste non-image files into the composer editor (editor dispatches `zt-rte-files`, caught by `ComposerFiles`, CommentAttachments.jsx:328-337). Images dropped/pasted go **inline into the text** instead (see 3.9).
- Pending files list under editor (role list "Attached files"): thumbnail (images with data URL) or kind icon (image/pdf/file), name, size label, ✕ "Remove {name}" (CommentAttachments.jsx:338-386). Files over the inline limit show tooltip **"Too large to keep in the demo"**.
- Records: `{ id, name, size, type, url (data URL or ""), addedOn }` (`readAttachments`, lib/attachments.js:134-147; Model:2487-2494).
- Sent comment: images as 96×72 thumbnails opening the lightbox; others as cards that download (`<a download>`), or a non-clickable card if no URL (CommentAttachments.jsx:393-448).
- A comment can be files only (no text). Notification text for those: "Attached {name}" / "Attached {n} files" / "Shared an image" (Model:1398-1405).

#### 3.8 Attachment limits (lib/attachments.js)

- `ATTACHMENT_INLINE_LIMIT = 1 MiB` (attachments.js:8): files ≤ 1 MiB stored as data URL; larger keep only name/size (no download) — demo storage constraint.
- `fileSizeLabel`: B / KB (rounded) / MB (1 decimal, trailing .0 dropped) (attachments.js:11-16).
- Inline images (`readInlineImage`, attachments.js:44-95): only png/jpeg/gif/webp files; scaled to max width 1200px (`INLINE_IMAGE_MAX_WIDTH`). PNG and GIF are re-encoded as PNG (a GIF loses its animation) and kept if the data URL is ≤ 400 × 1024 characters; otherwise, and for JPEG/WebP, JPEG quality 0.85 on a white background. Up to 4 tries, shrinking ×0.7 each time, until the data URL is ≤ 1 MiB characters; else the image is dropped (""). The limits are on data-URL length, not file bytes. They are browser-storage stand-ins (open decision on real limits).
- `attachmentKind`: image/*, pdf (type or .pdf), file (attachments.js:98-102).
- No count limit, no type allow-list for file attachments, no virus scan, no total quota.

#### 3.9 Rich text editor (RichTextEditor.jsx, lib/richText.js, lib/richTextBehavior.js)

Used by: task comment + inbox reply composers, comment edit (task and inbox), task description (detail and create dialog), block reason, note composer/editor. The editor's `data-rte` is its `id`, else its `data-rte` prop, else `"editor"` (RichTextEditor.jsx:224), so the values are `dt-comment`, `ib-reply`, `note-composer`, `note-editor`, `zt-desc` (task description), `zt-block` / `zt-ct-block` (block reason) and `editor`. A read-only editor has no `data-rte`, so the global toolbar, slash menu and shortcuts skip it.

**Where each feature is on** (TaskDetailView.jsx:921-951, 1688-1696, 1767-1776; InboxView.jsx:658-666, 736-744; NoteEditorDialog.jsx:68-78; NotesView.jsx:145-153; CreateTaskDialog.jsx:132-138, 373-380):

| Editor | @mentions | Enter sends | Toolbar / slash / markdown / images | Saves |
|---|---|---|---|---|
| Comment composer, inbox reply | yes (`mentions` prop) | yes (Shift+Enter = newline) | yes | on send |
| Comment edit | yes | no (Enter = new line; Escape cancels, Base:624-632) | yes | on **Save** |
| Task description (`zt-desc`) | **no** | no | yes | draft, committed on blur or 30 s (A §2.11) |
| Block reason (`zt-block`) | no | no | yes | draft, committed on blur or 30 s |
| Note editor (`note-editor`) | **no** | no | yes | draft, committed on blur or 30 s |
| Note composer (`note-composer`) | no | no | yes | when the composer closes with content |

**Editor element** (RichTextEditor.jsx:13-288): a `contentEditable` div, `role="textbox"`, `aria-multiline`, `aria-label` from the prop or the placeholder (or "Rich text"), placeholder shown through `data-placeholder` and the `is-empty` class. With `autoFocus` it focuses and puts the caret at the end when its `editorKey` changes (:43-58). On every input it sanitises the DOM, emits `""` when nothing visible is left (only text, `<img>` or `<hr>` count) and wraps tag-less text in `<p>` (:122-153). **A new value from outside is not applied while the editor has focus**, unless it is empty (:59-68); this is how the prototype avoids clobbering your typing, and it is why Part D changes behaviour.

**Storage format**: sanitized HTML (`sanitizeRichHtml`, richText.js:25-122). Allowed tags: p, h1-h4, ul, ol, li, blockquote, pre, code, hr, b/strong, i/em, u, s/strike/del, a, br, span (mention chips only, others unwrapped), img. Attributes: `data-align` (center|right) and `data-indent` (1-6) on block tags (p, h1-h4, ul, ol, li, blockquote, pre: `ALIGNABLE_TAGS`, richText.js:308-319); a mention chip keeps only `data-mention-uid` (`[\w-]{1,128}`), `contenteditable="false"` and `class="zt-mention"`; no `style`, no other classes; `ul.zt-check` (checklist) with `li[data-done]`; links forced `target=_blank rel=noopener noreferrer`, only http/https/mailto (`safeUrl`, richText.js:3-10); images only `data:image/(png|jpeg|gif|webp);base64` or `https:` (`safeImageSrc`, 14-23), alt ≤200 chars, width/height ≤4 digits. `div`→`p`.
- Plain text (no tags) is treated as Markdown (`markdownToHtml`, richText.js:145-206): ``` fences, # to #### headings, ---/*** hr, > quote, `[ ]`/`[x]` checklist, -/* bullets, 1. numbered, inline `code`, [text](url), bare URLs autolinked, **bold**, *italic*, ~~strike~~.
- Empty = no visible text and no img/hr (`isRichTextEmpty`, richText.js:287-295).
- Render: `RichText` memoized `dangerouslySetInnerHTML` of `toRichHtml` (components/shared/RichText.jsx).
- Note: the sanitiser allows `https:` images, but paste and drop strip every non-`data:` image (below), so in practice only embedded images get in. An `https:` image can only come from stored data.

**Formatting toolbar** (floating over a text selection, or pinned to a "+" button; role toolbar "Text formatting", richTextBehavior.js:906-1000, 1686-1709):
- **Turn into** dropdown: Text (Ctrl+Alt+0), Heading 1-4 (Ctrl+Alt+1..4), | Code block (Ctrl+Alt+C), Quote (Ctrl+Shift+.) (richTextBehavior.js:864-876).
- **Bold · Ctrl+B**, **Italic · Ctrl+I**, **Underline · Ctrl+U**, **Strikethrough**, **Inline code**.
- **Lists** dropdown: Bulleted list (Ctrl+Shift+8), Numbered list (Ctrl+Shift+7), Checklist (Ctrl+Shift+9) (877-884).
- **Alignment and indent** dropdown: Align left/center/right (Ctrl+Shift+L/E/R), Increase indent (Tab), Decrease indent (Shift+Tab) (885-895).
- **Link · Ctrl+K** (popup with "Paste or type a link" input, line 1533), **Divider**, **Insert image** (file picker).
- Shortcut labels adapt to Mac (⌘⌥⇧) (852-862). Pinned toolbar is keyboard navigable (Tab/arrows/Home/End/Escape) (916-1000).
- Strikethrough, Inline code, Divider and Insert image have **no** keyboard shortcut. The link popup has an input (placeholder "Paste or type a link", aria "Link address"), **Apply**, and **Remove link** when editing an existing link (1533-1537).
- Key handling (1960-2090): Ctrl/⌘+B/I/U toggle marks; Ctrl/⌘+Alt+0-4 and +C set the block (matched on `event.code`, so it works on any keyboard layout); Ctrl/⌘+Shift+7/8/9/./L/E/R lists, quote and alignment; Ctrl/⌘+K opens the link popup, or edits the link at the caret instead of nesting a new one. **Tab indents only inside a list item or an already-indented line** (max 6 levels); elsewhere Tab moves focus out of the editor as usual. Ctrl/⌘+Z and Ctrl/⌘+Y (or Ctrl/⌘+Shift+Z) undo/redo alignment, indent and checklist ticks from the editor's own stack (657-720, 1964-1979); all other undo is the browser's native undo.

**Slash menu**: "/" at line start or after a space; filter by typing; items Text, Heading 1-3, Bulleted list, Numbered list, Checklist, Quote, Code block, Divider, Image, Link; arrows/Enter/Tab/Escape (richTextBehavior.js:3080-3110, 3367-3390).

**Markdown autoformat on Space** at line start: `#`..`####`→H1-H4, `-`/`*`→bullets, `1.`→numbered, `>`→quote, `[]`/`[ ]`→checklist (richTextBehavior.js:2093-2130). Enter after ```` ``` ```` → code block, after `---` → divider (2158-2200). Enter on empty list item/quote exits it; code-block Enter inserts newline (Ctrl+Enter exits) (2214-2310).
- Checklist items toggle done by clicking the checkbox area (first 24px) in editors (2318-2332). Attribute changes (align/indent/ticks) have their own undo/redo stack (657-720).

**Link card**: hovering a link (or caret entering by keyboard) shows its address with **Open** and **Copy**, plus **Edit** and **Remove link** in editors; plain click on a link in an editor opens it (richTextBehavior.js:2577-2830, 3061-3078).

**Paste / drop** (2338-2505): in a code block or inline code it's plain text (inline code collapses newlines to spaces); pasted HTML is sanitized, web images dropped, embedded data-URL images kept if ≤ 1 MiB characters; pasted plain text is parsed as Markdown (`markdownToHtml`); a single resulting paragraph pastes inline into the current line; pasted image files (screenshots) inserted inline via `readInlineImage`; other files → `zt-rte-files` (comment composers attach them; elsewhere ignored). Dropped image files go in at drop point.

**@mentions** (RichTextEditor.jsx:69-212; lib/mentions.js) — **comment editors only**; task descriptions and notes get no mention list (no `mentions` prop):
- Trigger: `@` at start/after space or "(" followed by up to 60 letters/digits/`_.-` (`findMentionQuery`, mentions.js:3-13). Candidate list = up to 8 people with uid, status active, name or email containing the query (`filterMentionPeople`, 15-23), drawn from `mentionPeople` = active members of the task's project (Model:2633-2635 task; 2765-2769 inbox).
- Listbox "Mention a workspace member", avatar/initial + name; ArrowUp/Down, Enter/Tab insert, Escape close; inserted as non-editable chip `<span data-mention-uid class="zt-mention">@Name</span>&nbsp;` via execCommand (undoable).
- Detection for notifications (`mentionedPeople`, mentions.js:28-50): chips by uid **or** typed "@Word" matching any word of a person's name (case-insensitive, outside chips/images).

**Image lightbox** (components/ImageLightbox.jsx): clicking any `.zt-rich img` (not inside a link) or `[data-lightbox]` thumbnail opens a full-size viewer with **Download** and **Close**; Escape/outside click closes; focus trapped/returned.

---

#### 3.10 Notifications (generation & delivery)

Generated only in `Model.setState` via `c(to, kind, taskId, text, source)` (Model:1225-1277). Rules:
- Never for: app-made changes (`repeatCatchUp`), Undo restores, self, unknown/inactive people, or if recipient's `profiles[to].notif[kind] === false` (defaults `DEFAULT_SETTINGS.notif`, model/defaults.js:139-147: assign, mention, comment, like, due = true; status, digest = false).
- Record: `{ id, kind: "comment"|"task", taskId, who, createdAt, day:"Today", time, pre, hl, hlDate?, post }`; comment text clipped to 140 chars.
- Queued in `state.pendingNotes[uid]` (newest first, max 100 per person) (Model:1274-1275) and delivered into the recipient's `notes` the next time they open/switch to the workspace (demo/DemoStore.js:939-947). Inbox keeps newest 200 + all unread (`MAX_NOTES`, DemoStore.js:162-178). Others' pending queues are hidden from scoped users (model/permissions.js:241-244).

| Trigger | Kind setting | Recipient(s) | Text |
|---|---|---|---|
| Task created with assignee / assignee changed (not trash restore) | `assign` | new assignee | "assigned this task to you" (Model:1350-1352) |
| Status changed | `status` | assignee and task manager (`pm`), deduped | "changed status to **{Status}**" (Model:1353-1360) |
| Due date changed/removed | `due` | assignee | "set the due date to **{date in reader's format}**" / "removed the due date" (Model:1361-1368) |
| New comment @mentions someone | `mention` | each mentioned person | "**mentioned you**: {text}" (Model:1406-1412) |
| New comment is a reply | `comment` | author of the replied comment (unless already notified) | "**replied to your comment**: {text}" (Model:1413-1418) |
| New comment on task | `comment` | assignee and `pm` not yet notified | "{text}" (Model:1419-1425) |

Each person gets at most one notification per comment (mention > reply > comment).

#### 3.11 Settings → Notifications (personal)

- Section "Inbox notifications" with InfoTip "Choose what shows up in your Inbox." (components/views/SettingsView.jsx:1687-1722). Each row is a switch (role switch):
  - **Assigned to me** — "When someone gives you a task."
  - **Mentions** — "When someone @mentions you in a comment."
  - **Likes on my comments** — "When someone likes one of your comments."
  - **Comments on my tasks** — "Comments on tasks you are assigned to or manage."
  - **Due date reminders** — "The morning a task is due, and when it becomes overdue."
  - **Status changes** — "When a task you're assigned to or manage moves to a new status." (off unless explicitly true)
  (Base:10527-10549). Saved into `profiles[uid].notif` via the Settings save bar.
- A `digest` toggle exists in the model (Base:10550-10556) but is not rendered.
- Inbox cannot be hidden from the sidebar (Base:10515-10517).

#### 3.12 Inbox (InboxView.jsx; Base:12227-12658)

- Route `/{ws}/inbox`, item `/{ws}/inbox/{id}` (lib/routes.js:231-232, 290-293). Shortcut **G I** (lib/shortcuts.js:89). Sidebar badge = unread & not cleared count (`inboxCount`, Base:12659-12673).
- Per-person state `nState[id] = { read, cleared }`.
- **Tabs** (role tablist "Inbox view"): **All** (not cleared), **Unread** (with count badge), **Cleared** (Base:12387-12410).
- Toolbar: **Delete all cleared** (only on Cleared tab when any; permanently deletes those notifications, Model:2535-2547), **Mark all as read** (all notifications), **Clear all** (current tab's items; hidden on Cleared tab or when empty) (InboxView.jsx:90-145; Base:12616-12658).
- List grouped by day heading (relative day in person's format) (Base:12283-12291). Row: task name, task status icon (tooltip status label; done = filled), actor avatar/name ("Former member" if unknown), `pre` + highlighted `hl` + `post`, time; read rows dimmed. Hover actions: read/unread toggle (**Mark as read / Mark as unread**), **Clear / Unclear** (Base:12320-12383). Click/Enter/Space opens item and marks read.
- Empty states: All "You're all caught up" / Unread "No unread notifications" — text "New mentions, assignments and updates will show up here."; Cleared "Nothing cleared yet" — "Notifications you clear will show here." (Base:12637-12646).
- **Conversation view** (`cv`, Base:12420-12615): header **Back to Inbox**, **Previous / Next** (within current filtered list), breadcrumb workspace/project/task + status, **Open task** (opens task detail over Inbox), **Mark as unread** (returns to list), **Clear/Unclear** (returns to list). Body = the task's full comment thread (oldest first, auto-scroll to newest), with likes, ⋯ menu, edit, replies, attachments. If a task-kind notification's thread entry is missing, a synthetic message "{who} {pre}{hl}{post}" with highlighted border is shown (Base:12447-12467).
- Guests/scoped users only see notifications of tasks they can see (permissions.js:235).

#### 3.13 Follow / unfollow

- Data only: `followed: { [taskId]: true | { addedBy } }` per account (model/defaults.js:46-47); `setState` validation lets members/guests change only following: self-follow on openable tasks; add others only if active and with project access; remove others only if they added them (Model:1066-1126). Scoping keeps others' `followed` for the "followers bell" (permissions.js:245-260).
- **No UI renders follow/unfollow or a followers bell, and followers receive no notifications** (no "Follow" string in components; `c()` never targets followers). See Uncertainties.

---

#### 3.14 Personal notes (Notes page) — `nb` (Base:5773-6457, Model:2138-2182)

- Route `/{ws}/notes`, note `/{ws}/notes/{id}` (routes.js:233-235, 295-297). Shortcut **N = New note** (opens Notes page composer, or the project's composer on a project Notes tab) (shortcuts.js:77; components/AppRoot.jsx:365-396).
- Data: `state.pnotes` (per account, private): `{ id, title, body (rich HTML), project (project **name**), pinned, color, colorChanged, formatted, updated, updatedLong, updatedAt, ord, sharedWithWorkspace? }` (Base:5873-5888). Display order = `ord` desc; editing does not reorder (draft commit, drafts.js:283-300).
- **Composer** (NotesView.jsx:94-200): collapsed "Take a note…" bar; open: Title input ("Title"), rich body ("Take a note…", `data-rte="note-composer"`), project chip, buttons **Text formats**, **Change color**, **Pin note/Unpin note**, **Add to project**, **Note options**, **Close**. Clicking outside or Close saves if title or body non-empty (`sf`, Base:5863-5893); new note gets project preselected from the current project filter (Base:6100-6113).
- **Cards** (NotesView.jsx:200-360): sections **Pinned** / **Others** (label "Others" only shown when pinned exist), 3 columns re-dealt for narrow screens (NotesView.jsx:12-45); card shows title, body (rich), project chip, edited time (tooltip "Edited {date}"), shared badge; hover actions pin, color, project, options. Click opens editor (except clicking a link inside). Card element id `zt-note-{id}` (flash on create/copy).
- Empty: "Notes you add appear here" / "No notes match your search" (Base:6162-6163).
- **Editor dialog** (components/views/NoteEditorDialog.jsx): modal `aria-label="Edit note"`, 600px wide, top `clamp(16px, 100% - 676px, 120px)`, max height `min(660px, 100% - 32px)`, background = the note colour, z-47 over a `rgba(17,24,39,.28)` backdrop that closes it (:16-29). Title input (placeholder "Title", 20px semibold) with the pin button beside it; an error line (`role="alert"`, red) for draft errors (:63-67); body editor (placeholder and aria "Note", 15px/24px, min height 240px, autofocus with caret at the end, :68-78); footer row with project chip (personal) or "Added by {name}" (project), shared badge and "Edited {relative time}" with tooltip "Edited {date time}" (:79-114; `nu`, Base:5790-5800); bottom bar with Text formats / Change color / Add to project (personal only) / Note options and **Close** (:115-152). In detail: Title, body (`note-editor`), project chip, "Edited {time}" with tooltip, buttons Text formats / Change color / Add to project / Note options / pin / **Close**. Title & body are drafts committed on blur (`drafts.editText/commitText` kind "note", Model:2145-2153); close goes through the unsaved-changes prompt (Model:2154). Closing a note with empty title and body deletes it (Base:6168-6186). Shared notes show the shared badge.
- **Colour popover** (components/NoteColorPopover.jsx): "Note color" — Default #FFFFFF, Coral #FAAFA8, Peach #F39F76, Sand #FFF8B8, Mint #E2F6D3, Sage #B4DDD3, Fog #D4E4ED, Storm #AECCDC, Dusk #D3BFDB, Blossom #F6E2DD, Clay #E9E3D4 (lib/colors.js:16-28); arrow-key navigation; current ring blue.
- **Project menu** (components/views/NoteProjectMenu.jsx): "Add to project": projects grouped by space (checked current), **No project** clears (Base:6427-6456). Tag is by name; renaming a project updates every person's tags (`renamedPersonal`, Base:10654-10664); for guests, tags of projects they can't see are blanked (permissions.js:227-234).
- **⋯ Note options** (components/views/NoteMoreMenu.jsx): **Copy link** (tooltip "Shares the note: anyone in the workspace with the link can view it"; → "Link copied" 900ms) — sets `sharedWithWorkspace: true`, flushes saving, copies `/{ws}/notes/{id}?owner={uid}`; on failure reverts sharing and shows error "The note could not be saved. Retry saving before copying its link." / "Could not copy the note link." (Base:6270-6335). Disabled while sharing or for an empty composer. **Stop sharing** (only when shared; "Its link stops working for others") (Base:6247-6262). **Make a copy** (not for composer): "Copy of {title}" (or untitled), same body/colour/project, unpinned, placed just after the original, flashes (Base:6355-6393). **Delete note** (composer: discards). Deleting a non-empty note creates a Trash entry `type:"note"` and Undo toast "Note deleted" (Model:1428-1442; history.js:99-101).
- Model also computes search (`noteQuery`) and project filter chips ("All notes" + projects used) (Base:5948-5966, 6150-6160) but **NotesView does not render them**.

#### 3.15 Shared note view (SharedNoteDialog.jsx)

- Opening `/notes/{id}?owner={uid}` as someone else resolves the owner's note from shared state (components/TaskyDemo.jsx:255-272): readable only if `sharedWithWorkspace`. The viewer sees the owner's last *committed* text (the owner's open draft is not visible) and, in the prototype, only picks up later changes when the workspace state reloads or merges from another tab. Layout: 600 × 360px section, top 120px, `data-initial-focus="container"` so focus lands on the dialog, not a control; Escape is swallowed so it closes only this dialog (SharedNoteDialog.jsx:13-29). Dialog "Shared note": title (or "Shared note"), **View Only** lock badge, body rendered read-only, **Close** (Escape too). States: "Loading note…", "This note doesn't exist or was deleted.", "This note isn't shared." Dismissal remembered per route (`dismissedSharedNoteRoute`, Model:2174-2182, 938-942).

#### 3.16 Project notes (model/projectNotes.js)

- Project page view switch **Notes / List / Board**; per-person `projTab[pid] = "notes"`; URL `/projects/{id}/notes[/{noteId}]` (projectNotes.js:58, 208-234; routes.js:245-249, 318-327). Switching back to tasks saves the composer.
- Data: `state.projNotes[projectId] = [{ id, title, body, color, pinned, by, createdAt, updatedAt, editedBy }]` — shared with everyone who can open the project, keyed by project id (survives rename/move) (projectNotes.js:15-31).
- Same components as personal notes, differences: no project chip/menu; cards show author avatar ("Added by {name}") and "Edited by {name}, {date}" tooltip; empty text **"Notes added here are shared with everyone on this project"** (projectNotes.js:299-401). Composer state `pnc`, editor `pnEdit`, drafts kind "pnote".
- Permissions: anyone who can open the project adds, edits, pins, recolours, makes copies; **only author, owners and managers delete** (menu hides Delete otherwise) (projectNotes.js:61-62, 488, 571-592). `projectNoteChanges` (91-126) rejects edits in inaccessible projects, deletions by non-authors, and changes to `by`/`createdAt` (spoofing), except notes restored from Trash. Closing an emptied note deletes it only if the user may delete (407-417).
- Copy link: `/projects/{pid}/notes/{id}` — no sharing flag (visible to project members anyway) (489-525). Make a copy: "Copy of …", authored by copier (530-570).
- Delete → Trash `type:"projnote"` with projectId (Model:1443-1456). Deleting a project moves its notes to Trash too (Model:1170-1183). Guests only receive notes of projects they can open (permissions.js:262-265).

---

#### 3.17 Uncertainties / gaps

1. **Follow/unfollow has no UI** and followers get no notifications; README/comments mention "⋯ → Follow task" and a "followers bell" that do not exist in components. Requirement unclear.
2. **"Likes on my comments" notification is never generated** (no `c(…,"like",…)` call); toggle is cosmetic.
3. **"Due date reminders"** description promises morning-of and overdue reminders, but only due-date *changes* notify (Model:1361-1368). No scheduler exists.
4. **Digest** setting exists in defaults/model but has no UI or behaviour.
5. Notification delivery is "next time the person opens the workspace" (demo account switch). That is a prototype limit: in the rebuild new notifications appear live (Part D.5). The 100 pending / 200 inbox caps are prototype choices; confirm whether to keep them.
6. **Mentions can notify people without project access**: typed "@Firstname" matches any active directory person (mentions.js:28-50; Model:1406-1412) though the picker only offers project members.
7. Comment links/anchors use the comment's **index** (`buildCommentLink(...s.ix)`, Base:681; links.js:1-23), so links shift when earlier comments are deleted, though the menu itself is id-based.
8. Thread → taskComments conversion and comment id/createdAt assignment only run when `props.enforceAccess` (Model:943, 1463) — the rebuild always assigns them.
9. Inbox synthetic message for task notifications rarely shows because `threads[id]` is always an array (possibly empty) — likely unintended (Base:12447-12467).
10. Personal note search and project filter chips are computed but not rendered — unclear if intended.
11. Personal notes' project tag is by **name** (with rename propagation), project notes by **id** — inconsistent.
12. Attachments: 1 MiB inline limit and "Too large to keep in the demo" are browser-storage stand-ins (demo-only); file limits, types and scanning are open decisions. Comment attachments can't be removed after sending except by editing? (No UI to remove a sent attachment; editing only changes text.)
13. Shared personal note lookup reads other accounts' private state directly (TaskyDemo.jsx:255-272). The rule to keep: only a note with `sharedWithWorkspace` is readable by others, and only read-only.
14. Legacy `state.likes` / `Ml()` path in Base is dead once Model overrides it.
15. Owners/managers can delete others' comments but not edit them; members/guests can delete only their own — confirm intended.


---

### 4. List views and Dashboard

Abbreviations: `MTV` = `src/components/views/MyTasksView.jsx`, `TMB` = `src/model/TaskyModelBase.js`, `TM` = `src/model/TaskyModel.js`. View-model keys: `v.mt` (task list, built as `tn` at TMB:4714-5770), `v.fl` (filter panel, `fa` at TMB:2215-2603), `v.fp` (row field popover, `Gb` at TMB:4072-4180), `v.pjv` (project Notes/Tasks switch, `projectViewVals` in `src/model/projectNotes.js:208`).

#### 4.1 One component, three pages

`MyTasksView` (MTV:720) renders three pages from the same `v.mt`:

| Page | `n.page` | URL | Saved-pref key (`mtPageKey`, TMB:4726) | Task set (TMB:4790-4803) | Filter state key (TMB:4804, 2039-2047) |
|---|---|---|---|---|---|
| My Tasks | `mytasks` | `/{ws}/my-tasks` | `mytasks` | `Ab` (TMB:1877): every non-draft task where `tt(task)` is true. `tt` = `(assignee || me) === me` (TMB:471), so a task with no assignee counts as yours | `mtFilters` |
| Managed by Me | `managing` | `/{ws}/managed` (`/assigned` is an alias, `src/lib/routes.js:160`) | `managing` | Tasks where `Ke(task)` is true (TMB:474): `pm === me`, an assignee is set, and the assignee is not me. Ids starting `_` are skipped | `mgFilters` |
| Project task list | `project` | `/{ws}/projects/{id}` | `project` | Every non-draft, non-`_` task with `task.project === projName` | `pjFilters` (one object shared by **every** project) |

- `show` (TMB:4721): true on these pages unless a task detail is open over them (`detailId`). On a project page it is forced to false while the project's **Notes** tab is showing (TM:2187-2192).
- Search placeholder (TMB:4715): "Search tasks I manage" / "Search tasks" / "Search my tasks".
- Role behaviour:
  - Guests and scoped members only ever see tasks from projects they can open. `TM.cur()` (TM:221-229) runs `scopeStateToGuest` whenever `enforceAccess && needsScope`, so tasks in other projects are not in state at all.
  - A row is `readOnly` when its project is not accessible (`!canSeeInProject`, TM:2028-2038; `src/model/permissions.js:734`). Read-only rows disable the status, assignee, priority, due and department cells (`disabled={a.readOnly}`, e.g. MTV:1055-1057, 1180, 1203, 1234, 1271) and their board cards can't be dragged.
  - The **Create task** button is hidden and disabled unless `canCreateTask` (MTV:914-929). `canCreateTask` = not a guest, or a guest with at least one shared project (TM:2782).

#### 4.2 Toolbar (MTV:722-935)

Items from left to right:

1. **Notes** button (project pages only) and the **List / Board** view switch (`src/components/shared/ViewSwitch.jsx`). See 4.3.
2. **Group** button (MTV:727-770):
   - It shows the current grouping's short label (`groupLabel`), and its tooltip is "Group tasks". When the grouping isn't the default (Status), the button turns blue (`groupBorder`/`groupBtnBg`, TMB:5516-5520).
   - Pressing ArrowDown or ArrowUp on the button also opens the menu (MTV:739-745).
   - It opens `MyTasksOptionsMenu`. See 4.4.
3. **Filter** icon (MTV:787-816): its aria-label is "Filter tasks" and its tooltip is "Filter". It opens `FilterPanel` (`fa.openPanel`, TMB:2224). When a filter is active, a small **×** appears beside it ("Clear filters", MTV:817-830, `fa.clearAll`).
4. **Subtasks** icon menu (`SubtaskModeMenu`, MTV:10-161). See 4.6.
5. **Show/Hide completed** toggle (MTV:843-870, `toggleDone`, TMB:5610-5621):
   - Its label is "Show completed tasks" or "Hide completed tasks".
   - It flips `status.done` in this page's filter object.
   - The default is hidden (`Ll.status.done = false`, TMB:2018-2025).
6. **Reset all** link (MTV:873-882). Tooltip: "Reset group, filters and subtasks".
   - It shows when any filter is active, completed tasks are shown, the grouping isn't Status, or the subtask mode isn't Collapsed (TMB:5577).
   - It resets the filters including show-completed (`fa.resetAll`, TMB:2589), sets the grouping back to Status, and sets the subtasks back to Collapsed with every per-task toggle cleared (TMB:5578-5585). The search box is **not** cleared.
7. **Search** box (MTV:895-907):
   - It matches a case-insensitive substring of the task **name** only (`n4`, TMB:4780; test at TMB:4830).
   - Typing clears `mtNew` (TMB:5487).
   - `mtQuery` is a single value shared by all three pages.
8. **Create task** button (MTV:910-930): it calls `openCreate`, which opens CreateTaskDialog (covered in another section). On very narrow phones the label shortens to "New".

#### 4.3 View switch: list and board only

- `ViewSwitch.jsx:11-27` offers exactly two views: **List view** and **Board view**. There is **no calendar, table or Gantt view**.
- The choice is saved per page type in `mtView[mtPageKey]` (TMB:5357-5368). Default: list.
- On project pages a separate **Notes** button comes first (`ViewSwitch.jsx:34-56`, tooltip "This project's notes"):
  - Clicking it sets `projTab[pid] = "notes"` (projectNotes.js:216-220).
  - While Notes shows, List and Board are unselected. Clicking either goes back to the tasks and sets `mtView.project` (projectNotes.js:222-232). Any note being written is saved first.
  - `projTab` is per account and per project.

#### 4.4 Grouping and sorting (`MyTasksOptionsMenu.jsx`, TMB:4727-4770, 5401-5530)

**Group by** options (TMB:4727-4742). The label is shown verbatim, and the default carries a "(default)" suffix (MyTasksOptionsMenu.jsx:84-87):

| Option | Hidden on | Group headers |
|---|---|---|
| Status (default) | – | One chip per status in the page's status list. On a project page that is the project's own statuses; elsewhere it is the workspace list plus any status a task uses (`getStatusList`, TM:631; `so`, TMB:1866). Statuses unticked in the filter are dropped. Empty status groups **stay visible** except Complete (`keepEmpty: o.id !== "done"`, TMB:4878) |
| Due date | – | Overdue (red), Today, Upcoming, No due date, Complete. Done tasks always go to Complete (TMB:4884-4912). Empty buckets are hidden |
| Priority | – | Urgent, High, Medium, Normal, Low, No priority, each with a coloured flag (TMB:4913-4928) |
| Assignee | My Tasks | One group per person among the listed tasks. Order: unassigned is put last, me first, then others alphabetically. Labels: "Unassigned", and "Former member" for unknown uids (TMB:4929-4961) |
| Manager | Managed by Me | Same as Assignee, using `pm`. The empty label is "No manager" |
| Department | – | Departments from Settings (`yc`), plus any extra department found on tasks, plus "No department" (TMB:4962-4980) |
| Project | Project page | Every project, plus extras found on tasks, plus "No project". A space-name note sits beside each label (`Wa[o]`, TMB:4981-5001) |

Menu details:

- The menu has a **Reset** link in its header that sets the grouping back to Status (MyTasksOptionsMenu.jsx:58-67).
- Keyboard handling uses `useMenuKeys`: the menu opens on the checked item, and Tab, Escape or picking an item returns focus to the toolbar button (MyTasksOptionsMenu.jsx:15-19).
- Picking a grouping (`mtGroupPick`, TMB:5426-5444) saves it to `mtGroupBy[mtPageKey]`. It also cancels any inline add (`mtAdd`, `mtDraft`, the `_mtnew` placeholder) and clears `mtNew`.

Collapsing groups:

- Each group header is a button (MTV:950-1035) showing a chevron, the title, and the task count. The count includes top-level rows only, not open subtask rows (TMB:5299-5303).
- Collapsed state is kept in `mtClosed` under `draftScopeKey(n, groupKey)` = `"<page>:<key>"` or `"project:<projName>:<key>"` (`src/model/links.js:301`). So it is remembered per page, and per project on project pages.

**Sorting: fixed.**

- Inside every group, tasks are always sorted by due date ascending, with no-due tasks last, and then by priority (Urgent to Low). See `mtCompare` (TMB:4838-4858), `compareByDue` (`src/lib/tasks.js:6`; date + time, missing = "9999") and `i4` (TMB:4840).
- The code still defines sort options ("Due date: soonest first", "Due date: latest first", "Name: A to Z", "Name: Z to A", TMB:4744-4749) and a Sort menu (`openSortBy`, `sortActive`, TMB:5496-5510). But `mtSort` is hard-coded to `"due-asc"` (TMB:4760), and no component renders a Sort button. See Uncertainties.

#### 4.5 List rows (MTV:938-1470, row model `pE` at TMB:5022-5188)

Columns (header at MTV:940-946): **Name, Assignee, Priority, Due date, Department**, plus a ⋯ column.

- **Status circle**: it uses the status colour, and done tasks are filled. Clicking it opens the field popover (`cn(id,"status")`) → `FilterPopover.jsx` with "Status" chips. Picking a status sets `status`. Changing to done also stores `prev` (TMB:4079-4090).
- **Subtask icon**: shown when the row is a subtask (`isSub`), with aria-label "Subtask of <parent>".
- **Name**:
  - Done tasks show in grey (`#9CA3AF`).
  - Clicking the row, or pressing Enter or Space on it, opens the task detail (`open` and `key`, TMB:5117-5127). A click does nothing while that row is being renamed.
  - **Inline rename** is started from the row's ⋯ menu → **Rename** (sets `renameId`, TMB:4573-4577). It shows an input (MTV:1089-1100):
    - Enter blurs, which saves. Escape cancels (TMB:5153-5166).
    - The name is trimmed, and an empty name is ignored (TMB:5135-5151).
    - TM overrides typing and saving so the name goes through the text-draft system (`drafts.editText` / `commitText`, TM:2747-2763).
- **Subtask badge**: shows `done/total`, counting the subtasks that can show (non-draft; on My Tasks only your own subtasks, TMB:5028-5030).
  - When subtask rows can show under the task (`subsToggle`), the badge is a toggle button: "Show subtasks" / "Hide subtasks" (MTV:1114-1150). It toggles `mtSubOpen[id]` (TMB:5066-5075).
  - Otherwise the badge is a static count (MTV:1151-1170).
- **Assignee** avatar: opens the field popover with people. Missing assignee displays as me (TMB:5107-5110).
  - The option list is filtered to **active members of the task's project** (TM:1804-1823). For the inline new-task row it uses the current project.
  - The popover has no title for assignee or manager (`showTitle`, TMB:4167).
- **Priority** flag and label: opens a popover listing Urgent, High, Medium, Normal, Low. There is no "none" option.
- **Due date**: shows "<date>[, <time>]".
  - Overdue (and not done) is red and bold. Done is grey. With no due date a calendar icon shows, with tooltip "Add due date" (vs "Change due date").
  - Clicking opens the date picker (`qi(id,"due")`, covered by the DatePickerPopover section).
- **Department** chip: opens the "Department" popover, which lists departments plus "No department". With no department, an "Add department" button shows when the row is not read-only.
- **⋯ "More options"**: opens the SubtaskMenu (`menu.type "sub", from "mt"`, TMB:5167-5187).
  - Items (labels from `src/components/views/SubtaskMenu.jsx`): copy-link label, New tab, Rename, Change status, Add to / Remove from Priority List, Move to (spaces, then projects), Convert to subtask, Convert to parent task, Delete.
  - "Change status" only appears on board cards when grouped by status (`statusItem`, TMB:5183-5184).
  - "Add to / Remove from Priority List" only appears when `from` is "mt" or "dt" and the task is yours (TMB:4635).
  - Move, Convert and Delete are permission-gated (`canMoveTask` / `canDeleteTask`, TMB:4636-4637; TM:2078-2085). These are detailed in the Task menus section.
- Unused row values: the row model also builds `hasDesc`, `hasLinks`, `project`, `projectTitle`, logged/estimate time (`logged`, `est`, `loggedColor`, `openLog`). None of them are rendered in MTV.
- Subtask rows are indented 1rem per level, capped at 4 (`--zt-task-indent`, MTV:1044-1046).

**Inline "Add task"** (project pages only, Status grouping only):

- Where it shows: an "Add task" row under each status group (`showAdd` = project page && group has a `patch`, TMB:5317). Only status groups have a patch.
- Starting an add (TMB:5318-5331) creates the `_mtnew` placeholder from `ms()` (TMB:3144: priority = Settings default priority `y.defPrio`, assignee = me, pm = me, `draft: true`) and expands the group.
- The form (MTV:1326-1440) has:
  - a "New task name" input: Enter saves, Escape cancels (TMB:5762-5770);
  - an assignee avatar, a priority flag, and a due-date picker;
  - **Cancel** and **Save** buttons. Save is pale and `aria-disabled` until a name is typed.
- Saving (TMB:5664-5713) creates a task with:
  - `{name, project, priority, due, time?, start?, startTime?, status:"todo", mine:true, assignee, pm: me, logs:[]}`, then the group's patch is applied (so the status becomes the group's status);
  - a new id from `createId()`;
  - the id added to `mtNew`.
- `mtNew` keeps just-added tasks visible even if they don't match the filters or search (TMB:4823-4825). It is cleared when the search, filters, grouping or subtask mode changes.

**Empty states** (TMB:5488-5508; MTV:1472-1480; board MTV:615-631):

- The list counts as empty when every group has a count of 0 and no add is in progress. The message depends on why:
  - The page has tasks but none match the search or filters: "No tasks found" / "Try a different search or clear your filters."
  - Managed by Me has no tasks: "No tasks you manage yet" / "Tasks where you're the manager show up here."
  - A project has no tasks: "No tasks in this project yet" / "Tasks added to this project show up here."
  - My Tasks has no tasks: "No tasks assigned to you yet" / "Tasks assigned to you show up here."
- In status grouping, the empty status groups still render under the message.

#### 4.6 Subtask modes (MTV:10-161; TMB:4772-4779, 5189-5260, 5589-5607)

| Mode | Label / description (verbatim) | Behaviour |
|---|---|---|
| `collapsed` (default) | "Collapsed (default)" – "Open a task's subtasks from its badge" | Subtasks nest under their parent. A subtask shows only if its ancestors are toggled open (`mtSubOpen[id] === true`) |
| `expanded` | "Expanded" – "Show subtasks under their task" | Everything is open unless toggled closed (`mtSubOpen[id] === false`) |
| `separate` | "Separate" – "List subtasks as their own rows" | Every matching task, including subtasks, is a flat top-level row with no nesting |

- The menu header has a **Reset** link that returns to Collapsed.
- When the mode isn't the default, the icon button turns blue and shows the mode's name.
- Keyboard: Up, Down, Home and End move between items. Tab and Escape close the menu and refocus the button.
- Picking a mode resets `mtSubOpen` and `mtNew`.
- `mtSubMode` and `mtSubOpen` are **shared across all three pages**. They are not kept per page.

Nesting rules:

- Nesting uses `nestTaskSelection` (`src/model/links.js:108`). A subtask nests only when its parent is also in the selection and in the same project. Otherwise it becomes a top-level row.
- Example on My Tasks: a subtask assigned to you whose parent isn't yours appears as its own top-level row.
- Groups are tested on the **root** task (`o.test(Q[L.rootId])`, TMB:5281). So nested subtasks sit in their parent's group whatever their own status, priority or other field.
- Managed by Me extra rule (TMB:5189-5223): a listed task's subtasks, and their subtasks, show under it **whoever is assigned**, as long as they pass the page filters. My Tasks only nests your own subtasks.
- Filters, search and show-completed also apply to nested subtask rows (`mtPasses`). Completed subtasks are hidden unless completed tasks are shown.

#### 4.7 Filter panel (`src/components/views/FilterPanel.jsx`; model `fa`, TMB:2039-2640)

The same panel serves the three task-list pages (`Ta`, TMB:2039) and the Dashboard's My Tasks card (state key `filters`, defaults `qS`, TMB:2000-2016).

- Panel: 300px wide (`fa.panelW`), `role="dialog"`, aria-label "Filter tasks". Its header shows `panelTitle` ("Filter") and a **Reset** link (`fa.clear`).
- **Status** (FilterPanel.jsx:40-115):
  - One chip per status in the current status list, **excluding Complete** (TMB:2449-2451). Done is handled by the show-completed toggle.
  - Semantics (TMB:2452-2494): with nothing picked, every status shows and no chip is highlighted. Picking a chip while all are on narrows the list to that chip only. Unpicking the last picked chip goes back to all. Otherwise a click toggles that chip.
- **Sprint** (project pages only, FilterPanel.jsx:117-146; `fa.sprintOpts`, TMB:2620-2645):
  - Shown only when an open sprint exists. Options: each open sprint, labelled "<name> · Active" for the active one, plus **Backlog**.
  - It is a single choice: picking the chosen one again clears it.
  - It filters on `task.sprintId` (TMB:4812-4820). Backlog means no sprintId, or one that isn't an existing sprint.
- **Due date** (FilterPanel.jsx:147-235; TMB:2495-2520):
  - Options: Any date (default, never highlighted), Overdue, Today, No due date, Custom range.
  - Overdue means `due < today` and not done. Today means `due === today`. No due date means no `due` (`Sb`, TMB:1882-1905).
  - Picking anything except Custom range clears `from` and `to`.
  - **Custom range** shows a range button. Its label is "Pick a date", "<from>", or "<from> – <to>". The button opens a calendar beside the panel; it flips to the left side when there's no room (TMB:2547-2552).
    - The calendar has **Start** and **End** boxes. End shows "Optional" until set. The outlined box is the one the next click fills.
    - Hint text: "Pick a start date" / "Pick an end date (optional)".
    - The calendar shows a 6-week Monday-first grid, Previous month and Next month buttons, a today outline, and the range band.
    - Keyboard comes from `useCalendarKeys`: arrows, PgUp/PgDn and Home/End (FilterPanel.jsx:5-12).
    - Picking (TMB:2187-2210): the first click sets `from` and moves the focus to End. Picking an end earlier than the start swaps the two. If only `from` is set, the filter matches that single day.
- **Priority** (FilterPanel.jsx:236-308; TMB:2521-2546): Urgent, High, Medium, Normal, Low, with the same "nothing picked = all" chip semantics as Status. Tasks with no priority always pass (`Qn.prio[undefined] !== false`).
- Hidden or legacy sections: Department, Assignee, Subtasks ("Hide subtasks"/"Show subtasks"), and Project sort ("Default"/"A to Z"/"Z to A") exist in the panel (FilterPanel.jsx:309-450). They only render in single-filter mode (`menu.only`, set by `Eb`). On these pages only a "subs" chip button is defined in the model (`tn.fbtns`, TMB:5748), and MTV never renders it. `deptOpts` and `asgOpts` are always empty (TMB:2253-2254).
- **What counts as active** (`Lr`, TMB:2054-2065): a due filter set, any status changed from its default (not counting done on list pages), any priority unticked, or a sprint chosen on a project page. Department, assignee and project filters are ignored ("replaced by grouping").
- **Clear (×)** keeps the show-completed choice (`keepDone`, TMB:2066-2075). **Reset all** resets it too.
- Every filter change also clears `mtNew` on list pages (TMB:2093-2095).
- Storage: `mtFilters`, `mgFilters` and `pjFilters` are separate objects. `pjFilters` is not per project. All filter keys are in `PER_ACCOUNT_KEYS` (`src/demo/mockData.js:222-251`), so each person keeps their own.

**FilterPopover** (`src/components/views/FilterPopover.jsx`) is not a filter. It is the per-row **field quick-edit popover** (`v.fp`, TMB:4072-4180):

- Fields: Status (chips), Priority (flags), Assignee, Manager (`pm`, avatars), and Department (text, with "No department").
- Its title is shown except for people fields.
- Position comes from `usePopoverPosition`. It opens "above" for the Create-task dialog (`_ct`).
- Selecting an option writes the field and closes the popover.
- Used by list rows, board cards, Dashboard rows and the inline add form.

#### 4.8 Board view (MTV:186-718; TMB:5262-5400; TM:2040-2077)

- Columns follow **Group by**: one 280px column per group (`boardGroups`). Columns keep empty priority and department groups as drop targets (`boardKeep`, TMB:5285-5287).
- Each column header shows the title and the count of top-level cards. Its aria-label is "<label>, N task(s)".
- Cards (MTV:228-484) show:
  - a status circle, hidden on top-level cards when grouped by status;
  - a subtask icon, and the name (3-line clamp, or the rename input);
  - ⋯ "More options";
  - the department chip, priority flag, due date, and "Add department" (+);
  - a subtask badge (toggle, or static count), and the assignee avatar.
- Open subtasks are cards directly under their parent, indented 16px per level (max 4).
- Drag and drop uses native HTML5 DnD:
  - Drops are enabled only when grouped by Status, Priority, Assignee or Department (`boardDrag`, TMB:5370).
  - A card is draggable when it is not read-only and not being renamed (MTV:239).
  - Drop patch (TMB:5262-5276): status column → `{status}`; priority column → `{priority}`, except "No priority", which can't take a drop; assignee column → `{assignee}`, except Unassigned or unknown people; department column → `{dept}`, where "No department" sets `""`.
  - Due-date, Manager and Project groupings take no drops.
- Validation (`canMoveTo`, TM:2045-2064) refuses the drop when:
  - the task is read-only;
  - the target assignee isn't an active member of the task's project;
  - the target status isn't in the task's project's status list (off a project page, columns mix statuses).
- Dropping into the column a card already shows in does nothing (TM:2066-2077). If the values already match, nothing changes either.
- Moving to done stores `prev` (TMB:5389-5391).
- Visuals: the hovered column is highlighted. An empty column shows "No tasks", or "Drop here" while it's a valid target.
- **Board add** (project pages, status grouping): an "Add task" button at the bottom of each column opens a compact form (`BoardAdd`, MTV:486-584). Fields: name, priority, due, assignee, Cancel, Save. It shares the list's add logic.
- Board empty state: when there are no tasks, the empty message shows above the still-visible columns. If the grouping produces no columns (e.g. Due date), the message shows alone (MTV:621-631).

#### 4.9 Bulk actions and row reordering

- **There are no bulk actions.** List rows have no multi-select or checkboxes (verified: no selection state in MTV).
- **List rows can't be reordered by drag.** Order is always due date, then priority. Drag exists only (a) between board columns and (b) on the Dashboard Priority List.
- `src/lib/sortable.js` and `src/components/shared/Sortable.jsx` provide a pointer-based sortable list:
  - Only `[data-sort-handle]` inside `[data-sort-id]` children can start a drag.
  - Dragging shows a cloned overlay and auto-scrolls near the edges (36px zone, up to 14px per frame, `autoScrollSpeed` at sortable.js:43).
  - Escape cancels. A focused handle supports ArrowUp/ArrowDown keyboard reordering (sortable.js:258-268).
  - The click right after a drag is swallowed.
  - The drag aborts if the list's ids change mid-drag.
  - `onReorder(fromId, toId)`, with `moveItem` at sortable.js:1.
- Sortable is used by the Dashboard Priority List (Dashboard.jsx:63), Sidebar (Sidebar.jsx:250, 1016), Settings (SettingsView.jsx:925) and StatusEditorDialog (StatusEditorDialog.jsx:57).

#### 4.10 Keyboard (`src/lib/shortcuts.js`, `src/components/AppRoot.jsx`)

- Shortcut list (shortcuts.js:94-103) under "Task lists": **J / ↓ Next task**, **K / ↑ Previous task**, **Enter Open task**.
- Implementation (`moveTask`, AppRoot.jsx:347-364):
  - It moves focus across every visible `[data-task-id][role="button"]` (list rows and board cards) plus `[data-nav-row]` rows (Dashboard Priority List rows `prio-<id>`, Dashboard My Tasks rows `mine-<id>`, Inbox). It skips rows inside the task detail.
  - It remembers the last focused row (`lastTask`).
  - Arrow keys only work when nothing is focused or a row is focused (AppRoot.jsx:487-494).
- Global keys (AppRoot.jsx:470-495):
  - `/` or Mod+K: search.
  - `C`: create task, only if `canCreateTask`.
  - `N`: new note.
  - `G` then D/I/M/R/T/W: go to Dashboard, Inbox, My Tasks, Managed by Me, Timesheet or Workload.
  - `?`: shortcuts dialog.
- Single-key shortcuts are ignored while typing (`isTypingTarget`, shortcuts.js:27-48).
- In-row keys: Enter or Space opens the task; the rename input takes Enter and Escape; the inline add takes Enter and Escape.

#### 4.11 Dashboard (`src/components/Dashboard.jsx`; `n.page === "dashboard"`, `pgDash`, TMB:12745)

The layout has two parts:

- a 4-tile stat row (`.zt-dashboard-stats`);
- two columns (11fr / 9fr, `.zt-dashboard-columns`): the **Priority List** and the **My Tasks** card.

**1. Stat tiles** (Dashboard.jsx:10-34; `stats = taskStatsFor(tasks, me, today)`, TM:2790; `src/lib/tasks.js:130-149`):

- Tiles: **Open tasks**, **Due today**, **Overdue**, **Done this week**.
- Counted set: non-draft, **top-level** (`!parent`) tasks with `assignee === me`. Unlike My Tasks, a missing assignee does not count as you.
- "Done this week" counts tasks with `status === "done"` and `completedAt || due` between Monday of this week and today.

**2. Priority List** (Dashboard.jsx:37-245; model TMB:774-776, 948-1110, 12870-12918):

- It is a personal ordered list: `order` minus `removed`, limited to tasks that are still yours (`tt`). Both `order` and `removed` are per account.
- Header columns: Task, Priority, Due Date. Each row shows:
  - a drag handle ("Drag to reorder <name>", `data-sort-handle`);
  - the row number;
  - a status circle (opens the status popover);
  - the name (opens the task, `data-nav-row="prio-<id>"`);
  - the priority flag and label (opens the priority popover);
  - the due date (opens the date picker; overdue shows red and bold; tooltip "Due: <weekday, date> [at time]");
  - ⋯ "More options".
- The ⋯ menu is `TaskMenu.jsx` (`menu.type "more"`, TMB:4412-4496). It has two items:
  - **Status ›**: a submenu of statuses. Picking **Complete** marks the task done and also removes it from the list. Picking another status just sets it.
  - **Remove from list**: adds the id to `removed`.
- Reordering:
  - Via Sortable: `reorderPriorities` (TMB:12872-12888) only accepts ids that are yours and not removed.
  - Via native DnD: the row-level `onDragOver`/`onDrop` draw a top or bottom insertion line (TMB:1051-1105).
- Adding to the list:
  - Drag a task from the Dashboard My Tasks card (grip handle, `text/plain "zt:mine:<id>"`) onto a row, inserted before or after by the pointer's half, or onto the end zone ("Drop task at end of Priority List", line `zoneEndLine`). Handled by `yb` (TMB:891-930), which also un-removes the task.
  - Or use **Add to Priority List** in the list row ⋯ menu (TMB:4638-4663).
  - While dragging from My Tasks the panel highlights and shows "Drop here to add" (`zoneActive`).
- Empty state: "Your Priority List is empty" / "Drag tasks here from My Tasks." For a guest with nothing shared: "Tasks shared with you can be added here."

**3. My Tasks card** (Dashboard.jsx:246-505; model `qp`, TMB:1906-2000):

- It lists all tasks where `tt(task)` is true, **including subtasks**, as flat rows grouped by status, using the global status list `so`.
- Done tasks show only when `showDone` is on. The toolbar has the Filter icon, ×, and a **Show/Hide completed tasks** toggle (`toggleDone` flips `showDone`, TMB:13006).
- Filters: the same FilterPanel, on state `filters` (status / due / priority; default `qS`).
- Rows are sorted by due date. Each group is collapsible, with defaults in `openGroups` (`src/model/defaults.js`): To Do, In Progress and Complete open; In Review and Blocked closed.
- Each row: drag grip (to the Priority List), status circle, name (opens the task, `data-nav-row="mine-<id>"`), priority flag (only when the task has a priority), and due date ("No date" when empty; overdue is red and bold).
- Guest with nothing shared (`guestNothing`, AppRoot.jsx:77-81: role guest and no sidebar spaces, folders or projects): no status groups. It shows "Nothing has been shared with you yet" / "Projects and tasks show here once someone shares them with you."
- Empty status groups still render with count 0. There is no separate empty message.

#### 4.12 Data fields and state touched

- Task fields read or written by lists: `name`, `status`, `prev` (status before done), `priority`, `due`, `time`, `start`, `startTime`, `assignee`, `pm`, `dept`, `project`, `parent`, `sprintId`, `draft`, `mine`, `logs`, `completedAt` (dashboard stats only).
- UI state, all per account (`PER_ACCOUNT_KEYS`, mockData.js:222-280):
  - `mtGroupBy{mytasks,managing,project}`, `mtView{…}`
  - `mtSubMode`, `mtSubOpen`, `mtClosed`, `mtQuery`, `mtNew`, `mtAdd`/`mtDraft`
  - `mtFilters`/`mgFilters`/`pjFilters`/`filters`, `showDone`, `openGroups`
  - `order`, `removed`, `projTab`
  - Legacy, unused in the UI: `mtShowSubs`, `mtProjSort`, `mtAZ`, `hPrio`, `hMine`.

#### Uncertainties

1. **The sort feature is dead code.**
   - Sort options, a Sort menu, `openSortBy`, `resetSort` and `sortLabel` all exist (TMB:4744-4749, 5496-5510), but `mtSort` is hard-coded `"due-asc"` (TMB:4760). The comment says "No sort control on the list pages any more", and no component renders the Sort button.
   - The rebuild copies the fixed due-then-priority order unless a product decision says otherwise.
2. **Legacy filter sections.** Department, Assignee, Subtasks and Project-sort sections exist in FilterPanel.jsx:309-450 but are unreachable from the current UI. `deptOpts`/`asgOpts` are always `[]`. The filter state still stores `proj`/`dept`/`asg` but never applies them.
3. **The "week" due filter is unreachable.** `Sb` supports `due === "week"` (today to today+5, TMB:1897-1898), but the Due options don't offer it.
4. **`pjFilters` is one object for all projects.** Filters, including a picked sprint id, carry over between projects. `mtSubMode`/`mtSubOpen`/`mtQuery` are likewise shared by all three pages. It is unclear whether this is intended.
5. **Inconsistent definition of "mine".**
   - Dashboard stats use `assignee === me` and top-level tasks only (`src/lib/tasks.js:131`).
   - My Tasks and the Dashboard My Tasks card use `(assignee || me) === me` and include subtasks (TMB:471).
   - So a task with no assignee shows in My Tasks but not in the stats.
6. **Unused view-model values.**
   - `hPrio`/`hMine` with `resizePrio`/`resizeMine` (TMB:12953-12960): resizable dashboard panels that aren't rendered.
   - The dashboard quick-add `xb` (`adding`/`newName`, TMB:777-806).
   - `addTop`, `fbtns`, `toggleAZ`, `openCount`/`overdueCount`/`todayCount`/`hasOverdue`.
   - Row `hasDesc`/`hasLinks`/time-logged values, and `inPrio`/`prioNum` on dashboard rows.
   - All appear to be leftovers. Confirm they are out of scope.
7. **Inline add is only possible in Status grouping on project pages.** My Tasks and Managed by Me have no inline add (only the Create task dialog). On the inline-added task, `mine: true` is set even when the chosen assignee is someone else.
8. **The priority popover offers no "No priority" option**, but grouping shows a "No priority" bucket and the filter passes tasks with no priority. It is unclear how a task ends up with no priority (imports or legacy data?).
9. **The row's Add department button is hidden on read-only rows, but the Department chip is still rendered** (disabled). The board card's department button stops propagation; the list's also does. The behaviour matches, but the "Empty" label (`deptLabel: u.dept || "Empty"`) is never visible.
10. **Board drop to Assignee/Department doesn't check the target.** Dropping onto Assignee checks project membership, but a department drop isn't validated against the department list. Priority and status drops don't check role permissions beyond read-only.
11. **No calendar, timeline or table views** exist in the prototype, despite the ClickUp-like framing. The rebuild must not add them.
12. **Dashboard My Tasks groups use the workspace status list `so`.** Tasks in custom per-project statuses appear under groups that `getStatusList(undefined)` adds from task data (TM:631-650). Their labels and colours come from `DEFAULT_STATUSES` or a fallback, which is unverified for custom statuses.


---

### 5. Uncertainties (combined, most important)

These are the cross-cutting items from the per-section lists above. Each needs a product decision.

- **Follow/unfollow**: `followed` data and its permission helpers exist, but no UI shows them and followers get no notifications (sections 2 and 3).
- **Task likes / checklist**: neither exists. Likes are only on comments, and there is no checklist feature (section 2).
- **"Likes on my comments" notification**: the setting exists but nothing sends it. **Due-date reminders** fire only when a due date is changed, never on the day or when overdue. **Digest** setting has no UI and does nothing (section 3).
- **Edit rights are flat**: anyone who can open a project, guests included, can edit, move or delete its tasks. Task delete (with all subtasks) has no confirmation, only a 6-second Undo (section 2).
- **Recent searches** are saved (max 6) but never shown (section 1).
- **Rename validation**: duplicate space/folder names are allowed. A project rename that would duplicate a name is silently dropped (section 1).
- **Project/space delete**: their tasks go to Trash but can't be restored from there, and no Undo is offered (section 1).
- **Dead or unreachable code**: global statuses menu (`gsm`); Sort menu and options (sort is fixed to due date then priority); some filter sections; VM-only task actions (favourite task, full screen, clear dates, open parent); task "Copy link" never shows a copied state (sections 1, 2, 4).
- **Views**: only List and Board. There is no calendar view and no bulk actions in lists (section 4).

---

## Part B — Time, planning, people, settings, platform


Source of truth: the prototype at `D:\Blinto\tasky\tasky-app`. All paths below are relative to that root. "TMB" = `src/model/TaskyModelBase.js`, "TM" = `src/model/TaskyModel.js`. Line numbers were taken from the current files (analysis only, nothing modified).

**How this document is organised**
- Part B1 (this section): auth and onboarding, workspaces, routing, roles and permissions (with the role × capability matrix), the timer, Log time, the time entry editor, estimates, manager time, billable, breaks, and sprints (sprint rules, HRMS days off, out of sprint, outcome, overview).
- Part B2 (appended below): Timesheet, Workload, Team (all tabs), Time report, sample time data, member/department/team menus.
- Part B3 (appended below): every Settings section (save bar, profile, notifications, preferences, sidebar items, workspaces, general, tasks, departments, work schedule, sprints, team and roles, trash, imports/exports, Tasky API tokens).
- Final section: uncertainties and external dependencies (merged from all three parts).

**Conventions**
- Durations are stored in minutes (they can be fractional when a break share is added; labels round to whole minutes).
- Dates are `YYYY-MM-DD` strings treated as UTC days; times are `HH:MM`.
- "Limited role" means Member or Guest (`isLimitedRole`, `src/model/permissions.js:68`). "Manager role" means Owner or Manager (`isManagerRole`, `permissions.js:60`).
- "Demo-only" marks prototype scaffolding the rebuild replaces (mock sign-in, localStorage store, account switcher, demo controls, sample data).

---

### B1.1 Auth, session and onboarding

#### B1.1.1 Login page (`/login`)
- **Files:** `src/app/login/page.jsx` (title "Log in · Tasky"; wraps the page in `<Suspense>` because it reads `?next=`), `src/components/LoginPage.jsx:16-76`, `src/components/AuthScreen.jsx:3-60`.
- **UI** (`AuthScreen.jsx`): Tasky logo; heading "Welcome"; subtext "Log in to manage your projects, tasks and team."; one button with the Google icon, "Continue with Google" ("Opening Google…" while `busy`). Footnote: "This is a private workspace. Use the Google email address invited by the Owner."
  - Unused states the rebuild may need: `!configured` shows "This workspace hasn't been configured yet. Ask the Owner to complete setup before signing in." and disables the button. `error` shows red text with `role="alert"`. The prototype always passes `configured: true` and `error: ""` (`LoginPage.jsx:52-60`).
- **Flow** (`LoginPage.jsx:34-47`): click → step "verify" (LoadingScreen "Verifying access…") → after 350 ms step "workspace" ("Loading your workspace…") → after 850 ms compute `homeFor(person, next)`, call `signIn(uid)` unless the destination is `/no-access`, then `router.replace(destination)`. Repeated clicks are ignored while `step !== "login"`.
- **Already signed in** (`LoginPage.jsx:23-31`): visiting `/login` while signed in redirects straight to `homeFor(person, next)`. If that is `/no-access`, the stale session is signed out and the login screen stays.
- **Demo-only:** "Continue with Google" always signs in as Omar (`DEMO_USERS[0]`). DemoControls on this page offer: "Open workspace" (Omar), "New agency owner" (Zainab, shows onboarding), "Reset sample data" (`clearDemoData`) (`LoginPage.jsx:67-73`).
- **Rebuild:** real Google OAuth. After sign-in the same routing rules apply (`homeFor`). An email that is in no workspace and is not an approved creator must **never** get a session (`LoginPage.jsx:41-43`, README).

#### B1.1.2 Session (demo-only) — `src/demo/demoSession.js`
- `SESSION_KEY = "tasky-demo-signed-in"` holds the signed-in uid. The legacy value `"1"` means `demo-omar` (`:3-4`, `:21-25`).
- `signIn(uid)`, `signOut()`, `signedInUid()`.
- `clearDemoData()` (`:38-47`) removes every `tasky-demo-*` key except the session, so the sign-in survives.
- Data key `DEMO_DATA_KEY = "tasky-demo-data-v2"` (Noor Studio); a created workspace uses `tasky-demo-data-v2:{slug}`. Bump the version when the shape changes.
- **Cross-tab** (`TaskyDemo.jsx:385-405`): a session change in another tab, or `localStorage.clear()`, reloads the page. A change to this workspace's data key is merged (`store.syncFromStorage`) or reloads. Any other key re-renders (for example, a workspace created or renamed elsewhere).

#### B1.1.3 Root redirect (`/`)
- `src/app/page.jsx` → `src/components/RootRedirect.jsx:9-20`. Shows LoadingScreen "Loading your workspace…".
- Signed out → `/login`. Signed in → `homeFor(person)`. If the result is `/no-access` (for example, the person was removed from their only workspace), it signs them out first.

#### B1.1.4 `homeFor(person, next)` — where people land (`src/demo/workspaces.js:129-141`)
In order:
1. `next === "/create-workspace"` and the person can create workspaces → `/create-workspace`.
2. `next` is a path whose first segment is one of the person's workspaces → `next` (deep links survive login, including `?query` and `#comment-…`, see `TaskyDemo.jsx:79-82`).
3. They belong to workspaces → the last-used one (`LAST_KEY = "tasky-demo-last-workspace"`, a per-uid map), else the first in creation order → `/{slug}/dashboard`.
4. Approved creator with no workspace → `/create-workspace`.
5. Otherwise → `/no-access`.
- The last-used workspace is remembered on every workspace load, for whoever is signed in (also after an account switch) (`TaskyDemo.jsx:529-531`; `rememberLastWorkspace`, `workspaces.js:121-122`).

#### B1.1.5 No access (`/no-access`)
- `src/app/no-access/page.jsx` (title "No workspace · Tasky") renders `AccessMessage` (`src/components/AccessMessage.jsx:7-40`): title "You're not part of a workspace yet"; message "Your Google account hasn't been added to a Tasky workspace."; Google-icon button "Sign in with a different account" → `/login`; note "Ask your agency owner to add your email address, then sign in again."
- A code comment asks for the signed-in email in the message (open question).

#### B1.1.6 No access to a specific workspace
- `TaskyDemo.jsx:86-99`. Signed in but not a member of `/{slug}` (or the slug doesn't exist): AccessMessage "You don't have access to this workspace" / "This workspace doesn't exist, or you haven't been added to it." / button "Go to your workspace" (→ `/`) / note "Ask the workspace owner to add your email address."
- Signed out on a workspace URL → `/login?next=<full path+query+hash>`, or plain `/login` when the URL is just the workspace root (`TaskyDemo.jsx:76-84`). An unknown uid left in storage counts as signed out and is cleared.

#### B1.1.7 Not found
- `src/app/not-found.jsx` (title "Page not found · Tasky"): "Page not found" / "This link doesn't lead anywhere in Tasky." / "Go to your workspace" → `/` / note "If someone shared this link, check that it was copied in full."
- Shown for an invalid workspace slug (`src/app/[workspace]/layout.jsx:7-11`).

#### B1.1.8 Onboarding: Create your workspace (`/create-workspace`)
- **Files:** `src/app/create-workspace/page.jsx` (title "Create your workspace · Tasky"), `src/components/CreateWorkspacePage.jsx:22-109`, form `src/components/CreateWorkspaceForm.jsx:26-234` (variant `"page"`).
- **Guards** (`CreateWorkspacePage.jsx:26-35`): not signed in → `/login?next=/create-workspace`. Signed in but not an approved creator → `homeFor(me)`. LoadingScreen "Verifying access…" while checking.
- **UI:**
  - Heading "Create your workspace"; subtext "Set up your agency's workspace on Tasky."
  - Account card: avatar, "Signed in with Google", email, and a "Not you?" link (signs out → `/login`).
  - The form.
  - Footer link "Back to {first workspace name}" when the person already belongs to one (`:41`, `:101-105`).
- **Form fields** (`CreateWorkspaceForm.jsx`):
  - **Agency name:** placeholder "e.g. Noor Studio", `maxLength 50`, `autocomplete=organization`, autofocus. Valid when the trimmed value has ≥ 2 characters. Error after a submit attempt: "Enter your agency name."
  - **Agency link:** a fixed grey prefix `{window.location.host}/`, then the editable slug (placeholder "your-agency", `maxLength 24`, no spellcheck or autocapitalize).
    - While the link hasn't been edited by hand, it follows the name via `slugFromName` (`workspaces.js:146-155`): lowercase, NFKD with diacritics removed, runs of non-`[a-z0-9]` become `-`, edge hyphens trimmed, cut to 24, trailing `-` trimmed.
    - Typing goes through `cleanSlugInput` (`:158-164`): lowercase, spaces become `-`, characters outside `[a-z0-9-]` dropped, `--` collapsed, max 24.
    - Clearing the field hands the link back to the name (`onLinkChange`, `:56-61`). On blur, edge hyphens are trimmed.
  - **Link status** (`checkSlug`, `workspaces.js:177-193`). It shows once the slug is non-empty or after a submit attempt; screen readers get it via an `aria-live` region after a 700 ms pause.
    - empty: "Choose a link for your workspace."
    - length < 3 or > 24: "Use 3–24 characters."
    - starts with `tasky`: "Links can't start with “tasky”. Use your agency's name."
    - reserved: "This link is reserved." plus a suggestion button "Use {slug-N}"
    - pattern fails: "Use letters, numbers and hyphens, starting and ending with a letter or number."
    - taken: "This link is already taken." plus a suggestion
    - OK: a green check and "Available"
  - **Suggestion** `freeSlugLike` (`:168-174`): `{first 21 chars without trailing -}-{n}` for n = 2..99, the first that is neither taken nor reserved.
  - **Submit:** "Create workspace" ("Creating…" while busy). Blue `#0070C9`, pale `#99C9F0` while it can't submit (`aria-disabled`; the click still validates and shows errors). A thrown error shows as a red alert under the fields.
- **Create** (`createWorkspace`, `workspaces.js:196-209`): re-runs `checkSlug` (throws its message). Writes the empty workspace state (`createEmptyWorkspaceState(owner, name)`, `src/demo/mockData.js:1443-1474`) and appends `{slug, name, ownerUid, createdAt}` to the registry key `tasky-demo-workspaces-v1`.
  - If storage refuses: "Couldn't save the new workspace in this browser. Free up some space and try again."
  - Remembers it as the last workspace, then `router.replace('/{slug}/dashboard')` (replace, so Back doesn't return to the form).
- **Empty workspace contents** (`mockData.js:1443-1474`):
  - The owner is the only directory entry, with `role: "owner"`.
  - No spaces or tasks; `set.company = agencyName`.
  - `set.members = []` (the owner is never on the Team list).
  - `breakDuration: "1h"`, `breakMode: "duration"`, plus the rest of `DEFAULT_SETTINGS`.
  - Empty `trash`, `imports`, `apiTokens`, `threads`, `demoNotifications`.

#### B1.1.9 Create workspace from inside the app
- **Settings → Workspaces** (`src/components/shared/WorkspacesSection.jsx:19-89`): a "Create workspace" button appears only when `canCreate`. It opens `CreateWorkspaceDialog` (`src/components/shared/CreateWorkspaceDialog.jsx:12-80`): a 480 px modal titled "Create a workspace", the same form with `variant="dialog"`, Cancel / Create workspace. Escape or a backdrop click closes it.
- **Submit** (`TaskyDemo.jsx:456-471`): first `model.requestLeave` (the unsaved-changes prompt, priority 2). If the person stays, nothing is created and the form returns `false` (re-enabled).
  - Then it flushes pending saves. If the browser refuses: "Your latest changes aren't saved yet. Retry saving them, or discard them, first."
  - Then `createWorkspace` and `router.push('/{slug}/dashboard')`.

#### B1.1.10 Approved creators
- `APPROVED_CREATORS = ["omar@example.com", "zainab@example.com"]` (`workspaces.js:22`), matched case-insensitively (`canCreateWorkspace`, `:118-119`). The rebuild keeps this list in config or the database.

#### B1.1.11 Workspace membership (who may enter, with which role)
- `teamOf(ws)` (`workspaces.js:88-106`): the owner (`role: "owner"`) plus everyone on `set.members`, by email, with `teamRole(m.role)`. `teamRole` maps anything other than `manager`/`guest` to `member` (`permissions.js:71`).
  - Saved data is used only if `version === 1` and `state.ownerId === ws.ownerUid`.
  - Fallbacks: the built-in workspace uses `DEMO_USERS`; a created one has just its creator.
- `membershipIn(ws, person)` matches by uid **or** case-insensitive email (`:109-113`). Changes on the Team list take effect on the next page load.
- **First entry of an invited person** (`DemoStore.join`, `src/demo/DemoStore.js:509-532`):
  - adds or updates their directory entry (`role = teamRole(entry.role)`, `status: "active"`);
  - creates their profile `{name, title}`;
  - marks the Team-list entry with `uid`, `name` and `status: "active"`.
- **Workspace name and logo** come from Settings → General (`set.company`, `set.coLogo`) in the workspace's saved data (`listWorkspaces`, `workspaces.js:66-74`).

#### B1.1.12 Workspace switching
- **Sidebar workspace switcher** (`src/components/WorkspaceSwitcher.jsx:20-188`):
  - The header shows the logo (or initials, up to 2 letters, fallback "W"), the name and "Your workspace".
  - It is a dropdown **only when the person belongs to more than one workspace**; otherwise static, with the name as a tooltip.
  - The menu titled "Workspaces" lists each workspace (logo or initials, name, check on the current one). Arrow/Home/End navigation, Escape closes, a click outside closes, and opening it closes other app menus.
  - Picking another workspace calls `switchTo` → `leaveTo('/{slug}')`: unsaved-changes check (priority 2), then the save flush must succeed, then `router.push` (`TaskyDemo.jsx:425-426`).
  - `canManage`/`openSettings` (owner/manager shortcut to Settings → General) is provided in `myWorkspaces` (`TaskyDemo.jsx:443-452`) but is not rendered by WorkspaceSwitcher. **Ambiguous:** it was probably dropped on purpose.
- **Settings → Workspaces** (`WorkspacesSection.jsx`). Card "Workspaces", InfoTip "Workspaces you belong to. Switch between them or create a new one.". One row per workspace:
  - logo/initials tile;
  - name with a role badge ("Owner", "Manager", …);
  - the link `host/slug`;
  - a green "Current" pill, or a "Switch" button.
- **Tab visibility** (`showsWorkspacesTab`, `TaskyDemo.jsx:58-60`): only for approved creators or people in more than one workspace. `stateFromPath` rejects `/settings/workspaces` otherwise (`routes.js:312`).
- Switching workspace remounts the whole app (`WorkspaceClient` keyed by workspace, `src/components/WorkspaceClient.jsx:17-19`).
- Back/Forward into a different workspace with unsaved drafts: the Navigation API `navigate` event is intercepted, the prompt is shown, and Save/Discard then continues the traverse (`TaskyDemo.jsx:325-349`; only in browsers with `window.navigation`).

#### B1.1.13 Account switcher (demo-only) — `src/components/AccountSwitcher.jsx`
- Bottom of the sidebar: avatar, name and role (avatar only when collapsed). The menu titled "Switch account" has the InfoTip "Prototype switch. The whole app changes to that person’s role.".
- It lists one active person per role, in the order owner, manager, member, guest, whoever currently holds that role (`switcherPeople`, `TaskyDemo.jsx:36-42`), so role changes made in Settings → Team can be tried.
- Switching (`DemoStore.switchAccount`, `DemoStore.js:976-988`): unsaved-changes check → `activateAccount(uid)` (`:904-974`):
  - stashes the current person's per-account keys in `accountStates[uid]` and loads the target's;
  - delivers their `pendingNotes` (queued notifications) into `notes`;
  - resets the page to the dashboard and closes panels;
  - per-account comment drafts stay in this tab;
  - then `signIn(uid)` and persist.
- **Rebuild:** replaced by the profile menu (Part C §3.4); no account switching.

#### B1.1.14 Demo controls (demo-only) — `src/components/DemoControls.jsx`
- A floating "Demo" button (bottom right; on phones it is reached from the drawer via `openDemoControls()`). The panel title is "Tasky frontend demo" with "Fictional sample data. No Google sign-in or backend connection. Changes stay in this browser.".
- In a workspace (`TaskyDemo.jsx:585-610`):
  - **"Login screen"**: unsaved check, save flush, sign out, then `/login`. This is the only "log out" path besides Settings → Profile → Log out.
  - **"Reset sample data"**: unsaved check, drop pending saves, `clearDemoData()`. The built-in workspace reloads its sample state as the same person; a created workspace goes to `/`.

#### B1.1.15 Persistence and save failure (demo store; see open decision 25)
- Changes save shortly after they're made, and immediately on `pagehide`, on `visibilitychange → hidden`, and when leaving the workspace (`TaskyDemo.jsx:353-365`).
- If the browser refuses (quota), the sync notice shows:
  - "This browser's storage is full, so your latest changes aren't saved yet. Free up some space, then retry.";
  - after a failed retry or a blocked leave: "This browser's storage is still full, so your latest changes aren't saved. Free up some space and retry, or discard them to continue." (`:565-570`);
  - with **Retry** (`store.persist(true)`) and **Discard changes** (`store.revertToSaved()`, or reload).
- `beforeunload` warns when there are unsaved drafts, unsent comment drafts or failed saves (`:539-545`).
- **Document title:** `{task name | project name | space name | page title} · {company or workspace name}` (`:507-525`), kept in place by a MutationObserver because Next re-inserts its own `<title>`. Page titles: Dashboard, Inbox, My Tasks, Managed by Me, Notes, Timesheet, Workload, Sprints, Team, Settings (`:44-55`).
- **Repeating tasks:** `model.catchUpRepeats()` runs on start, every 60 s and on tab focus, only in the visible tab (`:371-382`).

---

### B1.2 Routing — `src/lib/routes.js`

#### B1.2.1 URL table
| Page (internal `page`) | URL (after `/{workspace}`) | Notes |
|---|---|---|
| Login / onboarding / no access | `/login`, `/create-workspace`, `/no-access` | top level |
| Root | `/` | RootRedirect |
| Workspace root | `/{ws}` | opens the dashboard; URL rewritten to `/{ws}/dashboard` |
| dashboard | `/dashboard` | default and fallback |
| inbox | `/inbox`, `/inbox/{notificationId}` | id must exist in `state.notes` |
| mytasks | `/my-tasks` | |
| managing | `/managed` (legacy `/assigned`) | `routes.js:148,160` |
| notes | `/notes`, `/notes/{noteId}` | someone else's shared note: `/notes/{id}?owner={uid}` (`TaskyDemo.jsx:107-116`) |
| timesheet | `/timesheet` | |
| workload | `/workload` | |
| sprints | `/sprints` | |
| team | `/team`, `/team/{teamId}` | Owner/Manager only; `teamId` = `default` or an id in `set.teams` |
| settings | `/settings/{tab}` | tabs below |
| project | `/projects/{id}`, `/projects/{id}/notes`, `/projects/{id}/notes/{noteId}` | the only 3-level path |
| space | `/spaces/{id}` | expands the space in the sidebar (`wsSecOpen`, `closed[id]=false`) |
| task | `/tasks/{id}` | fresh load: opens over My Tasks; in-app: over the current page (`routes.js:278-284`) |

Settings tab paths (`SETTINGS_TAB_PATHS`, `routes.js:164-179`):

| Tab | Path | Who can open it |
|---|---|---|
| profile | `profile` | everyone |
| notif | `notifications` | everyone |
| prefs | `preferences` | everyone |
| workspaces | `workspaces` | approved creators, or people in more than one workspace |
| trash | `trash` | everyone |
| company | `general` | everyone |
| tasks | `tasks` | everyone |
| depts | `departments` | not Member or Guest |
| work | `work-schedule` | everyone |
| sprints | `sprints` | not Member or Guest |
| team | `team` | everyone |
| imports | `imports` | not Member or Guest |
| api | `api` | not Guest |

`/settings` alone means profile. View-only rules for the "everyone" tabs are in B3.

#### B1.2.2 Rules
- **IDs, never names**, in links. New IDs come from `createId()` (`src/lib/ids.js`).
- **Case:** `/Noor-Studio/...` redirects to lowercase, keeping the query (`src/app/[workspace]/[[...path]]/page.jsx`). An invalid slug gives 404 (`[workspace]/layout.jsx`).
- **Reserved slugs** (`RESERVED_SLUGS`, `routes.js:10-127`, about 115 names) plus any slug starting with `tasky` (`RESERVED_PREFIXES`, `:130`):
  - auth: login, logout, signup, signin, sign-in, sign-up, register, join, oauth, callback, verify, confirm, reset-password, forgot-password, password, onboarding, welcome, invite;
  - app: no-access, create-workspace, workspaces, workspace, account, settings, admin, api, app, auth, profile, user, users, me, team, teams, new, dashboard, home, inbox, notes, tasks, projects, search, notifications;
  - billing: billing, checkout, subscribe, upgrade, plans, pricing;
  - marketing/legal: help, support, docs, blog, terms, privacy, about, contact, careers, jobs, press, news, status, security, legal, cookies, gdpr, faq, guide, guides, download(s), mobile, ios, android, integrations, developer(s), webhooks;
  - technical: static, assets, public, `_next`, avatars, fonts, icon, favicon.ico, robots.txt, sitemap.xml, www, mail, email, cdn, media, images, img, files, uploads, assets-cdn, graphql, health, system, root, null, undefined, test, demo, official, 404, 500;
  - brand: blinto.
  - **Any new top-level page must be added.**
- **Slug pattern** `/^[a-z0-9](?:[a-z0-9-]{1,22}[a-z0-9])$/` (3–24 chars, starts and ends alphanumeric) (`:132`). Note the pattern allows `--` inside; the input cleaner prevents it.
- **Path matching** (`stateFromPath`, `:266-347`):
  - segments are URI-decoded (a bad `%` keeps the raw segment);
  - lookups use own properties only (so `/constructor` doesn't match);
  - extra segments are rejected except under `projects`;
  - every route opens "clean": `CLOSED_PANELS` (`:190-214`) closes all menus and dialogs, plus `detailId`, `inboxView` and `noteEdit`.
- **Fallback** (`TaskyDemo.jsx:216-244`): an unknown path, or one the person can't open (deleted task, Team for a member, a project they lost access to, a hidden settings tab), rewrites the URL to `/{ws}` with `replaceState` and shows the dashboard. On first load the same happens via `openInitialRoute` (`:123-153`), which also drops leftover `_`-prefixed draft tasks.
- **State → URL** (`pathFromState`, `:225-256`):
  - a real open task (not a `_draft`) wins: `/tasks/{id}`;
  - project URLs are resolved by `state.projName` (the project name) back to its id;
  - unknown state → `/dashboard`.
  - Every change pushes a history entry; the first sync uses `replaceState` and keeps any `#comment-…` hash (`TaskyDemo.jsx:201-215`).
- **Unsaved changes on Back/Forward:** if the prompt keeps the person on the page, the URL is restored with a new `pushState` (`restoreUrl`, `:248-253`).

---

### B1.3 Roles and permissions — `src/model/permissions.js`

#### B1.3.1 Role model
- **Roles:** `owner`, `manager`, `member`, `guest`.
  - The owner is the workspace creator (`state.ownerId`) and is never on the Team list.
  - Other roles come from `set.members[].role` via `teamRole()`.
  - There is no ownership transfer.
- **Project access** (`canAccessProject`, `:131-136`):
  - Owner: every project.
  - Guest: only projects whose `memberIds`, folder `shareIds` or space `shareIds` include them (`projectGuestIds`, `:106-111`).
  - Member/Manager: every project except those whose `removedIds`, folder `shareRemovedIds` or space `shareRemovedIds` include them (`projectRemovedIds`, `:114-123`).
- **Trimmed view** (`scopeStateToGuest`, `:172-280`; applied when `needsScope`, `:151-159`: always for guests, and for members/managers who were taken off something):
  - spaces/folders/projects are limited to accessible ones; guests don't see empty spaces; managers still see empty folders;
  - tasks, notifications, comments/metadata/activity/reactions are limited to visible tasks;
  - other people's personal state is reduced to their `followed` map (managers keep all);
  - project notes and legacy per-project sprints are limited to accessible projects;
  - trash: non-managers see their projects' items, managers all except hidden projects;
  - personal notes tagged with a hidden project lose the tag;
  - `page: "team"` becomes the dashboard for limited roles.
- **Share rules enforced in `setState`** (TM:840-856):
  - only the owner takes a manager off (or puts them back on) a space/folder/project;
  - nobody takes the owner off;
  - a trimmed view can't touch hidden places or reuse their names (`touchesHiddenPlaces`, `:444-460`).
- **Role change or removal from the team** (TM:856-864, `accessResetUids` `:378-394`, `clearProjectAccess` `:342-371`): every share/removal list entry for those uids is cleared. A new guest starts with no projects; a new member or manager starts with all of them.

#### B1.3.2 Settings permission function (`canEditSetting`, `:73-83`)
- `team.members`: Owner or Manager.
- `company.*` and `tasks.billableDefault`: Owner only.
- `tasks`, `depts`, `work`, `sprints`, `team`: Owner or Manager.
- `profile`, `notif`, `prefs`: everyone.
- Anything else: nobody.
- Enforced again in `setState` for any `set` change (TM:784-805). Personal keys (`PERSONAL_SETTING_KEYS`: name, title, dept, notif, dateFmt, time24, navHidden) live in `profiles[uid]`, never in the workspace `set`.
- Each person can only change their own `profiles`, `settingsDrafts` and `apiTokens` entries (TM:821-832). Guests can't write `apiTokens`; limited roles can't write `imports` (TM:817-824).

#### B1.3.3 Task-level rules (TM:346-356 and `setState` TM:866-1000)
- `canDeleteTask(id)` = `canMoveTask(id)` = the person can open the task's project. This gates editing a task, moving it between sprints, timing it, logging time, the Outcome field, and so on.
- **Limited roles** (TM:983-1000): can't change spaces, open the space/project dialog (`spx`) or the status editor (`sed`). Task edits are refused unless the task is in a project they can see. Assignee/manager must be active members of the project (otherwise the change is rejected; moving a task to another project resets an invalid assignee/manager to the actor).
- **Subtask depth limit** (Settings → Tasks → Subtask levels) is enforced for new subtasks and re-parenting (TM:916-933).

#### B1.3.4 Role × capability matrix (as experienced in the UI)

| Capability | Owner | Manager | Member | Guest | Source |
|---|---|---|---|---|---|
| Sign in / enter workspace | ✓ | ✓ (on Team list) | ✓ (on Team list) | ✓ (on Team list) | `workspaces.js:88-113` |
| See all spaces/projects | ✓ | ✓ except projects/folders/spaces they were taken off | ✓ except taken off | ✗ only projects shared with them | `permissions.js:131-136` |
| Create spaces / projects / folders | ✓ | ✓ | ✗ | ✗ | TM:983-985, TM:1793 (`ct.canCreateProject`) |
| Share a space/folder/project (add guests, take people off) | ✓ (can take managers off) | ✓ (members and guests only; not managers) | ✗ | ✗ | TM:1905, TM:1949-1960, TM:840-856 |
| Edit status lists (status editor) | ✓ | ✓ | ✗ | ✗ | TM:983-985 |
| Create / edit tasks in accessible projects | ✓ | ✓ | ✓ | ✓ (only in shared projects; can't create a task with no shared project) | TM:2782-2783 |
| Delete tasks (to Trash) | ✓ | ✓ | ✓ (accessible) | ✓ (accessible) | TM:346-353 |
| Restore / delete forever from Trash | all | all (except hidden projects) | only items they deleted | only items they deleted | TM:605-611 |
| Start a timer / log time on a task | ✓ (accessible task) | ✓ | ✓ | ✓ | TM:1678-1688 |
| Edit own time entries | ✓ | ✓ | ✓ | ✓ | TM:2657 |
| Delete **other people's** time entries (Log time list) | ✓ | ✓ | ✗ | ✗ | TM:2659, TM:2668 |
| Set the manager estimate (`pmEstimate`) | ✓ | ✓ | only if they are the task's manager | only if they are the task's manager | `managerTime.js:75` |
| Log manager time | the task's manager only | same | same | same | `managerTime.js:116` |
| See Sprints page | ✓ | ✓ | ✓ | ✓ (tasks limited to shared projects) | `sprints.js:648-663` |
| Create / edit / start / complete / delete sprints | ✓ | ✓ | ✗ | ✗ | `sprints.js:244`, `:830-840` |
| Add tasks to a sprint / change a task's Sprint and Outcome | ✓ | ✓ | ✓ (tasks they can edit) | ✓ (tasks they can edit) | `sprints.js:501-516`, `:703`, `:741` |
| Sprint overview tab | ✓ | ✗ | ✗ | ✗ | `sprints.js:661` |
| Team page (`/team`) and Team sidebar item | ✓ | ✓ | ✗ (falls back to dashboard) | ✗ | `routes.js:300-306`, TM:1128 |
| Timesheet / Workload pages | ✓ | ✓ | ✓ | ✓ (only shared projects' data) | README, B2 |
| Settings: Profile / Notifications / Preferences | edit | edit | edit | edit | `permissions.js:80-81` |
| Settings: Workspaces tab | if approved creator or more than one workspace | same | same | same | `TaskyDemo.jsx:58-60` |
| Settings: General (company) | edit | view-only | view-only | view-only | `permissions.js:76` |
| Settings: Tasks (default priority, subtask levels, global statuses) | edit | edit | view-only | view-only | `permissions.js:78` |
| Settings: Tasks → Billable by default | edit | view-only | view-only | view-only | `permissions.js:76` |
| Settings: Departments | edit | edit | hidden | hidden | TMB:9152, `routes.js:309` |
| Settings: Work schedule | edit | edit | view-only | view-only | `permissions.js:78` |
| Settings: Sprints (sprint rules) | edit | edit | hidden | hidden | TMB:9152, `routes.js:309` |
| Settings: Team and roles | edit | edit (the code lets a manager invite or promote people to Manager, and demote or remove themselves; see B3 §11) | view-only | view-only, trimmed list, no emails | `permissions.js:74-75`, TMB:8890 |
| Settings: Trash | ✓ | ✓ | ✓ (own deletions) | ✓ (own deletions, shared projects) | B3 |
| Settings: Imports / Exports | ✓ | ✓ | hidden | hidden | TMB:9172-9174, `routes.js:309` |
| Settings: Tasky API tokens (own) | ✓ | ✓ | ✓ | hidden | TMB:9174, `routes.js:311` |
| Create workspaces | if an approved creator (email list), independent of role | same | same | same | `workspaces.js:118` |

The matrix rows above are exactly what the code enforces. For the subtleties of manager-on-manager changes in the Team list, see B3 §11 and the uncertainties at the end.

---

### B1.4 Time tracking core

#### B1.4.1 Data model of a time entry (`task.logs[]`)
- `{ id?, who: uid, date: "YYYY-MM-DD", time: "HH:MM" (start), workMins: number (typed working minutes), mins: number (logged minutes including the break share), note: string, billable: boolean }`.
- Older entries may lack `id` (a `legacy-{idx}` key is generated in the UI, TM:2645), `workMins`, `time`, `date` (they may have a `when` label) or `billable`. A missing `billable` is treated as non-billable.
- Entries are created by the Log time dialog (TMB:4211-4239), the timer stop (TM:1715-1781) and Timesheet cells (see B2).

#### B1.4.2 Duration parsing and validation (`src/lib/timeEntries.js`, `src/lib/workSchedule.js`, `src/lib/tasks.js:24-45`)
- **`parseEntryDuration`** (`timeEntries.js:8-14`) accepts:
  - `H:MM` (minutes 00–59);
  - otherwise `parseWorkDuration` (`workSchedule.js:3-14`): `""`/`"0"` → 0; matches `^(\d+(\.\d+)?\s*h(\s*\d+\s*m)?|\d+\s*m|\d+(\.\d+)?)$` (for example "1h 30m", "1.5h", "45m", "2" meaning hours); anything else → `null`.
- `parseDurationMinutes` (`lib/tasks.js:24-45`) is the lenient parser used for stored labels. It understands h/m/s parts; a bare number is hours.
- **`entryDurationError`** (`timeEntries.js:23-37`):
  - empty → no error;
  - unparseable → "Try a format like 1h 30m, 45m or 1:30.";
  - over 1440 min → "One entry can be up to 24h. Enter the time you worked, or log the rest separately.";
  - 0 (unless `zeroOk`, Timesheet cells) → "Enter at least 1 minute."
- **`validateTimeEntry`** (`:110-128`), used by the entry editor:
  - empty → "Enter the time you worked.";
  - then the duration errors above;
  - bad date → "Choose a valid date.";
  - bad time → "Choose a valid time.";
  - total with break above 5,256,000 min (about 10 years) → "The total time is too large."
- **Soft warning** (`entryWarnings`, `:84-97`): "This entry is in the future." when the date is after today, or it is today and the start time is later than now. Never blocks saving.

#### B1.4.3 Breaks: working time vs logged time (`src/lib/workSchedule.js`)
- **Concept:** people type *working* time; the app stores *logged* time = working time plus a proportional share of the daily break, so that time adds up to the working day including breaks.
- **`breakMinutesFor(settings, dateOrWeekday)`** (`:16-25`):
  - the weekday is taken from the date at T12:00Z;
  - if the weekday is in `breakDays` and `breaks[weekday]` exists, that day's override is used, otherwise the default;
  - if a `duration` string is set, it is parsed (invalid → 0); otherwise end − start (`breakEnd − breakStart`, or the per-day `e − s`), floored at 0.
- **`workdayMinutes`** = `workEnd − workStart` (≥ 0) (`:64`).
- **`workToTotalMinutes(work, settings, date)`** (`:51-55`) = `round(work × (day/(day − break)) × 60)/60` when `day > break > …` and `day > 0`, else `work`.
  - Example: a 9h day with a 1h break gives a factor of 9/8, so 8h worked becomes 9h logged.
- **`entryMinutes`** = `Math.round(workToTotalMinutes(...))` (`timeEntries.js:43-45`).
- **`breakSplit(mins, workMins)`** gives the tooltip "1h worked + 8m break" (`:48-52`).
- **`validateWorkSchedule`** (`workSchedule.js:27-49`; used by Settings → Work schedule):
  - "End time must be after start time." when the day length is 0;
  - "Enter break time like 1h or 30m." for an invalid break duration;
  - "Break time must be shorter than the working schedule." when a break is ≥ the day.
- **Estimates use the same factor** (see B1.4.7). Workload/Timesheet capacity counts the break too (TMB:430-431, B2).

#### B1.4.4 Timer — `src/lib/timer.js`, `src/components/shared/TimerControls.jsx`, TM:1675-1781, TM:2862-2963
- **State** `timer` (one per person, a personal key in the account state list `K_` at `permissions.js:504`): `{ taskId, startedAt (ms, null while paused), elapsedMs, paused, since (first start ms) }` (`timer.js:3-14`).
  - It counts wall-clock time, so it keeps running while the app is closed.
  - `timerElapsedMs = elapsedMs + (now − startedAt if running)` (`:17-20`).
- **Who can time a task** (`canTimeTask`, TM:1678-1688): an existing, non-draft, non-`_` task in a project the person can see, and `canMoveTask`.
- **Entry points:**
  - Task detail "Time log" row: a small round play button "Start timer" (`TaskTimerControls`, `TimerControls.jsx:155-189`; mounted at `TaskDetailView.jsx:817`). While this task is timed it shows a red Stop button plus the ticking clock.
  - Timesheet rows also show timer controls (B2).
  - Header pill (`HeaderTimer`, `TimerControls.jsx:85-146`; `Topbar.jsx:228`): clock icon (blue running, grey paused), `H:MM:SS` clock, "· Task name" (max 160 px, ellipsis), a Resume button (paused only) and Stop. Clicking the pill opens the task.
- **Start** (TM:1691-1705):
  - with no timer → `newTimer(id)`;
  - same task while paused → resume;
  - same task while running → nothing;
  - another task's timer → `timerSwitch: {to}`, which opens the **"Switch timer?"** dialog (`TimerControls.jsx:191-252`): "The timer on “{from}” has {worked} worked. Log that time before starting “{to}”, or discard it." with the buttons:
    - **Cancel** (autofocus; also Escape or a backdrop click);
    - **Discard and switch** (new timer on the target, old time dropped);
    - **Log time and switch** (`stopTimer(null, to)`).
- **No Pause button.** A timer becomes paused only when Stop opens Log time and that dialog is closed without saving (comment at `TimerControls.jsx:57-60`). The model has `toggleTimerPause` (TM:1706-1711) and the pill shows Resume when paused.
- **Stop** (TM:1715-1781):
  1. If the task is no longer timeable, the timer is cleared silently.
  2. The timer is paused and the Log time popover opens anchored at the clicked control (or `[data-timer-anchor]`) with: `logDraft = formatDuration(timerWorkMinutes)` (minutes rounded to the nearest, minimum 1), date = today, start time = the timer's `since` rounded **down to 15 min** if `since` was today, else now rounded down to 15 min, note empty, billable = the workspace default.
  3. **It saves immediately** (no confirmation) through the dialog's save. On success, the timer is cleared and `next` (the switch target) is started.
  4. If the worked time is under a minute → `timerWorkMinutes` is never 0 because of `max(1, …)`. Note: the code path `if (!timerWorkMinutes(paused))` is effectively unreachable, so sub-minute timers log 1 minute. *(Flagged.)*
  5. If the save fails (for example, more than 24h → the duration error shows), the dialog stays open with a timer note: "Timer: {worked} worked. Closing this keeps the timer paused." The Cancel button is relabelled **"Discard time"** (clears the timer without an unsaved prompt) (TM:2933-2962).
- **Stale timer:** if its task was deleted or access was lost, the header clears it quietly (`HeaderTimer` effect; `clearStale`, TM:2886-2891).
- **Screen-reader announcements** (`TimerControls.jsx:93-112`): "Timer started for {task}", "Timer paused", "Timer resumed", "Timer stopped". The clock itself is `aria-live=off`.
- A single shared 1-second tick drives every visible clock (`useTimerNow`, `timer.js:40-71`).

#### B1.4.5 Log time dialog — `src/components/views/LogTimeDialog.jsx`, view model `tl` at TMB:4196-4405, overrides TM:2640-2683 and TM:2929-2962
- **Opened by:**
  - task detail "Time log" (`e.dt.openLog`, `TaskDetailView.jsx:823`; disabled when read-only);
  - a Timesheet cell (B2);
  - the timer's Stop.
  - It is a popover (state `menu: {type: "tlog", id}`), mounted lazily at `AppShell.jsx:269`.
- **Header:** "Log time" with a close ×.
- **Time spent input:** placeholder "Working time (ex: 3h 20m)"; `DurationSuggest` chips under it (B1.4.8).
  - Below it, the error (`durationError`), or the helper `"{X} including break"` when valid, or "Enter working time; break is added when saved.".
- **Date button** (full numeric date, for example "Oct 19, 2026") opens a `CalendarGrid`. **Time button** ("10:00 am"/"10:00") opens `TimeList`: 96 slots, every 15 min (`DateTimePickers.jsx:141-144`). Opening one closes the other. Defaults: date = today, time = now rounded down to 15 min (set by the opener, TMB:3279-3295; "10:00" only as a fallback when `logTime` is empty, TMB:4221); from the timer: its start time.
- **Warnings line:** the future-entry warning.
- **Notes** textarea (placeholder "Notes"). Enter saves, Shift+Enter adds a new line; Enter is ignored while an IME is composing.
- **BillableSwitch** (`src/components/shared/BillableSwitch.jsx`): a "$" switch, blue when billable (tooltip "Billable"/"Non-billable", `role=switch`, `aria-label="Billable"`). Its default is `set.billableDefault` (owner setting) until toggled (`logBillable` null = default) (TMB:4203-4209).
- **Cancel / Save:** Save is pale `#9CC7EA` until the duration is valid (> 0, ≤ 1440, total ≤ 5,256,000).
- **Save** (`Vb`, TMB:4211-4239): appends `{who: me, date, time, workMins, mins: entryMinutes, note: trimmed, billable}`, clears the draft, note and billable override, and opens the entries list. Escape closes only this dialog (the task panel stays open).
- **"Logged by person" block** (`timeLogPeople`, `managerTime.js:141-175`): shown when ≥ 2 people are involved (assignee and manager always listed, plus anyone who logged). Each row has avatar/initials, first name, role tag (assignee/manager, or none when the same person), "logged / estimate", and red when over the estimate.
- **Entries list** (collapsible header "Time entries (n)" and total `Be(sum mins)`, LogTimeDialog.jsx:249), newest first. Edit/delete controls on entries you may not change are shown **disabled**, not hidden (LogTimeDialog.jsx:270, 325). Each row has:
  - who logged it (avatar, tooltip "Logged by {name}");
  - `when` = full date + `entryTimeRange` ("10:00–11:30 am"; the am/pm shows once when both ends are in the same half; 24-hour when that preference is set) (`timeEntries.js:64-78`);
  - a "Billable" indicator;
  - amount, with the break-split tooltip;
  - note;
  - **edit** (opens the Time entry editor; only for **your own** entries in an accessible task);
  - **delete** ("Delete entry"; your own entries, or anyone's if you are Owner/Manager; no confirmation; checks the entry is unchanged by id or deep-equality) (TM:2640-2681).
  - Empty: "No time logged yet." (LogTimeDialog.jsx:352).

#### B1.4.6 Time entry editor — `src/components/views/TimeEntryEditor.jsx`, TM:481-574 and TM:2684-2747
- **Opened** from an entry row (Log time list, Timesheet entries view). Only for your own entries in accessible projects (`openTimeEntry`, TM:481-517). If another entry is open with unsaved changes, the leave prompt asks first.
- **Draft** `logEdit`: `{taskId, entryId, index, base (clone), baseWork, baseDate, baseTime, duration (formatted), date, time, note, billable, error}`.
- **UI:**
  - header with the task name and status ring (struck through when done) and the author avatar ("Logged by {name}");
  - fields: "Edit working time" (placeholder "Working time (ex: 3h 20m)"), date and time pickers ("Edit entry date: …", "Edit entry time: …"), Notes ("Add notes"; Enter saves);
  - the inclusive-time helper, warnings, errors;
  - footer: BillableSwitch, Cancel, Save (disabled until valid).
- **Save** (`saveTimeEntry`, TM:518-574). Errors:
  - not your entry or no access → "You can only edit your own time entries in accessible projects.";
  - the entry changed elsewhere → "This entry changed elsewhere. Close and reopen it before editing.";
  - deleted → "This time entry was deleted. Close the editor to continue.";
  - then `validateTimeEntry` errors.
  - Not dirty → just closes. Dirty → `applyTimeEntryEdit` (`timeEntries.js:130-150`): `workMins` and `mins` are recomputed **only if** the duration or date changed (so a break-schedule change doesn't silently alter old entries); `note` is trimmed; `billable` is set.
- **Dirty check** (`isTimeEntryDirty`, `timeEntries.js:99-108`): duration, date, time, note (trimmed) or billable differs. Closing a dirty editor asks (priority 1).

#### B1.4.7 Estimates — `src/lib/estimates.js`, `src/components/shared/EstimateEditor.jsx`
- **Task fields:**
  - `estimate` (label including the break share, for example "9h");
  - `estimateDays` (`{date: minutes incl. break}`, per-day plan);
  - `estimateWork` (working minutes typed);
  - `estimateWorkDays` (`{date: working minutes}`);
  - `pmEstimate` (manager's own label, see B1.4.9).
- **`buildEstimate(workDays, workTotal, settings, date)`** (`estimates.js:12-24`): converts each day's working minutes with `workToTotalMinutes(day)`; the total is the sum or the converted total.
- **`estimateMinutes(task)`**: the sum of valid `estimateDays` entries, else parses `estimate` (`:62-71`). **`withWorkEstimate`** shows the working values in the editor (`:4-10`).
- **Span** (`taskDateSpan`, `:34-46`): from `start` (if before `due`) to `due`; count of days inclusive; no due → `{start: null, count: 1}`. **`taskSpanDays`** pages 31 days at a time (`:48-60`).
- **`estimateByDay(task)`** (`:73-97`): with no due → `{}`; no `estimateDays` → the whole estimate sits on `due`; days outside the span are moved onto `due`.
- **`syncEstimateDays(next, prev)`** (`:99-149`, applied on task changes):
  - if only the `estimate` label changed, it resets the plan to the due date (or drops the day maps when there is no due);
  - if days changed or dates moved, it re-buckets via `estimateByDay` and recomputes the label.
  - **`shiftEstimateDays`** moves the plan when dates shift (`:151-171`).
- **Validation helpers:** `isIsoDate` (round-trip check, `:173-177`), `isValidMinutes` (> 0, ≤ 5,256,000, whole seconds, `:179-180`).
- **Estimate popover** (`EstimateEditor.jsx:18-309`; opened from task detail, `TaskDetailView.jsx:1840`):
  - Title "Time estimate", with the InfoTip "Enter working time. Proportional break time is added when saved." plus, for multi-day tasks, "Changing the total places it on the due date. Edit days below to plan time separately.".
  - Main row label: the assignee's first name ("· total" for multi-day) when there is a separate manager; else "Total" (multi-day), the due date, or "Estimate". Input placeholder "e.g. 2h 30m", autofocus, with DurationSuggest.
  - **Multi-day:** one input per day (weekday + date, placeholder "Empty"). Editing days recomputes the total; editing the total puts it all on the due date. Spans over 31 days page with "Previous days" / "Next days".
  - **Manager row** (when `people` is given): avatar, first name and "manager"; input "{first}'s estimate as manager" (placeholder "–", disabled unless allowed); DurationSuggest; a "Total" line = main + manager estimate.
  - **Parsing** (`parseEstimateInput`, `:324-338`): ""/"0" → 0; must match the work-duration regex; 0 ≤ minutes ≤ 5,256,000.
  - **Errors:**
    - "Enter time like 2h or 30m.";
    - "The total including break is too large. Enter a shorter duration.";
    - "Enter {first}'s time like 2h or 30m." (manager estimate invalid or not savable).
  - Save → `onSave(estimateDays, estimate, {estimateWork, estimateWorkDays})`. Cancel, outside click or Escape closes through the unsaved-changes guard; it registers a draft `estimate:{taskId}`, so leaving with edits asks.

#### B1.4.8 DurationSuggest — `src/components/shared/DurationSuggest.jsx`
- While the text ends in a bare number it offers chips (`durationSuggestions`, `:6-21`):
  - `n ≤ 24` with nothing before → "{n}h";
  - an integer `< 60` → "{n}m", or "{Xh} {n}m" after an hours part;
  - nothing before and `n > 24 && n ≥ 60` → "{n}m".
  - No chips after minutes or other text. Duplicates are removed.
- `onMouseDown` keeps focus in the field. Picking a chip replaces the text. Used in Log time, the Time entry editor, the estimate editor and the manager estimate field.

#### B1.4.9 Manager time — `src/model/managerTime.js`
- **Applies** when the task's manager `pm` differs from its assignee (`hasSeparateManager`, `:24-29`; drafts excluded; a missing pm or assignee defaults to the viewer).
- **`pmEstimate`** is the manager's own estimate label. It counts in the manager's Workload and sprint load, not the assignee's.
- **Normalising** typed text (`normalizeEstimate`, `:41-54`): ""/"0" → clear; only `[\d.:\shm]`; `H:MM` or the lenient parse; must be > 0 and ≤ 999h; stored as a label like "1h 30m".
- **Task detail values** `dt.mgr` (`managerTimeVals`, `:60-132`):
  - the assignee's logged time (entries not by pm) vs the main estimate; the main "Time log" turns red `#B91C1C` when the assignee's own time exceeds the main estimate (manager entries don't count);
  - manager logged vs `pmEstimate`, with `pct` (capped at 100) and `over`;
  - `canEdit` = not read-only, can edit the task, and (is the pm **or** Owner/Manager role);
  - `canLog` = is the pm (Log time always logs as "you");
  - `saveEstimate` writes or clears `pmEstimate` and returns false for unreadable text.
- **Manager entries** are ordinary `logs` with `who = pm`, so they appear in the manager's Timesheet and the Time report.
- The **Timesheet "Add task" picker** also lists tasks you manage, and **Workload** counts your `pmEstimate` on tasks you manage (B2).

#### B1.4.10 Billable
- **Workspace default** `set.billableDefault` (Settings → Tasks → Time tracking; Owner only; B3) is the initial state of the BillableSwitch in Log time (TMB:4203-4209). The editor uses the entry's own value.
- **Stored per entry** as `billable: true/false`; a missing value means non-billable (TM:503, `timeEntries.js:106`).
- Used by the Time report billable filter and totals (B2 §4).

---

### B1.5 Sprints

#### B1.5.1 Data model (`src/model/sprints.js:9-36`)
- `state.sprints.workspace = [sprint]`: one list shared by the whole workspace (`permissions.js:611-614`).
- **Sprint shape:**
  - `{ id, name, goal, start, end, status: "planned"|"active"|"done", createdAt, createdBy, startedAt?, doneAt?, doneStats? }`;
  - `doneStats = { total, done, out, outDone, sprintDepts, outDepts, outcomes }`, frozen at completion.
- **Legacy** per-project lists `sprints[projectId]` are read as one list (`sprintList`, `:81-87`) and rewritten under `workspace` on the next change (`withList`, `:106`).
- **Tasks:**
  - `task.sprintId` (membership);
  - `task.outOfSprint = sprintId` (unplanned work recorded for that sprint);
  - `task.outcome = true` (main task is a sprint outcome).
  - A task with no `sprintId`, or with an id of a deleted sprint, is in the backlog if open.
- **Status chips** (`SPRINT_STATUS`, `:43-47`): Planned (grey `#F3F4F6`/`#374151`), Active (`#E6F4FF`/`#0060AD`), Completed (`#DCFCE7`/`#166534`).
- **Order** (`sprintsOf`, `:90-97`): active, then planned by start date (then createdAt), then completed by end date, newest first.

#### B1.5.2 Working days and dates
- Working days come from `set.workDays` (default Mon–Fri, `[1,2,3,4,5]`) (`:56`).
- **`firstWorkDay`** (`:58-62`), **`endAfterWorkDays(start, count)`** (`:64-71`), **`workDaysBetween`** (inclusive, `:73-78`), **`workDates`** (`:135-140`).
- **New sprint draft** (`newSprintDraft`, `:220-229`):
  - name "Sprint {n+1}", where n is the current number of sprints in the list (completed ones included, deleted ones not), so names can repeat after a deletion;
  - goal "";
  - start = the first working day after the latest end of any open sprint (if that is ≥ today), else today (moved to a working day);
  - `days = sprintDaysOf(settings)` (default 10, valid 1–60).
- **Draft validation** (`sprintDraftError`, `:118-124`):
  - "Give the sprint a name." (trimmed empty);
  - "Choose a start date." (start or end not ISO);
  - "The end date must be on or after the start date.";
  - "A sprint can be at most 3 months long." (more than 92 days between).

#### B1.5.3 Sprints page (`/sprints`) — `src/components/views/AllSprintsView.jsx:1054-1366`, VM `allSprintsVals` (`sprints.js:648-663`) over `scopedSprintVals` (`:236-640`); wired at TM:2194 (hidden while a task detail is open over it)
- **Scope:** sprints are visible to everyone. Tasks are those in projects the viewer can open (`canSeeInProject`), excluding drafts, deleted tasks and `_` ids (`:259-264`).
- **Toolbar (left):**
  - the **sprint picker** (`SprintPicker`, `:763-848`): a button with the current sprint's name and, if not active, its status chip. The listbox has sections "Active", "Upcoming", "Previous"; each item shows the name, date range (`formatDateRange`, or "No dates") and a check;
  - **"New sprint"** (Owner/Manager).
  - The default sprint is the active one, else the next planned one, else the latest completed one (`defaultSprintId`, `:1051-1052`).
- **Toolbar (right),** when a sprint exists:
  - **"Reset"** (tooltip "Back to my tasks"), shown when the assignee filter isn't you.
  - **Assignee filter** (`FilterDropdown`, `:28-134`): "Assignee: Everyone/…", a searchable list ("Search people") with task counts. You come first; "Unassigned" (key `~`) comes last; only people with tasks in this sprint or its out-of-sprint list are offered.
  - Segmented control "Show": **My tasks** | **Team** | **Sprint overview** (owner only).
  - The **Department filter** is implemented but hidden (`dept = ""`, `:1061-1062`).
- **Sprint card header** (`:1186-1229`): the name, and a progress line:
  - completed sprint, Team view: "{doneCount} of {total} done" (from `doneStats`);
  - My tasks: "{done} of your {n} task(s) done";
  - otherwise: "{done} of {n} done".
  - Actions:
    - **"Start sprint"** (Owner/Manager, planned sprint; disabled with the tooltip "Complete the active sprint first" when another is active).
    - **⋯ menu** (`SprintMenu`, `SprintsView.jsx:415-475`): "Add tasks" (any viewer, sprint not done), "Edit sprint" (manager roles, not done), "Complete sprint" (manager roles, active), "Delete sprint" (manager roles, red). The menu only renders when `canManage || !isDone`.
- **My tasks / an assignee picked:** `SprintTaskTable` (`src/components/views/SprintTaskTable.jsx:106-183`):
  - columns Name, Assignee, Priority, Due date, Department;
  - grouped by status in the order To Do, In Progress, In Review, Blocked, then any custom statuses, then **Complete** (collapsed by default), each with counts and a coloured chip;
  - clicking a row opens the task;
  - the due label is "Today"/"Tomorrow"/date, red when overdue;
  - priority colours: Urgent `#DC2626`, High `#F59E0B`, Medium `#8B5CF6`, Normal `#0091FF`, Low `#9CA3AF` (`:23`).
  - **Empty texts:**
    - "You had no tasks in this sprint." (completed sprint, yourself);
    - "You have no tasks in this sprint yet." (yourself);
    - "No tasks here yet. Use “Add tasks” in the ⋯ menu to plan this sprint." (someone else, sprint open);
    - "No tasks." (someone else, sprint completed).
  - **Footer** (open sprints, not Unassigned): `PersonLoad` (`:252-274`). An avatar and a bar of `planned/capacity` (capped at 100%), coloured red `#DC2626` above the max, amber `#F59E0B` below the min, else blue. Text "{planned} / {capacity}" plus "· above {max}%" or "· below {min}%".
- **Team view:** `TeamTable` (`:901-1040`):
  - Rows: every **member** (non-guest directory people, plus guests with their own hours in Sprint rules) even with nothing planned, plus anyone else with planned work. Sorted by planned descending.
  - Columns: chevron, Person, Tasks (count assigned), Available ("{days} day(s)" after days off), Progress (bar `completed/planned` and %), Hours ("{planned} / {capacity}", coloured by level, tooltip "Above the {max}% maximum"/"Below the {min}% minimum").
  - Clicking a row expands a breakdown: the assigned tasks (status ring, name, due, priority, estimate) and the tasks they manage with `pmEstimate > 0` (tagged "Manager", showing the manager estimate). Empty: "No tasks in this sprint yet.". Empty table: "No one in this department.".
  - **Footer `TeamTotal`** (`:614-662`, open sprints): "Team · {n} people", a **"{free} free"** link (`FreePeople`, `:178-250`) opening "Free time in {sprint} · {n} people" (most free first; each row shows "{planned} of {capacity} planned" and the free hours; clicking filters the page to that person, tooltip "Show {first}'s tasks"), a team progress bar, and "{sum planned} / {sum capacity}" coloured by the team level.
- **Out of sprint section** (`:1253-1286`), shown when the sprint is active, or completed with out-of-sprint tasks:
  - Header "Out of sprint" with "{done} of (your) {n} done".
  - Team view: TeamTable with `estimateOnly` (no Available/Progress, column "Estimated time", only people with planned or tasks; empty "No out of sprint tasks.").
  - My/assignee view: SprintTaskTable (empty: "You have no out of sprint tasks." / "No out of sprint tasks."), plus the `OutOfSprintProgress` footer: completed estimate vs all estimates (`:276-294`).
- **Sprint overview** (owner only; `SprintOverview`, `:562-606`):
  - 4 stat tiles:
    - **Total tasks** = sprint tasks + out-of-sprint (tooltip when out-of-sprint wasn't recorded);
    - **Completed** % = (done + outDone)/all, "—" if not recorded;
    - **Out of sprint** count, "—" if not recorded;
    - **Out of sprint completed** %, "—" when not recorded or none (tooltip "No out of sprint tasks").
  - **DepartmentTable "Sprint tasks"** (`:355-432`): per department (`No department` for none), Done "x/y", progress, expandable to people. Empty: "No tasks in this sprint yet."; not recorded: "Not recorded for this sprint.".
  - **"Out of sprint tasks"** department table, hidden for planned sprints.
  - **OutcomeTable "Sprint outcome"** (`:486-560`):
    - header "Achieved" = steps done of all steps;
    - columns Outcome, Status, Assignee, Due date, Steps ("x of y steps done");
    - empty: "No outcomes yet. Set a task’s Outcome to Yes to list it here."; not recorded: "Not recorded for this sprint.".
- **No sprints:** an empty card "Plan your first sprint", "A sprint is shared by every project, usually the next {sprintDays} working days. Create one, add tasks from the backlog, then start it." Then the button "Create the first sprint" (manager roles), or the note "Owners and managers create sprints." (`:1288-1303`).

#### B1.5.4 Sprint dialogs (`src/components/views/SprintsView.jsx`)
- **New / Edit sprint** (`SprintDialog`, `:198-295`):
  - Titles "New sprint" / "Edit {name}"; buttons "Create sprint" / "Save", plus Cancel.
  - Fields: **Name** (maxLength 80, autofocus); **Start date** and **End date** buttons showing "Mon, Dec 21, 2026" (or "Pick a date") that open an inline `CalendarGrid`. The end picker has `min = start`.
  - A new sprint's end defaults to `endFor(start, sprintDays)`. Picking a new start keeps the length in working days (`pickStart`, `:212-216`).
  - The goal field isn't shown; any saved goal is kept.
  - The validation error shows after the first submit (`role=alert`).
  - On create, the new sprint becomes the picked one.
- **Complete** (`CompleteDialog`, `:297-368`):
  - "Complete {name}?" — "{done} of {n} task(s) is/are complete." plus, when unfinished > 0, "{k} unfinished task(s) will move to:".
  - Radio group: the next planned sprint's name ("Next planned sprint"), or "Next sprint" ("A new sprint is created right after this one"); or "Backlog" ("Plan them again later").
  - Buttons Cancel / "Complete sprint".
- **Delete** (`ConfirmDelete`, `:370-413`): "Delete {name}?" — "Its {n} unfinished task(s) go(es) back to the backlog. " (only when unfinished > 0) + "The tasks themselves aren’t deleted." Buttons Cancel (autofocus) / red **Delete sprint** (SprintsView.jsx:383-404).
- **Add tasks** (`AddTasksDialog`, `AllSprintsView.jsx:668-760`):
  - "Add tasks to {sprint}" — "From the backlog of every project · {filter note}".
  - Search "Search tasks, projects or people" (name, project or assignee name), "Select all shown tasks" checkbox, "{n} task(s) in the backlog".
  - Rows are `TaskRow` with project, parent ("↳ parent"), due (red when overdue) and estimate. Only tasks the person can move are listed.
  - Empty: "No backlog tasks match." / "The backlog is empty: every open task is in a sprint.".
  - Button "Add tasks" when nothing is picked (disabled), "Add {n} task(s)" once something is picked (AllSprintsView.jsx:751).
  - The backlog is narrowed by the page's Assignee filter.
  - **Dead code:** `TaskRow` has a "Back to backlog" remove button (`onRemove`, SprintsView.jsx:155-166) that no caller passes (only caller AllSprintsView.jsx:730). Do not restore.

#### B1.5.5 Sprint actions (model; `sprints.js:501-639`)
- **`create`** (manager roles; valid draft): `{id: createId(), name trimmed, goal trimmed, start, end, status: planned, createdAt, createdBy}`.
- **`update`:** name, goal, start and end only.
- **`remove`:** drops the sprint and removes `sprintId` from **all** its tasks (unfinished tasks go back to the backlog, finished ones lose the link).
- **`start`:** only planned and only when no sprint is active → `status: active`, `startedAt`.
- **`complete(id, moveTo)`:** only active.
  - `moveTo` = a planned sprint id, `""` for the backlog, or `"new"`. `"new"` creates "Sprint {n+1}" starting on the first working day after `max(end, today)` with the same working-day count (or the setting).
  - Records `doneStats` (counts, department breakdowns, outcomes with each step's `{id, name, status}` at completion).
  - Moves **unfinished** tasks (status ≠ done) to the target; done tasks keep `sprintId`. Sets `status: done`, `doneAt`.
- **`moveTasks(ids, sprintId)`:** only to an open sprint (or `""`); skips tasks the person can't edit.
- **`defaultTarget`:** the active sprint, else the next planned one.
- **Guard** (`sprintChangesAllowed`, `:830-840`, used at TM:1166): only manager roles may change `sprints`; the prototype drops other changes. Legacy per-project lists may only be dropped, or changed in accessible projects.

#### B1.5.6 Load and capacity formulas (`scopedSprintVals.loadOf`, `sprints.js:321-368`; `sprintRules.js`)
- **Planned(person)** = Σ `workEstimate(task)` of tasks assigned to them in the sprint (`estimateWork` if numeric, else the parsed `estimate`; i.e. **working** minutes without the break share, `:127-130`) + Σ `pmEstimate` of tasks they manage where pm ≠ assignee.
- **Completed(person)** = the same, restricted to tasks with status `done`.
- **Logged(person)** = Σ `mins` of entries by them on the sprint's tasks. Computed but not shown on the page.
- **Capacity(person)** = `personTime(settings, daysOff, uid, sprintWorkDates)` (`sprintRules.js:64-75`): for each working date that isn't a day off, add the person's own minutes per day (`ownDayMinutes`: a part-time `workHours[uid]`, or the full-time override `fullHours[uid]`), else the Work schedule's `workdayMinutes − breakMinutesFor(weekday)`. Also returns available `days`.
- **pct** = round(planned/capacity × 100).
- **Level** (`plannedLevel`, `:44-48`): no capacity → "over" if anything is planned; else "over" if pct > max, "under" if pct < min. Completed sprints never show "under" (`levelOf`, `sprints.js:212`).
- **Free** = max(0, capacity × max% − planned).
- **Limits** (`plannedLimits`, `sprintRules.js:35-38`): `planMin`/`planMax` when valid (integers 0–100, max > 0, min ≤ max), else 0/100.
- **Members counted** (`sprints.js:311-313`): directory entries with a uid that are not guests, or are guests with their own hours set (`ownDayMinutes !== null`).
  - Note: `ownDayMinutes` returns 0 (not null) for a part-time entry with unreadable hours, so such a guest counts with 0 capacity.
- **Sprint row stats:**
  - `estLabel` (Σ estimates), `loggedLabel`;
  - `leftLabel` = Σ over unfinished tasks of max(0, estimate − logged);
  - `pct` done;
  - `overCount` (people over);
  - `unfinished`.
  - For completed sprints on the workspace page, `total`/`done` come from `doneStats` (`:383-386`).
  - These summary labels are computed but mostly not rendered on the current page.

#### B1.5.7 Out of sprint (`sprints.js:214-217`, `:666-670`, `:787-822`)
- **Definition** (while a sprint is active): an open task with no valid `sprintId` whose dates overlap the sprint. Overlap: from = `start||due`, to = `due||start`, both ISO, from ≤ sprint.end and to ≥ sprint.start. Creation date doesn't matter.
- **Recording** (`withOutOfSprint`, applied in `TaskyModel.setState`, TM:736). When such a task changes, `task.outOfSprint = activeSprint.id` is stored so it stays counted after it is finished.
  - A task already done before the change (or created done) isn't marked.
  - Joining a sprint clears the mark.
  - Moving its dates outside the sprint clears the mark.
  - Undo and restore from trash (`restoring`) store nothing.
- `isOutOfSprint(task, sprint, ids)` = no valid sprintId and (`outOfSprint === sprint.id` or (sprint active, task not done, dates overlap)).
- **Task detail Sprint field** (`taskSprintVals`, `:678-721`; UI `src/components/views/TaskPlanningFields.jsx:65-103`, mounted at `TaskDetailView.jsx:907`):
  - hidden when there is no active sprint and the task was never in one;
  - with an active sprint, the options are **{active sprint name}** and **"Out of sprint"** only;
  - value: the active sprint if in it, "Out of sprint" if marked or overlapping and open, else empty, with the label showing the task's other sprint name or "Empty";
  - editable only with an active sprint, not read-only, and `canMoveTask`;
  - picking "Out of sprint" removes `sprintId` and sets `outOfSprint`; picking the sprint sets `sprintId` and clears the mark;
  - without an active sprint the field is informational ("which sprint the task is or was in").

#### B1.5.8 Outcome (`taskOutcomeVals`, `sprints.js:727-752`; `isOutcomeOf` `:192-193`; `outcomeTree` `:199-209`)
- **Field "Outcome"** (Yes/No) is shown only on **main tasks** (no existing parent) that are in a sprint (any status). It is editable when the sprint isn't completed, not read-only and `canMoveTask`. Yes sets `task.outcome = true`; No deletes it.
- **Steps** of an outcome = its descendant subtasks (any depth) that are in the same sprint; with none, the task itself is its own single step. A step counts as done if its status is `done` **or `review`**.
- **Outcome order:** by due date (no due last), then name.
- **Completed sprints** show the recorded outcomes with their statuses at completion (`asWas`, `:408-423`). Deleted tasks show the recorded name and status without links.
- A task with Yes stays listed in the outcome of the sprint it was in (`doneStats`), also after it moves on.

#### B1.5.9 Subtasks inherit sprint (`withParentSprints`, `sprints.js:761-775`, TM:733)
- A newly created (not draft, not `_`) subtask without a `sprintId`, whose parent is in an **open** sprint, gets the parent's `sprintId`. It runs before `withOutOfSprint`, and applies to every way of adding a subtask. The subtask can still be moved with its own Sprint field.

#### B1.5.10 Project task list Sprint filter
- Filter → Sprint on project pages (TMB:2617-2647): each **open** sprint ("{name} · Active" for the active one) plus "Backlog". Picking the chosen one again clears it. Hidden when there are no open sprints. Stored in `pjFilters.sprint` ("" / "backlog" / sprintId), applied at TMB:4812-4820 (backlog = not in an existing sprint).

#### B1.5.11 Sprint rules (Settings → Sprints) and HRMS days off
- **Rules** (`src/model/sprintRules.js`; UI `src/components/shared/SprintRulesSection.jsx:21-137`; detailed in B3 §10):
  - `sprintDays` (1–60; default 10; error "Sprint length must be 1 to 60 working days.");
  - `planMin`/`planMax` (integers 0–100, min ≤ max, max > 0; "Planned hours must be from 0 to 100%, with the minimum not above the maximum.");
  - per active person: Full time / Part time;
    - part-time hours a day go to `workHours[uid]` (default "4h" when switched);
    - full-time people show the Work schedule's hours ("8h", or "7h – 8h" when breaks differ by day) and can be given their own `fullHours[uid]`;
    - typing exactly the schedule value removes the override; blurring an empty field restores the default;
    - hours must be > 0 and ≤ 24h: "Enter hours a day like 4h or 4h 30m." (`sprintRulesError`, `:78-87`).
  - Numbers stay as typed text until they are digits only (`setNumber`, `:96-99`). Map keys are kept sorted so toggling isn't a change (`put`, `:102-107`).
- **HRMS days off** (`src/demo/hrms.js`): `model.props.daysOff = { [uid]: ["YYYY-MM-DD"] }` (`TaskyDemo.jsx:483-484`). Sample: Yusuf the 6th working day from today; Amina the 3rd and 4th working days (`shiftWorkdays`). They reduce sprint capacity and available days only. **Timesheet and Workload ignore days off** (README).
- **External dependency:** the rebuild loads days off from the HRMS (open decision 21).

#### B1.5.12 Proposed public API (`docs/api/sprints.md`) — status: proposal
- **Not prototype behaviour and not a parity requirement.** It is a design note kept here because Settings → Tasky API (B3 §14) points at it. API design belongs in architecture.md.
- Base `https://api.tasky.app/v1` (placeholder). Bearer `tsk_…` personal tokens (Settings → Tasky API). JSON; durations in **minutes**; paging `limit` (50, max 200) plus `cursor`/`next_cursor`; rate limit 120/min/token with 429 and `Retry-After`.
- Errors: `{error:{code,message}}` with 401/403/404/422/429.
- Endpoints include `GET /workspaces/{ws}/projects`, `GET /workspaces/{ws}/sprints` (filters `status`, `updated_since`; a `summary` block with tasks_total/done, estimate/manager_estimate/logged/remaining minutes; frozen for done sprints), and `GET /sprints/{id}` (with per-person load).
- Access = the token owner's access; guests can't create tokens.
- `remaining_minutes` = estimate of unfinished tasks minus time logged on them, never below 0 (matches `leftLabel`).
- **Difference to watch:** the app's `workEstimate` uses working minutes (no break share) for load, while `estimate` labels include the break share. The API must say which one `estimate_minutes` means.


---

## Part B2 — Timesheet, Workload, Team, Time report, sample time, people menus


All paths are relative to `D:\Blinto\tasky\tasky-app\src`. `TMB` = `model/TaskyModelBase.js`, `TM` = `model/TaskyModel.js`. Line numbers come from the current files. Short variable names in TMB are de-minified locals and are explained where they matter.

---

#### 0. Shared building blocks used by every section

##### 0.1 Who is "me", what tasks are visible, and roles
- `a` = current person key: `t.personKey()`, which resolves to `props.session.uid || state.currentUid || "unknown"` (TMB:167, TM:343).
- `Q = n.tasks` (TMB:450). `n = this.cur()`. `TM.cur()` (TM:221-240) trims state through `scopeStateToGuest` when `props.enforceAccess && needsScope(...)` (`model/permissions.js:149-160`, `:172-260`). The result:
  - **Guests** see only tasks in projects shared with them (on the project, its folder or its space: `projectGuestIds`, permissions.js:105-111). Draft tasks stay visible, with their project cleared.
  - **Members and managers** "taken off" a project, folder or space don't see its tasks.
  - **Owners** see everything.
  - Every Timesheet, Workload, Team and Time report figure is computed from this trimmed `Q`. A guest's Timesheet and Workload therefore only ever show tasks in shared projects. A manager taken off a project doesn't see that project's tasks or logs in Team views either.
- Roles (TMB:316-320): `ce = profile.role || n.viewRole || "owner"`, `ae` = owner, `ue` = manager, `fe` = member or guest ("limited"), `de` = owner or manager ("can manage").
- `tt(task)` = "my task": not a draft and `(task.assignee || a) === a` (TMB:471-473). **Unassigned tasks count as the current viewer's.**
- `Ke(task)` (TMB:474-476) = I'm the `pm` and someone else is the assignee.

##### 0.2 Work schedule and capacity (TMB:388-436, `lib/workSchedule.js`)
- `ut` = work days, as JS weekdays (0 = Sunday). Default `[1,2,3,4,5]` (TMB:388).
- `E = workdayMinutes(y)` = `workEnd - workStart` in minutes. **The break is included** (workSchedule.js:64).
- `U(weekday)` = `E - breakMinutesFor(y, weekday)` on work days, else 0 (TMB:403-409). This is working time without the break.
- `je` = sum of `U` over the work days, i.e. the weekly working time without breaks (TMB:411-413).
- `Qe(iso)` = day capacity: `E` on a work day, 0 on a day off (TMB:414-420).
- `offDay(iso)` = the weekday is not in `ut` (TMB:423-425). "Days off" means the work-schedule days, not literally Saturday and Sunday.
- `workCols` = the week columns (0 = Monday … 6 = Sunday) that are work days (TMB:427-429). "Hide weekends" shows only these columns.
- `De = E * ut.length` = weekly capacity, break included (TMB:435).
- `capTip(total, brk)` returns `"<total> including <brk> break"` when brk > 0, otherwise "" (TMB:432-434).
- `breakMinutesFor(settings, dayOrIso)` (workSchedule.js:16-25): the per-weekday custom break (`breakDays` + `breaks[wd]`) or the default `breakDuration`, else `breakEnd - breakStart`.
- `workToTotalMinutes(work, settings, day)` = `work * E / (E - break)`, rounded to the second (workSchedule.js:51-55). This is how a **break share is added** to typed work time. Example: a 09:00–18:00 day with a 1h break gives a factor of 9/8, so 8h of work logs as 9h.
- `entryMinutes(work, settings, day)` = `Math.round(workToTotalMinutes(...))` (lib/timeEntries.js:43-45).
- `breakSplit(mins, workMins)` returns `"<work> worked + <brk> break"` when mins > workMins, otherwise "" (timeEntries.js:48-52).
- **HRMS days off** (`props.daysOff`, demo `demo/hrms.js`) are used only by Sprints (`model/sprintRules.js:64`, `model/sprints.js:344`). **They are not used** by Timesheet, Workload or Team capacity. Flag: capacity ignores leave.

##### 0.3 Formatting helpers
- `Be(mins)` = `formatDuration(Math.round(mins)) || "0h"` (TMB:513-515). `formatDuration` gives e.g. "1h 30m" or "45m" (lib/estimates.js:26-32).
- `Ad(iso, {year:"never"})` = short date in the person's date format (TMB:444-446). `formatDateRange(...)` builds week labels (`lib/dateFormat`).
- `Ce("HH:MM")` = time in the person's 12h/24h preference (TMB:447-449).
- `entryTimeRange(start, mins, settings)` gives "10:00–11:30 am", with am/pm shown once when both times are in the same half of the day (timeEntries.js:64-82).
- `Xi[status]` = [border colour, fill] for the status dot. `wa[status].label` = status label (TMB:2647-2650). `Wa[projectName]` = space name (TMB:2658-2663). The project label used everywhere is `"<Space> / <Project>"` or `"No project"`.
- `r[priority]` = priority flag colours: Urgent #DC2626, High #F59E0B, Medium #8B5CF6, Normal #0091FF, Low #9CA3AF (TMB:169-175).
- `ro(taskId)` = opens the task detail: sets `detailId` and `menu: null` (TMB:925-935).

##### 0.4 Duration parsing (Timesheet cells, Log time, entry editor)
- `parseEntryDuration(text)` (timeEntries.js:8-14) accepts `"H:MM"` (minutes 00–59), then falls back to `parseWorkDuration` (workSchedule.js:3-14). That accepts `""` and `"0"` (both 0), `"1.5h"`, `"1h 30m"`, `"45m"` and plain hours `"2"`. Anything else is `null`.
- `entryDurationError(text, zeroOk)` (timeEntries.js:23-37) returns "" for empty input. Otherwise:
  - unreadable: **"Try a format like 1h 30m, 45m or 1:30."**
  - more than 1440 minutes: **"One entry can be up to 24h. Enter the time you worked, or log the rest separately."**
  - 0 when `!zeroOk`: **"Enter at least 1 minute."** Timesheet cells pass `zeroOk = true`.
- The input sanitizer `Tn(text)` (TMB:477-510) keeps digits, at most one "." after a digit, one ":" after a digit, `h`/`m` after a digit (a space before the unit is removed), and single spaces. Everything else is dropped as you type.

##### 0.5 Week date math
- Weeks always start on **Monday**: `(getUTCDay()+6)%7` (TMB:6751-6755, 7521-7525, 8130-8134). The week start is not configurable.
- Week offsets are integers relative to the current week: `tsWeek` (Timesheet), `wlWeek` (Workload), `tpWeek` (Team).
- `c` = today: `props.today || todayIso()` (TMB:176).

##### 0.6 Week picker popover (shared): `components/views/WorkWeekPopover.jsx`, view model `e.wp` = `A4` (TMB:7427-7516)
- Mounted in `components/AppShell.jsx:254` when `e.wp.wkOpen`.
- Opened by the week-range button on Timesheet (`ts.openWeekPick`, TMB:7359-7382), Workload (`wl.openWeekPick`, TMB:7684-7707) and Team grid tabs (`tp.openWeekPick`, TMB:8623-8646). Each sets `menu = {type:"tswk", key:"tsWeek"|"wlWeek"|"tpWeek", left, top}` and `tsCalView: null`. Clicking the button again closes it.
- Contents (WorkWeekPopover.jsx:30-136):
  - Month title `calMonth` ("November 2026").
  - **"Today"** button: sets the keyed offset to 0 and closes.
  - Previous and next month buttons (`aria-label` "Previous month" / "Next month"). They change `tsCalView {y,m}` only.
  - Weekday header "Mo Tu We Th Fr Sa Su".
  - 6 week rows starting on the Monday on or before the 1st of the month.
- Each week row (TMB:7491-7513):
  - The selected week (`s === z4`) has background #0091FF and white text.
  - Days outside the viewed month are grey #C4C9D1. Today and the selected week are bold.
  - `aria-label` is "Week of <range>", and `aria-pressed` marks the selected week.
  - Clicking sets `[key] = round((weekMonday - currentMonday)/7d)` and closes.
- Keyboard: focus moves to the selected or first week when the popover opens. Up and Down move between weeks. Focus returns to the opener on close (WorkWeekPopover.jsx:5-26).
- `tsCalView` is shared by all three pages and is reset to null whenever a picker opens.
- **Dead duplicate:** `P0` (the Timesheet view model) also defines `wkOpen/wkLeft/wkTop/calMonth/calPrev/calNext/calToday/calWeeks` (TMB:7383-7424, `CE` at 7194-7218). The popover reads `e.wp`, not `e.ts`, so these are unused.

##### 0.7 "Hide weekends" switches
- Timesheet uses `tsHideWk`, Workload `wlHideWk`, Team grid tabs `tpHideWk`. Each defaults to **on**: `!== false` (TMB:6758, 7577, 8137). Each toggles independently.
- Tooltip on all three: **"Days off in your work schedule"**. Rendered as `role="switch"` with `aria-checked`.
- Settings model has `sg.hideWk` (TMB:10421-10427), which toggles `tsHideWk` and `wlHideWk` together. **No component renders `hideWk`** (grep finds only `hideWkStr`), so this is dead or unfinished settings UI.

##### 0.8 Scroll to today: `hooks/useScrollToToday.js`
- Used by the Timesheet, Workload and Team week tables.
- At ≥1024px it scrolls just enough to show the `[data-today]` column.
- At ≤767px (phones) it scrolls today's column next to the sticky first column. It re-runs when the key (week, view, column count) changes.

##### 0.9 Persistence
- Personal preferences saved per person (`model/permissions.js:470-505`, list `K_`): **`tsView`, `tsExtra`, `tsHideWk`, `trPrefs`, `wlShowDone`, `wlHideWk`**.
- **Not persisted** (session UI state): `tsWeek`, `tsEdit`, `tsPickQ`, `wlWeek`, `tpWeek`, `tpTab`, `tpHideWk`, `tpOpen`, `tpCmpOpen`, `trOff`, `trOpen`, `tsCalView`, `teamId`.
- The `trOff` exclusion is explicit (`model/defaults.js:21-24`: "The period itself (trOff) isn't kept").
- Decide whether `tpHideWk` should persist like the other two switches.

---

#### 1. Timesheet (`page === "timesheet"`, route `/timesheet`)

**Files:**
- `components/views/TimesheetView.jsx` (580 lines), mounted at `AppShell.jsx:221`.
- `components/views/TimesheetTaskPicker.jsx`, mounted at `AppShell.jsx:262`.
- `components/views/WorkWeekPopover.jsx`.
- View model `ts` = `P0`, built at TMB:6744-7426 and exported at TMB:12947.

**Access:**
- Every role can open it (sidebar item `components/shared/SidebarItemsSection.jsx:7`, route `lib/routes.js:150`).
- Data is scoped by role (section 0.1). Guests only see rows, picker tasks and entries for tasks in projects shared with them.
- Only the viewer's own time is shown: every filter is `log.who === a` (TMB:6776, 6915, 7113).

##### 1.1 Week navigation
- **UI:**
  - Previous week: TimesheetView.jsx:18-38, `aria-label`/tooltip "Previous week".
  - Next week: :39-59, "Next week".
  - Week range button with chevron: :60-86. Opens the week picker (section 0.6) and has a grey background while the picker is open (`wkBtnBg`).
  - **"This week"**: :87-97, shown only when `notThisWeek` (`tsWeek ≠ 0`).
- **Model:**
  - `b4` = this Monday. `Ls = b4 + tsWeek*7` (week start). `vs` = the 7 ISO days. `N4` = Sunday (TMB:6756-6764).
  - `prev/next/thisWeek` change `tsWeek` and close menus (TMB:7223-7240).
  - `rangeLabel = formatDateRange(Mon, Sun, y, {utc:true, today:c})` (TMB:7220-7221).

##### 1.2 Views (`tsView`)
- Segmented control at TimesheetView.jsx:121-139. Options (TMB:7275-7293):
  - `"grid"`, labelled **"Timesheet"** (the default, `n.tsView || "grid"`, TMB:7096).
  - `"entries"`, labelled **"Time entries"**.
- The active option is white with a shadow and weight 600 (`aria-pressed`). The choice is persisted.
- `gridView` and `entriesView` flags: TMB:7294-7295.

##### 1.3 Hide weekends
- Switch at TimesheetView.jsx:99-120. State `tsHideWk`, default on (TMB:6758). Toggle at TMB:7270-7274.
- Visible columns: `cf = js ? workCols : [0..6]` (TMB:6763). This hides the **work-schedule days off**, not only Saturday and Sunday.
- Totals still count all 7 days (section 1.7). Rows with time only on hidden days still appear: the row total includes it, but no cell is shown.

##### 1.4 Grid header and capacity bars
- Grid columns: `"minmax(180px,1fr) repeat(<n>, minmax(84px, <120px if hiding weekends else 100px>)) 112px"`. The table scrolls sideways below `minW = 180 + n*84 + 112 px` (TMB:7246-7247). The CSS variable `--zt-day-w: 84px` is used on phones (TimesheetView.jsx:8-9).
- The first header cell reads **"Task / Location"** (:158-160).
- Each visible day header (TMB:7248-7264, JSX :161-199) shows:
  - Label `"Mon, Nov 30"` (no year). Today's label is blue #0060AD and bold, with a 3px #0091FF top border and `data-today`.
  - Day total `Be(df[s])`.
  - Day background #F7F8F9 on days off, white otherwise.
  - A capacity bar with `okW` / `overW` widths from `v4(dayTotal, Qe(day))`.
- `v4(s, cap)` (TMB:7063-7076):
  - s = 0: `["0%","0%"]`.
  - cap = 0 (day off) and s > 0: a full ok bar `["100%","0%"]`. Comment: "A day off has no capacity: its time shows as a full bar (as in Workload)".
  - s ≤ cap: ok = s/cap·100%, over = 0%.
  - s > cap: ok = cap/s·100%, over = (s−cap)/s·100%. The overflow segment is drawn in a different colour (styling in JSX).
- The week Total header (:200-220) shows `weekTotal = Be(T4)`. Its bar is `w4 = v4(T4, De)`, using weekly capacity with breaks.

##### 1.5 Rows (which tasks appear)
- `J0` (TMB:6768-6780) = non-draft tasks in `Q` that either:
  - have a log with `who === me` and a date inside this week, **or**
  - are in `tsExtra[weekStart]` (added with "Add task" for **this specific week**). `tsExtra` is a map from week-start ISO date to a list of task ids, persisted.
- Sort (TMB:6781-6793): rows that have logs come first, rows from `tsExtra` come last. The comparator puts any id found in `q0` after the others, even if that row also has logs. Within each group rows are sorted by name with `localeCompare`.
- Each row (TMB:6908-7061, JSX :221-404) shows:
  - The task name as a button that opens task detail (`openTask = ro(id)`, :229-237).
  - The status dot (border colour plus fill), status label, "•" and the project path (:238-249).
  - Day cells for the visible columns.
  - A row total `total = Be(h)`, where `h` is the sum of `mins` over **all 7 days**, or "—" (TMB:6926, 7042).
  - A remove button (section 1.9).

##### 1.6 Day cells: display, editing, validation
**Display state** (`notEditing`, TimesheetView.jsx:333-372):
- Label: `w ? Be(w) : "—"`. Here `w` is the sum of `mins` for that day. **Displayed time includes the break share** (TMB:6917-6919, 7022).
- Text colour #111827 and weight 500 when logged. Placeholder colour #B8BEC6.
- Tooltip `tip = breakSplit(w, wk)`, e.g. "1h worked + 8m break" (TMB:7024).
- `aria-label`: `"<Xh> logged on Mon Nov 30"` or `"Log time on Mon Nov 30"` (TMB:7028).
- Background #F3F4F6 on days off, otherwise #FAFAFB (TMB:7027).
- A clock button opens **Log time** for that task and day (:334-358). `aria-label` is "Open time log for …" and the tooltip is **"Time log with note and start time"**. See section 1.8.
- Clicking the cell starts editing (`startEdit`, TMB:6951-6967):
  - Sets `tsEdit = {k: taskId, iso, val}`, where `val = Be(workedMinutes)`. Worked minutes are `workMins ?? mins` of my logs that day, i.e. **working time without the break**.
  - An empty day starts as "" (not "0h").
  - Closes any open menu.
- The model field `title` ("Add or edit time" / "Log time") is computed but not rendered.

**Edit state** (`editing`, TimesheetView.jsx:259-332):
- Text input: `placeholder="1h 30m"`, `maxLength=12`, `inputMode="text"`, autofocused. Input passes through `Tn` (section 0.4) via `setDraft` (TMB:6968-6974).
- A clock button inside the cell (`logEd`, :265-289) hands off to Log time (section 1.8). `onMouseDown` calls `preventDefault` (`keepFocus`) so the input doesn't blur first.
- Hint line under the input (TMB:6940-6947):
  - Empty input: **"Type time, like 1h 30m"**.
  - Invalid input: the `entryDurationError` message, in amber #B45309 (`hintInfo`).
  - Valid input: `jE(minutes)` in words, e.g. **"1 hour 30 minutes"**, "0 minutes", "1 minute", "2 hours" (TMB:6797-6808). If the break share makes the logged time larger, it appends `" · <Be(logged)> including break"`.
  - The valid hint is a clickable button (`hintOk`, :304-318) that saves, with a "↵" glyph.
- Keys (`editKey`, TMB:7008-7021):
  - **Enter**: blurs, which saves, only if valid. An invalid value keeps the cell open with the reason shown.
  - **Escape**: cancels without saving and without the unsaved-changes prompt.
  - `stopPropagation` on every key.
- **Blur** (`saveEdit`, TMB:6994-7007): if the value is valid, it saves with `vE(task, day, parseEntryDuration(val) || 0)`, then closes. An **invalid value is silently dropped** on blur.
- Closing goes through `t.allowNavigation` so the leave guard doesn't ask (TMB:6811-6818).

**Save algorithm `vE(taskId, day, newWorkMins)`** (TMB:6827-6895):
- Current work total `w` = round(sum of `workMins ?? mins` of my logs on that day). Nothing happens if it is equal to the new value.
- **Increase:** appends one new log:
  - `who: me`, `date: day`
  - `time` = now, rounded **down** to 15 minutes ("HH:MM", local clock)
  - `workMins: diff`
  - `mins: entryMinutes(diff, settings, day)` (break share added)
  - `note: ""`
  - `billable: !!savedSettings().billableDefault` (workspace setting, Settings → Tasks)
- **Decrease:** sorts my entries that day by `time` descending (latest first) and reduces each by the remaining difference until it is used up. For each changed entry it sets `workMins = old - cut` and `mins = entryMinutes(new work)`. Entries reaching `mins <= 0` are removed.
- **Typing 0 (or "0", "0h", "") removes all my entries that day.** The `zeroOk` comment reads "0 is fine: it clears the day". An empty value also parses to 0, but the hint for empty input is "Type time…". Enter/blur on an empty input saves 0, which clears the day.
- **No permission check in `vE`.** It writes to any task visible in `Q`, unlike the entry editor (`canMoveTask`). Under `enforceAccess`, TM's setState guard drops task changes that limited roles may not make. Flag: the rebuild's server must validate this.

##### 1.7 Totals
- Day total `df[C]` = sum of `mins` (break included) for each day, across all rows (TMB:6924).
- Row total = sum over all 7 days, including hidden days (TMB:6925-6926).
- Week total `T4` = sum of `df` over all 7 days, including hidden days (TMB:7077-7080). Its bar is measured against `De`.
- All totals use **logged minutes including the break share**. Only the cell's edit value is work time.

##### 1.8 Opening Log time from a cell
- `L4(taskId, day)` (TMB:6896-6907) calls `w0(taskId)`, the generic "Log time" popover opener (TMB:3259-3301). `w0`:
  - Sets `menu = {type:"tlog", id, left, top}` and positions the popover below the cell, or above it if there isn't room (300px).
  - Resets `logDraft`, `logNote`, `logBillable: null`, `logTime` = now rounded to 15 minutes, and so on.
  - `L4` then overrides `logDate = day` and `logView = {y, m}` for the cell's date.
  - Clicking again while it is open closes it.
- From an editing cell (`logEd`, TMB:6975-6993): if the typed value is valid, it computes `add = typed - current worked`, closes the cell (nothing is saved), opens Log time, and if `add > 0` pre-fills `logDraft = Be(add)`. Comment: "time typed on top of what's logged goes into its time field (it adds an entry)".
- The Log time dialog itself is documented elsewhere.

##### 1.9 "Add task" rows and removing rows
- **"Add task"** button below the grid (TimesheetView.jsx:417-441) has `aria-haspopup="menu"`. It toggles the picker (`openPicker`, TMB:7301-7329):
  - Sets `menu = {type:"tspick", left, top|bottom, maxH}` and resets `tsPickQ`.
  - Opens upward when there is less than 380px below and more room above.
  - `left = min(btnLeft, innerWidth-328)`.
  - `maxH = min(380, max(160, available-14))`.
- **Picker** (`TimesheetTaskPicker.jsx`):
  - Popover 320px wide, `role="menu"`, `aria-label="Choose a task"`.
  - Search input with placeholder **"Search your tasks"** (`aria-label` "Search tasks"), autofocused.
  - Each item shows the task name and a project line.
  - Keyboard: Up/Down move the highlight (wraps around), Enter picks, and the highlight resets when the query changes (:5-32).
  - Hovering highlights an item.
  - Empty list: **"No tasks found"** (:90-96).
- Which tasks are offered (`I4`, TMB:7085-7095), all of these at once:
  - `tt(u)` (my task, unassigned counts as mine) **or** (not a draft **and** `u.pm === me`, a task I manage, see `model/managerTime.js`)
  - `status !== "done"`
  - not already a row this week
  - query matches `name + " " + project`, case-insensitive substring
- Items are **not sorted**; they appear in `Object.keys(tasks)` order. Flag: a defined order is probably wanted (open decision).
- The project line is `"<project or No project>"`, plus **" · You manage"** when the task isn't mine (TMB:7345).
- Picking appends the id to `tsExtra[weekStart]` and closes (TMB:7346-7354). The row appears in **this week only**.
- **Remove row** (×, TimesheetView.jsx:377-399, shown on row hover):
  - `aria-label` "Remove <name> from timesheet", tooltip **"Remove from timesheet"**.
  - Available only while the task is in `tsExtra[week]` **and** has no time of mine this week (TMB:7044-7060).
  - Removing takes the id out of `tsExtra[week]`.
  - Rows with logged time can't be removed. Their time must be cleared first (type 0).

##### 1.10 Empty state (grid)
- When there are no rows (`empty`, TMB:7266), TimesheetView.jsx:405-416 shows: **"No time logged this week"** / **"Add a task, then click a day to log time."**
- The "Add task" button is always shown below.

##### 1.11 "Time entries" view (`tsView = "entries"`)
- Model `ff` (TMB:7105-7187), JSX :446-569:
  - Days are listed **newest first** (Sun → Mon). Only days with at least one of my entries appear.
  - Each day header reads `"Mon, Nov 30"` plus **" · Today"** for today (blue), with the day total `Be(sum mins)`.
  - Entries within a day are sorted by `time` descending.
- Each entry row shows:
  - Time range `entryTimeRange(time, mins)`, or `Ce(time)`, or "—" if there is no time.
  - Task name, a button that opens task detail.
  - Project (or "No project").
  - Note, or **"No note"** in grey.
  - **"$ billable"** badge when `billable === true` (tooltip "Billable").
  - Duration `Be(mins)` with tooltip `breakSplit`.
  - **Edit** (pencil): `aria-label` "Edit time entry: <task>, <dur>", tooltip "Edit entry". Shown only when `tsMayEdit(task)` (TMB:7097-7104): `t.openTimeEntry` exists **and** `t.canMoveTask(task)` (project access, TM:345-356). It opens the same entry editor as the Log time dialog list (`TM.openTimeEntry`, TM:482-522). That editor:
    - refuses entries not owned by me
    - asks about unsaved changes if another entry editor is dirty
    - shows these save errors (TM:524-545): "You can only edit your own time entries in accessible projects.", "This entry changed elsewhere. Close and reopen it before editing.", "This time entry was deleted. Close the editor to continue."
  - **Delete** (trash): `aria-label` / tooltip "Delete entry". Removes that log object immediately, **with no confirmation and no permission check** (TMB:7161-7174). Flag this.
- With Hide weekends on, entries on days off are removed from the list (TMB:7182-7187).
- Empty states (TMB:7297-7300):
  - **"No time entries this week."**
  - When entries exist only on hidden days off: **"This week's time entries are on hidden days off. Turn off Hide weekends to see them."**

##### 1.12 Edge cases and notes
- Old entries may have no `workMins`; `mins` is used as the work time. Old entries with seconds are rounded to whole minutes for editing.
- The week stays as it was on remount only if `tsWeek` is in session state (not persisted).
- A comment in `components/shared/TimeReport.jsx:519-521` says "the Timesheet passes its own" `modeSwitch`. **The Timesheet doesn't render TimeReport**: only `TeamView.jsx:766` does. Either a Timesheet report view was removed or it is unfinished.

---

#### 2. Workload (`page === "workload"`, route `/workload`)

**Files:** `components/views/WorkloadView.jsx` (336 lines), mounted at `AppShell.jsx:222`. View model `wl` = `K0`, built at TMB:7517-7752.

**Access:** every role. Guests only see tasks from shared projects. It shows **my** planned work only.

##### 2.1 Which tasks count
- `wlManaged(task)` (TMB:7550-7552): not my task (`!tt`), not a draft, `pm === me`, and `pmEstimate` parses to more than 0 minutes.
- `WL(id)` (TMB:7553-7563): for a managed task it uses `pmEstimate` as the estimate and **drops `estimateDays`, `estimateWork` and `estimateWorkDays`**. A manager's estimate therefore always lands on the due date.
- `EE` = tasks that are mine or managed **and have a `due` date** (TMB:7564-7567). Tasks without a due date never appear.
- `zE` (TMB:7570-7576) = tasks from `EE` that either:
  - have at least one `estimateByDay` day inside Mon..Sun, **or**
  - have **no estimate** and a due date inside the week. Unestimated tasks still show as rows with "—".
- Completed tasks are included (see Hide completed).

##### 2.2 Estimate distribution: `estimateByDay(task)` (lib/estimates.js:73-97)
- If `due` is not a valid ISO date, the result is `{}`.
- No `estimateDays`: everything goes on the due date (`{[due]: parseDurationMinutes(estimate)}`), or `{}` if there is no estimate.
- With `estimateDays` (a map of ISO date to minutes, break included): each valid entry stays on its day if `start ≤ day ≤ due`, otherwise it is **moved onto the due date**.
- The span start is `start` if valid and `< due`, otherwise `due` (taskDateSpan, estimates.js:34-46).
- Invalid minutes are skipped. `isValidMinutes` requires a value greater than 0, at most 5,256,000, and whole seconds.
- Related helpers used by the estimate editor: `buildEstimate` (break added per day via `workToTotalMinutes`), `syncEstimateDays` (moves out-of-span days to the due date on date changes) and `shiftEstimateDays`.

##### 2.3 Week navigation, switches and header summary
- Previous and next week: WorkloadView.jsx:17-58. Range/picker button: :59-85 (`key:"wlWeek"`). "This week": :86-97. Model TMB:7644-7707.
- **Hide weekends** (:99-120): state `wlHideWk`, default on. Columns `eh = workCols` or all 7 (TMB:7577-7579). **Totals still count all 7 days** (comment TMB:7568-7569).
- **Hide completed** (:121-140): `role="switch"`, tooltip **"Totals still include completed tasks"**.
  - State `wlShowDone` defaults to true, so completed tasks show and the switch is **off** (TMB:7545-7547, 7708-7716).
  - When on, rows with `status === "done"` are removed (TMB:7634-7638). Day, week and Estimate totals keep counting them.
- **"Planned"** summary (:141-172):
  - InfoTip text: **"Each task's estimate is placed on its due date."**, plus a newline and `noEstText` when some tasks lack an estimate. `noEstText` reads **"<n> task has no estimate"** or **"<n> tasks have no estimate"**, followed by "." (TMB:7669-7670).
  - **Inconsistency flag:** the tip says "on its due date", but the code spreads estimates by planned days (`estimateByDay`). Team → Workload's note describes it correctly.
  - Value `assigned` = `Be(th)`, where `th` is the sum over all 7 days of all rows (TMB:7630-7633, 7666). It is followed by `"/ " + weekCap`, where `weekCap = Be(De)` and `weekCapTip = capTip(De, De - je)`, e.g. "45h including 5h break" (TMB:7748-7749).
  - Bar from `_4(th, De)` (TMB:7530-7544), which uses the same rules as the Timesheet `v4`: a day off with time shows as 100% ok.

##### 2.4 Grid
- Columns: `"minmax(180px,1fr) repeat(n, minmax(84px, 120px|100px)) 112px"`, with `minW` as in the Timesheet (TMB:7671-7673).
- The first header cell reads **"Task / Location"** (:188-190). The last header cell reads **"Estimate"**, with the week total `assigned` (:238-246).
- Day headers (TMB:7722-7745, JSX :191-237) show:
  - Label `"Mon, Nov 30"`. Today is styled as in the Timesheet.
  - `total = Be(Cc[day])`. **Over-capacity colouring**: `totalFg = #B91C1C` (red) when the day is not off and the total exceeds capacity `Qe(day)`, otherwise #111827.
  - `capText = " / <Be(cap)>"` on work days. Days off show no capacity text.
  - `capTip = capTip(cap, cap - U(weekday))`, e.g. "9h including 1h break".
  - Bar `_4(total, cap)`.
  - Background #F7F8F9 on days off.
- Rows (TMB:7590-7629, JSX :247-316):
  - The row is a `role="button"` that opens task detail on click, Enter or Space (`key`, TMB:7609-7614).
  - Priority flag in its colour, with `aria-label` set to the priority.
  - Name, plus **" (you manage)"** for managed tasks (TMB:7601).
  - Status dot and label, "•", project path.
  - Cells for the visible columns: `Be(min)` (bold 600) or "—". Background #F3F4F6 on days off, otherwise #FAFAFB.
  - Estimate column `est` = sum over all 7 days, or "—". Grey #B8BEC6 when empty.
- Row sort: by `due` ascending, then name (TMB:7581-7589).

##### 2.5 Formulas
- Per task: `h[j] = estimateByDay(WL(task))[Mon+j] || 0` for j = 0..6.
- Day total: `Cc[j] = Σ h[j]` over all rows in `zE`, including completed rows even when hidden.
- Week planned: `th = Σ Cc[j]` over j = 0..6.
- Week capacity: `De = E × number of work days`. The break is included (Settings explains this: "Working hours. Workload counts the break too: <E> a day, <De> a week.", TMB:10416-10420).
- Day capacity: `Qe(day)` = `E` on work days, 0 on days off.
- `dayCap = Be(E)` is exported (TMB:7750) but **not used** by WorkloadView.

##### 2.6 Empty states (TMB:7718-7721, JSX :317-326)
- No rows at all: **"Nothing planned this week"** / **"You have no tasks due in this week."**
- Rows exist but all are completed and hidden: **"No open tasks this week"** / **"Completed tasks are hidden. Turn off Hide completed to see them."**

---

#### 3. Team (`page === "team"`, routes `/team` and `/team/{teamId}`)

**Files:**
- `components/views/TeamView.jsx` (776 lines), mounted at `AppShell.jsx:224` when `e.tp.show`.
- View model `tp` = `kl` (TMB:8078-8677, exported at TMB:12703).
- Sidebar entry: `components/Sidebar.jsx:684-700` (`e.tnav.goTeam`).
- Teams are defined in Settings → Team → Teams (section 5).

##### 3.1 Who can open Team
- **Owners and managers only.**
  - `kl.show = page === "team" && !fe` (TMB:8078-8080).
  - Sidebar item hidden for members and guests: `showTeamNav: !fe` (TMB:12783). Also hidden in Settings → Preferences → Sidebar (`SidebarItemsSection.jsx:22`).
  - Route `stateFromPath` returns null for `member`/`guest` (`lib/routes.js:300-306`).
  - `/team/{id}` is accepted only for `"default"` or an id in `set.teams`. Unknown ids return null.
- URL: `pathFromState` gives `/team/<teamId>` or `/team` (`lib/routes.js:237-238`).

##### 3.2 Teams and the default team (TMB:8003-8027)
- People counted (`gf`) are directory entries with `status === "active"`. `me` is marked by `uid === a`.
- **Default team**: `{id:"default", name: defTeamName || "<Company or 'Workspace'> team", color: defTeamColor || "blue", members: all active directory emails}`. Everyone in the workspace is in it.
- Custom teams: `y.teams` = `[{id, name, color, members:[emails]}]` from Settings.
- `Ai = [default, ...teams]`.
- Selected team `mf`: if there is only one team (the default), it is always selected. Otherwise it is the team whose id matches `n.teamId`.
- Sidebar "Team" (`goTeam`, TMB:8040-8050) sets `teamId` to the only team's id when there is one, otherwise `null`, which shows the list.
- `tnav.items`, `tnav.toggle` and `tnav.open` (TMB:8028-8077) build a sidebar team sub-list, but **no component renders them**. This is dead or unfinished: the sidebar has a single "Team" link.

##### 3.3 Team list (`isList`: more than one team and none selected)
- TeamView.jsx:68-149, model TMB:8085-8127.
- Header **"Teams"**, a count (`"1 team"` / `"N teams"`), and an InfoTip: **"Pick a team to see its people’s priorities, workload and timesheet."**
- Each team card shows:
  - Colour icon with the initial. Colours come from `hs(color)` = `TEAM_COLORS` [bg, fg, dot] (`lib/colors.js:1-12`: blue, purple, pink, red, orange, amber, green, teal, indigo, gray) or a custom hex.
  - Name (or "Team").
  - A **"Default"** badge for the default team.
  - `"N member(s)"`.
  - An avatar stack of the first 5 members (tooltip = name), then `"+N"`.
  - **"No one in this team yet"** when empty.
- Clicking a card sets `teamId`.

##### 3.4 Team detail header and tabs
- **"All teams"** back button, shown only with more than one team (TeamView.jsx:153-174). It sets `teamId: null`.
- Header: team icon, name, and `"N member(s)"` (`Sl.length`).
- People in the team (`Sl`, TMB:8157-8176) are the active directory people whose email is in `team.members`. Each person has:
  - `key` = uid (`me` → `a`)
  - `name` (or email)
  - `title` = directory title or role
  - avatar from `Ue[key]` or initials
- Tabs (`role="tablist"`, `aria-label` "Team views"), TMB:8559-8586. State `tpTab`, default `"prio"`:
  1. `prio` → **"Priorities"**
  2. `workload` → **"Workload"**
  3. `timesheet` → **"Timesheet"**
  4. `compare` → **"Logged vs Estimate"**
  5. `report` → **"Report"**. The label is "Report", not "Time report". Opening the Report tab from another tab resets `trOff` to 0.
- The active tab has a #0091FF 2px underline and weight 600.

##### 3.5 Priorities tab (TMB:8508-8540, JSX :217-295)
- One card per person: avatar, name, title, and a count (`"N task(s)"`).
- List source: the person's personal `order`. For me it is my state; for others it is `n.accountStates[key].order`, falling back to `t.getInitialPriorities(key)`.
- Filter: the task exists, is not a draft, `status !== "done"`, `(assignee || me) === person`, and is not in that person's `removed` list.
- Each item shows:
  - Rank number.
  - Name.
  - Priority flag (tooltip = priority).
  - Due date `M(due)` or **"No date"**. Overdue (`due < today`) is red #B91C1C and bold. No date is grey.
  - Click opens task detail.
- Empty: **"No tasks in the Priority List."**
- Note: managers keep other people's `accountStates` when scoped (permissions.js:250-254). That is what makes this tab work for managers.

##### 3.6 Week controls for the Workload, Timesheet and Logged vs Estimate tabs (`isGrid`)
- TeamView.jsx:296-397: previous/next (`tpWeek`), range button with picker `key:"tpWeek"`, "This week", and the **Hide weekends** switch.
- `tpHideWk` defaults to on and is not persisted. Model TMB:8135-8140, 8600-8654.
- Columns `go` = `workCols` or all 7. `q4` = date of the last visible column (TMB:8140).

##### 3.7 Team Workload and Team Timesheet tabs (`HE(tab)`, TMB:8197-8324; JSX :547-764)
- Grid columns: `"minmax(180px,1fr) repeat(n, minmax(84px, 120px|96px)) 120px"`, `minW = 180 + n*84 + 120` (TMB:8655-8656).
- Header: **"People (N)"** with an InfoTip note (TMB:8670-8675):
  - Workload: **"Each open task’s estimate counts on its planned dates. Estimates without a daily breakdown count on the due date. Click a person to see their tasks."**
  - Timesheet: **"Time people logged on their tasks. Click a person to see what they logged time on."**
- Day headers show the label only (today in blue). The last column is **"Total"**.
- Data source for each person (`s.key`), over all non-draft named tasks `J4` (TMB:8142-8145), using the whole week Mon..Sun:
  - **Workload:** tasks with `(assignee || me) === person` and a `due` date contribute `estimateByDay(task)` per day. Completed tasks are included (comment TMB:8205).
    - Flag: the InfoTip says "Each open task’s estimate", but the code counts completed tasks too.
    - Unlike personal Workload, this **ignores `pmEstimate`**: manager estimates are not counted for the manager.
  - **Timesheet:** every log with `(log.who || me) === person` dated in the week contributes `log.mins` (break included).
  - **Edge:** unassigned tasks and logs without `who` are attributed to the **viewer** (`|| a`).
- Person row (`role="button"`, toggles `tpOpen[key]`, chevron rotates 90°):
  - Avatar, name, and `capText = Be(L)` with `capTip(L, L - je)`. `L` = Σ `Qe` over the 7 days, i.e. the weekly capacity incl. breaks.
  - Cells for visible days: a vertical bar box `X4(B, cap)` (TMB:8177-8189). `cap = Qe(day)`:
    - with capacity: ok = min(B, cap)/…, over = (B−cap)/B
    - **no capacity (day off) and B > 0: `[0,100]`, i.e. 100% "over"**
    - This differs from the personal Timesheet and Workload, where a day off shows 100% ok. Flag the inconsistency.
  - Box background #F3F4F6 on work days, #ECEEF1 on days off. Label `Be(B)`.
  - Cell tooltip: **"<B> of <cap>"** or **"<B> (day off)"**.
  - Total cell: `X4(j, L)` and `Be(j)`. Red #B91C1C when `j > L`.
- Expanded rows list tasks sorted by due ascending (no due date sorts last, via `"9"`), then name. Each shows:
  - Priority flag.
  - Name and project.
  - Per visible day: `Be(v)` or "—".
  - Total over 7 days.
  - Clicking opens the task.
- Empty expansion text:
  - Workload: **"No tasks with estimates planned for these days."**
  - Timesheet: **"No time logged in these days."**
- **No team-level empty message** on these two tabs when the team has no people. The grid just has no rows. Only Logged vs Estimate has one.

##### 3.8 "Logged vs Estimate" tab (`CE()`, TMB:8325-8492; JSX :398-546, `CmpCell` :7-53)
- Grid columns: `"minmax(180px,1fr) repeat(n, minmax(92px, 120px|96px))"`. There is **no Total column** (comment TMB:8594-8595). `minW = 180 + n*92`. CSS `--zt-day-w: 96px`, `--zt-week-total: 0px`.
- Header InfoTip note (TMB:8673-8674): **"Total time logged on any task against the total estimate planned for each day (both include break time; completed tasks included). Estimates without a daily breakdown count on the due date. Click a person to see each of their tasks."**
- Day headers show only the day label (comment at :416). Per-day team sums `dEst`/`dLog` and the overall `total` are computed but **not rendered**.
- Per person:
  - estimate by day from tasks with `(assignee||me) === person` and a due date (`estimateByDay`)
  - logged by day from logs with `(who||me) === person` on **any task**
  - both are limited to `fo .. q4`, Monday up to the **last visible column**. With weekends hidden, Saturday and Sunday are excluded from this tab entirely, unlike the Workload and Timesheet tabs, which total all 7 days.
- `cmpCell(logged, est, isWeek)` (TMB:8339-8365):
  - Nothing at all: cell shows "—". Title: **"Nothing estimated or logged"** (or "… this week").
  - Logged with no estimate: amber text #92400E and a full amber bar (#F59E0B). Title: **"Logged <l> with no estimate for this day"** / "… this week".
  - Otherwise the text is `"<logged> / <est>"` (`logged` bold, `est` as " / X"). Over the estimate: red #B91C1C, blue ok bar plus red over bar.
  - Title: **"Logged <l> of <e> estimated · <diff> over"** / **"· <diff> left"** / **"· right on estimate"**.
  - Bar (`cmpBar`, TMB:8328-8338): l ≤ e gives ok = l/e. l > e gives ok = e/l and over = (l−e)/l in red. No estimate gives over = 100% in amber.
- Person rows (TMB:8370-8466):
  - Clickable only when they have tasks (`role="button"`, Enter/Space via `activateOnKey`, `aria-label` "Show/Hide <name>'s tasks", `aria-expanded`). Toggles `tpCmpOpen[key]`.
  - The chevron is hidden when the person has no tasks.
  - Shows avatar, name, title, and `CmpCell` per visible day.
  - Person `total` is computed but **not rendered**.
- Task sub-rows (when expanded): sorted by name. Each shows a status dot (tooltip = status label), name, project, and small `CmpCell`s with lighter text and no bar. Clicking opens the task (`aria-label` "Open <name>").
- Empty (`cmp.empty`: no person has any estimate or log):
  - **"No one in this team yet."** if the team has no people
  - otherwise **"No estimates or logged time in this week."** (JSX :537-544)

##### 3.9 "Report" tab: Time report (section 4)
- `TR()` (TMB:8495-8507) calls `buildTimeReport(reportArgs({people: Sl, prefs: n.trPrefs, offset: n.trOff, open: n.trOpen||{}, prefsKey:"trPrefs", offsetKey:"trOff", openKey:"trOpen"}))`.
- Rendered with `<TimeReport r={e.tp.report} team />` (TeamView.jsx:766).

##### 3.10 Legacy/unused Team model (`tm` = `Ic`, TMB:7753-8002)
- `Ic.show` (`page === "team"`), plus `query/setQuery/countLabel/rows/empty`: a member table of the directory with search over name/role/email/dept. Columns: role, dept chip, open task count, Joined / "Not joined yet", and a "⋯" menu opener (`menu.type = "tmrow"`).
- Count label: `"<n> members · <m> not joined yet"`.
- **No component renders `e.tm.rows` or `e.tm.query`**, so `tmrow` menus can't be opened. `TeamMemberMenu.jsx` and `InviteMemberDialog.jsx` (section 5.1) hang off this dead model. The live member management is Settings → Team.

---

#### 4. Time report: `model/timeReport.js` + `components/shared/TimeReport.jsx`

**Used by:** Team → Report only (TeamView.jsx:766, with the `team` flag on).

##### 4.1 Inputs (`reportArgs`, TMB:2664-2713)
- `tasks: Q`, `me: a`, `today: c`.
- `spaces`: each space with only the projects the viewer can access (`canAccessProject(p, me, role, spaces)`).
- `spaceOf: Wa`.
- `canSeeTask(task)`: the task's project is accessible, or the task's project isn't found (e.g. "No project").
- `openTask: ro`.
- `fmtMD`: month + day in the person's format. `fmtRange`: `formatDateRange`. `dur: Be`.
- `setPrefs(patch, resetOffset)` merges into `trPrefs`. A mode change resets `trOff` to 0. It always closes menus.
- `setOffset(v)` sets `trOff`. `toggle(key, isOpen)` sets `trOpen[key] = !isOpen`.
- `people: Sl` (the selected team's active members). `defaultOpen` is not passed, so rows start collapsed.

##### 4.2 Preferences (`trPrefs`, persisted per person)
- Shape: `{ mode, group, bill, person, project }` (timeReport.js:100-108):
  - `mode`: "week" (default) or "month"
  - `group`: "person" (default) or "project"
  - `bill`: "all" (default), "bill" or "non"
  - `person`: a uid, honoured only if they are in the team's people, otherwise null
  - `project`: a project name, honoured only if it is in an accessible project, otherwise null
- Renaming a project updates `trPrefs.project` in each person's state (`renamedPersonal`, TMB:10683-10687).
- Defaults: `trPrefs: {}` (`model/defaults.js:24`).

##### 4.3 Period (`reportPeriod`, timeReport.js:33-56)
- Week: Monday to Sunday of the week `offset` weeks away. Label via `fmtRange`, or the "Oct 12 – Oct 18[, 2027]" fallback.
- Month: first to last day of the month `offset` months away. Label "November 2026".
- Controls (`PeriodControls`, TimeReport.jsx:70-108):
  - previous/next buttons labelled **"Previous week" / "Next week"** or **"Previous month" / "Next month"**
  - the period label (`aria-live="polite"`)
  - a reset button **"This week"** / **"This month"**, shown when `offset ≠ 0`
  - the **Week | Month** segmented control (`aria-label` "Period"), TimeReport.jsx:528

##### 4.4 Filters and toolbar (TimeReport.jsx:522-548)
- **Project filter** (`Dropdown` + `ProjectMenu`, :200-244, :302-308):
  - Button label `projectLabel` = the project name or **"All projects"**. Highlighted blue when a project is chosen. Tooltip "Project".
  - Menu: a search box (shared `ProjectSearch`), then **"All projects"** (hidden while searching), then projects grouped by space, each with a check mark on the selected one. Items are `role="menuitemradio"`.
  - Menu width 260px, max list height 260px. Picking closes the menu. It also closes on outside click or Esc, and focus returns to the button (`Dropdown`, :111-198).
- **Person filter** (team only, :310-341): **"Everyone"** plus each team person with an avatar. Check mark on the selected one. Width 240px.
- **Billable filter** (team only): segmented **All | Billable | Non-billable** (`aria-label` "Billable").
- **Group by** (team only): label **"Group by"** and segmented **Person | Project**.

##### 4.5 Computation (`buildTimeReport`, timeReport.js:99-356)
- Skipped tasks: ids starting with `_`, non-objects, drafts, unnamed tasks, tasks outside the chosen project, and tasks that fail `canSeeTask`.
- **Logged** (every log): `who = log.who || me`.
  - Counted when the date is within the period and `counted(who)`: either the chosen person, or anyone in the team's people.
  - The billable filter applies: "bill" keeps `billable === true`, "non" keeps the rest. Entries saved before billable tracking count as non-billable.
  - `m = log.mins` (break included). It adds to the group (person = `who`, project = `task.project || ""`), the task within the group, and the totals. Billable minutes also go to `bl`.
  - Each log records `who` on the task (used in project grouping).
- **Estimate** (only when `bill === "all"`): for each task with `due` and `counted(assignee || me)`, it sums the `estimateByDay` minutes inside the period into the group of the assignee or project.
- **Rows:**
  - By person: **every team person**, or only the chosen one. People with nothing show "0h".
  - By project: only projects that have logged or estimated time, sorted by logged descending, then key.
- Row (person) shows an avatar, name, and title (job title).
- Row (project) shows a project icon, label "<Space> / <Project>" or **"No project"**, and the title "N task(s)".
- Row values:
  - `logged`, `billable`, `non` as durations.
  - `est`: label `D(e)` or "—". Red when logged > estimate.
  - `est` tooltip: **"Logged X of Y estimated[ · Z over]"** or **"Nothing estimated in this period"**.
- **Billable split bar:** widths are relative to the **largest group's logged time** (`max`). Blue is billable, grey is non-billable. Tooltip: **"<b> billable · <n> non-billable"**. Header tooltip: **"Billable (blue) and non-billable (grey) time"**.
- Rows with tasks are clickable to expand (`role="button"`, `aria-label` "Show/Hide <name> tasks").
- Task sub-rows:
  - Sorted by logged descending, then estimate descending.
  - Sub-label: the project path (person grouping), or the names of the people who logged (project grouping). Names come from team people, otherwise "Someone". A task with only an estimate shows **"Not logged yet"**.
  - Clicking the name opens the task.
- **Columns:** first column header **"People (N)"** / **"Projects (N)"** with InfoTip `note`, then **Logged | Billable | Non-billable | [Estimate] | Billable split**. The grid is `"minmax(180px,2fr) repeat(3|4, minmax(72px,1fr)) minmax(88px,1.2fr)"`.
- **Note** (InfoTip): **"Totals add up each time entry, break time included; the estimate counts what was planned on the period’s days (estimates without a daily breakdown count on the due date). Click a row to see its tasks."** Without the estimate column, the middle part is replaced by ".".
- **Summary tiles** (`ReportSummary`, TimeReport.jsx:489-516):
  - **Total logged**
  - **Billable**, with sub "<n>% of logged"
  - **Non-billable**
  - **Estimate** (only with bill = all), with sub "planned this week|month"
- **Empty** (`!tot.lg && !tot.est`):
  - Title by filter: **"No time logged this week|month"**, **"No billable time logged this …"**, **"No non-billable time logged this …"**.
  - Text: **"Try another period or clear the filters."** when a project or person filter is set, otherwise **"Try another period."**
- **Exports:** none. There is no CSV, PDF or print in TimeReport or timeReport.js.

---

#### 5. Members, roles, departments, teams (Settings) and related dialogs and menus

These popovers are mounted globally in `components/AppShell.jsx:254-264`. Their view model is `e.sg` (Settings, `lh`, TMB:8678 onward) or `e.tm` (legacy). Edits made through `ct(patch)` (TMB:8696-8701) write to the settings draft (`set` + `setBase`). They are saved with the tab's **"Save changes"** bar:
- the `team` tab shows it for owners and managers (`showSave.team: de`, TMB:10114)
- the `depts` tab shows it for non-limited roles
- section mapping: `members/teams/defTeamName/defTeamColor` → team, `depts` → depts (TMB:209-250)

Server-side guards under `enforceAccess`: `canEditSetting(role, section, key)` (permissions.js:73-83) means team and depts edits are allowed only for owner or manager. Disallowed changes are silently reverted in `TM.setState` (TM:785-805).

When `set.members` changes (TM:856-865), `accessResetUids` and `clearProjectAccess` apply:
- People removed lose every share.
- A **role change resets project access**: a new guest sees no projects until something is shared with them; a new member or manager sees everything.

##### 5.1 `InviteMemberDialog.jsx` (legacy, unreachable)
- Mounted when `e.tm.invOpen` (AppShell.jsx:264). **Nothing ever sets `invOpen: true`**: grep finds only the reads and the `false` resets at TMB:7919-7926, 7991. Treat as dead code. The live invite form is Settings → Team → Members and roles (section 5.3).
- If shown, it is a modal (`role="dialog"`, `aria-modal`, `aria-label` "Invite member") with:
  - title **"Invite member"** and a close button (×, "Close"); clicking the backdrop also closes it
  - **Email** input (`type="email"`, placeholder `name@company.com`, autofocus)
  - **Role** input with hint **'Job title, like "Web Developer"'** and placeholder "Job title" (free-text job title, not a permission role)
  - **Cancel** and **"Send invite"** buttons
- "Send invite" is enabled (`invBg` #0070C9 vs #93C5FD, `aria-disabled`) when the email matches `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` and isn't already in the directory (case-insensitive). Enter in either field sends.
- Send appends `{id, name:"", role, dept, email, status:"invited"}` to the **legacy `state.team`** array, not to `set.members` (TMB:7966-7995).
- `invDepts` (department chips) is computed but not rendered.

##### 5.2 `TeamMemberMenu.jsx` (legacy, unreachable)
- Mounted when `e.tm.menuOpen` (`menu.type === "tmrow"`). The opener `Ic.rows[].openMenu` is never rendered (section 3.10).
- Items (TMB:7857-7906, JSX :22-104):
  - **"Copy email"**: copies to the clipboard. It sets `menu.copied`, but the label never changes (`copyLabel` is constant).
  - **"Copy sign-in link"** → **"Link copied"** (green): only for owners and managers and not-active members. It copies `window.location.origin`, so it is demo-only.
  - **"Cancel invite"** (invited) or **"Remove from workspace"** (active): only `canManage`. Removes from `set.members` by email immediately, with no confirmation.

##### 5.3 `MemberMenu.jsx`: member row options (Settings → Team → "Members and roles")
- **Where:**
  - Settings → Team tab, sub-tab **"Members and roles"** (`sgTmTab:"members"`, TMB:9196-9219).
  - Each member row's "⋯" button: SettingsView.jsx:1282-1285, `aria-label` "Options for <email>", tooltip "More options".
  - Mounted at AppShell.jsx:256 when `e.sg.mmOpen` (`menu.type === "memmenu"`).
- **Opener guard:** only owners and managers (`openMenu` checks `ne = de`, TMB:9592-9611). For other roles the row gets `zt-ro zt-rolero` classes, and CSS hides `.zt-edit` controls and disables the role button (`app/globals.css:157-175`).
- **Main view** (TMB:9697-9749):
  - **"Copy sign-in link"**: only when the member's `status !== "active"` ("Not joined yet"). It copies `window.location.origin` (**demo placeholder for a real invite link**). The label changes to **"Link copied"** and the menu auto-closes after 900ms.
  - A divider, then **"Remove from workspace"**, which switches to the confirm view.
- **Confirm view:**
  - **"Remove <name or email>?"**
  - **"They lose access right away. Their tasks and time logs stay as they are."**
  - **Cancel** / **Remove**
  - Remove splices `set.members[ix]` (owner or manager only) and closes. It takes effect with Save changes. Shares are cleared per the TM guard.
- Keyboard: `useMenuKeys` (arrow navigation; Esc closes via `e.closeMenus`).
- **Related invite row** (same tab, SettingsView.jsx:1300-1380):
  - Email input (placeholder `name@company.com`, `aria-label` "Email to invite"), a role button (RolePickerMenu, default "Member"), and **"Invite member"**.
  - `nN()` (TMB:8794-8832): lowercases and trims the email.
  - Errors (shown under the input with a red border): **"Enter a valid email address."** and **"This email is already on the list."** (matches the owner's email or any `set.members` email).
  - Adds `{email, name:"", role: sgTmRole||"member", status:"invited"}`.
  - Disabled unless the user is an owner/manager and has typed something (`tmAddOff`).
- **Member rows** (TMB:9519-9614):
  - The owner row (`tmOwner`) comes first: **"Joined"**, with the owner email as sub-line (hidden for guests).
  - Then members sorted by role rank (owner 0, manager 1, member 2, guest 3), then name.
  - Each row shows an avatar (photo only for active members), name or email, status chip **"Joined"** or **"Not joined yet"**, and a role button.
  - Guest view: rows are limited to people they share a project with (`guestSees`, TMB:8890-8912). Emails are hidden and unnamed people show as **"Teammate"**.

##### 5.4 `RolePickerMenu.jsx`: role chooser
- **Where:**
  - Member row role button: SettingsView.jsx:1238-1243 (`openRole`, guarded by `de`, TMB:9571-9591, `menu {type:"rolepick", ix}`).
  - Invite row role button: SettingsView.jsx:1332-1340 (`tmNewRole.openRole`, `ix:"new"`, TMB:9617-9639). **This opener has no `de` guard**, but picking is guarded.
  - Mounted at AppShell.jsx:255 when `e.sg.rpOpen`.
- **Options** (`PE`, TMB:8766-8770; listbox, `role="option"`, `aria-selected`, check mark on the current one):
  - **Manager**: "Can also create spaces and projects, share them and manage the team."
  - **Member**: "Can see and manage tasks in all spaces and projects."
  - **Guest**: "Only sees projects shared with them."
  - The Owner role is not offered.
- **Pick** (TMB:9671-9694, owner or manager only):
  - For `ix:"new"` it sets `sgTmRole`.
  - Otherwise it sets `set.members[ix].role` via `ct` (draft until Save). Access resets as described above.
  - No rule stops a manager from making someone a Manager. Flag: check the intended policy.
- Role label helper `dh`: manager → "Manager", guest → "Guest", anything else → "Member" (TMB:8771-8779).

##### 5.5 `DepartmentMenu.jsx`: department row options (Settings → Departments)
- **Where:**
  - Settings tab `depts` (hidden and route-blocked for members and guests: TMB:8688, routes.js:309).
  - Each department row's "⋯": SettingsView.jsx:994-997, `aria-label` "Options for <name>", tooltip "More options", `openMenu` (TMB:9954-9972, `menu {type:"dmenu", ix}`).
  - Mounted at AppShell.jsx:257 when `e.sg.dmOpen`.
- **Main view** (TMB:9798-9905):
  - **"Edit name"**: closes the menu and focuses and selects the row's name input `[data-dname=ix]` (SettingsView.jsx:979-983, `aria-label` "Department name").
    - Renaming live-updates every task with that `dept` and my own profile `dept` (`rename`, TMB:10002-10029).
    - On blur, an empty name becomes **"Department <n>"** (`fix`, TMB:10030-10040).
  - **"Change color"**: switches the same menu to `type:"dcolor"`, which opens DepartmentColorPicker in place.
  - A divider, then **"Delete department"**, which switches to the confirm view.
- **Confirm view:**
  - **"Delete <name>?"** plus `dmNote`:
    - **"<n> task(s) will have no department. You can set a new one on each task."**, or
    - **"No tasks use this department."**
  - **Cancel** / **Delete**
  - Delete removes the department, clears `dept` on every task that had it (written to tasks immediately), and clears my profile `dept` if it matched (TMB:9877-9905).
- Other department features on the same tab:
  - Drag to reorder (`reorderDepartments`, disabled for limited roles via `departmentSortOff`).
  - A task count per department ("N task(s)").
  - Add department (placeholder **"New department name"**, Enter or button). The new colour is `sgNewDeptCol` or the next colour in the `TEAM_COLORS` cycle (TMB:8839-8864, 10050-10096).
  - `dl[].cycle` and `dl[].remove` exist but are unused by the UI.

##### 5.6 `DepartmentColorPicker.jsx`: colour popover (departments and teams)
- **Where (`menu.type === "dcolor"`):**
  - Department row colour swatch: SettingsView.jsx:966-967, "Change color".
  - New-department colour dot: :1023-1025, "Color for the new department", `ix:"new"`.
  - DepartmentMenu "Change color".
  - TeamMenu "Change color" (`tgt:"team"`).
  - Mounted at AppShell.jsx:258.
- **Content** (TMB:9906-9939; JSX :18-83):
  - Title **"Color"**.
  - 10 swatches from `TEAM_COLORS`: Blue, Purple, Pink, Red, Orange, Amber, Green, Teal, Indigo, Gray. Tooltip and `aria-label` = name. The selected one has a ring and a check mark (`aria-pressed`).
  - Divider.
  - **"Custom color"**: a native `<input type="color">` set to the current hex. A preview chip shows when a custom hex is in use.
- Picking a swatch applies it and closes. A custom colour applies on change (the popover stays open).
- Apply (`uN`, TMB:9021-9035):
  - team → `defTeamColor` or `teams[i].color`
  - new department → `sgNewDeptCol`
  - existing department → `depts[i].color`
- Colour values are either a palette key ("blue") or "#rrggbb". `hs()` renders both.

##### 5.7 `TeamMenu.jsx` and `TeamPeoplePicker.jsx` (Settings → Team → "Teams" sub-tab)
- The Teams sub-tab (TMB:9220-9373, SettingsView.jsx:1382-1670):
  - The default team first, then custom teams.
  - Each row shows the colour initial, the name (default badge plus an InfoTip: **"Everyone in the workspace is in this team. People join it when they’re added in Members and roles."**), a member count, and an avatar stack of 4 then "+N".
  - Click expands the row (`sgTeamOpen`). The expanded row lists people, each with **"Remove from team"** (custom teams, owner or manager), plus **"Add people"**.
  - The new-team input (placeholder **"New team name, like SEO or Ishrat's team"**) creates `{id, name, color: palette[(n+3)%10], members:[]}` and expands it (`lN`, TMB:8950-8971).
  - **Discrepancy:** here the default team's members are the owner plus `set.members`, including invited people (`El`, TMB:8865-8871). On the Team page the default team is only **active directory** people (TMB:8003-8019).
- **TeamMenu** ("⋯" on a team row, SettingsView.jsx:1525-1534, `menu.type === "teammenu"`, AppShell.jsx:259):
  - **"Edit name"**: focuses `[data-tname=id]`. Enter or Escape blurs. On blur, an empty custom team name becomes **"Untitled team"**. An empty default name falls back to "<Company> team" (TMB:9265-9295, 9389-9404).
  - **"Change color"**: opens DepartmentColorPicker with `tgt:"team"`.
  - **"Delete team"**: not shown for the default team (`tmmCanDel`). Confirm view: **"Delete <name>?"** / **"Only the team is deleted. Its people stay in the workspace."** / Cancel / Delete. Removes it from `set.teams`.
  - **The opener has no role guard** (TMB:9296-9314). The button has class `zt-edit`, but no `.zt-ro` ancestor is applied on this tab, so members can open it. Their changes are reverted by `canEditSetting` under `enforceAccess`. Flag: the rebuild should hide it (open decision).
- **TeamPeoplePicker** ("Add people", SettingsView.jsx:1502-1504 and :1622-1639, `menu.type === "teampick"`, custom teams only and owner or manager via `canAdd`, AppShell.jsx:260):
  - Search input (placeholder **"Search by name or email"**, autofocus).
  - A multi-select listbox of everyone in `El` with a check box, avatar or photo, name ("You" for me) and role or title line. Clicking toggles membership in `teams[i].members` (by email). The popover stays open.
  - The name match is case-insensitive. The email match uses `indexOf` with a lower-cased query, so it is case-sensitive on stored emails.
  - No match: **"No one matches “<q>”."**

---

#### 6. Sample data: `demo/sampleTime.js` (demo-only)

Used by `demo/mockData.js` (imports at :4-12, plan at :749-870) and `demo/hrms.js`.

- **`shiftWorkdays(iso, n, workDays)`** (:20-28): returns the n-th working day before (n < 0) or after (n > 0) `iso`. `iso` itself for 0. Steps one calendar day at a time and counts only `workDays` (0 = Sunday). Used for:
  - `wd(n)` in mockData.js:529, with `WORK_SCHEDULE.workDays = [1..5]`, to place sample tasks and dates relative to today
  - `sampleDaysOff` in hrms.js:9-15: demo-yusuf off at +6 working days, demo-amina at +3 and +4
- Other helpers:
  - `shiftDays` (calendar days, noon UTC)
  - `isWorkday`
  - `nextWeekday(iso, weekday)`
  - `timestampAt(iso, "HH:MM")` (local ms)
  - `seeded(key)`: deterministic PRNG, so the same person and day always give the same entries
  - `pickWeighted`
  - `splitMinutes(total, count)`: parts in 15-minute steps, at least 30 minutes each
- **`sampleLogs({people, firstDay, today, settings, taken})`** (:88-149):
  - Runs for each person and **each working day from `firstDay` to today**. mockData passes `firstDay = weekStart − 21 days`, i.e. the last 3 weeks plus the current week.
  - Uses the pool items active that day (`from ≤ day ≤ to`).
  - Daily work total:
    - full days: a random value in `person.hours [min,max]` hours, in 15-minute steps
    - **today**: 90–180 minutes (partial)
    - minus work already logged in `taken`, minimum 60
  - Number of entries: today gets 1, or 2 if the total is at least 150 minutes. Other days get between 2 and 4, capped by the number of active tasks and by `total/60`.
  - Tasks are picked by weight.
  - Start time: `person.start` hour plus 0, 15, 30 or 45 minutes. Entries follow each other with 0, 15 or 30-minute gaps and skip over slots in `taken`.
  - Each entry: `{id:"log-<uid w/o demo->-<day>-<n>", who, date, time:"HH:MM", workMins, mins: entryMinutes(workMins, settings, day), note, billable}`. `mins` includes the break share.
    - `note`: a random note from the pool, 70% of the time.
    - `billable`: only for items in client projects (`CLIENT_PROJECTS` = website, store, campaign), 90% of the time.
- **LOG_PLAN** (mockData.js:752-819): who worked on what, as `[task, fromWorkday, toWorkday, hoursStillToDo, notes[], weight]`:

  | Person | Start | Hours per day | Tasks |
  |---|---|---|---|
  | OMAR | 9:00 | 5–7 | 5 |
  | AMINA | 9:00 | 6–8 | 6 |
  | YUSUF | 9:00 | 6–8 | 6 |
  | MARYAM | 9:00 | 6–8 | 8 |
  | IBRAHIM | 10:00 | 4–6 | 5 |

- Demo work schedule: Mon–Fri, 09:00–18:00, 1h break (mockData.js:185-191).
- **Estimates from logs** (`estimateFromLogs`, :204-218): each past day's worked minutes times `factor` (rounded to 15 minutes, at least 15) plus the remaining hours spread over working days from today to the due date.
  - Finished tasks get `factor = 0.9–1.2` (seeded), so their estimates are a little off.
  - mockData.js:860-870 applies this to tasks with logs. Other tasks use `estimateFields`: work spread over working days from start to due, or all on the due date.
  - Both go through `buildEstimate`, so `estimateDays` include the break share and `estimateWorkDays` hold the raw work.
- Done tasks without `completedAt` get `completedAt = due || today`.

---

#### 7. Flags summary (demo-only, unfinished, ambiguous)

1. **Dead or legacy code:**
   - `tm` member table, `TeamMemberMenu`, `InviteMemberDialog` (no opener; writes to legacy `state.team`).
   - Settings `sg.hideWk` (not rendered).
   - `tnav.items` sidebar team list (not rendered).
   - Duplicate week-picker fields in `ts` (`P0`).
   - `wl.dayCap`, cell `title`, Logged vs Estimate day-sum and total fields, `dl[].cycle` and `dl[].remove` (computed, unused).
2. **Stale comment:** TimeReport's `modeSwitch` mentions the Timesheet passing one, but the Timesheet doesn't use TimeReport.
3. **Demo-only:**
   - "Copy sign-in link" copies `window.location.origin`.
   - Sample logs and estimates in `demo/sampleTime.js` and `demo/mockData.js`.
   - HRMS days off (`demo/hrms.js`), used only by Sprints.
4. **Inconsistencies to resolve:**
   - Workload InfoTip says estimates sit "on its due date", but they are actually spread by planned days.
   - Team Workload note says "open task", but completed tasks are included.
   - Team Workload ignores `pmEstimate`; personal Workload counts it.
   - Day-off bars: full ok in personal views, full over in Team grid tabs.
   - Logged vs Estimate totals stop at the last visible column; the Workload and Timesheet tabs total all 7 days.
   - Default team membership differs between Settings (owner plus all `set.members`, including invited) and the Team page (active directory only).
5. **Permission gaps in the UI** (the model guard reverts some):
   - Timesheet cell save and entry delete have no `canMoveTask` check, and delete has no confirmation.
   - TeamMenu opens for members.
   - The invite-row RolePicker opener has no role guard.
   - Managers can promote people to Manager.
6. **Attribution edge:** unassigned tasks and logs without `who` count as the **viewer's** (`|| a`) in Timesheet, Workload, Team tabs and Time report. A manager viewing Team sees unassigned work under their own name.
7. **Picker order:** Timesheet "Add task" items are unsorted (object key order).
8. **Capacity ignores HRMS leave and public holidays.** Only the work-schedule weekdays count.
9. **No exports** in the Time report.

---

## Part B3 — Settings (every section)


Scope: every Settings section, the save-bar/draft system, role locks, and the Integrations pages.
Paths are relative to `D:\Blinto\tasky\tasky-app\src`. "Base" = `model/TaskyModelBase.js`, "Model" = `model/TaskyModel.js`, "View" = `components/views/SettingsView.jsx`.

Role shorthand used in the code (Base:316-320): `ce` = role (`owner` | `manager` | `member` | `guest`, default `owner`), `ae` = owner, `ue` = manager, `fe` = member or guest ("limited"), `de` = owner or manager.

---

#### 0. Shell, navigation, routing

##### Layout
- Page `settings` (Base:8678 `lh.show = n.page === "settings"`). Two-column grid: 220px left nav and a scrolling body (View:113-190). The body cards are max 760px wide.
- Nav groups (View:115-190):
  1. **My settings** (`sg.tabs`, Base:9116-9139): Profile, Notifications, Preferences, Workspaces. Workspaces shows only when `props.myWorkspaces.showTab` is set.
  2. **Workspace settings** (`sg.ctabs`, Base:9143-9169; `showCompany` is always true, Base:10173): General (`company`), Tasks, Departments (`depts`), Work schedule (`work`), Sprints, Team and roles (`team`), Trash. Departments and Sprints are filtered out for members and guests.
  3. **Integrations** (`sg.itabs`, Base:9171-9192): "Imports / Exports" for owners and managers only (`!fe`), and "Tasky API" for everyone except guests. The heading is hidden when the list is empty (guests).
- Active tab style: bg `#F1F3F5`, fg `#111827`, `aria-current="page"`.
- Picking a tab only calls `setState({setTab})`. The unsaved-changes guard runs in `setState` (see §15).

##### Tab resolution and fallback (Base:8683-8695)
`yn` (the shown tab) = `n.setTab`, unless one of these is true, in which case it falls back to `"profile"`:
- `setTab` is missing, `"account"` or `"cal"` (legacy tabs);
- the user is a member/guest and the tab is `depts` or `sprints`;
- the user is a member/guest and the tab is `imports`;
- the user is a guest and the tab is `api`;
- the tab is `workspaces` and the Workspaces tab isn't shown.
Model `settingsTab()` (Model:204) returns `setTab || "profile"`. Note: drafts are keyed by the raw `setTab`, not by the resolved `yn`.

##### URL routes (`lib/routes.js:164-182` SETTINGS_TAB_PATHS)
`/settings/profile`, `/notifications`, `/preferences`, `/workspaces`, `/trash`, `/general` (company), `/tasks`, `/departments`, `/work-schedule`, `/sprints`, `/team`, `/imports`, `/api`. An unknown tab maps to profile.
Shortcut state presets live at Base:105-140 (`trash`, `setProfile`, `setNotif`, `setPrefs`, `setCompany`, `setDepts`, `setWork`, …). The workspace switcher's "settings" shortcut, for owners and managers, opens `setTab: "company"` (`components/TaskyDemo.jsx:440-450`).

##### Role matrix (summary)
| Section | Owner | Manager | Member | Guest |
|---|---|---|---|---|
| Profile / Notifications / Preferences | edit | edit | edit | edit |
| Workspaces | if eligible | if eligible | if eligible | if eligible |
| General (company) | edit | view-only (lock) | view-only | view-only |
| Tasks: priority, subtask levels, statuses | edit | edit | view-only | view-only |
| Tasks: Billable by default | edit | view-only (lock) | view-only | view-only |
| Departments | edit | edit | hidden | hidden |
| Work schedule | edit | edit | view-only | view-only |
| Sprints | edit | edit | hidden | hidden |
| Team and roles | edit | edit | view-only | view-only, list trimmed, no emails |
| Trash | all shared items + own notes | same (minus projects hidden from them) | only items they deleted | only items they deleted, in their projects |
| Imports / Exports | yes | yes | hidden | hidden |
| Tasky API | own tokens | own tokens | own tokens | hidden |

Authoritative permission function: `canEditSetting(role, section, key)` (`model/permissions.js:73-83`):
- `team` + `members`: not limited (owner, manager).
- `company`, and `tasks`+`billableDefault`: owner only.
- `tasks`, `depts`, `work`, `sprints`, `team`: not limited.
- `profile`, `notif`, `prefs`: everyone.
- Anything else: false.

`SETTINGS_SECTIONS` (permissions.js:4-24) lists the keys each section may save:
- profile `[name, title]`
- notif `[notif]`
- prefs `[dateFmt, time24, navHidden]`
- tasks `[defPrio, billableDefault, subtaskLevels]`
- company `[company, coWeb, coEmail, coAddr, coLogo]` (note: no `coPhone`)
- depts `[depts]`
- work `[workDays, workStart, workEnd, breakDuration, breakStart, breakEnd, breakMode, breakDays, breaks]`
- sprints `[sprintDays, planMin, planMax, workHours, fullHours]`
- team `[members, teams, defTeamName, defTeamColor]`

`PERSONAL_SETTING_KEYS` (permissions.js:26-35) = `name, title, dept, notif, dateFmt, time24, navHidden`. These save into `state.profiles[uid]`, never into the workspace `set`. Base:285-287 always reads them from the person's own profile, falling back to defaults and never to the workspace value.

Read-only rendering: the section's `<fieldset class="zt-fs" disabled>` gives `pointer-events:none`, hides `.zt-avcam` and `.zt-rmph` elements (logo camera badge, "Remove logo", "Edit statuses", "Set a different break…"), and greys inputs (`app/globals.css:138-156`). The team card uses `zt-ro`, which hides `.zt-edit` elements and makes role buttons plain text (globals.css:157-175). Lock tooltip text: "View only. Only the owner can change this." / "View only. Only the owner and managers can change this."

---

#### 1. Save bar and the draft system

##### UI (View:17-106, `SaveBar`)
- Rendered when `sg.showSave` is set (View:1732). It is hidden unless the page is dirty or has just saved.
- Card text: "You have unsaved changes" (amber, with a warning icon), plus buttons **Discard** and **Save changes**.
- Save is disabled (`aria-disabled`, light blue `#99C9F0`) when `sg.saveOff` is set. Tooltip = `sg.saveOffWhy`.
- If `saveChanges()` returns a string, it shows in red (`role="alert"`). Any other truthy return shows "Couldn't save your changes."
- After a successful save the bar shows "Saved" (green check) for 1600 ms, then hides.
- `role="status"`, `aria-live="polite"`. Sticky at the bottom, 16px above the edge.

##### Which tabs show the bar (Base:10103-10115)
- profile, notif, prefs: always. Preferences has one Save for both date/time and Sidebar.
- company: owner.
- tasks, depts, work, sprints: not limited.
- team: owner or manager.
- No bar on: workspaces, trash, imports, api. Those act immediately.

##### Draft storage (Model:174-342)
- `state.settingsDrafts[uid][tab]` holds an object with only the keys that differ from the saved value.
  - `editSettings(patch, tab)` (Model:241-268) keeps only keys in `SETTINGS_SECTIONS[tab]` that the role may edit (`canEditSetting`). A key equal to the saved value (`jsonEqual`) is removed from the draft, so editing back to the original value makes the page clean again.
  - Values are deep-copied with `structuredClone`.
- `savedSettings()` (Model:207-220) = `DEFAULT_SETTINGS` + `state.set`, with personal keys taken from the profile.
- While in "settings context" (`withSettingsDraft`, Model:174), `cur()` returns `set = saved + this tab's draft` and `setBase = null` (Model:221-240). `getProfile()` also overlays draft personal keys (Model:687-699).
- In the Base view model, every edit goes through `ct(patch)` (Base:8696), which sets `{setBase, set}`. Model `setState` turns that into `editSettings(n.set)` and drops `set`, `setBase` **and `tasks`** from the change (Model:776-781). So task side-effects made by the Base code (department rename/delete) are not applied at edit time; they happen at save (see §7).
- All `sg` functions are wrapped by `settingsActions` (Model:332-342, applied at Model:2830), so they run in draft context.
- Dirty flag: `saveDirty` = the tab's draft has at least one key (Model:2832).
- Work tab: `saveOff` also when `sg.schedErr` is set; `saveOffWhy` = `schedErrText`, or "Fix the errors above to save." (Model:2834-2845).
- Sprints tab: `saveOff` also when `sprints.error` is set.
- `saveSettings(tab)` (Model:284-331):
  - Re-validates first. Work: `validateWorkSchedule(saved+draft)`. Sprints: `sprintRulesError(saved+draft)`. On failure it returns the error string, which the save bar shows.
  - Then it splits the draft into personal keys (into `profiles[uid]`) and workspace keys (into `set`), keeping only permitted keys, and clears that tab's draft.
- `discardSettings(tab)` (Model:269-283) clears that tab's draft and closes menus.
- Drafts are tab-local, not shared data. `settingsDrafts`, `sgNewDept`, `sgNewTeam` and `sgTmNew` are in `TAB_DRAFT_KEYS` (`demo/DemoStore.js:36-67`). They live in this browser tab's sessionStorage, so they survive a reload but are never synced. `setState` also keeps only the current person's entry under `enforceAccess` (Model:826-836).
- Legacy Base save/discard (Base:10116-10169, using `setBase`) is overridden by Model:2846-2847. Only the Model behaviour is the spec.

##### Unsaved-changes guard on leaving (see §15).

---

#### 2. Profile (`setTab=profile`)

UI: View:192-328. VM: Base:10182-10208, overridden at Model:2792-2816.

Card "Edit profile" (InfoTip: "Your personal information and account details.")
- **Avatar**, 72px circle. Shows the photo if `i.photo` is set (the session/Google photo), otherwise initials (`Oe`: first letters of name words, 2 chars, uppercase; if only one letter, the first two characters of the name; default "ME").
  - There is no upload. `av.upload` and `removePhoto` are null.
  - Beside it: `av.nameShow` (Model sets it to the raw name, so an empty name shows blank; Base's fallback "Your name" is lost) and `av.sub` = job title (Model drops the department).
- **Name** input. Placeholder "Your name". `setName` calls `saveProfile({name})`; in settings context this becomes `editSettings` (Model:701-705, filtered to `PROFILE_SYNC_KEYS`).
- **Job title** input. Placeholder "e.g. Frontend Developer".
- No validation: an empty name is allowed. No max length.

Section "Workspace account" (InfoTip: "You access this workspace using your Google account.")
- Card with the Google "G" logo, the label "Google" and a green "Connected" pill, then `sg.email` (the session email, read-only).
- **Log out** link: `e.navigate("login")`, i.e. `AppRoot.jsx:63-68` `requestLeave(…, 2)`. The unsaved-changes prompt comes first. Then `props.flushPending()`, then `props.onLogout()`.
- External dependency: Google sign-in. In the demo the "Connected" state is hard-coded and auth is mock.

Data: `profiles[uid].name`, `.title` (personal). Defaults `""`.
Not shown (legacy, unused): `sg.depts` (profile department picker, emptied at Model:2817) and the `dept` key.
Role behaviour: same for all roles. Save bar always.

---

#### 3. Notifications (`setTab=notif`)

UI: View:1688-1726. VM: Base:10527-10556.

Card "Inbox notifications" (InfoTip: "Choose what shows up in your Inbox."). Each row is a switch button (`role="switch"`, `aria-checked`). On = blue `#0091FF`, off = grey `#D1D5DB`.

| key | Label | Description (exact UI) | Default | What it actually controls |
|---|---|---|---|---|
| assign | Assigned to me | When someone gives you a task. | on | A task is created for you or reassigned to you (Model:1350-1352). Not sent on restore from trash. |
| mention | Mentions | When someone @mentions you in a comment. | on | Model:1412 |
| like | Likes on my comments | When someone likes one of your comments. | on | **No notification of kind `like` is generated anywhere.** The toggle has no effect (gap). |
| comment | Comments on my tasks | Comments on tasks you are assigned to or manage. | on | Comments and replies (Model:1416-1423) |
| due | Due date reminders | The morning a task is due, and when it becomes overdue. | on | **Only due-date *changes*** ("set the due date to …" / "removed the due date", Model:1361-1367). There is no scheduled morning or overdue reminder (gap or description mismatch). |
| status | Status changes | When a task you're assigned to or manage moves to a new status. | **off** | Status change, to the assignee and the PM, once each (Model:1353-1359). |

- On/off logic: on unless the value is `false`; `status` is on only if it is explicitly `true` (Base:10535).
- A toggle copies `getProfile().notif` (or the default) and flips the key.
- The recipient filter at send time: `prefs = {...DEFAULT_SETTINGS.notif, ...profiles[to].notif}`; drop if `prefs[kind] === false` (Model:1235-1236).
- Nobody is notified about their own actions, and only active directory members receive notifications (Model:1233-1234).
- `digest` (default false) has a VM toggle (Base:10550) but **no UI**. Legacy or unfinished.
- Stored: `profiles[uid].notif` (personal). Save bar always.

---

#### 4. Preferences (`setTab=prefs`)

UI: View:329-396 and `components/shared/SidebarItemsSection.jsx`. VM: Base:10224-10240, 10495-10526.

##### Card "Date and time" (InfoTip: "How dates and times show for you across Tasky. Only you see these.")
- **Date format** segmented control (`dateFmt`, default `"text"`):
  - `text`: label "mmm d, yyyy". Full "Oct 19, 2026"; short "Oct 19".
  - `mdy`: "mm/dd/yyyy". Full 10/19/2026; short "Oct 19".
  - `dmy`: "dd/mm/yyyy". Full 19/10/2026; short "19 Oct".
  - `ymd`: "yyyy/mm/dd". Full 2026/10/19; short "Oct 19", or "2025 Oct 19" when the year is shown.
  - Legacy values `nmdy` and `ndmy` map to mdy and dmy (`lib/dateFormat.js` `dateOrder`).
- **Time format**: "12-hour" (`time24:false`, default) gives "4:30 pm"; "24-hour" gives "16:30".
- Live preview line: "Today: <numeric date> · <current time>" (Base:10510). It uses the draft, so it updates before saving.
- Full rules for short, full, date-time and range formats are in `lib/dateFormat.js:1-30`. The rebuild must reproduce them (see also Part E.2):
  - The year is shown only when it isn't the current year.
  - Date-time with `text` joins with " at "; the other formats join with ", ".
  - Weekday prefix "Mon, ".
  - Range rules: "Oct 13 – Oct 19"; across years the year shows on both ends; for a whole range in another year it shows once (`ymd` puts the year first).

##### Card "Sidebar" (`SidebarItemsSection.jsx`; InfoTip: "Choose which pages and sections show in your sidebar. Dashboard and Inbox always show.")
- Switch rows: My Tasks (`mytasks`), Managed by Me (`managing`), Timesheet, Workload, Sprints, Team (only if `v.showTeamNav`, i.e. not member/guest, Base:12773), Favorites.
- Stored as `navHidden` (array of hidden keys, personal). `toggleNav` strips a legacy `"inbox"` entry (Inbox can't be hidden any more) (Base:10514-10526).
- Applied only after Save (the sidebar reads `getProfile().navHidden`, AppRoot.jsx:70-74).
- Save bar always; one bar for the whole page.

---

#### 5. Workspaces (`setTab=workspaces`, brief)

`components/shared/WorkspacesSection.jsx`. Data comes from `v.myWorkspaces` (TaskyDemo; in development, from the workspaces API).
- The tab is shown only when the person can create workspaces or belongs to more than one (`showsWorkspacesTab`, TaskyDemo.jsx:58-60).
- Header "Workspaces" (InfoTip: "Workspaces you belong to. Switch between them or create a new one.").
- **Create workspace** button only if `canCreate`. Demo rule: the email is in `APPROVED_CREATORS` (`demo/workspaces.js:118-119`). It opens `CreateWorkspaceDialog`; the unsaved-changes check comes first.
- Each row: logo or initials ("W" fallback), name, role pill (capitalised), link. "Current" badge, or a **Switch** button.
- No save bar. Demo-only: an allow-list replaces real entitlement.

---

#### 6. General / Workspace profile (`setTab=company`)

UI: View:789-914. VM `sg.co`: Base:9752-9797. Logo upload `Jt`: Base:349-389.

Card "Workspace profile" (InfoTip: "Your agency’s details, shown across this workspace."). Lock for non-owners: "View only. Only the owner can change this." The fieldset is disabled for non-owners.
- **Logo**, 72px circle, with tooltip "Change logo" and a camera badge (hidden when read-only).
  - Hidden `<input type=file accept="image/png, image/jpeg, image/webp">`, aria "Upload agency logo".
  - Model check: only `/^image\//` MIME (so any image type passes if picked). The file is read as a data URL, drawn to a **160×160 canvas with center-crop "cover" scaling**, and re-encoded as **JPEG quality 0.86**. The result is stored as a data URL in `set.coLogo`.
  - **No file-size limit and no error message**: a non-image file is silently ignored.
  - With no logo: initials of the agency name (2 chars, fallback "W") on `#E6F4FF` / `#0060AD`.
  - **Remove logo** link only when a custom logo exists (`co.custom`); sets `coLogo: ""`.
- Under the logo: `nameShow` = agency name or "Set agency name"; `sub` = website or "No website added".
- **Agency name** (`company`), placeholder "e.g. Noor Studio".
- **Website** (`coWeb`), placeholder "e.g. youragency.com". No validation.
- **Email** (`coEmail`, `type=email`), placeholder "e.g. hello@youragency.com". No validation beyond the browser input type, and it is never blocked.
- **Address** (`coAddr`), 2-row textarea, vertical resize, placeholder "Street, area, city".
- `coPhone` exists in the defaults, the VM (`set_phone`) and the key map but has **no UI and isn't in SETTINGS_SECTIONS.company**, so it can't be saved (legacy).
- The agency name is used elsewhere:
  - "<Company>'s Work schedule" heading;
  - the team InfoTip "Only people on this list can sign in to <Company>";
  - the default team name "<Company> team" (fallback "Workspace team"; `companyName` fallback is "Your workspace").
- Defaults: all `""`. Save bar for the owner only. Members and guests can see all the company details read-only.

---

#### 7. Tasks (`setTab=tasks`)

UI: View:398-564. VM: Base:10438-10494.

##### Card "Tasks"
InfoTip: "Default priority, subtask levels and task statuses for the whole workspace." Lock for members and guests: "View only. Only the owner and managers can change this." (`roMgr = fe`).
- **Default priority** (`defPrio`, default "Normal"): segmented Urgent / High / Medium / Normal / Low, each with a flag icon in the priority colour (`r[s]`). It is used as the priority of new tasks (Base:792, 3147, 6463).
- **Subtask levels** (`subtaskLevels`, 1–5, default 3; InfoTip "How deep subtasks can go. Task › Subtask › …").
  - `subtaskLevelLimit` (`model/links.js:175-190`) clamps the value and uses 3 when it is unset or invalid.
  - Enforced in Model `setState` (Model:918-…): a new subtask, or a re-parented task with its subtree, can't exceed the limit. Deeper subtasks made before the limit was lowered stay but get no new children. Restores from Trash are exempt.
- **Task statuses**: read-only chips of the global statuses (`normalizeStatusList(globalSt || DEFAULT_STATUSES)`). Each chip has a colour dot, the name, and the group label as a tooltip.
  - InfoTip: "Every space, folder and project uses these statuses. Each one can set its own from its ⋯ menu; that applies to it and everything inside it that doesn’t set its own."
  - **Edit statuses** button (hidden when read-only; `editGst` also guards `!fe`) opens the Status editor dialog with `sed.k = "gl"` (`views/StatusEditorDialog.jsx`).
  - The editor's note: "Every space, folder and project uses these statuses, unless it sets its own. Tasks move from Not started through Active to Done: a task in Complete is done. Drag to change the order within a group." (Base:11898-11910).
  - The global status save writes `globalSt` **immediately** (Base:~12081), not through the save bar.
  - Defaults (`model/defaults.js:152-190`): To Do (`#9CA3AF`, notstarted, locked), In Progress (`#0091FF`, active), In Review (`#F59E0B`), Blocked (`#EF4444`), Complete (`#22C55E`, closed, locked).

##### Card "Time tracking"
InfoTip: "Choose whether new time entries start as billable or non-billable. People can still change it when they log time." Lock for non-owners: "View only. Only the owner can change this."
- **Billable by default** switch (`billableDefault`, default false). Owner only (`toggle` checks `ae`; the fieldset is disabled otherwise).
- It sets the initial billable state of new time entries (Base:4205, 6861). Entries without a `billable` field count as non-billable.
- Save bar: shown when not limited. A manager can save priority and levels, but a `billableDefault` change is dropped by `canEditSetting`.

---

#### 8. Departments (`setTab=depts`)

UI: View:915-1071; menus `views/DepartmentMenu.jsx` and `views/DepartmentColorPicker.jsx`. VM: Base:8833-8864 (`Tr` and `iN`), 9798-10096.

Hidden for members and guests (tab filtered, URL falls back to profile). Card "Departments" (InfoTip: "Departments you can tag tasks with. Click a name to rename it."). No lock UI, because only owners and managers reach it.

Data: `set.depts = [{name, color, id?}]` (default `[]`). `color` is a TEAM_COLORS key (blue, purple, pink, red, orange, amber, green, teal, indigo, gray; `lib/colors.js:1-12`) or a custom `#rrggbb`.

Row (sortable):
- **Drag handle** (6-dot grip), aria "Drag to reorder <name>", `aria-keyshortcuts="ArrowUp ArrowDown"`.
  - Pointer drag works through `lib/sortable.js`. Escape cancels a drag. ArrowUp/ArrowDown on a focused handle moves the row one place.
  - The handle is disabled and hidden when `departmentSortOff` (member/guest).
  - `reorderDepartments(from,to)` uses `statusRowKeys` and `moveItem`, then closes menus.
- **Colour button**: a 28px swatch (bg + dot). Opens the colour popover (`dcolor`): 10 named swatches (tooltip = capitalised name, `aria-pressed`), plus a native `type=color` "Custom color" input. The selected custom colour shows as a preview.
- **Name**: inline input, aria "Department name". `onChange` = rename. `onBlur` = `fix`: an empty name becomes "Department N", where N is the 1-based position.
- **Count**: "N task(s)" = non-draft tasks whose `dept === name`.
- **⋯ menu** (tooltip "More options", aria "Options for <name>"):
  - **Edit name** focuses and selects the input.
  - **Change color** switches to the colour popover.
  - **Delete department** asks to confirm: title "Delete <name>?". Note: "N task(s) will have no department. You can set a new one on each task." or "No tasks use this department." Buttons Cancel / Delete.
- Add row: colour button (aria "Color for the new department"). The default colour cycles through the palette by count (`keys[len % 10]`).
  - Input placeholder "New department name". Enter adds.
  - **Add department** button is disabled until the input has non-blank text.
  - The name is trimmed. **No duplicate-name check.**
- Effects on tasks:
  - In the Base code, rename and delete edit `tasks` directly, but Model drops `tasks` from settings-context changes.
  - The real remap happens on **Save** in Model `setState` (Model:1215-1222) via `remapTaskDepartments(tasks, oldDepts, newDepts)` (`model/links.js:268-299`):
    - Tasks whose dept still exists are untouched.
    - Same count with exactly one name removed and one added: treated as a rename, so tasks move to the new name.
    - Same count otherwise: matched by index.
    - Count changed (delete): tasks lose the department (`""`).
  - Edge: delete plus add in one save is treated like a rename. Duplicate names make the remap ambiguous.
- Empty state: no rows and no message, only the add row.

---

#### 9. Work schedule (`setTab=work`)

UI: View:565-788; time menu `views/TimePickerMenu.jsx`. VM: Base:9036-9111, 10241-10420. Logic: `lib/workSchedule.js`. Derived values at Base:390-436.

Card title "<Company>'s Work schedule" (company name or "Your workspace"). InfoTip "Your working days and hours. Timesheet and Workload use this for capacity." Lock for members and guests ("View only. Only the owner and managers can change this.").

- **Working days** (`workDays`, default `[1,2,3,4,5]`, 0 = Sunday). Seven toggle buttons in Mon…Sun order (labels "Mon"…"Sun", tooltip and aria = full day name).
  - You can't turn off the last remaining day; the click is silently ignored.
  - Text below: "Weekend: Saturday and Sunday" (the off days joined with ", " and " and "), or "No weekend days."
  - The off days drive capacity and the "hide weekends" behaviour elsewhere (Base:421-429).
- **Working hours**: Start and End buttons (148px; aria "Start time" / "End time"). Each opens a listbox popover (`menu.type="sgtime"`) with **48 half-hour slots, 00:00–23:30**, shown in the person's 12/24h format.
  - The selected slot is scrolled into view. The border turns blue while open.
  - Defaults: `workStart "09:00"`, `workEnd "18:00"`.
- Capacity line: "Daily capacity: **X** • Weekly capacity: **Y**".
  - Daily = working minutes minus the break, per day. Shown as a range "7h – 8h" when breaks differ by day.
  - Weekly = the sum over working days.
  - Tooltip when there is a break: "Working hours. Workload counts the break too: <E> a day, <E×days> a week." (Base:10417-10420).
  - Formatting: `formatDuration`, e.g. "8h", "7h 30m"; "0h" when zero.
- **Break**:
  - Duration text input (`breakDuration`), aria "Break duration", placeholder "e.g. 1h 30m".
    - With no explicit value it shows the formatted break computed from `breakStart`/`breakEnd` (defaults 13:00–14:00, i.e. "1h"). There is no `breakDuration` default.
    - Helper text: "<X> break" or "No break".
  - Accepted formats (`parseWorkDuration`): empty or "0" means 0; "1h", "1.5h", "1h 30m", "30m", or a bare number (hours, e.g. "1.5" = 90m). Anything else is invalid.
  - **Set a different break for some days** link (shown while no per-day breaks exist and the panel isn't open; hidden when read-only).
    - It opens a panel "Different break on" with toggles for the working days only (`breakDays`).
    - Each picked day gets a row: the day name, a duration input (placeholder "e.g. 30m", aria "<Day> break duration") and its "<X> break" / "No break" label.
    - A per-day value is stored in `breaks[day] = {duration}`. It defaults to the general break.
    - A **Cancel** link is shown only while no days are picked (it closes the panel; `sgBrShow` is UI-only).
    - Un-picking a day removes it from `breakDays`; the stale `breaks[day]` entry remains.
- Validation (`validateWorkSchedule`, workSchedule.js:27-50). The message shows in red under the card (`schedErrText`), disables Save (tooltip = the same text), and is re-checked on save:
  - "End time must be after start time." when end ≤ start (no overnight shifts).
  - "Enter break time like 1h or 30m." when the general break or any picked day's break can't be parsed.
  - "Break time must be shorter than the working schedule." when any day's break is ≥ the workday length.
- Legacy and unused (VM only, no UI):
  - `brModes` ("Same every day" / "Different by day", `breakMode`);
  - break start/end pickers `tf.bs` / `tf.be`;
  - `hideWk`, `subs`, `done` switches (Base:10421-10437).
  - `breakStart`/`breakEnd` are still used to compute the break when `breakDuration` is undefined.
- Save bar when not limited. Consumers: Timesheet, Workload, Team capacity, Sprints full-time hours (`model/sprintRules.js`), and `workToTotalMinutes` (break share added to logged time).

---

#### 10. Sprints (`setTab=sprints`)

UI: `components/shared/SprintRulesSection.jsx`. VM: `sprintRulesVals` (`model/sprintRules.js:90-160`), attached at Model:2827-2829. Hidden for members and guests.

Card "Sprints":
- **Sprint length** (`sprintDays`, default 10): numeric input, max 2 chars, suffix "working days". Valid 1–60. A red border when invalid.
- **Planned hours** (InfoTip "How much of each person's available hours should be planned in a sprint."): "[planMin]% minimum to [planMax]% maximum". Defaults 70 and 100. Inputs max 3 chars.
  - Valid when both are integers 0–100, max > 0 and min ≤ max.
  - Typed text is kept as-is until it is all digits, then stored as a Number.

Card "Working hours" (InfoTip "Full-time employees follow the Work schedule unless you change their hours. Days off come from the HRMS."):
- "Search people" filter (local state, by name).
- Columns: Person, Employment, Hours a day. One row per active directory person with a uid, sorted by name.
- **Employment** select: Full-time / Part-time.
  - Switching to Part-time sets `workHours[uid] = "4h"`.
  - Switching to Full-time removes it, and the person follows the Work schedule (`fullTime` label, e.g. "8h" or "7h – 8h").
- **Hours a day** input:
  - For part-time people, the value goes into `workHours[uid]`.
  - For full-time people, a value different from the schedule goes into `fullHours[uid]`; typing the schedule value back removes it.
  - On blur, an empty value resets to "4h" (part-time) or the schedule value (full-time).
  - A red border shows when the value is invalid. Valid means a parsable value with 0 < minutes ≤ 24h.
- Empty search result: "No one found."
- Validation messages (`sprintRulesError`) disable Save, show as its tooltip, and are returned on save:
  - "Sprint length must be 1 to 60 working days."
  - "Planned hours must be from 0 to 100%, with the minimum not above the maximum."
  - "Enter hours a day like 4h or 4h 30m."
- External dependency: days off come from the HRMS, `model.props.daysOff` (`demo/hrms.js` sample data in the demo).

---

#### 11. Team and roles (`setTab=team`)

UI: View:1072-1687. Menus: `views/MemberMenu.jsx` (Settings member ⋯), `views/RolePickerMenu.jsx`, `views/TeamMenu.jsx`, `views/TeamPeoplePicker.jsx`, plus the shared colour picker. VM: Base:8764-8995, 9196-9749.

The card gets `zt-ro` when not owner or manager (`roTeam`, lock "View only. Only the owner and managers can change this."). Under `zt-ro`, every `.zt-edit` element is hidden: the invite row, the new-team row and the ⋯ buttons. Role buttons become plain text.

Tabs (`sgTmTab`, default `members`):
- "Members and roles" with a count badge (owner plus all list members; trimmed for guests).
- "Teams" with a count badge (custom teams + 1 default).

Header InfoTip:
- Members tab: "Only people on this list can sign in to <Company>. Removing someone blocks them right away."
- Teams tab: "Group people by skill or by manager. A person can be in more than one team."

##### Members tab
Data: `set.members = [{email, name, role ("manager"|"member"|"guest"), status ("invited"|"active"), uid?, photo?}]`. The owner is **not** in the list; it comes from the directory (`ownerId`).
- Columns: Member, Role, Status, (actions).
- **Owner row** (fixed, always first):
  - Avatar (photo or initials, `#DBEAFE` / `#1E40AF`), name (or "You"), and the owner email (hidden for guests).
  - Role text "Owner".
  - Status pill "Joined" (green).
  - No actions.
- **Member rows**:
  - Sorted by role (owner, manager, member, guest), then by display name (case-insensitive).
  - Avatar: a deterministic pastel from the email (6 pairs); grey for not-yet-joined people. The photo shows only for active people.
  - Main text = name or email. The sub line = email when a name exists.
  - **Role** dropdown (132px). It opens a listbox (owner/manager only) with:
    - "Manager": "Can also create spaces and projects, share them and manage the team."
    - "Member": "Can see and manage tasks in all spaces and projects."
    - "Guest": "Only sees projects shared with them."
    - Picking one sets `members[ix].role` in the draft.
  - Status pill: "Not joined yet" (grey) for `invited`, "Joined" (green) for `active`.
  - **⋯** menu (owner/manager):
    - for not-yet-joined people, **Copy sign-in link**. It copies `window.location.origin` and the label becomes "Link copied"; the menu auto-closes after 900 ms. **Demo-only: no real invite email or link.**
    - **Remove from workspace**, with confirm: title "Remove <name or email>?", text "They lose access right away. Their tasks and time logs stay as they are." Buttons Cancel / Remove. It splices the member from the draft.
- **Invite row** (owner/manager):
  - Email input (placeholder "name@company.com", aria "Email to invite"; Enter submits).
  - Role dropdown for the new person (default Member).
  - **Invite member** button, disabled while the input is empty or the user isn't a manager.
  - Validation (Base:8794-8832; the email is trimmed and lower-cased). The error shows in red under the input with a red border, and clears on typing:
    - "Enter a valid email address." (regex `^[^\s@]+@[^\s@]+\.[^\s@]+$`)
    - "This email is already on the list." (matches the owner's email or an existing member)
  - On success: adds `{email, name:"", role, status:"invited"}` to the draft and clears the input.
- **All member changes (invite, role, remove) are drafts until Save changes.**
- On save (Model:856-865):
  - `accessResetUids` finds people who left the list and people whose role changed. `clearProjectAccess` removes all of their project/folder/space shares and removals: a new guest starts with no projects; a new member or manager starts with all of them.
  - DemoStore `syncTeam` (`demo/DemoStore.js:244-264`) syncs `directory` role and status: people removed from the list get `status: "removed"`; the owner is forced to owner/active; the owner's own email is filtered out of the list.
  - First sign-in of a listed email: `join()` (DemoStore.js:509-531) sets the person active, fills uid and name, and adds them to the directory.
- Guest view (`guestView`):
  - Only people they share an accessible project with, plus themselves and the owner (`guestSees`, Base:8892-8912).
  - Names without emails ("Teammate" when there is no name).
  - The owner sub line is hidden.
- Edge cases to replicate or decide:
  - A manager can change their own role, or remove themselves, and can demote or remove other managers. There is no self-protection.
  - Only one owner. There is no ownership transfer UI.
  - No limit on members.

##### Teams tab
Data:
- `set.teams = [{id, name, color, members: [email…]}]`;
- `set.defTeamName` (default `""`, shown as "<Company> team" or "Workspace team");
- `set.defTeamColor` (default `"blue"`).

- Columns: Team, Members, (actions).
- **Default team** row: always first. Members = everyone (owner + list). Badge "Default" with InfoTip "Everyone in the workspace is in this team. People join it when they’re added in Members and roles."
  - You can rename it and change its colour. You can't delete it or add/remove people.
- Row content:
  - chevron;
  - team initial tile in the team colour;
  - name (inline edit when `sgTeamEdit`);
  - "N member(s)";
  - avatar stack (first 4, then "+N");
  - dashed **Add people** button (custom teams, owner/manager);
  - ⋯ menu.
- Clicking the row (not a button or input) expands it (`sgTeamOpen`) and shows the people list: avatar, name and role (job title, or role name). Each person has an **×** "Remove from team" (custom teams, owner/manager). Empty team: "No one in this team yet." There is also an "Add people" link.
- **Add people** popover (`teampick`):
  - search "Search by name or email";
  - a multi-select checklist of all visible people; toggling adds or removes their email;
  - no match: "No one matches “<q>”."
- **⋯ Team menu**: **Edit name** (focuses the inline input; Enter or Escape commits by blurring), **Change color** (colour popover), **Delete team** (custom teams only).
  - Delete confirm: "Delete <name>?" with "Only the team is deleted. Its people stay in the workspace." Buttons Cancel / Delete.
- Rename blur: an empty custom-team name becomes "Untitled team". An empty default-team name falls back to the computed name.
- **Create team** row: input placeholder "New team name, like SEO or Ishrat's team" (Enter submits). The button is disabled when blank.
  - The new team gets `createId()`, a colour from palette index `(count+3) % 10`, and no members. It auto-expands.
  - No duplicate-name check.
- All team edits are drafts until Save (team tab save bar, owner/manager).

---

#### 12. Trash (`setTab=trash`)

UI: `components/shared/TrashSection.jsx`, `components/TrashDeleteDialog.jsx`. Helpers: `lib/trash.js`. VM `v.trash`: `components/AppRoot.jsx:146-156`. Model: `canManageTrash` Model:605-611, `trashProject` 613, `restoreTrash` ~1567, `askDeleteAllTrash` 1646, `trashDeletionTargets` 1659, `confirmTrashDelete` 1668.

- Visible to every role (it's in ctabs for all). No save bar; actions are immediate.
- Header "Trash", InfoTip: "Deleted tasks and notes stay here for 30 days, then they’re deleted for good."
- **Retention 30 days** (`TRASH_DAYS`).
  - `purgeTrash` drops expired entries on store load. Entries without `deletedOn` start their countdown at load.
  - Prototype: runs when the workspace loads (`demo/DemoStore.js:407-414`).
- Entry types:
  - `task`: the root task plus its subtasks in `items`; also `priorityIds` and `favoriteIds` of the deleter.
  - `projnote`: `projectId` plus `note`.
  - `note`: a personal note; its trash is the person's own (`users/<uid>/noteTrash`).
- **Who sees what** (`entries` = trash filtered by `canManageTrash`):
  - Personal notes: only the person who deleted them.
  - Tasks and project notes: owners and managers see all; members and guests see only what they deleted.
  - "Mine" = `owner === uid`, or `deletedBy === profile name` for old entries.
  - Additionally the scoped view (`scopeStateToGuest`) hides trash from projects the person can't access. Managers see everything except the projects hidden from them.
- List:
  - Header "N deleted item(s)" and a **Delete all** button.
  - Each row: trash icon, name, and a meta line "Task | Project note | Note · <deleted label> · Deleted by <name> · <days left>".
  - Deleted label: "Today", "Yesterday", or a numeric date in the person's format. Tooltip "Deleted <Mon, date, time>".
  - Days left: "Deletes today", "1 day left" or "N days left".
- **Restore**:
  - Disabled (`aria-disabled`, tooltip "Its project was deleted") when a task or project note's project no longer exists.
  - Restored tasks go back into `tasks`. The deleter's Priority List order and favourites come back only if the deleter restores.
  - Project notes go back to the top of their project's notes. Personal notes go back to the top of `pnotes`.
  - Restores don't send assign notifications.
- **Delete forever** opens a dialog "Delete forever?" with text "“<name>” will be permanently removed." Buttons Cancel (autofocus) / Delete forever.
- **Delete all** opens "Delete all items?" with text "N deleted item(s) will be permanently removed. This cannot be undone." It covers only the entries the person can manage. The confirm button is disabled if the count is 0.
- Model guard: `setState` refuses a trash change that removes an entry the person can't manage (Model:1131-1137).
- Empty state: "Trash is empty" / "Deleted tasks and notes show up here."
- Undo after delete happens elsewhere (toast). It isn't part of Settings.

---

#### 13. Imports / Exports (`setTab=imports`, Integrations)

UI: `components/shared/ImportsSection.jsx`. Model: `model/integrations.js` (`integrationVals().imports`, attached at Model:2850 as `v.integ`).

- Owners and managers only. The tab is hidden for others, and `setState` drops `imports` changes from limited roles (Model:819-825). No save bar.
- Data: `state.imports` (the workspace history) = `[{id, kind: "clickup"|"spreadsheet"|"export", by: uid, at: ms, status: "done"|"failed"|"progress", total, done, failed, error?, parts?, places?, projects?}]`.

##### Main view
- Header "Imports / Exports" (InfoTip "Bring in data from ClickUp or a spreadsheet, or export your workspace data for backup.") with buttons **Export** and **Import**.
- **History**, newest first. Each row:
  - source icon (Spreadsheet green, ClickUp purple with a custom chevron mark that is **not the ClickUp logo**, Export blue);
  - name ("ClickUp" / "Spreadsheet" / "Export");
  - summary chip: "Exported N items" or "Imported X of N items";
  - "N failed" red chip, on finished imports only;
  - tooltip detail for exports: "<places> · <parts>" where parts are only the data kinds that export included, e.g. "Tasks, Time entries" (integrations.js:248-256). Places are listed as "A, B" or "A, B, +N more";
  - who (name) and when (date-time in the person's format);
  - status icon: Completed / Failed / In progress. A failed row's tooltip is "<Failed>: <error>";
  - a **Download** button for completed exports. Tooltip "Download (with today’s data)": it **regenerates from current data**, limited to places still accessible, and keeps no stored file.
- Empty state: "No imports or exports yet" / "Imports from ClickUp or a spreadsheet, and your exports, show up here."

##### Import ("Select source of import" view; "Back to imports"; "Export instead")
InfoTip: "Where your data comes from. You choose what to bring in on the next step."
- Groups:
  - "Import from local files": **Spreadsheet** ("CSV, Excel", chip Tasks).
  - "Import from apps": **ClickUp** (chips Tasks, Comments).
- **ClickUp dialog** "Connect your ClickUp workspace":
  - Text: "Sign in to ClickUp and allow Tasky to read your workspace. Tasks and their comments come in as tasks in Tasky."
  - Steps: 1 "Connect your ClickUp account", 2 "Pick the spaces and lists to import", 3 "Choose where they go in Tasky". Note: "You’ll pick the spaces and lists to import after connecting."
  - Buttons Cancel / **Connect ClickUp**. Connect only shows the toast "Connecting to ClickUp is available in the full version." **Not implemented.**
- **Spreadsheet dialog** "Import from a spreadsheet":
  - Drop zone or browse: "Drop a CSV or Excel file, or browse". Accepts `.csv`, `.xlsx`, `.xls` (checked by filename regex).
  - Error: "Choose a CSV or Excel file (.csv, .xlsx or .xls)."
  - The chosen file shows its name and size (`fileSizeLabel`) and a remove ×. **No size limit.**
  - Step hint "2 Next: map columns" (InfoTip "Match your file’s columns to task fields: name, status, assignee, due date and more.").
  - **Continue** is disabled until a file is chosen (tooltip "Choose a file first"). It then shows the toast "Importing spreadsheets is available in the full version."
  - **Column mapping is not implemented**, and the file content is never read.
- Imports never create history rows in the demo. Seeded history may contain import rows.

##### Export dialog "Export workspace data"
- Text: "Get a CSV export of your Workspace data."
- **Location** picker (InfoTip "Only the spaces, folders and projects you can access are listed. Their tasks are always exported.").
  - Button label: "Select location…", the single place name, or "N locations".
  - Popover: a search field ("Search…"; matching shows the match, its parents and its children); "Browse" with **Select all** / **Clear**; a tree of space, folder and project rows with tri-state checkboxes (on/off/mixed). Ticking a parent ticks all its projects.
  - Keyboard: ↑/↓ highlight, Enter or Space toggles, Home/End, Escape, Tab, and click-outside closes.
  - Empty states: "No locations found"; "No projects to export yet".
- "Also include" checkboxes (both on by default) with live counts: "Include time entries N", "Include comments N".
- **Export** is disabled until a location is picked (tooltip "Select a location first").
- On click it adds a history entry (status done, total = rows) and downloads `tasky-export-YYYY-MM-DD.csv` immediately.
- CSV format (`exportFile`): one sheet, CRLF line endings, RFC-style quoting.
  - Header: `Type,Task,Project,Status,Person,Date,Details`.
  - `Task` rows: name, project, status name, assignee, due, priority.
  - `Time entry` rows: task, project, "", person, date, "<duration> · <note>".
  - `Comment` rows: task, project, "", person, ISO timestamp, plain text.
  - Only projects the person can access are included; drafts and `_`-prefixed ids are excluded.
  - Not exported: billable flag, parent id, start date, estimates and similar fields. Exported places are recorded by name as they were at the time.

---

#### 14. Tasky API tokens (`setTab=api`, Integrations)

UI: `components/shared/ApiTokensSection.jsx`. Model: `integrationVals().api` (`model/integrations.js`).

- Everyone except guests (`setState` deletes `apiTokens` changes from guests; each person can only change their own entry, Model:819-836). No save bar.
- Data: `state.apiTokens[uid] = [{id, desc, last4, createdAt, expiresAt|null, lastUsedAt|null}]`. **The full token is never stored**; it is returned once by `create`.
- Header "Tasky API" (InfoTip "Personal tokens that authenticate requests to the Tasky API as you.").
  - Counter "N of 50 tokens used".
  - **Create token** button, disabled at 50 with tooltip "Revoke a token to create another".
- **Create API token** dialog:
  - Warning: "A token acts as you. Anyone who has it can access everything you can through the Tasky API, so keep it secret."
  - Description (optional), maxLength 100, placeholder "What will this token be used for?". Enter creates. It is trimmed and sliced to 100.
  - Expiration radio buttons: Never (default), 30 days, 90 days, 1 year (`expiresAt = createdAt + days`).
  - Note: "For security, you’ll be asked to sign in again before the token is created." **Not implemented** (the demo skips re-authentication).
  - Errors: "You’ve reached the token limit." / "Couldn’t create the token. Try again."
  - **No scopes or permissions**: a token acts with all of the person's access.
- **Copy your API token** dialog (`keepOpen`: clicking outside doesn't close it; Done, X or Escape does):
  - Banner: "Copy this token now. You won’t be able to see it again."
  - Read-only monospace input that selects on focus, and a **Copy** button that shows "Copied" for 1.6 s. If the clipboard is unavailable, it selects the text instead.
  - Token format: `tsk_` + 32 hex characters from `crypto.getRandomValues` (a demo value).
- Token rows: key icon; label (desc, or "Untitled token" styled as untitled); masked `tsk_••••••••<last4>`; "Created <date>" (tooltip with the full date-time); "Expires never|<date>" or a red "Expired <date>"; "Never used" or the last-used date-time. Plus a **Revoke** button.
  - Note: `lastUsedAt` is never updated in the demo.
- **Revoke** confirm (`ConfirmDialog`): "Revoke token?" with "“<label>” stops working right away, and anything using it loses access. This can’t be undone." Buttons Cancel (autofocus) / Revoke (red). It removes the token immediately.
- Expired tokens stay listed (marked expired) until revoked.
- Empty state: "No API tokens yet" / "Create a token to authenticate requests to the Tasky API."
- Footer card: "API documentation" with a link "Read the Tasky API docs". The link is disabled (tooltip "Coming soon").
- External dependency: the prototype has no real API behind these tokens.

---

#### 15. Unsaved-changes guard (leaving Settings)

`model/drafts.js` (DraftManager) and `components/UnsavedChangesDialog.jsx`. Model `setState` at Model:742-775; `requestLeave` at Model:197-203.
- A navigation change (`isNavigationChange`) with unsaved drafts calls `props.confirmLeave`.
- Settings drafts count only when the change **leaves Settings or switches tab**: `page` changes, or `setTab` changes (`leavesSettings`, drafts.js:98-108). Closing a panel or menu doesn't count.
- Logging out, switching workspace and creating a workspace also go through `requestLeave` (priority 2).
- Dialog: title "You have unsaved changes"; text "Save them before you leave, or discard them." (or "…before you continue…"); buttons **Discard** / **Save** ("Please wait…" while busy); a close × with aria "Close warning and stay on this page".
- **Save** (drafts.js:350-366) saves **every tab's** drafts for this person. It also auto-submits half-typed inputs: a non-blank new department name is added, a new team name is created, and a typed invite email is invited (and validated).
- **Discard** (drafts.js:563-585) deletes all of this person's settings drafts and clears `sgNewDept`, `sgNewTeam` and `sgTmNew`.
- Escape handling: the Settings dialogs ignore Escape while the unsaved dialog is open (`SettingsDialog.jsx:9-23`).

---

#### 16. Demo-only, unfinished or ambiguous behaviour

1. **Likes on my comments**: no `like` notifications are generated, so the toggle does nothing.
2. **Due date reminders**: the description promises morning-of and overdue reminders, but only due-date *change* notifications exist. No scheduler exists.
3. **Digest** pref exists (`notif.digest`) with no UI.
4. **Profile photo** comes only from Google (`session.photo`). No upload or remove. The "Google · Connected" card is static. Log out is a mock session.
5. **Profile name**: Model overrides `nameShow` to the raw name, so an empty name shows blank. The Base fallback "Your name" is lost.
6. **Company logo**: no size limit, no error for invalid files; `accept` lists PNG/JPEG/WebP but the model accepts any `image/*`; stored as a 160×160 JPEG data URL inside settings. (Data URL storage is demo-only.)
7. **coPhone** is in the data model and VM but has no UI and can't be saved.
8. **Departments and teams**: no duplicate-name validation. The task department remap on save is heuristic (§8).
9. **Invites**: no email is sent. "Copy sign-in link" copies the app origin only. Invites, role changes and removals all need Save. There is no self-demotion or self-removal guard for managers. No ownership transfer.
10. **Work schedule**: legacy break start/end mode and `breakMode` are in the VM and data but not in the UI. No overnight shifts. Removing a day from `breakDays` leaves a stale `breaks[day]`.
11. **Sprints**: depends on HRMS days off (sample data).
12. **Imports**: ClickUp and Spreadsheet stop at a "available in the full version" toast. No OAuth, no file parsing, no column mapping, no import rows created. **Exports** work client-side (CSV only; no XLSX or JSON). Re-download regenerates with current data.
13. **API tokens**: demo token values, no scopes, no re-auth, `lastUsedAt` never updated, docs link "Coming soon".
14. **Trash purge** runs on client load in the prototype; the 30-day rule is the requirement.
15. **Members and guests can see General** (company email and address) and Work schedule read-only. Guests see a trimmed team list. Confirm that this is intended.
16. **Global statuses** save immediately from the Tasks page, unlike everything else there, which uses the save bar.
17. Settings drafts are per browser tab (sessionStorage), not synced across devices.
18. Legacy VM fields that need no UI port: `sg.depts` (profile dept picker), `hideWk`, `subs`, `done`, `brModes`, `tf.bs`/`tf.be`, `saveNote`/`saveBg`/`saveCur`, and the Base `setBase`-based save/discard.

---

## Uncertainties and external dependencies

### External dependencies the rebuild must provide
1. **Google sign-in (OAuth):** the prototype's "Continue with Google" is a mock that always signs in as Omar (`LoginPage.jsx:58`).
   - The rebuild needs real Google sign-in.
   - It must apply the same landing rules (`homeFor`) and never create a session for an email that isn't on any workspace's team list and isn't an approved creator.
   - The profile photo comes from Google only (no upload).
2. **Approved creators list:** `APPROVED_CREATORS` is hard-coded (`workspaces.js:22`). It needs a config or DB-backed allow-list and an admin process.
3. **Workspaces registry and membership:** currently localStorage (`tasky-demo-workspaces-v1`, `teamOf`).
   - Needs workspaces/members tables.
   - Slug uniqueness and reserved names (the reserved list is in `routes.js`).
   - Case-insensitive email matching.
4. **HRMS days off:** `model.props.daysOff` comes from sample data (`src/demo/hrms.js`). It is only used for sprint capacity and availability.
   - Needs the real HRMS (open decision 21).
   - Format: `{ [uid]: ["YYYY-MM-DD"] }`. The mapping of HRMS employee to Tasky uid is undefined.
   - Public holidays aren't modelled at all.
5. **Email delivery:** invites (Settings → Team) send no email. "Copy sign-in link" copies only the app origin.
   - Notifications are delivered in-app on the next open (`pendingNotes`); there is no email or push.
   - "Due date reminders" would need a scheduler (B3 §16).
6. **File storage:** the company logo is stored as a data URL in settings (no size limit or error). Task attachments are demo-only (outside this scope).
7. **Integrations:**
   - ClickUp and spreadsheet **imports** stop at an "available in the full version" message (no OAuth, parsing or column mapping).
   - **Exports** are a client-side CSV.
   - **Tasky API tokens** are demo values with no scopes, `lastUsedAt` is never updated, and the docs link says "Coming soon".
   - `docs/api/sprints.md` is only a proposal (B3 §13–14, B1.5.12).
8. **Background jobs:**
   - Trash 30-day purge runs on client load.
   - Repeating-task catch-up runs in the visible tab every 60 s (`TaskyDemo.jsx:371-382`).
   - The rebuild runs both without a browser open.
9. **Multi-tab and multi-user sync:** the prototype only merges changes from other tabs of the same browser (`storage` events, `TaskyDemo.jsx:385-405`). The rebuild updates live for everyone and makes notes and descriptions collaborative (Part D). Conflict messages the prototype already has ("This entry changed elsewhere…", "Someone changed this field…") stay for fields that are not collaborative.

### Demo-only (not part of the rebuild)
- `TaskyDemo.jsx`, `LoginPage`'s mock sign-in, `src/demo/*` (DemoStore, demoSession, workspaces, mockData, sampleTime, hrms).
- `AccountSwitcher` (switch to one person per role).
- `DemoControls` ("Open workspace", "New agency owner", "Login screen", "Reset sample data").
- The `.demo-*` CSS.
- Not demo-only: the URL behaviour implemented in TaskyDemo (B1.2) is a requirement.
- Storage-full notices are specific to localStorage. The save-failure card (Retry / Discard changes) is open decision 25.

### Ambiguous, unfinished or inconsistent behaviour (decide before building)

#### Auth and workspaces
1. The WorkspaceSwitcher receives `canManage`/`openSettings` but has no Settings shortcut. It is unclear whether the shortcut was intentionally removed.
2. `AuthScreen` supports `configured: false` and `error` states that are never used.
3. The no-access page should show the signed-in email (code comment).
4. No ownership transfer and no workspace deletion exist anywhere.
5. The slug regex allows `--` inside a slug, but the input cleaner collapses it. Pick one rule.

#### Timer and time entries
6. Sub-minute timers: `timerWorkMinutes` never returns 0 (`max(1, …)`), so the "under a minute: drop the timer" branch at TM:1772-1775 is dead. A stopped 10-second timer logs 1 minute.
7. There is no explicit Pause button: a timer is paused only by closing the auto-opened Log time without saving. Stop normally auto-saves with no confirmation.
8. Deleting time entries (Log time list) has no confirmation. Owners and managers can delete anyone's entry; members and guests only their own.
9. Editing an entry recomputes `mins` only when the duration or date changed. Schedule changes don't re-price old entries (intended, but document it).
10. The timer's start time is rounded down to 15 minutes, and only when the timer started today; otherwise "now" rounded down.

#### Estimates and manager time
11. Two estimate bases are in play:
    - `estimate` labels and Workload include the break share;
    - sprint load (`workEstimate`) uses working minutes without the break share;
    - but `pmEstimate` is used as typed (no break factor) everywhere.
    - Decide which minutes each number is (open decision 12).
12. Team Workload ignores `pmEstimate` while personal Workload counts it (B2 §7).

#### Sprints
13. Sprint names are "Sprint {n+1}" by list length, so they can repeat after a deletion.
14. The goal is stored and kept but has no input in the dialog.
15. The Department filter on the Sprints page is implemented but hidden.
16. Several computed summaries (`estLabel`, `leftLabel`, `loggedLabel`, `overCount`) aren't rendered on the page; the proposed API exposes similar values.
17. Sprint overview is owner-only (not managers), while managers can manage sprints. Confirm this.
18. Outcome steps count "In Review" as done.
19. "Out of sprint" is limited to the active sprint. Out-of-sprint work isn't planned against capacity (estimate only).
20. A guest with an unreadable part-time hours value counts as a member with 0 capacity (`ownDayMinutes` returns 0, not null).
21. Days off reduce sprint capacity only. Timesheet and Workload capacity ignore HRMS leave.
22. A completed sprint shows "—" for stats that older data didn't record (`doneStats` fields missing).

#### People and settings
23. Managers can promote others to Manager and can demote or remove themselves (no guard). Owner-only rules exist only for taking managers off shared places and for the General and Billable settings.
24. `InviteMemberDialog` and `TeamMemberMenu` are unreachable legacy components. The live invite form and member menu are in Settings → Team.
25. Default-team membership differs between Settings (owner plus all `set.members`, including invited people) and the Team page (active directory only).
26. Members and guests can view General (company email and address) and Work schedule read-only. Guests see a trimmed team list without emails. Confirm.
27. The "Likes on my comments" notification toggle has no effect. The "Due date reminders" description promises reminders that don't exist. A `digest` preference exists with no UI.
28. Departments and teams accept duplicate names. The task department remap on save is heuristic.
29. Global statuses save immediately, while the rest of Settings → Tasks uses the save bar.
30. Settings drafts are per browser tab (sessionStorage).

#### Timesheet, Workload and Team
31. Unassigned tasks and logs without `who` are attributed to the **viewer** in Timesheet, Workload, Team tabs and Time report.
32. Timesheet "Add task" items are unsorted.
33. Timesheet cell saves have no explicit `canMoveTask` check in the UI path; the model guard reverts disallowed changes.
34. The Workload InfoTip says estimates sit on the due date, but they are spread by planned days.
35. Day-off capacity bars render differently in personal views and in the Team grid.
36. "Logged vs Estimate" totals stop at the last visible column, unlike the other tabs.
37. The Time report has no export.

---

## Part C — App shell, UI primitives and interactions

These are cross-cutting UI behaviours every screen depends on. The stylesheet and design values are ported; the behaviour below is rebuilt. Items about how the prototype is wired (client-only rendering, MutationObserver, model flags) describe the reference, not a design to copy.

### 3. Layout and shell

#### 3.1 Mount tree
```
app/layout.jsx            <html><body><div id="root">          (layout.jsx:16-22; #root is observed by useModalFocus and AppRoot)
└ app/[workspace]/layout.jsx  → WorkspaceClient (dynamic, ssr:false, LoadingScreen fallback) (WorkspaceClient.jsx:8-11)
  └ TaskyDemo (key=workspace)   useModalFocus(), installRichTextBehavior, beforeunload guard (TaskyDemo.jsx:533-550)
     ├ <Tooltip/>  <ImageLightbox/>                               (TaskyDemo.jsx:554-555; global, portal to body)
     ├ <ErrorBoundary> → <AppRoot>                                (TaskyDemo.jsx:556-584)
     │   ├ AppShell (or LoadingScreen when !loaded)               (AppRoot.jsx:525-539)
     │   ├ SearchDialog, TrashDeleteDialog, ShortcutsDialog, PopoverClamp
     │   ├ SyncNotice, UnsavedChangesDialog
     └ <DemoControls/>   (demo only)
```
- Prototype wiring (not a requirement): the whole app is client-only (`ssr:false`, WorkspaceClient.jsx:8).
- Prototype wiring: `reactStrictMode: false` so its global effects run once (next.config.mjs:3-5). `devIndicators:false` because the badge covers the account switcher (next.config.mjs:7).
- Requirement: the document title format in B1.1.15. (The prototype forces it back with a MutationObserver on `<head>`, TaskyDemo.jsx:515-525.)

#### 3.2 AppShell (`src/components/AppShell.jsx`)
- The root `div.zt-app-shell` is `100vw × 100vh`, `overflow:hidden`, white, Inter, `#111827`, and carries `data-zt-root="1"` (AppShell.jsx:172-176). Popover maths uses `closest("[data-zt-root]")` (usePopoverPosition.js:9) and also accounts for a scaled root (`g.width / c.offsetWidth`), which is left over from the design export.
- The page body is laid out as Sidebar plus `zt-app-main` (Topbar above `zt-app-content`) (AppShell.jsx:192-227).
- Pages are mounted conditionally on view-model flags (`e.mt.show`, `e.ts.show`…) and lazy-loaded with a "Loading page…" fallback (AppShell.jsx:139-148, 212-225). **Routing is not done with Next pages.** `[[...path]]` is a URL shell and the model decides what to show.
- About 40 menus and dialogs are mounted at the shell level, each gated by a model flag (AppShell.jsx:229-273). Menus are positioned absolutely inside the shell root.
- A click anywhere on the shell calls `e.closeMenus` (AppShell.jsx:175). This is the "click outside" mechanism for most menus.
- Mobile nav: `useIsMobile()` (≤1023px) turns the sidebar into a drawer with a backdrop button. The content gets `inert` and `aria-hidden` while the drawer is open (AppShell.jsx:151-168, 177-188, 209-210). The drawer closes on navigation (`e.navigationKey`, AppShell.jsx:159).

#### 3.3 Sidebar (`src/components/Sidebar.jsx`, 1114 lines)
- An `<aside id="workspace-navigation" aria-label="Workspace navigation">`: bg `#FAFBFC`, right border `#EEF0F3`, padding `12px 12px 10px`, gap 24px (Sidebar.jsx:347-372).
- Width is 240px, or 64px collapsed (globals.css:470-475). When collapsed, labels become visually hidden but stay readable by screen readers (globals.css:476-488), and tooltips name the items (Sidebar.jsx:310-321).
- On mobile it is a drawer `min(88vw,24rem)`, 100dvh, sliding with `transform .16s` (reduced motion: none) (globals.css:1508-1526, 3071-3075). Clicks that navigate close it, except chevrons, ⋯/+ buttons, drag handles and rename inputs (Sidebar.jsx:353-365).
- Contents: WorkspaceSwitcher, main nav (`<nav aria-label="Main">`, items with `aria-current`, an inbox count badge) (Sidebar.jsx:423-700), spaces, folders and projects with drag-reorder (`SortableList`, Sidebar.jsx:250, 1016), and AccountSwitcher at the bottom.
- Hover-revealed row buttons (`.zt-rowbtn`, `.zt-pjmore`, `.zt-pjdrag`) appear on hover, on `:focus-visible`, or while `aria-expanded="true"`. They are always visible on `(hover:none)` devices (globals.css:46-52, 108-131).

#### 3.4 Topbar (`src/components/Topbar.jsx`)
- `header.zt-header`: 64px tall, bottom border `#EEF0F3`, padding `0 20px`, gap 16px (Topbar.jsx:124).
- Desktop: the search sits left (`flex: 0 1 400px`, min 200px) and actions sit right (globals.css:497-516). It contains a date label (hidden on small laptops or while a timer runs, globals.css:540-552), the HeaderTimer pill (max `clamp(200px,18vw,300px)`, globals.css:518-532), Notes/Settings buttons (`aria-current="page"`, globals.css:187-191), and the profile avatar menu (`role="menu"`, 248px, useMenuKeys; Topbar.jsx:317-446; it opens on click only, globals.css:192-198).
- Search is a `role="combobox"` input (Topbar.jsx:158-183). Results are rendered by SearchDialog as `role="listbox"` with `aria-selected` options and `aria-activedescendant` (SearchDialog.jsx:102-135, AppRoot.jsx:85-91). Matches are highlighted with `<mark>` `#FEF3C7` (SearchDialog.jsx:4-19).
- Header actions also include: phone hamburger "Open navigation" (`aria-controls="workspace-navigation"`, Topbar.jsx:129-152); "Create task" button (hidden without `canCreateTask`, `aria-keyshortcuts="C"`, Topbar.jsx:244-252). Profile menu contents: photo/name/title header, then **Settings**, **Keyboard shortcuts** (`aria-keyshortcuts="Shift+?"`, opens ShortcutsDialog), **Log out** (Topbar.jsx:366-463).
- Phone (≤767px): search collapses to an icon. Tapping it expands it across the row and adds a Cancel button (globals.css:2299-2350).

#### 3.5 Other shell components
| Component | File | What it does |
|---|---|---|
| WorkspaceSwitcher | `WorkspaceSwitcher.jsx` | Workspace name and logo at the top of the sidebar. It is a dropdown (`menuitemradio`) only when there is more than one workspace (WorkspaceSwitcher.jsx:20-30, 64). Uses usePopoverPosition. Styles at globals.css:3119-3320. |
| AccountSwitcher | `AccountSwitcher.jsx` | **Demo only**: switch user. `aria-haspopup="menu"` (AccountSwitcher.jsx:81-83, 133). Uses `.demo-account-*` classes (globals.css:3407-3440). |
| SearchDialog | `SearchDialog.jsx` | Results popover under the header search (see 3.4). |
| ShortcutsDialog | `ShortcutsDialog.jsx` | 560px modal, 16px radius, two-column grid that stacks below 640px (`min-[640px]:grid-cols-2`) (ShortcutsDialog.jsx:41, 77). Exports a `Kbd` keycap (ShortcutsDialog.jsx:5-19) that shows Mac symbols (⌘ ⌥ ⇧) via `useModKey` (shortcuts.js:18-24). |
| Tooltip | `Tooltip.jsx` | **Global, attribute-driven**: any element with `data-tip` gets a portal tooltip after 350ms hover, or immediately on `:focus-visible`. `data-tip-wide` (InfoTip) also opens on click or tap. It flips above or below and clamps to 6px from the edges (Tooltip.jsx:17-105). Styles at globals.css:770-822. There are 222 `data-tip=` uses, and tooltips are hidden while dragging (globals.css:69-71). |
| UndoToast | `UndoToast.jsx` | Bottom-left of the content area (`left` computed from `.zt-app-content`, UndoToast.jsx:24-37). Auto-hides after 6000ms (`TOAST_MS`, history.js:13) unless hovered or focused. Ctrl/⌘+Z undoes, Esc dismisses (UndoToast.jsx:45-78). `role="status" aria-live="polite"`. It joins the modal Tab cycle (useModalFocus.js:108-127). |
| SyncNotice | `SyncNotice.jsx` | Bottom-right alert card (440px) for save or load errors. Load failure: "Workspace updates paused" + **Reload workspace**. Save failure: "Changes couldn’t be saved" + **Retry saving**, and **Discard changes** only when there are pending changes (SyncNotice.jsx:28-52). |
| UnsavedChangesDialog | `UnsavedChangesDialog.jsx` | z-150 modal with Discard and Save buttons. Has its own Tab trap and Esc=stay handler (capture phase), and restores focus (UnsavedChangesDialog.jsx:5-41). `data-unsaved-dialog` turns off the global trap (useModalFocus.js:72). The copy depends on `priority>=2` (leaving the page) (UnsavedChangesDialog.jsx:86-88). |
| ErrorBoundary | `ErrorBoundary.jsx` | Full-screen card "This page couldn’t be displayed" / "Reload the app to open your workspace again." (+ "Your unsaved changes are still kept in this tab." when changes are pending) with "Reload app" (ErrorBoundary.jsx:19-77). |
| LoadingScreen | `LoadingScreen.jsx` | Centred breathing logo plus message, `role="status" aria-live="polite"`. |
| ImageLightbox | `ImageLightbox.jsx` | **Global**: a capture-phase click on `.zt-rich img` or `[data-lightbox]` opens a z-160 viewer with Download and Close. Esc closes it, Tab is trapped, focus is restored (ImageLightbox.jsx:13-50). |
| PopoverClamp | `PopoverClamp.jsx` | **Global**: watches every `.zt-popover` with a MutationObserver and nudges it back on screen, flipping above its anchor (remembered from the last pointerdown or keydown) when needed (PopoverClamp.jsx:13-104). Exists because many menus get fixed coordinates from the model (e.g. `top: n.menu.top + "px"`, TaskyModelBase.js:4433). |
| DemoControls | `DemoControls.jsx` | **Demo only**, floating bottom-right (globals.css:3328-3406). |

---

### 4. Component primitive catalogue

"Used by" comes from import greps.

| Primitive | File | Purpose | Used by |
|---|---|---|---|
| `SortableList` (+ `attachSortable`, `moveItem`) | `components/shared/Sortable.jsx`, `lib/sortable.js` | Vertical drag-reorder with pointer events: 4px threshold, cloned overlay `.zt-sort-overlay`, 80ms transform animation, autoscroll near edges, Esc cancels, and ↑/↓ on a focused `[data-sort-handle]` moves the item (sortable.js; handlers registered at :269-276) | Dashboard (priority list), Sidebar (spaces/projects), SettingsView, StatusEditorDialog; `moveItem` also in TaskyModelBase.js:9 |
| `SelectMenu` | `shared/SelectMenu.jsx` | Custom `<select>` replacement (listbox): ↑↓ Home End Esc Tab (SelectMenu.jsx:30-56). **Imports `Check`, `menuOpt`, `popover` from `views/SprintsView`** (SelectMenu.jsx:2), a layering inversion | SprintRulesSection, TaskPlanningFields |
| `RichTextEditor` | `shared/RichTextEditor.jsx` (288) | contentEditable `[data-rte]` editor with @mentions (portal list, `useId` for ARIA), sanitised on input | CreateTaskDialog, InboxView, NoteEditorDialog, NotesView, TaskDetailView |
| `RichText` | `shared/RichText.jsx` | Read-only `.zt-rich` renderer | InboxView, NotesView, SharedNoteDialog, TaskDetailView |
| `installRichTextBehavior` / `openRichTextToolbar` | `lib/richTextBehavior.js` (3577 lines, one closure) | **Global** editor behaviour for every `[data-rte]`: paragraph normalisation, formatting toolbar `.zt-fbar`, slash menu `.zt-slash`, link card `.zt-lcard`, checklists `.zt-check`, paste and drop of images, markdown. Uses `document.execCommand` (9 calls) and builds DOM imperatively (25 `createElement`s, 26 inline style writes) | Installed in TaskyDemo.jsx:534; toolbar opener called from TaskyModelBase.js:8 |
| `sanitizeRichHtml` etc. | `lib/richText.js` | sanitize-html allow-list: p, h1-h4, lists, blockquote, pre, code, hr, b/i/u/s, a, br, span, img; attributes `data-align`, `data-indent`, `data-done`, `data-mention-uid` (richText.js:25-60). `safeUrl`, `safeImageSrc` (data: png/jpeg/gif/webp or https) (richText.js:3-23) | Editors, model, search, drafts |
| `CalendarGrid`, `TimeList` | `shared/DateTimePickers.jsx` | Monday-first month grid; times every 15 minutes in the user's format (DateTimePickers.jsx:6-8) | DatePickerPopover, LogTimeDialog, SprintsView, TimeEntryEditor |
| `DatePickerPopover` | `views/DatePickerPopover.jsx` (734) | Due/start date popover with repeat rules and "End on" calendar; computes flip-up room itself (DatePickerPopover.jsx:24-40) | AppShell (global `e.dp`) |
| `EstimateEditor`, `DurationSuggest` | `shared/EstimateEditor.jsx`, `shared/DurationSuggest.jsx` | Duration input with suggestions; per-person estimate rows | CreateTaskDialog, TaskDetailView, LogTimeDialog, TimeEntryEditor |
| `InfoTip` | `shared/InfoTip.jsx` | "i" icon with `data-tip-wide` | 15 files |
| `ViewSwitch` | `shared/ViewSwitch.jsx` | List/Board/… segmented switch | MyTasksView, NotesView |
| `Segmented` | `shared/TimeReport.jsx` | Segmented control | TeamView |
| `SettingsDialog`, `ConfirmDialog`, `primaryClass`, `CANCEL_CLASS` | `shared/SettingsDialog.jsx` | Settings modal shell and confirm dialog; button class strings | ApiTokensSection, ImportsSection |
| `ProjectSearch` (hook + field + list) | `shared/ProjectSearch.jsx` | Project picker | 6 menus |
| `TaskAttachments`, `CommentFiles`, `ComposerAttachButton`… | `shared/TaskAttachments.jsx`, `shared/CommentAttachments.jsx` | Attachment chips and thumbnails (`data-lightbox`) | TaskDetailView, InboxView, CreateTaskDialog |
| `HeaderTimer`, `TaskTimerControls`, `TimerSwitchDialog` | `shared/TimerControls.jsx` | Running timer UI | Topbar, AppShell, TaskDetailView |
| `BillableSwitch` | `shared/BillableSwitch.jsx` | Switch (`role="switch"`) | LogTimeDialog, TimeEntryEditor |
| `NoteButtons` | `shared/NoteButtons.jsx` | Note card buttons | NotesView, NoteEditorDialog |
| `Kbd` | `ShortcutsDialog.jsx:5-19` | Keycap | ShortcutsDialog |
| Section components (Settings) | `shared/{ApiTokens,Imports,SidebarItems,SprintRules,Trash,Workspaces}Section.jsx`, `CreateWorkspaceDialog.jsx` | Settings pages | SettingsView |

**Hooks** (`src/hooks`)
| Hook | Purpose | Used by |
|---|---|---|
| `usePopoverPosition(anchor, key, placement)` | Places a popover with `computePopoverPosition` (lib/position.js:1-24; placements `auto`, `above`, `side`, `auto-end`; 4px gap, 8px margin). Hidden (`visibility:hidden`) until placed. Caps max-height and max-width to the viewport minus 16px (usePopoverPosition.js:25-28, 53-60) | 12 menus and popovers (AccountSwitcher, WorkspaceSwitcher, EstimateEditor, DatePickerPopover, FilterPopover, LogTimeDialog, SpaceMenu, SubtaskMenu…) |
| `useMenuKeys(ref, {close, trigger, items, grid})` | Focuses into the menu on open (search field, then checked item, then first item), ↑↓ (←→ with `grid`), Home/End, Enter/Space click, Esc/Tab close, focus returns to the trigger (useMenuKeys.js:3-120) | 18 menus |
| `useModalFocus()` | **Global** focus manager. Finds the top `[aria-modal="true"]`, focuses its first input (or the container if `data-initial-focus="container"`), traps Tab, includes popups on top and the undo toast in the cycle, and restores focus on close (useModalFocus.js:5-160) | Called once in TaskyDemo.jsx:533 |
| `useCalendarKeys` | Roving-tabindex calendar: arrows, PgUp/PgDn, Home/End (useCalendarKeys.js:3-98) | DateTimePickers, DatePickerPopover, FilterPanel |
| `useIsMobile` | `matchMedia("(max-width: 1023px)")` (useIsMobile.js:5-8) | AppShell only |
| `useCompactDates` | Measures whether task-detail date chips overflow and toggles `data-compact-dates` (useCompactDates.js) | TaskDetailView |
| `useScrollToToday` | Scrolls week tables to today's column (`[data-today]`) on phones and small laptops (useScrollToToday.js:10-30) | TeamView, TimesheetView, WorkloadView |

`activateOnKey` (keyboard.js:156-163) gives Enter/Space activation to `role="button"` divs (TimeReport, SettingsView, TeamView).

---

### 5. Interaction patterns

| Pattern | Implementation and evidence |
|---|---|
| **Drag and drop: reorder** | Custom pointer-events sortable (lib/sortable.js), used for the Dashboard priority list (Dashboard.jsx:63-243), sidebar spaces and projects (Sidebar.jsx:250, 1016), Settings lists (SettingsView.jsx:925) and status editing (StatusEditorDialog). Handles carry `data-sort-handle`, `aria-keyshortcuts="ArrowUp ArrowDown"` and `aria-label="Drag to reorder …"` (Sidebar.jsx:45-47). `body.zt-sorting` forces the grabbing cursor and `user-select:none` (globals.css:63-71). |
| **Drag and drop: between containers** | Native HTML5 DnD (`draggable`, `dataTransfer`): My Tasks board columns (MyTasksView.jsx:228-240, 595-677) and dragging tasks *into* the Dashboard priority list (Dashboard.jsx:69-71, 97, 404-405; drop styling from the model, `zoneBg`/`dropLine`, TaskyModelBase.js:967, 12888). File drop: ImportsSection.jsx:299-302 and the rich-text image drop (richTextBehavior.js:2432-2457). **Native DnD does not work on touch**, so board drag is desktop-only (inference). |
| **Undo** | Deletions set `state.toast`; UndoToast offers Undo for 6s; Ctrl/⌘+Z works while it shows (history.js:5-13, UndoToast.jsx). Trashed items are restored from Trash; comments, time entries, links and attachments are restored from the toast payload (history.js:6-11). There is **no general undo stack**. |
| **Unsaved-changes guard** | `model.requestLeave(fn, priority)` (TaskyModel.js:197) leads to `UnsavedChangesDialog` (Save, Discard or stay). Used for closing editors (TaskyModel.js:2154, 2639) and logout (AppRoot.jsx:63-68). Browser-level: `beforeunload` when drafts, comment drafts or a failed save exist (TaskyDemo.jsx:535-550). The Settings page uses a sliding save bar, `.zt-savebar-card`, with the `zt-savebar-in` animation (SettingsView.jsx:41, globals.css:3530-3545). |
| **Toasts and notices** | Only UndoToast (bottom-left) and SyncNotice (bottom-right). UndoToast doubles as a plain message toast without the Undo button when `canUndo` is false (UndoToast.jsx:96-105), e.g. the Imports "available in the full version" messages (integrations.js:212, 292-295). |
| **Focus management** | Global `useModalFocus` trap. Per-menu `useMenuKeys`. Self-trapping UnsavedChangesDialog and ImageLightbox. After a task closes, focus returns to its row (AppRoot.jsx:501-522). A comment deep link (`#comment-…`) scrolls to the comment and flashes it with `zt-comment-flash` (AppRoot.jsx:157-189, globals.css:322-332). |
| **Click outside** | Shell `onClick={e.closeMenus}` (AppShell.jsx:175), plus a pointerdown outside `[data-global-search]` that closes search (AppRoot.jsx:292-298). SelectMenu uses its own mousedown listener (SelectMenu.jsx:21-23). |
| **Escape priority chain** | Shortcuts dialog, then menu, then search, then reset/trash-delete confirm, then status editor, then space dialog, then project share, then create task, then note editor, then project note editor, then task detail (blurs the field first so it saves), then inbox conversation back (AppRoot.jsx:228-289). The undo toast closes when nothing else is open, or when focus is inside it (UndoToast.jsx:64-74). |
| **Hover-reveal controls** | `.zt-rowbtn`, `.zt-pjmore`, `.zt-pjdrag`, `.zt-creply`, `.zt-actions`: opacity 0, revealed on hover or focus, always shown on `(hover:none)` (globals.css:46-52, 108-131, 306-321, 333-336). |
| **Empty states** | Hand-written per view, e.g. "Your Priority List is empty / Drag tasks here from My Tasks." (Dashboard.jsx:73-84). Others: "No projects yet", "Nothing found", "No tasks found", "Nothing has been shared with you yet" (grep). There is no shared EmptyState component. |
| **Loading states** | LoadingScreen (initial load), the lazy-page fallback "Loading page…" (AppShell.jsx:139-148), and `null` for lazy dialogs. There are **no skeletons and no per-request spinners**, because the data is local and synchronous. See open decision 24. |
| **Error states** | ErrorBoundary card and SyncNotice (storage full / load failed). `aria-invalid` field validation (9 uses; red focus border globals.css:278-280). |

---

### 6. Keyboard shortcuts (complete)

#### 6.1 Global (document listeners in AppRoot.jsx unless noted)
Rules: single-key shortcuts never fire while typing (input/textarea/select/contentEditable/`[data-rte]`, shortcuts.js:30-47), inside toolbar/menu/menubar/listbox (shortcuts.js:53-59), with Ctrl/Alt/⌘ held, during IME composition, or while the unsaved dialog is open (AppRoot.jsx:398-413). When a menu or dialog other than the task panel is open, only `?` works (AppRoot.jsx:425-430).

| Keys | Action | Context / condition | Source |
|---|---|---|---|
| `/` | Focus header search | No covering modal; works in task panel too. Shift is allowed for non-US layouts | AppRoot.jsx:426-427, 448-451, 473-475 |
| `Ctrl/⌘ + K` | Focus header search | Not inside `[data-rte]` or `.zt-fbar` (there it means Link); not under a covering modal | AppRoot.jsx:210-226 |
| `C` | Create task | Only if `canCreateTask` | AppRoot.jsx:476-479 |
| `N` | New note (Notes composer, or the project's Notes tab composer) | | AppRoot.jsx:365-397, 480-482 |
| `?` | Toggle Keyboard shortcuts dialog | Always, except while typing | AppRoot.jsx:414-424 |
| `Ctrl/⌘ + Z` | Undo last deletion | Only while UndoToast shows, not in text fields | UndoToast.jsx:50-62 |
| `Esc` | Close the topmost thing (chain in §5) | Not during IME | AppRoot.jsx:228-289 |
| `G` then `D` | Go to Dashboard | Second key within 1000ms | AppRoot.jsx:455-472 |
| `G` then `I` | Go to Inbox | | same |
| `G` then `M` | Go to My Tasks | | same |
| `G` then `R` | Go to Managed by Me | | same |
| `G` then `T` | Go to Timesheet | | same |
| `G` then `W` | Go to Workload | | same |
| `J` / `↓` | Next task row / board card / `[data-nav-row]` | Arrows only when nothing or a row is focused | AppRoot.jsx:346-364, 483-496 |
| `K` / `↑` | Previous row | same | same |
| `Enter` | Open focused task | Row is `role="button"` (native activation) | shortcuts.js:102; keyboard.js |
| `E` | Focus task title | Task panel open | AppRoot.jsx:435-441 |
| `M` | Write a comment (opens the Activity panel if hidden) | Task panel open | AppRoot.jsx:442-447 |
| `Esc` | Close task (blurs the edited field first so it saves) | Task panel | AppRoot.jsx:266-279 |

Note: `Notes` and `Sprints` have no `G` shortcut.

#### 6.2 Header search (input keydown, AppRoot.jsx:120-144)
`↓`/`↑` move the selection (wrapping), `Enter` opens the result, `Esc` closes and blurs.

#### 6.3 Menus, lists, calendars, sortables
| Widget | Keys | Source |
|---|---|---|
| Popup menus (useMenuKeys) | `↑↓` (`←→` in grid menus), `Home`/`End`, `Enter`/`Space` pick, `Esc`/`Tab` close and return focus | useMenuKeys.js:76-120 |
| SelectMenu | `↑↓` open when closed; `↑↓ Home End` move; `Esc` closes only this menu (stopImmediatePropagation); `Tab` closes | SelectMenu.jsx:30-56 |
| Calendars | `←→` day, `↑↓` week, `PgUp/PgDn` month, `Home/End` week start/end, `Enter/Space` pick | useCalendarKeys.js:62-71; shortcuts.js:113-122 |
| Sortable handle | `↑↓` move item; `Esc` cancels a pointer drag | lib/sortable.js (lines ≈248, ≈257-268 in file) |
| Modals | `Tab`/`Shift+Tab` trapped | useModalFocus.js:67-147 |
| Lightbox / Unsaved dialog / Shortcuts dialog | `Esc` closes | ImageLightbox.jsx:32-35; UnsavedChangesDialog.jsx:12-16; ShortcutsDialog.jsx:43-49 |
| `role="button"` divs | `Enter`/`Space` | keyboard.js:156-163 |

#### 6.4 Rich-text editor (listed in shortcuts.js:126-145; handled in richTextBehavior.js:1960-2090, checked line by line in this revision; details in A §3.9)
`Mod+B` bold · `Mod+I` italic · `Mod+U` underline · `Mod+K` link · `Mod+Alt+0` text · `Mod+Alt+1…4` heading 1-4 · `Mod+Alt+C` code block · `Mod+Shift+.` quote · `Mod+Shift+7` numbered list · `Mod+Shift+8` bulleted list · `Mod+Shift+9` checklist · `Mod+Shift+L/E/R` align left/centre/right · `Tab` / `Shift+Tab` indent/outdent list · `/` slash menu ("Turn into or insert"). `Mod` is ⌘ on Mac and Ctrl elsewhere, detected via `navigator.userAgentData.platform`/`platform`/`userAgent` (shortcuts.js:7-13).

---

### 7. Responsive and accessibility

#### 7.1 Breakpoints (none named; raw media queries)
| Width | Meaning | Evidence |
|---|---|---|
| ≤380px | Very small phones | globals.css:2592 |
| ≤767px | **Phone** layout (header search icon, task detail full-screen with Details/Activity tabs, dialogs become sheets, tables scroll) | globals.css:2289-2620, 2612-2960, 3030, 3573 |
| 768-1023px | Tablet (drawer sidebar, desktop-ish content) | globals.css:1389, 3023 |
| ≤1023px | **Drawer sidebar**, fluid gutters, 100dvh shell. `useIsMobile` switches at the same width | globals.css:1465-1560; useIsMobile.js:5 |
| 1024-1279px | Small laptop (narrower task columns `--mt-cols`, header date hidden) | globals.css:542, 648, 1442, 1460-1464 |
| ≤1439px / ≤1799px | Header timer compacts; task fields go to one column when the panel is narrow | globals.css:535, 548-562 |
| Tailwind `sm/md/lg/xl` | Used sparingly (17/3/5/1 uses), plus `min-[640px]` | grep |
| `(hover:none)`, `(pointer:coarse)` | Reveal hover controls; 44px tap targets | globals.css:125, 314, 2603, 3055, 3566 |
| `prefers-reduced-motion` | Drawer, logo and save bar animations off | globals.css:3071, 3090, 3540 |

Mobile CSS relies on `env(safe-area-inset-*)` (16 uses), `dvh` (14 uses), `viewportFit:"cover"` (layout.jsx:12) and `:has()` (9 uses, e.g. `body:has(#workspace-navigation)`, globals.css:2348, 3347-3350).

#### 7.2 Accessibility (counts are grep occurrences in components)
- Strong ARIA coverage: `aria-label` 389, `aria-expanded` 55, `role="dialog"` 35, `aria-modal` 27, `role="menu"` 25, listbox/option 17 each, `aria-checked` 26, `aria-pressed` 28, `aria-selected` 25, `role="alert"` 19, `role="status"` 12, `aria-live` 8, `inert` 7, `role="switch"` 8, `role="tab"` 5, `aria-activedescendant` 4, `aria-keyshortcuts` 7.
- Visible focus: a 2px `#0091FF` outline with 2px offset on buttons, links, checkboxes and radios (globals.css:704-711). Rows get an inset outline and tint (globals.css:265-272). Inputs drop the outline and use a blue border instead (globals.css:712-716, 255-264).
- The collapsed sidebar keeps its labels for screen readers (globals.css:476-488). The drawer content becomes inert (AppShell.jsx:209-210; Sidebar.jsx:352-353).
- Gaps I noticed (not exhaustive): `role="grid"` is not used for week tables or calendars (calendars use roving tabindex on buttons instead); the tooltip is not tied to its trigger with `aria-describedby`, since triggers rely on `aria-label`; native-DnD board moves have no keyboard alternative visible in MyTasksView (not verified whether a status menu covers it).

---

## Part D — Real-time collaboration (new; the prototype has none)

The rebuild makes two things collaborative documents: **notes** (personal notes, including shared ones, and project notes) and **task descriptions**. Several people can edit the same one at once and see each other's typing. Everything else updates live but is not co-edited.

This part lists what the user sees change compared with the prototype. It doesn't say how to build it (see architecture.md). Every UI element here that the prototype doesn't have is marked **new, needs design sign-off**. Everything not mentioned (toolbar, slash menu, shortcuts, paste, images, sanitiser allow-list, layout) stays exactly as A §3.9 and A §3.14–3.16 describe.

### D.1 Which editors are collaborative

| Editor | Prototype ref | Who can edit (unchanged) | Collaborative? |
|---|---|---|---|
| Task description in the task detail | TaskDetailView.jsx:935-952; TM:2621-2626 | people who can edit the task (`canMoveTask`; read-only otherwise) | **yes** |
| Personal note editor (title + body) | NoteEditorDialog.jsx:31-78; TM:2138-2171 | the owner only | **yes** (the owner's tabs and devices; open decision 28 for the title) |
| Shared personal note | SharedNoteDialog.jsx; TaskyDemo.jsx:255-272 | owner edits; everyone else View Only | viewers see the owner's edits live (open decision 31) |
| Project note editor | NoteEditorDialog.jsx with `nb = pjn`; projectNotes.js | anyone who can open the project (projectNotes.js:61-62 for delete) | **yes** |
| Note composer ("Take a note…") | NotesView.jsx:94-200; `sf`, Base:5863-5893 | the author | no, until it is saved as a note (open decision 30) |
| Description in Create task | CreateTaskDialog.jsx:132-138 | the creator | no (the task doesn't exist yet) |
| Block reason, comments, comment edit, task name | TaskDetailView.jsx:921-930, 1688-1776 | unchanged | no (open decision 29) |

### D.2 What the prototype does today: save, dirty and conflict semantics

This is the behaviour collaboration replaces. Read it before deciding open decisions 26–28.

1. **Every keystroke makes a private draft, not a saved value.** The description editor calls `drafts.editText(taskId, "desc", value)` (TM:2624); the note editor calls `editText(noteId, "title"|"body", value, {}, "note")` (TM:2147-2150). The draft is stored as `textDrafts["<taskId>:desc"]` or `textDrafts["note:<id>:<field>"]` with the value, the `base` it started from, the author and `editedAt` (drafts.js:195-237). Typing back to the saved value deletes the draft (drafts.js:214-215).
2. **Saved on blur, or 30 s after the last keystroke.** `onBlur` commits (TaskDetailView.jsx:949 → TM:2626; NoteEditorDialog.jsx:37, 75 → TM:2151-2152). Each keystroke restarts a 30 000 ms timer (drafts.js:233). Timers pending at reload resume with the time left (drafts.js:618-627). Nobody else sees anything until the commit.
3. **Commit refuses on conflict.** If the stored field changed since the draft's `base` and differs from the draft, commit fails with "Someone changed this field while you were editing. Your draft is kept; discard it to use the latest version." (drafts.js:268-271). It also fails with "This note is no longer available to edit." / "This task is no longer available to edit." when the item is gone or the person lost edit rights (drafts.js:258-266). The error shows in a red `role="alert"` line: in the note editor under the title (NoteEditorDialog.jsx:63-67), in the task detail at TaskDetailView.jsx:347-349. The draft stays until the person discards it.
4. **Remote changes don't reach a focused editor.** RichTextEditor applies a new value only when it does not have focus, or when the new value is empty (RichTextEditor.jsx:59-68). The editor also resets to the stored value whenever its `editorKey` changes, e.g. another task opens (:43-58).
5. **"Edited {time}" moves only on commit.** A note commit sets `updated: "Just now"`, `updatedAt: now` and `formatted: true` (drafts.js:283-300); the footer shows it relative ("Edited just now", "Edited 5 minutes ago") with a full-date tooltip (`nu`, Base:5790-5800). Project notes also record `editedBy` (drafts.js:303-309), shown as "Edited by {name}, {date}" on cards.
6. **Closing asks first when a draft is dirty.** Close, the backdrop and Escape on the note editor go through `requestLeave(…, 1)` (TM:2154). The prompt appears only if `drafts.dirty("panel")` is true (TaskyDemo.jsx:277-280). Because clicking Close usually blurs the editor first (and so commits), the prompt mostly appears when a commit failed. Closing a note whose title and body are both empty deletes it (Base:6167-6186; project notes only if the user may delete, projectNotes.js:407-417).
7. **UnsavedChangesDialog** (UnsavedChangesDialog.jsx): title "You have unsaved changes"; text "Save them before you continue, or discard them." (closing something) or "Save them before you leave, or discard them." (leaving the page, `priority >= 2`, :84-89); buttons **Discard** and **Save** ("Please wait…" while busy, :95-111); a close × "Close warning and stay on this page" (:62-82). Escape or a backdrop click = stay (:11-16, :47). Save runs every dirty source up to 5 passes and reports "Complete the required fields before saving, or stay here to finish editing." or the draft's own error (drafts.js:636-660).
8. **Leaving the browser warns** (`beforeunload`) while any draft, unsent comment or failed save exists (TaskyDemo.jsx:539-545).
9. **Copy link and Make a copy commit first.** Both commit the title and body drafts and stop if either commit fails (TM:2155-2170). Copy link on a personal note also turns on `sharedWithWorkspace` and waits for the save (Base:6270-6335).
10. **The shared-note viewer reads the owner's last committed text** (TaskyDemo.jsx:255-272), never the owner's draft.

### D.3 What changes for the user

| # | Change | Prototype today | Rebuild | Parity conflict → decision |
|---|---|---|---|---|
| 1 | **Concurrent editing merges** | Second writer's commit fails with "Someone changed this field…" (D.2 #3) | Both people type at once; both edits survive, character by character | The conflict message disappears for these fields (decision 27) |
| 2 | **Always saved** | Draft, saved on blur or after 30 s (D.2 #1–2) | Each change is saved and sent within moments; there is no draft and no commit step | Notes and descriptions no longer make the UnsavedChangesDialog or `beforeunload` appear; the dialog stays for every other dirty source (A §2.11) (decision 26) |
| 3 | **Remote cursors and presence** | None | Other people's carets and selections show in the text, with their name (no separate "who's here" list, decision 34) | **New, needs design sign-off** (D.4) |
| 4 | **Remote edits appear while you are focused** | Ignored until blur (D.2 #4) | Appear immediately, without moving your caret | — |
| 5 | **"Edited {time}"** | Moves on your commit (D.2 #5) | Moves as anyone edits | Whose edit and how often the label updates (decision 33) |
| 6 | **Undo** | Browser-native undo per editor plus the attribute stack (A §3.9) | Ctrl/⌘+Z undoes only your own changes | Decision 33 |
| 7 | **Copy link / Make a copy** | Commit first, may fail (D.2 #9) | Always use the current text | — |
| 8 | **Deleted or access removed while open** | Draft kept, error on save (D.2 #3) | Editor can't keep editing | Decision 32 |
| 9 | **Shared personal note** | Snapshot of the last commit (D.2 #10) | Owner's edits appear live in the View Only dialog | Decision 31 |
| 10 | **Note list, search, Inbox previews** | Change on commit | Change as people edit (they show the saved text) | — |

### D.4 New UI this needs (all **new, needs design sign-off**)

None of these exist in the prototype. Until signed off, build none of them beyond the minimum named here.
1. **Remote caret and selection**: a coloured caret line with a name label, and a tinted selection, for each other person in the document. Needs colours (the prototype's avatar colours are a candidate), label style, and when labels hide.
2. **Presence list**: not built by default. The named carets in item 1 show who is editing; an avatar list is a possible later addition (decision 34).
3. **Connection state**: what the editor shows while offline or reconnecting, and whether typing is allowed meanwhile. The prototype has only the SyncNotice card for save failures (Part C §3.5).
4. **Removed while editing** (decision 32): the message and whether the editor goes read-only.
5. **Read-only reason**: shared personal notes keep the existing **View Only** badge (SharedNoteDialog.jsx:34-50); no new UI.

### D.5 Live updates outside the documents (no new UI)

In the prototype, other people's changes arrive only when the workspace loads (notifications: `pendingNotes` delivered on open, A §3.10; everything else: the whole state on load) or from another tab of the same browser (`storage` events, TaskyDemo.jsx:385-405). In the rebuild every screen reflects other people's changes live: task fields and lists, comments, likes, Inbox and its unread badge, notes lists and cards, Dashboard, Timesheet, Workload, Team, Sprints, Settings, Trash and the sidebar. This needs no new UI; the existing screens just re-render.

Things to keep while doing it:
- An open draft on a non-collaborative field still wins over incoming changes until it is committed, and still shows the existing conflict messages ("Someone changed this field…" for task name and block reason, drafts.js:268-271; "This entry changed elsewhere…" in the time entry editor, B1.4.6).
- Settings drafts stay private to the tab until Save (B3 §1); a live change to saved settings must not wipe them.
- If a task or note someone has open is deleted, the prototype's existing behaviour for a missing item applies (task detail closes via the URL fallback, B1.2.2; open decision 32 for documents).
- Unread counts, Inbox order and "Today"/relative labels must update without a reload.

### D.6 Uncertainties (collaboration)
1. Open decisions 26–35 in the header.
2. The prototype never shows another person's unsaved text anywhere. With always-saved documents, half-typed text becomes visible to readers, in search and in note previews immediately. Confirm this is acceptable (default: yes; it is how collaborative editors behave).
3. Trash restore of a note or project note brings back the text at the time of deletion (A §1.10). With collaboration, a restore while nobody has it open is the same; confirm nothing else is needed.

---

## Part E — Parity-critical details

A short list of the details a rebuild most easily gets wrong. Each line points at the full item. Verify these with the visual and behavioural parity tests first.

**Reference check for this revision:** about 130 code references across Parts A–C were re-opened and compared with the prototype (rich text, notes and descriptions, permissions, Settings, comments, shell, shortcuts, dates, sprints, workload). 6 were wrong and are fixed: `CommentMenu.jsx:133-157` → `:23-45`, `CommentMenu.jsx:207` → `:120`, and four `shortcuts.js` lines off by one (`:76/:88/:101/:109` → `:77/:89/:102/:110`). Three claims were corrected: the list of `data-rte` values (A §3.9), the inline-image limits (they count data-URL characters, and GIFs become PNG; A §3.8), and "mentions" (comment editors only, not notes or descriptions).

### E.1 Keyboard
- Global single keys: `/` search, `C` create task, `N` new note, `?` shortcuts dialog, `G` then `D/I/M/R/T/W` within 1000 ms, `J`/`K` and `↓`/`↑` rows, `E` title, `M` comment, `Esc` chain. They never fire while typing, in menus/toolbars, with Ctrl/Alt/⌘ held, during IME, or while the unsaved dialog is open (Part C §6.1; AppRoot.jsx:398-500).
- Ctrl/⌘+K means search everywhere except inside a rich-text editor or the formatting bar, where it means Link (AppRoot.jsx:210-226; richTextBehavior.js:2070-2087).
- Comments: Enter sends, Shift+Enter newline, nothing during IME composition (Base:4040-4051). Description and notes: Enter is a new paragraph.
- Rich-text: block shortcuts match `event.code` (layout-independent); Tab indents only in lists or indented lines, otherwise leaves the editor; no shortcut for strikethrough, inline code, divider or image (A §3.9; richTextBehavior.js:1960-2090).
- Mac labels: ⌘ ⌥ ⇧ in the shortcuts dialog (`useModKey`, shortcuts.js:8-24) and in toolbar tooltips (richTextBehavior.js:852-862).
- Escape order: shortcuts dialog → menu → search → confirm dialogs → status editor → space dialog → project share → create task → note editor → project note editor → task detail (blurring the field first so it saves) → inbox conversation (AppRoot.jsx:228-289). The Undo toast takes Escape only when nothing else is open.

### E.2 Dates, times and locale
- Formats come only from the person's preferences (`dateFmt` text/mdy/dmy/ymd, `time24`), in English month and weekday names, regardless of browser locale (lib/dateFormat.js:1-30; B3 §4). Year shown only when not the current year; "at" joins date and time only in `text` format.
- `YYYY-MM-DD` values are calendar days and never shift with time zone (lib/dateFormat.js:22-25).
- Relative times: "Just now" under 1 minute, then "N minutes/hours/days/weeks/months/years ago", tooltip = full date-time (`relativeTime`, permissions.js:698-722). Comments without a timestamp show their stored label.
- **Exception to keep or fix:** the sprint dialog's date button uses the browser locale (`toLocaleDateString(undefined, …)`, SprintsView.jsx:182-191), so it can differ from every other date. Flag it; don't copy it silently.
- Weeks start on Monday in calendars (DateTimePickers.jsx:6-8); times are listed every 15 minutes.

### E.3 Sort orders
- Task lists: due date, then priority; the Sort menu is never shown (A §4.4).
- Notes: `ord` descending (newest created first); editing doesn't reorder; pinned in their own section (A §3.14). The grid deals notes round-robin into 3 columns and re-deals them for 2 or 1 columns so they still read left-to-right (NotesView.jsx:12-45).
- Search: open tasks before done, then titles starting with the query, then source order; caps 5 tasks / 4 projects / 4 notes (A §1.9).
- Activity feed: comments and history merged by time, oldest first; comments without timestamps keep their position (A §3.2).
- Inbox: grouped by day heading, in stored order, newest first (new notifications are prepended, Model:1275; grouping Base:12283-12291). Timesheet "Add task" picker: unsorted, object order (B2 §1.9).

### E.4 Empty states (verbatim)
Notes "Notes you add appear here" / "No notes match your search" (Base:6163); project notes "Notes added here are shared with everyone on this project" (projectNotes.js:400); Inbox "You're all caught up" / "No unread notifications" / "Nothing cleared yet" (A §3.12); Dashboard "Your Priority List is empty" / "Drag tasks here from My Tasks." (Dashboard.jsx:73-84); Workload "No open tasks this week" / "Nothing planned this week" (TMB:7718-7721); search "No results for “{query}”" (A §1.9). There is no shared empty-state component; each is hand-written (Part C §5).

### E.5 Truncation and limits
- Note card body is clipped at 336px height with no ellipsis (NotesView.jsx:269); composer body scrolls after 300px (:148); note editor body min 240px and scrolls.
- Search note snippet: 80 characters, or "…" + 20 before / 60 after the match when it is past character 30 (search.js:9); "Untitled note" for an empty title (search.js:57, 75).
- Reply quote: 90 characters + "…", "Image", file name or "{n} files" (commentReplies.js:4-16). Notification text: 140 characters (A §3.10).
- Mention list: at most 8 people, query up to 60 characters (mentions.js:3-23). Alt text ≤ 200 characters; image width/height ≤ 4 digits (richText.js:96-104).
- Activity: 200 events per task, 5 000 overall (A §2.12). Inbox: newest 200 + all unread (A §3.10).

### E.6 Timings and animation
Tooltip 350 ms hover delay, immediate on keyboard focus (Tooltip.jsx:30). Undo toast 6000 ms, paused on hover/focus (history.js:13). "Link copied" 900 ms (Base:673-697). Settings "Saved" 1600 ms (SettingsView.jsx:34). Text drafts 30 s (drafts.js:233). `G` sequence 1000 ms. Sortable item move 80 ms ease-out, 4 px drag threshold (sortable.js:159). Mobile drawer `transform .16s`, off with reduced motion (globals.css:1508-1526, 3071-3075). Repeat catch-up every 60 s in the visible tab (TaskyDemo.jsx:371-382). Activity panel sticks to the bottom only while you are within 24 px of it (TaskDetailView.jsx:130-157, 1617).

### E.7 Responsive breakpoints
≤380, ≤767 (phone), 768–1023 (tablet), ≤1023 (drawer sidebar; `useIsMobile`), 1024–1279 (small laptop), ≤1439 / ≤1799 (header timer, task fields) (Part C §7.1). Note grid: 3 columns above 1023px, 2 at 768–1023, 1 at ≤767 (NotesView.jsx:12-19). Sidebar 240px, 64px collapsed (globals.css:470-475). `(hover:none)` always shows hover-only buttons; `(pointer:coarse)` gives 44px targets.

### E.8 Focus
- Modals: focus the first input, or the container when `data-initial-focus="container"` (shared note), trap Tab, restore focus on close (`useModalFocus`, Part C §4).
- Rich-text editors with autofocus put the caret at the **end** (RichTextEditor.jsx:49-57).
- Menus focus their search field, else the checked item, else the first item; Esc/Tab return focus to the trigger (`useMenuKeys`).
- Closing a task returns focus to its row (AppRoot.jsx:501-522). Escape in the task detail blurs the field first so it saves.
- Replying focuses the composer with the caret at the end (commentReplies.js:38-51).
- Visible focus: 2px `#0091FF` outline, 2px offset; inputs use a blue border instead (globals.css:704-716).

### E.9 URL formats
- Page URLs: B1.2.1 table (`/{ws}/my-tasks`, `/{ws}/tasks/{id}`, `/{ws}/projects/{id}/notes/{noteId}`, `/{ws}/settings/{tab}` …). IDs, never names. Lower-case slugs; unknown paths fall back to `/{ws}` (dashboard) with `replaceState` (B1.2.2).
- Copied links: shared personal note `/{ws}/notes/{id}?owner={uid}` (Base:6270-6335); project note `/{ws}/projects/{pid}/notes/{id}` (projectNotes.js:489-525); comment = current URL without query + `#comment-{task|thread}-{key}-{index}` (links.js:1-23, index-based: open decision 15).
- Every navigation pushes a history entry; the first sync replaces it and keeps a `#comment-…` hash (TaskyDemo.jsx:201-215).
