#!/usr/bin/env bash
# Checks the server files. For CI: a throwaway Ubuntu with sudo, never a server.
# It adds the user tasky, and loads the firewall in a network namespace of its own.
set -euo pipefail
cd "$(dirname "$0")"

shellcheck ./*.sh

id tasky >/dev/null 2>&1 || sudo useradd --system tasky
command -v nft >/dev/null || { sudo apt-get update && sudo apt-get install -y nftables; }
[ -x /usr/bin/node ] || sudo ln -s "$(command -v node)" /usr/bin/node
sudo install -m 0755 backup.sh /usr/local/sbin/tasky-backup

# Some mistakes are only printed, so any line about our files fails.
verify() {
	local out
	out=$(systemd-analyze "$@" 2>&1) || { echo "$out"; exit 1; }
	echo "$out"
	if grep -q tasky <<<"$out"; then exit 1; fi
}
verify --user verify --recursive-errors=no ./tasky-runner.service ./tasky-runs.slice
verify verify --recursive-errors=no ./tasky-backup.service ./tasky-backup.timer

sudo nft -c -f nftables.conf

ns=tasky-test
in_ns() { sudo ip netns exec "$ns" "$@"; }
sudo ip netns add "$ns"
trap 'sudo ip netns pids "$ns" | xargs -r sudo kill; sudo ip netns del "$ns"' EXIT
in_ns ip link set lo up
in_ns ip link add d0 type dummy
in_ns ip addr add 10.0.0.2/24 dev d0
in_ns ip link set d0 up
in_ns ip route add default dev d0
in_ns python3 -m http.server 8000 >/dev/null 2>&1 &
in_ns curl -sS -o /dev/null --retry 10 --retry-connrefused http://127.0.0.1:8000/
in_ns nft -f nftables.conf

# expect <curl's exit code> <user> <url>: 7 is refused at once, 28 is let out and never answered.
expect() {
	local code=0
	in_ns runuser -u "$2" -- curl -s -o /dev/null --max-time 3 "$3" || code=$?
	[ "$code" = "$1" ] || { echo "$2 -> $3: exit $code, expected $1"; exit 1; }
}
expect 0 root http://127.0.0.1:8000/
expect 7 tasky http://127.0.0.1:8000/
expect 7 tasky http://10.0.0.2:8000/
expect 7 tasky http://10.0.0.1/
expect 7 tasky http://169.254.169.254/
expect 28 root http://10.0.0.1/
expect 28 tasky http://192.0.2.1/
echo "server files: OK"
