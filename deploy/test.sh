#!/usr/bin/env bash
# Tests deploy/start.sh with a stand-in for `docker`: no server, no Docker.
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0

mkdir "$tmp/bin"
# Logs each call with the image in .env. BAD: images that don't get healthy.
# FAIL: a word of a call that fails.
cat >"$tmp/bin/docker" <<'STUB'
#!/bin/sh
img=$(sed -n 's/^APP_IMAGE=//p' .env)
echo "$img: $*" >>calls
case "$*" in login* | *psql*) cat >/dev/null ;; esac
if [ -n "${FAIL:-}" ]; then case "$*" in *"$FAIL"*) exit 1 ;; esac; fi
case "$*" in *"up -d --wait --remove-orphans app")
  case " ${BAD:-} " in *" $img "*) exit 1 ;; esac ;;
esac
exit 0
STUB
chmod +x "$tmp/bin/docker"

# new_host <name> [running image]: a deploy folder with the new files waiting.
new_host() {
  cd "$tmp" && mkdir "$1" && cd "$1" || exit 1
  if [ -n "${2:-}" ]; then
    (umask 077 && echo "APP_IMAGE=$2" >.env)
    echo "compose $2" >docker-compose.yml
  fi
  (umask 077 && echo APP_IMAGE=new >.env.new)
  echo "compose new" >docker-compose.yml.new
}
deploy() { # [VAR=value...]: runs start.sh as deploy.yml sends it
  out=$({ printf 'GHCR_TOKEN=t\nGHCR_USER=u\nCREATORS=a@b.c\n'; cat "$root/deploy/start.sh"; } |
    env PATH="$tmp/bin:$PATH" "$@" bash -s 2>&1)
  code=$?
}
check() { # <what> <command...>
  local what=$1
  shift
  "$@" || { echo "FAIL $case_name: $what"; fails=$((fails + 1)); }
}
said() { grep -qF -- "$1" <<<"$out"; }
called() { grep -qF -- "$1" calls; }
not() { ! "$@"; }
runs() { [ "$(cat .env)" = "APP_IMAGE=$1" ] && [ "$(cat docker-compose.yml)" = "compose $1" ]; }
one_copy() ( set -- .env* docker-compose.yml*; [ $# = 2 ]; )
mode() { stat -c %a .env; }

case_name=healthy
new_host healthy old
deploy
check "succeeds" [ "$code" = 0 ]
check "the new files are in place" runs new
check "nothing kept or left over" one_copy
check "the old version is not started" not called "old: compose up"

case_name="not healthy"
new_host unhealthy old
before=$(mode)
deploy BAD=new
check "the job fails" [ "$code" != 0 ]
check "the old files are back" runs old
check "one copy of each" one_copy
check "same rights" [ "$(mode)" = "$before" ]
check "the old image is started and waited for" called "old: compose up -d --wait --remove-orphans app"
check "says so" said "::error::The deploy failed. The previous version runs again."

case_name="failed migration"
new_host migration old
deploy FAIL=migrate.js
check "the job fails" [ "$code" != 0 ]
check "the old files are back" runs old
check "the app is never started or stopped" not called "--remove-orphans app"
check "says so" said "::error::The deploy failed before the new version started. The running app was not touched."

case_name="failed pull"
new_host pull old
deploy FAIL=pull
check "the old files are back" runs old
check "the app is never started" not called "--remove-orphans app"

case_name="first deploy"
new_host first
deploy BAD=new
check "the job fails" [ "$code" != 0 ]
check "says there is nothing to go back to" said "::error::The deploy failed. There is no previous version to bring back."
check "started once" [ "$(grep -c -- '--remove-orphans app' calls)" = 1 ]

case_name="bringing back fails"
new_host both old
deploy BAD="new old"
check "the job fails" [ "$code" != 0 ]
check "the old files are back" runs old
check "says it plainly" said "::error::The deploy failed, and bringing the previous version back failed too."
check "doesn't claim it runs" not said "runs again"

case_name="after a deploy that was cut off"
new_host cut half
(umask 077 && echo APP_IMAGE=old >.env.old)
echo "compose old" >docker-compose.yml.old
deploy BAD=new
check "goes back to the last healthy one, not the half-deployed one" runs old
check "one copy of each" one_copy

case_name=workflow
cd "$root" || exit 1
check "deploy.yml copies beside the running files, never over them" not grep -qE 'scp .*(\.env|docker-compose\.yml)"$' .github/workflows/deploy.yml
check "deploy.yml sends start.sh" grep -q 'cat deploy/start.sh' .github/workflows/deploy.yml

if command -v shellcheck >/dev/null; then
  check "shellcheck" shellcheck -e SC2154 deploy/start.sh deploy/test.sh
elif [ -n "${CI:-}" ]; then
  echo "FAIL shellcheck is missing"
  fails=$((fails + 1))
fi

[ "$fails" = 0 ] && echo "deploy tests passed" || echo "$fails deploy checks failed"
[ "$fails" = 0 ]
