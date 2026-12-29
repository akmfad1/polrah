#!/usr/bin/ucode
// nuctun-gen: build an xray config from /etc/nuctun/nuctun.json (step 1 prototype, no nft, no real traffic).
//   ucode nuctun-gen.uc real [src]   real outbounds (socks to the tunnel server: {"v2": id} from /etc/nuctun/v2tunnels.json, or an old uci passwall2 node), socks-in 127.0.0.1:1171, api 127.0.0.1:10185
//   ucode nuctun-gen.uc dry  [src]   same rules, every outbound a blackhole, socks-in :1172, api :10186, access log /tmp/nuctun/acc-ours.log
//   ucode nuctun-gen.uc route [src]  like dry, but one blackhole outbound per list (L-<name>, L-default): used by the API 'route_test'
//                                    (NUCTUN_DEV=<mac>: as this LAN device sees it)
//   ucode nuctun-gen.uc ref          the live Passwall2 config turned into the same dry shape, socks-in :1173, log acc-ref.log
// Tags seen in the dry access logs are normalised: tunnel, claude (one per tunnel list), direct, block.
'use strict';
import { cursor } from 'uci';
import { readfile } from 'fs';

const mode = ARGV[0] || 'real';
const src = ARGV[1] || '/etc/nuctun/nuctun.json';
const LOGDIR = '/tmp/nuctun';

function out(cfg) { printf('%.2J\n', cfg); }

function sniff() {
	return { enabled: true, routeOnly: true, destOverride: ['http', 'tls', 'quic'] };
}

function dryLog(name) {
	return { loglevel: 'info', access: LOGDIR + '/acc-' + name + '.log' };
}

if (mode == 'ref') {
	let pw = json(readfile('/tmp/etc/passwall2/acl/acl_default.json'));
	const tmap = (t) => {
		if (index(t, 'default:') == 0) return 'tunnel';
		if (index(t, 'IR_Claude:') == 0) return 'claude';
		if (t == 'blackhole') return 'block';
		return t;
	};
	let outbounds = [];
	for (let t in ['tunnel', 'claude', 'direct', 'block'])
		push(outbounds, { tag: t, protocol: 'blackhole' });
	push(outbounds, { tag: 'dns-direct', protocol: 'freedom' });
	let rules = [];
	for (let r in pw.routing.rules) {
		let it = r.inboundTag ? r.inboundTag[0] : '';
		if (it == 'dns-in') continue;
		if (index(it, 'dns-in-') == 0) r.outboundTag = 'dns-direct';
		else r.outboundTag = tmap(r.outboundTag);
		push(rules, r);
	}
	pw.routing.rules = rules;
	pw.outbounds = outbounds;
	pw.log = dryLog('ref');
	pw.inbounds = [{ tag: 'socks-in', protocol: 'socks', listen: '127.0.0.1', port: 1173,
		settings: { udp: true, auth: 'noauth' }, sniffing: sniff() }];
	out(pw);
	exit(0);
}

const cfg = json(readfile(src));
cfg.lists = filter(cfg.lists, (l) => !l.off);   // a rule switched off (off: true) is kept in the file but not generated
const route = (mode == 'route');
const dry = (mode == 'dry' || route);
const isline = (d) => index(d, 'line:') == 0;
const ltag = (d) => d == 'line:main' ? 'direct' : 'l-' + substr(d, 5);   // dest line:<line id|both|main> -> outbound
const isip = (e) => !!match(e, /^geoip:|^[0-9.]+(\/[0-9]+)?$|^[0-9a-f:]*:[0-9a-f:]*(\/[0-9]+)?$/);

// A list with devices (MACs) counts only for these LAN devices. Each of them has two inbounds of its own on one port, and nft picks
// the port by the MAC of the packet (map dev_port, nuctun-force.uc dev): a changed address needs no new config, an unknown device
// is never taken for another one. DNS is asked per name, not per device, so these lists leave the DNS part alone.
const devTags = (m) => map(['tcp', 'udp'], (p) => 'd-' + replace(m, ':', '') + '-' + p);
let devs = [];
for (let l in cfg.lists) push(devs, ...(l.devices ?? []));
devs = sort(uniq(devs));
if (length(devs) > 90) die('more than 90 devices in the rules');   // ports 2110-2199

let cboth;   // country (tunnel of the tunnel server) that runs over both modems: the foreign part of dest line:both
let outbounds = [], balancers = [], rules = [], dnsServers = [], groupRules = [];
let bal = {};   // balancer tag -> initial country, or line:<name>

// A country whose value is an array is a group (loopback outbound + random balancer over the members).
// Web-only tunnels are ordinary tunnels here: their split is made on the tunnel server (v2ray-update web_only).

