#!/usr/bin/env bash
# Tests the host's part of a deploy: deploy.yml's two steps that reach the host
# and deploy/start.sh, with stand-ins for ssh, scp and docker. No server, no Docker.
set -uo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fails=0
case $(uname -s) in MINGW* | MSYS*) windows=1 ;; *) windows= ;; esac
real_timeout=$(command -v timeout)
real_flock=$(command -v flock)

mkdir "$tmp/bin"
# docker: logs each call with the image in .env. BAD, SLOW, HANG: images that
# don't get healthy, take SLOW_S seconds, never answer. FAIL: a word of a call
# that fails. Like the real one, it fails when nobody takes its output.
cat >"$tmp/bin/docker" <<'STUB'
#!/bin/sh
img=$(sed -n 's/^APP_IMAGE=//p' .env)
echo "$img: $*" >>calls
case "$*" in login* | "compose run"* | "compose exec"*) cat >/dev/null ;; esac
case "$*" in *pg_dump*) echo "umask $(umask)" >>calls ;; esac
if [ -n "${LEAVE:-}" ]; then case "$*" in logout*) sleep 6 >/dev/null 2>&1 & ;; esac; fi
if [ -n "${FAIL:-}" ]; then case "$*" in *"$FAIL"*) exit 1 ;; esac; fi
case "$*" in
  "compose ps") echo table || exit 1 ;;
  *" up "*)
    echo "progress $img" >&2 || exit 1
    case "$*" in *"--remove-orphans app")
      case " ${SLOW:-} " in *" $img "*) sleep "$SLOW_S" ;; esac
      case " ${HANG:-} " in *" $img "*) exec sleep 8 ;; esac
      case " ${BAD:-} " in *" $img "*) exit 1 ;; esac ;;
    esac
    for last; do :; done
    echo "$img: $last" >>healthy ;;
esac
exit 0
STUB
# ssh: runs the command here. CUT: the other end of its output is gone.
cat >"$tmp/bin/ssh" <<STUB
#!/usr/bin/env bash
[ "\$(command -v docker)" = "$tmp/bin/docker" ] || exit 99
if [ -n "\${CUT:-}" ] && [[ \$2 == *"bash -s" ]]; then
  exec 3> >(:)
  wait \$!
  exec env --default-signal=PIPE bash -c "\$2" >&3 2>&3
fi
exec bash -c "\$2"
STUB
cat >"$tmp/bin/scp" <<'STUB'
#!/bin/sh
exec cp "$1" "${2#*:}"
STUB
# timeout and flock: log the limit the script asks for, and shorten it.
cat >"$tmp/bin/timeout" <<STUB
#!/bin/sh
echo "timeout \$1" >>calls
shift
exec "$real_timeout" "\${LIMIT:-20}" "\$@"
STUB
if [ -n "$real_flock" ]; then
  cat >"$tmp/bin/flock" <<STUB
#!/bin/sh
[ "\$1" = -w ] || exec "$real_flock" "\$@"
echo "flock -w \$2" >>calls
shift 2
exec "$real_flock" -w "\${WAIT:-20}" "\$@"
STUB
elif [ -n "$windows" ]; then
  cat >"$tmp/bin/flock" <<'STUB'
#!/bin/sh
[ "$1" != -w ] || echo "flock -w $2" >>calls
STUB
else
  echo "FAIL flock is missing"
  exit 1
