#!/bin/bash
# Install or update the tunnel server and its web panel on Debian or Ubuntu (systemd, x86-64): a VM, a container or a small PC.
# Run it as root from the source folder:   bash mihomo/xray/install.sh
# A new server gets its own token and a random panel password (shown once); the first login leads through the setup wizard.
# Run again: only the program files are replaced. Settings, tunnels, logins and binaries stay.
# If GitHub is not reachable: set ALL_PROXY=socks5h://host:port, or put xray and mihomo into /usr/local/bin yourself first.
set -euo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin   # "pct exec" of Proxmox leaves /usr/local out
XRAY_TAG=v26.11.9
MIHOMO=https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/mihomo-linux-amd64-compatible-v1.19.34.gz
MIHOMO_SHA=2763f5b414527f7baf6dc57e3f82f3ab561eedf34bfd7c2f2cde1f7e592efe06
GEOVIEW=https://github.com/snowie2000/geoview/releases/download/0.2.9/geoview-linux
GEOVIEW_SHA_amd64=2e9defb2c9e54c6c667eb5e91dad3fb2544dec552a4f3a63114595364ef29692
GEOVIEW_SHA_arm64=636d56a401e33d64ceb17c8f4f6116a9174b3fef0b5f2087c99d840a4f8a2090
GEO=https://github.com/Chocolate4U/Iran-v2ray-rules/releases/latest/download
E=/etc/mihomo S=/var/lib/mihomo SHARE=/usr/share/nucpanel-v2ray ASSET=/usr/local/share/xray
SRC=$(cd "$(dirname "$0")" && pwd)
ROUTER=$SRC/../..

die() { echo "ERROR: $*" >&2; exit 1; }
get() { curl -fsSL -m 600 --connect-timeout 15 -o "$2" "$1" || die "download failed: $1"; }
checked() { echo "$1  $2" | sha256sum -c --quiet - || die "SHA2-256 mismatch: $2"; }

[ "$(id -u)" = 0 ] || die "run as root"
[ -d /run/systemd/system ] && command -v apt-get >/dev/null || die "needs Debian or Ubuntu with systemd"
[ "$(uname -m)" = x86_64 ] || die "needs an x86-64 server"
[ -s $E/net.json ] || [ ! -e $E/tunnels.json ] || die "$E/net.json is missing on a server that already has tunnels: write it first (netcfg.py)"

need=()
for p in ca-certificates curl iproute2 iputils-ping jq openssl perl python3 udhcpc unzip; do
	dpkg-query -W -f '${Status}' $p 2>/dev/null | grep -q 'ok installed' || need+=($p)
done
if (( ${#need[@]} )); then
	echo "packages: ${need[*]}"
	apt-get update -qq
	DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${need[@]}" >/dev/null
fi

echo "program files"
install -d $SHARE/web $ASSET $S
install -d -m 700 $E $E/xray
install -m 755 "$SRC"/{v2ray-api,v2ray-update,v2ray-core,v2ray-check} /usr/local/sbin/
install -m 755 "$SRC"/{netcfg.py,awg-bridge} $SHARE/
install -m 644 "$SRC"/links2xray.pl $SHARE/
install -m 644 "$SRC"/web/* $SHARE/web/
install -m 644 "$SRC"/*.service "$SRC"/*.timer /etc/systemd/system/

T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
[ -x /usr/local/bin/xray ] || v2ray-core first $XRAY_TAG
if [ ! -x /usr/local/bin/mihomo ]; then
	echo "mihomo (AmneziaWG nodes)"
	get $MIHOMO $T/mihomo.gz; checked $MIHOMO_SHA $T/mihomo.gz
	gunzip $T/mihomo.gz; install -m 755 $T/mihomo /usr/local/bin/mihomo
fi

# what the router needs, for install-nucpanel.sh: the panel serves it, so the router needs no GitHub
echo "router files"
R=$T/nucpanel-inst; mkdir $R
for f in geoip geosite; do
	[ -n "$(find $ASSET/$f.dat -mtime -30 2>/dev/null)" ] && continue
	get $GEO/$f.dat $T/$f.dat; get $GEO/$f.dat.sha256sum $T/$f.sum
	checked "$(cut -d' ' -f1 $T/$f.sum)" $T/$f.dat
	install -m 644 $T/$f.dat $ASSET/$f.dat
done
for a in amd64 arm64; do
	sha=GEOVIEW_SHA_$a
	[ -s $S/geoview-$a ] || { get $GEOVIEW-$a $T/geoview; checked ${!sha} $T/geoview; mv $T/geoview $S/geoview-$a; }
done
cp "$ROUTER"/openwrt/{install-nucpanel.sh,nucpanel*,killswitch,ipv6-mode,wan-primary,wanfailover*} \
	"$ROUTER"/tunnel/nuctun/{nuctun.default.json,nuctun.init,nuctun.cgi,nuctun-*} $ASSET/{geoip,geosite}.dat $S/geoview-* $R/
tar -C $T -czf $SHARE/web/router.tgz.new nucpanel-inst; mv -f $SHARE/web/router.tgz.new $SHARE/web/router.tgz
sha256sum $SHARE/web/router.tgz | cut -c1-64 > $SHARE/web/router.sha256

NET=$($SHARE/netcfg.py show)   # a new server: made from the network cards found
[ -s $E/panel.token ] || (umask 077; openssl rand -hex 24 > $E/panel.token)
[ -e $E/subs.json ] || [ -e $E/subs.env ] || (umask 077; echo '[]' > $E/subs.json)
new=
if [ ! -s $E/panel.pass ]; then
	new=1
	echo pass > $E/setup
	(umask 077; : > $E/https_only)   # an older server answers plain HTTP too until "v2ray-api --token new" and "done"
	v2ray-api --setpass >/dev/null
fi

systemctl daemon-reload
systemctl enable -q nucpanel-net.service nucpanel-v2ray.service nucpanel-awg.service nucpanel-v2ray-api.service nucpanel-v2ray-update.timer
systemctl start nucpanel-net.service nucpanel-v2ray.service nucpanel-v2ray-update.timer   # awg: awg-bridge starts it with the first vpn:// node
# an update: the running xray gets the config of the new version now, not with the next round of the timer (6 h)
[ ! -s $E/xray/config.json ] || V2_WAIT=120 v2ray-update --build || echo "WARNING: xray config not rebuilt, see above"
systemctl restart nucpanel-v2ray-api.service

url=https://$(jq -r .lan.ip <<< "$NET"):8780
for i in {1..20}; do curl -fs --cacert $E/tls/ca.crt -m 2 -o /dev/null $url/app/ 2>/dev/null && break; sleep 0.5; done
curl -fsS --cacert $E/tls/ca.crt -m 2 -o /dev/null $url/app/ || die "the panel does not answer, see: journalctl -u nucpanel-v2ray-api"
echo
echo "Panel: $url/app/"
echo "The browser warns until the certificate of this server is installed once on each device (panel, settings page)."
openssl x509 -in $E/tls/ca.crt -noout -fingerprint -sha256 | sed 's/.*=/Its SHA-256: /'
if [ -n "$new" ]; then
	sed -n '/^user/p;/^password/p' /root/v2ray-panel-login.txt
	rm -f /root/v2ray-panel-login.txt
	echo "The password is shown only now; the first login asks for your own."
fi