function target(dest, list) {
	if (route) return { outboundTag: 'L-' + (list ?? 'default') };
	if (isline(dest)) {   // real: a balancer named like the list, so the modem is switched live ("xray api bo")
		if (dry) return { outboundTag: 'l-' + substr(dest, 5) };
		bal[list] = dest;
		return { balancerTag: list };
	}
	if (dest == 'direct' || dest == 'block') return { outboundTag: dest };
	let cc = cfg.tunnel, tag = 'tunnel';
	if (index(dest, 'tunnel:') == 0) { cc = substr(dest, 7); tag = list; }
	else if (dest != 'tunnel') die('bad dest ' + dest);
	bal[tag] = cc;
	return { balancerTag: tag };
}

// outbounds
if (dry) {
	for (let t in ['direct', 'block'])
		push(outbounds, { tag: t, protocol: 'blackhole' });
	push(outbounds, { tag: 'dns-direct', protocol: 'freedom' });
} else {
	let u = cursor();
	// V2ray tunnels of the tunnel server: {"v2": "<tunnel id>"} -> /etc/nuctun/v2tunnels.json, written by the panel (CGI v2_sync);
	// a plain string is the old uci passwall2 node section; a missing tunnel becomes a blackhole (fail closed)
	let v2t = json(readfile(getenv('NUCTUN_V2T') ?? '/etc/nuctun/v2tunnels.json') ?? '{}') ?? {};
	for (let cc, sec in cfg.countries) {
		if (type(sec) == 'array') {   // group: loopback re-enters routing as inbound grp-<cc>, a balancer picks a member
			push(outbounds, { tag: 'o-' + cc, protocol: 'loopback', settings: { inboundTag: 'grp-' + cc } });
			push(balancers, { tag: 'g-' + cc, selector: map(sec, (m) => 'o-' + m), strategy: { type: 'random' } });
			push(groupRules, { inboundTag: ['grp-' + cc], balancerTag: 'g-' + cc });
			continue;
		}
		if (type(sec) == 'object' && v2t[sec.v2]?.line == 'both') cboth ??= cc;
		let ep = type(sec) == 'object' ? v2t[sec.v2] : { address: u.get('passwall2', sec, 'address'), port: u.get('passwall2', sec, 'port'),
			user: u.get('passwall2', sec, 'username'), pass: u.get('passwall2', sec, 'password') };
		if (!ep) { push(outbounds, { tag: 'o-' + cc, protocol: 'blackhole' }); continue; }
		push(outbounds, { tag: 'o-' + cc, protocol: 'socks', settings: {
			address: ep.address, port: int(ep.port), user: ep.user, pass: ep.pass, level: 0 },
			streamSettings: { sockopt: { mark: 28278 } } });   // 0x6e76: lets nft see (and in tests cut) only nuctun's own tunnel traffic
	}
	push(outbounds, { tag: 'direct', protocol: 'freedom' });
	push(outbounds, { tag: 'block', protocol: 'blackhole' });
}

// dns.tunnel and dns.direct hold up to 3 servers, comma separated: the next one is asked when the one before is silent for 2 s or
// fails. Names in a rule use only the servers of that rule (disableFallbackIfMatch), all others only the default ones (skipFallback).
const dnsAddrs = (s) => split(s, ',');
function addDns(addrs, extra) {
	for (let i, a in addrs)
		push(dnsServers, { ...a, ...extra, ...(i < length(addrs) - 1 ? { timeoutMs: 2000 } : extra.domains ? { finalQuery: true } : {}) });
}
const direct = map(dnsAddrs(cfg.dns.direct), (s) => { let a = split(s, ':'); return { address: a[0], port: int(a[1]) }; });
const viaTunnel = map(dnsAddrs(cfg.dns.tunnel), (s) => ({ address: s, port: 53 }));

