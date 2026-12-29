#!/bin/sh
# Install or update the router part on OpenWrt 25.12 or newer (apk): nucpanel agent and API, wanfailover, kill switch and nuctun.
# The tunnel server has all files in one archive (install.sh puts it there). Run the command that the panel shows on its router page as
# root on the router: it downloads router.tgz, checks its sha256 and starts this script.
# Then give the panel the TOKEN printed at the end. Nothing is sent through a tunnel before you switch it on in the panel.
# Run again: only the program files are replaced; /etc/config/* and /etc/nuctun/nuctun.json stay.
set -e
cd "$(dirname "$0")"
die() { echo "ERROR: $*" >&2; exit 1; }

need=
for p in lua luci-lib-jsonc luci-lib-ip curl uhttpd ucode ucode-mod-fs ucode-mod-uci ucode-mod-ubus ucode-mod-math xray-core \
	kmod-nft-tproxy conntrack bind-dig ip-full; do
	apk info -e $p >/dev/null 2>&1 || need="$need $p"
done
[ -e /lib/libustream-ssl.so ] || need="$need libustream-mbedtls"
command -v px5g >/dev/null || need="$need px5g-mbedtls"
dnsmasq --version 2>/dev/null | grep -q ' nftset' || need="$need dnsmasq-full"   # takes the place of dnsmasq in the same transaction
if [ -n "$need" ]; then
	echo "packages:$need"
	command -v apk >/dev/null || die "needs OpenWrt 25.12 or newer (apk)"
	apk update >/dev/null || die "apk update failed: the router cannot reach the OpenWrt package server"
	apk add $need || die "packages not installed"
fi
if ! command -v geoview >/dev/null; then
	case $(uname -m) in x86_64) a=amd64 ;; aarch64) a=arm64 ;; *) die "no geoview for $(uname -m)" ;; esac
	cp geoview-$a /usr/bin/geoview && chmod 755 /usr/bin/geoview
fi
mkdir -p /usr/share/v2ray /etc/nuctun /www/cgi-bin
for f in geoip geosite; do [ -s /usr/share/v2ray/$f.dat ] || cp $f.dat /usr/share/v2ray/; done
mkdir -p /usr/lib/nucpanel /etc/nucpanel
cp nucpanel.lua /usr/lib/nucpanel/nucpanel.lua
cp nucpanel-agent /usr/sbin/nucpanel-agent && chmod 755 /usr/sbin/nucpanel-agent
cp nucpanel.cgi /www/cgi-bin/nucpanel && chmod 755 /www/cgi-bin/nucpanel
cp nucpanel.init /etc/init.d/nucpanel && chmod 755 /etc/init.d/nucpanel
cp killswitch /usr/sbin/killswitch && chmod 755 /usr/sbin/killswitch
cp ipv6-mode /usr/sbin/ipv6-mode && chmod 755 /usr/sbin/ipv6-mode
cp nucpanel-iface /usr/sbin/nucpanel-iface && chmod 755 /usr/sbin/nucpanel-iface
for f in nucpanel-code wanfailover wan-primary; do cp $f /usr/sbin/$f && chmod 755 /usr/sbin/$f; done
cp wanfailover.init /etc/init.d/wanfailover && chmod 755 /etc/init.d/wanfailover
cp nuctun.cgi /www/cgi-bin/nuctun && chmod 755 /www/cgi-bin/nuctun
cp nuctun.init /etc/init.d/nuctun && chmod 755 /etc/init.d/nuctun
cp nuctun-* /etc/nuctun/ && chmod 755 /etc/nuctun/*.sh
for f in /usr/lib/nucpanel/nucpanel.lua /usr/sbin/nucpanel-agent /www/cgi-bin/nucpanel /etc/init.d/nucpanel /etc/nucpanel/id_proxmox \
	/etc/nucpanel/api.crt /etc/nucpanel/api.key /etc/nucpanel/panel-ca.crt \
	/usr/sbin/killswitch /usr/sbin/ipv6-mode /usr/sbin/nucpanel-iface /usr/sbin/nucpanel-code /etc/killswitch.nft \
	/usr/sbin/wanfailover /usr/sbin/wan-primary /etc/init.d/wanfailover /www/cgi-bin/nuctun /etc/init.d/nuctun /etc/nuctun; do
	grep -qx "$f" /etc/sysupgrade.conf || echo "$f" >> /etc/sysupgrade.conf
done

if [ ! -f /etc/config/nucpanel ]; then
	TOKEN=$(head -c 16 /dev/urandom | hexdump -e '16/1 "%02x"')
	cat > /etc/config/nucpanel <<EOF
config nucpanel 'main'
	option token '$TOKEN'
	option ping_target '217.218.155.155'
	option tunnel_url 'http://cp.cloudflare.com/generate_204'
	option ipinfo_url 'https://ipapi.co/json/'
	option ipecho_url 'https://ipv4.icanhazip.com'
	option tunnel_proxy 'socks5h://127.0.0.1:1171'
	option https_only '1'
EOF
fi

nucpanel-code >/dev/null   # HTTPS for the API: certificate and port

# the uplink of a new router: the first interface with a default route. The panel sends the real lines when it is connected.
if [ ! -f /etc/config/wanfailover ] || [ ! -f /etc/nuctun/nuctun.json ]; then
	UP=
	for i in $(ubus list 'network.interface.*' | cut -d. -f3); do
		[ -n "$(ifstatus $i | jsonfilter -q -e '@.route[@.target="0.0.0.0"].nexthop')" ] && { UP=$i; break; }
	done
	[ -n "$UP" ] || die "no interface with a default route: connect the router to the internet first"
fi
if [ ! -f /etc/config/wanfailover ]; then
	{
		sed -e "s/option primary .*/option primary '$UP'/" -e '/option backup/d' wanfailover.conf
		printf "\nconfig line 'line1'\n\toption iface '%s'\n\toption label 'line1'\n\toption modem 'none'\n\toption host ''\n" "$UP"
	} > /etc/config/wanfailover
