#!/usr/bin/env bash
# firewall.sh apply   loads nftables.conf; after 3 minutes the rules of before come back
# firewall.sh keep    after a new SSH login worked: stops that and keeps the rules
# As root, on the server.
set -euo pipefail
rules=$(dirname "$(readlink -f "$0")")/nftables.conf
undo=tasky-firewall-undo
new=/run/tasky-firewall-new.nft

case "${1:-}" in
apply)
	ports=$(sshd -T | awk '$1 == "port" { print $2 }')
	if [ "$ports" != 22 ]; then
		echo "SSH is not on port 22 alone. Change 'tcp dport 22' in nftables.conf first, and this check." >&2
		exit 1
	fi
	nft -c -f "$rules"
	# What is loaded now, to load again. A file of its own each time: an undo that
	# waits already must not be changed by a second 'apply', which fails below.
	old=$(mktemp /run/$undo.XXXXXX)
	printf 'table inet tasky\ndelete table inet tasky\n' >"$old"
	tables=$(nft list tables)
	if grep -qx 'table inet tasky' <<<"$tables"; then nft list table inet tasky >>"$old"; fi
	systemd-run --collect --unit="$undo" --on-active=180 --timer-property=AccuracySec=1s "$(command -v nft)" -f "$old"
	# 'keep' saves what was tried, even if nftables.conf changes meanwhile.
	cp "$rules" "$new"
	nft -f "$new"
	echo "Loaded. Within 3 minutes: log in over SSH in a NEW terminal, then run '$0 keep' there."
	;;
keep)
	if ! systemctl is-active --quiet "$undo.timer"; then
		echo "Nothing to keep: the undo has run already, or 'apply' was not run. Run 'apply' again." >&2
		exit 1
	fi
	systemctl stop "$undo.timer"
	# Again, in case the undo ran just before the stop.
	nft -f "$new"
	[ -e /etc/nftables.conf.orig ] || [ ! -e /etc/nftables.conf ] || cp -p /etc/nftables.conf /etc/nftables.conf.orig
	install -m 0755 "$new" /etc/nftables.conf
	systemctl enable nftables
	echo "Kept. The rules are loaded again at every start."
	;;
*)
	echo "usage: $0 apply|keep" >&2
	exit 2
	;;
esac
