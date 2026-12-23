#!/usr/bin/env bash
# update.sh <commit>: puts this commit of the runner into service. As tasky.
# Running runs pause and go on afterwards.
set -euo pipefail
if [ $# != 1 ] || [ "$(id -u)" = 0 ]; then
	echo "usage, as the user tasky: update.sh <commit>" >&2
	exit 2
fi
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}

# Without these, runs fail. The second line also needs the AppArmor profile.
for c in zip socat; do command -v "$c" >/dev/null || { echo "$c must be installed" >&2; exit 1; }; done
bwrap --ro-bind / / --unshare-net true || { echo "bubblewrap does not work: see 'Server setup' in runner/README.md" >&2; exit 1; }

cd "$HOME/runner/app"
git fetch origin
git checkout --detach "$1"
pnpm install --frozen-lockfile
pnpm --dir runner install --frozen-lockfile

install -D -m 0644 -t "$HOME/.config/systemd/user" runner/deploy/tasky-runner.service runner/deploy/tasky-runs.slice
systemctl --user daemon-reload
systemctl --user enable tasky-runner
# After systemd gave up, it refuses a restart without this.
systemctl --user reset-failed tasky-runner 2>/dev/null || true
systemctl --user restart tasky-runner
# The runner stops by itself at once where its settings are wrong.
sleep 3
systemctl --user status tasky-runner --no-pager
