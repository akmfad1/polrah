#!/usr/bin/ucode
// nuctun API (uhttpd CGI): /cgi-bin/nuctun?a=<action>   (step 4)
// Every request needs "Authorization: Bearer <uci nucpanel.main.token>" (same token as the nucpanel API).
// Reads: status, lists, nodes, probe, probe_all, paths (live=1: conntrack, hist=1: history), route_test, dns_test, tcping
// V2ray tunnels of the tunnel server: POST v2_sync (from the panel) writes /etc/nuctun/v2tunnels.json and the
//   {"v2": id} entries of nuctun.json countries; status and lists add names {cc: display name}.
// Changes (POST): set_tunnel, set_list_dest, list_save, list_delete, list_move, set_modem, v2ray_prefer, dns_save,
//                 start, stop, restart, redirect_up, redirect_down, redirect_keep
// Geo files: GET geo; POST geo_source {geoip, geosite} | {reset}, geo_update?mode=check|install
'use strict';
import { cursor } from 'uci';
import { popen, readfile, writefile, rename, unlink, stat, open, stdin } from 'fs';
import { rand } from 'math';

const ETC = '/etc/nuctun', TMP = '/tmp/nuctun';
const SRC = ETC + '/nuctun.json', CTL = ETC + '/nuctun-ctl.sh', GEN = ETC + '/nuctun-gen.uc', V2T = ETC + '/v2tunnels.json';
const API = '--server=127.0.0.1:10185', PANEL_CA = '/etc/nucpanel/panel-ca.crt';
const uci = cursor();

// ---------- helpers ----------
function reply(code, obj) {
	printf('Status: %s\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n\r\n', code);
	print(type(obj) == 'string' ? obj : sprintf('%J', obj));
	exit(0);
}
function fail(msg, code) { reply(code ?? '400 Bad Request', { ok: false, error: msg }); }
function q1(s) { return "'" + replace('' + s, "'", "'\\''") + "'"; }
function sh(cmd) {
	let p = popen(cmd + ' 2>&1', 'r');
	if (!p) return '';
	let out = p.read('all');
	p.close();
	return out ?? '';
}
function shok(cmd) { return system(cmd + ' >/dev/null 2>&1') == 0; }
function jread(path, def) { try { return json(readfile(path)); } catch (e) { return def; } }
function jwrite(path, obj) { writefile(path + '.new', sprintf('%.2J\n', obj)); rename(path + '.new', path); }
function now() { return time(); }
function xray_pid() {
	let pid = trim(readfile(TMP + '/xray.pid') ?? '');
	return (pid != '' && shok('kill -0 ' + pid)) ? int(pid) : 0;
}
function event(kind, text) {
	let d = '/tmp/nucpanel', idf = d + '/event.id';
	let id = int(trim(readfile(idf) ?? '0')) + 1;
	writefile(idf, '' + id);
	let f = open(d + '/events.jsonl', 'a');
	if (f) { f.write(sprintf('%J\n', { id, t: now(), kind, text })); f.close(); }
	sh('logger -t nuctun ' + q1(kind + ': ' + text));
}

// ---------- request ----------
let query = {};
for (let kv in split(getenv('QUERY_STRING') ?? '', '&')) {
	let m = match(kv, /^([^=]+)=(.*)$/);
	if (m) query[m[1]] = replace(replace(m[2], '+', ' '), /%([0-9a-fA-F]{2})/g, (x, h) => chr(hex(h)));
}
const main = uci.get_all('nucpanel', 'main') ?? {};   // token_old, https_only: see np.auth in nucpanel.lua
const auth = match(getenv('HTTP_AUTHORIZATION') ?? '', /^Bearer +([^ ]+)$/);
if (main.https_only == '1' && getenv('HTTPS') != 'on') fail('HTTPS only', '403 Forbidden');
if (!auth || !(auth[1] in [main.token, main.token_old])) fail('bad token', '403 Forbidden');
const post = getenv('REQUEST_METHOD') == 'POST';
function need_post() { if (!post) fail('POST required', '405 Method Not Allowed'); }
function body() {
	if (int(getenv('CONTENT_LENGTH') ?? 0) > 262144) fail('body too large', '413 Payload Too Large');
	try { return json(stdin.read('all') ?? ''); } catch (e) { fail('bad JSON body'); }
}
function max(a, b) { return a > b ? a : b; }
function min(a, b) { return a < b ? a : b; }

