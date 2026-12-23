#!/bin/sh
# Update geoip.dat / geosite.dat through the nuctun tunnel, check them, install and reload nuctun.
# Source: /etc/nuctun/geo.json {"geoip": URL, "geosite": URL} (set from the panel); without it Chocolate4U Iran rules
# (the same source Passwall2 used). Run weekly from cron (30 4 * * 5) and from the panel (CGI geo_update).
# `check` downloads and validates only. The result of the last run is kept in /etc/nuctun/geo.last (JSON).
#   nuctun-geo.sh [check]
GEO=/usr/share/v2ray; N=/tmp/nuctun/geo; P=socks5h://127.0.0.1:1171; CFG=/etc/nuctun/geo.json; LAST=/etc/nuctun/geo.last
U=https://github.com/Chocolate4U/Iran-v2ray-rules/releases/latest/download
LOCK=/tmp/nuctun/geo.lock
MODE=${1:-install}

mkdir -p /tmp/nuctun
# one run at a time; a lock older than 20 minutes is left from a killed run
[ -d $LOCK ] && [ -n "$(find $LOCK -maxdepth 0 -mmin +20)" ] && rmdir $LOCK
mkdir $LOCK 2>/dev/null || { echo "یک به‌روزرسانی geo دیگر در جریان است"; exit 1; }
trap 'rmdir $LOCK' EXIT

finish() {   # finish 0|1 message
	printf '{"t": %s, "ok": %s, "mode": "%s", "msg": "%s"}\n' "$(date +%s)" "$([ "$1" = 0 ] && echo true || echo false)" \
		"$MODE" "$2" > $LAST.new && mv $LAST.new $LAST
	echo "$2"; logger -t nuctun "geo $MODE ok=$1"
	exit "$1"
}

url() { [ -s $CFG ] && jsonfilter -i $CFG -e "@.$1" 2>/dev/null || echo "$U/$1.dat"; }
mkdir -p $N; rm -f $N/*
for f in geoip geosite; do
	curl -fsSL -m 180 -x $P -o $N/$f.dat "$(url $f)" || finish 1 "دریافت $f.dat ناموفق بود"
done
[ "$(wc -c < $N/geoip.dat)" -gt 200000 ] && [ "$(wc -c < $N/geosite.dat)" -gt 200000 ] || finish 1 "فایل‌های دریافتی خیلی کوچک‌اند"
[ "$(geoview -type geoip -input $N/geoip.dat -list ir -ipv6=false -lowmem=true | wc -l)" -gt 500 ] || finish 1 "geoip:ir در فایل تازه نیست"
ucode /etc/nuctun/nuctun-gen.uc real > $N/t.json && XRAY_LOCATION_ASSET=$N xray run -test -c $N/t.json >/dev/null 2>&1 || finish 1 "xray فایل‌های تازه را نمی‌پذیرد (یکی از فهرست‌های قواعد در آن‌ها نیست)"
[ "$MODE" = check ] && finish 0 "فایل‌های تازه سالم‌اند؛ چیزی نصب نشد"
for f in geoip geosite; do cp -p $GEO/$f.dat $GEO/$f.dat.bak; mv $N/$f.dat $GEO/$f.dat; done
sh /etc/nuctun/nuctun-ctl.sh reload || {
	for f in geoip geosite; do cp -p $GEO/$f.dat.bak $GEO/$f.dat; done
	sh /etc/nuctun/nuctun-ctl.sh reload
	finish 1 "nuctun با فایل‌های تازه بالا نیامد؛ فایل‌های قبلی برگشتند"
}
finish 0 "فایل‌های geo به‌روز شدند"
