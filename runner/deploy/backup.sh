#!/usr/bin/env bash
# The nightly backup of the task folders and Claude's sessions, without the login.
# Runs as root: install it as /usr/local/sbin/tasky-backup, owned by root. The
# repository and its keys come from /etc/tasky-backup.env (tasky-backup.service).
set -euo pipefail
: "${RESTIC_REPOSITORY:?}" "${RESTIC_PASSWORD:?}"

restic backup /home/tasky/projects /home/tasky/.claude --exclude .credentials.json
restic forget --keep-daily 14 --prune