// ---------- config ----------
function load() { return jread(SRC, null) ?? fail('cannot read ' + SRC, '500 Internal Server Error'); }
function cc_ok(cfg, cc) { return cc && cfg.countries[cc] != null; }
function dest_ok(cfg, d) {
	if (d == 'direct' || d == 'block' || d == 'tunnel') return true;
	if (d == 'line:both' || d == 'line:main') return true;   // both modems: Iran direct, foreign through the tunnel over both / the active modem
	let m = match(d, /^(tunnel|line):([a-z0-9_]+)$/);
	return m != null && (m[1] == 'tunnel' ? cfg.countries[m[2]] != null : cfg.lines[m[2]] != null);
}
const NAME = /^[a-z0-9_]{1,24}$/;
const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;
const ENTRY = /^[^[:space:]"'\\<>]{1,200}$/;

// balancer tag -> initial country or line:<name> (persisted), the same rules as nuctun-gen.uc
function balancers(cfg) {
	let b = { tunnel: cfg.tunnel, 'one-in': 'line:' + (cfg.proxy_line ?? keys(cfg.lines)[0]) };
	for (let l in cfg.lists) { let m = !l.off && match(l.dest, /^(tunnel:|line:)(.+)$/); if (m) b[l.name] = m[1] == 'line:' ? l.dest : m[2]; }   // an off rule has no balancer
	return b;
}
// live selection of a balancer from the running xray ('' when unreachable)
function live(tag) {
	if (!xray_pid()) return '';
	let out = sh('xray api bi ' + API + ' ' + tag);
	let ov = match(out, /Selecting Override:[^\n]*\n[ \t]+[0-9]+[ \t]+([^ \n]+)/);
	let sl = match(out, /Selects:[^\n]*\n[ \t]+[0-9]+[ \t]+([^ \n]+)/);
	let o = ov ? ov[1] : (sl ? sl[1] : '');
	return index(o, 'o-') == 0 ? substr(o, 2) : index(o, 'l-') == 0 ? 'line:' + substr(o, 2) : o == 'direct' ? 'line:main' : '';
}

// validate a source file with the generator and xray -test; returns '' or the error text
function check_src(path) {
	let r = sh(`ucode ${GEN} real ${path} > ${TMP}/check.json`);
	if (r != '') return 'generator: ' + trim(r);
	let t = sh(`xray run -test -c ${TMP}/check.json`);
	return index(t, 'Configuration OK') >= 0 ? '' : 'xray -test: ' + trim(substr(t, -400));
}
function restart_xray() {   // procd respawns xray with the new config; the redirect stays
	let r = sh(`sh ${CTL} reload`);
	return xray_pid() != 0 ? '' : trim(r);
}
// which list and exit each target gets: throw-away xray with one blackhole per list (nothing leaves the router)
function route_decide(cfg, targets, path, dev) {   // target = name or name:port (80); path = source file (SRC); dev = as this LAN device (MAC)
	let R = TMP + '/route.json', P = TMP + '/route.pid';
	let e = sh(`NUCTUN_DEV=${dev ?? ''} ucode ${GEN} route ${path ?? SRC} > ${R}`);
	if (e != '') fail('generator: ' + trim(e), '500 Internal Server Error');
	sh(`[ -f ${P} ] && kill $(cat ${P}); rm -f ${TMP}/acc-route.log`);
	sh(`nohup xray run -c ${R} > ${TMP}/route.out 2>&1 & echo $! > ${P}`);
	for (let i = 0; i < 30 && !shok('nc -z 127.0.0.1 1174'); i++) sleep(100);
	let cmds = join(' & ', map(targets, (t) => `curl -s -m 3 -o /dev/null --socks5-hostname 127.0.0.1:1174 ${q1('http://' + t + '/')}`));
	sh(`( ${cmds} & wait )`);   // all at once: 20 targets stay far below the 60 s CGI limit
	sleep(200);
	let log = readfile(TMP + '/acc-route.log') ?? '';
	sh(`kill $(cat ${P}); rm -f ${P}`);
	let bal = balancers(cfg), res = [];
	for (let t in targets) {
		let r = { target: t, list: 'default', dest: 'tunnel' };
		let m = match(log, regexp('accepted tcp:' + replace(t, '.', '\\.') + (index(t, ':') < 0 ? ':80' : '') + ' \\[[^ ]+ -> L-([a-z0-9_]+)\\]'));
		if (!m) { r.error = 'no decision (target unreachable for the test?)'; push(res, r); continue; }
		r.list = m[1];
		let l = filter(cfg.lists, (x) => x.name == m[1])[0];
		r.dest = l ? l.dest : 'tunnel';
		let tl = match(r.dest, /^tunnel:(.+)$/);
		r.exit = r.dest == 'tunnel' ? 'tunnel ' + uc(live('tunnel') || cfg.tunnel) : tl ? 'tunnel ' + uc(live(m[1]) || tl[1]) : r.dest;
		push(res, r);
	}
	return res;
}
// The panel and the agent measure the default tunnel with these two (probe_many, tunnel_url): a rule that catches one of them would
// show the latency and the exit of another path. Returns '' or the error text.
function check_probes(cfg) {
	for (let r in route_decide(cfg, ['cp.cloudflare.com:80', 'www.cloudflare.com:443'], SRC + '.new'))
		if (r.dest != 'tunnel') return `قانون ${r.list} آدرس ${split(r.target, ':')[0]} را هم می‌گیرد. پنل تأخیر و کشور تونل پیش‌فرض را با این آدرس می‌سنجد؛ آن را از قانون بیرون بگذارید.`;
	return '';
}
// what xray is built from: everything but the rules switched off
function applied(cfg) { return sprintf('%J', { ...cfg, lists: filter(cfg.lists, (l) => !l.off) }); }
// save a changed source: validate, back up, write, restart xray when running and the change concerns it
function commit(cfg, what) {
	let same = applied(cfg) == applied(load());
	writefile(SRC + '.new', sprintf('%.2J\n', cfg));   // same directory as SRC: rename() cannot cross filesystems
	let e = check_src(SRC + '.new');
	if (e == '' && sprintf('%J', cfg.lists) != sprintf('%J', load().lists)) e = check_probes(cfg);
	if (e != '') { unlink(SRC + '.new'); fail(e); }
	sh(`cp ${SRC} ${SRC}.bak`);
	if (!rename(SRC + '.new', SRC)) fail('could not write ' + SRC, '500 Internal Server Error');
	let restarted = false;
	if (!same && xray_pid()) {
		let r = restart_xray();
		if (r != '') fail('saved, but xray did not start: ' + r, '500 Internal Server Error');
		restarted = true;
	}
	event('nuctun', what);
	return restarted;
}

// ---------- statistics (speed) ----------
function speeds() {
	let out = sh(`xray api statsquery ${API} -pattern 'bound>>>'`);   // outbounds, and the two direct socks ports (both-in, one-in)
	let cur = {};
	try { for (let s in json(out).stat) { let m = match(s.name, /^(outbound>>>|inbound>>>)(.+)>>>traffic>>>(up|down)link$/); if (!m || (m[1] == 'inbound>>>' && m[2] != 'both-in' && m[2] != 'one-in')) continue; m = [0, m[2], m[3]]; if (m) cur[m[1] + '.' + m[2]] = int(s.value); } } catch (e) { return {}; }
	// "bypass": traffic that never reaches xray (direct4, e.g. Iran), nft counters of nuctun-ctl.sh (count_nft)
	try { for (let o in json(sh('nft -j list counters table inet nuctun 2>/dev/null')).nftables) { let m = match(o.counter?.name ?? '', /^bypass_(up|down)$/); if (m) cur['bypass.' + m[1]] = int(o.counter.bytes); } } catch (e) {}
	// l-both loops back into the l-<line> outbounds, which count it; the dns ones are helpers of dns-out (nuctun-gen.uc)
	for (let t in ['l-both', 'dns-fwd', 'dns-out-direct']) { delete cur[t + '.up']; delete cur[t + '.down']; }
	let prev = jread(TMP + '/stats.json', {}), t = now();
	let rate = prev.rate ?? {};
	if (prev.t && t - prev.t >= 2) {
		rate = {};
		for (let k, v in cur) rate[k] = max(0, int((v - (prev.c[k] ?? v)) / (t - prev.t)));
		jwrite(TMP + '/stats.json', { t, c: cur, rate });
	} else if (!prev.t) jwrite(TMP + '/stats.json', { t, c: cur, rate: {} });
	let res = {};
	for (let k, v in cur) { let m = split(k, '.'); res[m[0]] ??= { up_total: 0, down_total: 0, up: 0, down: 0 }; res[m[0]][m[1] + '_total'] = v; res[m[0]][m[1]] = rate[k] ?? 0; }
	return res;
}

// ---------- probes ----------
// probe_many([[key, proxy, extra], ...]) runs every probe at once (probe_all must stay far below the 60 s CGI limit of uhttpd)
function probe_many(list) {
	let id = sprintf('%d%d', now(), rand() % 100000), cmd = '', res = {};
	for (let i = 0; i < length(list); i++) {
		let c = `curl -s -m 8 --connect-timeout 5 ${list[i][2]} -x ${list[i][1]}`;
		cmd += `${c} -w '\\n%{time_total}' https://www.cloudflare.com/cdn-cgi/trace > ${TMP}/pr1.${id}.${i} & ${c} -o /dev/null -w '%{time_total}' http://cp.cloudflare.com/generate_204 > ${TMP}/pr2.${id}.${i} & `;
	}
	sh(`( ${cmd}wait )`);
	for (let i = 0; i < length(list); i++) {
		let f1 = `${TMP}/pr1.${id}.${i}`, f2 = `${TMP}/pr2.${id}.${i}`;
		let a = readfile(f1) ?? '', b = trim(readfile(f2) ?? ''); unlink(f1); unlink(f2);
		let r = { t: now() };
		let ip = match(a, /ip=([^\n]+)/), loc = match(a, /loc=([^\n]+)/), colo = match(a, /colo=([^\n]+)/);
		if (ip) { r.ip = ip[1]; r.loc = loc?.[1]; r.colo = colo?.[1]; }
		let ms = match(b, /^([0-9]+)\.([0-9]{3})/);
		if (ms && ip) r.ms = int(ms[1]) * 1000 + int(ms[2]);
		r.ok = !!ip;
		res[list[i][0]] = r;
	}
	return res;
}
// proxy of one country's node: [proxy, curl args] or a finished result (group / unknown tunnel)
function probe_target(cfg, cc) {
	let sec = cfg.countries[cc];
	if (type(sec) == 'array') return { t: now(), ok: false, group: true };   // a group has no node of its own
	if (type(sec) == 'object') {   // V2ray tunnel of the tunnel server: its socks endpoint from v2tunnels.json
		let v = jread(V2T, {})[sec.v2];
		if (!v) return { t: now(), ok: false, error: 'unknown V2ray tunnel ' + sec.v2 };
		return [`socks5h://${v.address}:${v.port}`, '--proxy-user ' + q1(v.user + ':' + v.pass)];
	}
	let u = (x) => uci.get('passwall2', sec, x);
	return [`socks5h://${u('address')}:${u('port')}`, '--proxy-user ' + q1(u('username') + ':' + u('password'))];
}
// cc list ('' = through nuctun's own socks, what the rules really do); results cached 8 s in /tmp/nuctun/probe.json
function probe(ccs) {
	let cache = jread(TMP + '/probe.json', {}), res = {}, todo = [], cfg = null;
	for (let cc in ccs) {
		let k = cc || 'default';
		if (cache[k] && now() - cache[k].t < 8 && cache[k].ok) { res[k] = cache[k]; continue; }
		if (cc == '') { push(todo, [k, 'socks5h://127.0.0.1:1171', '']); continue; }
		cfg ??= load();
		let t = probe_target(cfg, cc);
		if (type(t) == 'array') push(todo, [k, ...t]); else res[k] = t;
	}
	if (length(todo)) {
		let got = probe_many(todo);
		cache = jread(TMP + '/probe.json', {});
		for (let k, r in got) { res[k] = r; cache[k] = r; }
		jwrite(TMP + '/probe.json', cache);
	}
	return res;
}

// ---------- the tunnel server (V2ray service) ----------
function v2(method, path, timeout) {
	let a = uci.get('nucpanel', 'v2ray', 'address'), p = uci.get('nucpanel', 'v2ray', 'port') ?? '8780', t = uci.get('nucpanel', 'v2ray', 'token');
	if (!a || !t) return null;
	let ca = stat(PANEL_CA) ? '--cacert ' + PANEL_CA : '';
	let out = sh(`curl -s -m ${timeout ?? 8} --connect-timeout 2 ${ca} -X ${method} -H ${q1('Authorization: Bearer ' + t)} http${ca ? 's' : ''}://${a}:${p}/${path}`);
	try { return json(out); } catch (e) { return null; }
}

// ---------- actions ----------
const A = {};

// ---------- V2ray tunnels of the tunnel server ----------
function v2names(cfg) {
	let t = jread(V2T, {}), n = {};
	for (let cc, sec in cfg.countries) if (type(sec) == 'object' && t[sec.v2]?.name) n[cc] = t[sec.v2].name;   // unnamed: the panel shows the country
	return n;
}
function v2used(cfg, cc) {
	if (cfg.tunnel == cc) return true;
	for (let l in cfg.lists) if (l.dest == 'tunnel:' + cc) return true;
	for (let k, sec in cfg.countries) if (type(sec) == 'array' && index(sec, cc) >= 0) return true;
	return false;
}
A.status = () => {
	let cfg = load(), pid = xray_pid();
	let ns = jread('/tmp/nucpanel/status.json', {});
	let res = { ok: true, t: now(), running: pid != 0, pid, tunnel: cfg.tunnel, modems: ns.modems ?? [], failover: ns.failover ?? {}, lists: [] };
	let bal = balancers(cfg);
	if (pid) {
		res.speed = speeds();
		for (let tag, cc in bal) { let l = live(tag); if (l) bal[tag] = l; }
		res.tunnel = bal.tunnel;
		// the direct socks ports: not exits, so not in speed
		let open = sh('netstat -nt');
		res.proxies = map([['both-in', 2107, 'both'], ['one-in', 2108, substr(bal['one-in'], 5)]], (p) => ({ ...(res.speed[p[0]] ?? {}), port: p[1], line: p[2],
			conns: length(match(open, regexp(':' + p[1] + ' +[0-9.:]+ +ESTABLISHED', 'g')) ?? []) }));
		delete res.speed['both-in']; delete res.speed['one-in'];
		let p = jread(TMP + '/probe.json', {}).default;
		if (p) res.probe = { ...p, age: now() - p.t };
	}
	for (let l in cfg.lists)
		push(res.lists, { name: l.name, dest: l.dest, entries: length(l.entries), country: bal[l.name], network: l.network, port: l.port, off: l.off });
	res.countries = keys(cfg.countries);
	res.names = v2names(cfg);
	res.v2 = {};   // cc -> tunnel id (speed per tunnel in the panel)
	for (let cc, sec in cfg.countries) if (type(sec) == 'object') res.v2[cc] = sec.v2;
	res.lines = keys(cfg.lines);
	res.redirect = shok('nft list table inet nuctun')
		? { device: trim(readfile(TMP + '/dev')), guard: stat(TMP + '/guard.pid') != null } : null;
	reply('200 OK', res);
};

// devices: this version knows rules for single LAN devices
A.lists = () => { let c = load(); reply('200 OK', { ok: true, tunnel: c.tunnel, countries: keys(c.countries), names: v2names(c), lines: keys(c.lines), lists: c.lists, dns: c.dns, devices: true }); };

// POST JSON {tunnels: [{id, name, address, port, user, pass}]}: the full list of the tunnel server tunnels. A country entry that is the
// same socks endpoint as a tunnel (old uci passwall2 node) becomes {"v2": id}; a tunnel without an entry gets one (key =
// lower-case id); an entry of a removed tunnel is dropped when nothing uses it (else it stays and builds a blackhole).
// xray restarts only when the generated config differs from the running one.
A.v2_sync = () => {
	need_post();
	let b = body();
	if (type(b?.tunnels) != 'array' || length(b.tunnels) > 50) fail('tunnels: array expected');
	let t = {};
	for (let x in b.tunnels) {
		if (!match(x.id ?? '', /^[A-Za-z0-9_-]{1,20}$/) || !match(x.address ?? '', /^[0-9.]{7,15}$/) || !(int(x.port) > 0 && int(x.port) < 65536)
			|| !match(x.user ?? '', /^[A-Za-z0-9_-]{1,64}$/) || !match(x.pass ?? '', /^[A-Za-z0-9_-]{1,128}$/)) fail('bad tunnel ' + (x.id ?? '?'));
		t[x.id] = { name: substr('' + (x.name ?? ''), 0, 40), address: x.address, port: int(x.port), user: x.user, pass: x.pass, ...(x.line == 'both' ? { line: 'both' } : {}) };
	}
	let cfg = load(), u = cursor(), changed = [];
	let byEp = {};
	for (let id, x in t) byEp[x.address + ':' + x.port] = id;
	for (let cc, sec in cfg.countries) {
		if (type(sec) != 'string') continue;
		let id = byEp[u.get('passwall2', sec, 'address') + ':' + u.get('passwall2', sec, 'port')];
		if (id) { cfg.countries[cc] = { v2: id }; push(changed, cc + '=' + id); }
	}
	let have = {};
	for (let cc, sec in cfg.countries) if (type(sec) == 'object') have[sec.v2] = cc;
	for (let id in keys(t)) {
		if (have[id]) continue;
		let cc = replace(lc(id), /[^a-z0-9_]/g, '_');
		if (cfg.countries[cc] != null) cc = 'v2_' + cc;
		cfg.countries[cc] = { v2: id }; have[id] = cc; push(changed, '+' + cc);
	}
	for (let cc, sec in cfg.countries)
		if (type(sec) == 'object' && !t[sec.v2] && !v2used(cfg, cc)) { delete cfg.countries[cc]; push(changed, '-' + cc); }
	if (cfg.countries[cfg.tunnel] == null) cfg.tunnel = keys(cfg.countries)[0] ?? '';   // a new router: the first tunnel becomes the default
	// write both files only after the generator and xray -test accept them
	writefile(V2T + '.new', sprintf('%.2J
', t)); sh(`chmod 600 ${V2T}.new`);
	writefile(SRC + '.new', sprintf('%.2J
', cfg));
	let e = sh(`NUCTUN_V2T=${V2T}.new ucode ${GEN} real ${SRC}.new > ${TMP}/check.json`);
	if (e == '') { let x = sh(`xray run -test -c ${TMP}/check.json`); if (index(x, 'Configuration OK') < 0) e = 'xray -test: ' + trim(substr(x, -300)); }
	if (e != '') { unlink(V2T + '.new'); unlink(SRC + '.new'); fail('generator: ' + trim(e)); }
	let same = readfile(TMP + '/check.json') == readfile(TMP + '/real.json');
	sh(`[ -f ${V2T} ] && cp ${V2T} ${V2T}.bak; cp ${SRC} ${SRC}.bak`);
	rename(V2T + '.new', V2T); rename(SRC + '.new', SRC);
	let restarted = false;
	if (!same && xray_pid()) {
		let r = restart_xray();
		if (r != '') fail('saved, but xray did not start: ' + r, '500 Internal Server Error');
		restarted = true;
	}
	if (length(changed) || restarted) event('nuctun', 'V2ray tunnels synced' + (length(changed) ? ': ' + join(' ', changed) : ''));
	reply('200 OK', { ok: true, changed, restarted, names: v2names(cfg) });
};

A.set_tunnel = () => {
	need_post();
	let cfg = load(), cc = query.cc;
	if (!cc_ok(cfg, cc)) fail('unknown country');
	if (xray_pid()) {
		let r = sh(`xray api bo ${API} -b tunnel o-${cc}`);
		if (live('tunnel') != cc) fail('xray api bo failed: ' + trim(r), '500 Internal Server Error');
	}
	cfg.tunnel = cc;
	sh(`cp ${SRC} ${SRC}.bak`); jwrite(SRC, cfg);
	event('nuctun', 'default tunnel: ' + uc(cc));
	reply('200 OK', { ok: true, tunnel: cc, live: xray_pid() != 0 });
};

A.set_list_dest = () => {
	need_post();
	let cfg = load(), name = query.name, dest = query.dest;
	let l = filter(cfg.lists, (x) => x.name == name)[0];
	if (!l) fail('unknown list');
	if (!dest_ok(cfg, dest)) fail('bad destination');
	let was = match(l.dest, /^(tunnel|line):(.+)$/), now_ = match(dest, /^(tunnel|line):(.+)$/);
	// names of a line:both list are asked through the tunnel, those of one modem directly: that change needs a new config
	let dns = !l.devices && (dest == 'line:both') != (l.dest == 'line:both') && length(filter(l.entries, (e) => match(e, /^(domain|full|geosite|keyword|regexp):/)));
	if (was && now_ && was[1] == now_[1] && !dns && !l.off && xray_pid()) {   // another country, or another modem: live switch, nothing restarts
		let line = now_[1] == 'line', out = dest == 'line:main' ? 'direct' : (line ? 'l-' : 'o-') + now_[2];
		let r = sh(`xray api bo ${API} -b ${name} ${out}`);
		if (live(name) != (line ? dest : now_[2])) fail('xray api bo failed: ' + trim(r), '500 Internal Server Error');
		l.dest = dest;
		sh(`cp ${SRC} ${SRC}.bak`); jwrite(SRC, cfg);
		if (line) sh(`sh ${CTL} force`);   // line:main does not go through xray for Iranian addresses, the modems do
		event('nuctun', `list ${name}: ${dest}`);
		reply('200 OK', { ok: true, live: true, restarted: false });
	}
	l.dest = dest;
	reply('200 OK', { ok: true, live: false, restarted: commit(cfg, `list ${name}: ${dest}`) });
};

function clean_list(b, cfg) {
	if (type(b) != 'object' || !match(b.name ?? '', NAME)) fail('bad list name (a-z 0-9 _, up to 24)');
	if (!dest_ok(cfg, b.dest)) fail('bad destination');
	if (type(b.entries) != 'array' || length(b.entries) > 5000) fail('entries must be an array (max 5000)');
	let e = [];
	for (let x in b.entries) { x = trim('' + x); if (x == '') continue; if (!match(x, ENTRY)) fail('bad entry: ' + substr(x, 0, 60)); push(e, x); }
	let l = { name: b.name, dest: b.dest, entries: e };
	if (b.network != null && b.network != '') { if (!match(b.network, /^(tcp|udp|tcp,udp)$/)) fail('bad network'); l.network = b.network; }
	if (b.port != null && b.port != '') { if (!match('' + b.port, /^[0-9,-]{1,40}$/)) fail('bad port'); l.port = '' + b.port; }
	if (b.off) l.off = true;   // switched off: kept, not generated
	if (b.devices != null) {   // MACs: the rule counts only for these LAN devices; [] = for all
		if (type(b.devices) != 'array' || length(b.devices) > 50) fail('devices must be an array of MACs (max 50)');
		let m = uniq(map(b.devices, (x) => lc('' + x)));
		for (let x in m) if (!match(x, MAC)) fail('bad MAC: ' + substr(x, 0, 30));
		if (length(m)) l.devices = m;
	}
	if (!length(e) && !l.network && !l.port && !l.off && !l.devices) fail('a rule without entries, network, port and devices would match all traffic');
	return l;
}
A.list_save = () => {   // POST JSON {name,dest,entries[],network?,port?,devices?,off?,index?}: create or replace; xray restarts (DNS section changes)
	need_post();
	let cfg = load(), b = body(), l = clean_list(b, cfg);
	let i = -1;
	for (let k = 0; k < length(cfg.lists); k++) if (cfg.lists[k].name == l.name) i = k;
	if (i >= 0) cfg.lists[i] = l;
	else push(cfg.lists, l);
	if (b.index != null) { let to = max(0, min(length(cfg.lists) - 1, int(b.index))); let at = filter(cfg.lists, (x) => x.name == l.name); let rest = filter(cfg.lists, (x) => x.name != l.name); splice(rest, to, 0, at[0]); cfg.lists = rest; }
	reply('200 OK', { ok: true, restarted: commit(cfg, `list ${l.name} saved (${length(l.entries)} entries)`) });
};
A.list_delete = () => {
	need_post();
	let cfg = load(), name = query.name;
	if (!filter(cfg.lists, (x) => x.name == name)[0]) fail('unknown list');
	cfg.lists = filter(cfg.lists, (x) => x.name != name);
	reply('200 OK', { ok: true, restarted: commit(cfg, `list ${name} deleted`) });
};
A.list_move = () => {   // order = priority, the first match wins
	need_post();
	let cfg = load(), name = query.name, to = int(query.to);
	let at = filter(cfg.lists, (x) => x.name == name);
	if (!at[0]) fail('unknown list');
	let rest = filter(cfg.lists, (x) => x.name != name);
	splice(rest, max(0, min(length(rest), to)), 0, at[0]);
	cfg.lists = rest;
	reply('200 OK', { ok: true, restarted: commit(cfg, `list ${name} moved to ${to}`) });
};

function line_ok(cfg) {   // query.line must be a line of the router
	if (!query.line || cfg.lines[query.line] == null) fail('line=' + join('|', keys(cfg.lines)));
	return query.line;
}
A.set_modem = () => {
	need_post();
	let id = line_ok(load()), out = sh('/usr/sbin/wan-primary ' + id);
	event('primary', 'primary modem: ' + (cursor().get('wanfailover', id, 'label') ?? id));
	reply('200 OK', { ok: true, output: trim(out) });
};
A.set_proxy_line = () => {   // modem of the direct socks port 2108, switched live
	need_post();
	let cfg = load();
	line_ok(cfg);
	cfg.proxy_line = query.line;
	if (xray_pid()) {
		let r = sh(`xray api bo ${API} -b one-in l-${query.line}`);
		if (live('one-in') != 'line:' + query.line) fail('xray api bo failed: ' + trim(r), '500 Internal Server Error');
	}
	sh(`cp ${SRC} ${SRC}.bak`); jwrite(SRC, cfg);
	event('nuctun', 'proxy 2108: ' + query.line);
	reply('200 OK', { ok: true });
};
A.set_lines = () => {   // POST {lines: {<id>: <interface>}}: the modems of the rules (dest line:<id>), sent by the panel
	need_post();
	let cfg = load(), ls = body()?.lines, u = cursor();
	if (type(ls) != 'object' || !length(ls)) fail('lines: {id: interface}');
	for (let id, ifc in ls)
		if (!match(id, /^[a-z][a-z0-9]{0,15}$/) || type(ifc) != 'string' || !match(ifc, /^[A-Za-z0-9_]{1,15}$/) || !u.get('network', ifc)) fail(`line ${id}: no interface ${ifc} on the router`);
	for (let l in cfg.lists) {
		let m = match(l.dest, /^line:(.+)$/);
		if (m && m[1] != 'both' && m[1] != 'main' && ls[m[1]] == null) fail(`rule ${l.name} uses line ${m[1]}`);
	}
	cfg.lines = ls;
	if (cfg.proxy_line && ls[cfg.proxy_line] == null) delete cfg.proxy_line;
	reply('200 OK', { ok: true, restarted: commit(cfg, 'lines: ' + join(', ', keys(ls))) });
};
A.v2ray_prefer = () => {
	need_post();
	if (!match(query.line ?? '', /^[a-z][a-z0-9]{0,15}$/)) fail('line=<line id>');
	let r = v2('POST', 'prefer?line=' + query.line, 90);
	reply(r?.ok ? '200 OK' : '502 Bad Gateway', r ?? { ok: false, error: 'the tunnel server unreachable' });
};

A.nodes = () => {   // countries of the V2ray service (tunnel server): live node counts per line, active node
	let r = v2('GET', 'status', 8);
	if (!r) fail('the tunnel server unreachable', '502 Bad Gateway');
	reply('200 OK', r);
};
A.tcping = () => {  // TCP connect time to every node server, out of each modem NIC of the tunnel server
	let r = v2('GET', 'tcping', 20);
	if (!r) fail('the tunnel server unreachable or without /tcping', '502 Bad Gateway');
	reply('200 OK', r);
};

A.probe = () => {   // exit IP and latency through nuctun's own rules (cached 8 s)
	if (!xray_pid()) fail('nuctun xray is not running', '409 Conflict');
	reply('200 OK', { ok: true, ...probe([''])['default'] });
};
A.probe_all = () => {   // exit IP and latency of each country, straight through its node of the tunnel server (not through nuctun)
	let cfg = load();
	reply('200 OK', { ok: true, countries: probe(filter(keys(cfg.countries), (cc) => type(cfg.countries[cc]) != 'array')) });
};

const OUT = (o) => o == 'direct' ? 'direct' : o == 'block' ? 'block' : index(o, 'o-') == 0 ? 'tunnel ' + uc(substr(o, 2)) : index(o, 'l-') == 0 ? 'line ' + substr(o, 2) : o;
const LOG = (f) => `cat ${TMP}/${f}.1 ${TMP}/${f} 2>/dev/null`;   // a log over its last rotation (nuctun-hist.sh)
function dns_names(lines) {   // IP -> name from the nuctun dnsmasq log
	let names = {};
	for (let ln in split(sh(`${LOG('dns.log')} | tail -n ${lines}`), '\n')) {
		let d = match(ln, /(reply|cached) ([^ ]+) is ([0-9.]+)$/);
		if (d) names[d[3]] = d[2];
	}
	return names;
}
const PRIV = /^(0|10|127|169\.254|172\.(1[6-9]|2[0-9]|3[01])|192\.168|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7]))\.|^(22[4-9]|2[3-5][0-9])\./;
function arp() {   // ip -> mac of the LAN devices (the panel keys device names by MAC)
	let r = {};
	for (let ln in split(readfile('/proc/net/arp') ?? '', '\n')) { let f = split(ln, /[ ]+/); if (f[5] == 'br-lan' && f[2] != '0x0') r[f[0]] = f[3]; }
	return r;
}
// live connections of the LAN devices from conntrack (every flow, also the ones that never reach xray), joined with
// the xray access log by device socket for the exit: redirected TCP answers from the router port 2101 (2110-2199: devices with
// a rule of their own), tproxy UDP
// is not NATed; anything else is masqueraded straight out (direct4 = Iran, key 'bypass') from the modem of that IP
function conns() {
	let ifs = {}, lanp = null;
	for (let ln in split(sh('ip -4 -o addr show'), '\n')) {
		let m = match(ln, /^[0-9]+: ([^ ]+) +inet ([0-9.]+)\//);
		if (!m) continue;
		ifs[m[2]] = m[1];
		if (m[1] == 'br-lan') lanp = match(m[2], /^([0-9]+\.[0-9]+\.[0-9]+\.)/)[1];
	}
	let MOD = { 'br-lan': 'lan' }, ub = require('ubus').connect();   // card -> interface of the modem
	for (let id, ifc in load().lines) { let d = ub.call('network.interface.' + ifc, 'status')?.l3_device; if (d) MOD[d] = ifc; }
	let ex = {}, names = {}, rows = [], socks = {}, ips = {};
	let CT = split(sh('conntrack -L -f ipv4'), '\n');
	for (let ln in CT) {   // awk keeps only the log lines of these sockets and addresses (ucode regex over 30000 lines is slow)
		let m = match(ln, /^(tcp|udp) +[0-9]+ +[0-9]+ +([A-Z_]+ +)?src=([0-9.]+) dst=([0-9.]+) sport=([0-9]+) /);
		if (m) { socks[m[3] + ':' + m[5]] = 1; ips[m[4]] = 1; }
	}
	writefile(TMP + '/conns.k', join('\n', keys(socks)) + '\n');
	writefile(TMP + '/conns.i', join('\n', keys(ips)) + '\n');
	for (let ln in split(sh(`${LOG('access.log')} | tail -n 30000 | awk 'NR==FNR{k[$1];next} {a=$4; sub(/^(tcp|udp):/,"",a)} a in k' ${TMP}/conns.k -`), '\n')) {
		let m = match(ln, / from ([^ ]+) accepted (tcp|udp):([^ ]+) \[[^ ]+ (->|>>) ([^ ]+)\]/);
		if (m) ex[m[2] + ' ' + replace(replace(m[1], 'tcp:', ''), 'udp:', '')] = { dest: m[3], out: OUT(m[5]) };
	}
	for (let ln in split(sh(`{ ${LOG('dns.log')} | tail -n 20000; tail -n 5000 ${TMP}/sni.log 2>/dev/null; } | awk 'NR==FNR{k[$1];next} $NF in k' ${TMP}/conns.i -`), '\n')) {
		let d = match(ln, /(reply|cached) ([^ ]+) is ([0-9.]+)$/);
		if (d) names[d[3]] = d[2];   // sni.log comes last: the name the device asked for wins
	}
	for (let ln in CT) {
		let m = match(ln, /^(tcp|udp) +[0-9]+ +([0-9]+) +([A-Z_]+ +)?src=([0-9.]+) dst=([0-9.]+) sport=([0-9]+) dport=([0-9]+) .*packets=[0-9]+ bytes=([0-9]+) (\[UNREPLIED\] )?src=([0-9.]+) dst=([0-9.]+) sport=([0-9]+) dport=[0-9]+ packets=[0-9]+ bytes=([0-9]+)/);
		let px = m && ifs[m[5]] && (m[7] == '2107' || m[7] == '2108');   // the direct socks ports of the router
		if (!m || !lanp || index(m[4], lanp) != 0 || ifs[m[4]] || (!px && (ifs[m[5]] || match(m[5], PRIV))) || m[7] == '53') continue;
		let r = { p: m[1], src: m[4], dst: m[5], port: int(m[7]), up: int(m[8]), down: int(m[13]), st: m[3] ? trim(m[3]) : (m[9] ? 'UNREPLIED' : ''), ttl: int(m[2]) };
		if (px || (ifs[m[10]] && match(m[12], /^21(01|[1-9][0-9])$/)) || m[11] == m[4]) {   // through xray
			let x = ex[m[1] + ' ' + m[4] + ':' + m[6]];
			r.out = x ? x.out : 'xray';
			let host = x ? replace(x.dest, /:[0-9]+$/, '') : '';
			r.host = host != '' && !match(host, /^[0-9.]+$/) ? host : names[m[5]];
		} else {
			r.out = 'bypass'; r.modem = MOD[ifs[m[11]]] ?? ifs[m[11]]; r.host = names[m[5]];
		}
		push(rows, r);
	}
	reply('200 OK', { ok: true, count: length(rows), rows, macs: arp() });
}
// live rate per LAN device (panel map, device column): nuctun-devs.awk diffs each conntrack flow against the previous
// snapshot (TMP/devs.prev); rates only when that snapshot is 1..120 s old. Cached 3 s for several open panels.
function devs() {
	let C = TMP + '/devs.json', c = stat(C);
	if (c && now() - c.mtime < 3) { let j = readfile(C); if (j) reply('200 OK', j); }
	let m = match(sh('ip -4 -o addr show br-lan'), /inet (([0-9]+\.[0-9]+\.[0-9]+\.)[0-9]+)\//);
	if (!m) fail('no br-lan address', '500 Internal Server Error');
	let T = split(readfile('/proc/uptime') ?? '0', ' ')[0], dt = 0, list = [];
	let out = sh(`conntrack -L -f ipv4 2>/dev/null | awk -v T=${T} -v lan=${m[2]} -v me=${m[1]} -v P=${TMP}/devs.prev -v O=${TMP}/devs.new -f ${ETC}/nuctun-devs.awk`);
	rename(TMP + '/devs.new', TMP + '/devs.prev');
	for (let ln in split(out, '\n')) {
		let f = split(trim(ln), ' ');
		if (f[0] == 'dt') dt = +f[1];
		else if (length(f) == 4) push(list, { ip: f[0], up: +f[1], down: +f[2], n: +f[3] });
	}
	let ok = dt >= 1 && dt <= 120;
	for (let d in list) { d.up = ok ? int(d.up / dt) : 0; d.down = ok ? int(d.down / dt) : 0; }
	let r = sprintf('%J', { ok: true, t: now(), dt: ok ? dt : 0, devs: sort(list, (a, b) => (b.up + b.down) - (a.up + a.down)), macs: arp() });
	writefile(C, r);
	reply('200 OK', r);
}
// history of the finished LAN connections with their final volume (nuctun-hist.sh daemon writes TMP/hist.log): one
// Tehran day (day = days back, 0 = today), optionally one device (src). Top destinations by base domain, devices and
// exits by volume, the last 300 flows. Exit 'b:<modem>' = Iran direct (paths key 'bypass' + modem), else an xray tag.
const hist_out = (o) => index(o, 'b:') == 0 ? { out: 'bypass', modem: substr(o, 2) } : { out: OUT(o) };
function hist() {
	let back = query.day ?? '0', src = query.src ?? '';
	if (!match(back, /^[0-9]{1,2}$/) || (src != '' && !match(src, /^[0-9.]{7,15}$/))) fail('bad day or src');
	back = int(back);
	let today = int((now() + 12600) / 86400), day = today - back;
	let r = { ok: true, today, day, first: 0, running: shok(`kill -0 "$(cat ${TMP}/hist.pid)"`), days: [], hosts: [], devs: [], outs: [], rows: [], macs: {} };
	for (let ln in split(sh(`cat ${TMP}/hist.log.1 ${TMP}/hist.log 2>/dev/null | awk -v day=${day} -v src=${src} -f ${ETC}/nuctun-histq.awk`), '\n')) {
		let f = split(ln, ' '), k = f[0];
		if (k == 'Y') push(r.days, { day: +f[1], bytes: +f[2], n: +f[3] });
		else if (k == 'F') r.first = +f[1];
		else if (k == 'H') push(r.hosts, { host: f[1], up: +f[2], down: +f[3], n: +f[4], devs: +f[5],
			outs: map(split(f[6] ?? '', ','), (x) => { let p = split(x, '='); return { ...hist_out(p[0]), bytes: +p[1] }; }) });
		else if (k == 'V') push(r.devs, { ip: f[1], up: +f[2], down: +f[3], n: +f[4] });
		else if (k == 'M') r.macs[f[1]] = f[2];
		else if (k == 'X') push(r.outs, { ...hist_out(f[1]), up: +f[2], down: +f[3], n: +f[4] });
		else if (k == 'R' && length(f) >= 11) push(r.rows, { t: +f[1], dur: +f[2], p: f[3], src: f[4], dst: f[5], port: +f[6], up: +f[7], down: +f[8], ...hist_out(f[9]), host: f[10] == '-' ? null : f[10], mac: f[11] && f[11] != '-' ? f[11] : null });
	}
	let vol = (a, b) => (b.up + b.down) - (a.up + a.down);
	r.hosts = slice(sort(r.hosts, vol), 0, 400); sort(r.devs, vol); sort(r.outs, vol); sort(r.days, (a, b) => b.day - a.day);
	if (back == 0) r.macs = { ...arp(), ...r.macs };   // MACs logged with the lines; today also the live ARP for older lines
	reply('200 OK', r);
}
// names one device asked for in the last secs seconds (domain finder of the panel): its DNS queries (q) and its finished
// connections (n, bytes, exits; a bare IP when no name is known). old: seen in the 10 minutes before that too, so most
// likely background traffic. The panel adds the open connections (live=1).
function find() {
	let src = query.src ?? '', secs = query.secs ?? '';
	if (!match(src, /^[0-9.]{7,15}$/) || !match(secs, /^[0-9]{1,4}$/) || +secs < 1) fail('src = a device address, secs = 1..9999');
	let t = now(), from = t - int(secs), H = {}, day = (x) => trim(sh(`date -d @${x} +%m%d%H%M%S`));
	let at = (h) => (H[h] ??= { host: h, q: 0, n: 0, bytes: 0, old: false, outs: [] });
	// dnsmasq writes no year: a stamp after now is from last year
	for (let ln in split(sh(`${LOG('dns.log')} | awk -v src=${src} -v a=${day(from - 600)} -v b=${day(from)} -v e=${day(t + 60)} '
		function k(x) { return x > e + 0 ? x - 1300000000 : x + 0 }
		BEGIN { a = k(a + 0); b = k(b + 0) }
		$5 ~ /^query\\[(A|AAAA|HTTPS)\\]$/ && $8 == src { split($3, c, ":")
			x = k((index("JanFebMarAprMayJunJulAugSepOctNovDec", $1) + 2) / 3 * 100000000 + $2 * 1000000 + c[1] * 10000 + c[2] * 100 + c[3])
			if (x >= b) n[$6]++; else if (x >= a) o[$6] = 1 }
		END { for (h in n) print h, n[h], (h in o) + 0 }'`), '\n')) {
		let f = split(ln, ' ');
		if (length(f) == 3) { let h = at(lc(f[0])); h.q += int(f[1]); h.old = h.old || f[2] == '1'; }
	}
	for (let ln in split(sh(`tail -n 30000 ${TMP}/hist.log | awk -v src=${src} -v a=${from - 600} -v b=${from} '
		$4 == src && $1 >= a { h = $10 == "-" ? $5 : $10; if ($1 < b) o[h] = 1; else { k = h " " $9; n[k]++; v[k] += $7 + $8 } }
		END { for (k in n) { split(k, c, " "); print k, n[k], v[k], (c[1] in o) + 0 } }'`), '\n')) {
		let f = split(ln, ' ');
		if (length(f) == 5) { let h = at(lc(f[0])); h.n += int(f[2]); h.bytes += +f[3]; h.old = h.old || f[4] == '1'; push(h.outs, hist_out(f[1])); }
	}
	reply('200 OK', { ok: true, t, secs: int(secs), hosts: filter(values(H), (h) => index(h.host, '.') > 0 && !match(h.host, /\.(arpa|local|lan)$/)) });
}
A.paths = () => {   // real connections from the xray access log: recent lines and a summary by exit (live=1: conntrack, devs=1: rate per device, hist=1: finished connections, find=1: names one device asked for)
	if (query.live == '1') return conns();
	if (query.devs == '1') return devs();
	if (query.hist == '1') return hist();
	if (query.find == '1') return find();
	let n = max(10, min(2000, int(query.n ?? 200)));
	let src = query.src, qq = lc(query.q ?? '');
	if (src && !match(src, /^[0-9.]{7,15}$/)) fail('bad src');
	let txt = sh(`${LOG('access.log')} | tail -n 6000`);
	let rows = [], by = {}, top = {}, names = dns_names(6000);
	for (let ln in split(txt, '\n')) {
		let m = match(ln, /^[0-9\/]+ ([0-9:]+)\.[0-9]+ from ([^ ]+) accepted (tcp|udp):([^ ]+) \[([^ ]+) (->|>>) ([^ ]+)\]/);
		if (!m || index(m[2], 'DNS') == 0 || m[5] == 'api-in' || index(m[5], 'dns-') == 0) continue;
		let from = replace(replace(m[2], 'tcp:', ''), 'udp:', ''), ip = split(from, ':')[0];
		if (src && ip != src) continue;
		if (qq != '' && index(lc(m[4] + ' ' + (names[split(m[4], ':')[0]] ?? '')), qq) < 0) continue;
		push(rows, { time: m[1], src: ip, net: m[3], dest: m[4], name: names[split(m[4], ':')[0]], inbound: m[5], out: OUT(m[7]) });
	}
	if (length(rows) > n) rows = slice(rows, -n);
	for (let r in rows) { by[r.out] = (by[r.out] ?? 0) + 1; let k = (r.name ?? r.dest) + '|' + r.out; top[k] = (top[k] ?? 0) + 1; }
	let tl = sort(map(keys(top), (k) => { let s = split(k, '|'); return { dest: s[0], out: s[1], n: top[k] }; }), (a, b) => b.n - a.n);
	reply('200 OK', { ok: true, count: length(rows), by_exit: by, top: slice(tl, 0, 30), rows: reverse(rows) });
};

function targets_q(re, what) {   // q = up to 20 names, comma or space separated
	let targets = filter(split(lc(query.q ?? ''), /[ ,]+/), (x) => x != '');
	if (!length(targets) || length(targets) > 20) fail('q = up to 20 ' + what);
	for (let t in targets) if (!match(t, re)) fail('bad target: ' + t);
	return targets;
}
A.route_test = () => {
	let cfg = load(), dev = query.dev;   // dev = MAC: with the rules of this device
	if (dev && !match(dev, MAC)) fail('dev = MAC address');
	reply('200 OK', { ok: true, results: route_decide(cfg, targets_q(/^[A-Za-z0-9._:-]{1,100}$/, 'domains or IPs'), null, dev) });
};
// which DNS server answers a domain (by its list, the same order as the routing rules) and the addresses LAN devices get
// from nuctun's client dnsmasq (port 2104, upstream = xray dns-in)
A.dns_test = () => {
	let cfg = load();
	if (!xray_pid()) fail('nuctun xray is not running', '409 Conflict');
	let res = route_decide(cfg, targets_q(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'domains'));
	for (let r in res) {
		let d = r.dest;
		r.dns = d == 'block' ? 'blocked (empty answer)' : (d == 'direct' || (index(d, 'line:') == 0 && d != 'line:both')) ? cfg.dns.direct + ' (direct)'
			: cfg.dns.tunnel + ' (through ' + (r.exit ?? 'the tunnel') + ')';
		let out = sh(`dig +short +time=3 +tries=1 -p 2104 @127.0.0.1 A ${q1(r.target)}`);
		r.ips = filter(split(out, '\n'), (x) => match(x, /^[0-9.]+$/));
		if (!length(r.ips) && d != 'block') r.dns_error = trim(out) || 'no A record';
	}
	reply('200 OK', { ok: true, dns: cfg.dns, results: res });
};
// POST JSON {tunnel, direct}: dns.tunnel = server for tunnelled names (asked through the tunnel, port 53 unless given),
// dns.direct = ip:port for direct names (also the upstream of the client DNS). Up to 3 of each, comma separated: the first one is
// used, the next ones when it does not answer. Generator + xray -test, then xray restarts.
const DNS_T = /^((tcp|udp):\/\/)?[0-9]{1,3}(\.[0-9]{1,3}){3}(:[0-9]{1,5})?$|^https:\/\/[0-9]{1,3}(\.[0-9]{1,3}){3}\/dns-query$/;
const DNS_D = /^[0-9]{1,3}(\.[0-9]{1,3}){3}:[0-9]{1,5}$/;
A.dns_save = () => {
	need_post();
	let cfg = load(), b = body();
	let servers = (v, re, help) => {
		let a = filter(split('' + (v ?? ''), /[ ,]+/), (x) => x != '');
		if (!length(a) || length(a) > 3 || length(filter(a, (x) => !match(x, re)))) fail(help);
		return join(',', a);
	};
	let t = servers(b?.tunnel, DNS_T, 'tunnel: up to 3 of 1.1.1.1, tcp://1.1.1.1:53 or https://1.1.1.1/dns-query');
	let d = servers(b?.direct, DNS_D, 'direct: up to 3 of ip:port, e.g. 78.157.42.100:53');
	if (cfg.dns.tunnel == t && cfg.dns.direct == d) reply('200 OK', { ok: true, unchanged: true, restarted: false, dns: cfg.dns });
	cfg.dns = { tunnel: t, direct: d };
	reply('200 OK', { ok: true, dns: cfg.dns, restarted: commit(cfg, 'DNS: tunnel ' + t + ', direct ' + d) });
};

// service control (the nuctun xray; the redirect of a device stays separate)
function redirect_all() { return trim(readfile(TMP + '/dev') ?? '') == 'all'; }
A.start = () => {   // redirect=all: from now on, and after every boot, all LAN devices go through nuctun (a new router; the panel asks first)
	need_post();
	let all = query.redirect == 'all';
	if (all && !load().tunnel) fail('هنوز تونلی نیست: اول یک اشتراک یا گره اضافه کنید و تونل‌ها را همگام کنید', '409 Conflict');
	let r = all && xray_pid() ? '' : sh(`sh ${CTL} start`);
	if (all && xray_pid()) {
		r = sh(`sh ${CTL} up_when_ready all`);
		if (index(r, 'is ON') < 0) fail(trim(r), '500 Internal Server Error');
		sh('uci set nuctun.main=nuctun; uci set nuctun.main.redirect=all; uci commit nuctun; /etc/init.d/nuctun enable');
		event('nuctun', 'redirect of all devices on');
	}
	reply(xray_pid() ? '200 OK' : '500 Internal Server Error', { ok: xray_pid() != 0, output: trim(r) });
};
A.restart = () => { need_post(); let r = sh(`sh ${CTL} reload`); reply(xray_pid() ? '200 OK' : '500 Internal Server Error', { ok: xray_pid() != 0, output: trim(r) }); };
A.stop = () => {   // stops xray and removes the redirect; with the redirect on for all devices the traffic then leaves unproxied
	need_post();
	if (redirect_all() && query.force != '1') fail('the redirect is on for all devices: stop would send them out unproxied (force=1)', '409 Conflict');
	sh(`sh ${CTL} stop`); reply('200 OK', { ok: true });
};
A.redirect_up = () => {   // redirect ONE LAN device through nuctun; a guard removes it by itself
	need_post();
	if (redirect_all()) fail('the redirect is on for all devices (set by the service)', '409 Conflict');
	if (!match(query.ip ?? '', /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/) || !match(query.ip, PRIV)) fail('ip = LAN address');
	let g = int(query.guard ?? 600);
	let r = sh(`sh ${CTL} up ${query.ip} ${max(30, min(86400, g))}`);
	event('nuctun', 'redirect ' + query.ip + ' on (guard ' + g + ' s)');
	reply('200 OK', { ok: index(r, 'is ON') >= 0, output: trim(r) });
};
A.redirect_down = () => {
	need_post();
	if (redirect_all() && query.force != '1') fail('the redirect is on for all devices: removing it sends them out unproxied (force=1)', '409 Conflict');
	sh(`sh ${CTL} down`); event('nuctun', 'redirect off'); reply('200 OK', { ok: true }); };
A.redirect_keep = () => { need_post(); reply('200 OK', { ok: true, output: trim(sh(`sh ${CTL} keep`)) }); };

// ---------- geo files (geoip.dat / geosite.dat): source, state, update through nuctun-geo.sh ----------
const GEO_CFG = ETC + '/geo.json', GEO_DIR = '/usr/share/v2ray';
const GEO_DEF = 'https://github.com/Chocolate4U/Iran-v2ray-rules/releases/latest/download';
function geo_src() { let c = jread(GEO_CFG, {}) ?? {}; return { geoip: c.geoip ?? GEO_DEF + '/geoip.dat', geosite: c.geosite ?? GEO_DEF + '/geosite.dat' }; }
A.geo = () => {
	let files = {};
	for (let f in ['geoip', 'geosite']) { let st = stat(GEO_DIR + '/' + f + '.dat'); files[f] = st ? { size: st.size, mtime: st.mtime } : null; }
	let src = geo_src();
	reply('200 OK', { ok: true, source: src, custom: src.geoip != GEO_DEF + '/geoip.dat' || src.geosite != GEO_DEF + '/geosite.dat',
		default: GEO_DEF, files, last: jread(ETC + '/geo.last', null), running: stat(TMP + '/geo.lock') != null,
		output: trim(readfile(TMP + '/geo.out') ?? ''), cron: trim(sh("crontab -l | grep nuctun-geo.sh | cut -d' ' -f1-5")) });
};
A.geo_source = () => {   // POST {geoip, geosite} = two https URLs; {} or {reset: true} = back to Chocolate4U
	need_post();
	let b = body();
	if (b.reset || (!b.geoip && !b.geosite)) { unlink(GEO_CFG); event('nuctun', 'geo source: Chocolate4U'); reply('200 OK', { ok: true, source: geo_src() }); }
	for (let k in ['geoip', 'geosite'])
		if (length(b[k] ?? '') > 400 || !match(b[k] ?? '', /^https:\/\/[^[:space:]"'\\<>]{4,}$/)) fail(k + ': https URL');   // regex counts stop at 255
	jwrite(GEO_CFG, { geoip: b.geoip, geosite: b.geosite });
	event('nuctun', 'geo source: ' + b.geoip + ' , ' + b.geosite);
	reply('200 OK', { ok: true, source: geo_src() });
};
A.geo_update = () => {   // POST ?mode=check (download + validate) | install (also install and reload nuctun); runs in the background
	need_post();
	if (stat(TMP + '/geo.lock')) fail('a geo update is running', '409 Conflict');
	let check = query.mode == 'check';
	sh(`nohup sh ${ETC}/nuctun-geo.sh ${check ? 'check' : ''} > ${TMP}/geo.out 2>&1 < /dev/null &`);
	reply('200 OK', { ok: true, started: check ? 'check' : 'install' });
};

// ---------- dispatch ----------
sh('mkdir -p ' + TMP);
let act = query.a ?? 'status';
if (!A[act]) fail('unknown action');
try { A[act](); } catch (e) { reply('500 Internal Server Error', { ok: false, error: '' + e.message, at: e.stacktrace?.[0]?.context }); }