fi
if [ ! -f /etc/nuctun/nuctun.json ]; then
	sed "s/@UPLINK@/$UP/" nuctun.default.json > /etc/nuctun/nuctun.json
	: > /etc/config/nuctun
	grep -qs nuctun-geo /etc/crontabs/root || echo '30 4 * * 5 /etc/nuctun/nuctun-geo.sh > /dev/null 2>&1' >> /etc/crontabs/root
	/etc/init.d/cron enable; /etc/init.d/cron restart
fi

# Remains of the first kill switch draft (an init script that never worked)
if [ -f /etc/init.d/claude-killswitch ]; then
	/etc/init.d/claude-killswitch disable >/dev/null 2>&1 || true
	rm -f /etc/init.d/claude-killswitch
fi
rm -f /etc/config/claude-killswitch
sed -i '\|^/etc/init.d/claude-killswitch$|d' /etc/sysupgrade.conf

# ipinfo.io's unauthenticated endpoint is rate-limited; use the working public
# endpoint for tunnel exit geolocation unless the operator chose another URL.
if [ "$(uci -q get nucpanel.main.ipinfo_url)" = "https://ipinfo.io/json" ]; then
	uci set nucpanel.main.ipinfo_url='https://ipapi.co/json/'
	uci commit nucpanel
fi

# Public-IP checks must go direct (bound to each modem), not through the tunnel.
# Passwall2 keeps domain_list as ONE multi-line option: "uci add_list" turns it
# into a list, the xray config generator then fails (gsub on a table) and the
# tunnel is down after the restart (happened 2026-11-21).
[ -f /etc/config/passwall2 ] && for domain in icanhazip.com api.ipify.org checkip.amazonaws.com; do
	cur=$(uci -q get passwall2.IR_ForceDirect.domain_list)
	if ! echo "$cur" | grep -qx "domain:$domain"; then
		uci set passwall2.IR_ForceDirect.domain_list="$cur
domain:$domain"
		PW_RESTART=1
	fi
done
[ -n "$PW_RESTART" ] && uci commit passwall2

# key for the snapshot button (forced command on Proxmox)
[ -f /etc/nucpanel/id_proxmox ] || dropbearkey -t ed25519 -f /etc/nucpanel/id_proxmox >/dev/null 2>&1
dropbearkey -y -f /etc/nucpanel/id_proxmox | grep '^ssh-' > /etc/nucpanel/id_proxmox.pub

for l in /usr/lib/nucpanel/nucpanel.lua /usr/sbin/nucpanel-agent /www/cgi-bin/nucpanel; do
	lua -e "assert(loadfile('$l'))" && echo "syntax ok: $l"
done
ucode -c -o /dev/null /www/cgi-bin/nuctun && echo "syntax ok: /www/cgi-bin/nuctun"
[ -n "$PW_RESTART" ] && [ "$(uci -q get passwall2.@global[0].enabled)" = 1 ] && /etc/init.d/passwall2 restart >/dev/null 2>&1   # never wake the retired Passwall2
for s in uhttpd nucpanel wanfailover; do /etc/init.d/$s enable; done
/etc/init.d/uhttpd start
for s in nucpanel wanfailover; do /etc/init.d/$s restart; done
# Kill switch (Claude, ChatGPT, Gemini): firewall include + dnsmasq nftset;
# /etc/config/killswitch is kept; on a new router every group starts switched off (panel, router tab).
# May restart Passwall2 when the DNS sets change.
/usr/sbin/killswitch install || echo "WARNING: kill switch not installed (firewall check failed)"
/usr/sbin/killswitch status
# an update with the tunnel in use: it runs with the old rules until xray, dnsmasq and the nft table are made anew. Connections break off
# for a few seconds, the redirect stays, so nothing goes out past the tunnel.
if [ -f /tmp/nuctun/xray.pid ] && kill -0 "$(cat /tmp/nuctun/xray.pid)" 2>/dev/null; then
	sh /etc/nuctun/nuctun-ctl.sh reload || echo "WARNING: the tunnel still runs with the old rules, see above"
	kill "$(cat /tmp/nuctun/hist.pid)" 2>/dev/null || true   # procd starts the new one
fi
cd /; rm -rf /tmp/nucpanel-inst
[ -n "$(uci -q get nucpanel.main.proxmox)" ] && echo "PUB=$(cat /etc/nucpanel/id_proxmox.pub)"
if [ -z "$(uci -q get nucpanel.v2ray.token)" ]; then echo "TOKEN=$(nucpanel-code)"   # a secret: a router that is connected does not show it
else echo "Connected already. The code for connecting it again: nucpanel-code"; fi
