<img src="mihomo/xray/web/favicon.svg" width="96" alt="">

# PolRah (پُل‌راه)

[فارسی](README.md)

**Turn your old computer into the router and tunnel manager of your home.**

If you have an old PC, laptop or mini PC gathering dust, you can make it the router of your home and the one place where all your tunnels and
configs are managed. You enter a subscription link or a config once in the panel. PolRah finds the nodes that work, builds a tunnel for each
country, and every device at home goes to the internet on these routes.

PolRah does not provide servers or subscriptions. You bring your own links. The panel is in Persian.

![Dashboard with the network map](docs/dashboard.png)

## Why use it
- **The whole network goes one way.** The traffic of your home passes the router, the tunnels and the routes that you have set in the panel.
  Change a setting once and it changes for everybody.
- **Nothing to install on the devices.** Phones, TVs, game consoles and computers go through the router without an app or a config.
- **Sites and domains go separate ways.** Iranian sites go directly, one site through Germany, another through the US, and ads are blocked.
- **Each device can have its own route.** The TV always through the Netherlands, for example, or a site blocked for one phone only.
- **It repairs outages by itself.** When a node fails, the tunnel moves to one that works. With two modems, losing one does not take your home
  offline.
- **You see everything.** Which device uses which tunnel and modem right now, how fast, and how much it has used.

## How it works

```mermaid
flowchart LR
  D["Phone, TV, computer"] --> R
  subgraph PC["Your old computer"]
    R["OpenWrt router"] -->|foreign sites| T["PolRah tunnel server"]
  end
  R -->|Iranian sites| M["Modem 1 or 2"]
  T -->|through your nodes| M
  M --> I["Internet"]
```

Two parts run side by side on the computer: an OpenWrt router, which the devices use and which chooses the route of each site, and the tunnel
server, which tests the nodes and serves the web panel. Your modem stays where it is.

## Which computer do you need
- A 64-bit Intel or AMD processor with virtualization (VT-x or AMD-V)
- 4 GB of memory and a 32 GB disk, preferably an SSD. This is our suggestion; the router itself runs with 1 GB and the tunnel server with 512 MB.
- A wired network card. A second modem needs a second one; a USB network adapter works too.

If the computer is to stay on all the time, also set the BIOS to switch it on by itself after a power cut.

### Simpler ways
- **You have an OpenWrt router?** Skip step 2. It needs OpenWrt 25.12 or newer on x86-64 or arm64.
- **You only want the tunnels?** Install Debian or Ubuntu directly on the computer and go to step 4. Panel and tunnels work without a router too,
  but you have to enter the socks5 address of a tunnel in your programs, and the advantages for the whole network are missing.

## Set it up
This guide uses `192.168.1.1` for the modem, `192.168.1.2` for the router, `192.168.1.3` for Proxmox and `192.168.1.6` for the tunnel server. Change
the numbers if your network differs, and make sure that no other device gets these addresses.

### Step 1: install Proxmox
Proxmox VE is a free system that runs the router and the tunnel server side by side on one computer.

**Installing it erases the whole disk of the computer.** Back up your files first.

