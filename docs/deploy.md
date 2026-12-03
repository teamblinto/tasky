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
   `GOOGLE_CLIENT_SECRET`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`.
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
  Run workflow redeploys by hand. It doesn't wait for CI.
- **On the host:** `deploy/docker-compose.yml` (app, Postgres 16, MinIO) in
  `/srv/tasky`, run by the `tasky-deploy` user (docker group, key-only SSH).
  The host's shared Traefik (`proxy-network`) routes the hostname to the app
  and gets the Let's Encrypt certificate; nothing else on the host changed.
- **Each deploy:** pull the image, start db and MinIO, migrate, add
  `CREATOR_EMAILS` to the creator allow-list, start the app and wait for its
  health check, then check `https://<APP_HOST>/healthz`. Nothing is seeded;
  data lives in the `tasky-test_db` and `tasky-test_files` volumes and
  survives deploys.
- **Who can sign in:** a `CREATOR_EMAILS` address (it can create a
  workspace), or anyone a workspace invites (Settings → Team). Everyone else
  lands on `/no-access`. Removing an email from the secret doesn't remove it
  from the list.
- **Settings:** Settings → Environments → `test`. Vars: `DEPLOY_HOST`,
  `DEPLOY_USER`, `DEPLOY_PATH`, `APP_HOST`. Secrets: `DEPLOY_SSH_KEY`,
  `DEPLOY_KNOWN_HOSTS`, `POSTGRES_PASSWORD`, `S3_SECRET`,
  `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` (redirect
  URI `https://tasky.blinto.co/api/auth/callback/google`), `CREATOR_EMAILS`.
- **Cloudflare:** the hostname is proxied; SSL mode must be Full or Full
  (strict). Flexible loops on the https redirect.
- **Logs:** `ssh tasky-deploy@209.126.83.109`, then
  `cd /srv/tasky && docker compose logs -f app`.

To add production: create a `production` environment with its own vars and
secrets (and required reviewers), and deploy it
with Run workflow → `production` (`TASKY_ENV` becomes `production`). For R2
instead of MinIO, add `S3_ENDPOINT`/`S3_KEY` to the generated `.env` and drop
the `minio` service.
