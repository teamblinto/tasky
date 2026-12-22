#!/bin/sh
# Nightly copy to another provider (R2): a pg_dump (custom format) under
# postgres/, then the uploaded files under files/. Needs:
#   DATABASE_URL                                  prod DB (internal URL)
#   BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET          R2 endpoint and backup bucket
#   BACKUP_S3_KEY, BACKUP_S3_SECRET               an R2 token scoped to that bucket
#   FILES_S3_ENDPOINT, _BUCKET, _KEY, _SECRET     the files bucket; no endpoint, no files
# Never prints the URL or keys. Exits non-zero on any failure so the run
# shows as failed. With arguments it runs them instead, with the aws and
# rclone settings below in place (restoring, docs/deploy.md).
set -eu

missing=
for v in DATABASE_URL BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET BACKUP_S3_KEY BACKUP_S3_SECRET; do
  eval "[ -n \"\${$v:-}\" ]" || missing="$missing $v"
done
[ -z "$missing" ] || { echo "backup not run, not set:$missing" >&2; exit 1; }

export AWS_ACCESS_KEY_ID="$BACKUP_S3_KEY" AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET" AWS_DEFAULT_REGION=auto
# rclone takes its two remotes from the environment; there is no config file.
if [ -n "${FILES_S3_ENDPOINT:-}" ]; then
  : "${FILES_S3_BUCKET:?}" "${FILES_S3_KEY:?}" "${FILES_S3_SECRET:?}"
  export RCLONE_CONFIG=/dev/null
  export RCLONE_CONFIG_SRC_TYPE=s3 RCLONE_CONFIG_SRC_PROVIDER=Other RCLONE_CONFIG_SRC_REGION=auto \
    RCLONE_CONFIG_SRC_ENDPOINT="$FILES_S3_ENDPOINT" RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$FILES_S3_KEY" \
    RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$FILES_S3_SECRET" RCLONE_CONFIG_SRC_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_DST_TYPE=s3 RCLONE_CONFIG_DST_PROVIDER=Cloudflare RCLONE_CONFIG_DST_REGION=auto \
    RCLONE_CONFIG_DST_ENDPOINT="$BACKUP_S3_ENDPOINT" RCLONE_CONFIG_DST_ACCESS_KEY_ID="$BACKUP_S3_KEY" \
    RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET" RCLONE_CONFIG_DST_NO_CHECK_BUCKET=true
fi
[ $# -eq 0 ] || exec "$@"

# pg_dump's arguments show in the host's process list, so the password moves
# from the URL to PGPASSWORD (percent-decoded).
url=$DATABASE_URL
rest=${url#*://}
authority=${rest%%/*}
case $authority in
*:*@*)
  userinfo=${authority%@*}
  url=${url%%://*}://${userinfo%%:*}@${authority##*@}${rest#"$authority"}
  PGPASSWORD=$(printf '%b' "$(printf '%s' "${userinfo#*:}" | sed 's/\\/\\\\/g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g')")
  export PGPASSWORD
  ;;
esac

started=$(date +%s)
# A file, not a pipe: the AWS CLI skips named pipes, and only a finished dump
# that pg_restore can read is uploaded.
file=$(mktemp)
trap 'rm -f "$file"' EXIT
trap 'exit 1' INT TERM
pg_dump --format=custom --compress=6 --no-owner --no-privileges --dbname="$url" >"$file"
pg_restore --list "$file" >/dev/null
# The random end keeps two runs in one second from sharing a name.
key="postgres/tasky-$(date -u +%Y-%m-%dT%H%M%SZ)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n').dump"
aws s3 cp "$file" "s3://$BACKUP_S3_BUCKET/$key" --endpoint-url "$BACKUP_S3_ENDPOINT" --only-show-errors
echo "{\"level\":\"info\",\"msg\":\"backup uploaded\",\"key\":\"$key\",\"seconds\":$(($(date +%s) - started))}"

[ -n "${FILES_S3_ENDPOINT:-}" ] || exit 0
# copy, never sync, so a deletion is never copied; --immutable fails the run
# rather than replace a file that is already backed up.
rclone copy "src:$FILES_S3_BUCKET" "dst:$BACKUP_S3_BUCKET/files" --immutable --checksum
echo "{\"level\":\"info\",\"msg\":\"files copied\",\"seconds\":$(($(date +%s) - started))}"
