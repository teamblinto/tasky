#!/bin/sh
# Backup and restore against the local Postgres and MinIO. From the repo root:
#   docker compose up -d && sh ops/backup/test.sh [database]
# Reads <database> (default tasky_test, migrated), restores into
# <database>_restore, and removes that and its own buckets afterwards.
# SRC_BUCKET=<name> backs that bucket up instead of a made-up one.
set -eu
export MSYS_NO_PATHCONV=1 # Git Bash on Windows

db=${1:-tasky_test}
restore=${db}_restore
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-tasky}" # the main checkout's stack, also from a worktree
image=tasky-backup-test
id=bk$(date +%s)
dst=$id-backup back=$id-back src=${SRC_BUCKET:-$id-files}
tmp=$(mktemp -d)

export DATABASE_URL="postgres://tasky:tasky@postgres:5432/$db"
export BACKUP_S3_ENDPOINT=http://minio:9000 BACKUP_S3_BUCKET="$dst" BACKUP_S3_KEY=tasky BACKUP_S3_SECRET=tasky-minio-dev
export FILES_S3_ENDPOINT=http://minio:9000 FILES_S3_BUCKET="$src" FILES_S3_KEY=tasky FILES_S3_SECRET=tasky-minio-dev
export AWS_ACCESS_KEY_ID=tasky AWS_SECRET_ACCESS_KEY=tasky-minio-dev AWS_DEFAULT_REGION=auto

# -e NAME passes the value without putting it in the arguments.
box() {
  docker run --rm -i --network "${COMPOSE_PROJECT_NAME}_default" \
    -e DATABASE_URL -e BACKUP_S3_ENDPOINT -e BACKUP_S3_BUCKET -e BACKUP_S3_KEY -e BACKUP_S3_SECRET \
    -e FILES_S3_ENDPOINT -e FILES_S3_BUCKET -e FILES_S3_KEY -e FILES_S3_SECRET \
    -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY -e AWS_DEFAULT_REGION "$@"
}
backup() { box "$image" "$@" </dev/null; }
s3() { box --entrypoint aws "$image" s3 "$@" --endpoint-url "$BACKUP_S3_ENDPOINT"; }
dumps() { s3 ls "s3://$dst/postgres/" </dev/null | awk '{print $4}'; }
pg() { docker compose exec -T postgres "$@"; }
# Every row and sequence value, in a fixed order.
rows() { pg pg_dump -U tasky -d "$1" --data-only --inserts </dev/null | grep -E '^(INSERT|SELECT pg_catalog.setval)' | sort; }
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }

cleanup() {
  pg dropdb -U tasky --if-exists "$restore" </dev/null || true
  for b in "$dst" "$back" "$id-files"; do s3 rb "s3://$b" --force </dev/null >/dev/null 2>&1 || true; done
  rm -rf "$tmp"
}
trap cleanup EXIT

# The backup has no use for the other products on the shared proxy-network.
nets=$(APP_IMAGE=x APP_HOST=x BETTER_AUTH_SECRET=x POSTGRES_PASSWORD=x S3_SECRET=x \
  docker compose -f deploy/docker-compose.yml --profile backup config --format json |
  node -e 'console.log(Object.keys(JSON.parse(require("fs").readFileSync(0)).services.backup.networks).sort().join())')
[ "$nets" = egress,internal ] || fail "backup is on: $nets"
ok "the backup joins only internal and egress"
docker build -q -t "$image" ops/backup >/dev/null
s3 mb "s3://$dst" </dev/null >/dev/null
s3 mb "s3://$back" </dev/null >/dev/null
if [ -z "${SRC_BUCKET:-}" ]; then
  s3 mb "s3://$src" </dev/null >/dev/null
  echo one | s3 cp - "s3://$src/ws/w1/f1" --content-type text/plain
  head -c 9000000 /dev/urandom | s3 cp - "s3://$src/ws/w1/f2" # multipart
fi

out=$(BACKUP_S3_BUCKET='' BACKUP_S3_SECRET='' backup 2>&1) && fail "ran without settings"
echo "$out" | grep -q 'not set: BACKUP_S3_BUCKET BACKUP_S3_SECRET' || fail "unclear message: $out"
ok "empty settings stop it with a clear message"

