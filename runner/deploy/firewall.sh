#!/usr/bin/env bash
# firewall.sh apply   loads nftables.conf, and removes it again after 3 minutes
# firewall.sh keep    after a new SSH login worked: stops that and keeps the rules
# As root, on the server.
set -euo pipefail
rules=$(dirname "$(readlink -f "$0")")/nftables.conf
undo=tasky-firewall-undo

case "${1:-}" in
apply)
	ports=$(sshd -T | awk '$1 == "port" { print $2 }')
	if [ "$ports" != 22 ]; then
		echo "SSH is not on port 22 alone. Change 'tcp dport 22' in nftables.conf first, and this check." >&2
		exit 1
	fi
	nft -c -f "$rules"
	systemd-run --unit="$undo" --on-active=180 "$(command -v nft)" delete table inet tasky
	nft -f "$rules"
	echo "Loaded. Within 3 minutes: log in over SSH in a NEW terminal, then run '$0 keep' there."
	;;
keep)
	if ! systemctl is-active --quiet "$undo.timer"; then
		echo "Nothing to keep: the undo has run already, or 'apply' was not run. Run 'apply' again." >&2
		exit 1
	fi
	systemctl stop "$undo.timer"
	[ -e /etc/nftables.conf.orig ] || [ ! -e /etc/nftables.conf ] || cp -p /etc/nftables.conf /etc/nftables.conf.orig
	install -m 0755 "$rules" /etc/nftables.conf
	systemctl enable nftables
	echo "Kept. The rules are loaded again at every start."
	;;
*)
	echo "usage: $0 apply|keep" >&2
	exit 2
	;;
esac
