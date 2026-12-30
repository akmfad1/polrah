#!/bin/sh
# nuctun control (runs on the router, /etc/nuctun/nuctun-ctl.sh). xray and the client dnsmasq run under procd
# (/etc/init.d/nuctun); this script prepares their config and manages the nft redirect.
#   prepare            generate + test the xray config, write the client dnsmasq config (called by the init script)
#   start|stop         /etc/init.d/nuctun start|stop (stop also removes the redirect)
#   reload             regenerate, then respawn xray with the new config (redirect stays: connections fail closed meanwhile)
#   refresh_set        rebuild direct4, the rules of the line:* lists and the devices of the rules from geoip.dat and the lists (atomic; the redirect never lapses)
#   dns_reload         rewrite the dnsmasq config (new kill switch nftset lines) and respawn it
#   up SCOPE [GUARD]   nft table inet nuctun. SCOPE = a LAN IP (one test device) or `all` (every br-lan client).
#                      GUARD seconds (default 600 for an IP, none for all): the redirect removes itself unless `keep` is run
#   up_when_ready SCOPE   wait for xray, then up SCOPE without guard (init script, uci nuctun.main.redirect)
#   force              a line:* list changed its modem live: refresh_set + the dnsmasq lines
#   both               pin the balancer of dest line:both to the active modem while the others are worse or not trusted yet, or release it (wanfailover calls this)
#   count              add the bypass counters (traffic that skips xray) to a table made without them
#   down | keep | status
D=/tmp/nuctun; SRC=/etc/nuctun/nuctun.json; FORCE=/etc/nuctun/nuctun-force.uc; MARK=0x6e75; RT=998; GEO=/usr/share/v2ray
mkdir -p $D

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

down() {
	[ "$1" != expire ] && alive $D/guard.pid && kill "$(cat $D/guard.pid)" 2>/dev/null
	rm -f $D/guard.pid   # the guard loop also stops by itself when the file is gone
	nft delete table inet nuctun 2>/dev/null
	ip rule del fwmark $MARK lookup $RT 2>/dev/null
	ip route flush table $RT 2>/dev/null
	conntrack -D -s "$(cat $D/dev 2>/dev/null)" >/dev/null 2>&1
	rm -f $D/dev
	return 0
}

# every LAN client but the tunnel server: when its gateway is this router, its connections to the nodes would run in a circle
all_match() { local v=$(uci -q get nucpanel.v2ray.address); echo "iifname \"br-lan\"${v:+ ip saddr != $v}"; }
dev_match() { [ "$(cat $D/dev 2>/dev/null)" = all ] && all_match || echo 'ip saddr @dev4'; }

# ranges sent straight out: geoip:<cc> and plain CIDRs of the lists whose destination is direct, from geoip.dat with geoview.
# IPv4 (plus the private ranges): never redirected. $1 = 6: the only IPv6 ranges the LAN devices may reach.
direct_elems() {
	{
		# rules switched off (off: true) are skipped, and those limited to devices: these ranges go straight out for everybody
		for e in $(SRC=$SRC ucode -e 'for (let l in json(require("fs").readfile(getenv("SRC"))).lists) if (l.dest == "direct" && !l.off && !l.devices) print(join("\n", l.entries), "\n");'); do
			case $e in
			geoip:private) ;;
			geoip:*) geoview -type geoip -input $GEO/geoip.dat -list "${e#geoip:}" -ipv$([ "$1" = 6 ] && echo 4 || echo 6)=false -lowmem=true ;;
			*[!0-9a-fA-F:./]*) ;;
			*:*:*) [ "$1" = 6 ] && echo "$e" ;;
			[0-9]*.*.*.*) [ "$1" = 6 ] || echo "$e" ;;
			esac
		done
		[ "$1" = 6 ] || printf '%s\n' 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 224.0.0.0/3
	} | sort -u | tr '
' ',' | sed 's/,$//'
}

enough() { [ "$(echo "$1" | tr ',' '\n' | wc -l)" -gt 100 ]; }

# chains force_tcp / force_udp: lists sent out of one modem (dest line:*) go to xray before direct4 is looked at.
# $1 = the match of the redirected devices
force_nft() {
	echo "	chain force_tcp {"; ucode $FORCE tcp "$1"; echo "	}"
	echo "	chain force_udp {"; ucode $FORCE udp "$1"; echo "	}"
}

