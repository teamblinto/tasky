#!/usr/bin/env bash
# The host's part of a deploy (docs/deploy.md). deploy.yml sends it over ssh on
# stdin, after GHCR_TOKEN, GHCR_USER and CREATORS, and runs it in DEPLOY_PATH,
# where the new files wait as .env.new and docker-compose.yml.new. Those of the
# running version stay as *.old until the new one is healthy.
set -euo pipefail

# What brings the old version back: before the new one starts, the app is left as it is.
services=(db minio)
done_so_far="The deploy failed before the new version started. The running app was not touched."

bring_back() {
  code=$?
  # Goes on even if the ssh connection that reads the messages is gone.
  trap '' PIPE
  set +e
  if [ ! -f .env.old ]; then
    echo "::error::The deploy failed. There is no previous version to bring back."
    exit "$code"
  fi
  for f in .env docker-compose.yml; do [ ! -f "$f.old" ] || mv "$f.old" "$f"; done
  if timeout 300 docker compose up -d --wait "${services[@]}"; then
    echo "::error::$done_so_far"
  else
    echo "::error::The deploy failed, and bringing the previous version back failed too. Look at the server now (docs/deploy.md)."
  fi
  exit "$code"
}
trap bring_back EXIT

# Moved, so there is one copy, with the rights it had. An *.old that is already
# there is from a deploy that was cut off: it is the last healthy one, so it stays.
for f in .env docker-compose.yml; do
  [ -f "$f.old" ] || [ ! -f "$f" ] || mv "$f" "$f.old"
  mv "$f.new" "$f"
done

printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null
docker compose --profile backup pull --quiet app backup
docker logout ghcr.io >/dev/null
docker compose up -d --wait db minio
# A readable dump first, or nothing is migrated. The newest 10 are kept.
umask 077
mkdir -p backups
docker compose exec -T db pg_dump -U tasky -d tasky -Fc </dev/null >backups/new.part
docker compose exec -T db pg_restore --list <backups/new.part >/dev/null
mv backups/new.part "backups/tasky-$(date -u +%Y%m%dT%H%M%SZ).dump"
# shellcheck disable=SC2012 # the names are ours
ls -1 backups/tasky-*.dump | head -n -10 | xargs -r rm --
# Migrations run before the new version takes traffic, never at boot.
# -T and </dev/null: a run container would otherwise read the rest of this script from stdin.
docker compose run --rm -T --no-deps app node dist/db/migrate.js </dev/null
# Only adds: removing an email here doesn't take it off the list.
echo "insert into creator_allowlist (email) select distinct e from unnest(string_to_array(:'emails', ',')) e where e <> '' on conflict do nothing;" |
  docker compose exec -T db psql -U tasky -d tasky -v ON_ERROR_STOP=1 -q -v "emails=$CREATORS"

services=(--remove-orphans app)
done_so_far="The deploy failed. The previous version runs again."
timeout 300 docker compose up -d --wait "${services[@]}"
# Healthy: nothing to go back to from here on.
trap - EXIT
rm -f .env.old docker-compose.yml.old
docker image prune -f >/dev/null
docker compose ps
