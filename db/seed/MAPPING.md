# Seed mapping: prototype state ↔ Postgres

`pnpm db:seed fixtures/seed.json` maps the parity seed (the prototype's saved
`{ version, state }` blob, written by `scripts/export-seed.ts`) into the
tables of `db/schema.ts`. `db/seed/mapping.ts` holds both directions:
`seedToRows` and `rowsToState`. The round-trip test
(`tests/db/seed-roundtrip.test.ts`, and the in-memory version in
`tests/unit/seed-mapping.test.ts`) goes seed → Postgres → JSON and compares
the result with `seed.json` field by field.

**Lossless** means every field in the seed is either reproduced exactly, or
listed under [Intentional transforms](#intentional-transforms) with a check
that proves the claim on the data. Any other difference fails the test.

The importer is strict. An unknown key on any entity throws, so a change to
the prototype's data shape can't be dropped silently.

## IDs

Every prototype ID is kept as it is: tasks, projects, spaces, folders, notes,
comments, sprints, time entries, activity, notifications, trash entries and
imports. User IDs are the prototype's `uid`s (`demo-omar` …). Some seed IDs
don't follow R3's `^[a-z0-9]{10}$` (`demo-trash-1`, `log-omar-1`,
`comment-amina-1`), so the database doesn't enforce the format. Route
handlers validate IDs from clients (`lib/ids.ts`).

The prototype has no workspace ID. The seed workspace gets `noorstudio`
(`SEED_WORKSPACE_ID`, a valid 10-char ID).

## Name → ID conversions (R4; architecture §4.1)

| Prototype field (by name) | Stored as | Exported back as |
|---|---|---|
| `tasks.*.project` (project name) | `tasks.project_id` (the seed's `projectId`; the importer checks the name matches) | the project's current name |
| `pnotes.*.project` (project name, or `""`) | `notes.project_id` | the project's name, or `""` |
| `favPlaces: ["pj:<name>"]` | `favorites` rows, `target_type = project`, `target_id` = project ID | `pj:<name>` |
| `trash.*.deletedBy` (display name) | `trash.deleted_by` = user ID | the user's name |
| Rename fan-out (TM:866-872) | not built: one row per project | n/a |

## Where each part of the state goes

| Prototype state | Table / column |
|---|---|
| `directory[]` | `user` (id, name, email, image = photo) + `memberships` (role, status, title, dept). `email_verified = true` |
| `set.members[]` | `memberships`: the team list is everyone but the owner (checked) |
| `profiles[uid]` | `memberships.profile` |
| `set` personal keys (`name`, `title`, `dept`, `notif`, `dateFmt`, `time24`, `navHidden`, `avatar`, `googlePhoto`) of `currentUid` | `memberships.profile.settings` of that person |
| rest of `set` | `workspaces.settings` |
| `ownerId` | `workspaces.owner_id` |
| `spaces[]`, `folders[]`, `projects[]` | `spaces`, `folders`, `projects` (`position` = array index) |
| `memberIds`, `removedIds`, `shareIds`, `shareRemovedIds` | `place_access` (`grant` / `revoke`, `position` = list index) |
| `tasks{}` | `tasks`. `estimate`, `estimateDays`, `estimateWork`, `estimateWorkDays` → `estimate` jsonb. `desc` → `desc_html` (+ `desc_text` derived). `blockNote` → `block_note_html`. `""` ↔ `null` for dates and person IDs |
| `tasks.*.logs[]` | `time_entries` (`seq` keeps the array order) |
| `taskMetadata{}` | `tasks.created_by`, `tasks.created_at` |
| `taskComments{}` | `comments` (`text` → `html`, plain text derived into `text`) |
| `taskActivity{}` | `activity` |
| `sprints.workspace[]` | `sprints` (`seq` keeps order) |
| `projNotes{}` | `notes`, `kind = project` (`by` → `owner_id`, `editedBy` → `updated_by`) |
| `trash[]` | `trash` (`deleted_batch` = the entry ID). Its `items` are `tasks` rows with `deleted_at`, `deleted_batch` and `trash_id`. `creatorId` = the root task's `created_by` |
| `imports[]` | `imports`. Fields other than the core columns (an export's `parts`, `places`, `projects`) → `meta`, kept verbatim as history |
| `apiTokens{}` | `api_tokens` (empty in the seed; the importer refuses tokens, since only hashes are stored) |
| `accountStates[uid]` (per-account state, `PER_ACCOUNT_KEYS`) | see below |
| `pendingNotes{}` | `notifications` with `pending = true` |

Per-account state, for each person:

| Key | Table / column |
|---|---|
| `order` | `memberships.priority_order` |
| `favs{}` | `favorites` (`target_type = task`), `position` keeps order |
| `favPlaces[]` | `favorites` (`target_type = project`), after the task favourites |
| `followed{}` | `task_followers` |
| `likes{}` | `comment_likes` |
| `pnotes[]` | `notes`, `kind = personal` (`ord` → `position`, `updatedAt` → `updated_at`) |
| `notes[]` (inbox) | `notifications` (one row per recipient; key `(recipient_id, id)`). `pre`, `hl`, `hlDate`, `post`, `to` → `parts` |
| `nState{}` | `notifications.read_at` (set to the seed's frozen time) for the inbox's own notifications. Read flags for IDs not in that inbox stay in `memberships.prefs.nState` |
| `timer` | `memberships.timer` |
| everything else (filters, views, open groups …) | `memberships.prefs`, verbatim |

The top-level per-account keys are the `currentUid`'s account state.
`rowsToState(rows, uid)` rebuilds them for any persona.

## Intentional transforms

Each row is a rule in `db/seed/transforms.ts`. The check runs on the data.

| Path | What happens | Check |
|---|---|---|
| `collapsed`, `wsSecOpen`, `detailFull`, `tab`, `view`, `timeOpen`, `nextId`, `priorityReferenceV2`, `referenceV2` | Dropped: tab UI state saved in the shared blob. In v2 it's per viewer, on the client | the seed value equals `DEFAULT_UI_STATE` |
| `closed` | Dropped: sidebar collapse state, per viewer in v2 | every entry is `false`, the same as the default `{}` |
| `demoNotifications` | Dropped: the sample source list for first sign-ins | each entry is in a recipient's inbox, equal apart from labels |
| `tasks.*.logs.*.made` | Dropped: a sample-data label nothing reads (4 entries) | absent after export |
| `taskComments.*.*.time` | Dropped: display label; v2 renders from `created_at` | absent after export |
| `notes.*.day` / `.time` (and in `accountStates`, `pendingNotes`) | Dropped: inbox display labels; the prototype recomputes `day` on load | absent after export |
| `pnotes.*.updated` / `.updatedLong` (and in `accountStates`) | Dropped: display labels; v2 renders from `updated_at` | absent after export |
| `pnotes.*.formatted` (and in `accountStates`) | Dropped: always `true`; v2 bodies are always HTML | the seed value is `true` |

Not compared, because the seed doesn't contain them: `user.email_verified`,
`*.created_at` where the seed has no timestamp (set to the frozen time),
`desc_text`/`body_text`/`comments.text` (derived plain text), `desc_ydoc`/`body_ydoc`
(Phase 8).

**Parity note.** The dropped display labels (`time`, `day`, `updated`) are
text the prototype shows. Phases 6, 8 and 10 must render the same text from
the timestamps, and their parity captures check it.

## Files: data-URL images and attachments (R7, Phase 7)

With a bucket (`S3_*` set), `db:seed` uploads every data URL in the seed and
stores a `files` row for it, checked like an upload (the type allowlist on
the bytes, the size limits; security.md §8.7). The key is
`ws/<workspaceId>/<fileId>`.

| Seed | Rows | Back in the state |
|---|---|---|
| `tasks[id].attachments[]` `{id, name, size, type, url, addedBy, addedOn}` | `files` (owner `task`, same `id`, `uploaded_by` = addedBy, `created_at` = addedOn, `mime` read from the bytes) | the same record; `url` is `/api/files/<id>`, `type` the sniffed type |
| `taskComments[task][].attachments[]` `{id, name, size, type, url, addedOn}` | `files` (owner `comment`, `uploaded_by` = the comment's author) | the same, without `addedBy` |
| `src="data:…"` in descriptions, block notes, comments, notes | `files` (owner `taskdesc`, `comment` or `note`, `inline`, a stable id from where it is) | the text, with each such `src` now `/api/files/<id>` |

`size` is the byte count. Attachments come back ordered by `addedOn`, then
id. These are the `rewritten` rules in `db/seed/transforms.ts`, and the
round-trip test checks them on the `files` parity fixture
(`fixtures/files.ts`). A data URL that isn't allowed (an SVG, a file over its
limit) or an attachment the prototype kept without bytes is skipped and
reported.

Without a bucket, the importer does what Phase 1 did: text keeps its data
URLs (the sanitiser no longer shows them) and attachments aren't imported;
all of them are reported by `db:seed`. The current `fixtures/seed.json` has
none.
