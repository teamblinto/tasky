# Tasky API — Sprints (read)

Status: **proposal** for the backend team. The frontend in this repo has no backend
yet; this spec describes how another platform pulls sprint-wise data from Tasky
with a Tasky API token (Settings → Integrations → Tasky API).

Field names follow the app's data model (`src/model/sprints.js`,
`src/model/managerTime.js`, task `logs`), so the backend can serve stored data
without renaming.

## Basics

| | |
|---|---|
| Base URL | `https://api.tasky.app/v1` (placeholder) |
| Auth | `Authorization: Bearer tsk_…` (a personal API token) |
| Format | JSON, UTF-8. Dates `YYYY-MM-DD`; timestamps ISO 8601 UTC; durations in **minutes** (integers) |
| Access | Same as the token owner in the app: only workspaces/projects they can open. Guests can't create tokens. |
| Paging | List endpoints take `limit` (default 50, max 200) and `cursor`; responses carry `next_cursor` (`null` on the last page) |
| Rate limit | 120 requests/minute per token; `429` with `Retry-After` |

Errors: `{ "error": { "code": "not_found", "message": "…" } }` with `401`
(missing/expired token), `403` (no access), `404`, `422` (bad parameter), `429`.

## Endpoints

### `GET /workspaces/{workspace}/projects`
Projects the token can access (for project names and the `project_id` filter).

```json
{ "data": [ { "id": "pj_123", "name": "Website", "space": "Noor Studio", "folder": "Client sites" } ],
  "next_cursor": null }
```

### `GET /workspaces/{workspace}/sprints`
The workspace's sprints. Sprints are **shared by every project** (usually 10
working days); each sprint holds tasks from any project. Query: `status`
(`planned`,`active`,`done`; comma list), `updated_since` (timestamp, for
incremental pulls).

```json
{
  "data": [
    {
      "id": "sp_9f2",
      "name": "Sprint 14",
      "working_days": 10,
      "excluded_days": ["2026-11-19"],
      "goal": "Launch checkout",
      "status": "active",
      "start": "2026-11-16",
      "end": "2026-11-27",
      "created_at": "2026-11-10T08:00:00Z",
      "created_by": "u_omar",
      "started_at": "2026-11-16T09:02:00Z",
      "done_at": null,
      "updated_at": "2026-11-23T10:15:00Z",
      "summary": {
        "tasks_total": 18,
        "tasks_done": 7,
        "estimate_minutes": 4320,
        "manager_estimate_minutes": 600,
        "logged_minutes": 2110,
        "remaining_minutes": 2210
      }
    }
  ],
  "next_cursor": null
}
```

- `excluded_days`: days between `start` and `end` left out of the sprint (holidays,
  off-sites). They are not working days: `working_days`, capacity and load leave them out.
- `summary` for a `done` sprint is frozen at completion (`doneStats` in the app);
  tasks moved on to the next sprint aren't counted again.
- `remaining_minutes` = estimate of unfinished tasks minus time logged on them, never below 0.

### `GET /sprints/{sprintId}`
One sprint (same shape as above) plus per-person load:

```json
{
  "data": {
    "id": "sp_9f2",
    "…": "…",
    "people": [
      {
        "user_id": "u_yusuf", "name": "Yusuf Khan",
        "estimate_minutes": 1800,
        "manager_estimate_minutes": 0,
        "logged_minutes": 960,
        "capacity_minutes": 4800,
        "over_capacity": false
      }
    ]
  }
}
```

`capacity_minutes` is the person's working time inside the sprint dates (from
their work schedule, holidays and time off excluded).

### `GET /sprints/{sprintId}/tasks`
Tasks in the sprint, from every project the token can open. Query: `status`
(task status keys), `assignee` (user id), `department`, `project_id`,
`include=logs` to embed time entries.

```json
{
  "data": [
    {
      "id": "tk_lxnq94",
      "name": "Back up client project files",
      "project_id": "pj_456",
      "project_name": "Operations",
      "status": "todo",
      "priority": "low",
      "department": "Development",
      "assignee_id": "u_yusuf",
      "manager_id": "u_omar",
      "start": null,
      "due": "2026-11-20",
      "estimate_minutes": 68,
      "manager_estimate_minutes": 30,
      "logged_minutes": 151,
      "logged_by": [
        { "user_id": "u_yusuf", "role": "assignee", "minutes": 0 },
        { "user_id": "u_omar", "role": "manager", "minutes": 151 }
      ],
      "parent_id": null,
      "updated_at": "2026-11-23T09:45:00Z",
      "url": "https://app.tasky.app/noor-studio/tasks/lxnq94f4j4"
    }
  ],
  "next_cursor": null
}
```

- `logged_by` splits time per person, like the task's Log time dialog: the
  assignee and manager always appear; anyone else who logged time follows.
- Assignee time is measured against `estimate_minutes`; manager time against
  `manager_estimate_minutes`.

With `include=logs`, each task also has:

```json
"logs": [
  { "id": "lg_1", "user_id": "u_omar", "date": "2026-11-23", "time": "09:45",
    "work_minutes": 120, "minutes": 151, "billable": false, "note": "" }
]
```

`work_minutes` is the time entered; `minutes` includes the proportional break
(what the app totals use).

### `GET /sprints/{sprintId}/outcomes`
The sprint's outcomes: its main tasks with Outcome set to Yes (`outcome`). Frozen when the sprint is completed.

```json
{
  "data": [
    { "task_id": "tk_p8w4n1", "name": "Website Development", "project_id": "pj_123",
      "status": "progress", "assignee_id": "u_omar", "due": "2026-11-28",
      "steps_total": 3, "steps_done": 2, "achieved": false }
  ],
  "next_cursor": null
}
```

Steps are the task's subtasks in the sprint (the task itself when it has none);
one in review counts as done. `achieved` is true when the task is complete.

### `GET /workspaces/{workspace}/backlog`
Open tasks not in any sprint, across projects (same task shape). Query:
`project_id`, `assignee`, `department`. Useful for planning views.

### `GET /sprints/{sprintId}/time-entries`
Flat list of every time entry on the sprint's tasks, for timesheet/billing
platforms. Query: `from`, `to` (dates), `user_id`. Each item is a log (above)
plus `task_id`.

## Incremental sync (recommended)

1. Nightly or hourly: `GET /workspaces/{workspace}/sprints?updated_since=<last run>`.
2. For each changed sprint: `GET /sprints/{id}` and `GET /sprints/{id}/tasks?include=logs`.
3. Store `updated_at` of the newest record as the next `updated_since`.

A sprint's `updated_at` changes when the sprint itself changes **or** when any
of its tasks or their time entries change, so step 1 catches everything.

## Optional: webhooks (later)

`sprint.started`, `sprint.completed`, `sprint.updated`, `task.sprint_changed`,
`time_entry.created` — POST the same JSON shapes to a registered URL, signed
with `X-Tasky-Signature` (HMAC-SHA256 of the body).

## Open questions

- Production base URL and token scopes (read-only `sprints:read` suggested).
- Should `done` tasks moved out of a sprint still appear under their original sprint?
  (The app keeps finished tasks' `sprintId`; unfinished ones move on.)
- Which platform consumes this — any field/format it requires (e.g. hours vs minutes)?
