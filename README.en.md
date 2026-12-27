# PolRah (پُل‌راه)

[فارسی](README.md)

A web panel and tunnel server for a home or small office network with one or more modems. It reads your own subscriptions, finds the nodes
that work and offers one fixed socks5 tunnel per exit country. When a node or a modem fails, the tunnel moves to another one by itself.
An OpenWrt router is optional: with it every device of the network uses the tunnel without any setup, and Iranian sites stay direct.

PolRah does not provide servers or subscriptions. You bring your own links. The panel is in Persian.

![Dashboard with the network map](docs/dashboard.png)

## What it does
- Subscriptions and single nodes: vless, vmess, trojan, shadowsocks, hysteria2, wireguard, AmneziaWG and socks5
- One to four modems with priorities, automatic failover and separate traffic counts
- Tunnels per country, named tunnels, chains of two nodes, backup tunnels
- The exit country of each node from three sources; a country tunnel takes the undisputed nodes first (the exit IPs of the nodes are sent to ip-api.com and ip2location.io for this)
- Tests of nodes, speed, the path to servers of your choice (ping, MTU, connections) and the real exit of each tunnel
- With the router: routing rules for sites and devices, kill switch, separate DNS with spare servers, live connections and usage per device
- Finds the domains of a program or web site and makes a routing rule of them (with the router)
- Backup and restore of the settings, and a check for a newer version

## Pictures
The data in the pictures is invented.

**Tunnels:** active node, delay, uptime per modem and the backup tunnel

![Tunnels](docs/tunnels.png)

**Routing:** which way each site goes (with the router)

![Routing](docs/routing.png)

**Nodes:** tests and uptime of each node per modem

![Nodes](docs/nodes.png)

**Server path test:** ping, MTU, connections and speed from each modem

![Server path test](docs/server-test.png)

**On a phone**

<img src="docs/phone.png" width="300" alt="Tunnels page on a phone">

## Requirements
**Tunnel server:** Debian or Ubuntu with systemd, x86-64, root. A virtual machine, a container or a small PC is enough. Each extra modem needs
a network card (or a virtual one).

**Router (optional):** OpenWrt 25.12 or newer (apk), x86-64 or arm64.

## Install the server
As root:

```bash
apt-get install -y curl
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
```

At the end it prints the address of the panel and the first password. The password is shown only once. The first login leads through four
steps: a new password, modems, subscription and router. Only the password is mandatory.

If GitHub is not reachable, go through a proxy:

```bash
export ALL_PROXY=socks5h://192.168.1.50:10808
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
```

Or copy the archive of this repository to the server, unpack it and run `bash mihomo/xray/install.sh`. If `xray` and `mihomo` are already in
`/usr/local/bin`, the installer does not download them.

## Install the router part (optional)
On the router, with the address of your tunnel server:

```sh
wget -qO- http://SERVER:8780/app/router.tgz | tar xz -C /tmp && sh /tmp/nucpanel-inst/install-nucpanel.sh
```

It prints a `TOKEN` at the end. Enter it in the panel together with the address of the router. No traffic goes to a tunnel until you press
«هدایت همه دستگاه‌ها» (send all devices) in the panel. Make a backup of the router first.

## Update
Run the install command again, first on the server, then on the router. Only program files are replaced; settings, tunnels, ports and
passwords stay. Download a backup file from the settings tab before you do.

## Go back to an older version
Give the archive of that version (a commit id):

```bash
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | POLRAH_URL=https://codeload.github.com/akmfad1/polrah/tar.gz/COMMIT bash
```

## Uninstall
On the router:

```sh
/etc/init.d/nuctun stop
for s in nuctun nucpanel wanfailover; do /etc/init.d/$s stop; /etc/init.d/$s disable; done
for g in claude chatgpt gemini; do killswitch off $g; done
sed -i '/nuctun-geo/d' /etc/crontabs/root
```

On the server (the last line deletes all settings and passwords):

```bash
systemctl disable --now nucpanel-v2ray-api nucpanel-v2ray-update.timer nucpanel-v2ray nucpanel-awg nucpanel-net
rm -f /etc/systemd/system/nucpanel-* /usr/local/sbin/v2ray-{api,update,core,check}
rm -rf /usr/share/nucpanel-v2ray /etc/mihomo /var/lib/mihomo
```

## Security
- The panel uses plain HTTP on the local network. Do not open port 8780 or the socks ports to the internet. From outside, use a VPN.
- The backup file is not encrypted. It holds subscription addresses, node links and the logins of the tunnels.
- Passwords and links stay in `/etc/mihomo` on the server, readable by root only.
- On a new router the kill switch is off. Switch it on in the panel for sites that must never be opened directly.
- Found a security problem? Open an issue that only says so, without details, and ask for a private contact.

## Tested and not tested
Tested: Debian 13 in a Proxmox container with two real modems, and an OpenWrt router on x86-64.

Not tested: Ubuntu, a full virtual machine, an arm64 router, a new router with two modems, and a modem on a network card without any
system configuration.

## Names
Services and paths keep the older names `nucpanel`, `nuctun` and `/etc/mihomo`. The tunnels run on xray; mihomo is only for AmneziaWG nodes.

## Licence
MIT. Programs of others: [THIRD-PARTY.md](THIRD-PARTY.md)
