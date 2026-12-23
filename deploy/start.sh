#!/usr/bin/env bash
# The host's part of a deploy (docs/deploy.md). deploy.yml sends it over ssh on
# stdin, after GHCR_TOKEN, GHCR_USER, CREATORS, ENV_NEW and COMPOSE_NEW (the new
# .env and docker-compose.yml), and runs it in DEPLOY_PATH. The running version's
# two files stay as *.old until the new one is healthy.
set -euo pipefail
# In braces, so bash has read all of it before anything runs, also if the connection is cut.
{

# One deploy at a time in this folder: a script whose connection was cut goes on
# here after GitHub has let the next job start. The wait covers two start limits.
exec 9<.
flock -w 660 9 || { echo "::error::Another deploy is still running on the server. Nothing was changed."; exit 1; }

# What brings the old version back: before the new one starts, the app is left as it is.
services=(db minio)
done_so_far="The deploy failed before the new version started. The running app was not touched."
failed_too="The deploy failed before the new version started, and the database or bucket didn't start again. The app may still be running."

# Into a file: docker stops when it writes to a pipe nobody reads, which is what
# a cut ssh connection leaves. Printed afterwards, if anyone is there.
up() {
  local code=0
  timeout 300 docker compose up -d --wait "$@" >up.log 2>&1 || code=$?
  cat up.log || true
  rm -f up.log
  return "$code"
}

bring_back() {
  code=$?
  # So that a message nobody reads doesn't end the script.
  trap '' PIPE
  set +e
  if [ ! -f .env.old ]; then
    echo "::error::The deploy failed. There is no previous version to bring back."
  else
    for f in .env docker-compose.yml; do [ ! -f "$f.old" ] || mv "$f.old" "$f"; done
    if up "${services[@]}"; then
      echo "::error::$done_so_far"
    else
      echo "::error::$failed_too Look at the server now (docs/deploy.md)."
    fi
  fi
  # By name: a process left behind would otherwise keep the lock.
  flock -u 9
  exit "$code"
}
trap bring_back EXIT

# Moved, so there is one copy, with the rights it had. An *.old that is already
# there is from a deploy that was cut off: it is the last healthy one, so it stays.
for f in .env docker-compose.yml; do
  [ -f "$f.old" ] || [ ! -f "$f" ] || mv "$f" "$f.old"
done
(umask 077 && printf '%s\n' "$ENV_NEW" >.env)
printf '%s\n' "$COMPOSE_NEW" >docker-compose.yml

printf '%s' "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USER" --password-stdin >/dev/null
docker compose --profile backup pull --quiet app backup
docker logout ghcr.io >/dev/null
up "${services[@]}"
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
failed_too="The deploy failed, and bringing the previous version back failed too."
up "${services[@]}"
# Healthy: nothing to go back to from here on.
trap - EXIT
rm -f .env.old docker-compose.yml.old
flock -u 9
docker image prune -f >/dev/null
docker compose ps
}
