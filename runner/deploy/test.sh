#!/usr/bin/env bash
# Checks the server files. For CI: a throwaway Ubuntu with sudo, never a server.
# It adds the user tasky, writes /etc/nftables.conf, and loads the firewall in
# network namespaces of its own.
set -euo pipefail
[ "${CI:-}" = true ] || { echo "test.sh changes the machine it runs on: for CI only" >&2; exit 1; }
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

sudo apparmor_parser -Q -K apparmor-bwrap
sudo nft -c -f nftables.conf

ns=tasky-test
peer=tasky-test-peer
tmp=$(mktemp -d)
in_ns() { sudo ip netns exec "$ns" "$@"; }
cleanup() {
	for n in "$ns" "$peer"; do sudo ip netns pids "$n" | xargs -r sudo kill; done
	sudo ip netns del "$ns"
	sudo ip netns del "$peer"
	rm -rf "$tmp"
}
sudo ip netns add "$ns"
sudo ip netns add "$peer"
trap cleanup EXIT

# firewall.sh, with stand-ins for what would reach outside the namespace. The
# stand-in for systemd-run only notes the undo, and 'undo' below runs it.
mkdir "$tmp/bin" "$tmp/other"
cat >"$tmp/bin/systemd-run" <<STUB
#!/bin/sh
[ ! -e $tmp/undo ] || exit 1
while case \$1 in --*) true ;; *) false ;; esac; do shift; done
echo "\$@" >$tmp/undo
STUB
cat >"$tmp/bin/systemctl" <<STUB
#!/bin/sh
case \$1 in
is-active) [ -e $tmp/undo ] ;;
stop) rm -f $tmp/undo ;;
esac
STUB
printf '#!/bin/sh\necho port 22\n' >"$tmp/bin/sshd"
chmod +x "$tmp"/bin/*
firewall() { in_ns env "PATH=$tmp/bin:$PATH" "$@"; }
undo() {
	local command
	read -ra command <"$tmp/undo"
	in_ns "${command[@]}"
	rm -f "$tmp/undo"
}
loaded() { in_ns nft -s list ruleset; }
fail() { echo "$1"; exit 1; }

# A first 'apply' that is not kept leaves no rules.
firewall ./firewall.sh apply
grep -q 'dport 22' <<<"$(loaded)" || fail "apply loaded nothing"
undo
[ -z "$(loaded)" ] || fail "the undo left rules"

# Kept, then changed rules that are not kept: the kept ones come back.
firewall ./firewall.sh apply
firewall ./firewall.sh keep
cmp nftables.conf /etc/nftables.conf || fail "keep did not save the rules"
kept=$(loaded)
cp firewall.sh "$tmp/other/"
sed 's/tcp dport 22 accept/tcp dport 2222 accept/' nftables.conf >"$tmp/other/nftables.conf"
firewall "$tmp/other/firewall.sh" apply
grep -q 'dport 2222' <<<"$(loaded)" || fail "the second apply loaded nothing"
if firewall ./firewall.sh apply; then fail "apply ran while an undo waited"; fi
undo
[ "$(loaded)" = "$kept" ] || fail "the undo did not restore the rules of before"
if firewall ./firewall.sh keep; then fail "keep worked after the undo"; fi

# What the loaded rules let through.
ipv6=
if [ -e /proc/net/if_inet6 ]; then ipv6=1; fi
in_ns ip link set lo up
in_ns ip link add d0 type dummy
in_ns ip addr add 10.0.0.2/24 dev d0
in_ns ip link set d0 up
# A public address of its own: only 'fib daddr type local' refuses this one.
in_ns ip addr add 192.0.2.2/32 dev d0
in_ns ip route add default dev d0
sudo ip link add v0 netns "$ns" type veth peer name v1 netns "$peer"
in_ns ip addr add 10.9.0.1/24 dev v0
in_ns ip link set v0 up
sudo ip netns exec "$peer" ip addr add 10.9.0.2/24 dev v1
sudo ip netns exec "$peer" ip link set v1 up
sudo ip netns exec "$peer" ip link set lo up
if [ "$ipv6" ]; then
	in_ns ip addr add fd00::2/64 dev d0 nodad
	in_ns ip -6 route add default dev d0
	in_ns ip addr add 2001:db8::2/128 dev d0 nodad
fi
# listen <port> <address>. '::' takes IPv4 too.
listen() {
	in_ns python3 -m http.server "$1" --bind "$2" >/dev/null 2>&1 &
}
all=0.0.0.0
if [ "$ipv6" ]; then all=::; fi
listen 8000 "$all"
listen 40000 "$all"
listen 32767 "$all"
listen 61000 "$all"
listen 22 0.0.0.0
listen 53 127.0.0.53
sudo ip netns exec "$peer" python3 -m http.server 8000 --bind 10.9.0.2 >/dev/null 2>&1 &
sudo ip netns exec "$peer" curl -sS -o /dev/null --noproxy '*' --retry 10 --retry-connrefused http://10.9.0.2:8000/
# DNS is mostly UDP: something that answers there, and a question to it.
in_ns python3 -c 'import socket
s = socket.socket(type=socket.SOCK_DGRAM)
s.bind(("127.0.0.53", 53))
while True:
    s.sendto(*s.recvfrom(64))' &
ask='import socket
s = socket.socket(type=socket.SOCK_DGRAM)
s.settimeout(1)
s.connect(("127.0.0.53", 53))
s.send(b"?")
s.recv(64)'
for url in http://127.0.0.1:8000/ http://127.0.0.1:40000/ http://127.0.0.2:40000/ http://127.0.0.1:32767/ http://127.0.0.1:61000/ http://127.0.0.1:22/ http://127.0.0.53:53/; do
	in_ns curl -sS -o /dev/null --noproxy '*' --retry 10 --retry-connrefused "$url"
done

# expect <curl's exit code> <namespace> <user> <url>: 7 is refused at once, 28 gets no answer.
expect() {
	local code=0
	sudo ip netns exec "$2" runuser -u "$3" -- curl -s -o /dev/null --noproxy '*' --max-time 3 "$4" || code=$?
	[ "$code" = "$1" ] || fail "$2: $3 -> $4: exit $code, expected $1"
}
expect 0 "$ns" root http://127.0.0.1:8000/
expect 0 "$ns" tasky http://127.0.0.53:53/
udp=
for _ in 1 2 3 4 5; do
	if in_ns python3 -c "$ask" 2>/dev/null; then udp=1; break; fi
	sleep 1
done
[ "$udp" ] || fail "no answer over UDP on 127.0.0.53, also not for root"
in_ns runuser -u tasky -- python3 -c "$ask" || fail "tasky gets no DNS over UDP"
expect 7 "$ns" tasky http://127.0.0.1:8000/
expect 7 "$ns" tasky http://10.0.0.2:8000/
# The range of the sandbox's proxy: by 127.0.0.1 only.
expect 0 "$ns" tasky http://127.0.0.1:40000/
expect 7 "$ns" tasky http://127.0.0.1:32767/
expect 7 "$ns" tasky http://127.0.0.1:61000/
expect 7 "$ns" tasky http://127.0.0.2:40000/
expect 7 "$ns" tasky http://10.0.0.2:40000/
expect 7 "$ns" tasky http://192.0.2.2:40000/
expect 0 "$ns" root http://192.0.2.2:8000/
expect 7 "$ns" tasky http://192.0.2.2:8000/
# Without their rule these would leave by d0 and get no answer (28).
for address in 10.0.0.1 100.64.0.1 169.254.169.254 172.16.0.1 192.0.0.1 192.168.0.1 198.18.0.1; do
	expect 7 "$ns" tasky "http://$address/"
done
expect 28 "$ns" root http://10.0.0.1/
expect 28 "$ns" tasky http://192.0.2.1/
# From outside: SSH's port only.
expect 0 "$peer" root http://10.9.0.1:22/
expect 28 "$peer" root http://10.9.0.1:8000/
# And answers to what the server asked for come back in.
expect 0 "$ns" root http://10.9.0.2:8000/
if [ "$ipv6" ]; then
	expect 0 "$ns" root "http://[::1]:8000/"
	expect 7 "$ns" tasky "http://[::1]:8000/"
	expect 0 "$ns" root "http://[::1]:40000/"
	expect 7 "$ns" tasky "http://[::1]:40000/"
	expect 7 "$ns" tasky "http://[fd00::2]:8000/"
	expect 7 "$ns" tasky "http://[2001:db8::2]:8000/"
	for address in fd00::1 fec0::1 64:ff9b::1 64:ff9b:1::1; do
		expect 7 "$ns" tasky "http://[$address]/"
	done
	expect 28 "$ns" root "http://[fd00::1]/"
	expect 28 "$ns" tasky "http://[2001:db8::1]/"
else
	echo "no IPv6 here: its rules were not tried"
fi
echo "server files: OK"
