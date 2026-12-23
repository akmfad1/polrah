#!/usr/bin/python3
"""Lines (modems) and LAN of the tunnel server: /etc/mihomo/net.json, read by v2ray-api, v2ray-update, awg-bridge and links2xray.pl.

  {"lan":    {"ip": "192.168.1.6", "dev": "eth0", "net": "192.168.1.0/24"},   address the panel and the tunnels listen on
   "router": "192.168.1.2",                                                    OpenWrt router, "" = none
   "dns":    ["192.168.1.1"],                                                  resolvers of xray for the node names
   "lines":  [{"id": "main", "n": 0, "name": "...", "dev": "eth0", "enabled": true, "modem": "none|zlt|hilink", "host": "",
               "iface": "wan", "ip": {"mode": "system|dhcp|static", "addr": "10.0.0.2/24", "gw": "10.0.0.1"}}, ...]}

The order of the lines is their priority. id never changes (tunnels, history and the router refer to it); n (0..9) is the digit
of the line in the xray outbound tags e<n>|<node>. iface = the interface of the same modem on the router.

  netcfg.py show      net.json with lan.re (regex of the LAN addresses); a missing file is made from the network cards found
  netcfg.py nics      the network cards of this server
  netcfg.py up        apply the dhcp and static lines (nucpanel-net.service); "system" lines belong to the OS
  netcfg.py bound|renew|deconfig ...   called by udhcpc for a dhcp line"""
import ipaddress, json, os, re, subprocess, sys

E = os.environ.get("V2_ETC", "/etc/mihomo")
FILE = E + "/net.json"
MAX_LINES = 4
ID_RE = re.compile(r"^[a-z][a-z0-9]{0,15}$")
DEV_RE = re.compile(r"^[A-Za-z0-9_.@-]{1,15}$")
RESERVED = ("auto", "both", "main", "chain", "direct", "block")   # words used beside line ids
MODEMS = ("none", "zlt", "hilink")
SKIP_DEV = re.compile(r"^(lo|docker|veth|br-|virbr|tun|tap|wg|bond|dummy|sit|ip6|gre|erspan)")


def _ip(*args):
    try:
        return json.loads(subprocess.run(["ip", "-j", *args], capture_output=True, text=True, timeout=5).stdout or "[]")
    except Exception:
        return []


def nics():
    """[{dev, mac, up, addr, gw}] of the real network cards."""
    gw = {}
    for r in _ip("-4", "route", "show", "default"):
        gw.setdefault(r.get("dev"), r.get("gateway", ""))
    res = []
    for d in _ip("-4", "addr"), _ip("link"):
        for i in d:
            name = i.get("ifname", "").split("@")[0]
            if SKIP_DEV.match(name) or any(x["dev"] == name for x in res):
                continue
            a = next((x for x in i.get("addr_info", []) if x.get("scope") == "global"), None)
            res.append({"dev": name, "mac": i.get("address", ""), "up": "LOWER_UP" in i.get("flags", []),
                        "addr": "%s/%d" % (a["local"], a["prefixlen"]) if a else "", "gw": gw.get(name, "")})
    return sorted(res, key=lambda x: x["dev"])


def lan_re(net):
    """Regex of the addresses of an IPv4 network (jq and perl cannot compare with a prefix)."""
    n = ipaddress.ip_network(net, strict=False)
    full, part = divmod(n.prefixlen, 8)
    o = str(n.network_address).split(".")
    s = "".join(x + r"\." for x in o[:full])
    if part:
        first = int(o[full])
        s += "(" + "|".join(str(first + i) for i in range(2 ** (8 - part))) + ")" + (r"\." if full < 3 else "$")
    elif full == 4:
        s = s[:-2] + "$"
    return "^" + s


def errors(c):
    """What is wrong with a net.json (empty list = usable)."""
    err, ok_ip = [], lambda s: _valid(ipaddress.IPv4Address, s)
    lan = c.get("lan") or {}
    if not (ok_ip(lan.get("ip")) and DEV_RE.match(str(lan.get("dev", ""))) and _valid(ipaddress.IPv4Network, lan.get("net"), strict=False)):
        err.append("lan: ip, dev and net are needed")
    if c.get("router") and not ok_ip(c["router"]):
        err.append("router: an IPv4 address or empty")
    if not c.get("dns") or not all(ok_ip(x) for x in c["dns"]) or len(c["dns"]) > 4:
        err.append("dns: 1 to 4 IPv4 addresses")
    lines = c.get("lines") or []
    if not 0 < len(lines) <= MAX_LINES:
        err.append("lines: 1 to %d" % MAX_LINES)
    if lines and not any(l.get("enabled") for l in lines):
        err.append("lines: at least one must be on")
    for k in ("id", "n", "dev"):
        if len({l.get(k) for l in lines}) != len(lines):
            err.append("lines: %s must be different" % k)
    for l in lines:
        who, ip = "line %s: " % l.get("id"), l.get("ip") or {}
        if not ID_RE.match(str(l.get("id", ""))) or l["id"] in RESERVED:
            err.append(who + "bad id (a-z, 0-9, starts with a letter, up to 16)")
        if not (isinstance(l.get("n"), int) and 0 <= l["n"] <= 9):
            err.append(who + "bad n")
        if not DEV_RE.match(str(l.get("dev", ""))):
            err.append(who + "bad network card")
        if not 0 < len(str(l.get("name", ""))) <= 24:
            err.append(who + "name: 1 to 24 characters")
        if l.get("modem", "none") not in MODEMS:
            err.append(who + "modem: " + " | ".join(MODEMS))
        if l.get("host") and not ok_ip(l["host"]):
            err.append(who + "modem address must be an IPv4 address")
        if l.get("iface") and not re.match(r"^[A-Za-z0-9_]{1,15}$", str(l["iface"])):
            err.append(who + "bad router interface")
        mode = ip.get("mode", "system")
        if mode not in ("system", "dhcp", "static"):
            err.append(who + "ip mode: system | dhcp | static")
        elif mode != "system" and l.get("dev") == lan.get("dev"):
            err.append(who + "the card of the panel's own address is not changed from the panel")
        elif mode == "static" and not (_valid(ipaddress.IPv4Interface, ip.get("addr")) and "/" in ip["addr"] and ok_ip(ip.get("gw"))
                                       and ipaddress.IPv4Address(ip["gw"]) in ipaddress.IPv4Interface(ip["addr"]).network):
            err.append(who + "static: address with prefix (10.0.0.2/24) and a gateway in the same network")
    return err