// rules and dns servers, in list order (first match wins)
addDns(viaTunnel, { queryStrategy: 'UseIPv4', tag: 'dns-default' });
let dnsRules = [{ inboundTag: ['dns-default'], ...(dry ? { outboundTag: 'dns-direct' } : target('tunnel')) }];
let listRules = [];
for (let l in cfg.lists) {
	let t = target(l.dest, l.name);
	let doms = filter(l.entries, (e) => !isip(e)), ips = filter(l.entries, isip);
	let extra = {};
	if (l.network) extra.network = l.network; else extra.network = 'tcp,udp';
	if (l.port) extra.port = l.port;
	if (l.devices) { extra.inboundTag = []; for (let m in l.devices) push(extra.inboundTag, ...devTags(m)); }
	let add = (m) => push(listRules, { ...m, ...extra, ...t });
	if (length(doms)) add({ domain: doms, ruleTag: l.name + ' domains' });
	if (length(ips)) add({ ip: ips, ruleTag: l.name + ' ip' });
	if (!length(l.entries)) add({ ruleTag: l.name });
	if (length(doms) && l.dest != 'block' && !l.devices) {
		let tag = 'dns-' + l.name;
		// asked from here (out of the active modem), not through a tunnel; line:both also takes foreign names, which the ISP would answer falsely
		let here = l.dest == 'direct' || (isline(l.dest) && l.dest != 'line:both');
		addDns(here ? direct : viaTunnel, { domains: doms, skipFallback: true, queryStrategy: l.dest == 'direct' ? 'UseIP' : 'UseIPv4', tag });
		push(dnsRules, { inboundTag: [tag], ...(dry ? { outboundTag: 'dns-direct' } : !isline(l.dest) ? t : here ? { outboundTag: 'direct' } : target('tunnel')) });
	}
}
push(listRules, { ruleTag: 'default', network: 'tcp,udp', ...(route ? { outboundTag: 'L-default' } : target('tunnel')) });
// route mode: resolve like a LAN device does, through nuctun's client dnsmasq (:2104 -> live xray, per-list DNS through the
// tunnel). Asking cfg.dns.tunnel directly gets poisoned answers (youtube.com -> 10.10.34.36 -> geoip:private -> direct).
if (route) {
	dnsServers = [{ address: '127.0.0.1', port: 2104, queryStrategy: 'UseIPv4', tag: 'dns-route' }];
	dnsRules = [{ inboundTag: ['dns-route'], outboundTag: 'dns-direct' }];
}
rules = [{ inboundTag: ['api-in'], outboundTag: 'api' }, ...groupRules, ...dnsRules, ...listRules];

// client DNS (step 3): dnsmasq (nftset for the kill switch sets) forwards to dns-in; dns-out answers A and AAAA from xray's own dns
// module. It cannot answer other types (TXT, MX, SRV, ...): they are passed on, through the tunnel to the first server of dns.tunnel
// (dns-fwd brings them back into routing; no tunnel = no answer). dnsmasq sends the names of the direct lists to dns-in-direct
// (nuctun-force.uc dns), which passes them on to the first server of dns.direct.
let dnsOut = [];
for (let l in cfg.lists) {
	let doms = filter(l.entries, (e) => !isip(e));
	if (!length(doms) || l.devices) continue;
	push(dnsOut, l.dest == 'block' ? { domain: doms, action: 'return', rCode: 0 } : { domain: doms, action: 'hijack', qType: '1,28' });
}
push(dnsOut, { qType: '1,28', action: 'hijack' }, { rCode: 0, qType: 65, action: 'return' }, { action: 'direct' });
if (!dry) {
	let s = match(dnsAddrs(cfg.dns.tunnel)[0], /^(([a-z]+):\/\/)?([0-9.]+)(:([0-9]+))?/);   // 1.1.1.1, tcp://1.1.1.1:53, https://1.1.1.1/dns-query
	push(outbounds, { tag: 'dns-out', protocol: 'dns', settings: { rewriteNetwork: (s[2] ?? 'udp') == 'udp' ? 'udp' : 'tcp',
		rewriteAddress: s[3], rewritePort: int(s[5] ?? 53), rules: dnsOut }, streamSettings: { sockopt: { dialerProxy: 'dns-fwd' } } },
		{ tag: 'dns-fwd', protocol: 'loopback', settings: { inboundTag: 'dns-fwd' } },
		{ tag: 'dns-out-direct', protocol: 'dns', settings: { rewriteNetwork: 'udp',
			rewriteAddress: direct[0].address, rewritePort: direct[0].port, rules: dnsOut } });
	splice(rules, 1 + length(groupRules) + length(dnsRules), 0, { inboundTag: ['dns-in'], outboundTag: 'dns-out' },
		{ inboundTag: ['dns-in-direct'], outboundTag: 'dns-out-direct' }, { inboundTag: ['dns-fwd'], ...target('tunnel') });
}

