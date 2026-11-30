#!/bin/sh
# pg_dump (custom format, compressed) streamed to R2. Needs:
#   DATABASE_URL                                  prod DB (internal URL)
#   BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET          R2 endpoint and backup bucket
#   BACKUP_S3_KEY, BACKUP_S3_SECRET               an R2 token scoped to that bucket
# Never prints the URL or keys. Exits non-zero on any failure so the cron
# job shows as failed.
set -eu
: "${DATABASE_URL:?}" "${BACKUP_S3_ENDPOINT:?}" "${BACKUP_S3_BUCKET:?}" "${BACKUP_S3_KEY:?}" "${BACKUP_S3_SECRET:?}"
export AWS_ACCESS_KEY_ID="$BACKUP_S3_KEY" AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET" AWS_DEFAULT_REGION=auto
key="postgres/tasky-$(date -u +%Y-%m-%dT%H%M%SZ).dump"
started=$(date +%s)
# pipefail is not in POSIX sh: pg_dump writes to a fifo so its status is checked.
fifo=$(mktemp -u) && mkfifo "$fifo"
pg_dump --format=custom --compress=6 --no-owner --no-privileges --dbname="$DATABASE_URL" > "$fifo" &
dump_pid=$!
aws s3 cp "$fifo" "s3://$BACKUP_S3_BUCKET/$key" --endpoint-url "$BACKUP_S3_ENDPOINT" --only-show-errors
wait "$dump_pid"
rm -f "$fifo"
echo "{\"level\":\"info\",\"msg\":\"backup uploaded\",\"key\":\"$key\",\"seconds\":$(( $(date +%s) - started ))}"
