# MCP: connecting AI apps

Claude, ChatGPT and any other [Model Context Protocol](https://modelcontextprotocol.io)
client can work in Tasky for a person, with that person's permissions.

- **Address:** `https://<host>/api/mcp` (Streamable HTTP), for example
  `https://tasky.blinto.co/api/mcp`.
- **Sign-in:** OAuth, in the browser. There is no key to create or copy.

## Connecting

The same steps, with buttons to copy, are in **Settings → AI apps**.

| App | How |
|---|---|
| Claude (web, desktop, mobile) | Settings → Connectors → add a custom connector, paste the address, Connect. On Team and Enterprise plans an owner first adds it in Organization settings → Connectors. |
| Claude Code | `claude mcp add --transport http tasky https://<host>/api/mcp`, then `/mcp` → tasky to sign in |
| ChatGPT | Plugins → + → Add custom MCP server, paste the address, sign in with OAuth. Whether it is offered, and whether it can make changes, depends on the plan; a workspace admin may have to allow it. |
| Cursor | `~/.cursor/mcp.json`: `{"mcpServers":{"tasky":{"url":"https://<host>/api/mcp"}}}` |
| VS Code | `.vscode/mcp.json`: `{"servers":{"tasky":{"type":"http","url":"https://<host>/api/mcp"}}}` |

The person signs in with Google as usual, then chooses **View and make
changes** or **View only**. Anyone who can sign in can connect an app, guests
included. A connection covers every workspace the person belongs to, now and
later. Settings → AI apps lists connections and ends them.

## What it can do

The tools are in `server/mcp/tools/`. A view-only connection is only shown the
reading ones, and can't call the others.

- **Read:** workspaces, one workspace (projects, people, statuses), settings,
  search, tasks and subtasks, boards, the Priority List, sprints, time
  entries and the timer, notes, notifications, activity, trash, attachments.
- **Tasks:** create, update (name, status, priority, people, dates,
  department, estimate, sprint…), describe, link, move, nest, delete, follow;
  comments and likes; attachments up to 3 MB.
- **Planning and time:** sprints, days off, time entries, the timer.
- **Notes:** personal and project notes, sharing.
- **Managing:** spaces, folders, projects, access, statuses, members, Trash;
  company, task, schedule, sprint, department, team and personal settings.

Not offered on purpose: API tokens, imports and exports, pictures (logo,
avatar, team photos), and deleting a workspace or transferring its ownership. Those stay in the browser.

A tool never quietly changes more than it was asked to. Maps are merged; a
list that would drop departments, teams or the status of existing tasks is
refused until the app says that is meant (`allow_removal`, `reset_tasks`); a
bare "15" for a duration is refused, as it could be hours or minutes.

`search` and `fetch` have the shape ChatGPT expects of a knowledge source.

## How it works

```
client → /api/mcp            401 + WWW-Authenticate → /.well-known/oauth-protected-resource/api/mcp
       → /.well-known/oauth-authorization-server/api/auth
       → /api/auth/oauth2/authorize → /login (Google) → /oauth/consent → code → token
       → /api/mcp with the token
```

| Part | File |
|---|---|
| Endpoint: Origin, token, rate limit, which tools | `server/mcp/http.ts` |
| One tool: workspace, membership, reads, writes, audit, errors | `server/mcp/tool.ts` |
| The tools | `server/mcp/tools/*.ts` |
| Names to ids; what tools answer | `server/mcp/find.ts`, `server/mcp/views.ts` |
| Authorization server settings, live connections, clean-up | `server/oauth.ts` |
| Consent page | `app/oauth/consent/` |
| Settings → AI apps | `ui/settings/AiAppsSection.tsx`, `server/connectedApps.ts` |

- **No second set of rules.** A tool reads the same snapshot the browser gets
  for that person and writes through the same mutations (`executeMutation`,
  `server/mutation.ts`): the same strict validation, policy, transaction and
  live updates. A tool holds no permission check of its own.
- **No sessions.** Every request stands alone, so a restart or a deploy drops
  nothing. The SDK answers both the 2026-07-28 protocol and the 2025 ones.
- **Descriptions and note texts** go through the live document when someone has
  it open, so an AI app's edit and a person's typing merge.

### Adding a tool

Write a `wsTool({ name, title, description, kind, input, run })` in the matching
file of `server/mcp/tools/`, call an existing mutation or read the snapshot,
and add a case to `tests/db/mcp.test.ts`. If the mutation doesn't exist, add it
to the app first.

## Security

Requirements and reasons: [security.md §8.14](security.md#814-ai-apps-mcp).

## When something fails

| What shows | Meaning |
|---|---|
| 401 | Signed out, disconnected in Settings, or unused for 30 days: connect again |
| 403 | A web page on another site called the endpoint |
| 429 | Over 120 calls a minute; `Retry-After` says how long to wait |
| A tool answers `forbidden` / `not_found` | The person can't do that, or can't see it, in Tasky either |

The app's log has one `mcp tool` line for each call (tool, outcome, time; never
arguments or people). Changes also have an audit row with `via = 'mcp'`.
