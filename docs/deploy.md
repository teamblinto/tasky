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
3. **Prototype submodule access for builds:** CI checks out `vendor/tasky-app`
   (private). Add a repo secret `PROTOTYPE_REPO_TOKEN`: a fine-grained PAT,
   read-only on `teamblinto/tasky-app` contents. Render's image build doesn't
   need it: `.dockerignore` leaves `vendor/` out. If Render tries to clone
   submodules and fails, turn that off in the service settings.
4. **Secrets** (security.md §8.9), entered in each service's Environment tab.
   Use separate values for prod and preview. Leave the auth and files ones
   empty until Phases 2 and 7 use them:
   `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`.
5. **R2:**
   - a private bucket for files (Phase 7) with **object versioning on**;
   - a separate private bucket for backups, with a **lifecycle rule that
     deletes objects after 30 days**;
   - an R2 API token scoped to the backup bucket (object read/write), as
     `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_KEY`,
     `BACKUP_S3_SECRET` on `tasky-backup`.
6. **Preview access control (O15).** Render has no built-in login for web
   services. Put the preview behind Cloudflare Access (Zero Trust):
   a custom domain on Cloudflare pointed at `tasky-preview`, an Access
   application on it allowing only the team's emails, and the service's
   default `onrender.com` address turned off in its settings so it can't be
   reached around Access. Until that is done, keep `tasky-preview` suspended.
   The preview holds the fake seed only.
7. **Backups (security.md §8.10, SEC-24):** after the first nightly run, check
   the dump is in the bucket, then do **one restore drill**: restore the
   latest dump into a scratch database (`pg_restore --no-owner -d <url>
   tasky-….dump`), and once, a PITR restore to a new Render instance.
8. **GitHub:** turn on Dependabot alerts and security updates
   (`.github/dependabot.yml` is in the repo), and branch protection on `main`
   requiring the CI checks.

## Deploying

- Preview: merge to `main`. Render waits for CI, builds, runs the pre-deploy
  (migrate + re-seed), then switches traffic once `/healthz` returns 200.
- Prod: Render dashboard → `tasky-prod` → Manual Deploy → the commit already
  running on preview.
- Migrations are additive first: two containers overlap during a deploy.