fi
chmod +x "$tmp"/bin/*
export PATH="$tmp/bin:$PATH"
for c in docker ssh scp; do
  [ "$(command -v "$c")" = "$tmp/bin/$c" ] || { echo "STOP: $c is not the stand-in"; exit 1; }
done

# A second line in every .env, with what a shell would change if it isn't quoted.
odd=$'\nODD=\'"$HOME `id` \\'

step() { # <name>: the script of that step in deploy.yml
  awk -v name="      - name: $1" '
    $0 == name { s = 1; next }
    s && /^      - name:/ { exit }
    r { sub(/^          /, ""); print }
    s && /^        run: \|/ { r = 1 }' "$root/.github/workflows/deploy.yml"
}
# new_host <name> [running image]: a deploy folder on the host.
new_host() {
  host=$tmp/$1
  mkdir "$host" && cd "$host" || exit 1
  if [ -n "${2:-}" ]; then
    (umask 077 && echo "APP_IMAGE=$2$odd" >.env)
    echo "compose $2" >docker-compose.yml
  fi
}
deploy() { # <image> [VAR=value...]: a runner that deploys it to $host
  local image=$1 run s
  shift
  run=$(mktemp -d "$tmp/run.XXXXXX")
  mkdir "$run/deploy"
  cp "$root/deploy/start.sh" "$run/deploy/"
  echo "compose $image" >"$run/deploy/docker-compose.yml"
  (umask 077 && echo "APP_IMAGE=$image$odd" >"$run/deploy.env")
  out=$(cd "$run" || exit 1
    for s in 'Copy files' 'Pull, migrate, start'; do
      [[ $s == 'Copy files' || " $* " != *" NO_SCRIPT=1 "* ]] || rm deploy/start.sh
      env DEPLOY_TARGET=u@host DEPLOY_PATH="$host" GHCR_TOKEN=t GHCR_USER=u CREATORS='A@b.c' "$@" \
        bash -e -c "$(step "$s")" 2>&1 || exit
    done)
  code=$?
}
check() { # <what> <command...>
  local what=$1
  shift
  "$@" || { echo "FAIL $case_name: $what"; fails=$((fails + 1)); }
}
said() { grep -qF -- "$1" <<<"$out"; }
called() { grep -qF -- "$1" calls 2>/dev/null; }
not() { ! "$@"; }
runs() { [ "$(cat .env)" = "APP_IMAGE=$1$odd" ] && [ "$(cat docker-compose.yml)" = "compose $1" ]; }
one_copy() (
  shopt -s nullglob
  set -- .env* docker-compose.yml* up.log*
  [ $# = 2 ]
)
mode() { stat -c %a "$@"; }

case_name=healthy
new_host healthy old
deploy new
check "succeeds" [ "$code" = 0 ]
check "the new files are in place" runs new
check "nothing kept or left over" one_copy
check "no error is printed" not said "::error::"
check "the start's output is shown" said "progress new"
check "these calls, in this order" diff - calls <<'CALLS'
flock -w 660
new: login ghcr.io -u u --password-stdin
new: compose --profile backup pull --quiet app backup
new: logout ghcr.io
timeout 300
new: compose up -d --wait db minio
new: compose exec -T db pg_dump -U tasky -d tasky -Fc
umask 0077
new: compose exec -T db pg_restore --list
new: compose run --rm -T --no-deps app node dist/db/migrate.js
new: compose exec -T db psql -U tasky -d tasky -v ON_ERROR_STOP=1 -q -v emails=a@b.c
timeout 300
new: compose up -d --wait --remove-orphans app
new: image prune -f
new: compose ps
CALLS
[ -n "$windows" ] || check "settings and dump are private" [ "$(mode .env backups/*.dump | tr '\n' ' ')" = "600 600 " ]

case_name="not healthy"
new_host unhealthy old
before=$(mode .env)
deploy new BAD=new
check "the job fails" [ "$code" != 0 ]
check "the old files are back" runs old
check "one copy of each" one_copy
check "same rights" [ "$(mode .env)" = "$before" ]
check "the old image is started and waited for" called "old: compose up -d --wait --remove-orphans app"
check "the start's output is shown" said "progress new"
check "says so" said "::error::The deploy failed. The previous version runs again."

case_name="failed migration"
new_host migration old
deploy new FAIL=migrate.js
check "the job fails" [ "$code" != 0 ]
check "the old files are back" runs old
check "the app is never started or stopped" not called "--remove-orphans app"
check "says so" said "::error::The deploy failed before the new version started. The running app was not touched."

case_name="failed pull"
new_host pull old
deploy new FAIL=pull
check "the old files are back" runs old
check "the app is never started" not called "--remove-orphans app"

case_name="first deploy"
new_host first
deploy new BAD=new
check "the job fails" [ "$code" != 0 ]
check "says there is nothing to go back to" said "::error::The deploy failed. There is no previous version to bring back."
check "started once" [ "$(grep -c -- '--remove-orphans app' calls)" = 1 ]

case_name="bringing back fails"
new_host both old
deploy new BAD="new old"
check "the job fails" [ "$code" != 0 ]
check "the old files are back" runs old
check "says it plainly" said "::error::The deploy failed, and bringing the previous version back failed too."
check "doesn't claim it runs" not said "runs again"

case_name="database doesn't start"
new_host db old
deploy new FAIL="db minio"
check "the old files are back" runs old
check "names what didn't start" said "the database or bucket didn't start again"
check "doesn't blame the app" not said "bringing the previous version back failed"

case_name="after a deploy that was cut off"
new_host cut half
(umask 077 && echo "APP_IMAGE=old$odd" >.env.old)
echo "compose old" >docker-compose.yml.old
deploy new BAD=new
check "goes back to the last healthy one, not the half-deployed one" runs old
check "one copy of each" one_copy

case_name="start never answers"
new_host hang old
deploy new HANG=new LIMIT=3
check "the job fails" [ "$code" != 0 ]
check "the old files are back" runs old

case_name="connection cut, not healthy"
new_host cut_bad old
deploy new CUT=1 BAD=new
check "fails with the failure's own code" [ "$code" = 1 ]
check "the old files are back" runs old
check "the old app is healthy again" grep -qx "old: app" healthy
check "one copy of each" one_copy

case_name="connection cut, healthy"
new_host cut_good old
deploy new CUT=1
check "the new files stay" runs new
check "nothing kept or left over" one_copy
check "the old version is not started" not called "old: compose up"

case_name="CREATOR_EMAILS refused"
new_host creators old
deploy new CREATORS='a@b.c;x'
check "the job fails" [ "$code" != 0 ]
check "the host is as it was" runs old
check "no second copy on the host" one_copy

case_name="start.sh missing"
new_host no_script old
deploy new NO_SCRIPT=1
check "the job fails" [ "$code" != 0 ]
check "the host is as it was" runs old

if [ -n "$windows" ]; then
  echo "skipped on Windows (no flock, no file modes): overlapping deploys, held lock, leftover process, rights of .env and dump"
else
  case_name="two deploys at once"
  new_host overlap old
  deploy new BAD=new SLOW=new SLOW_S=3 &
  first=$!
  sleep 1
  deploy newer SLOW=newer SLOW_S=4
  check "the second succeeds" [ "$code" = 0 ]
  wait "$first"
  check "the second one's version runs" runs newer
  check "one copy of each" one_copy

  case_name="another deploy holds the lock"
  new_host held old
  echo kept >.env.old
  exec 8<.
  "$real_flock" 8
  deploy new WAIT=1
  exec 8<&-
  check "the job fails" [ "$code" != 0 ]
  check "says why" said "::error::Another deploy is still running on the server. Nothing was changed."
  check "nothing changed" runs old
  check "what the other one kept stays" [ "$(cat .env.old)" = kept ]
  check "docker is not called" not called "compose"

  for bad in none new; do
    case_name="process left behind (BAD=$bad)"
    new_host "left_$bad" old
    deploy new LEAVE=1 BAD="$bad"
    check "the lock is free again" "$real_flock" -n . true
  done
fi

case_name=shellcheck
cd "$root" || exit 1
if command -v shellcheck >/dev/null; then
  check "clean" shellcheck -e SC2154 deploy/start.sh deploy/test.sh
elif [ -n "${CI:-}" ]; then
  echo "FAIL shellcheck is missing"
  fails=$((fails + 1))
fi

[ "$fails" = 0 ] && echo "deploy tests passed" || echo "$fails deploy checks failed"
[ "$fails" = 0 ]
