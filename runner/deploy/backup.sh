#!/usr/bin/env bash
# The nightly backup of the task folders and Claude's sessions, without the login.
# Runs as root: install it as /usr/local/sbin/tasky-backup, owned by root. The
# repository and its keys come from /etc/tasky-backup.env (tasky-backup.service).
set -euo pipefail
: "${RESTIC_REPOSITORY:?}" "${RESTIC_PASSWORD:?}"

# A killed backup leaves its lock behind. This removes stale locks only.
restic unlock
# Installed packages and each task's package store can be fetched again.
restic backup /home/tasky/projects /home/tasky/.claude --exclude '.credentials.json*' --exclude node_modules --exclude '/home/tasky/projects/*/tasks/*/tmp/store'
restic forget --keep-daily 14 --prune