// one outbound per modem line (dest line:<name>) and l-both = a loopback: Iranian addresses go to the random balancer g-both over
// all lines (each connection takes one modem; wanfailover pins g-both while a modem is down), the rest to the tunnel over both
// modems (default tunnel when there is none). Two socks ports for the LAN, for single programs, always go out directly, foreign
// too: 2107 (both-in) over both modems, 2108 (one-in) over the modem chosen in the panel (proxy_line); route mode: one blackhole per list
let lanip;
if (route) { for (let l in [...cfg.lists, { name: 'default' }]) push(outbounds, { tag: 'L-' + l.name, protocol: 'blackhole' }); }
else if (dry) { for (let n in [...keys(cfg.lines), 'both', 'main']) push(outbounds, { tag: 'l-' + n, protocol: 'blackhole' }); }
else {
	let ub = require('ubus').connect(), net = cursor();
	for (let n, ifc in cfg.lines) {
		let dev = ub.call('network.interface.' + ifc, 'status')?.l3_device ?? net.get('network', ifc, 'device');   // unplugged: from uci
		if (!dev) die('no device for line ' + n);
		push(outbounds, { tag: 'l-' + n, protocol: 'freedom', streamSettings: { sockopt: { interface: dev } } });
	}
	push(outbounds, { tag: 'l-both', protocol: 'loopback', settings: { inboundTag: 'grp-l-both' } });
	push(balancers, { tag: 'g-both', selector: map(keys(cfg.lines), (n) => 'l-' + n), strategy: { type: 'random' } });
	let from = { inboundTag: ['grp-l-both'] };
	unshift(rules, { inboundTag: ['both-in'], balancerTag: 'g-both' }, { inboundTag: ['one-in'], ...target('line:' + (cfg.proxy_line ?? keys(cfg.lines)[0]), 'one-in') },
		{ ...from, ip: ['geoip:ir'], balancerTag: 'g-both' }, { ...from, ...(cboth ? { outboundTag: 'o-' + cboth } : target('tunnel')) });
	lanip = net.get('network', 'lan', 'ipaddr');   // 192.168.1.2, or a list of addresses with /prefix (new OpenWrt)
	lanip = split(type(lanip) == 'array' ? lanip[0] : lanip, '/')[0];
}

// balancers: one selector, switched live with `xray api bo`
for (let tag, cc in bal) {
	let sel = dry ? 'dry-' + tag : isline(cc) ? ltag(cc) : 'o-' + cc;
	if (dry) push(outbounds, { tag: sel, protocol: 'blackhole' });
	push(balancers, { tag, selector: [sel], strategy: { type: 'random' } });
}

// a transparent inbound pair (nft table inet nuctun redirects TCP / tproxies UDP here)
function redir(port, tags) {
	return map(['tcp', 'udp'], (p, i) => ({ tag: tags[i], protocol: 'tunnel', port, sniffing: sniff(),
		settings: { allowedNetwork: p, followRedirect: true }, streamSettings: { sockopt: { tproxy: p == 'tcp' ? 'redirect' : 'tproxy' } } }));
}
let devIn = [];
for (let i, m in devs) push(devIn, ...redir(2110 + i, devTags(m)));

// real: info level for the 'sniffed domain' lines (TLS SNI / HTTP Host per session); nuctun-hist turns them into
// sni.log (ip -> name) and keeps xray-info.log small
const dev = getenv('NUCTUN_DEV');
const port = route ? 1174 : dry ? 1172 : 1171, apiPort = route ? 10187 : dry ? 10186 : 10185;
out({
	log: route ? dryLog('route') : dry ? dryLog('ours') : { loglevel: 'info', error: LOGDIR + '/xray-info.log', access: LOGDIR + '/access.log' },
	api: { tag: 'api', services: ['RoutingService', 'StatsService', 'LoggerService'] },
	...(dry ? {} : { stats: {}, policy: { system: { statsOutboundUplink: true, statsOutboundDownlink: true, statsInboundUplink: true, statsInboundDownlink: true } } }),
	dns: { queryStrategy: 'UseIP', disableFallbackIfMatch: true, disableCache: false,
		hosts: { 'dns.google.com': '8.8.8.8', 'cloudflare-dns.com': '1.1.1.1' }, tag: 'dns-global', servers: dnsServers },
	inbounds: [
		{ tag: route && dev ? devTags(dev)[0] : 'socks-in', protocol: 'socks', listen: '127.0.0.1', port, settings: { udp: true, auth: 'noauth' }, sniffing: sniff() },
		{ tag: 'api-in', protocol: 'tunnel', listen: '127.0.0.1', port: apiPort, settings: { address: '127.0.0.1' } },
		...(dry ? [] : [
			...map([['both-in', 2107], ['one-in', 2108]], (p) => ({ tag: p[0], protocol: 'socks', listen: lanip, port: p[1], settings: { udp: false, auth: 'noauth' } })),
			...map([['dns-in', 2102], ['dns-in-direct', 2103]], (p) => ({ tag: p[0], protocol: 'tunnel', listen: '127.0.0.1', port: p[1], settings: { allowedNetwork: 'tcp,udp' } }))]),
		...(dry ? [] : [...redir(2101, ['tcp_redir', 'udp_redir']), ...devIn]),
	],
	outbounds,
	routing: { domainStrategy: 'IPOnDemand', domainMatcher: 'hybrid', balancers, rules },
	// splice off: a direct connection would be counted only when it ends, and the map would show no speed during a download
	env: { XRAY_LOCATION_ASSET: '/usr/share/v2ray/', XRAY_BUF_SPLICE: 'disable' },
});