DATABASE_URL="postgres://tasky:wrong@postgres:5432/$db" backup >/dev/null 2>&1 && fail "wrong password exited 0"
DATABASE_URL="postgres://tasky:tasky@postgres:5432/no_such_db" backup >/dev/null 2>&1 && fail "wrong database exited 0"
[ -z "$(dumps)" ] || fail "a failed dump was uploaded"
ok "a wrong DATABASE_URL uploads nothing"

BACKUP_S3_SECRET=wrong-secret backup >/dev/null 2>&1 && fail "a refused upload exited 0"
BACKUP_S3_BUCKET=$id-missing backup >/dev/null 2>&1 && fail "an upload to no bucket exited 0"
ok "a failed upload exits non-zero"

# pg_dump's arguments show in the host's process list, so no password there.
out=$(DATABASE_URL='postgres://u:p%40ss%25w%5Cd@postgres:5432/x' backup sh -c '
  mkdir /tmp/shim
  printf "#!/bin/sh\necho \"ARGS \$*\" >&2\necho \"PW \$PGPASSWORD\" >&2\nexit 1\n" >/tmp/shim/pg_dump
  chmod +x /tmp/shim/pg_dump
  PATH=/tmp/shim:$PATH backup.sh
  echo "status $? left $(ls /tmp | grep -c "^tmp\.")"' 2>&1) || true
args=$(echo "$out" | grep '^ARGS') || fail "pg_dump not reached: $out"
case $args in *p%40ss*|*'p@ss'*) fail "password in pg_dump's arguments" ;; esac
echo "$out" | grep -qF 'PW p@ss%w\d' || fail "password not decoded: $out"
echo "$out" | grep -q 'status 1 left 0' || fail "temporary file left behind: $out"
ok "password stays out of the arguments; the temporary file is removed"

backup || fail "backup failed"
[ "$(dumps | wc -l)" -eq 1 ] || fail "expected one dump"
name=$(dumps)
s3 cp "s3://$dst/postgres/$name" - </dev/null >"$tmp/dump"
pg pg_restore --list <"$tmp/dump" >/dev/null || fail "the uploaded object can't be read"
pg createdb -U tasky "$restore" </dev/null
pg pg_restore -U tasky -d "$restore" --clean --if-exists --no-owner --exit-on-error <"$tmp/dump"
rows "$db" >"$tmp/a"
rows "$restore" >"$tmp/b"
[ -s "$tmp/a" ] || fail "$db has no rows to compare"
cmp -s "$tmp/a" "$tmp/b" || fail "restored rows differ"
ok "restored database matches ($(wc -l <"$tmp/a") rows and sequences)"

# Files: back to an empty bucket the way docs/deploy.md does it, then compare byte for byte.
FILES_S3_BUCKET=$back backup backup.sh sh -c 'rclone copy "dst:$BACKUP_S3_BUCKET/files" "src:$FILES_S3_BUCKET" --immutable --checksum'
backup backup.sh sh -c "rclone check --download src:$src src:$back" || fail "restored files differ"
ok "restored files match ($(s3 ls "s3://$src" --recursive </dev/null | wc -l) objects)"

backup >/dev/null || fail "second backup failed"
[ "$(dumps | wc -l)" -eq 2 ] || fail "the second run replaced the first dump"
ok "a second run adds a dump and replaces none"

if [ -z "${SRC_BUCKET:-}" ]; then
  s3 rm "s3://$src/ws/w1/f2" </dev/null >/dev/null
  echo changed | s3 cp - "s3://$src/ws/w1/f1"
  backup >/dev/null 2>&1 && fail "a changed file exited 0"
  [ "$(s3 cp "s3://$dst/files/ws/w1/f1" - </dev/null)" = one ] || fail "a good backup was overwritten"
  s3 ls "s3://$dst/files/ws/w1/f2" </dev/null >/dev/null || fail "a deletion was copied"
  ok "a changed or deleted file leaves its backup alone, and a change fails the run"
fi

before=$(s3 ls "s3://$dst" --recursive </dev/null | wc -l)
FILES_S3_ENDPOINT='' backup >/dev/null || fail "without FILES_S3_ENDPOINT it failed"
[ "$(s3 ls "s3://$dst" --recursive </dev/null | wc -l)" -eq $((before + 1)) ] || fail "expected only a new dump"
ok "without FILES_S3_ENDPOINT only the database is backed up"
