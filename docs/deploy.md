# Deploying Tasky v2 (Phase 1 skeleton)

O1 default: **Render** (web services + Render Postgres) and **Cloudflare R2**
(architecture.md §11). Everything is in code: `Dockerfile`, `render.yaml`,
`ops/backup/`. Nothing has been created, provisioned or paid for. The steps
below are the owner's.

## What the Blueprint creates

| Resource | What it is |
|---|---|
| `tasky-prod` | Web service from `Dockerfile`. Deploys by hand from `main` (`autoDeployTrigger: off`). Pre-deploy: `node dist/db/migrate.js`. Health check: `/healthz`. |
| `tasky-preview` | Same image. Deploys on every merge to `main` once CI passes. Pre-deploy: migrate, then re-seed the fake parity seed (`fixtures/seed.json`). |
| `tasky-prod-db`, `tasky-preview-db` | Postgres 16, no public access (`ipAllowList: []`). |
| `tasky-backup` | Cron job (02:30 UTC): `pg_dump` of the prod DB to R2. |

The image runs as the non-root `node` user, has no secrets, and sets
`TASKY_DEPLOYED=1`: the server refuses to start a test build, and `db-seed`
refuses to run unless `TASKY_ALLOW_SEED=1` (set on preview only).

## Owner steps

1. **Render workspace on the Pro tier** (or higher), for 7-day PITR on the
   databases. Confirm prices and limits (architecture.md §11).
2. **Apply the Blueprint:** Render dashboard → Blueprints → New → this repo,
   `render.yaml`. Check the region and plans first.
