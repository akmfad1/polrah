#!/usr/bin/ucode
// nuctun-force: lists whose destination is one modem (dest line:*) must reach xray even when their address is Iranian:
// direct4 would send them straight out of the active modem. Called by nuctun-ctl.sh. Not for line:main: there direct4 is the
// wanted path, and the upload over one modem was 2-3 times faster without the router's TCP in between (2026-12-16).
//   ucode nuctun-force.uc tcp|udp MATCH   nft rules, one per list with addresses (limited to the ports of the list)
//   ucode nuctun-force.uc dns             dnsmasq nftset lines: addresses of the domain:/full: entries go to the set force_d4
//                                         (geosite: entries are not expanded: they work for foreign addresses only);
//                                         IPv6 addresses of the direct lists go to direct_d6 (chain v6 of nuctun-ctl.sh)
'use strict';
import { popen, readfile, glob } from 'fs';

const mode = ARGV[0], M = ARGV[1] ?? '';
const SRC = getenv('SRC') ?? '/etc/nuctun/nuctun.json', GEO = '/usr/share/v2ray/geoip.dat';
const on = filter(json(readfile(SRC)).lists, (l) => !l.off);
const lists = filter(on, (l) => index(l.dest, 'line:') == 0 && l.dest != 'line:main');

function geoip(cc) {
	let p = popen(`geoview -type geoip -input ${GEO} -list ${cc} -ipv6=false -lowmem=true`, 'r');
	let out = p.read('all');
	p.close();
	return filter(split(out, '\n'), (x) => match(x, /^[0-9.]+(\/[0-9]+)?$/));
}

if (mode == 'dns') {
	// a name guarded by the kill switch keeps its kill switch set (dnsmasq uses one nftset line per name)
	let guarded = [];
	for (let f in glob('/var/etc/dnsmasq.conf.*'))
		for (let ln in split(readfile(f), '\n'))
			if (index(ln, 'nftset=/') == 0) push(guarded, ...slice(split(ln, '/'), 1, -1));
	let seen = {};
	for (let l in on) for (let e in l.entries) {
		let m = match(e, /^(domain|full):([A-Za-z0-9._-]+)$/);
		if (!m || seen[m[2]]) continue;
		seen[m[2]] = true;
		if (!length(filter(guarded, (g) => m[2] == g || substr(m[2], -length(g) - 1) == '.' + g)))
			if (l.dest == 'direct') printf('nftset=/%s/6#inet#nuctun#direct_d6\n', m[2]);
			else if (index(lists, l) >= 0) printf('nftset=/%s/4#inet#nuctun#force_d4\n', m[2]);
	}
	exit(0);
}

const to = mode == 'udp' ? 'meta mark set 0x6e75 tproxy ip to :2101 accept' : 'redirect to :2101';
for (let l in lists) {
	if (l.network && index(l.network, mode) < 0) continue;
	let ips = [];
	for (let e in l.entries) {
		let g = match(e, /^geoip:([a-z0-9-]+)$/);
		if (g && g[1] != 'private') push(ips, ...geoip(g[1]));
		else if (match(e, /^[0-9]+\.[0-9.]+(\/[0-9]+)?$/)) push(ips, e);
	}
	if (length(ips))
		printf('\t\t%s ip daddr { %s } %s dport %s counter %s comment "line %s"\n', M, join(', ', uniq(ips)), mode,
			l.port ? '{ ' + replace(l.port, ',', ', ') + ' }' : '!= 53', to, l.name);
}
printf('\t\t%s ip daddr @force_d4 %s dport != 53 counter %s\n', M, mode, to);
