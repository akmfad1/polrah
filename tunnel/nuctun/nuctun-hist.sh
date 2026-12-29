#!/bin/sh
# nuctun-hist (/etc/nuctun/nuctun-hist.sh): history of the finished LAN connections with their final volume, for the
# panel (nuctun.cgi paths?hist=1). conntrack DESTROY events and a tick every 5 s go through one fifo into
# nuctun-hist.awk, which appends one line per finished flow to /tmp/nuctun/hist.log (rotated to hist.log.1 at 6 MB).
# nlbwmon zeroes the conntrack counters about once a minute (its dump resets them), so an event alone carries only the
# bytes since the last zero: each tick also hands over a conntrack sample, and the awk banks what each flow had
# before a zero. Ticks also pass the new lines of the dnsmasq log (names), of the xray access log (exits) and of the
# xray info log (sniffed names of IP-only destinations -> sni.log; the info log is emptied past 2 MB).
# This loop alone limits the logs: access.log (8 MB) and dns.log (4 MB) move to <log>.1 and their writer opens a new file.
#   run              foreground (procd instance 'hist' of /etc/init.d/nuctun)
#   start | stop     in the background without touching nuctun | status
D=/tmp/nuctun; E=/etc/nuctun; P=$D/hist.pid; F=$D/hist.fifo

alive() { [ -f $P ] && kill -0 "$(cat $P)" 2>/dev/null; }

# new bytes of log $1 since offset variable $2 into file $3; a log smaller than the offset was rotated: first the rest of $1.1
chunk() {
	local s o
	s=$(wc -c < $1 2>/dev/null) || s=0
	eval "o=\$$2"
	: > $3
	[ "$s" -lt "$o" ] && { tail -c +$((o + 1)) $1.1 2>/dev/null >> $3; o=0; }
	tail -c +$((o + 1)) $1 2>/dev/null | head -c $((s - o)) >> $3
	eval "$2=$s"
}
# the writer keeps the moved file open until it is told; its last lines there are read by the next chunk
rotate_acc() {   # xray down: back to the old name, unless a starting xray has just made a new file
	mv $D/access.log $D/access.log.1
	xray api restartlogger --server=127.0.0.1:10185 >/dev/null 2>&1 || mv -n $D/access.log.1 $D/access.log
}
rotate_dns() { mv $D/dns.log $D/dns.log.1; : > $D/dns.log; chown dnsmasq $D/dns.log; kill -USR2 "$(cat $D/dnsmasq.pid)"; }

case "$1" in
run)
	alive && { kill "$(cat $P)"; sleep 6; }   # an older copy (started by hand) ends within one tick
	mkdir -p $D; echo $$ > $P
	rm -f $F; mkfifo $F
	LAN=$(ip -4 -o addr show br-lan | sed -n 's/.* inet \([0-9.]*\)\/.*/\1/p' | head -1)
	MODS=$(for i in $(jsonfilter -i $E/nuctun.json -e '@.lines.*'); do echo "$(ifstatus $i | jsonfilter -e '@.l3_device')=$i"; done | tr '\n' ' ')
	awk -v lan="${LAN%.*}." -v me="$LAN" -v mods="$MODS" -v D=$D -v W="$(wc -c < $D/hist.log 2>/dev/null || echo 0)" -f $E/nuctun-hist.awk < $F &
	AW=$!
	exec 3> $F
	CT=
	trap 'kill $CT $AW 2>/dev/null; rm -f $F; [ "$(cat $P 2>/dev/null)" = "$$" ] && rm -f $P; exit 0' INT TERM
	od=$(wc -c < $D/dns.log 2>/dev/null || echo 0); od=$((od > 300000 ? od - 300000 : 0))   # names of the last minutes
	oa=$(wc -c < $D/access.log 2>/dev/null || echo 0); oa=$((oa > 100000 ? oa - 100000 : 0))
	oi=$(wc -c < $D/xray-info.log 2>/dev/null || echo 0); oi=$((oi > 100000 ? oi - 100000 : 0))
	n=0
	while kill -0 $AW 2>/dev/null; do
		[ -n "$CT" ] && kill -0 $CT 2>/dev/null || { conntrack -E -e DESTROY -o timestamp -b 4194304 >&3 2>/dev/null & CT=$!; }
		[ $((n % 12)) -eq 0 ] && ip -4 -o addr show | sed -n 's/^[0-9]*: \([^ ]*\) *inet \([0-9.]*\)\/.*/\2 \1/p' > $D/hist.ifs
		chunk $D/dns.log od $D/hist.dns
		chunk $D/access.log oa $D/hist.acc
		chunk $D/xray-info.log oi $D/hist.sni
		[ "$oi" -gt 2000000 ] && { : > $D/xray-info.log; oi=0; }   # xray appends (O_APPEND): truncating is safe
		[ "$oa" -gt 8000000 ] && rotate_acc
		[ "$od" -gt 4000000 ] && rotate_dns
		conntrack -L -f ipv4 > $D/hist.ct 2>/dev/null
		echo "T $(date +%s)" >&3
		n=$((n + 1))
		sleep 5
	done
	kill $CT 2>/dev/null; rm -f $F $P
	;;
start) alive && { echo "running pid $(cat $P)"; exit 0; }; nohup sh $0 run > /dev/null 2>&1 < /dev/null & echo started ;;
stop) alive && kill "$(cat $P)" && echo stopped ;;
status) alive && echo "running pid $(cat $P)" || echo stopped; ls -l $D/hist.log* 2>/dev/null ;;
*) sed -n '2,10p' $0 ;;
esac