1. Switch on virtualization in the BIOS.
2. Get the installer from the [Proxmox site](https://www.proxmox.com/en/downloads), write it to a USB stick and start the computer from it.
3. During the installation, set the address to `192.168.1.3/24` and the gateway to `192.168.1.1`.
4. Open `https://192.168.1.3:8006` on another computer and log in as root. Run the commands of the next two steps in the Shell of that page.

### Step 2: create the OpenWrt router

```bash
cd /root
wget https://downloads.openwrt.org/releases/25.12.6/targets/x86/64/openwrt-25.12.6-x86-64-generic-ext4-combined-efi.img.gz
gunzip openwrt-25.12.6-x86-64-generic-ext4-combined-efi.img.gz

qm create 100 --name openwrt --memory 1024 --cores 2 --cpu host --machine q35 --bios ovmf --ostype l26 \
  --net0 virtio,bridge=vmbr0,link_down=1 --onboot 1 --startup order=1
qm set 100 --efidisk0 local-lvm:0,efitype=4m,pre-enrolled-keys=0
qm importdisk 100 openwrt-25.12.6-x86-64-generic-ext4-combined-efi.img local-lvm
qm set 100 --scsihw virtio-scsi-single --scsi0 local-lvm:vm-100-disk-1 --boot order=scsi0
qm resize 100 scsi0 +1G
```

The message `trailing garbage` while unpacking is normal. The network card of the router is disconnected on purpose: OpenWrt starts with the same
address as the modem.

Start machine 100 and enter this in its Console:

```sh
passwd
uci set network.lan.ipaddr='192.168.1.2'
uci set network.lan.netmask='255.255.255.0'
uci set network.lan.gateway='192.168.1.1'
uci add_list network.lan.dns='192.168.1.1'
uci set dhcp.lan.ignore='1'
uci set dhcp.lan.ra='disabled'
uci set dhcp.lan.dhcpv6='disabled'
uci set firewall.@zone[0].masq='1'
uci set firewall.@zone[0].forward='ACCEPT'
uci commit
reboot
```

Then untick Disconnect of the network card in Proxmox (machine 100, Hardware). Last, enlarge the disk space of the router in the
[official OpenWrt way](https://openwrt.org/docs/guide-user/advanced/expand_root); the original space is too small for PolRah.

### Step 3: create the place for the tunnel server

```bash
pveam update
T=$(pveam available --section system | awk '/debian-13-standard/ {print $2}' | tail -1)
pveam download local "$T"
pct create 101 "local:vztmpl/$T" --hostname polrah --unprivileged 1 --features nesting=1 \
  --cores 1 --memory 512 --swap 256 --rootfs local-lvm:4 --onboot 1 \
  --net0 name=eth0,bridge=vmbr0,ip=192.168.1.6/24,gw=192.168.1.1 --nameserver 192.168.1.1
pct start 101
pct enter 101
```

After the last line you are inside the tunnel server.

### Step 4: install PolRah
In the tunnel server, as root:

```bash
apt-get update && apt-get install -y curl
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
```

At the end it prints the address of the panel and the first password. The password is shown only once.

<details>
<summary>If GitHub is not reachable</summary>

Go through a proxy in your own network:

```bash
export ALL_PROXY=socks5h://192.168.1.50:10808
curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
```

Or copy the archive of this repository to the server, unpack it and run `bash mihomo/xray/install.sh`. If `xray` and `mihomo` are already in
`/usr/local/bin`, they are not downloaded.

</details>

### Step 5: log in to the panel
Open the address of the panel in a browser. Four steps ask for a new password, the modems, a subscription or node, and the router; only the
password is mandatory. After you have entered a subscription, testing the nodes and building the tunnels takes a few minutes.

The browser warns at first, because the server made the certificate of the panel itself. To end the warning:

1. Pass the warning, log in, and download the certificate from the settings page, card «گواهی امن پنل» (secure certificate of the panel).
2. Compare its SHA-256 fingerprint with the line that the installer printed at the end. Do not install it when they differ.
3. Install the file once on every computer and phone; the card describes how.

### Step 6: connect the router
1. The router page of the panel shows a ready command. Run it as root on the router. The router must be able to reach the OpenWrt package server.
2. The `TOKEN` line at the end is the connection code. Treat it like a password. `nucpanel-code` on the router shows it again.
3. Enter the code and the address of the router on the same page and press «هدایت همه دستگاه‌ها» (send all devices). Nothing goes through a tunnel
   before you press it.

### Step 7: bring the devices behind the router
Try one device first: set its gateway and DNS to `192.168.1.2`. If that works, bring the whole home at once: switch off DHCP on the modem and run on
the router:

```sh
uci -q delete dhcp.lan.ignore
uci commit dhcp && /etc/init.d/dnsmasq restart
```

Disconnect the devices from the network once and connect them again. From now on every device that joins your Wi-Fi or cable goes through the router
without any setup.

If the computer is off or broken, switch DHCP on the modem back on and the internet works directly again.

### A second modem (optional)
In Proxmox, create a new bridge (`vmbr1`, for example) for the second network card and add it to machine 100 and container 101 too. Then add the modem
on the modems page of the panel and create its interface on the router there. Up to four modems are supported.

## Features
The data in the pictures is invented.

### Routes for sites and devices
Each rule says which tunnel a site, domain or IP range uses, or that it goes directly or is blocked. A rule can apply to everybody or to some devices
only; a device is known by its MAC, so a changed IP does not matter. If you do not know the domains of a program, the panel finds them from its traffic.

![Routing](docs/routing.png)

### Tunnels
One tunnel per country, plus tunnels with a name of your choice, chains of two nodes and backup tunnels. Each tunnel also has a fixed socks5 address.

![Tunnels](docs/tunnels.png)

### Nodes and subscriptions
Supports vless, vmess, trojan, shadowsocks, hysteria2, wireguard, AmneziaWG and socks5. Delay, speed, uptime and exit country of each node are
measured on each modem.

![Nodes](docs/nodes.png)

Once the alerts are set up and there are at least 2 days of data, the panel forecasts when the volume of each subscription runs out:

![Forecast](docs/forecast.png)

### Modems
Modems have priorities and the failover is automatic. A modem that answers ping but opens no page, because its package is used up for example, is left
too. A history of 30 days shows when and how long each modem was down.

![Modems and outages](docs/modems.png)

### Alerts on the phone
Modem and tunnel outages, a package that runs out and unusual use by a device, through a bot of Bale or Telegram.

![Alerts](docs/alerts.png)

### Server path test
Ping, MTU, connections and speed to any server you care about, from each modem.

![Server path test](docs/server-test.png)

### The panel on a phone

<img src="docs/phone-tunnels.png" width="300" alt="Tunnels on a phone"> <img src="docs/phone-modems.png" width="300" alt="Modems on a phone">

### Also
- Kill switch: a site that you choose is never opened outside the tunnel
- Separate DNS for Iranian and foreign sites, with spare servers
- Live connections and usage per device
- Backup and restore of the settings, and a diagnostic report without passwords and addresses

## Security
- Panel and router speak HTTPS. Only the installer file of the router can be fetched over plain HTTP too; that is why the command of the panel checks
  its SHA-256.
- Do not open port 8780 or the socks ports to the internet. From outside, use a VPN.
- Passwords and links stay in `/etc/mihomo` on the server, readable by root only.
- The backup file is not encrypted. It holds subscription addresses, node links and the logins of the tunnels. The token of the alert bot is not in it.
- To find their country, the exit IPs of the nodes are sent to ip-api.com and ip2location.io.
- No alert is sent before you switch the alerts on. Their text (names of modem, tunnel, subscription and device) passes the servers of Bale or Telegram.
- The kill switch is off at first. Switch it on in the panel for sites that must never be opened directly.
- Found a security problem? Open an issue that only says so, without details, and ask for a private contact.

## What has been tested
This layout (Proxmox, the OpenWrt router in a virtual machine and the tunnel server in a Debian 13 container) runs with two real modems on an Intel mini
PC with 16 GB of memory. A new installation on Ubuntu 24.04 was tested in Docker too.

Not tested yet: a very old computer or one with little memory, AMD processors, the tunnel server directly on a computer or in a full virtual machine, an
arm64 router, more than two modems, alerts through a real bot, and the certificate of the panel on phones.

## Uninstall
First switch DHCP on the modem back on, so that the devices have internet without the router. If you made router and server with this guide, just delete
machine 100 and container 101 in Proxmox.

<details>
<summary>Remove it from a router or server that you had before</summary>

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

</details>

## Names and licence
Services and paths keep the older names `nucpanel`, `nuctun` and `/etc/mihomo`. The tunnels run on xray; mihomo is only for AmneziaWG nodes.

MIT licence. Programs of others: [THIRD-PARTY.md](THIRD-PARTY.md)