def _valid(cls, v, **kw):
    try:
        return bool(isinstance(v, str) and cls(v, **kw))
    except ValueError:
        return False


def save(c):
    c = {**c, "lan": {k: c["lan"][k] for k in ("ip", "dev", "net")}}   # without the computed lan.re
    fd = os.open(FILE + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(c, f, ensure_ascii=False, indent=1)
    os.replace(FILE + ".new", FILE)


def detect():
    """A first net.json: one line per network card that has a gateway; the panel listens on the first one."""
    found = [n for n in nics() if n["addr"] and n["gw"]] or [n for n in nics() if n["addr"]]
    if not found:
        sys.exit("netcfg: no network card with an IPv4 address")
    lan = found[0]
    return {"lan": {"ip": lan["addr"].split("/")[0], "dev": lan["dev"], "net": str(ipaddress.ip_interface(lan["addr"]).network)}, "router": "",
            "dns": ([n["gw"] for n in found if n["gw"]] or ["1.1.1.1"])[:4],
            "lines": [{"id": "line%d" % (i + 1), "n": i, "name": "خط %d" % (i + 1), "dev": n["dev"], "enabled": True, "modem": "none", "host": n["gw"],
                       "iface": "", "ip": {"mode": "system"}} for i, n in enumerate(found[:MAX_LINES])]}


def load():
    """net.json plus lan.re. Exits on a broken file: guessing here could send traffic out of the wrong modem."""
    if not os.path.exists(FILE):
        if os.path.exists(E + "/tunnels.json"):   # tunnels name their lines: new ids would not fit them
            sys.exit("netcfg: %s is missing on a server that already has tunnels; write it first" % FILE)
        save(detect())
    try:
        with open(FILE, encoding="utf-8") as f:
            c = json.load(f)
        err = errors(c)
    except (OSError, ValueError, AttributeError, TypeError) as e:
        err = [str(e)]
    if err:
        sys.exit("netcfg: %s: %s" % (FILE, "; ".join(err)))
    c["lan"]["re"] = lan_re(c["lan"]["net"])
    return c


def enabled(c):
    return [l for l in c["lines"] if l.get("enabled")]


def lan_line(c):
    """The line LAN nodes are built on: the one of the panel's own card, else the first."""
    on = enabled(c)
    return next((l for l in on if l["dev"] == c["lan"]["dev"]), on[0])


def _run(*args):
    return subprocess.run(args, capture_output=True, text=True).returncode == 0


def set_addr(l, addr, gw):
    """Exactly this address ("" = none) on the card, and a default route of its own (sockets bound to the card need one)."""
    dev = l["dev"]
    _run("ip", "link", "set", dev, "up")
    for n in nics():
        if n["dev"] == dev and n["addr"] and n["addr"] != addr:
            _run("ip", "-4", "addr", "flush", "dev", dev, "scope", "global")
    ok = not addr or _run("ip", "addr", "replace", addr, "dev", dev)
    return _run("ip", "route", "replace", "default", "via", gw, "dev", dev, "metric", str(200 + l["n"])) and ok if gw else ok


def up():
    ok = True
    for l in enabled(load()):
        ip = l.get("ip") or {}
        if ip.get("mode") == "static":
            ok = set_addr(l, ip["addr"], ip["gw"]) and ok
        elif ip.get("mode") == "dhcp":
            _run("ip", "link", "set", l["dev"], "up")
            ok = _run("udhcpc", "-b", "-S", "-i", l["dev"], "-s", os.path.abspath(__file__)) and ok
    return ok


def lease(event):
    l = next((x for x in load()["lines"] if x["dev"] == os.environ.get("interface")), None)
    if l and event in ("bound", "renew"):
        pfx = ipaddress.ip_network("0.0.0.0/" + os.environ.get("subnet", "255.255.255.0")).prefixlen
        set_addr(l, "%s/%d" % (os.environ["ip"], pfx), os.environ.get("router", "").split(" ")[0])


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "show":
        print(json.dumps(load(), ensure_ascii=False))
    elif cmd == "nics":
        print(json.dumps(nics()))
    elif cmd == "up":
        sys.exit(0 if up() else 1)
    elif cmd in ("bound", "renew", "deconfig", "leasefail", "nak"):
        lease(cmd)
    else:
        sys.exit(__doc__)