# where redirected traffic goes in xray: a device named in a rule to its own inbound, picked by its MAC, all others to 2101
dev_nft() {
	echo "	map dev_port { type ether_addr : inet_service; }"
	echo "	set dev_all { type ether_addr; }"
	echo "	chain to_tcp {"
	echo "		meta l4proto tcp redirect to :ether saddr map @dev_port"
	echo "		meta l4proto tcp redirect to :2101"
	echo "	}"
	echo "	chain to_udp {"
	echo "		meta l4proto udp meta mark set $MARK tproxy ip to :ether saddr map @dev_port accept"
	echo "		meta l4proto udp meta mark set $MARK tproxy ip to :2101 accept"
	echo "	}"
}
dev_swap() { echo "flush map inet nuctun dev_port"; echo "flush set inet nuctun dev_all"; ucode $FORCE dev; }

# IPv6 of the LAN devices (they have it only with ipv6-mode lan). nuctun redirects IPv4 only, so IPv6 goes to the direct
# destinations and nowhere else: anything foreign is refused at once and the device falls back to IPv4 (the tunnel), no leak.
# After fw4 (filter + 1), so the kill switch sees and counts its addresses first. $1 = direct_elems 6
v6_nft() {
	echo "	set direct6 { type ipv6_addr; flags interval; auto-merge; elements = { $1 } }"
	echo "	set direct_d6 { type ipv6_addr; flags timeout; timeout 1d; }"   # filled by the client dnsmasq (nuctun-force.uc dns)
	echo "	chain v6_no {"
	echo "		meta l4proto tcp counter reject with tcp reset"
	echo "		counter reject with icmpv6 type admin-prohibited"
	echo "	}"
	echo "	chain v6_out {"
	echo "		ether saddr @dev_all goto v6_no"   # over IPv4, where xray sees it
	echo "		ip6 daddr @direct6 counter name \"bypass_up\" accept"
	echo "		ip6 daddr @direct_d6 counter name \"bypass_up\" accept"
	echo "		goto v6_no"
	echo "	}"
	echo "	chain v6 { type filter hook forward priority filter + 1; policy accept"
	echo "		iifname \"br-lan\" meta nfproto ipv6 jump v6_out"
	echo "		oifname \"br-lan\" meta nfproto ipv6 counter name \"bypass_down\""
	echo "	}"
}

# swap direct4, direct6, the devices and the force chains in one nft transaction (no gap without redirect); after geoip.dat or list changes
refresh_set() {
	nft list table inet nuctun >/dev/null 2>&1 || return 0
	nft list chain inet nuctun to_tcp >/dev/null 2>&1 || { sh $0 up_when_ready "$(cat $D/dev)"; return; }   # made by an older version
	E=$(direct_elems); E6=$(direct_elems 6)
	enough "$E" && enough "$E6" || { echo "geoip set is empty or too small, kept the old one"; return 1; }
	{
		printf 'flush set inet nuctun direct4\nadd element inet nuctun direct4 { %s }\n' "$E"
		printf 'flush set inet nuctun direct6\nadd element inet nuctun direct6 { %s }\n' "$E6"
		dev_swap
		echo "flush chain inet nuctun force_tcp"; echo "flush chain inet nuctun force_udp"
		echo "table inet nuctun {"; force_nft "$(dev_match)"; echo "}"
	} > $D/refresh.nft
	nft -f $D/refresh.nft
}

# counters of the traffic that bypasses xray (direct4 minus the private ranges, e.g. Iran): forward hook, count only.
# Read by the CGI (speed, key "bypass") and the nucpanel agent (volume). $1 = the match of the redirected devices.
PRIV='{ 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3 }'
count_nft() {
	case "$1" in iifname*) DN='oifname "br-lan"' ;; *) DN='ip daddr @dev4' ;; esac
	echo "	counter bypass_up { }"
	echo "	counter bypass_down { }"
	echo "	chain count { type filter hook forward priority filter - 1; policy accept"
	echo "		$1 ip daddr @direct4 ip daddr != $PRIV counter name \"bypass_up\""
	echo "		$DN ip saddr @direct4 ip saddr != $PRIV counter name \"bypass_down\""
	echo "	}"
}

