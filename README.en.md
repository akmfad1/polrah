<img src="mihomo/xray/web/favicon.svg" width="96" alt="">

# PolRah (پُل‌راه)

[فارسی](README.md)

A web panel and tunnel server for a home or small office network with one or more modems. It reads your own subscriptions, finds the nodes
that work and offers one fixed socks5 tunnel per exit country. When a node or a modem fails, the tunnel moves to another one by itself.
An OpenWrt router is optional: with it every device of the network uses the tunnel without any setup, and Iranian sites stay direct.

PolRah does not provide servers or subscriptions. You bring your own links. The panel is in Persian.

![Dashboard with the network map](docs/dashboard.png)

## What is new in 1.5
- **Update the server with one click**: when a new version is out, the version window of the panel has an install button. The download goes
  directly or through a tunnel, and program and settings are backed up first. If the new version does not come up healthy, the earlier
  version and its settings come back by themselves.
- A new icon.

To get to 1.5, run the install command on the server once more; the button is for the versions after it. The router part has not changed
since 1.4: if your router is on 1.4, skip the router step. How to update: [below](#update).

## What is new in 1.4
- **The modem behind a node**: when a node is a proxy on another machine of your LAN, tell the nodes page which modem that machine uses.
  Before, the map and the percentages showed the modem on the LAN card of the server, which could be wrong; now they say "LAN" until you
  have told them. The way of the traffic does not change.
- The uptime of a tunnel is shown only for modems on which it has nodes, no longer as 0% for the others.
- A node added by hand is listed at once, also while another job is running; its check waits in line.
- The router part now starts also when no domain is left in the kill switch. If you have a router, do the router step of the update too.

## What is new in 1.3
**If you use version 1.2 or older with the router part, update as soon as you can.** Three security faults of the router part are fixed:

- The router asks a few web sites for its public address. A site that had been hacked could have run commands on your router.
- A wrong or overlapping address range in the kill switch was saved without an error, and the router could have come up without a firewall
  after its next restart.
- Some kinds of DNS questions (such as the mail server of a domain) went outside the tunnel, so your internet provider could see these names.

New:

- **Encrypted connections (HTTPS)** between browser, panel and router. In 1.2 the password of the panel crossed the home network in clear.
- **Alerts on the phone** through a bot of Bale or Telegram: a modem or tunnel is down, a package runs out, a device uses unusually much.
- **Rules for single devices**: the TV through another country, or a site blocked for one phone only.
- **Faster and calmer failover**: in the tests a dead modem was left after about 5 seconds. The way back needs some minutes without
  trouble, and the tunnels go along with the active modem of the router.
- **30 days of history** of the outages of modems and tunnel, and a **diagnostic report** without passwords and addresses for when you ask
  somebody for help.

How to update from 1.2 is described [below](#update-from-12).

## What it does
- Subscriptions and single nodes: vless, vmess, trojan, shadowsocks, hysteria2, wireguard, AmneziaWG and socks5
- For a proxy on another machine of your LAN, choose the modem behind it in the nodes page, so that the map and the percentages are right
- One to four modems with priorities, automatic failover and separate traffic counts. A modem that answers ping but opens no page (a
  used-up package, for example) is left too (with the router)
- Tunnels per country, named tunnels, chains of two nodes, backup tunnels
- The exit country of each node from three sources; a country tunnel takes the undisputed nodes first (the exit IPs of the nodes are sent to ip-api.com and ip2location.io for this)
- Tests of nodes, speed, the path to servers of your choice (ping, MTU, connections) and the real exit of each tunnel
- With the router: routing rules for sites and devices, kill switch, separate DNS with spare servers, live connections and usage per device
- Finds the domains of a program or web site and makes a routing rule of them (with the router)
- Rules for one or some devices; a device is known by its MAC, so a changed IP does not matter (with the router)
- Alerts on the phone through Bale, Telegram or both, with quiet hours and a limit of messages per hour
- A forecast of when the volume of each subscription runs out, from the use of the last week (once the alerts are set up, with at least 2 days of data)
- History of the modems and the default tunnel over 1, 7 and 30 days (with the router)
- Backup and restore of the settings, a diagnostic report, and a check for a newer version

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

### Browser warning and certificate of the panel
The panel uses HTTPS with a certificate that the server made itself, so the browser warns at first. To end the warning:

1. Pass the warning, log in, and download the certificate from the settings page, card «گواهی امن پنل» (secure certificate of the panel).
2. Compare its SHA-256 fingerprint with the line that the installer printed at the end. Do not install it when they differ.
3. Install the file once on every computer and phone; the card describes the way for Windows, Android and iPhone.

The certificate is valid for addresses of home networks only.

If GitHub is not reachable, go through a proxy:

```bash
export ALL_PROXY=socks5h://192.168.1.50:10808
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
```

Or copy the archive of this repository to the server, unpack it and run `bash mihomo/xray/install.sh`. If `xray` and `mihomo` are already in
`/usr/local/bin`, the installer does not download them.

## Install the router part (optional)
Make a backup of the router first.

1. The router page of the panel shows the command, with a check of the file. Run it as root on the router.
2. The `TOKEN` line at the end is the connection code. Treat it like a password. Later `nucpanel-code` on the router shows it again.
3. Enter the code and the address of the router on the same page of the panel.

No traffic goes to a tunnel until you press «هدایت همه دستگاه‌ها» (send all devices) in the panel.

## Update
First the server, then the router. Settings, tunnels, ports and the password of the panel stay; only program files are replaced. Open
connections break off for a few seconds.

1. Download a backup file from the settings page.
2. In the panel, click the version number (bottom of the side bar; on a phone under «بیشتر»), then «بررسی کن» (check) and «نصب نسخه …»
   (install). If GitHub is not reachable directly, choose a tunnel for the download there. If the new version does not come up healthy, the
   earlier version and its settings come back by themselves.
   If your panel does not have this button yet, run the install command again on the server this one time.
3. If you have the router part, on the router (`SERVER` = address of your tunnel server):

```sh
cd /tmp && wget -qO router.tgz http://SERVER:8780/app/router.tgz && sha256sum router.tgz
tar xzf router.tgz && sh nucpanel-inst/install-nucpanel.sh
```

The number of the first line must be the one at `https://SERVER:8780/app/router.sha256`. If it is not, do not run the second line.

### Update from 1.2
After the three steps above everything works as before, but plain HTTP is still open too and the tokens between panel and router are the old
ones. To end that:

1. If you have the router part, run `nucpanel-code` on the router and copy its output. Then run this on the server, paste the code and
   press Enter:

```bash
v2ray-api --link
```

2. Change the tokens on the server (without a router too, just these two lines). Each must answer `ok`:

```bash
v2ray-api --token new
v2ray-api --token done
```

3. From now on only HTTPS works, the old address leads to the new one, and everybody has to log in once more. Install the certificate of
   the panel on your devices ([how](#browser-warning-and-certificate-of-the-panel)).

Before `done`, `v2ray-api --token undo` brings the old tokens back. `new` and `done` change the tokens at any later time too.

If you had chosen a preferred modem for the tunnels in 1.2, it stays. To let the tunnels go along with the router, choose
«همراه مودم فعال روتر» (with the active modem of the router) on the settings page.

## Go back to an older version
If you installed the present version with the button of the panel, `v2ray-core panel-back` on the server brings back the one before it. The
settings also go back to that time. For other versions:

**Before you go back to 1.2, delete the rules that are limited to devices:** the old version applies them to all devices. The security
faults of 1.2 come back too.

Give the archive of that version (a commit id):

```bash
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | POLRAH_URL=https://codeload.github.com/akmfad1/polrah/tar.gz/COMMIT bash
```

Then install the router part again from the same server (command of step 3 of the update) and run `/etc/init.d/nuctun restart` on the router.

## Uninstall
On the router:

```sh
/etc/init.d/nuctun stop
for s in nuctun nucpanel wanfailover; do /etc/init.d/$s stop; /etc/init.d/$s disable; done
for g in claude chatgpt gemini; do killswitch off $g; done
sed -i '/nuctun-geo/d' /etc/crontabs/root
uci delete uhttpd.nucpanel; uci commit uhttpd; /etc/init.d/uhttpd restart
rm -f /www/cgi-bin/nucpanel /www/cgi-bin/nuctun
```

On the server (the last line deletes all settings and passwords):

```bash
systemctl disable --now nucpanel-v2ray-api nucpanel-v2ray-update.timer nucpanel-v2ray nucpanel-awg nucpanel-net
rm -f /etc/systemd/system/nucpanel-* /usr/local/sbin/v2ray-{api,update,core,check}
rm -rf /usr/share/nucpanel-v2ray /etc/mihomo /var/lib/mihomo
```

## Security
- A new installation (since 1.3) speaks only HTTPS, panel and router alike. Only the installer file of the router can be fetched over plain
  HTTP too; that is why the command of the panel checks its SHA-256.
- Do not open port 8780 or the socks ports to the internet. From outside, use a VPN.
- The backup file is not encrypted. It holds subscription addresses, node links and the logins of the tunnels.
- The token of the alert bot is not in the backup file. The text of the alerts (names of modem, tunnel, subscription and device) passes the
  servers of Bale or Telegram. Nothing is sent before you switch the alerts on.
- Passwords and links stay in `/etc/mihomo` on the server, readable by root only.
- On a new router the kill switch is off. Switch it on in the panel for sites that must never be opened directly.
- Found a security problem? Open an issue that only says so, without details, and ask for a private contact.

## Tested and not tested
Tested: Debian 13 in a Proxmox container with two real modems and an OpenWrt router on x86-64. A new installation on Ubuntu 24.04 and the
update from 1.2 on Debian 13, both with an OpenWrt router and one modem, in Docker containers. The update of the server from 1.3 and 1.4
to 1.5 and the install button of the panel (a good version, and going back from a broken one) on Ubuntu 24.04 without a router.

Not tested:

- a server that goes off or restarts in the middle of an update with the button (it does not go back by itself then: `v2ray-core panel-back`)
- a full virtual machine, an arm64 router, and more than two modems
- a new router with two modems, and a modem on a network card without any system configuration
- a restart of router and server after the update, also with rules for devices
- alerts through a real bot of Bale or Telegram (only against a made-up server)
- a package that is really used up (only simulated)
- the certificate of the panel on phones

## Names
Services and paths keep the older names `nucpanel`, `nuctun` and `/etc/mihomo`. The tunnels run on xray; mihomo is only for AmneziaWG nodes.

## Licence
MIT. Programs of others: [THIRD-PARTY.md](THIRD-PARTY.md)