3. **Secrets** (security.md §8.9), entered in each service's Environment tab.
   Use separate values for prod and preview. Leave the auth and files ones
   empty until Phases 2 and 7 use them:
   `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`,
   `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` ([Push notifications](#push-notifications)),
   and `RUNNER_TOKEN_HASH`, empty until AI runs are wanted ([AI runner](#ai-runner)).
4. **R2:**
   - a private bucket for files (Phase 7) with **object versioning on**;
   - a separate private bucket for backups, with a **lifecycle rule that
     deletes objects after 30 days**;
   - an R2 API token scoped to the backup bucket (object read/write), as
     `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY`,
     `BACKUP_S3_SECRET` on `tasky-backup`.
5. **Preview access control (O15).** Render has no built-in login for web
   services. Put the preview behind Cloudflare Access (Zero Trust):
   a custom domain on Cloudflare pointed at `tasky-preview`, an Access
   application on it allowing only the team's emails, and the service's
   default `onrender.com` address turned off in its settings so it can't be
   reached around Access. Until that is done, keep `tasky-preview` suspended.
   The preview holds the fake seed only.
6. **Backups (security.md §8.10, SEC-24):** after the first nightly run, check
   the dump is in the bucket, then do **one restore drill**: restore the
   latest dump into a scratch database (`pg_restore --no-owner -d <url>
   tasky-….dump`), and once, a PITR restore to a new Render instance.
7. **GitHub:** turn on Dependabot alerts and security updates
   (`.github/dependabot.yml` is in the repo), and branch protection on `main`
   requiring the CI checks.

## Deploying

- Preview: merge to `main`. Render waits for CI, builds, runs the pre-deploy
  (migrate + re-seed), then switches traffic once `/healthz` returns 200.
- Prod: Render dashboard → `tasky-prod` → Manual Deploy → the commit already
  running on preview.
- Migrations are additive first: two containers overlap during a deploy.

## Test deployment (Docker host, GitHub Actions)

A test stack runs at https://tasky.blinto.co on a single Docker host
(209.126.83.109), separate from the Render plan above.

- **Pipeline:** `.github/workflows/deploy.yml`. Every push to `main` builds
  the image, pushes it to `ghcr.io/teamblinto/tasky` (`sha-<commit>` and
  `main`), then deploys to the GitHub environment `test`. Actions → Deploy →
  Run workflow redeploys by hand. Both wait for CI (`ci.yml`: types, lint,
  tests, audit, Playwright) on the same commit: if it fails or is cancelled,
  nothing is deployed. Runs on `main` never cancel one that has started: CI
  runs one at a time, and only the newest run waits (an older waiting one is
  cancelled, also a Run workflow). So an older version can deploy first; the
  newest push deploys last. Don't re-run an old run: it can roll the site back
  to that commit (migrations stay applied) and cancel the waiting run.
- **On the host:** `deploy/docker-compose.yml` (app, Postgres 16, MinIO) in
  `/srv/tasky`, run by the `tasky-deploy` user (docker group, key-only SSH).
  The host's shared Traefik (`proxy-network`) routes the hostname to the app
  and gets the Let's Encrypt certificate; nothing else on the host changed.
- **Each deploy:** pull the image, start db and MinIO, back the database up
  (below), migrate, add
  `CREATOR_EMAILS` to the creator allow-list, start the app and wait for its
  health check, then check `https://<APP_HOST>/healthz`. The host's part is
  `deploy/start.sh`. It runs one at a time on the host: a later one waits up to
  11 minutes, then fails and changes nothing. A run for the same
  commit with the same settings usually leaves the running app as it is: only a
  new image or changed settings restart it. Nothing is seeded;
  data lives in the `tasky-test_db` and `tasky-test_files` volumes and
  survives deploys.
- **A failed deploy:** the job fails either way. Its `::error::` line says what
  happened on the host. The running version's `.env` and `docker-compose.yml`
  stay as `*.old` until the new app is healthy.
  - The pull, db or MinIO, the backup, a migration or the allow-list fails: the
    old files go back and the app is not touched.
  - The new app isn't healthy (within 5 minutes at most): the old files go back
    and the previous image starts again. Migrations stay applied; they only add.
  - "bringing the previous version back failed too", or "the database or bucket
    didn't start again": the site may be down. Read the logs (below), fix the
    cause, then in `/srv/tasky`: `docker compose up -d --wait app`.
  - A first deploy has nothing to go back to. Its files stay, so if it failed,
    the next one treats them as the previous version, healthy or not.
  - Only "Check the public URL" fails: nothing is rolled back. The app is
    healthy on the host, so look at DNS, Cloudflare and Traefik (or it was a
    network error: re-run the failed job, if nothing newer was deployed). If the
    new version is the cause, revert it on `main`.

  A cancelled or timed-out job, or a lost connection, doesn't stop the script
  on the host: it usually goes on to the new version or brings the previous one
  back, with nobody reading its messages. Look at the site and the server, and
  don't take a missing `*.old` to mean the new version runs. A `*.old` that
  stays means a script is still running or was stopped halfway (a reboot); the
  next deploy treats it as the last healthy version.
- **"Another deploy is still running" again and again:** an earlier script hangs
  on the server. Find it with `fuser -v` on the deploy folder, look at what it
  waits for, then end it with `kill`: it puts the previous files back.
- **Backups:** a `pg_dump` is taken before every migration, into
  `/srv/tasky/backups` (the newest 10 stay). If it fails or can't be read, the
  deploy stops with nothing changed. The dumps are on the same disk as the
  database; the nightly copy below leaves the server. When only the code is wrong, redeploy
  the previous image and keep the data: migrations only add. To restore the
  data (anything saved after the dump is lost), load it into a new database and
  swap the two; the old one stays as `tasky_old`. Put the dump's name after
  `f=`; while it is empty nothing is stopped or changed:

  ```sh
  f=
  cd /srv/tasky && [ -n "$f" ] && docker compose stop app &&
    docker compose exec -T db dropdb -U tasky --if-exists tasky_new </dev/null &&
    docker compose exec -T db createdb -U tasky tasky_new </dev/null &&
    docker compose exec -T db pg_restore -U tasky -d tasky_new --exit-on-error < "backups/$f" &&
    docker compose exec -T db psql -U tasky -d postgres -1 -v ON_ERROR_STOP=1 -c 'alter database tasky rename to tasky_old' -c 'alter database tasky_new rename to tasky' </dev/null
  docker compose start app
  ```
- **Nightly copy off the server:** `.github/workflows/backup.yml` (02:30 UTC,
  or Actions → Backup → Run workflow) runs `ops/backup` on the host: a
  `pg_dump` to `postgres/` in the backup bucket, then every uploaded file not
  yet there to `files/`. Files are only added: a deletion is never copied, and
  a file that changed fails the run instead of replacing its copy. It uses the
  values of the last deploy, so deploy once after setting or changing them.
  While a `BACKUP_S3_*` secret is empty, deploys work as usual and the Backup
  run fails with `backup not run, not set: …`. GitHub emails a failed
  scheduled run to whoever last changed its schedule. [Setup](#backup-bucket),
  [restore](#restore-from-the-backup-bucket).
- **Who can sign in:** a `CREATOR_EMAILS` address (it can create a
  workspace), or anyone a workspace invites (Settings → Team). Everyone else
  lands on `/no-access`. Removing an email from the secret doesn't remove it
  from the list.
- **Settings:** Settings → Environments → `test`. Vars: `DEPLOY_HOST`,
  `DEPLOY_USER`, `DEPLOY_PATH`, `APP_HOST`. Secrets: `DEPLOY_SSH_KEY`,
  `DEPLOY_KNOWN_HOSTS`, `POSTGRES_PASSWORD`, `S3_SECRET`,
  `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (redirect
  URI `https://tasky.blinto.co/api/auth/callback/google`), `CREATOR_EMAILS`, for push
  `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and for backups `BACKUP_S3_ENDPOINT`,
  `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY`, `BACKUP_S3_SECRET`, and for AI runs
  `RUNNER_TOKEN_HASH` ([AI runner](#ai-runner)).
- **AI apps (MCP, [mcp.md](mcp.md)):** nothing to set. The address comes from
  `BETTER_AUTH_URL`, so changing the hostname means everyone connects again.
  The app needs outbound https to read an AI app's published metadata.
- **Cloudflare:** AI apps call `/api/mcp`, `/api/auth/oauth2/*` and
  `/.well-known/oauth-*` from their own servers, and the AI runner calls
  `/api/runner/*`: no rule may challenge those paths. The hostname is
  proxied; SSL mode must be Full or Full (strict). Flexible loops on the https
  redirect.
- **Logs:** `ssh tasky-deploy@209.126.83.109`, then
  `cd /srv/tasky && docker compose logs -f app`.

To add production: create a `production` environment with its own vars and
secrets (and required reviewers), and deploy it
with Run workflow → `production` (`TASKY_ENV` becomes `production`). For R2
instead of MinIO, add `S3_ENDPOINT`/`S3_KEY` to the generated `.env` and drop
the `minio` service.

### AI runner

`RUNNER_TOKEN_HASH` switches AI runs on. While it is empty, deploys work as
usual, no run is created and the runner's routes answer 404. Make a token and
its hash:

```sh
node -e 'const c=require("crypto");const t="tskr_"+c.randomBytes(32).toString("base64url");console.log(t);console.log(c.createHash("sha256").update(t).digest("hex"))'
```

The first line is the token: it goes on the runner only. The second is its
hash: set it as `RUNNER_TOKEN_HASH` (`gh secret set RUNNER_TOKEN_HASH --env
test`), then deploy.

The first time, in this order: finish the runner's server (the "Server
checklist" in [the plan](ai-workflow-implementation-plan.md#server-checklist),
[runner/README.md](../runner/README.md#server-setup)), set the secret, deploy,
check a claim from that server (401 with a wrong token; before the deploy it is
404), start the runner, then turn on a workflow in a project. A runner that was
started earlier logs `claim failed` until the deploy.

To change the token without a gap, set both hashes, separated by a comma, and
deploy; give the runner the new token; then remove the old hash and deploy
again.

If a token leaked, replace the hash with the new one instead of adding it, and
deploy: the old token works until then. A value that isn't 64 hex characters is
ignored without an error, so a mistyped hash also leaves AI runs off.

To stop runs for a while, stop the runner (on its server, as `tasky`: `machinectl shell tasky@`):
`systemctl --user stop tasky-runner`. Its running runs are paused and go back to
the queue, and they go on when it starts again. A reboot or `update.sh` starts it
again; `systemctl --user disable --now tasky-runner` keeps it off over a reboot.

Work in a repository, up to the merge into `main`, needs a GitHub App and its
settings on the runner: [runner/README.md](../runner/README.md#repositories).
Set those up and rehearse them first. Then turn the workflow on for one project:
the repository and the shell are in its workflow settings. Before that,
limit the environment `test` to the branch `main` on GitHub: without it nothing
merges. Nor does anything while the App is on a bypass list of the rules for
`main`. The repository uses no merge queue.

To stop only that, turn the workflow off in the project, or stop the runner as
above. A change that is merged already is still deployed by GitHub. What to do
with a change that is stuck, a damaged `ship.json` or after a revert for harmful
code (delete the Actions caches) is in "When a change is stuck" there.

To stop everything, also `gh secret delete RUNNER_TOKEN_HASH --env test`, then
deploy. Active runs are cancelled within a minute, AI stages act as manual ones,
and no new run is created. A runner that still runs is refused and keeps asking.

### Backup bucket

1. A private R2 bucket, used for nothing else.
2. A lifecycle rule that deletes objects under `postgres/` after 30 days. No
   rule for `files/`. (If backups stop for 30 days, no dump is left.)
3. Recommended: bucket lock rules, `postgres/` for 30 days and `files/`
   indefinitely. The token on the server can otherwise delete the backups.
4. An R2 API token limited to that bucket, Object Read & Write.
5. `gh secret set <name> --env test` for `BACKUP_S3_ENDPOINT`
   (`https://<account id>.r2.cloudflarestorage.com`), `BACKUP_S3_BUCKET`,
   `BACKUP_S3_KEY` and `BACKUP_S3_SECRET`.
6. Actions → Deploy → Run workflow, then Actions → Backup → Run workflow.
7. Do one restore drill (blocks 1 to 3 below) and note the date here.

**Last restore drill:** none yet (the bucket doesn't exist).

### Restore from the backup bucket

On a new server, first turn the Backup workflow off (`gh workflow disable
Backup`) so it can't upload an empty database as the newest dump, then point
the environment's vars at the server and run Deploy.

Paste one block at a time, in one shell, and go on only if it did what it says.
The uploaded files are touched only in block 4, the live database only in
block 5.

1. List the dumps. The newest is the last line.

   ```sh
   cd /srv/tasky && umask 077 && mkdir -p backups
   bk() { docker compose --profile backup run --rm -T backup backup.sh sh -c "$@" </dev/null; }
   bk 'aws s3 ls "s3://$BACKUP_S3_BUCKET/postgres/" --endpoint-url "$BACKUP_S3_ENDPOINT"'
   ```

2. Download the one you want: put its name after `f=`. It prints `DOWNLOADED`.

   ```sh
   f=
   rm -f backups/offsite.dump backups/offsite.part
   [ -n "$f" ] &&
     bk 'aws s3 cp "s3://$BACKUP_S3_BUCKET/postgres/$0" - --endpoint-url "$BACKUP_S3_ENDPOINT"' "$f" >backups/offsite.part &&
     mv backups/offsite.part backups/offsite.dump && echo DOWNLOADED
   ```

3. Load it into a new database, `tasky_new`. It prints `LOADED` and the number
   of workspaces. On any failure, or a dump with no workspace, it prints
   `NOT LOADED` and leaves no `tasky_new`, so block 5 can't swap anything.

   ```sh
   docker compose exec -T db dropdb -U tasky --if-exists tasky_new </dev/null &&
     docker compose exec -T db createdb -U tasky tasky_new </dev/null &&
     docker compose exec -T db pg_restore -U tasky -d tasky_new --clean --if-exists --no-owner --exit-on-error < backups/offsite.dump &&
     n=$(docker compose exec -T db psql -U tasky -d tasky_new -Atc 'select count(*) from workspaces' </dev/null) &&
     [ "$n" -gt 0 ] && echo "LOADED, workspaces: $n" ||
     { docker compose exec -T db dropdb -U tasky --if-exists tasky_new </dev/null; echo NOT LOADED; }
   ```

   **A drill ends here.** Remove the copy, note the date above, and skip the rest:

   ```sh
   docker compose exec -T db dropdb -U tasky tasky_new </dev/null && rm backups/offsite.dump
   ```

4. Real restore only. Copy the uploaded files back (it only adds). It prints
   `FILES COPIED`.

   ```sh
   bk 'rclone copy "dst:$BACKUP_S3_BUCKET/files" "src:$FILES_S3_BUCKET" --immutable --checksum' && echo FILES COPIED
   ```

5. Real restore only. Swap the database in; the old one stays as `tasky_old`.
   Both renames happen or neither does: an error (no `tasky_new`, or a
   `tasky_old` from an earlier restore) leaves the live database as it was.

   ```sh
   docker compose stop app &&
     docker compose exec -T db psql -U tasky -d postgres -1 -v ON_ERROR_STOP=1 -c 'alter database tasky rename to tasky_old' -c 'alter database tasky_new rename to tasky' </dev/null &&
     echo SWAPPED
   docker compose start app
   ```

Then run Deploy again (it applies any newer migrations), and `gh workflow
enable Backup`.

### A file that changed

The Backup run fails on every night after a file on the server stops matching
its copy, and its log names the key (`ws/<workspace>/<file>`). Uploads are
written once, so this means damage: after the block 1 lines above, put the copy
back with

```sh
bk 'rclone copyto "dst:$BACKUP_S3_BUCKET/files/$0" "src:$FILES_S3_BUCKET/$0"' <key>
```

To try the whole path on your own machine: `docker compose up -d`, then
`sh ops/backup/test.sh <migrated test database>`.

## Push notifications

Push needs a key pair per environment. Without it the app installs and works,
nothing is queued, and Settings → Notifications says push isn't set up.

1. Make a pair: `pnpm exec web-push generate-vapid-keys --json`.
2. Save the two values as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`: secrets of
   the GitHub environment, or Render env vars. For the test stack:
   `gh secret set VAPID_PUBLIC_KEY --env test`, then the same for
   `VAPID_PRIVATE_KEY` (each asks for its value).
3. Deploy.

**Keep the pair.** A new one ends every browser's subscription; each comes back
the next time its person opens Tasky. The server must reach the browsers' push
services over https (Google, Mozilla, Apple, Microsoft; `server/push.ts` has the
hosts).

A subscription lives as long as the session that made it: signing out ends it,
and so does not opening Tasky on that device for 7 days.