# client DNS (port 2104): LAN names, kill switch nftset lines of the main dnsmasq, upstream = xray dns-in (2102)
write_dnsmasq() {
	{
		echo "port=2104"; echo "interface=br-lan"; echo "bind-dynamic"; echo "no-resolv"; echo "no-hosts"
		echo "server=127.0.0.1#2102"; echo "cache-size=1000"; echo "address=/use-application-dns.net/"
		echo "edns-packet-max=4096"   # xray hands over a big answer (TXT) in one packet; the default 1232 made it SERVFAIL
		echo "domain-needed"; echo "bogus-priv"; echo "domain=lan"; echo "local=/lan/"; echo "expand-hosts"; echo "addn-hosts=/tmp/hosts"
		echo "log-queries"; echo "log-facility=$D/dns.log"   # IP -> name map for the API path view
		echo "user=dnsmasq"; echo "group=dnsmasq"
		ucode $FORCE dns
		cat /var/etc/dnsmasq.conf.* 2>/dev/null | grep '^nftset=' || :   # none without a kill switch domain: no failure
	} > $D/dnsmasq.conf
}
# A device keeps an address it asked before the rule was made and does not ask again for a while: take the addresses the names of
# the line:* lists had in the last day from the history (nuctun-hist), so that a new rule works at once.
fill_force() {
	A=$(cat $D/hist.log.1 $D/hist.log 2>/dev/null | awk -F'[ /]' -v since=$(($(date +%s) - 86400)) '
		FNR == NR { if (/force_d4$/) want[$2]; next }
		$1 > since { h = $10; while (!(h in want) && sub(/^[^.]*\./, "", h)); if (h in want && $5 ~ /^[0-9.]+$/ && $5 !~ /^192\.168\./) ip[$5] }
		END { for (i in ip) printf "%s%s", n++ ? ", " : "", i }' $D/dnsmasq.conf -)
	[ -z "$A" ] || nft add element inet nuctun force_d4 "{ $A }"
}

# a line:* or direct list got or lost names: the running client dnsmasq must read its new nftset lines (procd respawns it)
sync_dnsmasq() {
	write_dnsmasq
	[ "$(cat $D/dnsmasq.conf)" = "$(cat $D/dnsmasq.run 2>/dev/null)" ] && return 0
	nft flush set inet nuctun force_d4 2>/dev/null; nft flush set inet nuctun direct_d6 2>/dev/null
	alive $D/dnsmasq.pid && kill "$(cat $D/dnsmasq.pid)"
	cp $D/dnsmasq.conf $D/dnsmasq.run
	fill_force
}

pin_both() {
	alive $D/xray.pid || return 0
	# all modems in the same state and none still waiting to be trusted: no pin; else the active one, always the best
	# (iface -> line id: uci wanfailover)
	I=$(awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^(primary|backup)=/) { s = $i; sub(/.*\(/, "", s); if (f == "") f = s; if (s != f) d = 1 }
		else if ($i ~ /^wait=/) d = 1; else if ($i ~ /^active=/) a = substr($i, 8) } END { if (d) print a }' /tmp/wanfailover.status 2>/dev/null)
	P=-r
	[ -z "$I" ] || P=l-$(uci show wanfailover | sed -n "s/^wanfailover\.\([a-z0-9]*\)\.iface='$I'$/\1/p")
	[ "$P" != l- ] || P=-r
	xray api bo --server=127.0.0.1:10185 -b g-both $P >/dev/null 2>&1
}

case "$1" in
prepare)
	ucode /etc/nuctun/nuctun-gen.uc real > $D/real-new.json || exit 1
	XRAY_LOCATION_ASSET=$GEO xray run -test -c $D/real-new.json > $D/real.test 2>&1 || { tail -5 $D/real.test; rm -f $D/real-new.json; exit 1; }
	mv $D/real-new.json $D/real.json
	write_dnsmasq
	;;
start) /etc/init.d/nuctun start ;;
stop) /etc/init.d/nuctun stop ;;
reload)
	sh $0 prepare || exit 1
	if alive $D/xray.pid; then
		kill "$(cat $D/xray.pid)"   # procd respawns it with the new real.json
		dev_swap | nft -f - 2>/dev/null   # before the new xray listens: a port may now belong to another device
		i=0; while [ $i -lt 20 ]; do sleep 1; i=$((i+1)); alive $D/xray.pid && netstat -lnt | grep -q ':2102 ' && break; done
	else
		/etc/init.d/nuctun start
	fi
	alive $D/xray.pid || { echo "xray did not come back"; exit 1; }
	pin_both
	refresh_set
	sync_dnsmasq
	;;
refresh_set) refresh_set ;;
both) pin_both ;;
force) refresh_set; sync_dnsmasq ;;
count)   # add the bypass counters to a table made before they existed (no change to the redirect itself)
	nft list table inet nuctun >/dev/null 2>&1 || { echo "no nuctun table"; exit 1; }
	nft list chain inet nuctun count >/dev/null 2>&1 && { echo "counters already there"; exit 0; }
	M=$(dev_match)
	{ echo "table inet nuctun {"; count_nft "$M"; echo "}"; } > $D/count.nft
	nft -c -f $D/count.nft && nft -f $D/count.nft && echo "counters added"
	;;
dns_reload)
	write_dnsmasq
	alive $D/dnsmasq.pid && kill "$(cat $D/dnsmasq.pid)"
	;;
up|up_when_ready)
	SCOPE=$2
	[ -n "$SCOPE" ] || { echo "usage: up IP|all [SECONDS]"; exit 1; }
	if [ "$1" = up_when_ready ]; then
		i=0; while [ $i -lt 60 ] && ! netstat -lnt | grep -q ':2101 '; do sleep 1; i=$((i+1)); done
		G=0
	elif [ "$SCOPE" = all ]; then G=${3:-0}; else G=${3:-600}; fi
	alive $D/xray.pid || { echo "xray not running (start first)"; exit 1; }
	netstat -lnt | grep -q ':2101 ' || { echo "port 2101 not listening"; exit 1; }
	netstat -lnu | grep -q ':2104 ' || { echo "client dnsmasq not listening on 2104"; exit 1; }
	ELEMS=$(direct_elems); ELEMS6=$(direct_elems 6)
	enough "$ELEMS" && enough "$ELEMS6" || { echo "geoip set is empty or too small"; exit 1; }
	if [ "$SCOPE" = all ]; then M=$(all_match); DEVSET=
	else M='ip saddr @dev4'; DEVSET="	set dev4 { type ipv4_addr; elements = { $SCOPE } }"; fi
	{
		echo "table inet nuctun"; echo "delete table inet nuctun"   # replaced in one transaction: never a moment without redirect
		echo "table inet nuctun {"
		[ -n "$DEVSET" ] && echo "$DEVSET"
		echo "	set direct4 { type ipv4_addr; flags interval; auto-merge; elements = { $ELEMS } }"
		echo "	set force_d4 { type ipv4_addr; flags timeout; timeout 1d; }"
		dev_nft
		force_nft "$M"
		echo "	chain dstnat { type nat hook prerouting priority dstnat - 2; policy accept"
		echo "		$M udp dport 53 counter redirect to :2104"
		echo "		$M tcp dport 53 counter redirect to :2104"
		echo "		$M ether saddr @dev_all ip daddr != $PRIV tcp dport != 53 counter goto to_tcp"
		echo "		jump force_tcp"
		echo "		$M ip daddr != @direct4 tcp dport != 53 counter goto to_tcp"
		echo "	}"
		# UDP chain runs AFTER Passwall2's mangle chain (priority mangle - 1): its tproxy would otherwise win; ours replaces it
		echo "	chain mangle_pre { type filter hook prerouting priority mangle + 1; policy accept"
		echo "		$M ether saddr @dev_all ip daddr != $PRIV udp dport != 53 counter goto to_udp"
		echo "		jump force_udp"
		echo "		$M ip daddr != @direct4 udp dport != 53 counter goto to_udp"
		echo "	}"
		count_nft "$M"
		v6_nft "$ELEMS6"
		echo "}"
		ucode $FORCE dev
	} > $D/nuctun.nft
	nft -c -f $D/nuctun.nft || exit 1
	if [ "$(cat $D/dev 2>/dev/null)" = "$SCOPE" ]; then rm -f $D/guard.pid; else down; fi
	echo "$SCOPE" > $D/dev
	ip route replace local 0.0.0.0/0 dev lo table $RT
	ip rule del fwmark $MARK lookup $RT 2>/dev/null
	ip rule add fwmark $MARK lookup $RT
	nft -f $D/nuctun.nft || { down; exit 1; }
	fill_force
	if [ "$G" -gt 0 ]; then
		echo guard > $D/guard.pid
		nohup sh -c "i=0; while [ -f $D/guard.pid ] && [ \$i -lt $G ]; do sleep 5; i=\$((i+5)); done; [ -f $D/guard.pid ] && sh $0 expire" > /dev/null 2>&1 < /dev/null &
		echo $! > $D/guard.pid
		echo "redirect for $SCOPE is ON, guard removes it in $G s ('keep' cancels)"
	else
		echo "redirect for $SCOPE is ON (no guard)"
	fi
	;;
down) down; echo "redirect off" ;;
expire) down expire ;;   # called by the guard (the guard shell is this process: never kill it)
keep) alive $D/guard.pid && { kill "$(cat $D/guard.pid)"; rm -f $D/guard.pid; echo "guard cancelled"; } ;;
status)
	alive $D/xray.pid && echo "xray running pid $(cat $D/xray.pid)" || echo "xray stopped"
	alive $D/dnsmasq.pid && echo "dnsmasq running pid $(cat $D/dnsmasq.pid)" || echo "dnsmasq stopped"
	nft list table inet nuctun 2>/dev/null | grep -E 'counter' || echo "no nuctun table"
	[ -f $D/dev ] && echo "scope $(cat $D/dev)"
	[ -f $D/guard.pid ] && echo "guard pid $(cat $D/guard.pid)"
	;;
*) sed -n '2,15p' $0 ;;
esac
