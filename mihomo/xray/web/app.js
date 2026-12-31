'use strict';
// PolRah web panel (served by v2ray-api at /app/). Original code, see NOTICE.md.
// Login: password -> cookie np_sid (HttpOnly). Every POST carries X-Requested-With: nucpanel.
// Node and subscription names come from subscriptions (untrusted): text is only ever set with textContent (h()).
const $ = (s, r = document) => r.querySelector(s);
const S = { tab: 'dash', tunnels: null, events: [], nodes: null, subs: null, status: null, job: null, tests: {},
  sel: new Set(), flt: { q: '', cc: '', src: '', live: false, ev: '' }, sort: { k: 'country', d: 1 }, testing: false, tkind: 'conn', stats: null, sdays: 7, paused: false, errCnt: 0, evTab: null };
try { Object.assign(S.flt, JSON.parse(sessionStorage.getItem('v2p_flt') || '{}')); } catch (e) {}
const saveFlt = () => { try { sessionStorage.setItem('v2p_flt', JSON.stringify(S.flt)); } catch (e) {} };
function silMap() {
  try {
    const raw = JSON.parse(localStorage.getItem('v2p_sil') || '{}'), now = Date.now(), out = {};
    for (const [k, v] of Object.entries(raw)) if (v > now) out[k] = v;
    return out;
  } catch (e) { return {}; }
}
function setSil(id, mins) {
  const m = silMap();
  if (mins > 0) m[id] = Date.now() + mins * 60000; else delete m[id];
  try { localStorage.setItem('v2p_sil', JSON.stringify(m)); } catch (e) {}
  render();
  toast(mins > 0 ? 'این هشدار تا ' + fmtEvT(m[id] / 1000).slice(11, 16) + ' بی‌صدا شد' : 'بی‌صدا بودن هشدار برداشته شد');
}
const CN = { DE: 'آلمان', FI: 'فنلاند', TR: 'ترکیه', US: 'آمریکا', NL: 'هلند', GB: 'انگلیس', FR: 'فرانسه', AE: 'امارات', SE: 'سوئد', CA: 'کانادا',
  JP: 'ژاپن', SG: 'سنگاپور', AT: 'اتریش', CH: 'سوئیس', PL: 'لهستان', RU: 'روسیه', IR: 'ایران', HK: 'هنگ‌کنگ', IN: 'هند', CZ: 'چک', LT: 'لیتوانی', MD: 'مولداوی' };
const cn = (c) => c ? (CN[c.toUpperCase()] || c.toUpperCase()) : '—';
// the lines (modems) come from /status and can change while the page is open: useLines fills these in place
const LN = { chain: 'زنجیره', both: 'هر دو مودم', main: 'مودم اصلی', none: 'هیچ‌کدام', '@lan': 'شبکه خانه' };   // names by line id
const LINES = [];   // ids of the lines that are on, in the order of priority
const IFL = {}, MN = {};   // router interface -> line id, name
function useLines(st) {
  const old = JSON.stringify([LINES, LN, IFL]);
  LINES.length = 0; for (const k in IFL) { delete IFL[k]; delete MN[k]; }
  for (const l of st.lines) { LN[l.id] = l.name; if (l.enabled) LINES.push(l.id); if (l.iface) { IFL[l.iface] = l.id; MN[l.iface] = l.name; } }
  LN.both = LINES.length > 2 ? 'همه مودم‌ها' : 'هر دو مودم';
  return JSON.stringify([LINES, LN, IFL]) !== old;
}
const LAN = '@lan';   // instead of a line id: a node of the LAN, the modem behind it is not known (v2ray-api lan_line)
const linesOf = (o) => o && LAN in o ? [...LINES, LAN] : LINES;   // the lines a {line: value} of a node, tunnel or test speaks of
const lineOpts = () => LINES.map((l) => [l, LN[l]]);
const routerLines = () => lineOpts().filter(([l]) => Object.values(IFL).includes(l));   // the ones the router has an interface for
const isLan = (ip) => !!(S.status && S.status.lan && new RegExp(S.status.lan.re).test(ip)) && ip !== S.status.router;
const HIDE = [['داشبورد', [['modems', 'کارت مودم‌ها'], ['map', 'نقشه شبکه'], ['tunnels', 'تونل‌ها'], ['events', 'آخرین رویدادهای تونل'], ['health', 'سلامت سیستم']]],
  ['روتر', [['ks', 'Kill switch'], ['ip6', 'IPv6'], ['snap', 'snapshot روتر']]], ['تنظیمات', [['core', 'هسته xray']]]];   // parts that can be hidden, by page
const noRouter = () => !!S.status && !S.status.router;   // the panel works without a router too
const vis = (k) => !((S.status && S.status.hide) || []).includes(k);   // hidden for every browser (v2ray-api /hide); display only
const BUILD_WARN = 'پیکربندی دوباره ساخته و زنده اعمال می‌شود؛ xray دوباره راه نمی‌افتد و اتصال‌های باز قطع نمی‌شوند.';

// ---------- helpers ----------
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const num = (t, cls) => h('span', { class: 'num ' + (cls || '') }, t);
const msCls = (m) => m == null ? 'mut' : m < 800 ? 'ok' : m < 1600 ? 'warn' : 'bad';   // observatory delay = a full HTTPS request through the node
const ms = (m) => m == null || m === 0 ? h('span', { class: 'mut' }, '—') : num(m + ' ms', msCls(m));
const chip = (t, cls) => h('span', { class: 'chip ' + (cls || '') }, t);
function busyClick(on) {   // a handler that returns a promise: the button shows a spinner and is disabled until it settles
  return on && ((e) => {
    const b = e.currentTarget, r = on(e);
    if (r && typeof r.then === 'function' && b && !b.disabled) {
      b.disabled = true; b.classList.add('busy'); b.setAttribute('aria-busy', 'true');
      r.finally(() => { b.disabled = false; b.classList.remove('busy'); b.removeAttribute('aria-busy'); });
    }
    return r;
  });
}
const btn = (t, on, cls, extra) => h('button', { type: 'button', class: 'btn ' + (cls || ''), onclick: busyClick(on), ...(extra || {}) }, t);
const nodeName = (tag) => { const p = (tag || '').replace(/\|$/, '').split('|'); return p.length > 1 ? p.slice(1).join('|') : tag; };
const nodeSrc = (tag) => (tag || '').split('|')[0];
const fmtRate = (b) => b == null ? '—' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB/s' : b >= 1024 ? Math.round(b / 1024) + ' KB/s' : b + ' B/s';
const tunCC = (id) => { const r = S.router; return r && r.v2 ? Object.keys(r.v2).find((k) => r.v2[k] === id) || null : null; };   // router's name (o-<cc>) of a tunnel of the server
function tunSpeed(id) {   // live rate of this tunnel at the router (nuctun outbound o-<cc>)
  const r = S.router; if (!r || !r.v2 || !r.speed) return null;
  const cc = tunCC(id);
  return cc ? r.speed['o-' + cc] || { up: 0, down: 0 } : null;
}
function routerUse(id) {   // how the router (nuctun) uses this tunnel: its default tunnel and the lists sent to it
  const r = S.router; if (!r || !r.v2) return null;
  const cc = tunCC(id); if (!cc) return null;
  const lists = ((S.rlists && S.rlists.lists) || []).filter((l) => l.dest === 'tunnel:' + cc).map((l) => l.name);
  return { def: r.running && cc === r.tunnel, lists };
}
function useChips(id) {
  const u = routerUse(id); if (!u || (!u.def && !u.lists.length)) return null;
  return [u.def ? chip('فعال · تونل پیش‌فرض روتر', 'acc') : null, u.lists.length ? chip('قانون: ' + u.lists.join('، '), 'ok') : null];
}
const byUse = (tuns) => [...tuns].sort((a, b) => ((routerUse(b.id) || {}).def ? 1 : 0) - ((routerUse(a.id) || {}).def ? 1 : 0));
const FA = 'fa-IR-u-nu-latn';   // Persian calendar and names, Latin digits like every other number here (and the Delphi app)
const DTF = new Intl.DateTimeFormat(FA, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const fmtEvT = (t) => {   // 1405/09/12 10:45:07
  const p = {}; for (const x of DTF.formatToParts(new Date(t * 1000))) p[x.type] = x.value;
  return p.year + '/' + p.month + '/' + p.day + ' ' + p.hour + ':' + p.minute + ':' + p.second;
};
const fmtT = (t) => t ? fmtEvT(t).slice(0, -3) : '—';
let toastT;
function toast(msg, bad) {   // an error stays until it is closed (a click), a normal message goes after 3.8 s
  const t = $('#toast');
  t.replaceChildren(h('span', {}, msg), bad ? h('button', { type: 'button', class: 'x', 'aria-label': 'بستن' }, '×') : '');
  t.classList.toggle('bad', !!bad); t.setAttribute('role', bad ? 'alert' : 'status'); t.classList.add('show');
  clearTimeout(toastT); if (!bad) toastT = setTimeout(() => t.classList.remove('show'), 3800);
}
function ask(msg, okText) {   // the panel's own confirmation (instead of confirm()); deleting, stopping or turning off = red button
  const d = $('#ask'), danger = /حذف|خاموش|متوقف/.test(msg);
  return new Promise((res) => {
    const done = (v) => { d.close(); res(v); };
    const ok = h('button', { type: 'button', class: 'btn ' + (danger ? 'dangerfill' : 'pri'), onclick: () => done(true) }, okText || (danger ? 'بله، انجام شود' : 'ادامه'));
    d.replaceChildren(h('div', { class: 'ask' }, dlgHead(h('h2', { id: 'askh' }, danger ? 'مطمئنید؟' : 'تأیید'), () => done(false)), ...String(msg).split('\n').filter(Boolean).map((p) => h('p', {}, p)),
      h('div', { class: 'dlg-foot' }, ok, h('button', { type: 'button', class: 'btn', onclick: () => done(false) }, 'انصراف'))));
    d.oncancel = (e) => { e.preventDefault(); done(false); }; d.onclose = () => res(false);   // closed by the login screen: no
    d.showModal(); (danger ? d.querySelector('.dlg-foot .btn:last-child') : ok).focus();
  });
}
const dlgHead = (title, close) => h('div', { class: 'dlg-head' }, title, h('button', { type: 'button', class: 'x', 'aria-label': 'بستن', title: 'بستن', onclick: close }, '×'));
document.querySelectorAll('dialog').forEach((d) => {   // a click on the backdrop (outside the box) closes the dialog; ask() answers «no»
  let down = null;
  d.addEventListener('mousedown', (e) => { down = e.target; });
  d.addEventListener('click', (e) => { if (e.target === d && down === d) d.close(); down = null; });
});
const dlgOpen = () => !!document.querySelector('dialog[open]');
const pollCtrls = new Map(), pollSeq = new Map();
function abortPolls(reason = 'hidden') {
  for (const [k, ac] of pollCtrls) { pollCtrls.delete(k); try { ac.abort(reason); } catch (e) {} }
}
async function api(path, body, opt) {
  const key = opt && opt.key;
  let ac = null, timer = 0, id = 0;
  if (key) {
    const prev = pollCtrls.get(key);
    if (prev) try { prev.abort('superseded'); } catch (e) {}
    ac = new AbortController(); pollCtrls.set(key, ac);
    id = (pollSeq.get(key) || 0) + 1; pollSeq.set(key, id);
    timer = setTimeout(() => { try { ac.abort('timeout'); } catch (e) {} }, (opt && opt.timeout) || 12000);
  }
  let r;
  try {
    r = await fetch(path, { method: body !== undefined ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
      signal: ac ? ac.signal : undefined,
      headers: { 'X-Requested-With': 'nucpanel', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e) {
    if (timer) clearTimeout(timer);
    if (ac && pollCtrls.get(key) === ac) pollCtrls.delete(key);
    if (ac && ac.signal.aborted && ac.signal.reason !== 'timeout') throw { aborted: true };
    S.netErr = true; S.errCnt = Math.min((S.errCnt || 0) + 1, 6); drawLive();
    throw new Error(ac && ac.signal.reason === 'timeout' ? 'مهلت پاسخ سرور تمام شد' : 'سرور پاسخ نداد');
  }
  if (timer) clearTimeout(timer);
  if (ac && pollCtrls.get(key) === ac) pollCtrls.delete(key);
  if (key && id !== pollSeq.get(key)) throw { aborted: true };
  S.netErr = false; S.errCnt = 0; S.okAt = Date.now();   // header: «زنده / به‌روز: … پیش»
  let j; try { j = await r.json(); } catch (e) { throw new Error('پاسخ نامعتبر (' + r.status + ')'); }
  if (key && id !== pollSeq.get(key)) throw { aborted: true };
  if (r.status === 401) { showLogin(); throw new Error('ورود لازم است'); }
  if (!j.ok) throw new Error(j.error || 'خطا');
  return j;
}
async function act(path, body, okMsg) {
  try { const j = await api(path, body === undefined ? {} : body); if (okMsg) toast(okMsg); return j; }
  catch (e) { toast(e.message, true); return null; }
}
function dialog(title, build, cls) {   // build(form, close) fills the form; returns the dialog
  const dlg = $('#dlg'), f = $('#dlgform');
  dlg.className = cls || '';
  f.replaceChildren(dlgHead(h('h2', {}, title), () => dlg.close()));
  build(f, () => dlg.close());
  if (!dlg.open) dlg.showModal();
  return dlg;
}
const tunName = (t) => t ? (t.name || (t.country_tunnel ? cn(t.id) : t.id)) : '';
const tunById = (id) => (S.tunnels || []).find((t) => t.id === id);
const nodeByTag = (tag) => (S.nodes ? S.nodes.nodes : []).find((n) => n.tag === tag);

// ---------- login ----------
const locked = () => document.body.classList.contains('locked');
function showLogin(msg) {
  const b = document.body;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  b.classList.remove('wait');
  if (!locked()) { b.classList.add('locked'); $('#lp').value = ''; }
  $('#lerr').textContent = msg || '';
  setTimeout(() => ($('#lu').value ? $('#lp') : $('#lu')).focus(), 30);
}
$('#loginform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const go = $('#lgo');
  go.disabled = true; go.textContent = 'در حال ورود…'; $('#lerr').textContent = '';
  try {
    await api('/login', { user: $('#lu').value.trim(), pass: $('#lp').value });
    document.body.classList.remove('locked'); S.pw = $('#lp').value; $('#lp').value = ''; refreshAll();   // pw: only for the first step of the wizard
  } catch (err) { $('#lerr').textContent = err.message; $('#lp').select(); }
  go.disabled = false; go.textContent = 'ورود';
});
$('#lshow').addEventListener('click', () => {
  const p = $('#lp'), show = p.type === 'password';
  p.type = show ? 'text' : 'password'; $('#lshow').textContent = show ? 'پنهان' : 'نمایش'; p.focus();
});

// ---------- state labels ----------
const ccAll = (x) => [x.country, ...(x.alt || [])].map(cn).join(' / ');   // alt: other services give another country
function groupChip(t) {
  const g = t.group;
  if (!g) return chip('بسته: هیچ گره زنده‌ای نیست', 'bad');
  const other = /_other\d*$/.test(g) ? ' · ' + 'مودم دیگر' : '';
  if (g === 'both') return chip('تجمیع مودم‌ها', 'acc');
  if (g === 'one') return chip('فقط یک مودم زنده', 'warn');
  if (g.startsWith('manual')) return chip('دستی' + other, other ? 'warn' : 'acc');
  if (g.startsWith('unsure')) return chip('خودکار · کشور نامطمئن' + other, 'warn');
  if (g.startsWith('own')) return chip('خودکار' + other, other ? 'warn' : 'ok');
  if (g.startsWith('backup:')) return chip('پشتیبان: ' + tunName(tunById(g.slice(7).replace(/_other\d*$/, ''))) + other, 'warn');
  return chip(g);
}
const autoLine = () => S.status && S.status.follow ? 'همراه مودم فعال روتر' : 'مودم ترجیحی';   // line: auto
// states of the modems (wanfailover): m = {state, wait: seconds until it is trusted again}
const stModem = (x) => ({ up: 'وصل', noext: 'خارجی قطع', noweb: 'وب باز نمی‌شود', down: 'قطع' })[x] || 'نامعلوم';
const leftT = (s) => s < 90 ? s + ' ثانیه' : Math.round(s / 60) + ' دقیقه';
const modemT = (m) => m.state === 'up' && m.wait ? 'وصل، در انتظار پایداری (' + leftT(m.wait) + ' مانده)' : stModem(m.state);
const modemCls = (m) => m.state !== 'up' ? 'bad' : m.wait ? 'warn' : 'ok';
function lineSetting(t) {
  if (t.chain) return 'زنجیره از ' + nodeName(t.chain.front) + ' (' + LN[t.chain.line] + ')';
  if (t.line === 'both') return LN.both + ' با هم (تجمیع)';
  const l = t.line === 'auto' ? autoLine() : LN[t.line];
  return l + (t.strict_line ? '، فقط همین' : '، دیگری پشتیبان');
}

// live state of a node on one modem; null = not watched (only nodes of tunnels in service are)
const aliveChip = (n, l) => n.alive[l] == null ? h('span', { class: 'mut', title: 'پایش نمی‌شود: در هیچ تونل روشنی روی این مودم نیست، یا این مودم فعلاً کنار گذاشته شده است' }, '—') : n.alive[l] ? ms(n.delay[l]) : chip('مرده', 'bad');

// ---------- dashboard ----------
function lineStats(line) {
  const ns = (S.nodes ? S.nodes.nodes : []).filter((n) => n.alive[line] != null);   // null: not watched on this modem
  const live = ns.filter((n) => n.alive[line]);
  const d = live.map((n) => n.delay[line]).filter((x) => x).sort((a, b) => a - b);
  return { total: ns.length, live: live.length, med: d.length ? d[Math.floor(d.length / 2)] : null };
}
const isStale = () => !!(S.netErr || (!S.paused && S.okAt && Date.now() - S.okAt > 45000));
function activeIssues() {   // ranked active problems across API, router, modems, tunnels and system health
  const out = [], sil = silMap();
  const add = (it) => { it.silUntil = sil[it.id] || 0; out.push(it); };
  const staleS = S.okAt ? Math.round((Date.now() - S.okAt) / 1000) : null;
  if (S.netErr) add({ id: 'net', rank: 0, cls: 'bad', title: 'سرور پنل پاسخ نمی‌دهد', sub: staleS != null ? 'آخرین پاسخ ' + (staleS < 60 ? staleS + ' ثانیه' : Math.round(staleS / 60) + ' دقیقه') + ' پیش · وضعیت‌ها ممکن است کهنه باشند' : 'ارتباط با سرویس v2ray-api برقرار نشد', act: 'تلاش دوباره', on: () => { liveLast.clear(); runLive(true, true); } });
  else if (isStale()) add({ id: 'stale', rank: 0, cls: 'warn', title: 'داده‌ها کهنه شده‌اند', sub: 'آخرین پاسخ ' + Math.round(staleS / 60) + ' دقیقه پیش · تا دریافت پاسخ تازه، وضعیت‌ها قطعی نیستند', act: 'خواندن دوباره', on: () => { liveLast.clear(); runLive(true, true); } });
  if (S.routerErr) add({ id: 'router_err', rank: 0, cls: 'bad', title: 'روتر پاسخ نمی‌دهد', sub: S.routerErr, act: 'بخش روتر', on: () => switchTab('router') });
  if (S.router && !S.router.running) add({ id: 'nuctun_off', rank: 0, cls: 'bad', title: 'nuctun روتر خاموش است', sub: 'ترافیک دستگاه‌ها الان از تونل عبور نمی‌کند', act: 'بخش روتر', on: () => switchTab('router') });
  for (const m of (S.router && S.router.modems) || []) {
    const nm = MN[m.id] || m.name || m.id, down = m.state !== 'noext' && m.state !== 'noweb';
    if (m.state === 'up') {
      const a = S.router.modems.find((x) => x.active);
      if (m.wait && m.primary && a) add({ id: 'modem_wait:' + m.id, rank: 2, cls: 'warn', title: 'منتظر پایدار شدن مودم ' + nm + '، ' + leftT(m.wait) + ' مانده',
        sub: 'دوباره وصل شده است؛ اگر آرام بماند روتر و تونل‌ها خودشان به آن برمی‌گردند. اکنون روی ' + (MN[a.id] || a.name), act: 'تنظیم زمان‌ها', on: () => switchTab('lines') });
      continue;
    }
    add({ id: 'modem:' + m.id, rank: down ? 0 : 1, cls: down ? 'bad' : 'warn', title: down ? 'مودم ' + nm + ' قطع است' : m.state === 'noweb' ? 'وب روی مودم ' + nm + ' باز نمی‌شود؛ شاید بسته تمام شده' : 'اینترنت خارجی ' + nm + ' قطع است',
      sub: [m.state === 'noweb' ? 'پینگ جواب می‌دهد ولی هیچ صفحه‌ای نمی‌آید' : '', m.active ? 'مودم فعال روتر' : m.primary ? 'مودم اصلی' : 'پشتیبان', m.ping ? 'پینگ داخلی ' + m.ping + ' ms' : ''].filter(Boolean).join(' · ') || 'وضعیت از wanfailover',
      act: 'رویدادها', on: () => { S.evTab = 'hist'; switchTab('events'); } });
  }
  const onTuns = (S.tunnels || []).filter((t) => !t.off);
  for (const t of onTuns) {
    const u = routerUse(t.id) || {}, def = !!u.def, cc = t.country_tunnel ? t.id : (t.active && t.active.country);
    if (!t.group) {
      add({ id: 'tun_down:' + t.id, rank: def ? 0 : 1, cls: 'bad', cc, title: 'تونل «' + tunName(t) + '» بسته است' + (def ? ' · تونل پیش‌فرض روتر' : ''),
        sub: 'هیچ گره زنده‌ای در دسترس نیست', act: 'انتخاب گره', on: () => pickNode(t) });
    } else if (t.manual_dead) {
      add({ id: 'tun_md:' + t.id, rank: 2, cls: 'warn', cc, title: 'گره دستی تونل «' + tunName(t) + '» قطع است',
        sub: 'گره ' + nodeName(t.manual) + ' پاسخ نمی‌دهد و تونل موقتاً روی جایگزین است', act: 'انتخاب گره', on: () => pickNode(t) });
    } else if (!['own', 'manual', 'both'].includes(t.group)) {
      const fb = t.group.startsWith('backup:') ? 'روی پشتیبان ' + tunName(tunById(t.group.slice(7).replace(/_other\d*$/, ''))) : t.group.startsWith('unsure') ? 'روی گره با کشور نامطمئن' : 'روی مودم دیگر';
      add({ id: 'tun_fb:' + t.id, rank: def ? 1 : 2, cls: 'warn', cc, title: 'تونل «' + tunName(t) + '» ' + fb + ' است',
        sub: t.active ? 'گره فعال: ' + nodeName(t.active.tag) + (t.active.delay_ms ? ' · ' + lri(t.active.delay_ms + ' ms') : '') : 'در حال استفاده از مسیر جایگزین',
        act: 'تونل‌ها', on: () => switchTab('tunnels') });
    }
  }
  if (S.health) {
    for (const [side, L] of healthItems(S.health)) for (const [ok, name, , why] of L) {
      if (ok || (side === 'روتر' && (name === 'nuctun' || name === 'API روتر'))) continue;
      add({ id: 'hl:' + side + ':' + name, rank: 2, cls: 'warn', title: side + ': ' + name, sub: why || 'نیاز به بررسی در بخش سلامت سیستم',
        act: vis('health') && 'سلامت سیستم', on: () => { if (S.tab !== 'dash') switchTab('dash'); setTimeout(() => { const e = $('#hlsec'); if (e) e.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 40); } });
    }
  }
  return out.sort((a, b) => (!!a.silUntil - !!b.silUntil) || (a.rank - b.rank));
}
const visibleIssues = () => activeIssues().filter((x) => !x.silUntil);
function leadBanner() {
  const all = activeIssues(), iss = all.filter((x) => !x.silUntil), silN = all.length - iss.length;
  if (!S.tunnels && !all.length) return h('div', { class: 'lead-wrap' }, h('div', { class: 'lead unk' },
    h('span', { class: 'lead-ic' }, icon('clock')),
    h('div', { class: 'lead-body' }, h('b', {}, 'در حال بررسی وضعیت سرویس‌ها…'), h('small', {}, 'به محض پاسخ سرور و روتر، وضعیت دقیق نمایش داده می‌شود.'))));
  if (!iss.length && silN) return h('div', { class: 'lead-wrap' }, h('div', { class: 'lead unk' },
    h('span', { class: 'lead-ic' }, icon('pause')),
    h('div', { class: 'lead-body' }, h('b', {}, silN + ' مشکل فعال (موقتاً بی‌صدا)'), h('small', {}, 'همه مشکلات فعلی بی‌صدا شده‌اند؛ پایش سرور همچنان فعال است.')),
    h('div', { class: 'lead-acts' }, btn('مشکلات باز', () => { S.evTab = 'open'; switchTab('events'); }, 'sm'))));
  if (!iss.length) {
    const tuns = (S.tunnels || []).filter((t) => !t.off), mods = (S.router && S.router.modems) || [];
    const defT = tuns.find((t) => (routerUse(t.id) || {}).def);
    const parts = [mods.length ? mods.filter((m) => m.state === 'up').length + ' از ' + mods.length + ' مودم وصل' : '',
      tuns.length ? tuns.length + ' تونل فعال' : '', defT ? 'پیش‌فرض روتر: ' + tunName(defT) : ''].filter(Boolean).join(' · ');
    return h('div', { class: 'lead-wrap' }, h('div', { class: 'lead ok' },
      h('span', { class: 'lead-ic' }, icon('ok')),
      h('div', { class: 'lead-body' }, h('b', {}, 'همه سرویس‌ها سالم‌اند'), parts ? h('small', {}, parts) : null)));
  }
  const lead = iss[0], rest = iss.slice(1), exp = openBox.has('lead_all');
  return h('div', { class: 'lead-wrap' },
    h('div', { class: 'lead ' + lead.cls, role: 'status' },
      h('span', { class: 'lead-ic' }, icon('warn')),
      h('div', { class: 'lead-body' }, h('b', {}, lead.cc ? flagSvg(lead.cc) : null, lead.title), lead.sub ? h('small', {}, lead.sub) : null),
      h('div', { class: 'lead-acts' },
        lead.act ? btn(lead.act, lead.on, 'sm') : null,
        btn('بی‌صدا ۱ ساعت', () => setSil(lead.id, 60), 'sm ghost'),
        rest.length ? h('button', { type: 'button', class: 'chip ' + lead.cls, 'aria-expanded': String(exp), onclick: () => tgl('lead_all') }, exp ? 'بستن فهرست ▴' : 'همه ' + iss.length + ' مشکل ▾') : null)),
    rest.length && exp ? h('div', { class: 'lead-list' }, rest.map((it) => h('div', { class: 'lead-row ' + it.cls },
      h('i', { class: 'dot' }), it.cc ? flagSvg(it.cc) : null,
      h('div', { class: 'grow' }, h('b', {}, it.title), it.sub ? h('small', {}, it.sub) : null),
      it.act ? btn(it.act, it.on, 'sm ghost') : null,
      btn('بی‌صدا ۱ ساعت', () => setSil(it.id, 60), 'sm ghost')))) : null);
}
function tunnelsSummary(tuns) {
  if (!tuns || !tuns.length) return null;
  const n = tuns.length, down = tuns.filter((t) => !t.group).length;
  const warn = tuns.filter((t) => t.group && (!['own', 'manual', 'both'].includes(t.group) || t.manual_dead)).length;
  const ok = Math.max(0, n - down - warn);
  const p1 = (100 * ok / n).toFixed(1), p2 = (100 * (ok + warn) / n).toFixed(1), p3 = (100 * (ok + warn + down) / n).toFixed(1);
  const d = h('span', { class: 'donut', title: ok + ' سالم · ' + warn + ' احتیاط · ' + down + ' بسته' }, h('b', {}, ok + '/' + n));
  d.style.setProperty('--p1', p1 + '%'); d.style.setProperty('--p2', p2 + '%'); d.style.setProperty('--p3', p3 + '%');
  const txt = [ok + ' از ' + n + ' سالم', warn ? warn + ' روی پشتیبان/هشدار' : '', down ? down + ' بسته' : ''].filter(Boolean).join(' · ');
  return h('span', { class: 'sec-sum' }, d, txt);
}
function renderDash(b) {
  const pre = S.status ? S.status.prefer : null;
  const lines = h('div', { class: 'grid2 lines' }, LINES.map((l) => {
    const s = lineStats(l);
    const pct = s.total ? Math.round(100 * s.live / s.total) : 0;
    const m = ((S.status && S.status.modems) || { lines: {} }).lines[l] || { use: true };
    if (!m.use) return h('div', { class: 'card line-box', title: 'هیچ تونلی جز آن‌ها که فقط به این مودم بسته‌اند از آن نمی‌رود و گره‌هایش آزموده نمی‌شوند' },
      h('div', { class: 'line-card' }, h('b', {}, 'مودم ' + LN[l]), chip('کنار گذاشته', 'warn'), h('span', { class: 'mut' }, modemT(m))));
    return h('div', { class: 'card line-box', title: 'گره‌های زنده روی مودم ' + LN[l] },
      h('div', { class: 'line-card' },
        h('b', {}, 'مودم ' + LN[l]),
        pre === l ? chip(S.status.follow ? 'همراه روتر' : 'ترجیحی', 'acc') : chip('پشتیبان'),
        h('span', { class: 'big num ' + (s.live ? '' : 'bad') }, s.live + ' / ' + s.total),
        h('span', { class: 'mut xs' }, 'گره زنده'),
        h('span', { class: 'spacer' }),
        h('span', { class: 'mut small' }, 'میانه ', ms(s.med))),
      h('div', { class: 'meter' }, h('i', { style: 'width:' + pct + '%' + (pct < 30 ? ';background:var(--bad)' : '') })));
  }));
  const tuns = S.tunnels && S.tunnels.filter((t) => !t.off);   // out of service: only in the tunnels tab
  const grid = h('div', { class: 'grid' }, !tuns ? h('div', { class: 'empty' }, 'در حال خواندن…') : byUse(tuns).map(tunnelCard));
  const ev = h('div', { class: 'card ev' }, S.events.length ? tunEvents().slice(0, 5).map((e) => evRow(e)) : h('div', { class: 'mut' }, NO_TUN_EV));
  b.replaceChildren(...[leadBanner(), vis('modems') && lines, vis('map') && netMap(),
    vis('tunnels') && h('div', { class: 'sec' }, h('h2', {}, 'تونل‌ها', tunnelsSummary(tuns)), grid),
    vis('tunnels') && directSec(),
    vis('events') && h('div', { class: 'sec' }, h('h2', {}, 'آخرین رویدادهای تونل', h('span', { class: 'spacer' }), btn('همه رویدادها', () => switchTab('events'), 'sm ghost')), ev),
    vis('health') && healthSec()].filter(Boolean));
}

// ---------- network map (Sankey): modems -> router (nuctun) -> direct / block / V2ray server -> tunnels -> exit country ----------
// Band width = live speed (up + down, nuctun outbound counters) or today's volume (agent's traffic history), per xray outbound
// of the router: o-<cc> = tunnel, direct, l-<line> = direct over one modem, block. Each outbound leaves through one modem:
// a tunnel through the line its V2ray server uses now (t.active.line), the rest through the router's active modem.
const HOST = 'سرور V2ray';   // xray tunnels + v2ray-api (this panel)
function sv(tag, attrs, ...kids) {   // h() for SVG elements
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) e.setAttribute(k, v);
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(c));
  return e;
}
const ICONS = {   // stroke icons (24x24): navigation and action buttons
  dash: 'M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 14h7v6H4z', tunnels: 'M4 8h15l-4-4M20 16H5l4 4', routing: 'M5 20v-6a4 4 0 0 1 4-4h10M15 6l4 4-4 4M5 4v6',
  nodes: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01', paths: 'M5 7a2 2 0 1 0 0-.01M19 17a2 2 0 1 0 0 .01M7 7h7a3 3 0 0 1 0 6h-4a3 3 0 0 0 0 6h7',
  router: 'M3 14h18v6H3zM7 17h.01M11 17h.01M8.5 10.5a5 5 0 0 1 7 0M5.5 7.5a9 9 0 0 1 13 0', events: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  subs: 'M12 4v11M7 10l5 5 5-5M5 20h14', settings: 'M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4',
  more: 'M5 12h.01M12 12h.01M19 12h.01', theme: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8l4.5-3.5M12 13l7-5.5M12 18l8-6',
  logout: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10', power: 'M12 3v8M6.4 6.4a8 8 0 1 0 11.2 0', pick: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01', refresh: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  test: 'M3 12h4l3-8 4 16 3-8h4', speed: 'M4.5 18a8 8 0 1 1 15 0M12 14l4-5', link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', rename: 'M4 7V5h11v2M9.5 5v14M7 19h5M15 13h5M17.5 13v6', copy: 'M9 9h11v11H9zM5 15V4h11', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', stop: 'M7 7h10v10H7z',
  pause: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM10 9v6M14 9v6', play: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM10 8.5v7l5.5-3.5z',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z',
  warn: 'M12 3L2 20h20zM12 9v4m0 3.5h.01', ok: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8.5 12.5l2.5 2.5 4.5-5', clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  reset: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5', modem: 'M4 13h16v7H4zM8 16.5h.01M12 16.5h.01M7 13V5M17 13V5' };
// Lightweight inline SVG flags (pure sv(), zero emoji issues on Windows)
const FH = (...c) => ({ h: c }), FV = (...c) => ({ v: c });
const FLAGS = {
  de: FH('#23262d', '#e83d4a', '#f7c937'), nl: FH('#e03b4f', '#ffffff', '#225ec8'), ru: FH('#ffffff', '#2656c4', '#e03647'),
  at: FH('#e03647', '#ffffff', '#e03647'), ir: FH('#28944d', '#ffffff', '#e03647'), hu: FH('#e03647', '#ffffff', '#28944d'),
  bg: FH('#ffffff', '#28944d', '#e03647'), lt: FH('#efb928', '#28944d', '#e03647'), ee: FH('#2b69cc', '#23262d', '#ffffff'),
  ua: FH('#2b69cc', '#f7c937'), pl: FH('#ffffff', '#e03647'), id: FH('#e03647', '#ffffff'), am: FH('#e03647', '#2b69cc', '#efa028'),
  lv: FH('#9b2c35', '#ffffff', '#9b2c35'), lu: FH('#e03647', '#ffffff', '#399cdc'), fr: FV('#1e4fc0', '#ffffff', '#ef3c4d'),
  it: FV('#28944d', '#ffffff', '#e03647'), ie: FV('#28944d', '#ffffff', '#ef8728'), be: FV('#23262d', '#f7c937', '#e03647'),
  ro: FV('#2a49ab', '#f7c937', '#e03647'), md: FV('#2a49ab', '#f7c937', '#e03647'), es: FH('#c62b35', '#fbc030', '#fbc030', '#c62b35'),
  in: FH('#ef8d34', '#ffffff', '#28944d'), sg: FH('#e03647', '#ffffff'), ca: FV('#e03647', '#ffffff', '#e03647'),
  pt: FV('#28944d', '#e03647', '#e03647'), cz: FH('#ffffff', '#e03647'), az: FH('#39add4', '#e03647', '#28944d'),
  gr: FH('#2b69cc', '#ffffff', '#2b69cc', '#ffffff', '#2b69cc'), il: FH('#ffffff', '#2b69cc', '#ffffff'),
  ch: FH('#e03647'), jp: FH('#ffffff'), kr: FH('#ffffff'), gb: FH('#243a8a'), au: FH('#243a8a'), no: FH('#e03647'),
  dk: FH('#e03647'), tr: FH('#e82036'), se: FH('#0565a0'), fi: FH('#ffffff'), us: FH('#ffffff'), ae: FH('#28944d', '#ffffff', '#23262d'),
  hk: FH('#e03647'), cn: FH('#e03647'), sa: FH('#258546'), br: FH('#28944d'), kz: FH('#39add4'), ge: FH('#ffffff'),
};
function flagSvg(code) {
  const k = String(code || '').toLowerCase();
  if (!k || !/^[a-z]{2}$/.test(k)) return null;
  const f = FLAGS[k], kids = [];
  if (f && f.h) f.h.forEach((c, i) => kids.push(sv('rect', { y: i * 12 / f.h.length, width: 18, height: 12 / f.h.length + 0.1, fill: c })));
  else if (f && f.v) f.v.forEach((c, i) => kids.push(sv('rect', { x: i * 18 / f.v.length, width: 18 / f.v.length + 0.1, height: 12, fill: c })));
  if (k === 'se' || k === 'fi') { kids.length = 0; kids.push(sv('rect', { width: 18, height: 12, fill: k === 'fi' ? '#ffffff' : '#0565a0' }), sv('path', { stroke: k === 'fi' ? '#1f559e' : '#f7c937', 'stroke-width': 2.6, d: 'M6 0v12M0 6h18' })); }
  else if (k === 'no' || k === 'dk') { kids.length = 0; kids.push(sv('rect', { width: 18, height: 12, fill: '#e03647' }), sv('path', { stroke: '#ffffff', 'stroke-width': k === 'no' ? 3.2 : 2.3, d: 'M6 0v12M0 6h18' })); if (k === 'no') kids.push(sv('path', { stroke: '#243a8a', 'stroke-width': 1.5, d: 'M6 0v12M0 6h18' })); }
  else if (k === 'tr') { kids.length = 0; kids.push(sv('rect', { width: 18, height: 12, fill: '#e82036' }), sv('circle', { cx: 7, cy: 6, r: 3.7, fill: '#ffffff' }), sv('circle', { cx: 8, cy: 6, r: 2.9, fill: '#e82036' }), sv('circle', { cx: 12.2, cy: 6, r: 1.2, fill: '#ffffff' })); }
  else if (k === 'us') { kids.length = 0; kids.push(sv('rect', { width: 18, height: 12, fill: '#ffffff' }), sv('path', { stroke: '#d2354d', 'stroke-width': 1, d: 'M0 .7h18M0 2.6h18M0 4.5h18M0 6.4h18M0 8.3h18M0 10.2h18M0 11.7h18' }), sv('rect', { width: 8, height: 6.5, fill: '#2d4482' })); }
  else if (k === 'gb' || k === 'au') { kids.length = 0; kids.push(sv('rect', { width: 18, height: 12, fill: '#243a8a' }), sv('path', { stroke: '#ffffff', 'stroke-width': 2.3, d: 'M0 0l18 12M18 0L0 12' }), sv('path', { stroke: '#e03647', 'stroke-width': .9, d: 'M0 0l18 12M18 0L0 12' }), sv('path', { stroke: '#ffffff', 'stroke-width': 3.4, d: 'M9 0v12M0 6h18' }), sv('path', { stroke: '#e03647', 'stroke-width': 1.9, d: 'M9 0v12M0 6h18' })); }
  else if (k === 'ch') { kids.push(sv('path', { stroke: '#ffffff', 'stroke-width': 2.2, d: 'M9 3v6M6 6h6' })); }
  else if (k === 'jp') { kids.push(sv('circle', { cx: 9, cy: 6, r: 3.3, fill: '#e03647' })); }
  else if (k === 'kr') { kids.push(sv('circle', { cx: 9, cy: 6, r: 3.2, fill: '#2b69cc' }), sv('path', { fill: '#e03647', d: 'M5.8 6a3.2 3.2 0 0 1 6.4 0z' })); }
  else if (k === 'ca') { kids.length = 0; kids.push(sv('rect', { width: 18, height: 12, fill: '#ffffff' }), sv('rect', { width: 4.5, height: 12, fill: '#e03647' }), sv('rect', { x: 13.5, width: 4.5, height: 12, fill: '#e03647' }), sv('circle', { cx: 9, cy: 6, r: 2.3, fill: '#e03647' })); }
  else if (k === 'ae') { kids.push(sv('rect', { width: 5, height: 12, fill: '#e03647' })); }
  else if (k === 'cz') { kids.push(sv('path', { fill: '#2656c4', d: 'M0 0l8 6-8 6z' })); }
  else if (k === 'ge') { kids.push(sv('path', { stroke: '#e03647', 'stroke-width': 2.2, d: 'M9 0v12M0 6h18' })); }
  else if (k === 'hk' || k === 'cn' || k === 'sg' || k === 'sa' || k === 'br' || k === 'kz') { kids.push(sv('circle', { cx: k === 'cn' || k === 'sg' ? 4.5 : 9, cy: k === 'cn' || k === 'sg' ? 3.5 : 6, r: k === 'cn' || k === 'sg' ? 1.8 : 2.5, fill: k === 'br' || k === 'kz' ? '#f7c937' : '#ffffff' })); }
  if (!kids.length) return null;
  return sv('svg', { class: 'flag', viewBox: '0 0 18 12', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, kids);
}
const tunFlag = (t) => flagSvg(t && (t.country_tunnel ? t.id : (t.active && t.active.country)));
const ibtn = (ic, title, on, cls, extra) => btn(sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: ICONS[ic] })), on, 'ico ' + (cls || ''), { title, 'aria-label': title, ...(extra || {}) });
const devName = (ip, M = S.macs) => { const n = S.devNames || {}, m = (M || {})[ip]; return (m && n[m]) || n[ip] || (m && (S.devAuto || {})[m]) || ip; };   // LAN device name (typed by MAC, else by IP; else the name the device announces), else the IP; M = ip -> MAC (history: MACs of that day)
const devLabel = (ip, M) => { const n = devName(ip, M); return n === ip ? ip : n + ' · ' + ip; };
// rules for single devices (field devices of a list: MACs)
const macName = (m) => { const ip = Object.keys(S.macs || {}).find((x) => S.macs[x] === m && isLan(x)); return ip ? devName(ip) : (S.devNames || {})[m] || (S.devAuto || {})[m] || m; };
const devRules = (m) => ((S.rlists || {}).lists || []).filter((l) => m && !l.off && (l.devices || []).includes(m));
const devRuleChips = (m) => devRules(m).map((l) => chip('قانون ' + l.name + ' ← ' + destName(l.dest), 'acc'));
const knownMacs = () => [...new Set([...Object.keys(S.macs || {}).filter((ip) => isLan(ip) && ip !== location.hostname).map((ip) => S.macs[ip]), ...Object.keys(S.devNames || {}).filter((k) => k.includes(':')),
  ...((S.rlists || {}).lists || []).flatMap((l) => l.devices || [])])].sort((a, b) => macName(a).localeCompare(macName(b), 'fa'));
const lri = (s) => '⁦' + s + '⁩';   // numbers inside Persian SVG text, or they flip
function showPaths(tag, m, dev) {   // map node click: paths tab, live paths filtered on this outbound (paths keys: tunnel DE, line zlt, bypass ...), modem or device
  const out = !tag ? '' : /^o-/.test(tag) ? 'tunnel ' + tag.slice(2).toUpperCase() : /^l-/.test(tag) ? 'line ' + tag.slice(2) : tag;
  S.pf = { q: '', p: '', g: 'conn', ...(S.pf || {}), out, m: m || '', dev: dev || '' }; S.pv = 'live'; S.nmHover = false;
  const had = !!S.conns; switchTab('paths'); if (had) loadConns();
}
const nmLoad = () => { try { return JSON.parse(localStorage.getItem('v2p_nmpos')) || {}; } catch (e) { return {}; } };   // dragged map nodes
const nmSave = () => { try { localStorage.setItem('v2p_nmpos', JSON.stringify(S.nmPos)); } catch (e) {} };
const DEV_HOLD = 60000, ipNum = (ip) => ip.split('.').reduce((s, x) => s * 256 + +x, 0);
function netMap() {
  const r = S.router, tuns = S.tunnels && S.tunnels.filter((t) => !t.off);
  if (!r || !tuns) return null;
  const metric = S.nmMetric || 'rate', on = !!r.running, sp = r.speed || {};
  const mSeg = seg([['rate', 'سرعت اکنون'], ['today', 'حجم امروز']], metric, (v) => { S.nmMetric = v; render(); });
  if (metric === 'today') return h('div', { class: 'sec' }, h('h2', {}, 'نقشه شبکه', h('span', { class: 'spacer' }), mSeg), h('div', { class: 'card' }, todayTable()));
  // device column: LAN devices by live rate (router paths?devs=1: conntrack diff per flow), live rate view only
  // a device stays DEV_HOLD ms after its last traffic (idle hairline), so a quiet 10 s does not drop the column and
  // move the whole map; the column is ordered by name, not by rate, so two busy devices do not swap places on every reading
  const V = S.nmV = innerWidth < 600, PK = V ? 'v' : 'h', NS = S.nmPos = S.nmPos || nmLoad(), pins = NS[PK] = NS[PK] || {}, showAll = !!S.nmAll;
  const nowD = Date.now(), dSeen = S.devSeen = S.devSeen || {}, dByIp = {};
  if (S.devs && S.devs.dt) for (const d of S.devs.devs) { dByIp[d.ip] = d; if (d.up + d.down > 0) dSeen[d.ip] = nowD; }
  for (const ip of Object.keys(dSeen)) if (nowD - dSeen[ip] > DEV_HOLD) delete dSeen[ip];
  const DV = Object.keys(dSeen).map((ip) => dByIp[ip] || { ip, up: 0, down: 0, n: 0 }).sort((a, b) => (b.up + b.down) - (a.up + a.down)), devR = {};
  for (const d of DV) devR['dev:' + d.ip] = d;
  const idleDevs = [];
  if (showAll) {
    const seenIp = new Set(DV.map((d) => d.ip));
    const cand = new Set([
      ...((S.devs && S.devs.devs) || []).map((d) => d.ip),
      ...Object.keys(S.macs || {}),
      ...Object.keys(S.devNames || {}).filter((k) => /^\d+\.\d+\.\d+\.\d+$/.test(k)),
      ...Object.keys(pins).filter((k) => k.startsWith('d:') && k !== 'd:other').map((k) => k.slice(2)),
    ]);
    for (const ip of cand) if (!seenIp.has(ip) && isLan(ip) && !S.status.lines.some((l) => l.host === ip)) idleDevs.push(dByIp[ip] || { ip, up: 0, down: 0, n: 0 });
  }
  const rate = (tag) => { const s = sp[tag] || devR[tag]; return s ? { d: s.down || 0, u: s.up || 0 } : { d: 0, u: 0 }; };
  const today = (tag) => trOf('days', tag) || { d: 0, u: 0 };   // tooltip
  const val = (tag) => { const v = rate(tag); return v.d + v.u; };
  const MID = IFL, modems = r.modems || [];
  const actM = (modems.find((m) => m.active) || modems[0] || {}).id;
  const modemOf = (line) => (modems.find((m) => MID[m.id] === line) || {}).id || actM;
  const N = {}, L = [];
  const node = (id, col, label, cls, tags, tip) => (N[id] = N[id] || { id, col, label, cls, tags: tags || [], tip, in: [], out: [] });
  const link = (a, b, tags, cls) => { const v = tags.reduce((s, t) => s + val(t), 0); L.push({ a, b, tags, cls, v }); };

  // columns (right to left, the way the traffic goes): router 0, tunnel 1 (its xray runs on the tunnel server), modem 2, exit 3.
  // Each router outbound is a flow along a path of nodes; equal hops of several flows merge into one band.
  const flows = [];   // { tags, path: [node ids after the router], cls }
  // numbers: arrow (green down, blue up), value, smaller unit; LRI/PDI keep them from flipping in the RTL text
  const qty = (k, b, f) => { const s = f(b), m = /^(\S+)\s+(.*)$/.exec(s) || [s, s, ''];
    return [sv('tspan', { class: k === 'd' ? 'nm-dn' : 'nm-up' }, (k === 'd' ? '↓' : '↑') + ' '), sv('tspan', { class: 'nm-v' }, '⁦' + m[1], m[2] ? sv('tspan', { class: 'nm-u' }, ' ' + m[2]) : null, '⁩')]; };
  const pair = (d, u, f) => [qty('d', d, f), '  ', qty('u', u, f)];
  node('router', 0, 'روتر · nuctun', on ? 'ok cur' : 'bad', [], on ? 'تونل پیش‌فرض ' + ccName(r.tunnel || '') : 'nuctun خاموش است').act = true;
  const unused = [], mN = (id) => id ? 'm:' + id : null;
  for (const t of byUse(tuns)) {
    const cc = Object.keys(r.v2 || {}).find((k) => r.v2[k] === t.id), tag = cc ? 'o-' + cc : null;
    const u = routerUse(t.id) || {}, used = u.def || (u.lists || []).length, inactive = !tag || (!used && !val(tag));
    if (inactive) { unused.push(tunName(t)); if (!showAll) continue; }
    const a = t.active, cls = (!t.group ? 'bad' : /^(backup:|unsure)/.test(t.group) || /_other\d*$/.test(t.group) ? 'warn' : 'ok') + (u.def ? ' cur' : '');
    const tg = tag || 'idle:' + t.id;
    const tn = node('t:' + t.id, 1, tunName(t) + (a ? ' · ' + (LN[a.line] || a.line) : ''), cls + (a ? '' : ' alert'), [tg],
      ['روی ' + HOST + '', inactive ? 'اکنون بی‌استفاده (نمایش برای تنظیم محل)' : '', u.def ? 'تونل پیش‌فرض روتر' : '', (u.lists || []).length ? 'قانون: ' + u.lists.join('، ') : '', a ? 'گره: ' + nodeName(a.tag || '') + (a.delay_ms ? ' · ' + lri(a.delay_ms + ' ms') : '') : 'هیچ گره زنده‌ای نیست'].filter(Boolean).join('\n'));
    if (!inactive) tn.act = true;
    tn.cc = t.country_tunnel ? t.id : a && a.country;
    tn.ms = a && a.delay_ms;   // observatory delay of the active node, on the label
    const x = a ? 'x:' + (a.country || '?') : 'x:down';
    const xn = node(x, 3, a ? cn(a.country) : 'قطع', a ? 'ok' : 'bad', [], a ? (a.exit_ip ? 'IP خروجی ' + lri(a.exit_ip) : '') : 'تونل بی گره زنده');
    xn.cc = a && a.country; if (!inactive) xn.act = true;
    flows.push({ tags: [tg], path: ['t:' + t.id, ...(a && a.line !== LAN ? [mN(modemOf(a.line))] : []), x], cls, dim: inactive });
  }
  // one exit for everything the router sends out without a tunnel, from its active modem: by IP in nftables (bypass,
  // direct4 = Iran and direct-list CIDRs, never reaches xray) plus by domain through xray's direct outbound
  const dTags = sp.bypass ? ['bypass', 'direct'] : ['direct'];
  const dn = node('direct', 3, 'مستقیم', '', dTags, 'بی تونل، از مودم فعال'); dn.act = true;
  dn.subs = sp.bypass ? [['با IP', ['bypass']], ['با دامنه', ['direct']]] : null;   // tooltip: speed of each part
  flows.push({ tags: dTags, path: [mN(actM), 'direct'], cls: 'dir' });
  const lKeys = new Set(Object.keys(sp).filter((k) => /^l-/.test(k)));
  if (showAll) modems.forEach((m) => { if (MID[m.id]) lKeys.add('l-' + MID[m.id]); });
  for (const k of lKeys) {
    const v = val(k);
    if (!v && !showAll) continue;
    const ln = node(k, 3, outName(k), '', [k], 'بی تونل، فقط از همین مودم' + (!v ? '\nاکنون بدون ترافیک (نمایش برای تنظیم محل)' : ''));
    if (v) ln.act = true;
    flows.push({ tags: [k], path: [mN(modemOf(k.slice(2))), k], cls: 'dir', dim: !v });
  }
  if (sp.block || showAll) {
    const bn = node('block', 3, 'مسدود', 'bad', ['block'], 'قانون‌های مسدود');
    if (sp.block) bn.act = true;
    flows.push({ tags: ['block'], path: ['block'], cls: 'blk', dim: !sp.block });
  }
  modems.forEach((m) => { node('m:' + m.id, 2, (MN[m.id] || m.name) + (m.active ? ' ★' : ''), modemCls(m) + (on && m.active ? ' cur' : ''), [],
    [modemT(m), m.ping ? lri(m.ping + ' ms') : '', m.active ? 'مودم فعال روتر' : m.primary ? 'مودم اصلی' : ''].filter(Boolean).join(' · ')).act = true; });
  modems.forEach((m) => {   // the server's own NIC on this modem: node tests, speed tests and its tunnels (not seen by the router)
    const c = (S.nics || {})[MID[m.id]]; if (!c) return;
    const n = N['m:' + m.id]; n.extra = [HOST + ' ', pair(c.down, c.up, fmtRate)];
    if (c.down + c.up > 10240) n.cls += ' live';
    n.subs = [[HOST, { d: c.down, u: c.up }]];   // tooltip row: the server's own NIC on this modem
  });
  // pulse: a tunnel whose active node or line changed, and the router's active modem after a failover (with the
  // router), compared with the previous drawing; the ring runs for PULSE ms, its phase kept across redraws
  const seen = { m: actM, t: Object.fromEntries(tuns.map((t) => [t.id, t.active ? t.active.tag + '|' + t.active.line : ''])) }, ps = S.nmSeen, nowMs = Date.now(), PULSE = 3600;
  const pulse = S.nmPulse = S.nmPulse || {};
  if (ps) {
    for (const [id, v] of Object.entries(seen.t)) if (id in ps.t && ps.t[id] !== v) pulse['t:' + id] = nowMs;
    if (ps.m && seen.m && seen.m !== ps.m) pulse['m:' + seen.m] = pulse.router = nowMs;
  }
  S.nmSeen = seen;
  const hop = {};
  for (const f of flows) {
    const p = ['router', ...f.path.filter((id) => N[id])];
    for (let i = 1; i < p.length; i++) {
      const k = p[i - 1] + '>' + p[i], e = hop[k] = hop[k] || { a: p[i - 1], b: p[i], tags: [], cls: f.cls, act: false };
      e.tags.push(...f.tags); if (!f.dim) e.act = true; if (e.cls !== f.cls) e.cls = 'ok';
    }
  }
  for (const e of Object.values(hop)) link(e.a, e.b, e.tags, e.cls + (e.act ? '' : ' dim'));
  for (const n of Object.values(N)) {
    if (!n.tags.length) n.tags = [...new Set(L.filter((l) => l.a === n.id || l.b === n.id).flatMap((l) => l.tags))];
    if (!n.act) n.cls += ' dim';
  }
  for (const n of Object.values(N)) if (n.cls.includes('alert') && !n.tags.some((t) => val(t))) n.cls = n.cls.replace(' alert', '');   // only a busy dead tunnel blinks
  const D5 = !!(DV.length || idleDevs.length);
  if (D5) {   // right of the router (after the tag fill above, so the router's own numbers stay the outbound sum): top DTOP + «سایر»
    const byName = (a, b) => devName(a.ip).localeCompare(devName(b.ip), 'fa') || ipNum(a.ip) - ipNum(b.ip);
    if (!showAll) {
      const DTOP = 4, top = (DV.length > DTOP + 1 ? DV.slice(0, DTOP) : DV).slice().sort(byName), rest = DV.slice(top.length);
      for (const d of top) { node('d:' + d.ip, 4, devName(d.ip), '', ['dev:' + d.ip], [devName(d.ip) !== d.ip ? lri(d.ip) : '', d.n + ' اتصال'].filter(Boolean).join(' · ')).ip = d.ip; link('d:' + d.ip, 'router', ['dev:' + d.ip], 'dev'); }
      if (rest.length) { const tg = rest.map((d) => 'dev:' + d.ip); node('d:other', 4, 'سایر', '', tg, rest.length + ' دستگاه دیگر'); link('d:other', 'router', tg, 'dev'); }
    } else {
      const actSet = new Set(DV.map((d) => d.ip)), allD = [...DV, ...idleDevs].sort(byName);
      for (const d of allD) {
        const act = actSet.has(d.ip), dTip = [devName(d.ip) !== d.ip ? lri(d.ip) : '', act ? d.n + ' اتصال' : 'اکنون غیرفعال (نمایش برای تنظیم محل)'].filter(Boolean).join(' · ');
        node('d:' + d.ip, 4, devName(d.ip), act ? '' : 'dim', ['dev:' + d.ip], dTip).ip = d.ip;
        link('d:' + d.ip, 'router', ['dev:' + d.ip], 'dev' + (act ? '' : ' dim'));
      }
      node('d:other', 4, 'سایر', 'dim', ['idle:other'], 'گروه دستگاه‌های دیگر (نمایش برای تنظیم محل)');
      link('d:other', 'router', ['idle:other'], 'dev dim');
    }
  }

  // layout: absolute scale, so a few KB/s draws a thin band and a busy line a thick one: the router's total gets
  // MAXW * sqrt(total / REF) px (REF = full width: 10 MB/s or 10 GB a day, more is capped), split linearly over the
  // bands so a node's bands still add up; at least MINW per band. Nodes stacked per column, centered.
  // constant on-screen text: the SVG is scaled to the card's width, so text sizes and label offsets in user
  // units are multiplied by k = user units per screen px (CSS font sizes use var(--k)); the width comes from the last
  // drawing or the pane. The outer columns keep room for their labels.
  // phones (under 600 px): the same layout turned a quarter, the flow runs top to bottom in rows (devices, router,
  // tunnel, modem, exit); coordinates stay 'along the flow' (X, decreasing) and 'across' (n.y), P() maps them to the
  // screen; 1 user unit = 1 px, so the SVG gets its own width and the card scrolls sideways if a row is wider
  const av = Math.max(0, panes.dash.clientWidth - 34);   // vertical: room in the card; a bit wider (up to 50 %) shrinks to fit, more scrolls
  let W = 1000, was = document.querySelector('.nm svg'), pw = (was && was.clientWidth) || Math.max(0, panes.dash.clientWidth - 34);
  const k = S.nmK = V ? 1 : W / Math.max(720, pw || W), xl = 175 * k, xr = W - (D5 ? 165 : 150) * k, st = (xr - xl) / (D5 ? 4 : 3);
  let X = D5 ? [xr - st, xr - 2 * st, xl + st, xl, xr] : [xr, xr - st, xl + st, xl];   // devices (col 4) right of the router
  // the widest band is MAXW screen px (not user units: those stretch with the card, 220 became 350 px on a wide screen and
  // the map turned into one blob); the device bands (conntrack) are scaled to the router's own outbound total so what
  // goes in equals what comes out, the numbers on the labels stay the measured ones
  const MINW = 3, MAXW = 150 * k, GAP = 40 * k, BW = 14, TOP = 57 * k, REF = 10485760;
  const total = L.filter((l) => l.a === 'router').reduce((s, l) => s + l.v, 0), devSum = L.filter((l) => l.b === 'router').reduce((s, l) => s + l.v, 0);
  const ref = total || devSum, K = ref ? MAXW * Math.min(1, Math.sqrt(ref / REF)) / ref : 0, devK = total && devSum ? total / devSum : 1;
  for (const l of L) { l.w = Math.max(MINW, l.v * K * (l.b === 'router' ? devK : 1)); N[l.a].out.push(l); N[l.b].in.push(l); }
  const cols = [0, 1, 2, 3, 4].map((c) => Object.values(N).filter((n) => n.col === c));
  for (const n of Object.values(N)) n.h = Math.max(n.in.reduce((s, l) => s + l.w, 0), n.out.reduce((s, l) => s + l.w, 0), 24);   // at least a short pill, not a dot
  // vertical place of each column in its free space: tunnels high, modems low, so the direct bands from the router to
  // the modems pass under the tunnels instead of through them; router and exits centered
  const gapBase = (c) => GAP + (c[0] && c[0].col === 2 ? 34 * k : 0);   // modems carry their labels under the bar
  const gapMin = (c) => 16 * k + (c[0] && c[0].col === 2 ? 26 * k : 0);
  const colHWith = (c, g) => c.reduce((s, n) => s + n.h, 0) + Math.max(0, c.length - 1) * g;
  const ALIGN = [0.5, 0.25, 0.85, 0.5, 0.5], ROOM = 70, HEAD = 112 * k;
  const autoH = Math.max(...cols.map((c) => colHWith(c, gapBase(c)))) + ROOM + HEAD;
  const minFitH = Math.max(220 * k, ...cols.map((c) => colHWith(c, gapMin(c)) + TOP + (c[0] && c[0].col === 1 ? 18 * k : 0) + 54 * k));
  const wantH = !V && NS.mh > 0 ? NS.mh * k : 0;
  let H = wantH ? Math.max(minFitH, wantH) : autoH;   // + column headers on top
  const gapOf = (c) => {
    const gb = gapBase(c);
    if (!wantH || c.length < 2) return gb;
    const avail = H - HEAD - c.reduce((s, n) => s + n.h, 0);
    return Math.max(gapMin(c), Math.min(gb, avail / (c.length - 1)));
  };
  const RO = (D5 ? [4] : []).concat([0, 1, 2, 3]), edge = (n) => n.col === RO[0] || n.col === 3;   // vertical: first and last row label above / below, the rest beside the bar
  if (!V) cols.forEach((c, i) => {
    const g = gapOf(c), ch = colHWith(c, g);
    let y = TOP + Math.max(0, H - HEAD - ch) * ALIGN[i];
    if (i === 1) y = Math.max(TOP + 18 * k, y);
    for (const n of c) { n.y = y; y += n.h + g; }
  });
  else {   // slot per node across the row: the bar plus room for its label (estimated, the text is not measured yet)
    const lw = (n) => Math.max(100, ([...n.label].length + (n.ms ? 8 : 0) + (n.col === 3 ? 6 : 0)) * 6.5 + 23 + (n.cc ? 26 : 0));
    // first and last row: with several nodes every second label sits one step further out, so labels may overlap across
    for (const c of cols) c.forEach((n, i) => { n.stag = edge(n) && c.length > 1 && i % 2 === 1; });
    const many = (n) => cols[n.col].length > 1, ST = 32, stg = (c) => cols[c].some((n) => n.stag) ? ST : 0;
    const slot = (n) => edge(n) ? Math.max(n.h, many(n) ? lw(n) * 0.55 : lw(n)) : n.h + 6 + lw(n), rowW = (c) => c.reduce((s, n) => s + slot(n), 0) + (c.length - 1) * 10;
    W = Math.max(...cols.map(rowW)) + 16; X = []; let y = 44 + stg(RO[0]);
    for (const c of RO) { X[c] = y; y += BW + 84; }
    H = y - 84 + 50 + stg(3);
    X = X.map((t) => t == null ? t : H - t - BW);   // along the flow, decreasing like the columns: screen y = H - along
    cols.forEach((c, i) => { let x = 8 + (W - 16 - rowW(c)) * ALIGN[i]; for (const n of c) { n.y = x + (edge(n) ? (slot(n) - n.h) / 2 : 0); x += slot(n) + 10; } });
  }
  // a node dragged with the mouse keeps its place across refreshes and reloads (this browser, per layout h / v);
  // the rest are placed as above; «چینش خودکار» clears them
  for (const n of Object.values(N)) if (pins[n.id] != null) n.y = pins[n.id];
  const pinBot = Math.max(0, ...Object.values(N).filter((n) => pins[n.id] != null).map((n) => n.y + n.h + 60 * k));
  if (V) W = Math.max(W, ...Object.values(N).map((n) => n.y + n.h + 8)); else H = Math.max(H, ...Object.values(N).map((n) => n.y + n.h + 56 * k));
  const P = (a, c) => V ? c.toFixed(1) + ' ' + (H - a).toFixed(1) : a.toFixed(1) + ' ' + c.toFixed(1);
  const bandD = (l, y1, y2) => { const xm = (l.x1 + l.x2) / 2; return `M${P(l.x1, y1)}C${P(xm, y1)} ${P(xm, y2)} ${P(l.x2, y2)}`; };
  const box = (n, cls, extra) => sv('rect', { class: cls, ...(V ? { x: n.y, y: H - X[n.col] - BW, width: n.h, height: BW } : { x: X[n.col], y: n.y, width: BW, height: n.h }), rx: 5, ...extra });
  const yc = (n) => n.y + n.h / 2;
  const bandY = () => { for (const n of Object.values(N)) {   // band order inside a node follows the other end, so bands do not cross needlessly
    let o = n.y + (n.h - n.out.reduce((s, l) => s + l.w, 0)) / 2;
    for (const l of [...n.out].sort((p, q) => yc(N[p.b]) - yc(N[q.b]))) { l.y1 = o + l.w / 2; o += l.w; }
    let i = n.y + (n.h - n.in.reduce((s, l) => s + l.w, 0)) / 2;
    for (const l of [...n.in].sort((p, q) => yc(N[p.a]) - yc(N[q.a]))) { l.y2 = i + l.w / 2; i += l.w; }
  } };
  bandY();
  const amount = (tags) => {   // second label line: speed or today's volume of these outbounds
    const s = tags.reduce((a, t) => { const v = rate(t); return { d: a.d + v.d, u: a.u + v.u }; }, { d: 0, u: 0 });
    return pair(s.d, s.u, fmtRate);
  };
  // each band fades from its source node's color to its target's (gradient in user space: a flat band has no height
  // for objectBoundingBox); busy bands carry dashes moving the traffic's way, faster for more live rate
  const ncol = (n) => { const c = n.cls.split(' '); return 'var(--' + (c.includes('cur') ? 'acc' : c.includes('bad') ? 'bad' : c.includes('warn') ? 'warn' : c.includes('ok') ? 'ok' : 'mut') + ')'; };
  const live = (tags) => tags.reduce((s, t) => { const v = rate(t); return s + v.d + v.u; }, 0), now = performance.now() / 1000;
  const grads = [], bands = [], runs = [];
  L.forEach((l, i) => { const x1 = l.x1 = X[N[l.a].col], x2 = l.x2 = X[N[l.b].col] + BW, d = bandD(l, l.y1, l.y2), g = 'url(#nmg' + i + ')';
    grads.push(sv('linearGradient', { id: 'nmg' + i, gradientUnits: 'userSpaceOnUse', ...(V ? { x1: 0, x2: 0, y1: H - x1, y2: H - x2 } : { x1, x2, y1: 0, y2: 0 }) },
      sv('stop', { offset: 0, style: 'stop-color:' + ncol(N[l.a]) }), sv('stop', { offset: 1, style: 'stop-color:' + ncol(N[l.b]) })));
    const e = sv('path', { class: 'nm-band ' + l.cls + (l.v ? '' : ' idle'), 'stroke-width': l.v ? l.w : 1.5, d, style: 'stroke:' + g });   // an idle band is a hairline, it only shows the route
    e.__t = l.tags; e.__l = l; l.e = e; hov(e, l.tags, () => [N[l.a].label + ' ← ' + N[l.b].label, []]); bands.push(e);
    const r = live(l.tags); if (r < 1024) return;
    const dur = 1.8 - 1.45 * Math.min(1, Math.sqrt(r / 10485760));   // 1.8 s (a few KB/s) .. 0.35 s (10 MB/s) per dash period
    const f = sv('path', { class: 'nm-flow', d, 'stroke-width': Math.max(1.2, Math.min(3.5, l.w * 0.4)).toFixed(1),
      style: `stroke:${g};animation-duration:${dur.toFixed(2)}s;animation-delay:-${(now % dur).toFixed(2)}s` });   // delay: same phase after a redraw
    f.__t = l.tags; l.f = f; runs.push(f); });
  const IC = { router: 'M4 13h16v6H4zM8 16h.01M12 16h.01M7 13 5 6M17 13l2-7', tun: 'M12 3l7 3v5c0 4.6-3 8-7 10-4-2-7-5.4-7-10V6z',
    modem: 'M12 11v10M9 21h6M8.5 7.5a5 5 0 0 1 7 0M5.6 4.6a9 9 0 0 1 12.8 0M12 11h.01',
    exit: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM3.5 9h17M3.5 15h17M12 3c-3.5 4-3.5 14 0 18M12 3c3.5 4 3.5 14 0 18', block: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM5.7 5.7l12.6 12.6', dev: 'M3 4h18v12H3zM8 21h8M12 16v5' };
  const nodes = Object.values(N).map((n) => {
    // labels: the router on its right, exits on their left (with their share), tunnels above and modems under their bar;
    // the name line starts (RTL: on its right) with an icon chip and a country badge, so it moves over by their width
    const cc = n.cc && /^[a-z]{2}$/i.test(n.cc) ? n.cc.toUpperCase() : '', rsv = (23 + (cc ? 26 : 0)) * k;
    const x = X[n.col], side = V ? (edge(n) ? 'c' : 'r') : n.col === 4 || (n.col === 0 && !D5) ? 'r' : n.col === 3 ? 'l' : 'c';
    const ax = V ? (side === 'r' ? n.y + n.h + 8 : n.y + n.h / 2) : side === 'r' ? x + BW + 8 * k : side === 'l' ? x - 8 * k : x + BW / 2;
    const tx = side === 'l' ? ax - rsv : side === 'c' ? ax - rsv / 2 : ax, top = H - x - BW;   // top: vertical bar's screen y
    const ty = V ? (n.col === 3 ? top + BW + 17 + (n.stag ? 32 : 0) : edge(n) ? top - 24 - (n.stag ? 32 : 0) : top + BW / 2 - 3)
      : n.col === 2 ? n.y + n.h + 18 * k : side === 'c' ? n.y - 24 * k : yc(n) - 3 * k;   // modem labels under their bar, clear of the bands
    const isDim = n.cls.split(' ').includes('dim');
    const go = isDim ? null : n.id === 'direct' ? 'any-direct' : (n.col === 1 || n.col === 3) && n.tags.length === 1 && !n.tags[0].startsWith('idle:') ? n.tags[0] : null;   // click: real connections of this exit
    // modem: real connections leaving through it; router: the router tab
    const click = isDim ? null : go ? () => showPaths(go) : n.ip ? () => showPaths('', '', n.ip) : n.col === 2 ? () => showPaths('', n.id.slice(2)) : n.col === 0 ? () => { S.nmHover = false; switchTab('router'); } : null;
    const hint = isDim ? 'غیرفعال · کشیدن با موس: تنظیم محل روی نقشه' : go ? 'کلیک: اتصال‌های واقعی این خروجی' : n.ip ? 'کلیک: اتصال‌های این دستگاه' + devRules((S.macs || {})[n.ip]).map((l) => ' · قانون ' + l.name + ' ← ' + destName(l.dest)).join('') : n.col === 2 ? 'کلیک: اتصال‌های واقعی که از این مودم می‌روند' : n.col === 0 ? 'کلیک: زبانه روتر' : '';
    const name = sv('tspan', { class: 'nm-name' }, n.label, n.ms ? sv('tspan', { class: 'nm-ms ' + (n.ms < 800 ? 'ok' : n.ms < 1600 ? 'warn' : 'bad') }, ' · ' + lri(n.ms + ' ms')) : null, n.col === 3 && total ? sv('tspan', { class: 'nm-pct' }, ' · ' + lri(Math.round(n.tags.reduce((s, t) => s + val(t), 0) * 100 / total) + '%')) : null);
    const ic = sv('g', { class: 'nm-ic', visibility: 'hidden' }, sv('rect', { width: 18, height: 18, rx: 5 }),
      sv('path', { d: IC[['router', 'tun', 'modem', null, 'dev'][n.col] || (n.id === 'block' ? 'block' : 'exit')], transform: 'translate(3 3) scale(.5)' }));
    const bd = cc ? sv('g', { class: 'nm-cc', visibility: 'hidden' }, sv('rect', { width: 22, height: 14, rx: 4 }), sv('text', { x: 11, y: 10.5 }, cc)) : null;
    const bar = box(n, 'nm-bar'), pt = nowMs - (pulse[n.id] || 0);
    const ring = pt < PULSE ? box(n, 'nm-pulse', { style: `animation-delay:-${pt}ms` }) : null;
    const g = sv('g', { class: 'nm-node ' + n.cls + (click ? ' go' : ''), ...(click ? { tabindex: 0, role: 'button', 'aria-label': [n.label, ...(n.tip || '').split('\n'), hint.replace('کلیک: ', '')].filter(Boolean).join('، ') } : {}) }, ring, bar,
      sv('text', { x: tx, y: ty, class: side }, name, sv('tspan', { x: ax, dy: 16 * k, class: 'nm-amt' }, amount(n.tags)), n.extra && !V ? sv('tspan', { x: ax, dy: 15 * k, class: 'nm-amt nm-x' }, n.extra) : null), ic, bd);
    g.__t = n.tags; g.__nm = name; g.__ic = ic; g.__bd = bd; n.g = g; n.bar = bar; n.y0 = n.y;
    hov(g, n.tags, () => [n.label, (n.tip || '').split('\n').filter(Boolean), hint, cc, n.subs]);
    if (click) g.onclick = () => { if (performance.now() - (n.dragged || 0) > 300) click(); };   // not the click that ends a drag
    if (click) g.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); click(); } };
    drag(g, n);
    return g;
  });
  function drag(g, n) {   // mouse / pen only: a finger on a phone scrolls the card. Moves across the column, not out of it.
    g.onpointerdown = (ev) => {
      if (ev.pointerType === 'touch' || ev.button !== 0) return;
      const m = svg.getScreenCTM(); if (!m) return;
      const s = V ? m.a : m.d, at = (e) => V ? e.clientX : e.clientY, p0 = at(ev), y0 = n.y;
      const lo = V ? 4 : TOP + (n.col === 1 ? 22 * k : 0), hi = (V ? W - 4 : H - 50 * k) - n.h;   // a tunnel's label sits above its bar, under the column headers
      let moved = false;
      g.setPointerCapture(ev.pointerId);
      g.onpointermove = (e) => {
        const y = Math.min(hi, Math.max(lo, y0 + (at(e) - p0) / s));
        if (!moved) { if (Math.abs(at(e) - p0) < 4) return;
          moved = S.nmDrag = true; S.nmTok++; svg.classList.add('drag'); tip.classList.remove('on'); lit(null);
          for (const q of Object.values(N)) { q.g.removeAttribute('opacity'); q.bar.setAttribute(V ? 'width' : 'height', q.h.toFixed(1)); if (q !== n) q.g.removeAttribute('transform'); }   // end a running refresh ease
          for (const l of L) { l.e.removeAttribute('opacity'); l.e.setAttribute('stroke-width', l.v ? l.w : 1.5); if (l.f) l.f.removeAttribute('opacity'); } }
        n.y = y; const dy = (y - n.y0).toFixed(1); g.setAttribute('transform', V ? `translate(${dy} 0)` : `translate(0 ${dy})`);
        bandY(); for (const l of L) { const d = bandD(l, l.y1, l.y2); l.e.setAttribute('d', d); if (l.f) l.f.setAttribute('d', d); }
      };
      g.onpointerup = g.onpointercancel = () => {
        g.onpointermove = g.onpointerup = g.onpointercancel = null;
        if (!moved) return;
        n.dragged = performance.now(); S.nmDrag = false; pins[n.id] = Math.round(n.y * 10) / 10; nmSave();
        for (const q of Object.values(N)) geo.n[q.id] = { y: q.y, h: q.h };   // the next drawing starts from here, no jump
        for (const l of L) geo.b[l.a + '>' + l.b] = { y1: l.y1, y2: l.y2, w: l.v ? l.w : 1.5 };
        S.nmPend = false; render();   // the reset button, and room for a node dragged low
      };
    };
  }
  const heads = V ? [] : ['روتر', 'تونل', 'مودم', 'خروجی', D5 ? 'دستگاه' : null].filter(Boolean).map((t, c) => sv('text', { class: 'nm-col', x: X[c] + BW / 2, y: 20 * k }, t));
  const svg = sv('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'نقشه شبکه', style: '--k:' + k.toFixed(3) + (V ? `;width:${W > av && W <= av * 1.5 ? '100%' : W + 'px'};min-width:0;margin:0 auto` : '') }, sv('defs', {}, grads), heads, bands, runs, nodes);
  const place = () => {   // icon chip and badge right of the name line, once the text can be measured (in the page, fonts loaded)
    if (!svg.isConnected) return;
    for (const g of nodes) { const b = g.__nm.getBBox(); if (!b.width) continue;
      let x = b.x + b.width + 5 * k; const cy = b.y + b.height / 2, sc = ` scale(${k.toFixed(3)})`;
      if (g.__bd) { g.__bd.setAttribute('transform', `translate(${x.toFixed(1)} ${(cy - 7 * k).toFixed(1)})` + sc); g.__bd.setAttribute('visibility', 'visible'); x += 26 * k; }
      g.__ic.setAttribute('transform', `translate(${x.toFixed(1)} ${(cy - 9 * k).toFixed(1)})` + sc); g.__ic.setAttribute('visibility', 'visible'); }
  };
  requestAnimationFrame(place); if (document.fonts) document.fonts.ready.then(place);
  function lit(tags) {   // hover: the bands and nodes that carry any of these outbounds stay, the rest fade
    svg.classList.toggle('hl', !!tags);
    for (const e of [...bands, ...runs, ...nodes]) e.classList.toggle('on', !!tags && e.__t.some((t) => tags.includes(t)));
  }
  // tooltip card (fixed, so the card's horizontal scroll does not clip it): name, detail lines, now and today per direction
  const tip = h('div', { class: 'nm-tip', role: 'tooltip' });
  function hov(el, tags, info) {
    el.onmouseenter = (ev) => {
      lit(tags);
      const [head, lines, hint, cc, subs] = info(), sum = (f, tg = tags) => tg.reduce((a, t) => { const v = f(t); return { d: a.d + v.d, u: a.u + v.u }; }, { d: 0, u: 0 });
      const row = (k, v, f) => [h('span', { class: 'k' }, k), h('span', { class: 'dn' }, '↓ ', h('b', { class: 'ltr' }, f(v.d))), h('span', { class: 'up' }, '↑ ', h('b', { class: 'ltr' }, f(v.u)))];
      tip.replaceChildren(...[h('div', { class: 'nm-tip-h' }, head, cc ? h('span', { class: 'cc' }, cc) : null),
        lines.length ? h('div', { class: 'nm-tip-l' }, lines.map((t) => h('div', {}, t))) : null,
        h('div', { class: 'nm-tip-g' }, row('اکنون', sum(rate), fmtRate), S.traffic && !tags.some((t) => t.startsWith('dev:') || t.startsWith('idle:')) ? row('امروز', sum(today), fmtB) : null),   // no daily volume per device
        subs ? h('div', { class: 'nm-tip-g' }, subs.map(([k, v]) => row(k, Array.isArray(v) ? sum(rate, v) : v, fmtRate))) : null,
        hint ? h('div', { class: 'nm-tip-k' }, hint) : null].filter(Boolean));   // replaceChildren would print a null
      tip.classList.add('on'); el.onmousemove(ev);
    };
    el.onmousemove = (ev) => {   // left of the pointer (RTL reading), kept inside the window
      const w = tip.offsetWidth, hh = tip.offsetHeight;
      let x = ev.clientX - w - 14; if (x < 8) x = Math.min(ev.clientX + 14, innerWidth - w - 8);
      let y = ev.clientY + 16; if (y + hh > innerHeight - 8) y = Math.max(8, ev.clientY - hh - 12);
      tip.style.left = x + 'px'; tip.style.top = y + 'px';
    };
    el.onmouseleave = () => { lit(null); tip.classList.remove('on'); };
  }
  // smooth refresh: bands and nodes start at the geometry of the last drawing (same keys) and ease to the new one;
  // new ones fade in. The SVG itself is rebuilt each render; only the start values come from S.nmGeo.
  const old = S.nmGeo, tok = S.nmTok = (S.nmTok || 0) + 1;
  const geo = S.nmGeo = { b: Object.fromEntries(L.map((l) => [l.a + '>' + l.b, { y1: l.y1, y2: l.y2, w: l.v ? l.w : 1.5 }])), n: Object.fromEntries(Object.values(N).map((n) => [n.id, { y: n.y, h: n.h }])), m: metric, v: V };
  if (old && old.v === V && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const t0 = performance.now(), DUR = 700;
    const step = (t) => {
      if (S.nmTok !== tok) return;
      const k = Math.min(1, Math.max(0, (t - t0) / DUR)), e = 1 - Math.pow(1 - k, 3), mix = (a, b) => a + (b - a) * e;
      for (const l of L) { const o = old.b[l.a + '>' + l.b], w = l.v ? l.w : 1.5;
        if (!o) { l.e.setAttribute('opacity', e); if (l.f) l.f.setAttribute('opacity', e); continue; }
        const y1 = mix(o.y1, l.y1), y2 = mix(o.y2, l.y2), d = bandD(l, y1, y2);
        l.e.setAttribute('d', d); l.e.setAttribute('stroke-width', mix(o.w, w).toFixed(2)); if (l.f) l.f.setAttribute('d', d);
        geo.b[l.a + '>' + l.b] = { y1, y2, w: mix(o.w, w) }; }   // what is on screen, so a redraw mid-way starts from here
      for (const n of Object.values(N)) { const o = old.n[n.id];
        if (!o) { n.g.setAttribute('opacity', e); continue; }
        const dy = ((o.y - n.y) * (1 - e)).toFixed(1); n.g.setAttribute('transform', V ? `translate(${dy} 0)` : `translate(0 ${dy})`); n.bar.setAttribute(V ? 'width' : 'height', mix(o.h, n.h).toFixed(1));
        geo.n[n.id] = { y: n.y + (o.y - n.y) * (1 - e), h: mix(o.h, n.h) }; }
      if (k < 1) requestAnimationFrame(step);
    };
    step(t0);
  }
  let rzBar = null;
  if (!V) {
    const curPx = Math.round(H / k), minPx = Math.ceil(Math.max(minFitH, pinBot) / k);
    const lbl = h('small', {});
    rzBar = h('div', { class: 'nm-rz', title: 'کشیدن برای تنظیم ارتفاع نقشه · دوبار کلیک: ارتفاع خودکار',
      ondblclick: () => { if (NS.mh) { delete NS.mh; nmSave(); render(); } } }, h('i'), lbl);
    rzBar.onpointerdown = (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      const y0 = ev.clientY, h0 = svg.getBoundingClientRect().height || curPx;
      let moved = false, nextPx = Math.round(h0);
      rzBar.setPointerCapture(ev.pointerId);
      rzBar.onpointermove = (e) => {
        if (!moved && Math.abs(e.clientY - y0) < 3) return;
        if (!moved) { moved = S.nmDrag = true; S.nmTok++; rzBar.classList.add('on'); tip.classList.remove('on'); lit(null); }
        nextPx = Math.round(Math.min(1200, Math.max(minPx, h0 + (e.clientY - y0))));
        svg.setAttribute('viewBox', `0 0 ${W} ${(nextPx * k).toFixed(1)}`);
        lbl.textContent = nextPx + ' px';
      };
      rzBar.onpointerup = rzBar.onpointercancel = () => {
        rzBar.onpointermove = rzBar.onpointerup = rzBar.onpointercancel = null;
        rzBar.classList.remove('on'); lbl.textContent = '';
        if (!moved) return;
        S.nmDrag = false; NS.mh = nextPx; nmSave(); S.nmPend = false; render();
      };
    };
  }
  const hasCustom = Object.keys(pins).length > 0 || (!V && NS.mh > 0);
  return h('div', { class: 'sec' }, h('h2', {}, 'نقشه شبکه', h('span', { class: 'spacer' }),
      ibtn('eye', showAll ? 'پنهان کردن موارد غیرفعال' : 'نمایش موارد غیرفعال برای تنظیم محل روی نقشه', () => { S.nmAll = !S.nmAll; render(); }, 'nm-act' + (showAll ? ' on' : ''), { 'aria-pressed': String(showAll) }),
      hasCustom ? ibtn('reset', 'چینش خودکار (بازگشت گره‌ها و ارتفاع نقشه به حالت خودکار)', () => { delete NS[PK]; if (!V) delete NS.mh; nmSave(); render(); }, 'nm-act') : null,
      mSeg),
    h('div', { class: 'card nm', onmouseenter: () => { S.nmHover = true; }, onmouseleave: () => { S.nmHover = false; tip.classList.remove('on'); if (S.nmPend && !S.nmDrag) { S.nmPend = false; render(); } } }, svg, rzBar, tip,
      h('div', { class: 'nm-legend' },   // legend: a sample of each mark next to what it means
        h('span', {}, h('i', { class: 'nm-sw band' }), 'پهنا: سرعت اکنون، پهنای کامل ۱۰ MB/s'),
        h('span', {}, h('i', { class: 'nm-sw flow' }), 'نقطه‌های روان: ترافیک زنده'),
        h('span', {}, h('i', { class: 'nm-sw cur' }), 'آبی: مسیر پیش‌فرض'),
        h('span', {}, 'کلیک روی هر گره: اتصال‌های واقعی آن · کشیدن با موس: جابه‌جایی'),
        showAll ? h('span', { class: 'nm-all-hint' }, 'موارد خط‌چین غیرفعال‌اند؛ با کشیدن، جایشان ذخیره می‌شود')
          : unused.length ? h('button', { type: 'button', class: 'nm-unused', title: unused.join('، ') + ' — کلیک برای نمایش و تنظیم محل', onclick: () => { S.nmAll = true; render(); } }, unused.length + ' تونل بی‌استفاده') : null)));
}

// ---------- system health (phase 3): GET /health = the tunnel server + router (nucpanel a=health, nuctun status, geo), every minute ----------
const agoT = (now, t) => { const s = Math.max(0, now - t); return s < 5400 ? Math.round(s / 60) + ' دقیقه پیش' : s < 172800 ? Math.round(s / 3600) + ' ساعت پیش' : Math.round(s / 86400) + ' روز پیش'; };
const foText = (s) => {   // /tmp/wanfailover.status: primary=lan(up) backup=wan2(up) [backup=…] active=lan [wait=wan2] <time>
  const nm = (i) => MN[i] || LN[i] || i, a = (s || '').match(/active=(\w+)/);
  const ms = [...(s || '').matchAll(/(primary|backup)=(\w+)\((\w+)\)/g)].map((m) => (m[1] === 'primary' ? 'اصلی ' : 'پشتیبان ') + nm(m[2]) + ' (' + stModem(m[3]) + (s.includes(' wait=' + m[2] + ' ') ? '، در انتظار پایداری' : '') + ')');
  return a && ms.length ? ms.join(' · ') + ' · فعال ' + nm(a[1]) : s || '—';
};
const upT = (s) => s >= 86400 ? Math.floor(s / 86400) + ' روز' : Math.floor(s / 3600) + ' ساعت';
function healthItems(H) {   // [ok, label, value, reason shown when not ok] per side
  const now = H.t, ct = H.ct, r = H.router, n = H.nuctun, g = H.rgeo, C = [], R = [];   // R: only with a router
  const res = (L, m, d, tmp, load, up) => {
    const p = m.total ? Math.round(100 * (1 - m.avail / m.total)) : 0;
    L.push([p < 90, 'حافظه', p + '٪ از ' + fmtB(m.total * 1024), 'حافظه آزاد کم است']);
    for (const [x, name] of [[d, 'دیسک'], [tmp, '/tmp']]) if (x) {
      const q = x.total ? Math.round(100 * x.used / x.total) : 0;
      L.push([q < 90, name, q + '٪ از ' + fmtB(x.total * 1024), name + ' نزدیک پر شدن است']);
    }
    L.push([parseFloat(load) < 4, 'بار ۱، ۵، ۱۵ دقیقه', '⁦' + load + '⁩', 'بار پردازنده بالاست'], [true, 'روشن از', upT(up), '']);
  };
  const age = (L, name, t, max, why) => L.push([!!t && now - t < max, name, t ? agoT(now, t) : 'هرگز', why, t ? fmtT(t) : null]);
  for (const [u, name] of [['nucpanel-v2ray', 'xray تونل‌ها'], ['nucpanel-v2ray-api', 'v2ray-api (همین پنل)'], ['nucpanel-v2ray-update.timer', 'زمان‌بند ۶ ساعته']]) {
    const s = ct.services[u] || '?';
    C.push([s === 'active', name, s === 'active' ? 'فعال' : s, 'سرویس ' + u + ' فعال نیست']);
  }
  const u = ct.update;
  C.push([u.result === 'success' && now - u.end < 7 * 3600, 'آخرین اجرای ۶ ساعته', u.end ? agoT(now, u.end) : 'هرگز',
    u.result && u.result !== 'success' ? 'آخرین اجرا ناموفق بود (' + u.result + ')' : 'بیش از ۷ ساعت است اجرا نشده', u.end ? fmtT(u.end) : null]);
  for (const [s, t] of Object.entries(ct.subs)) age(C, 'دریافت اشتراک ' + s, t, 13 * 3600, 'بیش از ۱۳ ساعت است دریافت نشده');
  C.push([!!ct.xray, 'نسخه xray', ct.xray || '—', 'xray پیدا نشد']);
  for (const [f, t] of Object.entries(ct.geo)) age(C, f + '.dat', t, 45 * 86400, 'بیش از ۴۵ روز کهنه است');
  res(C, ct.mem, ct.disk, null, ct.load, ct.uptime);
  if (noRouter()) return [[HOST, C]];
  if (n.error) R.push([false, 'nuctun', '—', 'وضعیت nuctun خوانده نشد: ' + n.error]);
  else {
    R.push([!!n.running, 'nuctun', n.running ? 'فعال · تونل پیش‌فرض ' + (n.tunnel || '—') : 'خاموش', 'xray روتر خاموش است: دستگاه‌ها تونل ندارند']);
    const rd = n.redirect;
    R.push([!!rd, 'هدایت ترافیک دستگاه‌ها', rd ? (!rd.device || rd.device === 'all' ? 'همه دستگاه‌ها' : rd.device) + (rd.guard ? ' · آزمایشی با نگهبان' : '') : 'برقرار نیست',
      'جدول nft nuctun نیست: ترافیک از تونل نمی‌گذرد']);
  }
  if (r.error) R.push([false, 'API روتر', '—', 'سلامت روتر خوانده نشد: ' + r.error]);
  else {
    R.push([!!r.services.wanfailover, 'wanfailover', r.services.wanfailover ? 'فعال' : 'خاموش', 'جابه‌جایی خودکار مودم کار نمی‌کند'],
      [!!r.services.nucpanel && now - r.agent_t < 60, 'عامل nucpanel', r.agent_t ? 'آخرین گزارش ' + Math.max(0, now - r.agent_t) + ' ثانیه پیش' : '—',
        r.services.nucpanel ? 'عامل بیش از یک دقیقه گزارش نداده' : 'سرویس nucpanel خاموش است'],
      [r.killswitch.installed && r.killswitch.active === r.killswitch.enabled, 'kill switch',
        r.killswitch.installed ? r.killswitch.active + ' از ' + r.killswitch.enabled + ' گروه روشن فعال' : 'نصب نیست',
        r.killswitch.installed ? 'گروه روشنی هست که قاعده‌اش بار نشده' : 'kill switch نصب نیست'],
      [true, 'مودم‌ها', foText(r.failover), '']);
    res(R, r.mem, r.disk, r.tmp, r.load, r.uptime);
    R.push([true, 'نسخه', 'OpenWrt ' + r.openwrt + ' · nucpanel ' + r.version, '']);
  }
  if (!g.error) for (const [f, x] of Object.entries(g.files || {})) age(R, f + '.dat روتر', x && x.mtime, 45 * 86400, x ? 'بیش از ۴۵ روز کهنه است' : 'فایل نیست');
  return [[HOST, C], ['روتر', R]];
}
function healthSec() {
  const H = S.health, items = H ? healthItems(H) : null, bad = items ? items.reduce((a, [, L]) => a + L.filter((x) => !x[0]).length, 0) : 0;
  return h('div', { class: 'sec', id: 'hlsec' }, h('h2', {}, 'سلامت سیستم', H ? chip(bad ? bad + ' مورد نیاز به بررسی' : 'همه سالم', bad ? 'bad' : 'ok') : null,
    h('span', { class: 'spacer' }), H ? h('span', { class: 'mut small' }, fmtT(H.t)) : null, btn('بررسی دوباره', () => refreshHealth(), 'sm ghost')),
    S.healthErr ? h('div', { class: 'card bad' }, S.healthErr) : !items ? h('div', { class: 'empty' }, 'در حال خواندن…') :
      h('div', { class: 'grid2' }, items.map(([side, L]) => h('div', { class: 'card' }, h('h2', {}, side),
        h('div', { class: 'hl' }, L.map(([ok, name, val, why, title]) => h('div', { class: ok ? '' : 'bad' }, h('i'), h('span', {}, name),
          h('span', { title }, val), ok || !why ? null : h('small', {}, why))))))));
}

// ---------- events: tunnel watcher of the tunnel server (/tunnels) + router agent (/rpanel/events), newest first ----------
const NO_TUN_EV = 'هنوز جابه‌جایی‌ای ثبت نشده. رویداد تونل فقط وقتی ثبت می‌شود که تونلی گروه گره‌هایش را عوض کند (مثلاً گره‌های یک مودم از کار بیفتند و تونل به مودم دیگر یا پشتیبان برود).';
const tunEvents = () => (S.events || []).map((e) => ({ t: e.t, src: 'tun', ids: (e.id || '').split(',').filter(Boolean), text: e.text })).reverse();
// Persian text of a router event. The same table is R_EV in FrmMain.pas (Delphi app, with its two fixed modems): change both together.
// [kind, pattern, text, notify 0 none / 1 info / 2 warning (used by the Delphi tray only)]; first match of the kind wins,
// the text replaces the whole event text, $1.. are the pattern's groups, @1.. the same as the name of a modem; no match: 'kind: text'.
const R_EV = [
  ['uplink', '^active modem: none$', 'هیچ مودمی کار نمی‌کند', 2],
  ['uplink', '^active modem: (.+)$', 'مودم فعال عوض شد: @1', 1],
  ['modem', '^(.+) is noext$', 'اینترنت خارجی @1 قطع شد', 2],
  ['modem', '^(.+) is noweb$', 'وب روی @1 باز نمی‌شود؛ شاید بسته تمام شده', 2],
  ['modem', '^(.+) is down$', '@1 قطع شد', 2],
  ['modem', '^(.+) is up$', '@1 وصل شد', 1],
  ['lines', '^lines saved$', 'فهرست مودم‌های روتر ذخیره شد', 0],
  ['lines', '^iface save (.+)$', 'رابط $1 روتر ذخیره شد (تا تأیید، موقت)', 0],
  ['lines', '^iface delete (.+)$', 'رابط $1 روتر حذف شد (تا تأیید، موقت)', 0],
  ['lines', '^iface confirm', 'تغییر رابط روتر تأیید شد', 0],
  ['tunnel', 'back', 'تونل برگشت', 1],
  ['tunnel', '', 'تونل جواب نمی‌دهد', 2],
  ['exit', '^exit (.+)$', 'خروجی تازه: $1', 1],
  ['killswitch', '^blocked (\\d+) packets to (.+) outside the tunnel$', 'kill switch جلوی $1 بسته $2 بیرون از تونل را گرفت', 2],
  ['killswitch', '^kill switch group (.+) saved$', 'گروه kill switch $1 ذخیره شد', 0],
  ['killswitch', '^kill switch group (.+) deleted$', 'گروه kill switch $1 حذف شد', 0],
  ['killswitch', '^kill switch (.+) on$', 'kill switch $1 روشن شد', 1],
  ['killswitch', '^kill switch (.+) off$', 'kill switch $1 خاموش شد', 2],
  ['passwall', 'trimmed', 'لاگ xray پسوال کوتاه شد', 0],
  ['passwall', 'restart requested', 'درخواست راه‌اندازی دوباره Passwall2', 0],
  ['passwall', 'disable requested', 'درخواست خاموش کردن Passwall2', 0],
  ['passwall', 'enable requested', 'درخواست روشن کردن Passwall2', 0],
  ['passwall', 'stopped', 'Passwall2 متوقف شد', 1],
  ['passwall', '', 'Passwall2 روشن شد', 1],
  ['nuctun', '^V2ray tunnels synced: (.+)$', 'تونل‌های V2ray در روتر به‌روز شد: $1', 0],
  ['nuctun', '^V2ray tunnels synced$', 'تونل‌های V2ray در روتر به‌روز شد', 0],
  ['nuctun', '^default tunnel: (.+)$', 'تونل پیش‌فرض روتر: $1', 0],
  ['nuctun', '^list (.+) saved \\((\\d+) entries\\)$', 'قانون $1 ذخیره شد ($2 مورد)', 0],
  ['nuctun', '^list (.+) deleted$', 'قانون $1 حذف شد', 0],
  ['nuctun', '^list (.+) moved to (.+)$', 'قانون $1 جابه‌جا شد', 0],
  ['nuctun', '^list (.+): direct$', 'قانون $1: مستقیم', 0],
  ['nuctun', '^list (.+): block$', 'قانون $1: مسدود', 0],
  ['nuctun', '^list (.+): tunnel$', 'قانون $1: تونل پیش‌فرض', 0],
  ['nuctun', '^list (.+): tunnel:(.+)$', 'قانون $1: تونل $2', 0],
  ['nuctun', '^list (.+): line:(.+)$', 'قانون $1: @2', 0],
  ['nuctun', '^DNS: tunnel (.+), direct (.+)$', 'DNS روتر: تونل $1، مستقیم $2', 0],
  ['nuctun', '^redirect (\\S+) on \\(guard (\\d+) s\\)$', 'هدایت آزمایشی $1 روشن شد (نگهبان $2 ثانیه)', 0],
  ['nuctun', '^redirect of all devices on$', 'هدایت همه دستگاه‌ها روشن شد', 0],
  ['nuctun', '^redirect off$', 'هدایت آزمایشی خاموش شد', 0],
  ['nuctun', '^geo source: (.+)$', 'منبع فایل‌های geo: $1', 0],
  ['mozilla', '^(.+) location -> recommended$', 'مکان Mozilla $1: پیشنهادی', 0],
  ['mozilla', '^(.+) location -> (.+)$', 'مکان Mozilla $1: $2', 0],
  ['ipv6', '-> off$', 'IPv6 روتر خاموش شد', 0],
  ['ipv6', '-> router$', 'IPv6 روشن شد: فقط روتر', 0],
  ['ipv6', '-> lan$', 'IPv6 روشن شد: همه دستگاه‌ها', 0],
  ['nuctun', '^proxy 2108: (.+)$', 'پروکسی تک‌مودم (2108): @1', 0],
  ['nuctun', '^lines: (.+)$', 'مودم‌های قانون‌ها: $1', 0],
  ['primary', '^primary modem: (.+)$', 'مودم اصلی: @1', 0],
  ['v2ray', '(\\w+)$', 'مودم ترجیحی V2ray: @1', 0],
  ['snapshot', '^snapshot (\\S+) ok$', 'snapshot روتر گرفته شد: $1', 0],
  ['snapshot', '^$', 'snapshot روتر', 0],
  ['snapshot', '^(.+)$', 'snapshot روتر: $1', 0],
  ['command', '^(.*)$', 'دستور اجرا شد: $1', 0],
  ['subscription', '', 'به‌روزرسانی اشتراک', 0],
  ['agent', '', 'سرویس روتر راه افتاد', 1],
  ['rule', '^(.+) -> (.+)$', 'قانون Shunt $1: $2', 0],
  ['node', '^node set to (.+)$', 'گره پیش‌فرض: $1', 0],
  ['profile', '^profile set to (.+)$', 'پروفایل Passwall2: $1', 0],
].map(([k, p, fa]) => [k, new RegExp(p), fa]);
const evLine = (s) => LN[s.toLowerCase()] || s;   // the router's label of a modem is its id, maybe in capitals
function rEvText(e) {
  const t = e.text || '';
  for (const [k, re, fa] of R_EV) {
    const m = k === e.kind && t.match(re);
    if (m) return fa.replace(/([$@])(\d)/g, (_, c, i) => c === '@' ? evLine(m[+i] || '') : m[+i] || '');
  }
  return e.kind + ': ' + t;
}
const PAIR_S = 600;   // a loss and its return within this time are one row
// down -> up of a modem, lost -> back of the tunnel, a modem switch -> the switch back; evs oldest first
function pairEvents(evs) {
  const open = {}, out = [];
  for (const e of evs) {
    const k = e.kind + (e.kind === 'modem' ? e.text.split(' ')[0] : ''), p = open[k];
    const end = e.kind === 'uplink' || (e.kind === 'modem' ? / up$/ : /back/).test(e.text);
    if (p && end && e.t - p.t <= PAIR_S) { p.end = e; delete open[k]; continue; }
    out.push(e);
    if (e.kind === 'uplink' || (!end && (e.kind === 'modem' || e.kind === 'tunnel'))) open[k] = e;
  }
  return out;
}
function pairText(e) {
  const s = e.end.t - e.t, back = e.kind === 'modem' ? 'وصل شد' : e.kind === 'tunnel' ? 'برگشت' : 'برگشت به ' + evLine(e.end.text.replace(/^active modem: /, ''));
  return rEvText(e) + ' · پس از ' + (s < 90 ? s + ' ثانیه ' : Math.round(s / 60) + ' دقیقه ') + back;
}
function evRow(e, short) {   // short: the day is in the heading above
  return h('div', {}, h('time', {}, short ? fmtEvT(e.t).slice(11) : fmtEvT(e.t)), e.src === 'router' ? h('span', { class: 'chip', title: e.kind }, 'روتر') : chip('تونل', 'acc'),
    e.ids && e.ids.length ? h('b', {}, e.ids.map((i) => tunName(tunById(i)) || i).join('، ')) : null,
    e.src === 'router' ? h('span', {}, e.end ? pairText(e) : rEvText(e)) : h('span', { dir: 'auto' }, e.text));   // no dir=auto: «kill switch جلوی …» starts with Latin
}
function evDays(evs) {   // newest first, a heading per day
  const day = (t) => Math.floor((t + 12600) / 86400), today = day(Date.now() / 1000); let d;
  return evs.flatMap((e) => day(e.t) === d ? [evRow(e, true)] : [h('h3', {}, histDay(d = day(e.t), today), h('span', { class: 'mut small' }, fmtEvT(e.t).slice(0, 10))), evRow(e, true)]);
}
function renderEvents(b) {
  if (!b.dataset.built) {
    b.dataset.built = '1';
    b.replaceChildren(
      h('div', { class: 'row', id: 'evbar' }),
      h('div', { id: 'evopen' }),
      h('div', { id: 'evhist' },
        h('div', { class: 'row' }, h('select', { id: 'fev', onchange: (e) => { S.flt.ev = e.target.value; saveFlt(); renderEvents(b); } }), h('span', { class: 'spacer' }), h('span', { class: 'mut', id: 'evcount' })),
        h('div', { class: 'bad', id: 'everr' }),
        h('div', { class: 'card ev', id: 'evlist' }),
        h('div', { class: 'mut small mt2' }, 'رویدادهای تونل را پایشگر ' + HOST + ' ثبت می‌کند (۵۰ تای آخر؛ با راه‌اندازی دوباره سرویس می‌مانند). رویدادهای روتر را عامل nucpanel روی OpenWrt ثبت می‌کند (مودم، uplink، kill switch، snapshot و …).')));
  }
  const iss = activeIssues(), visN = iss.filter((x) => !x.silUntil).length;
  const tab = S.evTab || (iss.length ? 'open' : 'hist');
  $('#evbar').replaceChildren(
    seg([['open', 'مشکلات باز' + (iss.length ? ' (' + iss.length + ')' : '')], ['hist', 'تاریخچه رویدادها']], tab, (v) => { S.evTab = v; renderEvents(b); }),
    h('span', { class: 'spacer' }),
    tab === 'open' && iss.length > visN ? h('span', { class: 'mut small' }, (iss.length - visN) + ' مورد بی‌صدا') : '');
  $('#evopen').classList.toggle('hide', tab !== 'open');
  $('#evhist').classList.toggle('hide', tab !== 'hist');
  if (tab === 'open') {
    $('#evopen').replaceChildren(
      iss.length ? h('div', { class: 'lead-list' }, iss.map((it) => h('div', { class: 'lead-row ' + it.cls + (it.silUntil ? ' sil' : '') },
        h('i', { class: 'dot' }), it.cc ? flagSvg(it.cc) : null,
        h('div', { class: 'grow' },
          h('b', {}, it.title, it.silUntil ? [' ', chip('بی‌صدا تا ' + fmtEvT(it.silUntil / 1000).slice(11, 16))] : null),
          it.sub ? h('small', {}, it.sub) : null),
        h('div', { class: 'lead-acts' },
          it.act ? btn(it.act, it.on, 'sm') : null,
          it.silUntil ? btn('لغو بی‌صدا', () => setSil(it.id, 0), 'sm ghost') : btn('بی‌صدا ۱ ساعت', () => setSil(it.id, 60), 'sm ghost')))))
        : h('div', { class: 'lead ok' }, h('span', { class: 'lead-ic' }, icon('ok')),
          h('div', { class: 'lead-body' }, h('b', {}, 'هیچ مشکل فعالی وجود ندارد'), h('small', {}, 'همه مودم‌ها، تونل‌ها و بررسی‌های سلامت سیستم در وضعیت عادی هستند.'))),
      h('div', { class: 'mut small mt2' }, 'بی‌صدا کردن فقط نمایش هشدار و بنر داشبورد را در همین مرورگر به مدت ۱ ساعت مخفی می‌کند و پایش سرور متوقف نمی‌شود.'));
    return;
  }
  const ids = [...new Set((S.events || []).flatMap((e) => (e.id || '').split(',')).filter(Boolean))].sort();
  fillSel('fev', ['tun', 'router', ...ids.map((i) => 't:' + i)], S.flt.ev, 'همه رویدادها',
    (o) => o === 'tun' ? 'همه تونل‌ها' : o === 'router' ? 'روتر' : 'تونل ' + (tunName(tunById(o.slice(2))) || o.slice(2)));
  const f = S.flt.ev || '';
  const rev = pairEvents((S.revents || []).map((e) => ({ t: e.t, src: 'router', kind: e.kind, text: e.text || '' })));
  const all = [...tunEvents(), ...rev].sort((x, y) => y.t - x.t)
    .filter((e) => !f || (f === 'router' ? e.src === 'router' : e.src === 'tun' && (f === 'tun' || e.ids.includes(f.slice(2)))));
  $('#evcount').textContent = all.reduce((n, e) => n + (e.end ? 2 : 1), 0) + ' رویداد';
  $('#everr').textContent = S.reventsErr || '';
  $('#evlist').replaceChildren(...(all.length ? evDays(all) : [h('div', { class: 'mut' }, f && f !== 'router' ? NO_TUN_EV : 'رویدادی نیست.')]));
}
function actBtn(t, ico) {   // ico: icon button (tunnels table)   // «فعال کن»: make this tunnel the router's default; not on the active one, off when it has no live node
  const cc = tunCC(t.id), r = S.router; if (!cc || !r || !(r.countries || []).includes(cc) || cc === r.tunnel) return null;
  const title = t.group ? 'فعال کن: تونل پیش‌فرض روتر شود' : 'هیچ گره زنده‌ای ندارد';
  return ico ? ibtn('power', title, () => setDefTun(cc), '', { disabled: !t.group }) : btn('فعال کن', () => setDefTun(cc), 'sm', { disabled: !t.group, title });
}
const openBox = new Set();   // opened «جزئیات» boxes; kept over the timed redraw
const tgl = (k) => { openBox.has(k) ? openBox.delete(k) : openBox.add(k); render(); };
const moreBtn = (k, shut = 'جزئیات', open = 'بستن جزئیات') => h('button', { type: 'button', class: 'btn sm ghost', 'aria-expanded': String(openBox.has(k)), onclick: () => tgl(k) }, openBox.has(k) ? open + ' ▴' : shut + ' ▾');
const rates = (d, u) => h('span', { class: 'rt' }, h('span', {}, '↓ ', num(fmtRate(d || 0))), h('span', {}, '↑ ', num(fmtRate(u || 0), 'mut')));   // one under the other, fixed width: the numbers never change the card's shape
// Monotone cubic (Fritsch-Carlson): smooth without overshooting real spikes or dips; null gaps break the curve cleanly
function monoPath(pts) {
  const n = pts.length, f = (v) => v.toFixed(1);
  if (n < 2) return '';
  if (n === 2) return 'M' + f(pts[0][0]) + ' ' + f(pts[0][1]) + 'L' + f(pts[1][0]) + ' ' + f(pts[1][1]);
  const dx = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0] || 1; m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]);
  let d = 'M' + f(pts[0][0]) + ' ' + f(pts[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const step = dx[i] / 3;
    d += 'C' + f(pts[i][0] + step) + ' ' + f(pts[i][1] + t[i] * step) + ' ' + f(pts[i + 1][0] - step) + ' ' + f(pts[i + 1][1] - t[i + 1] * step) + ' ' + f(pts[i + 1][0]) + ' ' + f(pts[i + 1][1]);
  }
  return d;
}
let spGid = 0;
function sparkSvg(vals, col) {
  const W = 200, H = 34, good = vals.filter((v) => v != null && isFinite(v));
  if (good.length < 2) return sv('svg', { class: 'spark-svg', viewBox: '0 0 ' + W + ' ' + H, 'aria-hidden': 'true' },
    sv('path', { class: 'sp-empty', d: 'M0 ' + (H - 4) + 'H' + W }));
  const max = Math.max(...good), min = Math.min(...good), pad = Math.max((max - min) * 0.45, max * 0.2, 20);
  const lo = Math.max(0, min - pad), hi = max + Math.max(20, (max - lo) * 0.16), n = vals.length;
  const x = (i) => (i / Math.max(1, n - 1)) * (W - 6) + 3, y = (v) => H - 4 - ((v - lo) / ((hi - lo) || 1)) * (H - 8);
  const runs = []; let run = [];
  vals.forEach((v, i) => { if (v == null || !isFinite(v)) { if (run.length) runs.push(run); run = []; } else run.push([x(i), y(v)]); });
  if (run.length) runs.push(run);
  const gid = 'spg' + (++spGid), kids = [
    sv('defs', {}, sv('linearGradient', { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 },
      sv('stop', { offset: '0%', 'stop-color': col, 'stop-opacity': '0.25' }),
      sv('stop', { offset: '100%', 'stop-color': col, 'stop-opacity': '0' })))
  ];
  for (const r of runs) {
    if (r.length === 1) { kids.push(sv('circle', { cx: r[0][0].toFixed(1), cy: r[0][1].toFixed(1), r: 2, fill: col })); continue; }
    const p = monoPath(r);
    kids.push(sv('path', { d: p + 'L' + r[r.length - 1][0].toFixed(1) + ' ' + H + 'L' + r[0][0].toFixed(1) + ' ' + H + 'Z', fill: 'url(#' + gid + ')' }),
      sv('path', { class: 'sp-line', d: p, stroke: col }));
  }
  const lv = vals[n - 1];
  if (lv != null && isFinite(lv)) kids.push(sv('circle', { cx: x(n - 1).toFixed(1), cy: y(lv).toFixed(1), r: 5, fill: col, opacity: '0.2' }),
    sv('circle', { cx: x(n - 1).toFixed(1), cy: y(lv).toFixed(1), r: 2.3, fill: col }));
  return sv('svg', { class: 'spark-svg', viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, kids);
}
function tunSpark24(t) {   // 24h latency sparkline + 24-segment uptime strip; click opens interactive histDialog
  const rows = S.stats && S.stats.t24 && S.stats.t24['t:' + t.id];
  if (!rows) return null;
  const endH = Math.floor(Date.now() / 3600000), byH = new Map(rows.map((r) => [Math.floor(r[0] / 3600), r]));
  const vals = [], bars = []; let totN = 0, totUp = 0, sumMs = 0, cntMs = 0;
  for (let i = 0; i < 24; i++) {
    const kh = endH - 23 + i, r = byH.get(kh);
    if (!r || !r[1]) {
      vals.push(null);
      bars.push(h('i', { title: fmtEvT(kh * 3600).slice(11, 16) + ' · بی‌داده' }));
    } else {
      const n = r[1], up = r[2], m = r[3], p = Math.floor(1000 * up / n) / 10;
      totN += n; totUp += up; if (up && m != null) { sumMs += m * up; cntMs += up; }
      vals.push(up && m != null ? m : null);
      const cls = p >= 99 ? 'ok' : p >= 90 ? 'warn' : 'bad';
      bars.push(h('i', { class: cls, title: fmtEvT(kh * 3600).slice(11, 16) + ' · ' + p + '%' + (up && m != null ? ' · ' + m + ' ms' : ' · قطع') }));
    }
  }
  const u24 = totN ? Math.floor(1000 * totUp / totN) / 10 : null, avg = cntMs ? Math.round(sumMs / cntMs) : null;
  const col = !t.group ? 'var(--bad)' : !['own', 'manual', 'both'].includes(t.group) || t.manual_dead ? 'var(--warn)' : (routerUse(t.id) || {}).def ? 'var(--acc)' : 'var(--ok)';
  return h('button', { type: 'button', class: 'tun-viz', title: 'نمودار و تاریخچه کامل پایداری و تأخیر', onclick: () => histDialog('t:' + t.id, tunName(t)) },
    h('div', { class: 'tun-viz-hd' }, h('span', {}, '۲۴ ساعت گذشته', avg != null ? [' · میانگین ', num(avg + ' ms')] : ''), h('b', {}, pctNum(u24))),
    sparkSvg(vals, col),
    h('div', { class: 'ustrip', 'aria-hidden': 'true' }, bars));
}
function tunnelCard(t) {
  const a = t.active, sp = tunSpeed(t.id), k = 't:' + t.id, open = openBox.has(k), use = useChips(t.id);
  const cls = !t.group ? ' down' : !['own', 'manual', 'both'].includes(t.group) ? ' fb' : (routerUse(t.id) || {}).def ? ' cur' : '';
  return h('div', { class: 'card tun' + cls },
    h('div', { class: 'hd' }, tunFlag(t), h('b', {}, tunName(t)), use || h('span', { class: 'cc' }, t.id), h('span', { class: 'spacer' }), groupChip(t)),
    h('div', { class: 'hd' }, h('div', { class: 'node' }, a ? nodeName(a.tag) : '—'), h('span', { class: 'spacer' }), h('b', {}, ms(a ? a.delay_ms : null))),
    h('div', { class: 'hd small' }, sp ? rates(sp.down, sp.up) : h('span', { class: 'rt mut' }, 'بی ترافیک'), h('span', { class: 'spacer' }), stabCell(k, tunName(t))),
    tunSpark24(t),
    t.manual_dead ? chip('گره دستی (' + nodeName(t.manual) + ') الان در دسترس نیست', 'bad') : null,
    open ? h('div', { class: 'kv more' },
      'مسیر', h('span', {}, a ? (LN[a.line] || a.line) + ' · ' + nodeSrc(a.tag) : '—'),
      'خروج', h('span', {}, a && a.country ? ccAll(a) + ' ' : '', a && a.exit_ip ? num(a.exit_ip, 'mut') : ''),
      'گره زنده', h('span', {}, linesOf(t.alive).map((l) => [LN[l] + ' ', num(t.alive[l] || 0, t.alive[l] ? 'ok' : 'bad'), '   '])),
      'مودم', h('span', { class: 'mut' }, lineSetting(t)),
      'اتصال باز', h('span', { class: 'conns' }, num(t.conns || 0, t.conns ? '' : 'mut'),
        t.conns ? ibtn('stop', 'بستن همه اتصال‌های باز این تونل', () => killConns(t)) : null),
      cardTest(t),
      'پورت', num(t.port, 'mut')) : null,
    h('div', { class: 'acts' },
      btn('انتخاب گره', () => pickNode(t), 'sm'), actBtn(t),
      open && t.manual && t.line !== 'both' ? btn('خودکار', () => setManual(t, null), 'sm') : null,
      open ? btn('آزمون', () => testCard(t), 'sm', { disabled: S.testing }) : null,
      open ? btn('ویرایش', () => editTunnel(t), 'sm') : null,
      h('span', { class: 'spacer' }), moreBtn(k)));
}

// the two direct socks ports of the router (nuctun-gen.uc both-in / one-in): not tunnels (no node, no exit abroad), so they have
// their own section with one line each
function directSec() {
  const r = S.router; if (!r || !(r.proxies || []).length) return null;
  const up = (l) => { const m = (r.modems || []).find((x) => IFL[x.id] === l); return !m || m.state === 'up'; };
  return h('div', { class: 'sec' }, h('h2', {}, 'پورت‌های مستقیم روتر', h('span', { class: 'mut small' }, 'بی تونل و بی گره · سایت خارجی با IP ایران دیده می‌شود')),
    h('div', { class: 'card dports' }, r.proxies.map((p) => {
      const one = p.port === 2108, ok = p.line === 'both' ? LINES.some(up) : up(p.line);
      return h('div', { class: 'dport' + (ok ? '' : ' down') }, h('span', { class: 'dic' }, icon('modem')),
        h('div', { class: 'what' }, h('b', {}, one ? 'مستقیم تک‌مودم' : 'مستقیم تجمیعی'),
          h('div', { class: 'mut small' }, one ? 'برای برنامه‌ای که باید فقط از یک مودم برود؛ با قطع آن مودم این پورت هم قطع می‌شود.' : 'برای دانلود چنداتصالی (مثل IDM)؛ هر اتصال روی یکی از مودم‌ها می‌رود.')),
        h('div', { class: 'addr' }, num(((S.status || {}).router || '') + ':' + p.port), h('span', { class: 'mut small' }, 'SOCKS5 بی رمز')),
        h('div', { class: 'spd small' }, rates(p.down, p.up), h('span', { class: 'mut' }, (p.conns || 0) + ' اتصال')),
        one ? seg(routerLines(), p.line, async (l) => { if (!await rAct('set_proxy_line?line=' + l, {}, 'مودم پورت ' + p.port + ': ' + LN[l])) render(); })
          : h('span', { class: 'mut small' }, LINES.map((l) => LN[l] + (up(l) ? ' وصل' : ' قطع')).join(' · ')));
    })));
}

// close the open TCP connections of a tunnel (POST /tunnel/kill): they connect again through the router's current
// rules and the tunnel's current node, so connections left on it after a switch move over
async function killConns(t, confirm = true) {
  if (confirm && !await ask('همه اتصال‌های باز تونل ' + tunName(t) + ' (' + (t.conns || 0) + ') بسته شوند؟\nبرنامه‌ها خودشان دوباره وصل می‌شوند و این بار از قانون‌ها و گره فعلی می‌روند؛ دانلود یا تماسی که در جریان است یک بار قطع می‌شود.', 'بستن اتصال‌ها')) return;
  const j = await act('/tunnel/kill', { id: t.id });
  if (j) { toast(j.closed + ' اتصال تونل ' + tunName(t) + ' بسته شد'); refreshTunnels(); }
}

// ---------- manual node choice (live, no restart) ----------
async function setManual(t, tag, needBuild) {
  if (needBuild && !await ask('این گره عضو تونل نیست و به آن اضافه می‌شود. ' + BUILD_WARN)) return;
  if (needBuild) toast('در حال ساخت پیکربندی…');
  if (await act('/tunnel/manual', { id: t.id, tag }, tag ? 'گره دستی: ' + nodeName(tag) : 'خودکار شد')) setTimeout(refreshTunnels, 1500);
}
function pickNode(t) {
  let all = false, chosen = t.manual;
  dialog('انتخاب گره برای «' + tunName(t) + '»', (f, close) => {
    const list = h('div', { class: 'pick' });
    const draw = () => {
      const own = new Set(t.own);
      const ns = (S.nodes ? S.nodes.nodes : []).filter((n) => all ? n.country || n.applied : own.has(n.tag))
        .sort((x, y) => (own.has(y.tag) - own.has(x.tag)) || (anyDelay(x) - anyDelay(y)));
      list.replaceChildren(...(ns.length ? ns.map((n) => h('label', {},
        h('input', { type: 'radio', name: 'pk', checked: chosen === n.tag, onchange: () => { chosen = n.tag; } }),
        h('span', { class: 'cc' }, n.country || '?'), h('span', { class: 'nm' }, n.name), h('span', { class: 'mut' }, n.source),
        linesOf(n.alive).map((l) => h('span', {}, LN[l] + ' ', aliveChip(n, l))),
        own.has(n.tag) ? null : chip('غیرعضو', 'warn'))) : [h('div', { class: 'empty' }, 'گره‌ای نیست')]));
    };
    draw();
    f.append(h('div', { class: 'mut' }, 'گره دستی اولویت اول است. اگر از کار بیفتد، اول همان گره روی مودم دیگر و بعد بقیه گره‌ها و پشتیبان‌ها به کار می‌روند و با زنده شدنش برمی‌گردد.'),
      h('div', { class: 'row' }, h('label', { class: 'chk' }, h('input', { type: 'checkbox', onchange: (e) => { all = e.target.checked; draw(); } }), 'همه گره‌ها (نه فقط عضوهای تونل)')),
      list,
      h('div', { class: 'dlg-foot' },
        btn('انتخاب', () => { if (!chosen) return toast('گره‌ای انتخاب نشده', true); close(); setManual(t, chosen, !t.own.includes(chosen)); }, 'pri'),
        t.manual && t.line !== 'both' ? btn('برگشت به خودکار', () => { close(); setManual(t, null); }) : null,
        btn('انصراف', close, 'ghost')));
  });
}

// ---------- stability history (v2ray-api /stats and /history) ----------
const SDAYS = [[1, '۲۴ ساعت'], [7, '۷ روز'], [30, '۳۰ روز']];
const anyDelay = (n) => linesOf(n.delay).map((l) => n.delay[l]).find((d) => d) || 1e6;
const upPct = (s) => s && s.n ? Math.floor(1000 * s.up / s.n) / 10 : null;
const pctNum = (p) => p == null ? h('span', { class: 'mut' }, '—') : num(p + '%', p >= 99 ? 'ok' : p >= 90 ? 'warn' : 'bad');
const statOf = (key, line) => S.stats && (S.stats.stats[key] || {})[line];
function stabCell(key, title) {   // uptime of one node or tunnel in the chosen days, on the modems it was watched on; click: its history
  const st = S.stats && S.stats.stats[key], ls = linesOf(st).filter((l) => st && st[l]);
  return h('button', { type: 'button', class: 'btn sm ghost', title: 'تاریخچه پایداری (' + SDAYS.find((d) => d[0] === S.sdays)[1] + ')', onclick: () => histDialog(key, title) },
    ls.length ? ls.map((l, i) => [i ? h('i', { class: 'sep' }, ' · ') : null, h('span', {}, h('span', { class: 'mut' }, LN[l] + ' '), pctNum(upPct(st[l])))]) : pctNum(null));
}
const HRANGES = [['24h', '۲۴ ساعت', 3600, 24], ['48h', '۴۸ ساعت', 3600, 48], ['7d', '۷ روز', 10800, 56], ['30d', '۳۰ روز', 86400, 30]];
const niceY = (v) => { if (!(v > 0)) return 100; const e = Math.pow(10, Math.floor(Math.log10(v))), m = v / e; return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((x) => m <= x + 1e-9) || 10) * e; };
const DTF_DAY = new Intl.DateTimeFormat(FA, { month: 'short', day: 'numeric' });
function fmtDurFa(sec) {
  if (!sec || sec <= 0) return 'بدون قطعی';
  const h0 = Math.floor(sec / 3600), d0 = Math.floor(h0 / 24);
  return d0 ? d0 + ' روز' + (h0 % 24 ? ' و ' + (h0 % 24) + ' ساعت' : '') : h0 ? h0 + ' ساعت' : Math.max(1, Math.round(sec / 60)) + ' دقیقه';
}
function bucketHist(rows, [, , step, count]) {   // evenly spaced buckets; worst hourly state wins so outages are never averaged away
  const end = Math.floor(Date.now() / 1000 / step), map = new Map();
  for (const r of rows) {
    const k = Math.floor(r.t / step), b = map.get(k) || { n: 0, up: 0, sumMs: 0, cntMs: 0, worst: 100, lastOk: 0, max: 0, lost: [] };
    b.n += r.n; b.up += r.up;
    const w = r.up || (r.n ? 0 : 1);   // n = 0 with a ping (line history): the state is not known, the latency is
    if (w && r.ms != null) { b.sumMs += r.ms * w; b.cntMs += w; }
    if (r.max) b.max = Math.max(b.max, r.max);
    if (r.lost != null) b.lost.push(r.lost);
    if (r.up) b.lastOk = Math.max(b.lastOk, r.t);
    const hp = r.n ? Math.floor(1000 * r.up / r.n) / 10 : 100;
    if (hp < b.worst) b.worst = hp;
    map.set(k, b);
  }
  const buckets = [];
  for (let i = 0; i < count; i++) {
    const k = end - count + 1 + i, t = k * step, b = map.get(k);
    const msAvg = b && b.cntMs ? Math.round(b.sumMs / b.cntMs) : null;
    if (!b || !b.n) buckets.push({ t, step, n: 0, up: 0, pct: null, ms: msAvg, st: 'none', lastOk: 0 });
    else {
      const pct = Math.floor(1000 * b.up / b.n) / 10;
      const st = b.up === 0 || b.worst < 50 ? 'bad' : b.worst < 99 ? 'warn' : 'ok';
      buckets.push({ t, step, n: b.n, up: b.up, pct, ms: msAvg, st, lastOk: b.lastOk, max: b.max, lost: b.lost.length ? Math.round(b.lost.reduce((x, v) => x + v) / b.lost.length) : null });
    }
  }
  return { step, count, buckets };
}
let hcGid = 0;
function buildHistChart(rows, range, line) {   // line: a row of the line history, n and up are seconds; its numbers stand outside the chart
  const { step, buckets } = bucketHist(rows, range), n = buckets.length;
  const narrow = innerWidth <= 600, W = narrow ? 320 : 680, L = 44, R = 12, TOP = 12, PH = 158, SG = 10, SH = 10, XH = 24, H = TOP + PH + SG + SH + XH;
  const pw = W - L - R, x0 = (i) => L + (i / n) * pw, xc = (i) => L + ((i + 0.5) / n) * pw, bw = pw / n;
  const msVals = buckets.map((b) => b.ms).filter((v) => v != null);
  const topY = niceY((msVals.length ? Math.max(...msVals) : 200) * 1.12), y = (v) => TOP + PH - (v / topY) * PH;
  const gid = 'hcg' + (++hcGid);
  // Find first & last observed bucket so internal gaps (no data) are shaded honestly
  let firstObs = -1, lastObs = -1;
  buckets.forEach((b, i) => { if (b.n) { if (firstObs < 0) firstObs = i; lastObs = i; } });
  const grid = [], bands = [], strips = [], xticks = [];
  for (let j = 0; j <= 4; j++) {
    const v = topY * j / 4, yy = y(v).toFixed(1);
    grid.push(sv('line', { x1: L, x2: W - R, y1: yy, y2: yy }), sv('text', { x: L - 6, y: (y(v) + 3.5).toFixed(1) }, String(Math.round(v))));
  }
  buckets.forEach((b, i) => {
    if (b.st === 'none' && b.ms == null && i > firstObs && i < lastObs) bands.push(sv('rect', { class: 'hc-gap', x: x0(i).toFixed(1), y: TOP, width: Math.max(1.5, bw).toFixed(1), height: PH }));
    else if (b.st === 'bad') bands.push(sv('rect', { class: 'hc-down', x: x0(i).toFixed(1), y: TOP, width: Math.max(2, bw).toFixed(1), height: PH }));
    strips.push(sv('rect', { class: 'hc-st-' + b.st, x: (x0(i) + 0.6).toFixed(1), y: TOP + PH + SG, width: Math.max(1.5, bw - 1.2).toFixed(1), height: SH, rx: 1.5 }));
  });
  const dayOf = (i) => DTF_DAY.format(new Date(buckets[i].t * 1000)), byDay = step * n > 2 * 86400;   // more than two days: a label where a day starts
  const starts = buckets.map((b, i) => i).filter((i) => !byDay || (i && dayOf(i) !== dayOf(i - 1))), tickStep = Math.max(1, Math.ceil(starts.length / (narrow ? 5 : 7)));
  for (let j = 0; j < starts.length; j += tickStep) {
    const i = starts[j], x = xc(i);
    xticks.push(sv('text', { x: Math.min(x, W - 18).toFixed(1), y: H - 5 }, byDay ? dayOf(i) : fmtEvT(buckets[i].t).slice(11, 16)));
  }
  const runs = []; let run = [];
  buckets.forEach((b, i) => { if (b.ms == null) { if (run.length) runs.push(run); run = []; } else run.push([xc(i), y(b.ms)]); });
  if (run.length) runs.push(run);
  const plotKids = [];
  for (const r of runs) {
    if (r.length === 1) { plotKids.push(sv('circle', { cx: r[0][0].toFixed(1), cy: r[0][1].toFixed(1), r: 3, fill: 'var(--acc)' })); continue; }
    const p = monoPath(r);
    plotKids.push(sv('path', { d: p + 'L' + r[r.length - 1][0].toFixed(1) + ' ' + (TOP + PH) + 'L' + r[0][0].toFixed(1) + ' ' + (TOP + PH) + 'Z', fill: 'url(#' + gid + ')' }),
      sv('path', { class: 'hc-line', d: p }));
  }
  const lastB = buckets[n - 1];
  if (lastB && lastB.ms != null) plotKids.push(sv('circle', { class: 'hc-halo', cx: xc(n - 1).toFixed(1), cy: y(lastB.ms).toFixed(1), r: 7 }),
    sv('circle', { class: 'hc-dot', cx: xc(n - 1).toFixed(1), cy: y(lastB.ms).toFixed(1), r: 3.4 }));
  const cross = sv('line', { class: 'hc-cross', x1: 0, x2: 0, y1: TOP, y2: TOP + PH + SG + SH, visibility: 'hidden' });
  const cDot = sv('circle', { class: 'hc-dot', cx: 0, cy: 0, r: 4.2, visibility: 'hidden' });
  const svg = sv('svg', { class: 'hc-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'نمودار تأخیر و پایداری' },
    sv('defs', {}, sv('linearGradient', { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 },
      sv('stop', { offset: '0%', 'stop-color': 'var(--acc)', 'stop-opacity': '0.26' }),
      sv('stop', { offset: '100%', 'stop-color': 'var(--acc)', 'stop-opacity': '0.01' }))),
    sv('g', { class: 'hc-grid' }, grid), bands, plotKids, strips, sv('g', { class: 'hc-xt' }, xticks),
    !msVals.length && firstObs < 0 ? sv('text', { class: 'hc-empty', x: (L + W - R) / 2, y: TOP + PH / 2 }, 'در این بازه نمونه‌ای ثبت نشده است') : null,
    cross, cDot);
  const tip = h('div', { class: 'hc-tip hide', role: 'status' });
  const wrap = h('div', { class: 'hc-wrap', tabindex: '0', 'aria-label': 'نمودار تاریخچه؛ برای بررسی با موس حرکت دهید یا کلیدهای چپ و راست بزنید' }, svg, tip);
  let cur = -1;
  const showIdx = (i) => {
    if (i < 0 || i >= n) { cur = -1; cross.setAttribute('visibility', 'hidden'); cDot.setAttribute('visibility', 'hidden'); tip.classList.add('hide'); return; }
    cur = i; const b = buckets[i], cx = xc(i);
    cross.setAttribute('x1', cx.toFixed(1)); cross.setAttribute('x2', cx.toFixed(1)); cross.setAttribute('visibility', 'visible');
    if (b.ms != null) { cDot.setAttribute('cx', cx.toFixed(1)); cDot.setAttribute('cy', y(b.ms).toFixed(1)); cDot.setAttribute('visibility', 'visible'); }
    else cDot.setAttribute('visibility', 'hidden');
    const when = step >= 86400 ? fmtEvT(b.t).slice(0, 10) : fmtEvT(b.t).slice(5, 16) + (step > 3600 ? ' – ' + fmtEvT(b.t + step).slice(11, 16) : '');
    const stRows = !b.n ? [h('div', { class: 'mut' }, 'بی‌داده (نمونه‌ای ثبت نشده)'), b.ms != null ? h('div', {}, 'تأخیر: ', ms(b.ms)) : '']
      : line ? [h('div', {}, 'کار کرده: ', pctNum(b.pct), b.up < b.n ? h('span', { class: 'mut' }, ' · قطع ' + durS(b.n - b.up)) : ''),
        b.ms != null ? h('div', {}, 'تأخیر: ', ms(b.ms), b.max ? h('span', { class: 'mut' }, ' · بیشترین ' + b.max) : '') : '',
        b.lost ? h('div', {}, 'پینگ گم‌شده: ', num(b.lost + '%')) : '']
      : [h('div', {}, 'دسترس‌پذیری: ', pctNum(b.pct), ' ', h('span', { class: 'mut' }, '(' + b.up + '/' + b.n + ')')),
         h('div', {}, 'تأخیر: ', b.ms != null ? ms(b.ms) : h('span', { class: 'bad' }, 'قطع'))];
    tip.replaceChildren(h('b', {}, num(when)), ...stRows);
    tip.classList.remove('hide');
    const pctX = cx / W;
    tip.style.left = pctX > 0.55 ? '10px' : 'auto';
    tip.style.right = pctX > 0.55 ? 'auto' : '10px';
  };
  const atClientX = (clientX) => {
    const r = svg.getBoundingClientRect(); if (!r.width) return -1;
    const vx = (clientX - r.left) / r.width * W;
    return Math.max(0, Math.min(n - 1, Math.floor((vx - L) / bw)));
  };
  svg.addEventListener('pointermove', (e) => showIdx(atClientX(e.clientX)));
  svg.addEventListener('pointerdown', (e) => showIdx(atClientX(e.clientX)));
  wrap.addEventListener('pointerleave', () => showIdx(-1));
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); showIdx(cur < 0 ? n - 1 : Math.min(n - 1, cur + 1)); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); showIdx(cur < 0 ? n - 1 : Math.max(0, cur - 1)); }
    else if (e.key === 'Escape') showIdx(-1);
  });
  const hint = h('div', { class: 'hc-hint' }, h('span', {}, 'برای دیدن عدد دقیق هر بازه، روی نمودار حرکت کنید (یا کلید ← / →).'), h('span', {}, 'باند خاکستری: بی‌داده · باند قرمز: قطعی'));
  if (line) return h('div', {}, wrap, hint);
  // Compute range KPIs from buckets
  let totN = 0, totUp = 0, sumMs = 0, cntMs = 0, lastOk = 0, maxDown = 0, curDown = 0;
  for (const b of buckets) {
    totN += b.n; totUp += b.up; if (b.ms != null && b.up) { sumMs += b.ms * b.up; cntMs += b.up; }
    if (b.lastOk > lastOk) lastOk = b.lastOk;
    if (b.st === 'bad') { curDown += step; if (curDown > maxDown) maxDown = curDown; } else curDown = 0;
  }
  const sortedMs = [...msVals].sort((a, b) => a - b), p95 = sortedMs.length ? sortedMs[Math.min(sortedMs.length - 1, Math.floor(sortedMs.length * 0.95))] : null;
  const kpis = h('div', { class: 'hc-kpis' },
    h('div', { class: 'hc-kpi' }, h('span', {}, 'دسترس‌پذیری'), h('b', {}, pctNum(totN ? Math.floor(1000 * totUp / totN) / 10 : null)), h('small', {}, totN ? totN + ' نمونه ثبت‌شده' : 'بدون نمونه')),
    h('div', { class: 'hc-kpi' }, h('span', {}, 'میانگین تأخیر'), h('b', {}, cntMs ? ms(Math.round(sumMs / cntMs)) : h('span', { class: 'mut' }, '—')), h('small', {}, p95 != null ? num('P95: ' + p95 + ' ms') : '—')),
    h('div', { class: 'hc-kpi' }, h('span', {}, 'آخرین موفقیت'), h('b', {}, lastOk ? agoT(Math.floor(Date.now() / 1000), lastOk) : '—'), h('small', {}, lastOk ? num(fmtEvT(lastOk).slice(5, 16)) : 'در این بازه')),
    h('div', { class: 'hc-kpi' }, h('span', {}, 'طولانی‌ترین قطعی'), h('b', { class: maxDown ? 'bad' : 'ok' }, fmtDurFa(maxDown)), h('small', {}, maxDown ? 'قطعی پیوسته در بازه' : 'قطعی پیوسته ثبت نشد')));
  return h('div', {}, wrap, hint, kpis);
}
function histDialog(key, title) {
  let lines = key.startsWith('t:') ? [['', 'کل تونل (همه مودم‌ها و پشتیبان)'], ...lineOpts()] : lineOpts();
  let rk = '48h', ln = lines[0][0], data = null;
  dialog('پایداری «' + title + '»', (f, close) => {
    const out = h('div', {}, h('div', { class: 'mut' }, 'در حال خواندن…'));
    f.append(out, h('div', { class: 'dlg-foot' }, btn('بستن', close, 'ghost')));
    const drawH = () => {
      if (!data) return;
      const now = Date.now() / 1000, rows = data.hours.filter((r) => r.line === ln);
      const tests = data.tests.filter((r) => !ln || r.line === ln);
      const bar = h('div', { class: 'hc-bar' },
        seg(lines, ln, (v) => { ln = v; drawH(); }),
        seg(HRANGES.map(([v, t]) => [v, t]), rk, (v) => { rk = v; drawH(); }));
      const sumRow = h('div', { class: 'row m0 mt2 small' }, h('span', { class: 'mut' }, 'آزمون دستی موفق:'), SDAYS.map(([d, name]) => {
        const part = tests.filter((r) => r.t > now - d * 86400), ok = part.filter((r) => r.ok).length;
        return h('span', {}, h('span', { class: 'mut' }, name + ': '), part.length ? num(ok + '/' + part.length, ok === part.length ? 'ok' : ok ? 'warn' : 'bad') : h('span', { class: 'mut' }, '—'));
      }));
      out.replaceChildren(bar, buildHistChart(rows, HRANGES.find((x) => x[0] === rk)), sumRow,
        h('h2', { class: 'mt3' }, 'آزمون‌های دستی'),
        h('div', { class: 'ev' }, tests.length
          ? tests.slice(0, 40).map((r) => h('div', {}, h('time', {}, fmtEvT(r.t)), r.line ? h('span', { class: 'mut' }, LN[r.line]) : null, resultLine(r)))
          : h('div', { class: 'mut' }, 'آزمونی ثبت نشده')),
        h('div', { class: 'mut small mt2' }, 'پایداری از پایش زنده xray است (هر دقیقه یک نمونه، ۳۰ روز نگه‌داری). شکاف‌های بدون نمونه خالی نمایش داده می‌شوند و هیچ‌وقت صفر حساب نمی‌شوند.'));
    };
    api('/history?key=' + encodeURIComponent(key)).then((j) => {
      const has = (l) => j.hours.some((r) => r.line === l);
      if (has(LAN)) lines = [...lines, [LAN, LN[LAN]]];
      if (!has(ln)) ln = (lines.find(([l]) => has(l)) || lines[0])[0];   // a node of one modem opens with that modem
      data = j; drawH(); })
      .catch((e) => out.replaceChildren(h('div', { class: 'bad' }, e.message)));
  }, 'wide-dlg');
}
async function testCard(t) {   // dashboard card: a fresh connection to the active node over both modems; the result stays on the card
  const a = t.active;
  if (!a || a.line === 'chain') return testTunnel(t);   // closed or chained: only the tunnel's own port can be tested
  if (S.testing) return toast('آزمون دیگری در جریان است', true);
  S.testTun = t.id;
  const done = testTags([a.tag], 'conn', t.id);
  rerender(['dash']);
  await done;
  S.testTun = null;
  await refreshStats();
}
function cardTest(t) {   // one kv row of the card: the last stored test of the active node on both modems
  const a = t.active, last = a && S.stats && S.stats.last[a.tag];
  if (S.testTun === t.id) return ['آزمون', h('span', { class: 'mut' }, 'روی ' + LN.both + '…')];
  if (!last) return null;
  const at = fmtEvT(Math.max(...Object.values(last).map((r) => r.t)));
  return ['آزمون', h('span', { title: 'زمان آزمون ' + at },   // the time shows on hover only
    linesOf(last).map((l, i) => [i ? ' · ' : '', h('span', { class: 'mut' }, LN[l] + ' '), last[l] ? resultShort(last[l]) : h('span', { class: 'mut' }, '—')]))];
}

// ---------- tests and links ----------
const ERR_TXT = { timeout: 'Timeout', tls: 'خطای TLS', conn: 'بدون اتصال', reset: 'قطع ارتباط', reply: 'پاسخ نامعتبر', fail: 'ناموفق' };
const errLabel = (r) => (r && r.err && ERR_TXT[r.err]) || 'ناموفق';
function resultShort(r) {
  return r.ok ? h('span', {}, h('span', { class: 'cc' }, r.loc), ' ', ms(r.ms)) : chip(errLabel(r), 'bad');
}
function resultLine(r) {
  if (!r || !r.ok) return h('span', { class: 'bad' }, errLabel(r));
  return h('span', {}, h('span', { class: 'cc' }, r.loc), ' ', num(r.ip, 'mut'), '  تأخیر ', ms(r.ms),
    r.mbps != null ? ['  سرعت ', num(r.mbps + ' Mbit/s', r.mbps >= 10 ? 'ok' : r.mbps >= 3 ? 'warn' : 'bad')] : r.mbps === null ? '  سرعت ناموفق' : '');
}
function testTunnel(t) {
  dialog('آزمون تونل «' + tunName(t) + '»', (f, close) => {
    const out = h('div', { class: 'ev' }, h('div', { class: 'mut' }, 'یک درخواست واقعی از راه پورت همین تونل، همان مسیری که روتر می‌رود.'));
    const run = async (speed) => {   // the «در حال آزمون» line turns into the result, so the end of the test is visible
      const line = h('div', { class: 'mut' }, speed ? 'آزمون سرعت (تا ۱۲ ثانیه، تا ۲۵ مگابایت از حجم اشتراک)…' : 'در حال آزمون…');
      out.append(line);
      let res;
      try { const j = await api('/tunnel/test', { id: t.id, speed }); res = [j.result.node ? h('b', { class: 'ltr' }, nodeName(j.result.node)) : null, resultLine(j.result)]; }
      catch (e) { res = [h('span', { class: 'bad' }, e.message)]; }
      line.replaceWith(h('div', {}, h('time', {}, fmtEvT(Date.now() / 1000)), res));
    };
    f.append(out, h('div', { class: 'dlg-foot' }, btn('آزمون اتصال', () => run(false), 'pri'), btn('آزمون سرعت', () => run(true)), btn('بستن', close, 'ghost')));
    run(false);
  });
}
function qrBox(text) {   // QR of a node link (qrcode.js = qrcode-generator, MIT, see NOTICE.md), one SVG path, black on white for any theme
  try {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];   // names in the link fragment are Persian or emoji
    const q = qrcode(0, 'L'); q.addData(text, 'Byte'); q.make();
    const n = q.getModuleCount(); let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    return h('div', { class: 'qr' }, sv('svg', { viewBox: `0 0 ${n + 8} ${n + 8}`, 'shape-rendering': 'crispEdges', role: 'img', 'aria-label': 'QR' },
      sv('rect', { width: n + 8, height: n + 8, fill: '#fff' }), sv('path', { d, fill: '#000' })));
  } catch (e) { return h('div', { class: 'mut' }, 'QR ساخته نشد (لینک خیلی بلند است یا qrcode.js بار نشده).'); }
}
async function showLink(n) {
  let j; try { j = await api('/node/link?tag=' + encodeURIComponent(n.tag)); } catch (e) { return toast(e.message, true); }
  dialog('لینک گره ' + n.name, (f, close) => {
    const ta = h('textarea', { readonly: true, style: 'min-height:110px' }); ta.value = j.link;
    const copy = async () => {
      try { await navigator.clipboard.writeText(j.link); toast('کپی شد'); }
      catch (e) { ta.focus(); ta.select(); try { document.execCommand('copy'); toast('کپی شد'); } catch (e2) { toast('خودتان کپی کنید (Ctrl+C)', true); } }
    };
    f.append(h('div', { class: 'mut' }, 'این لینک رمز اتصال گره را دارد؛ فقط با خودتان یا برنامه خودتان (مثل v2rayN) به کار ببرید.'), qrBox(j.link), ta,
      h('div', { class: 'dlg-foot' }, btn('کپی', copy, 'pri'), btn('بستن', close, 'ghost')));
    setTimeout(() => { ta.focus(); ta.select(); }, 50);
  });
}

// ---------- tunnel editor ----------
function memberCount(m) {
  const ns = S.nodes ? S.nodes.nodes : [];
  return ns.filter((n) => !m.exclude.includes(n.tag) && (m.nodes.includes(n.tag) ||
    (n.country && m.countries.includes(n.country) && (!m.sources.length || m.sources.includes(n.source))))).length;
}
function seg(opts, cur, on) {
  const w = h('div', { class: 'seg' });
  const draw = (v) => w.replaceChildren(...opts.map(([k, t]) => h('button', { type: 'button', class: v === k ? 'on' : '', 'aria-pressed': String(v === k), onclick: () => { draw(k); on(k); } }, t)));
  draw(cur);
  return w;
}
function editTunnel(t) {
  const isNew = !t;
  const ns = S.nodes ? S.nodes.nodes : [];
  const m0 = t ? t.members : {};
  const st = { id: t ? t.id : '', name: t ? t.name : '', line: t ? t.line : 'auto', strict: t ? t.strict_line : false,
    m: { countries: [...(m0.countries || [])], sources: [...(m0.sources || [])], nodes: [...(m0.nodes || [])], exclude: [...(m0.exclude || [])] },
    backup: t ? [...t.backup] : [], chain: t && t.chain ? { ...t.chain } : null, wo: t ? t.web_only || null : null };
  const ccs = [...new Set(ns.map((n) => n.country).filter(Boolean))].sort();
  const srcs = [...new Set(ns.map((n) => n.source))].sort();
  dialog(isNew ? 'تونل تازه' : 'ویرایش تونل «' + tunName(t) + '»', (f, close) => {
    const cnt = h('span', { class: 'chip acc' });
    const upd = () => { cnt.textContent = memberCount(st.m) + ' گره عضو'; };
    const toggleList = (arr, v, on) => { const i = arr.indexOf(v); if (on && i < 0) arr.push(v); if (!on && i >= 0) arr.splice(i, 1); upd(); };
    const chkRow = (items, arr, fmt) => h('div', { class: 'row' }, items.map((v) =>
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: arr.includes(v), onchange: (e) => toggleList(arr, v, e.target.checked) }), fmt ? fmt(v) : v)));
    // single nodes: member / excluded
    const q = h('input', { type: 'search', placeholder: 'جست‌وجوی گره', class: 'ltr' });
    const pl = h('div', { class: 'pick' });
    const drawNodes = () => {
      const s = q.value.toLowerCase();
      pl.replaceChildren(...ns.filter((n) => !s || (n.name + ' ' + n.source).toLowerCase().includes(s)).map((n) => {
        const v = st.m.nodes.includes(n.tag) ? 'in' : st.m.exclude.includes(n.tag) ? 'out' : '';
        const sel = h('select', { onchange: (e) => { toggleList(st.m.nodes, n.tag, e.target.value === 'in'); toggleList(st.m.exclude, n.tag, e.target.value === 'out'); } },
          [['', 'با فیلتر'], ['in', 'عضو'], ['out', 'کنار']].map(([k, tx]) => h('option', { value: k, selected: v === k }, tx)));
        return h('label', {}, h('span', { class: 'cc' }, n.country || '?'), h('span', { class: 'nm' }, n.name), h('span', { class: 'mut' }, n.source), sel);
      }));
    };
    q.addEventListener('input', drawNodes);
    drawNodes();
    // backups (ordered)
    const bl = h('div', { class: 'olist' });
    const others = () => (S.tunnels || []).filter((x) => x.id !== st.id && !st.backup.includes(x.id));
    const addSel = h('select');
    const drawBk = () => {
      bl.replaceChildren(...st.backup.map((id, i) => h('div', { class: 'it' }, num(i + 1, 'mut'), h('b', {}, tunName(tunById(id)) || id),
        btn('▲', () => { if (i) { st.backup.splice(i - 1, 0, st.backup.splice(i, 1)[0]); drawBk(); } }, 'sm ghost', { disabled: !i }),
        btn('▼', () => { if (i < st.backup.length - 1) { st.backup.splice(i + 1, 0, st.backup.splice(i, 1)[0]); drawBk(); } }, 'sm ghost', { disabled: i === st.backup.length - 1 }),
        btn('حذف', () => { st.backup.splice(i, 1); drawBk(); }, 'sm danger'))));
      if (!st.backup.length) bl.append(h('div', { class: 'mut' }, 'پشتیبانی تعریف نشده: اگر هیچ عضوی زنده نباشد، ترافیک این تونل بسته می‌شود.'));
      addSel.replaceChildren(h('option', { value: '' }, 'افزودن پشتیبان…'), ...others().map((x) => h('option', { value: x.id }, tunName(x))));
      addSel.disabled = st.backup.length >= 3;
    };
    addSel.addEventListener('change', () => { if (addSel.value) { st.backup.push(addSel.value); drawBk(); } });
    drawBk();
    // chain
    const front = h('select', {}, ns.filter((n) => n.country || n.applied).map((n) => h('option', { value: n.tag, selected: st.chain && st.chain.front === n.tag }, (n.country || '?') + ' · ' + n.name + ' · ' + n.source)));
    let chainLine = st.chain ? st.chain.line : LINES[0];
    const chainBox = h('div', { class: st.chain ? '' : 'hide' }, h('div', { class: 'row' }, h('span', { class: 'mut' }, 'گره جلویی'), front),
      h('div', { class: 'row' }, h('span', { class: 'mut' }, 'مودم گره جلویی'), seg(lineOpts(), chainLine, (v) => { chainLine = v; })),
      h('div', { class: 'mut small' }, 'عضوهای تونل از راه گره جلویی وصل می‌شوند. خیلی از سرویس‌ها اتصال از یک سرور خودشان به سرور دیگر را می‌بندند؛ پس از ذخیره، وضعیت تونل را ببینید.'));
    const useChain = h('input', { type: 'checkbox', checked: !!st.chain, onchange: (e) => chainBox.classList.toggle('hide', !e.target.checked) });
    // web only (for proxies that carry only web ports): tcp 80/443/8080/8443 through this tunnel, everything else through another tunnel
    const woSel = h('select', {}, (S.tunnels || []).filter((x) => x.id !== st.id && !x.web_only).map((x) => h('option', { value: x.id, selected: st.wo === x.id }, tunName(x))));
    const woBox = h('div', { class: st.wo ? '' : 'hide' }, h('div', { class: 'row' }, h('span', { class: 'mut' }, 'بقیه ترافیک (udp، پورت‌های دیگر، DNS) از تونل'), woSel),
      h('div', { class: 'mut small' }, 'برای گره یا پروکسی‌هایی که فقط پورت‌های وب را می‌برند، مثل بعضی VPNهای مرورگر. پشتیبان‌های بالا فقط برای بخش وب‌اند.'));
    const useWo = h('input', { type: 'checkbox', checked: !!st.wo, onchange: (e) => woBox.classList.toggle('hide', !e.target.checked) });
    const idIn = h('input', { type: 'text', class: 'ltr', placeholder: 'مثلاً main یا work', value: st.id, maxlength: 20 });
    const nameIn = h('input', { type: 'text', placeholder: 'مثلاً اصلی', value: st.name, maxlength: 40 });
    // line both: one chosen node over both modems (it becomes the manual node); nodes alive on both modems come first
    const onBoth = (n) => LINES.filter((l) => n.alive[l]).length;
    const bothSel = h('select', {}, ns.filter((n) => n.country || n.applied).sort((x, y) => onBoth(y) - onBoth(x)).map((n) => h('option', { value: n.tag, selected: t && t.manual === n.tag },
      (n.country || '?') + ' · ' + n.name + ' · ' + n.source + (onBoth(n) === LINES.length ? ' · زنده روی ' + LN.both : ''))));
    const bothBox = h('div', { class: st.line === 'both' ? '' : 'hide' }, h('div', { class: 'row' }, h('span', { class: 'mut' }, 'گره'), bothSel),
      h('div', { class: 'mut small' }, 'اتصال‌ها بین مودم‌ها پخش می‌شوند ولی همه از همین گره و با یک IP بیرون می‌روند. دانلود چنداتصالی (مثل IDM) سرعت مودم‌ها را جمع می‌کند، یک اتصال تنها سریع‌تر نمی‌شود. از حجم همه مودم‌ها مصرف می‌شود.'));
    const strictBox = h('label', { class: 'chk' + (st.line === 'both' ? ' hide' : '') }, h('input', { type: 'checkbox', checked: st.strict, onchange: (e) => { st.strict = e.target.checked; } }), 'فقط همین مودم (بدون رفتن به مودم دیگر)');
    const lineHelp = h('div', { class: 'mut small' }), helpT = () => lineHelp.replaceChildren(useChain.checked ? 'زنجیره همیشه از مودم گره جلویی خودش می‌رود و با روتر جابه‌جا نمی‌شود.'
      : st.line === 'both' ? 'مودمی که قطع است، وب ندارد یا هنوز پایدار نشده، تا سالم شدنش کنار می‌ماند.'
        : st.strict ? (st.line === 'auto' ? 'فقط از ' + autoLine() + '؛ اگر آن‌جا گره سالمی نباشد تونل قطع می‌ماند.' : 'همیشه فقط از ' + LN[st.line] + '، حتی وقتی قطع است یا بسته‌اش تمام شده؛ با روتر جابه‌جا نمی‌شود.')
          : (st.line === 'auto' ? autoLine() + '؛ با جابه‌جا شدنش تونل هم فوری می‌رود.' : 'تا ' + LN[st.line] + ' سالم است از آن.') + ' مودم دیگر فقط وقتی به کار می‌رود که این‌جا گره سالمی نباشد و خود آن مودم پایدار باشد.');
    const lineBox = [h('div', { class: 'row' }, seg([['auto', autoLine()], ...lineOpts(), ...(LINES.length > 1 ? [['both', LN.both + ' (تجمیع)']] : [])], st.line, (v) => {
      st.line = v; bothBox.classList.toggle('hide', v !== 'both'); strictBox.classList.toggle('hide', v === 'both'); helpT(); }), strictBox), lineHelp, bothBox];
    strictBox.addEventListener('change', helpT); useChain.addEventListener('change', helpT); helpT();
    f.append(
      h('div', { class: 'grid2' },
        isNew ? h('label', { class: 'field' }, h('span', {}, 'شناسه (انگلیسی، بعداً عوض نمی‌شود)'), idIn) : h('div', { class: 'field' }, h('span', {}, 'شناسه و پورت'), h('div', {}, h('span', { class: 'cc' }, t.id), ' ', num(t.port, 'mut'))),
        h('label', { class: 'field' }, h('span', {}, 'نام نمایشی'), nameIn)),
      h('div', { class: 'field' }, h('span', {}, 'عضوها ', cnt), h('div', { class: 'mut small' }, 'کشور خروج (اندازه‌گیری‌شده):'), chkRow(ccs, st.m.countries, (c) => cn(c) + ' ' + c),
        h('div', { class: 'mut small' }, 'فقط از این اشتراک‌ها (هیچ = همه):'), chkRow(srcs, st.m.sources),
        h('details', {}, h('summary', { class: 'mut' }, 'گره‌به‌گره: افزودن یا کنار گذاشتن'), h('div', { class: 'row' }, q), pl)),
      h('div', { class: 'field' }, h('span', {}, 'مودم'), lineBox),
      h('div', { class: 'field' }, h('span', {}, 'پشتیبان‌ها به ترتیب (حداکثر ۳)'), bl, h('div', { class: 'row' }, addSel)),
      h('div', { class: 'field' }, h('label', { class: 'chk' }, useChain, 'زنجیره (گره جلویی ← گره خروجی)'), chainBox),
      h('div', { class: 'field' }, h('label', { class: 'chk' }, useWo, 'فقط وب (tcp 80، 443، 8080، 8443)'), woBox),
      h('div', { class: 'dlg-foot' },
        btn('ذخیره و اعمال', async () => {
          const id = isNew ? idIn.value.trim() : t.id;
          if (!/^[A-Za-z0-9_-]{1,20}$/.test(id)) return toast('شناسه: حرف و رقم انگلیسی، _ یا -', true);
          if (isNew && /^[A-Z]{2}$/.test(id)) return toast('دو حرف بزرگ برای تونل‌های کشوری است', true);
          if (st.line === 'both' && !bothSel.value) return toast('برای تجمیع یک گره لازم است', true);
          if (st.line === 'both' && useChain.checked) return toast('تجمیع مودم‌ها با زنجیره ممکن نیست', true);
          if (st.line !== 'both' && !memberCount(st.m) && !st.backup.length) return toast('تونل هیچ عضوی ندارد', true);
          const body = { id, name: nameIn.value.trim(), members: st.m, line: st.line, strict_line: st.strict, backup: st.backup,
            chain: useChain.checked ? { front: front.value, line: chainLine } : null, web_only: useWo.checked && woSel.value ? woSel.value : null };
          if (st.line === 'both') body.manual = bothSel.value;
          if (useWo.checked && !woSel.value) return toast('برای بقیه ترافیک یک تونل دیگر لازم است', true);
          close(); toast('در حال ساخت پیکربندی…');
          const j = await act('/tunnel/save', body, 'ذخیره و اعمال شد');
          if (j) { if (j.router && !j.router.ok) toast('ذخیره شد، ولی روتر به‌روز نشد: ' + (j.router.error || ''), true); setTimeout(refreshTunnels, 2500); refreshTunnels(); refreshRouter(); }
        }, 'pri'),
        !isNew && !t.country_tunnel ? btn('حذف تونل', () => delTunnel(t, close), 'danger') : null,
        btn('انصراف', close, 'ghost')));
    upd();
  });
}

async function delTunnel(t, close) {   // only tunnels made in the panel (a country tunnel always exists: take it out of service instead)
  if (!await ask('تونل «' + tunName(t) + '» و پورت ' + t.port + ' حذف شود؟ اگر روتر از آن استفاده کند، آن ترافیک بسته می‌شود. ' + BUILD_WARN)) return;
  if (close) close();
  if (await act('/tunnel/delete', { id: t.id }, 'حذف شد')) { refreshTunnels(); refreshRouter(); }
}
async function setOff(t, off) {   // out of service: kept with its port and settings, its nodes not probed, not on the dashboard
  const u = routerUse(t.id) || {};
  if (off && (u.def || (u.lists || []).length)) return toast('روتر این تونل را به کار می‌برد (' + (u.def ? 'تونل پیش‌فرض' : 'قانون: ' + u.lists.join('، ')) + ')؛ اول در «مسیریابی» مقصد دیگری بدهید', true);
  if (off && !await ask('تونل «' + tunName(t) + '» از سرویس خارج شود؟\nپورت و تنظیماتش می‌ماند، ولی ترافیکی از آن رد نمی‌شود، گره‌هایش دیگر آزمایش نمی‌شوند و در داشبورد، نقشه، مسیریابی و برنامه NUCPanel دیده نمی‌شود. هر وقت خواستید با همین کلید برمی‌گردد.', 'خارج شود')) return;
  if (await act('/tunnel/save', { id: t.id, off }, off ? 'از سرویس خارج شد' : 'به سرویس برگشت')) refreshTunnels();
}

// ---------- tunnels page ----------
function renderTunnels(b) {
  const tuns = byUse((S.tunnels || []).filter((t) => !t.off)), off = (S.tunnels || []).filter((t) => t.off);
  const rowCls = (t) => [(routerUse(t.id) || {}).def ? 'cur' : '', !t.group ? 'down' : !['own', 'manual', 'both'].includes(t.group) ? 'fb' : ''].join(' ').trim();
  const del = (t) => t.country_tunnel ? null : ibtn('trash', 'حذف تونل', () => delTunnel(t), 'danger');
  b.replaceChildren(h('div', { class: 'row' }, btn('تونل تازه', () => editTunnel(null), 'pri')),
    h('div', { class: 'tblwrap full' }, h('table', { class: 'tbl' },
      h('tr', {}, ['تونل', 'گره فعال', 'تأخیر و پایداری', 'مودم و پشتیبان', ''].map((x) => h('th', {}, x))),
      tuns.map((t) => h('tr', { class: rowCls(t) },
        h('td', { class: 'wrap' }, h('div', {}, tunFlag(t), ' ', h('b', {}, tunName(t)), ' ', h('span', { class: 'cc' }, t.id), useChips(t.id) ? h('div', { class: 'row m0 g6 mt1' }, useChips(t.id)) : null,
          h('div', { class: 'mut small' }, t.own.length + ' گره · پورت ', num(t.port)),
          t.chain ? chip('زنجیره', 'acc') : null, t.web_only ? chip('فقط وب · بقیه: ' + (tunName(tunById(t.web_only)) || t.web_only), 'acc') : null)),
        h('td', { class: 'wrap' }, h('div', {}, h('div', { class: 'nd' }, t.active ? nodeName(t.active.tag) : '—'), groupChip(t))),
        h('td', {}, h('div', {}, h('div', {}, ms(t.active ? t.active.delay_ms : null)), stabCell('t:' + t.id, tunName(t)))),
        h('td', { class: 'wrap small' }, h('div', {}, h('div', { class: 'mut' }, lineSetting(t)), t.backup.length ? h('div', {}, 'پشتیبان: ' + t.backup.map((id) => tunName(tunById(id)) || id).join(' ← ')) : null)),
        h('td', { class: 'acts' }, actBtn(t, true), ibtn('pick', 'انتخاب گره', () => pickNode(t)), ibtn('test', 'آزمون تونل', () => testTunnel(t)), ibtn('edit', 'ویرایش', () => editTunnel(t)),
          ibtn('pause', 'خارج از سرویس', () => setOff(t, true)), del(t)))))),
    off.length ? h('div', { class: 'card mt3' }, h('div', { class: 'hd2' }, h('b', {}, 'خارج از سرویس'), h('span', { class: 'mut' }, off.length + ' تونل'), h('span', { class: 'spacer' }), moreBtn('off', 'نمایش', 'بستن')),
      openBox.has('off') ? h('div', { class: 'offs' }, off.map((t) => h('div', {}, h('span', {}, tunName(t)), h('span', { class: 'cc' }, t.id), h('span', { class: 'spacer' }),
        ibtn('play', 'به سرویس برگردان', () => setOff(t, false)), ibtn('edit', 'ویرایش', () => editTunnel(t)), del(t)))) : null) : '',
    directSec() || '',
    h('div', { class: 'mut small mt2' }, 'هر تونل یک پورت socks روی ' + (S.status && S.status.lan ? S.status.lan.ip : 'سرور تونل') + ' است که روتر (nuctun) ترافیک را به آن می‌فرستد. تونل تازه خودکار به روتر معرفی می‌شود و در «مسیریابی» انتخاب‌شدنی است.'));
}

// ---------- nodes page (like v2rayN's server list) ----------
function nodeRows() {
  const f = S.flt, q = f.q.toLowerCase(), k = S.sort.k, d = S.sort.d;
  const val = (n) => k === 'stab' ? 101 - Math.max(...linesOf(n.alive).map((l) => upPct(statOf(n.tag, l)) ?? -1)) : LINES.includes(k) ? (n.alive[k] ? n.delay[k] || 1e6 : 2e6) : (n.country || '~') + n.name;
  return (S.nodes ? S.nodes.nodes : []).filter((n) => (!f.cc || n.country === f.cc) && (!f.src || n.source === f.src)
    && (!f.live || linesOf(n.alive).some((l) => n.alive[l])) && (!q || (n.name + ' ' + n.host + ' ' + n.proto).toLowerCase().includes(q)))
    .sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * d; });
}
function usedBy(tag) { return (S.tunnels || []).filter((t) => t.own.includes(tag)); }
function testCell(n, line) {   // last stored test of the node on one modem (manual, this page or a tunnel card), with its time
  if (n.only_line && n.only_line !== line) return null;
  if (S.tests[n.tag]) return h('div', { class: 'mut' }, 'آزمون…');
  const t = S.tkind !== 'tcp' && S.stats && (S.stats.last[n.tag] || {})[line];
  if (!t) return n.tcp && n.tcp[line] != null ? h('div', { class: 'mut' }, 'TCP ', num(n.tcp[line])) : null;
  return [h('div', {}, resultShort(t)),
    t.mbps != null ? h('div', {}, num(t.mbps + ' Mb/s', t.mbps >= 10 ? 'ok' : t.mbps >= 3 ? 'warn' : 'bad')) : null,
    h('div', { class: 'mut small', title: 'زمان آزمون ' + fmtEvT(t.t) }, fmtEvT(t.t).slice(5, -3))];
}
function sortTh(tx, d, on, arrows) {   // sortable column head: click or Enter/Space; d = 1 / -1 sorted, 0 not
  return h('th', { class: 'sort', tabindex: '0', 'aria-sort': d > 0 ? 'ascending' : d < 0 ? 'descending' : 'none', onclick: on,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); on(); } } }, tx + (d ? ' ' + arrows[d > 0 ? 0 : 1] : ''));
}
function fillSel(id, opts, cur, lab, fmt) {   // (re)fill a filter combo from the current data, keeping the choice
  const s = $('#' + id); if (!s) return;
  const key = opts.join('\n');
  if (s.dataset.k === key) return;              // same options: leave it alone (an open dropdown stays open)
  s.dataset.k = key;
  if (cur && !opts.includes(cur)) opts = [...opts, cur];
  s.replaceChildren(h('option', { value: '' }, lab), ...opts.map((o) => h('option', { value: o }, fmt ? fmt(o) : o)));
  s.value = cur || '';
}
function renderNodes(b) {
  if (!b.dataset.built) {   // built once (the search box keeps focus); the combos are filled below on every render
    b.dataset.built = '1';
    const sel = (id, key) => h('select', { id, onchange: (e) => { S.flt[key] = e.target.value; saveFlt(); drawNodeTable(); } });
    b.replaceChildren(   // toolbar: filters (+ add) on one line, the test kind and its buttons on the next; the count sits with the tests
      h('div', { class: 'toolbar' },
        h('div', { class: 'row' },
          h('input', { type: 'search', class: 'ltr grow', placeholder: 'جست‌وجو: نام، سرور، پروتکل', 'aria-label': 'جست‌وجوی گره', value: S.flt.q, oninput: (e) => { S.flt.q = e.target.value; saveFlt(); drawNodeTable(); } }),
          sel('fcc', 'cc'), sel('fsrc', 'src'),
          h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: S.flt.live, onchange: (e) => { S.flt.live = e.target.checked; saveFlt(); drawNodeTable(); } }), 'فقط زنده'),
          h('span', { class: 'spacer' }), btn('افزودن گره', addNodeDlg, 'pri')),
        h('div', { class: 'row' }, h('span', { class: 'mut small' }, 'آزمون:'),
          seg([['conn', 'اتصال'], ['speed', 'سرعت'], ['tcp', 'TCP ping']], S.tkind, (v) => { S.tkind = v; drawTestBar(); }),
          h('span', { id: 'tbar', class: 'row m0' }), h('span', { class: 'spacer' }), h('span', { class: 'row m0' }, h('span', { class: 'mut small' }, 'پایداری:'), seg(SDAYS, S.sdays, (v) => { S.sdays = v; refreshStats(); })), h('span', { class: 'mut small', id: 'ncount' })),
        h('div', { id: 'thint', class: 'mut small' })),
      h('div', { class: 'tblwrap' }, h('table', { class: 'tbl tuntbl', id: 'ntable' })),
      h('div', { class: 'mut small mt2' }, 'در ستون هر مودم، سطر اول تأخیر پایش خودکار xray (هر ۶۰ ثانیه) و زیر آن آخرین آزمون دستی با زمانش است. هر دو ذخیره می‌شوند؛ تحلیلشان با کلیک روی «پایداری».'));
  }
  const all = S.nodes ? S.nodes.nodes : [];
  fillSel('fcc', [...new Set(all.map((n) => n.country).filter(Boolean))].sort(), S.flt.cc, 'همه کشورها', (c) => cn(c) + ' ' + c);
  fillSel('fsrc', [...new Set(all.map((n) => n.source))].sort(), S.flt.src, 'همه اشتراک‌ها');
  drawNodeTable();
}
function viaDlg(n) {   // a proxy on another machine of the LAN: only the user knows which modem that machine uses
  dialog('مودم پشت «' + n.name + '»', (f, close) => f.append(
    h('div', { class: 'mut' }, 'این گره یک پروکسی در شبکه خانه است و خودش به اینترنت وصل می‌شود. مودمی را که آن دستگاه از آن بیرون می‌رود انتخاب کنید تا نقشه و درصدها درست باشند. مسیر ترافیک عوض نمی‌شود.'),
    seg([['', 'نامعلوم'], ...lineOpts()], n.only_line === LAN ? '' : n.only_line, async (line) => {
      if (await act('/node/via', { id: n.manual, line }, 'ذخیره شد')) { close(); refreshNodes(); refreshStats(); refreshTunnels(); }
    }), h('div', { class: 'dlg-foot' }, btn('بستن', close, 'ghost'))));
}
function drawNodeTable() {
  const t = $('#ntable'); if (!t) return;
  const rows = nodeRows();
  const allSel = rows.length && rows.every((n) => S.sel.has(n.tag));
  $('#ncount').textContent = rows.length + ' از ' + (S.nodes ? S.nodes.nodes.length : 0) + ' گره' + (S.sel.size ? '، ' + S.sel.size + ' انتخاب‌شده' : '');
  const th = (k, tx) => sortTh(tx, S.sort.k === k ? S.sort.d : 0, () => { S.sort = { k, d: S.sort.k === k ? -S.sort.d : 1 }; drawNodeTable(); }, ['▴', '▾']);
  t.replaceChildren(h('tr', {},
    h('th', {}, h('input', { type: 'checkbox', checked: allSel, 'aria-label': 'انتخاب همه گره‌های این فهرست', onchange: (e) => { rows.forEach((n) => e.target.checked ? S.sel.add(n.tag) : S.sel.delete(n.tag)); drawNodeTable(); } })),
    th('country', 'گره'), ...lineOpts().map(([l, tx]) => th(l, tx)), th('stab', 'پایداری'), h('th', {}, '')),
  ...rows.map((n) => h('tr', { class: S.sel.has(n.tag) ? 'sel' : '' },
    h('td', {}, h('input', { type: 'checkbox', checked: S.sel.has(n.tag), 'aria-label': 'انتخاب گره ' + n.name, onchange: (e) => { e.target.checked ? S.sel.add(n.tag) : S.sel.delete(n.tag); drawNodeTable(); } })),
    h('td', { class: 'name' }, h('div', {}, h('div', {}, flagSvg(n.country), h('span', { class: 'cc', title: n.country ? cn(n.country) : 'کشور خروج هنوز بررسی نشده' }, n.country || '?'), ' ', n.name),
      (n.alt || []).length ? h('div', { class: 'tuns' }, h('span', { class: 'chip warn', title: 'Cloudflare: ' + cn(n.country) + '. ' + 'ip-api یا ip2location: ' + n.alt.map(cn).join('، ') + '. تونل کشوری اول گره‌های مطمئن را برمی‌دارد.' }, 'کشور نامطمئن: ' + ccAll(n))) : '',
      h('div', { class: 'mut small' }, n.source + ' · ' + n.proto + (n.net ? '/' + n.net : '') + (n.sec && n.sec !== 'none' ? '/' + n.sec : '')),
      n.manual && !n.country_time && !Object.keys(n.exit).length ? h('div', { class: 'tuns' }, chip('هنوز بررسی نشده', 'warn')) : '',
      n.lan && n.manual ? h('div', { class: 'tuns' }, btn('مودم پشت گره: ' + (n.only_line === LAN ? 'نامعلوم' : LN[n.only_line]), () => viaDlg(n), 'sm ghost')) : '',
      usedBy(n.tag).length ? h('div', { class: 'tuns' }, usedBy(n.tag).map((x) => chip(tunName(x) + (x.manual === n.tag ? ' ★' : ''), x.active && x.active.tag === n.tag ? 'ok' : ''))) : '')),   // tunnels it is a member of (★ manual pick, green = in use now)
    ...(n.only_line === LAN ? [LAN] : LINES).map((l) => h('td', l === LAN ? { colspan: LINES.length, 'data-label': LN[LAN] } : {}, h('div', {}, h('div', {}, aliveChip(n, l)), testCell(n, l)))),   // live delay, then the last test
    h('td', {}, stabCell(n.tag, n.name)),
    h('td', { class: 'acts' }, ibtn('test', 'آزمون اتصال', () => testTags([n.tag], 'conn'), '', { disabled: S.testing }),
      ibtn('speed', 'آزمون سرعت', () => testTags([n.tag], 'speed'), '', { disabled: S.testing }), ibtn('link', 'لینک و QR', () => showLink(n)),
      n.manual
        ? ibtn('edit', 'ویرایش گره', () => n.proto === 'amneziawg' ? editAwgDlg(n) : n.proto === 'socks' ? editSocksDlg(n) : nodeForm(n))
        : (!['socks', 'amneziawg'].includes(n.proto) ? ibtn('copy', 'کپی دستی: یک گره دستی از روی این گره برای ویرایش', () => nodeForm(n)) : null),
      n.manual ? ibtn('rename', 'تغییر نام گره دستی', () => renameNode(n)) : null,
      n.manual ? ibtn('trash', 'حذف گره دستی', async () => { if (await ask('این گره دستی حذف شود؟') && await act('/node/delete', { id: n.manual }, 'حذف شد')) { refreshNodes(); manualJob(); } }, 'danger') : null))));
  drawTestBar();
}
const TKIND = { conn: 'اتصال واقعی تازه روی همه مودم‌ها با کشور خروج، ۶ گره با هم.', speed: 'دریافت تا ۱۲ ثانیه روی همه مودم‌ها، یکی‌یکی؛ هر گره تا ۵۰ مگابایت از حجم اشتراک.',
  tcp: 'زمان اتصال TCP به سرور همه گره‌ها (بی xray)؛ همیشه همه گره‌ها.' };
function drawTestBar() {   // test buttons of the nodes page: selected / all shown, progress and stop while a test runs
  const bar = $('#tbar'); if (!bar) return;
  $('#thint').textContent = TKIND[S.tkind];
  const p = S.tprog;
  bar.replaceChildren(...(S.testing ? [chip('در حال آزمون' + (p ? ' ' + p.i + ' از ' + p.n : '') + '…', 'warn'), p ? ibtn('stop', 'توقف پس از گره‌های در جریان', () => { S.tstop = true; toast('پس از آزمون‌های در جریان می‌ایستد'); }, 'danger') : '']
    : S.tkind === 'tcp' ? [btn('اندازه‌گیری همه', () => runTests())]
    : [btn('آزمون انتخاب‌شده‌ها' + (S.sel.size ? ' (' + S.sel.size + ')' : ''), () => runTests([...S.sel]), '', { disabled: !S.sel.size }),
       btn('آزمون همه نمایش‌داده‌ها (' + nodeRows().length + ')', () => runTests(nodeRows().map((n) => n.tag)))]));
}
async function runTests(tags) {
  if (S.tkind !== 'tcp') return testTags(tags, S.tkind);
  if (S.testing) return toast('آزمون دیگری در جریان است', true);
  S.testing = true; drawNodeTable(); toast('اندازه‌گیری TCP…');
  try { await api('/tcping/force'); } catch (e) { toast(e.message, true); }
  finally { S.testing = false; }
  await refreshNodes(); drawNodeTable();
}
async function testTags(tags, kind, tunnel) {   // kind conn: 6 nodes per request; speed: one at a time (the API takes one)
  tags = tags.filter(Boolean);
  if (!tags.length) return toast('گره‌ای انتخاب نشده', true);
  if (S.testing) return toast('آزمون دیگری در جریان است', true);
  const speed = kind === 'speed', step = speed ? 1 : 6;
  if (speed && tags.length > 1 && !await ask('آزمون سرعت ' + tags.length + ' گره یکی‌یکی (هر کدام تا ۱۵ ثانیه و تا ۵۰ مگابایت از حجم اشتراک). ادامه؟')) return;
  S.testing = true; S.tstop = false;
  try {
    for (let i = 0; i < tags.length && !S.tstop; i += step) {
      const part = tags.slice(i, i + step);
      S.tprog = tags.length > 1 ? { i: Math.min(i + step, tags.length), n: tags.length } : null;
      for (const t of part) S.tests[t] = true;   // being tested now
      drawNodeTable();
      try { await api('/node/test', { tags: part, speed, tunnel }); }
      catch (e) { toast(e.message, true); }
      await refreshStats();   // the results are shown from the stored history
      for (const t of part) delete S.tests[t];
    }
  } finally { S.testing = false; S.tprog = null; drawNodeTable(); }
  refreshNodes();   // a test also stores the exit country of the node
}
const testText = (j) => linesOf(j.results.link).filter((l) => j.results.link[l]).map((l) => { const r = j.results.link[l]; return LN[l] + ': ' + (r.ok ? r.loc + ' ' + (r.ms || '?') + ' ms' : 'ناموفق'); }).join('   |   ');
const awgLineSel = (cur) => h('select', {}, h('option', { value: '' }, LN.both), lineOpts().map(([l, tx]) => h('option', { value: l, selected: cur === l }, 'فقط ' + tx)));
function addNodeDlg() {
  dialog('افزودن گره', (f, close) => {
    const link = h('textarea', { placeholder: 'vless:// ، vmess:// ، trojan:// ، ss:// ، hysteria2:// ، wireguard:// ، socks:// ، vpn:// یا متن .conf AmneziaWG' });
    const awgLine = awgLineSel('');
    const awgRow = h('div', { class: 'hide mt1' }, h('label', { class: 'field' }, h('span', {}, 'مودم اتصال AmneziaWG (اگر یک کلید روی چند مودم تداخل دارد، هر کلید را به یک مودم ببندید)'), awgLine));
    const syncAwgRow = () => { const v = link.value.trim(); awgRow.classList.toggle('hide', !(v.startsWith('vpn://') || (v.includes('[Interface]') && v.includes('[Peer]')))); };
    link.addEventListener('input', syncAwgRow);
    const res = h('div', { class: 'mut' });
    // any SOCKS5 proxy by its fields; the server keeps it as a socks:// link
    const sk = { name: h('input', { type: 'text', dir: 'auto', placeholder: 'Proxy-1', maxlength: 60 }), address: h('input', { type: 'text', class: 'ltr', placeholder: '192.168.1.50 / proxy.example.com' }),
      port: h('input', { type: 'number', class: 'ltr', placeholder: '1080', min: 1, max: 65535 }), user: h('input', { type: 'text', class: 'ltr', autocomplete: 'off' }),
      pass: h('input', { type: 'password', class: 'ltr', autocomplete: 'new-password' }) };
    let mode = 'link';
    const linkBox = h('div', {}, link, awgRow), sockBox = h('div', { class: 'hide' }, h('div', { class: 'grid2' },
      ...[['name', 'نام'], ['address', 'آدرس'], ['port', 'پورت'], ['user', 'نام کاربری (اختیاری)'], ['pass', 'رمز']].map(([k, tx]) => h('label', { class: 'field' }, h('span', {}, tx), sk[k]))),
      h('div', { class: 'mut small' }, 'هر پروکسی SOCKS5، روی شبکه داخلی یا اینترنت. پروکسی شبکه داخلی از مودم‌ها رد نمی‌شود و خودکار عضو تونل کشوری نمی‌شود؛ در ویرایش تونل، از «گره‌به‌گره» آن را عضو کنید. برای برنامه‌ای که روی خود سرور تونل اجرا می‌شود، آدرس شبکه داخلی همان سرور را بنویسید، نه 127.0.0.1.'));
    const linkBody = () => ({ link: link.value.trim(), ...(!awgRow.classList.contains('hide') && awgLine.value ? { line: awgLine.value } : {}) });
    const body = () => mode === 'link' ? linkBody() : { socks: Object.fromEntries(Object.entries(sk).map(([k, i]) => [k, i.value.trim()])) };
    f.append(seg([['link', 'لینک / AmneziaWG'], ['socks', 'socks با مشخصات']], mode, (v) => { mode = v; linkBox.classList.toggle('hide', v !== 'link'); sockBox.classList.toggle('hide', v === 'link'); }),
      linkBox, sockBox, res, h('div', { class: 'dlg-foot' },
      btn('آزمون پیش از افزودن', async () => { res.textContent = '…'; const j = await act('/node/test', body());
        res.textContent = j ? testText(j) : ''; }),
      btn('افزودن', async () => { if (await act('/node/add', body(), 'اضافه شد؛ کشورش اندازه‌گیری و در تونل‌ها به کار گرفته می‌شود')) { close(); refreshNodes(); manualJob(); } }, 'pri'),
      btn('باز کردن در فرم', () => nodeForm(null, mode === 'link' ? link.value.trim() : '')),
      btn('انصراف', close, 'ghost')));
  });
}

async function editAwgDlg(n) {
  let link;
  try { link = (await api('/node/link?tag=' + encodeURIComponent(n.tag))).link; } catch (e) { return toast(e.message, true); }
  const m = /^vpn:\/\/([^?#]+)(?:\?([^#]*))?/.exec(link || '');
  let conf = link || '';
  let curLine = n.only_line || '';
  if (m) {
    try { conf = b64d(m[1]); } catch {}
    const qs = new URLSearchParams(m[2] || '');
    if (qs.get('line')) curLine = qs.get('line');
  }
  dialog('ویرایش گره AmneziaWG: ' + n.name, (f, close) => {
    const txt = h('textarea', { class: 'ltr', rows: 14, value: conf });
    const lnSel = awgLineSel(curLine);
    const res = h('div', { class: 'mut' });
    const payload = () => ({ id: n.manual, link: txt.value.trim(), line: lnSel.value });
    f.append(
      h('label', { class: 'field' }, h('span', {}, 'خط اتصال'), lnSel),
      h('label', { class: 'field' }, h('span', {}, 'پیکربندی (.conf یا لینک vpn://)'), txt),
      res,
      h('div', { class: 'dlg-foot' },
        btn('آزمون', async () => {
          res.textContent = '…';
          const j = await act('/node/test', { link: txt.value.trim(), line: lnSel.value });
          res.textContent = j ? testText(j) : '';
        }),
        btn('ذخیره', async () => {
          if (await act('/node/edit', payload(), 'ذخیره شد؛ در حال اعمال روی AmneziaWG و xray')) { close(); refreshNodes(); manualJob(); }
        }, 'pri'),
        btn('انصراف', close, 'ghost')));
  });
}

async function editSocksDlg(n) {
  let link;
  try { link = (await api('/node/link?tag=' + encodeURIComponent(n.tag))).link; } catch (e) { return toast(e.message, true); }
  let host = n.host || '', port = String(n.port || ''), user = '', pass = '';
  const m = /^socks:\/\/(?:([^@#]*)@)?(\[[^\]]+\]|[^:/?#]+):(\d+)/.exec(link || '');
  if (m) {
    host = m[2].replace(/^\[|\]$/g, ''); port = m[3];
    if (m[1]) {
      const ui = m[1].includes(':') ? decodeURIComponent(m[1]) : b64d(decodeURIComponent(m[1]));
      const i = ui.indexOf(':');
      if (i >= 0) { user = ui.slice(0, i); pass = ui.slice(i + 1); } else user = ui;
    }
  }
  dialog('ویرایش گره socks: ' + n.name, (f, close) => {
    const sk = {
      name: h('input', { type: 'text', dir: 'auto', value: n.name, disabled: true }),
      address: h('input', { type: 'text', class: 'ltr', value: host }),
      port: h('input', { type: 'number', class: 'ltr', value: port, min: 1, max: 65535 }),
      user: h('input', { type: 'text', class: 'ltr', value: user, autocomplete: 'off' }),
      pass: h('input', { type: 'password', class: 'ltr', value: pass, autocomplete: 'new-password' }),
    };
    f.append(
      h('div', { class: 'grid2' }, ...[['name', 'نام'], ['address', 'آدرس'], ['port', 'پورت'], ['user', 'نام کاربری (اختیاری)'], ['pass', 'رمز']].map(([k, tx]) => h('label', { class: 'field' }, h('span', {}, tx), sk[k]))),
      h('div', { class: 'mut small' }, 'برای تغییر نام از دکمه «تغییر نام» استفاده کنید.'),
      h('div', { class: 'dlg-foot' },
        btn('ذخیره', async () => {
          const socks = Object.fromEntries(Object.entries(sk).map(([k, i]) => [k, i.value.trim()]));
          if (await act('/node/edit', { id: n.manual, socks }, 'ذخیره شد؛ در حال اعمال')) { close(); refreshNodes(); manualJob(); }
        }, 'pri'),
        btn('انصراف', close, 'ghost')));
  });
}

// ---------- node form: field by field like v2rayN's server editor; it rebuilds the share link of a manual node ----------
// Field keys are the share-link query keys (unknown keys of a link are kept); proto, name, server, port, user, method are not.
const NF_OWN = ['proto', 'name', 'server', 'port', 'user', 'method'];
const b64d = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0)));
const b64e = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
function linkFields(link) {   // share link -> fields, or null (socks and unknown formats)
  const m = /^([a-z0-9]+):\/\/(.*)$/.exec(link); if (!m) return null;
  const sc = { hy2: 'hysteria2', wg: 'wireguard' }[m[1]] || m[1];
  let v;
  if (sc === 'vmess') {   // v2rayN JSON: gRPC serviceName in path, authority in host, gRPC/xhttp mode in type
    const j = JSON.parse(b64d(m[2])), grpc = j.net === 'grpc';
    v = { ...j, proto: sc, name: j.ps || '', server: j.add || '', port: String(j.port || ''), user: j.id || '', type: j.net || 'raw',
      security: j.tls || 'none', mode: j.type && j.type !== 'none' ? j.type : '', ...(grpc ? { serviceName: j.path || '', authority: j.host || '', path: '', host: '' } : {}) };
    for (const k of ['v', 'ps', 'add', 'id', 'net', 'tls']) delete v[k];
  } else if (['vless', 'trojan', 'ss', 'hysteria2', 'wireguard'].includes(sc)) {
    const r = /^([^@]+)@(\[[^\]]+\]|[^:/?#]+):(\d+)[^?#]*(?:\?([^#]*))?(?:#(.*))?$/.exec(m[2]); if (!r) return null;
    v = { ...Object.fromEntries(new URLSearchParams(r[4] || '')), proto: sc, name: decodeURIComponent(r[5] || ''), server: r[2].replace(/^\[|\]$/g, ''), port: r[3], user: decodeURIComponent(r[1]) };
    if (sc === 'ss') { const mp = v.user.includes(':') ? v.user : b64d(v.user), i = mp.indexOf(':'); v.method = mp.slice(0, i); v.user = mp.slice(i + 1); }
  } else return null;
  if (v.type === 'tcp' || (!v.type && ['vless', 'vmess', 'trojan'].includes(sc))) v.type = 'raw';
  if (!v.security && ['vless', 'vmess', 'trojan'].includes(sc)) v.security = sc === 'trojan' ? 'tls' : 'none';
  return v;
}
function fieldsLink(v) {   // fields -> share link (links2xray.pl reads it back)
  const q = Object.fromEntries(Object.entries(v).filter(([k, x]) => !NF_OWN.includes(k) && x !== '' && x != null));
  if (v.proto === 'vmess') {
    const { type, security, mode, serviceName, authority, ...o } = q;
    return 'vmess://' + b64e(JSON.stringify({ v: '2', aid: '0', ...o, ps: v.name, add: v.server, port: v.port, id: v.user, net: type === 'raw' ? 'tcp' : type,
      tls: security === 'tls' ? 'tls' : '', type: mode || 'none', ...(type === 'grpc' ? { path: serviceName || '', host: authority || '' } : {}) }));
  }
  if (v.proto === 'hysteria2') { if (q['obfs-password']) q.obfs = 'salamander'; else delete q.obfs; }
  const user = v.proto === 'ss' ? b64e(v.method + ':' + v.user).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : encodeURIComponent(v.user);
  const qs = new URLSearchParams(q).toString();
  return v.proto + '://' + user + '@' + (v.server.includes(':') ? '[' + v.server + ']' : v.server) + ':' + v.port + (qs ? '?' + qs : '') + '#' + encodeURIComponent(v.name);
}
const isP = (...ps) => (v) => ps.includes(v.proto);
const strm = isP('vless', 'vmess', 'trojan');
const nets = (...ns) => (v) => strm(v) && ns.includes(v.type);
const NF = [   // [key, label, shown when, select options]
  ['name', 'نام', () => true], ['server', 'آدرس سرور', () => true], ['port', 'پورت', () => true],
  ['user', 'UUID، رمز یا کلید خصوصی', () => true],
  ['method', 'رمزنگاری shadowsocks', isP('ss'), ['2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305', 'aes-128-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', 'none']],
  ['encryption', 'encryption', isP('vless')], ['flow', 'flow', isP('vless'), ['', 'xtls-rprx-vision']],
  ['scy', 'رمزنگاری vmess', isP('vmess'), ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero']],
  ['type', 'شبکه (network)', strm, ['raw', 'ws', 'httpupgrade', 'grpc', 'xhttp']],
  ['host', 'host', nets('ws', 'httpupgrade', 'xhttp')], ['path', 'path', nets('ws', 'httpupgrade', 'xhttp')],
  ['serviceName', 'serviceName', nets('grpc')], ['authority', 'authority', nets('grpc')],
  ['mode', 'mode (grpc: gun/multi، xhttp: auto و…)', nets('grpc', 'xhttp'), ['', 'gun', 'multi', 'auto', 'packet-up', 'stream-up', 'stream-one']],
  ['extra', 'extra xhttp (JSON)', nets('xhttp')],
  ['security', 'امنیت', strm, ['none', 'tls', 'reality']],
  ['sni', 'SNI', (v) => strm(v) && v.security !== 'none' || v.proto === 'hysteria2'],
  ['fp', 'fingerprint', (v) => strm(v) && v.security !== 'none', ['', 'chrome', 'firefox', 'safari', 'ios', 'android', 'edge', 'random', 'randomized']],
  ['alpn', 'alpn (مثل h2,http/1.1)', (v) => strm(v) && v.security === 'tls' || v.proto === 'hysteria2'],
  ['pbk', 'publicKey (pbk)', (v) => strm(v) && v.security === 'reality'], ['sid', 'shortId (sid)', (v) => strm(v) && v.security === 'reality'],
  ['spx', 'spiderX (spx)', (v) => strm(v) && v.security === 'reality'],
  ['obfs-password', 'رمز obfs (salamander، خالی = بی obfs)', isP('hysteria2')],
  ['publickey', 'کلید عمومی سرور', isP('wireguard')], ['presharedkey', 'preSharedKey', isP('wireguard')],
  ['address', 'آدرس‌های داخلی (با ویرگول)', isP('wireguard')], ['reserved', 'reserved (مثل 1,2,3)', isP('wireguard')], ['mtu', 'MTU', isP('wireguard')],
  ['x-frag', 'Fragment: packets,length,delay (خالی = خاموش)', isP('vless', 'vmess', 'trojan', 'ss')],
  ['x-mux', 'Mux: هم‌زمانی ۱ تا ۱۰۲۴ (خالی = خاموش؛ با flow نه)', (v) => isP('vless', 'vmess', 'trojan', 'ss')(v) && !v.flow],
];
function renameNode(n) {   // a manual node under another name: its tunnels, exit country and test history move with it
  dialog('تغییر نام گره ' + n.name, (f, close) => {
    const save = async () => { const v = inp.value.trim(); if (!v || v === n.name) return close();
      if (await act('/node/rename', { id: n.manual, name: v }, 'نام عوض شد؛ پیکربندی دوباره ساخته می‌شود')) { close(); refreshNodes(); manualJob(); } };
    const inp = h('input', { type: 'text', value: n.name, maxlength: 60, dir: 'auto', onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } } });
    f.append(h('label', { class: 'field' }, h('span', {}, 'نام تازه'), inp),
      h('div', { class: 'mut small' }, 'تونل‌هایی که این گره را دارند، کشور خروج و تاریخچه آزمون‌هایش با نام تازه می‌مانند.'),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', save, 'pri'), btn('انصراف', close, 'ghost')));
    setTimeout(() => inp.select(), 0);
  });
}
async function nodeForm(n, link) {   // n: a node of the list (manual: edit, else copy into a new manual node); link: a pasted link
  if (n) { try { link = (await api('/node/link?tag=' + encodeURIComponent(n.tag))).link; } catch (e) { return toast(e.message, true); } }
  let v = { proto: 'vless', type: 'raw', security: 'none', encryption: 'none' };
  if (link) { try { v = linkFields(link); } catch (e) { v = null; } if (!v) return toast('این لینک در فرم باز نمی‌شود (socks یا قالب ناشناخته)', true); }
  const edit = n && n.manual;
  dialog(edit ? 'ویرایش گره ' + n.name : n ? 'کپی گره ' + n.name + ' به یک گره دستی' : 'گره تازه با فرم', (f, close) => {
    const rows = NF.map(([k, lab, when, opts]) => {
      const cur = v[k] == null ? '' : String(v[k]);
      const inp = opts ? h('select', {}, [...new Set([...opts, cur])].map((o) => h('option', { value: o, selected: o === cur }, o || '—')))
        : h('input', { type: 'text', class: 'ltr', value: cur, placeholder: k === 'x-frag' ? 'tlshello,100-200,10-20' : k === 'x-mux' ? '8' : null });
      inp.addEventListener('change', () => { v[k] = inp.value.trim(); vis(); });
      return [h('label', { class: 'field' }, h('span', {}, lab), inp), when, inp];
    });
    const vis = () => rows.forEach(([el, when]) => el.classList.toggle('hide', !when(v)));
    const proto = h('select', { disabled: !!edit, onchange: (e) => { v.proto = e.target.value;
      if (v.proto === 'trojan' && v.security === 'none') { v.security = 'tls'; rows[NF.findIndex((x) => x[0] === 'security')][2].value = 'tls'; } vis(); } },
      ['vless', 'vmess', 'trojan', 'ss', 'hysteria2', 'wireguard'].map((p) => h('option', { value: p, selected: p === v.proto }, p)));
    const res = h('div', { class: 'mut' });
    const make = () => {   // the share link of the form, or null with a message
      const o = { ...v }; NF.forEach(([k, , when]) => { if (!when(v)) delete o[k]; });
      if (!o.name || !o.server || !o.user || !(+o.port > 0 && +o.port < 65536)) { toast('نام، آدرس، پورت و UUID/رمز لازم است', true); return null; }
      if (o.proto === 'ss' && !o.method) { toast('رمزنگاری shadowsocks را انتخاب کنید', true); return null; }
      return fieldsLink(o);
    };
    f.append(h('label', { class: 'field' }, h('span', {}, 'پروتکل'), proto), h('div', { class: 'grid2' }, rows.map((r) => r[0])), res,
      h('div', { class: 'mut small' }, 'Fragment پیام آغاز TLS را تکه‌تکه می‌فرستد (برای گذر از فیلتر SNI)؛ Mux چند اتصال را روی یک اتصال می‌برد. این دو فقط در پنل‌اند و v2rayN از لینک کپی‌شده نمی‌خواندشان.'),
      h('div', { class: 'dlg-foot' },
        btn('آزمون', async () => { const l = make(); if (!l) return; res.textContent = '…'; const j = await act('/node/test', { link: l });
          res.textContent = j ? testText(j) : ''; }),
        btn(edit ? 'ذخیره' : 'افزودن', async () => { const l = make(); if (!l) return;
          if (await act(edit ? '/node/edit' : '/node/add', edit ? { id: n.manual, link: l } : { link: l }, edit ? 'ذخیره شد؛ پیکربندی دوباره ساخته می‌شود' : 'اضافه شد؛ کشورش اندازه‌گیری و در تونل‌ها به کار گرفته می‌شود')) { close(); refreshNodes(); manualJob(); } }, 'pri'),
        btn('انصراف', close, 'ghost')));
    vis();
  });
}

// ---------- subscriptions ----------
function hostOf(u) { try { return new URL(u).host; } catch (e) { return '—'; } }
const SUB_JOBS = { apply: 'به‌روزرسانی کامل', quick: 'دریافت همه اشتراک‌ها', manual: 'به کار گرفتن گره‌های دستی', subs: 'به‌روزرسانی حجم و تاریخ', fetch: 'دریافت فهرست گره‌ها', sub: 'دریافت اشتراک ' };
function subJobCard() {   // status and log of the last subscription job, on this page (not on the settings page)
  const j = S.job;
  if (!j || !(j.mode in SUB_JOBS)) return '';   // '' not null: replaceChildren prints null as text
  return h('div', { class: 'sec card' }, h('div', { class: 'row m0' }, h('h2', { class: 'm0' }, SUB_JOBS[j.mode] + (j.mode === 'sub' ? j.sub : '')),
    h('span', { class: 'spacer' }), j.running ? chip('در حال اجرا…', 'warn') : j.rc != null ? chip((j.rc === 0 ? 'موفق' : 'خطا، کد ' + j.rc) + ' · ' + fmtT(j.started), j.rc === 0 ? 'ok' : 'bad') : null),
    h('pre', { class: 'ltr' }, j.log || '(بدون خروجی)'));
}
function renderSubs(b) {
  const s = S.subs || [], busy = !!(S.job && S.job.running), sj = (m, x) => startJob(m, x, true);
  const opt = (v, t) => h('option', { value: v, selected: S.subsVia === v }, t);
  const via = h('select', { disabled: busy, onchange: async (e) => { await act('/sub/via', { via: e.target.value }, 'ذخیره شد'); refreshSubs(); } },
    LINES.map((l) => opt(l, 'مودم ' + LN[l])), (S.tunnels || []).filter((t) => !t.off || t.id === S.subsVia).map((t) => opt(t.id, 'تونل ' + tunName(t) + (t.off ? ' (خاموش)' : ''))));
  b.replaceChildren(h('div', { class: 'row' }, btn('اشتراک تازه', () => editSub(null), 'pri'), btn('دریافت و به‌کارگیری گره‌ها', () => sj('quick'), '', { disabled: busy }),
    btn('به‌روزرسانی حجم و تاریخ', () => sj('subs'), '', { disabled: busy }),
    btn('به‌روزرسانی کامل', async () => { if (await ask('به‌روزرسانی کامل چند دقیقه طول می‌کشد. ' + BUILD_WARN + ' ادامه؟')) sj('apply'); }, '', { disabled: busy }),
    h('label', { class: 'chk', title: 'همه دریافت‌های اشتراک، دستی و خودکار، از همین مسیر می‌روند' }, 'مسیر دریافت ', via),
    h('span', { class: 'mut' }, 'دریافت: فقط کشور گره‌های تازه اندازه‌گیری می‌شود و بی راه‌اندازی دوباره xray به کار می‌رود. به‌روزرسانی کامل (همان کار تایمر ۶ساعته): کشور همه گره‌ها روی همه مودم‌ها دوباره اندازه‌گیری می‌شود.')),
  h('div', { class: 'grid' }, s.length ? s.map((x) => h('div', { class: 'card' },
    h('div', { class: 'row m0' }, h('b', { class: 'lg' }, x.name), x.title ? h('span', { class: 'mut', dir: 'auto' }, x.title) : null, h('span', { class: 'spacer' }), x.enabled ? chip('فعال', 'ok') : chip('خاموش')),
    h('div', { class: 'kv mt2' }, 'سرور', h('span', { class: 'ltr mut' }, hostOf(x.url)), 'گره‌ها', num(x.nodes),
      'حجم باقی‌مانده', x.remaining ? num(x.remaining) : h('span', { class: 'mut' }, '—'), 'پایان', x.expire ? num(x.expire) : h('span', { class: 'mut' }, '—'),
      'آخرین دریافت', busy && S.job.mode === 'sub' && S.job.sub === x.name ? chip('در حال دریافت…', 'warn') : h('span', { class: 'mut' }, fmtT(x.fetched))),
    h('div', { class: 'row mt3' },
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: x.enabled, onchange: (e) => subAct('edit', { name: x.name, enabled: e.target.checked }) }), 'فعال'),
      h('span', { class: 'spacer' }), btn('به‌روزرسانی', () => sj('sub', { name: x.name }), 'sm', { disabled: busy || !x.enabled, title: x.enabled ? 'دریافت دوباره همین اشتراک و به‌کارگیری گره‌هایش' : 'اشتراک خاموش است' }),
      btn('ویرایش', () => editSub(x), 'sm'), btn('حذف', async () => { if (await ask('اشتراک ' + x.name + ' حذف شود؟')) subAct('delete', { name: x.name }); }, 'sm danger'))))
    : h('div', { class: 'empty' }, 'اشتراکی نیست')),
  quotaCard() || '', subJobCard());
}
async function subAct(a, body) { if (await act('/sub/' + a, body, 'ذخیره شد')) { refreshSubs(); startJob('sub', { name: body.name }, true); } }   // only this subscription (an added, changed, switched or deleted one)
function editSub(x) {
  dialog(x ? 'ویرایش ' + x.name : 'اشتراک تازه', (f, close) => {
    const name = h('input', { type: 'text', class: 'ltr', placeholder: 'نام انگلیسی، مثل VIP2', value: x ? x.name : '', disabled: !!x });
    const url = h('input', { type: 'text', class: 'ltr', placeholder: 'https://…', value: x ? x.url : '' });
    f.append(h('label', { class: 'field' }, h('span', {}, 'نام (پیشوند نام گره‌ها؛ عوض نمی‌شود)'), name), h('label', { class: 'field' }, h('span', {}, 'آدرس'), url),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => { close(); await subAct(x ? 'edit' : 'add', x ? { name: x.name, url: url.value.trim() } : { name: name.value.trim(), url: url.value.trim() }); }, 'pri'),
        btn('انصراف', close, 'ghost')));
  });
}

// ---------- routing: nuctun on the router (through /router/* of v2ray-api) ----------
const RESTART_WARN = 'xray روتر دوباره راه می‌افتد و ترافیک همه دستگاه‌ها چند ثانیه قطع می‌شود.';
const ccName = (cc) => (S.router && S.router.names && S.router.names[cc]) || (/^[a-z]{2}$/.test(cc) ? cn(cc) : cc);
function destName(d) {
  if (d === 'direct') return 'مستقیم';
  if (d === 'block') return 'مسدود';
  if (d === 'tunnel') return 'تونل پیش‌فرض';
  if (d.startsWith('tunnel:')) return 'تونل ' + ccName(d.slice(7));
  if (d === 'line:both') return LN.both + ' (تجمیع)';
  if (d.startsWith('line:')) return 'مستقیم از ' + (LN[d.slice(5)] || d.slice(5));
  return d;
}
function destOptions() {
  const r = S.router || {};
  return ['direct', 'block', 'tunnel', ...onCountries().map((c) => 'tunnel:' + c), ...[...(r.lines || []), 'both', 'main'].map((l) => 'line:' + l)];
}
const ccOff = (cc) => { const t = S.router && S.router.v2 ? tunById(S.router.v2[cc]) : null; return !!(t && t.off); };
const onCountries = (keep) => ((S.router || {}).countries || []).filter((c) => !ccOff(c) || c === keep);   // tunnels out of service are not offered (unless in use)
const tunState = (cc) => { const t = S.router && S.router.v2 ? tunById(S.router.v2[cc]) : null;   // ok / warn (backup) / bad (closed) / '' (not a tunnel of the server)
  return !t ? '' : !t.group ? 'bad' : ['own', 'manual', 'both'].includes(t.group) ? 'ok' : 'warn'; };
async function setDefTun(cc) {   // the router's default (active) tunnel: switch is live (xray api), nothing restarts
  const r = S.router || {}, st = tunState(cc);
  if (cc === r.tunnel) return;
  if (st === 'bad') return toast('تونل ' + ccName(cc) + ' هیچ گره زنده‌ای ندارد', true);
  const msg = ['تونل فعال روتر از ' + ccName(r.tunnel) + ' به ' + ccName(cc) + ' عوض شود؟',
    'همه ترافیکی که با هیچ قانونی جور نمی‌شود (سایت‌های خارجی) از ' + ccName(cc) + ' می‌رود. تعویض فوری است و اتصالی قطع نمی‌شود.',
    st === 'warn' ? 'هشدار: این تونل الان روی گره پشتیبان است.' : ''];
  if (!await ask(msg.join('\n'), 'فعال شود')) return;
  const old = r.tunnel, oldT = tunById((r.v2 || {})[old]);
  if (!await rAct('set_tunnel?cc=' + encodeURIComponent(cc), {}, 'تونل فعال: ' + ccName(cc))) return;
  if (oldT && oldT.conns && await ask('اتصال‌هایی که پیش از تعویض باز شده‌اند (' + oldT.conns + ') هنوز از ' + ccName(old) + ' می‌روند. بسته شوند تا برنامه‌ها از تونل تازه دوباره وصل شوند؟\n' +
    'اتصال‌های قانون‌هایی که خودشان به ' + ccName(old) + ' می‌روند هم بسته می‌شوند و دوباره از همان‌جا وصل می‌شوند.', 'بستن اتصال‌ها')) killConns(oldT, false);
}
function defTunPick() {   // routing tab: one button per tunnel the router knows, with its state dot; a closed tunnel cannot be picked
  const r = S.router; if (!r || !r.countries) return null;
  return h('div', { class: 'seg wrap', role: 'group', 'aria-label': 'تونل فعال روتر' }, onCountries(r.tunnel).map((c) => { const st = tunState(c), on = c === r.tunnel;
    return h('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), disabled: st === 'bad' && !on, title: { ok: 'سالم', warn: 'روی گره پشتیبان', bad: 'هیچ گره زنده‌ای ندارد' }[st] || '',
      onclick: busyClick(() => setDefTun(c)) }, h('span', { class: 'dot ' + (st || 'mut') }), ccName(c)); }));
}
async function rAct(path, body, okMsg) {
  const j = await act('/router/' + path, body, okMsg);
  if (j) refreshRouter();
  return j;
}
function srvPathCard() {   // rule «servers» (SSH of the deploy servers): its modem is switched live, the main modem of the router stays
  const l = S.rlists.lists.find((x) => x.name === 'servers');
  if (!l) return null;
  const cur = l.dest.startsWith('line:') ? l.dest.slice(5) : '';
  return h('div', { class: 'card' }, h('h2', {}, 'مسیر استقرار سرورها'),
    h('div', { class: 'mut' }, 'فقط SSH سرورهای قانون «servers» (' + l.entries.length + ' سرور). مودم اصلی بقیه ترافیک عوض نمی‌شود.'),
    h('div', { class: 'row' }, seg([['main', LN.main], ...routerLines(), ...(LINES.length > 1 ? [['both', LN.both]] : [])], l.off ? '' : cur, async (d) => {
      if (l.off) { toast('قانون «servers» خاموش است؛ اول آن را در جدول زیر روشن کنید', true); return render(); }
      if (!await rAct('set_list_dest?name=servers&dest=line:' + d, {}, 'مسیر استقرار: ' + LN[d])) render();
    }), l.off ? chip('قانون خاموش', 'warn') : cur ? null : chip(destName(l.dest), 'warn')),
    h('div', { class: 'mut small' }, 'اثرش روی اتصال‌های تازه است. «' + LN.both + '» هر اتصال را روی یکی از مودم‌ها می‌گذارد؛ یک استقرار تنها با آن سریع‌تر نمی‌شود.'));
}
// ---------- routing rules as a path: traffic enters at the top and leaves at the first rule that matches ----------
const RKIND = { all: 'همه', direct: 'مستقیم', tunnel: 'تونل', line: 'مودم معین', block: 'مسدود' };
const rKind = (d) => d.startsWith('tunnel') ? 'tunnel' : d.startsWith('line') ? 'line' : d;
let rDrag = null;   // index of the rule being dragged
function ruleDest(l) {
  return h('select', { class: 'dst', 'aria-label': 'مقصد قانون ' + l.name, onchange: async (e) => {
    const d = e.target.value, live = ['tunnel:', 'line:'].some((k) => l.dest.startsWith(k) && d.startsWith(k))
      && (l.devices || (d === 'line:both') === (l.dest === 'line:both') || !l.entries.some((x) => /^(domain|full|geosite|keyword|regexp):/.test(x)));   // the DNS of the names changes too
    if (!live && !l.off && !await ask('مقصد «' + l.name + '»: ' + destName(d) + '. ' + RESTART_WARN)) return render();
    await rAct('set_list_dest?name=' + l.name + '&dest=' + encodeURIComponent(d), {}, 'ذخیره شد'); } },
    [...new Set([...destOptions(), l.dest])].map((d) => h('option', { value: d, selected: d === l.dest }, destName(d))));
}
function ruleStop(l, i, n) {
  const k = 'r:' + l.name, open = openBox.has(k), ent = open ? l.entries : l.entries.slice(0, 3);
  const li = h('li', { class: 'stop ' + rKind(l.dest) + (l.off ? ' off' : '') + (open ? ' open' : ''), 'data-q': [l.name, ...l.entries, ...(l.devices || []).map(macName)].join(' ').toLowerCase(),
    ondragover: (e) => { if (rDrag != null && rDrag !== i) { e.preventDefault(); li.classList.add(i < rDrag ? 'before' : 'after'); } }, ondragleave: () => li.classList.remove('before', 'after'),
    ondrop: (e) => { e.preventDefault(); const from = rDrag; rDrag = null; li.classList.remove('before', 'after'); if (from != null && from !== i) moveList(S.rlists.lists[from], i); } },
    h('span', { class: 'no', draggable: 'true', title: 'برای عوض کردن ترتیب بکشید', ondragstart: (e) => { rDrag = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', l.name); }, ondragend: () => { rDrag = null; } }, i + 1),
    h('div', { class: 'what' },
      h('div', { class: 'nm' }, h('button', { type: 'button', class: 'rn', 'aria-expanded': String(open), onclick: () => tgl(k) }, h('b', {}, l.name), h('i', {}, open ? '▴' : '▾')),
        l.network || l.port ? h('span', { class: 'chip' }, [l.network, l.port].filter(Boolean).join(' ')) : null, l.devices ? h('span', { class: 'chip acc' }, 'فقط ' + l.devices.map(macName).join('، ')) : null, l.off ? h('span', { class: 'mut small' }, 'خاموش') : null),
      h('div', { class: 'ents' }, l.devices && !l.entries.length ? h('span', { class: 'mut small' }, 'هر چه به این‌جا برسد') : null, ent.map((x) => h('span', { class: 'chip' }, h('span', {}, x.replace(/^domain:/, '')))),
        l.entries.length > ent.length ? h('button', { type: 'button', class: 'lnk', onclick: () => tgl(k) }, (l.entries.length - ent.length) + ' مورد دیگر') : null),
      open ? h('div', { class: 'row' }, btn('ویرایش', () => editList(l), 'sm'), btn('▲ بالاتر', () => moveList(l, i - 1), 'sm', { disabled: !i }), btn('▼ پایین‌تر', () => moveList(l, i + 1), 'sm', { disabled: i === n - 1 }),
        btn('حذف', async () => { if (await ask('قانون «' + l.name + '» حذف شود؟ ' + (l.off ? '' : RESTART_WARN))) await rAct('list_delete?name=' + l.name, {}, 'حذف شد'); }, 'sm danger')) : null),
    h('span', { class: 'way', 'aria-hidden': 'true' }), ruleDest(l),
    h('input', { type: 'checkbox', class: 'sw', role: 'switch', checked: !l.off, 'aria-label': 'فعال بودن قانون ' + l.name, title: l.off ? 'خاموش: نگه داشته شده ولی اعمال نمی‌شود' : 'فعال', onchange: () => toggleList(l) }));
  return li;
}
function rulesFlow(lists) {
  const kind = S.rkind || 'all', cnt = (k) => lists.filter((l) => k === 'all' || rKind(l.dest) === k).length;
  const ol = h('ol', { class: 'flow' });
  const find = () => { const q = (S.rq || '').trim().toLowerCase(); for (const li of ol.querySelectorAll('.stop')) li.hidden = !!q && !li.dataset.q.includes(q); };
  ol.append(h('li', { class: 'end' }, h('span', { class: 'no' }, icon('dash')), h('div', { class: 'what mut' }, 'ترافیک دستگاه‌های خانه از این‌جا وارد می‌شود')),
    ...lists.map((l, i) => kind === 'all' || rKind(l.dest) === kind ? ruleStop(l, i, lists.length) : null).filter(Boolean),
    h('li', { class: 'end tunnel' }, h('span', { class: 'no' }, icon('tunnels')), h('div', { class: 'what' }, h('b', {}, 'بقیه ترافیک'), h('div', { class: 'mut small' }, 'هر چه با هیچ قانونی جور نشد')),
      h('span', { class: 'way', 'aria-hidden': 'true' }), h('b', { class: 'dst' }, 'تونل پیش‌فرض · ' + ccName((S.router || {}).tunnel || ''))));
  find();
  return h('div', { class: 'sec' }, h('h2', {}, 'قانون‌های مسیریابی', h('span', { class: 'spacer' }),
      btn('همگام‌سازی تونل‌ها', async () => { const j = await rAct('v2_sync', {}, 'همگام شد'); if (j && j.restarted) toast('xray روتر دوباره راه افتاد'); }, 'sm ghost'), btn('یافتن دامنه‌ها', () => { S.pv = 'find'; switchTab('paths'); }, 'sm'), btn('قانون تازه', () => editList(null), 'sm pri')),
    h('div', { class: 'row' }, seg(Object.entries(RKIND).filter(([k]) => k === 'all' || cnt(k)).map(([k, t]) => [k, t + ' ' + cnt(k)]), kind, (v) => { S.rkind = v; render(); }), h('span', { class: 'spacer' }),
      h('input', { type: 'search', placeholder: 'جست‌وجو در نام و ورودی‌ها', 'aria-label': 'جست‌وجو در قانون‌ها', value: S.rq || '', oninput: (e) => { S.rq = e.target.value; find(); } })),
    h('div', { class: 'card' }, ol));
}
function renderRouting(b) {
  if (noRouter()) return b.replaceChildren(routerLinkCard());
  const r = S.router, L = S.rlists;
  if (!r || !L) { b.replaceChildren(h('div', { class: 'empty' }, S.routerErr || 'در حال خواندن از روتر…')); return; }
  const prim = r.failover && IFL[r.failover.primary];
  const sel = defTunPick();
  const lists = L.lists;
  b.replaceChildren(
    h('div', { class: 'grid2' },
      h('div', { class: 'card' }, h('h2', {}, 'تونل پیش‌فرض'), h('div', { class: 'mut' }, 'ترافیکی که با هیچ قانونی جور نمی‌شود (سایت‌های خارجی). تعویض فوری است و چیزی قطع نمی‌شود.'),
        h('div', { class: 'row' }, sel, r.running ? chip('nuctun فعال', 'ok') : chip('nuctun خاموش', 'bad'))),
      h('div', { class: 'card' }, h('h2', {}, 'مودم ترافیک مستقیم'), h('div', { class: 'mut' }, 'سایت‌های ایرانی و قانون‌های «مستقیم» از این مودم می‌روند؛ اگر قطع شود یا وبش کار نکند، روتر در چند ثانیه به دیگری می‌رود و پس از پایدار شدنش برمی‌گردد. انتخاب دستی فوری است.'),
        h('div', { class: 'row' }, seg(routerLines(), prim, async (l) => { if (!await ask('مودم اصلی روتر ' + LN[l] + ' شود؟')) return render(); await rAct('set_modem?line=' + l, {}, 'مودم اصلی: ' + LN[l]); }),
          (r.modems || []).map((m) => chip((MN[m.id] || m.name) + ' ' + (m.state === 'up' && !m.wait && m.ping != null ? m.ping + ' ms' : modemT(m)), modemCls(m))))),
      srvPathCard()),
    routeCard(),
    rulesFlow(lists),
    h('div', { class: 'mut small mt2' }, 'قانون خاموش نگه داشته می‌شود ولی اعمال نمی‌شود. تغییر قانون‌ها (به‌جز تعویض یک تونل با تونل دیگر، یا یک مودم با مودم دیگر) ' + RESTART_WARN),
    dnsCard() || '', geoCard() || '');
}
// targets typed or pasted: full URLs become their host name (https://claude.ai/new -> claude.ai), up to 20
const targets = (s) => [...new Set(s.trim().split(/[\s,،]+/).map((t) => t.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').toLowerCase()).filter(Boolean))].slice(0, 20);
const RT_DEF = 'claude.ai chatgpt.com gemini.google.com google.com youtube.com instagram.com telegram.org x.com github.com digikala.com aparat.com 8.8.8.8';
let routeCardEl;   // built once: the routing tab re-renders every 10 s and must not wipe the query or its result (it did)
function routeCard() {
  if (routeCardEl) { routeCardEl.fillDev(); return routeCardEl; }
  const q = h('input', { type: 'text', class: 'ltr', placeholder: 'مثلاً claude.ai digikala.com یا آدرس کامل' });
  const dev = h('select', { 'aria-label': 'از دید کدام دستگاه' });
  const fillDev = () => {   // only devices with a rule of their own see another path
    if (document.activeElement === dev) return;
    const v = dev.value, ms = knownMacs().filter((m) => devRules(m).length);
    dev.hidden = !ms.length;
    dev.replaceChildren(h('option', { value: '' }, 'دستگاه‌های بی قانون ویژه'), ...ms.map((m) => h('option', { value: m, selected: m === v }, macName(m))));
  };
  const res = h('div', { class: 'ev' });
  const defs = () => { try { return localStorage.getItem('v2p_rtdef') || RT_DEF; } catch (e) { return RT_DEF; } };
  const test = async () => {
    const t = targets(q.value);
    if (!t.length) return toast('دامنه یا IP بنویسید', true);
    q.value = t.join(' ');
    res.replaceChildren(h('div', { class: 'mut' }, 'در حال بررسی ' + t.length + ' مقصد…'));
    try {
      const j = await api('/router/route_test?q=' + encodeURIComponent(t.join(',')) + (dev.value ? '&dev=' + dev.value : ''));
      res.replaceChildren(...j.results.map((x) => h('div', {}, h('b', { class: 'ltr' }, x.target), x.error ? h('span', { class: 'bad' }, x.error)
        : h('span', {}, 'قانون ', h('b', {}, x.list), ' ← ', destName(x.dest), x.exit && x.exit.startsWith('tunnel ') ? ' (' + ccName(x.exit.slice(7).toLowerCase()) + ')' : ''))));
    } catch (e) { res.replaceChildren(h('div', { class: 'bad' }, e.message)); }
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); test(); } });
  const saveDef = () => {
    const t = targets(q.value);
    if (!t.length) return toast('اول دامنه‌ها را بنویسید', true);
    try { localStorage.setItem('v2p_rtdef', t.join(' ')); toast('فهرست پیش‌فرض ذخیره شد (' + t.length + ' مقصد، در همین مرورگر)'); } catch (e) { toast(e.message, true); }
  };
  const resetDef = () => { try { localStorage.removeItem('v2p_rtdef'); } catch (e) {} q.value = RT_DEF; toast('فهرست پیش‌فرض برگشت'); };
  routeCardEl = h('div', { class: 'sec card' }, h('h2', {}, 'آزمون مسیر'),
    h('div', { class: 'mut' }, 'هر مقصد با کدام قانون جور می‌شود و از کدام خروجی می‌رود (چیزی از روتر بیرون نمی‌رود). تا ۲۰ مقصد با فاصله یا ویرگول.'),
    h('div', { class: 'row' }, q, dev, btn('بررسی', test, 'pri'), btn('آزمون پیش‌فرض‌ها', () => { q.value = defs(); test(); }, 'sm'),
      btn('ذخیره به‌عنوان پیش‌فرض', saveDef, 'sm ghost'), btn('پیش‌فرض اولیه', resetDef, 'sm ghost')), res);
  routeCardEl.fillDev = fillDev; fillDev();
  return routeCardEl;
}
let dnsCardEl;   // built once per DNS setting: the routing tab re-renders every 10 s and must not wipe what is being typed
function dnsCard() {   // dns.tunnel / dns.direct of nuctun.json, and which server and addresses a domain gets
  const d = S.rlists && S.rlists.dns;
  if (!d) return null;
  const key = d.tunnel + '|' + d.direct;
  if (dnsCardEl && dnsCardEl.dataset.key === key) return dnsCardEl;
  const tun = h('input', { type: 'text', class: 'ltr', value: d.tunnel }), dir = h('input', { type: 'text', class: 'ltr', value: d.direct });
  const q = h('input', { type: 'text', class: 'ltr', placeholder: 'مثلاً digikala.com claude.ai' });
  const res = h('div', { class: 'ev' });
  const test = async () => {
    res.replaceChildren(h('div', { class: 'mut' }, '…'));
    try {
      const j = await api('/router/dns_test?q=' + encodeURIComponent(targets(q.value).join(',')));
      res.replaceChildren(...j.results.map((x) => h('div', {}, h('b', { class: 'ltr' }, x.target), x.error ? h('span', { class: 'bad' }, x.error)
        : h('span', {}, 'قانون ', h('b', {}, x.list), ' ← DNS ', h('span', { class: 'ltr' }, x.dns), ' ← ',
          x.ips.length ? h('span', { class: 'ltr' }, x.ips.join(' ، ')) : h('span', { class: x.dest === 'block' ? 'mut' : 'bad' }, x.dest === 'block' ? 'مسدود (پاسخ خالی)' : x.dns_error)))));
    } catch (e) { res.replaceChildren(h('div', { class: 'bad' }, e.message)); }
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); test(); } });
  const save = async () => {
    const body = { tunnel: tun.value.trim(), direct: dir.value.trim() };
    if (body.tunnel === d.tunnel && body.direct === d.direct) return toast('تغییری نیست');
    if (!await ask('DNS روتر عوض شود؟ ' + RESTART_WARN)) return;
    toast('در حال ذخیره روی روتر…');
    const j = await rAct('dns_save', body, 'DNS ذخیره شد');
    if (j) { S.rlists.dns = j.dns; render(); }
  };
  dnsCardEl = h('div', { class: 'sec card', 'data-key': key }, h('h2', {}, 'DNS'),
    h('div', { class: 'mut' }, 'نام‌های قانون‌های «مستقیم» از DNS مستقیم (داخلی) پاسخ می‌گیرند؛ بقیه از DNS تونل که از راه همان تونل پرسیده می‌شود. برای هر کدام تا ۳ سرور بنویسید: اولی به کار می‌رود و اگر تا ۲ ثانیه جواب ندهد، بعدی پرسیده می‌شود.'),
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, h('span', {}, 'DNS تونل (1.1.1.1 ، tcp://1.1.1.1:53 یا https://1.1.1.1/dns-query)؛ پشتیبان‌ها با ویرگول'), tun),
      h('label', { class: 'field' }, h('span', {}, 'DNS مستقیم (ip:port، مثلاً 78.157.42.100:53)؛ پشتیبان‌ها با ویرگول'), dir)),
    h('div', { class: 'row' }, btn('ذخیره DNS', save, 'sm')),
    h('h2', { class: 'mt3' }, 'آزمون DNS: این دامنه از کدام DNS و چه IPی می‌گیرد'),
    h('div', { class: 'row' }, q, btn('بررسی', test, 'pri sm')), res);
  return dnsCardEl;
}
function geoCard() {   // geoip.dat / geosite.dat of the router: source, file dates, update (nuctun-geo.sh through the tunnel)
  const g = S.geo;
  if (!g) return h('div', { class: 'sec card' }, h('h2', {}, 'فایل‌های geo'), h('div', { class: 'mut' }, 'در حال خواندن…'));
  const f = (k) => g.files[k] ? h('span', {}, h('b', { class: 'ltr' }, k + '.dat'), ' ', fmtT(g.files[k].mtime), ' · ', num((g.files[k].size / 1048576).toFixed(1) + ' MB')) : h('span', { class: 'bad' }, k + '.dat نیست');
  const run = (mode) => async () => {
    if (mode === 'install' && !await ask('فایل‌ها از منبع دریافت، بررسی و نصب می‌شوند. ' + RESTART_WARN)) return;
    if (await rAct('geo_update?mode=' + mode, {}, mode === 'check' ? 'بررسی آغاز شد…' : 'به‌روزرسانی آغاز شد…')) { S.geo.running = true; render(); }
  };
  const l = g.last;
  return h('div', { class: 'sec card' }, h('h2', {}, 'فایل‌های geo (geoip:… و geosite:… در قانون‌ها)'),
    h('div', { class: 'mut' }, 'منبع: ', g.custom ? h('span', { class: 'ltr' }, g.source.geosite) : 'Chocolate4U (Iran-v2ray-rules)',
      g.cron ? ' · خودکار: هر جمعه (cron ' + g.cron + ' به وقت گرینویچ)' : ''),
    h('div', { class: 'row' }, f('geoip'), f('geosite')),
    h('div', { class: 'row' }, btn('بررسی منبع', run('check'), 'sm', { disabled: g.running }), btn('به‌روزرسانی الان', run('install'), 'sm pri', { disabled: g.running }),
      btn('تغییر منبع', geoSource, 'sm ghost'),
      g.running ? chip('در حال اجرا…', 'warn') : l ? chip((l.mode === 'check' ? 'آخرین بررسی ' : 'آخرین به‌روزرسانی ') + fmtT(l.t) + ': ' + l.msg, l.ok ? 'ok' : 'bad') : null));
}
function geoSource() {
  const g = S.geo;
  dialog('منبع فایل‌های geo', (f, close) => {
    const ip = h('input', { type: 'url', class: 'ltr', value: g.source.geoip }), site = h('input', { type: 'url', class: 'ltr', value: g.source.geosite });
    f.append(h('div', { class: 'mut' }, 'نشانی مستقیم دو فایل (https). دریافت از راه تونل انجام می‌شود و فایل‌ها پیش از نصب بررسی می‌شوند: باید geoip:ir و همه geosite:… فهرست‌ها را داشته باشند.'),
      h('label', { class: 'field' }, h('span', {}, 'geoip.dat'), ip), h('label', { class: 'field' }, h('span', {}, 'geosite.dat'), site),
      h('div', { class: 'row' }, btn('Chocolate4U', () => { ip.value = g.default + '/geoip.dat'; site.value = g.default + '/geosite.dat'; }, 'sm ghost')),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => {
        const body = { geoip: ip.value.trim(), geosite: site.value.trim() };
        if (body.geoip === g.default + '/geoip.dat' && body.geosite === g.default + '/geosite.dat') body.reset = true;
        close(); if (await rAct('geo_source', body, 'منبع ذخیره شد؛ برای دریافت «بررسی منبع» یا «به‌روزرسانی الان» را بزنید')) refreshGeo();
      }, 'pri'), btn('انصراف', close, 'ghost')));
  });
}
async function toggleList(l) {   // off: the rule stays in the file but is not applied (its traffic goes to the next rule / default tunnel)
  if (!await ask('قانون «' + l.name + '» ' + (l.off ? 'فعال' : 'خاموش') + ' شود؟ ' + RESTART_WARN)) return render();
  await rAct('list_save', { ...l, off: !l.off }, l.off ? 'فعال شد' : 'خاموش شد');
}
async function moveList(l, to) { if (l.off || await ask('ترتیب عوض شود؟ ' + RESTART_WARN)) await rAct('list_move?name=' + l.name + '&to=' + to, {}, 'جابه‌جا شد'); }
function editList(l, add) {   // add: {name, entries} of the domain finder: put into the new rule, or under the entries of l
  dialog(l ? 'ویرایش قانون «' + l.name + '»' : 'قانون تازه', (f, close) => {
    const name = h('input', { type: 'text', class: 'ltr', value: l ? l.name : (add && add.name) || '', disabled: !!l, placeholder: 'a-z 0-9 _' });
    const dest = h('select', {}, [...new Set([...destOptions(), ...(l ? [l.dest] : [])])].map((d) => h('option', { value: d, selected: l ? d === l.dest : d === 'tunnel' }, destName(d))));
    const ent = h('textarea', { style: 'min-height:180px' }); ent.value = [...new Set([...(l ? l.entries : []), ...(add ? add.entries : [])])].join('\n');
    const net = h('select', {}, [['', 'همه'], ['tcp', 'tcp'], ['udp', 'udp'], ['tcp,udp', 'tcp,udp']].map(([k, t]) => h('option', { value: k, selected: l ? (l.network || '') === k : !k }, t)));
    const port = h('input', { type: 'text', class: 'ltr', value: l && l.port ? l.port : '', placeholder: '443 یا 80,443 یا 1000-2000' });
    const devs = S.rlists.devices ? knownMacs().map((m) => [m, h('input', { type: 'checkbox', checked: !!(l && (l.devices || []).includes(m)) })]) : null;   // an older router program does not know the field
    f.append(h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'نام'), name), h('label', { class: 'field' }, h('span', {}, 'مقصد'), dest)),
      h('label', { class: 'field' }, h('span', {}, 'ورودی‌ها، هر خط یکی: domain:example.com ، full:a.b.com ، geosite:ir ، geoip:ir ، 1.2.3.0/24'), ent),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'شبکه'), net), h('label', { class: 'field' }, h('span', {}, 'پورت'), port)),
      devs ? h('div', { class: 'field' }, h('span', {}, 'دستگاه‌ها (هیچ‌کدام = همه)'), h('div', { class: 'pick' }, devs.map(([m, c]) => h('label', {}, c, h('span', { class: 'nm' }, macName(m)), /^.[26ae]/.test(m) ? chip('MAC تصادفی') : null, h('span', { class: 'mut small ltr' }, m))))) : null,
      devs ? h('div', { class: 'mut' }, 'قانون دستگاه بی ورودی یعنی همه سایت‌های خارجی آن. قانون‌های بالاتر زودتر اعمال می‌شوند و قانون تازه آخر فهرست می‌نشیند؛ پس قانون‌های سرویس‌ها (مثل claude) و سایت‌های ایرانی مثل قبل می‌مانند. اگر باید از آن‌ها جلو بزند (مثلاً بستن یک سایت ایرانی برای یک دستگاه)، با ▲ بالاتر ببریدش. دستگاه با MAC شناخته می‌شود و عوض شدن IP اثری ندارد. گوشی با MAC تصادفی: در تنظیم همین وای‌فای «آدرس خصوصی» را ثابت بگذارید؛ اگر عوض شود، گوشی مثل بقیه دستگاه‌ها می‌رود.') : null,
      h('div', { class: 'mut' }, '«' + LN.both + ' (تجمیع)» برای دانلود چنداتصالی (مثل IDM): سایت با IP ایرانی مستقیم و سایت خارجی از تونل تجمیع می‌رود. از حجم همه مودم‌ها می‌خورد؛ سایتی که لینک را به IP قفل کند ممکن است خطا بدهد. دامنه را با domain: یا full: بنویسید، نه geosite:.'),
      h('div', { class: 'mut' }, 'بی نوشتن دامنه: «مستقیم تجمیعی» را در بخش «پورت‌های مستقیم روتر» ببینید (همیشه مستقیم، خارجی هم).'),
      h('div', { class: 'mut' }, l && l.off ? 'این قانون خاموش است: پس از ذخیره هم خاموش می‌ماند و چیزی قطع نمی‌شود.' : RESTART_WARN),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => {
        const body = { off: !!(l && l.off), name: l ? l.name : name.value.trim(), dest: dest.value, entries: ent.value.split(/\n+/).map((x) => x.trim()).filter(Boolean), network: net.value, port: port.value.trim(), ...(devs ? { devices: devs.filter(([, c]) => c.checked).map(([m]) => m) } : {}) };
        if (!/^[a-z0-9_]{1,24}$/.test(body.name)) return toast('نام: a-z 0-9 _ تا ۲۴ نویسه', true);
        close(); toast('در حال ذخیره روی روتر…'); await rAct('list_save', body, 'ذخیره شد');
      }, 'pri'), btn('انصراف', close, 'ghost')));
  });
}

// ---------- router tab: OpenWrt services through /rpanel/* (nucpanel CGI) and /router/* (nuctun CGI) ----------
async function pAct(path, body, okMsg) {
  const j = await act('/rpanel/' + path, body, okMsg);
  if (j) refreshRtab();
  return j;
}
function renderRouter(b) {
  if (noRouter()) return b.replaceChildren(routerLinkCard());
  const secs = [['use', 'سرویس و مصرف', () => [ntCard(), trafficCard(), vis('snap') && !(S.health && S.health.router && S.health.router.proxmox === false) && snapCard()]], vis('ks') && ['ks', 'Kill switch', () => [ksCard()]],
    ['lines', (vis('ip6') ? 'IPv6 و ' : '') + 'آزمون سرور', () => [vis('ip6') && ip6Card(), srvCard()]]].filter(Boolean);   // sub-pages of the router tab
  const cur = secs.find((x) => x[0] === S.rsec) || secs[0];
  b.replaceChildren(h('div', { class: 'row' }, seg(secs.map(([id, tx]) => [id, tx]), cur[0], (v) => { S.rsec = v; render(); scrollTo(0, 0); })), ...cur[2]().filter(Boolean));
}
const IP6 = { off: 'خاموش', router: 'فقط روتر', lan: 'همه دستگاه‌ها' };
function ip6Card() {   // IPv6 over one modem (ipv6-mode on the router); devices reach only the direct destinations with it
  const v = S.ip6, nm = (v && MN[v.iface]) || 'مودم';
  if (!v) return h('div', { class: 'sec card' }, h('h2', {}, 'IPv6'), h('div', { class: 'mut' }, S.ip6Err || 'در حال خواندن…'));
  return h('div', { class: 'sec card' }, h('h2', {}, 'IPv6'),
    h('div', { class: 'mut' }, 'IPv6 روتر فقط از «' + nm + '» می‌آید.'),
    h('div', { class: 'row' }, seg(Object.entries(IP6), v.mode, async (m) => {
      if (m === 'lan' && !await ask('IPv6 برای همه دستگاه‌های خانه روشن شود؟')) return render();
      toast('در حال تنظیم روتر، چند ثانیه…');
      if (!await pAct('ipv6?mode=' + m, {}, 'IPv6: ' + IP6[m])) render();
    }), v.mode === 'off' ? null : v.addr ? chip(v.ping != null ? 'وصل · ' + lri(v.ping + ' ms') : 'بی پاسخ', v.ping != null ? 'ok' : 'warn') : chip(nm + ' نشانی نداده', 'bad'),
      v.addr ? h('span', { class: 'mut', dir: 'ltr' }, v.addr) : null),
    h('div', { class: 'mut small' }, 'با «همه دستگاه‌ها»، IPv6 فقط به مقصدهای ایرانی و قانون‌های «مستقیم» راه دارد و حجمش از «' + nm + '» است. IPv6 خارجی رد می‌شود تا از تونل (IPv4) برود و IP ایران دیده نشود.'));
}
async function refreshSrv() { try { S.srv = await api('/srvtest'); } catch (e) {} rerender(['router']); }
const SRV_ERR = { timeout: 'وصل نشد', 'no answer': 'پاسخ نداد', reset: 'رد شد', closed: 'بسته شد', 'bad reply': 'پاسخ نادرست' };
const SRV_T = { tcp: 'TCP', sql: 'SQL Server', http: 'HTTP', https: 'HTTPS' }, SRV_PORT = { sql: 1433, http: 80, https: 443 };
function srvDlg(t) {   // add or change one server test
  const v = t || { type: 'tcp', port: '', path: '/', n: 15 };
  dialog(t ? 'ویرایش ' + t.name : 'آزمون سرور تازه', (f, close) => {
    const inp = (val, ph, cls = 'ltr', type = 'text') => h('input', { type, class: cls, placeholder: ph, value: val ?? '' });
    const fld = (lab, el) => h('label', { class: 'field' }, h('span', {}, lab), el);
    const name = inp(v.name, 'مثل: سرور شرکت', ''), host = inp(v.host, 'server.example.com'), port = inp(v.port, '443', 'ltr', 'number');
    const path = inp(v.path || '/', '/health'), n = inp(v.n, '15', 'ltr', 'number'), pathBox = fld('مسیر', path);
    let type = v.type;
    const sync = () => pathBox.classList.toggle('hide', !type.startsWith('http')); sync();
    f.append(fld('نام', name),
      h('div', { class: 'field' }, h('span', {}, 'نوع'), seg(Object.entries(SRV_T), type, (x) => { if (!port.value || +port.value === SRV_PORT[type]) port.value = SRV_PORT[x] || ''; type = x; sync(); })),
      h('div', { class: 'grid2' }, fld('آدرس سرور', host), fld('پورت', port)), pathBox, fld('تعداد اتصال (۱ تا ۳۰، هر ثانیه یکی)', n),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => {
        const nm = name.value.trim(), hs = host.value.trim(), pt = +port.value, k = +n.value;
        if (!nm || !hs) return toast('نام و آدرس لازم است', true);
        if (!(Number.isInteger(pt) && pt > 0 && pt < 65536)) return toast('پورت باید ۱ تا ۶۵۵۳۵ باشد', true);
        if (!(Number.isInteger(k) && k > 0 && k <= 30)) return toast('تعداد باید ۱ تا ۳۰ باشد', true);
        const j = await act('/srvtest/save', { id: t ? t.id : '', name: nm, type, host: hs, port: pt, path: path.value.trim(), n: k }, 'ذخیره شد');
        if (j) { S.srv = j; if (!t) S.srvSel = j.tests[j.tests.length - 1].id; close(); render(); }
      }, 'pri'), btn('انصراف', close, 'ghost')));
  });
}
function srvCard() {   // path of each modem to the servers of the user's list (v2ray-api srv_test): ping, MTU, connections, line speed
  const tests = (S.srv && S.srv.tests) || [], t = tests.find((x) => x.id === S.srvSel) || tests[0];
  const head = h('h2', {}, 'آزمون مسیر سرور', h('span', { class: 'spacer' }), btn('آزمون تازه', () => srvDlg(), 'sm', { disabled: !S.srv }));
  if (!t) return h('div', { class: 'sec card' }, head, h('div', { class: 'mut' }, S.srv ? 'سروری که کیفیت راهش برایتان مهم است (سایت، SQL Server یا هر پورت TCP) اضافه کنید تا راه هر مودم تا آن سنجیده شود.' : 'در حال خواندن…'));
  const runs = S.srv.runs.filter((x) => x.test === t.id);
  const run = async () => {
    if (S.srvRun) return;
    S.srvRun = true; render(); toast('آزمون «' + t.name + '»، حدود یک دقیقه…');
    try { S.srv = await api('/srvtest', { id: t.id }); toast('آزمون «' + t.name + '» تمام شد'); } catch (e) { toast(e.message, true); }
    S.srvRun = false; render();
  };
  const del = async () => {
    if (!await ask('آزمون «' + t.name + '» و نتیجه‌هایش حذف شود؟')) return;
    const j = await act('/srvtest/delete', { id: t.id }, 'حذف شد'); if (j) { S.srv = j; render(); }
  };
  const ms = (v) => v == null ? '—' : num(v + ' ms');
  const relay = (y) => !y ? h('td', {}, '—') : h('td', {}, chip(y.ok + ' از ' + y.n, y.ok === y.n ? 'ok' : y.ok ? 'warn' : 'bad'), ' ', ms(y.avg),
    y.max != null ? h('span', { class: 'mut small' }, ' بیشینه ' + y.max) : null,
    Object.keys(y.errs || {}).length ? h('div', { class: 'mut small' }, Object.entries(y.errs).map(([k, n]) => (SRV_ERR[k] || k) + ' ' + n).join('، ')) : null,
    y.ok443 ? h('div', { class: 'mut small', title: 'اتصال TCP ساده به پورت 443 همان سرور، هم‌زمان: اگر این سالم است و آزمون نه، مشکل خاص همان پورت است' }, 'پورت 443: ' + y.ok443 + ' از ' + y.n) : null);
  const cell = (r) => {
    const p = r.ping || {}, sp = r.speed || {};
    return [h('td', {}, ms(p.avg), h('span', { class: 'mut small' }, ' ± ' + (p.jitter ?? '—'))),
      h('td', {}, chip(p.loss + '٪', p.loss >= 5 ? 'bad' : p.loss > 0 ? 'warn' : 'ok')),
      h('td', {}, r.mtu ? chip(r.mtu, r.mtu < 1500 ? 'warn' : 'ok') : chip('نرسید', 'bad')),
      relay(r.relay),
      h('td', {}, num(sp.down == null ? '—' : sp.down)), h('td', {}, num(sp.up == null ? '—' : sp.up))];
  };
  return h('div', { class: 'sec card' }, head,
    tests.length > 1 ? h('div', { class: 'row' }, seg(tests.map((x) => [x.id, x.name]), t.id, (v) => { S.srvSel = v; render(); })) : null,
    h('div', { class: 'row' }, h('b', {}, t.name), chip(SRV_T[t.type]), h('span', { class: 'mut ltr' }, t.host + ':' + t.port + t.path), h('span', { class: 'spacer' }),
      btn(S.srvRun ? 'در حال آزمون…' : 'آزمون', run, 'pri sm', { disabled: !!S.srvRun }), btn('ویرایش', () => srvDlg(t), 'sm', { disabled: !!S.srvRun }),
      btn('حذف', del, 'sm danger', { disabled: !!S.srvRun })),
    h('div', { class: 'mut' }, 'از ' + LN.both + ' با هم: ۳۰ پینگ، بزرگ‌ترین بسته‌ای که بی‌شکستن رد می‌شود (MTU، سالم = ۱۵۰۰)، ' + t.n + ' اتصال تازه' +
      (t.type === 'sql' ? ' تا پاسخ SQL Server (بدون رمز)' : t.type === 'tcp' ? '' : ' تا پاسخ صفحه') + '، و سرعت خود خط (Cloudflare).'),
    h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' },
      h('tr', {}, ['زمان', 'مودم', 'پینگ', 'گم‌شدن', 'MTU', 'اتصال', '↓ دانلود', '↑ آپلود'].map((x) => h('th', {}, x))),
      runs.length ? runs.slice(0, 10).flatMap((x, i) => LINES.map((l, k) => h('tr', { class: i === 0 ? 'cur' : '' },
        h('td', {}, k === 0 ? fmtEvT(x.t) : ''), h('td', {}, LN[l]), ...cell(x[l] || {}))))
        : h('tr', {}, h('td', { colspan: 8, class: 'mut' }, 'هنوز آزمونی نشده.')))));
}
function renderPaths(b) {   // own tab: live connections, history, xray log
  b.replaceChildren(pathsCard());
}
function snapCard() {   // Proxmox snapshot of the router VM (nucpanel-snapshot keeps the newest 3 panel-* snapshots)
  const last = (S.revents || []).filter((e) => e.kind === 'snapshot').slice(-3).reverse();
  return h('div', { class: 'sec card' }, h('h2', {}, 'نگهداری روتر'),
    h('div', { class: 'mut' }, 'یک snapshot از ماشین OpenWrt روی Proxmox؛ پیش از تغییرهای بزرگ بزنید. فقط سه snapshot آخرِ «panel-…» نگه داشته می‌شود. بازگردانی از خود Proxmox انجام می‌شود.'),
    h('div', { class: 'row' }, btn('snapshot روتر', async () => {
      if (!await ask('از روتر snapshot گرفته شود؟ (چند ثانیه، ترافیک قطع نمی‌شود)')) return;
      toast('در حال گرفتن snapshot…'); const j = await pAct('snapshot', {}); if (j) toast((j.output || '').trim() || 'انجام شد', !/ok/.test(j.output || ''));
    }, 'pri sm')),
    last.length ? h('div', { class: 'ev' }, last.map((e) => h('div', {}, h('time', {}, fmtEvT(e.t)), h('span', {}, rEvText(e))))) : null);
}
function outName(o) {   // xray outbound tag of nuctun (o-<cc>, l-<line>, direct, block) or the paths label (tunnel XX, line x)
  if (o === 'direct') return 'مستقیم';
  if (o === 'block') return 'مسدود';
  if (o === 'dns-direct') return 'DNS مستقیم';
  if (o === 'bypass') return 'ایران مستقیم (بی xray)';
  let m = /^(?:o-|tunnel )(.+)$/.exec(o); if (m) return 'تونل ' + ccName(m[1].toLowerCase());
  m = /^(?:l-|line )(.+)$/.exec(o); if (m) return 'مستقیم از ' + (LN[m[1]] || m[1]);
  return o;
}
async function ntCtl(a) {   // nuctun service: start / restart / stop (stop with the all-devices redirect needs force=1)
  const r = S.router || {}, all = r.redirect && r.redirect.device === 'all';
  if (a === 'restart' && !await ask('nuctun دوباره راه‌اندازی شود؟ ' + RESTART_WARN)) return;
  if (a === 'start' && !await ask('nuctun راه‌اندازی شود؟')) return;
  let q = '';
  if (a === 'stop') {
    if (!await ask('هشدار جدی: nuctun متوقف شود؟\n\n' + (all ? 'ریدایرکت برای همه دستگاه‌ها روشن است: با توقف، ترافیک همه دستگاه‌ها بی‌تونل و با IP ایران مستقیم از مودم بیرون می‌رود، سایت‌های فیلترشده باز نمی‌شوند و سرویس‌های kill switch بسته می‌شوند.' : 'xray و ریدایرکت nuctun برداشته می‌شوند.'))) return;
    if (all) { if (prompt('برای تأیید، کلمه STOP را بنویسید:') !== 'STOP') return toast('لغو شد'); q = '?force=1'; }
  }
  toast('در حال اجرا…');
  if (await rAct(a + q, {}, a === 'stop' ? 'nuctun متوقف شد' : 'nuctun راه افتاد')) refreshRtab();
}
async function redirectAll() {   // a new router: nothing goes through the tunnel before this
  if (!await ask('از این پس اینترنت همه دستگاه‌های شبکه از روتر به تونل برود؟ سایت‌های ایرانی مستقیم می‌مانند. اگر تونل قطع شود، سایت‌های خارجی باز نمی‌شوند.')) return;
  toast('در حال روشن کردن…');
  if (await rAct('start?redirect=all', {}, 'همه دستگاه‌ها از تونل می‌روند')) { await refreshRouter(); render(); }
}
function ntCard() {   // nuctun: service state, live speed and volume of each output, real exit (probe)
  const r = S.router;
  if (!r) return h('div', { class: 'sec card' }, h('h2', {}, 'سرویس nuctun'), h('div', { class: 'mut' }, S.routerErr || 'در حال خواندن…'));
  const sp = r.speed || {};
  const outs = Object.keys(sp).filter((k) => !['api', 'dns-out'].includes(k)).sort((a, b) => (sp[b].down_total + sp[b].up_total) - (sp[a].down_total + sp[a].up_total));
  const idle = outs.filter((k) => { const m = trOf('months', k); return !(sp[k].down + sp[k].up) && m && !(m.d + m.u); }), shown = openBox.has('idle') ? outs : outs.filter((k) => !idle.includes(k));
  const pr = [S.probe, r.probe].filter(Boolean).sort((x, y) => y.t - x.t)[0];   // the newer of a manual test and the router's cached one
  const dev = r.redirect ? (r.redirect.device === 'all' ? 'همه دستگاه‌ها' : r.redirect.device) : null;
  const pa = S.probeAll;
  return h('div', { class: 'sec card' },
    h('h2', {}, 'سرویس nuctun', h('span', { class: 'spacer' }),
      r.redirect ? null : btn('هدایت همه دستگاه‌ها', redirectAll, 'sm pri'), ' ', btn('راه‌اندازی', () => ntCtl('start'), 'sm', { disabled: r.running }), ' ', btn('راه‌اندازی دوباره', () => ntCtl('restart'), 'sm', { disabled: !r.running }), ' ',
      btn('توقف', () => ntCtl('stop'), 'sm danger', { disabled: !r.running })),
    h('div', { class: 'row' }, r.running ? chip('xray فعال (pid ' + r.pid + ')', 'ok') : chip('xray خاموش', 'bad'),
      dev ? chip('ریدایرکت: ' + dev + (r.redirect.guard ? ' · با نگهبان' : ''), r.redirect.device === 'all' ? 'acc' : 'warn') : chip('ریدایرکت خاموش', 'bad'),
      'تونل پیش‌فرض: ', h('b', {}, ccName(r.tunnel))),
    h('div', { class: 'row' }, 'خروجی واقعی: ', pr && pr.ok ? [h('b', { class: 'ltr' }, pr.ip), ' ', cn(pr.loc), ' · ', ms(pr.ms)] : pr ? h('span', { class: 'bad' }, 'ناموفق') : h('span', { class: 'mut' }, '—'),
      btn('آزمون خروجی', async () => { toast('در حال آزمون…'); try { S.probe = await api('/router/probe'); render(); } catch (e) { toast(e.message, true); } }, 'sm', { disabled: !r.running }),
      btn('آزمون همه تونل‌ها', async () => { toast('آزمون مستقیم هر تونل (تا ۱۵ ثانیه)…'); try { S.probeAll = (await api('/router/probe_all')).countries; render(); } catch (e) { toast(e.message, true); } }, 'sm ghost')),
    pa ? h('div', { class: 'ev' }, Object.keys(pa).sort().map((cc) => h('div', {}, h('b', {}, ccName(cc)), pa[cc].ok ? h('span', {}, h('span', { class: 'ltr' }, pa[cc].ip), ' ', cn(pa[cc].loc), ' · ', ms(pa[cc].ms)) : h('span', { class: 'bad' }, pa[cc].error || 'ناموفق')))) : null,
    h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' },
      h('tr', {}, ['خروجی', '↓ اکنون', '↑ اکنون', 'امروز', 'این ماه', 'از راه‌اندازی xray'].map((x) => h('th', {}, x))),
      outs.length ? shown.map((k) => h('tr', {}, h('td', {}, outName(k), ' ', h('span', { class: 'mut ltr' }, k)), h('td', {}, num(fmtRate(sp[k].down))), h('td', {}, num(fmtRate(sp[k].up))),
        h('td', {}, vol(trOf('days', k))), h('td', {}, vol(trOf('months', k))), h('td', {}, vol({ d: sp[k].down_total, u: sp[k].up_total })))) : h('tr', {}, h('td', { colspan: 6, class: 'mut' }, 'آماری نیست (xray خاموش است؟)')))),
    idle.length ? moreBtn('idle', idle.length + ' خروجی بی مصرف این ماه', 'پنهان کردن بی‌مصرف‌ها') : null,
    h('div', { class: 'mut small' }, 'امروز و این ماه را عامل روتر هر دقیقه جمع می‌زند و نگه می‌دارد (راه‌اندازی دوباره xray صفرشان نمی‌کند). ستون آخر از آخرین راه‌اندازی xray است.'));
}
// volume history of nuctun outputs (nucpanel agent): days (90) and months, {d: bytes down, u: bytes up} per outbound tag
const TR_SKIP = ['api', 'dns-out'];   // dns-out answers from xray's own DNS, whose queries already count in the outputs
function trOf(per, tag) {
  const T = S.traffic; if (!T) return null;
  const k = per === 'days' ? T.today : T.today.slice(0, 7);
  return ((T[per] || {})[k] || {})[tag] || { d: 0, u: 0 };
}
function trSum(o, tag) {
  return Object.entries(o || {}).filter(([k]) => tag ? k === tag : !TR_SKIP.includes(k)).reduce((a, [, v]) => ({ d: a.d + (v.d || 0), u: a.u + (v.u || 0) }), { d: 0, u: 0 });
}
const vol = (v) => !v ? h('span', { class: 'mut' }, '—') : h('div', {}, num(fmtB(v.d + v.u)), h('div', { class: 'mut num xs' }, '↓ ' + fmtB(v.d) + ' · ↑ ' + fmtB(v.u)));
function todayTable() {   // dashboard «حجم امروز»: today's volume of each router output (Tehran day), largest first
  const T = S.traffic;
  if (!T) return h('div', { class: 'mut' }, S.trafficErr || 'در حال خواندن…');
  const def = 'o-' + ((S.router || {}).tunnel || '');
  const rows = Object.entries((T.days || {})[T.today] || {}).filter(([k]) => !TR_SKIP.includes(k)).map(([k, v]) => [k, v.d || 0, v.u || 0])
    .filter((x) => x[1] + x[2] > 0).sort((a, b) => (b[1] + b[2]) - (a[1] + a[2]));
  const tot = rows.reduce((a, x) => [a[0] + x[1], a[1] + x[2]], [0, 0]), max = Math.max(1, ...rows.map((x) => x[1] + x[2]));
  return h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' },
    h('tr', {}, ['خروجی', '↓ دانلود', '↑ آپلود', 'جمع', ''].map((x) => h('th', {}, x))),
    rows.length ? rows.map(([k, d, u]) => h('tr', { class: k === def ? 'cur' : '' }, h('td', { title: k }, outName(k)),
      h('td', {}, num(fmtB(d))), h('td', {}, num(fmtB(u))), h('td', {}, h('b', {}, num(fmtB(d + u)))),
      h('td', { style: 'width:30%' }, h('div', { class: 'meter' }, h('i', { style: 'width:' + Math.round((d + u) * 100 / max) + '%;background:var(--acc)' })))))
      : h('tr', {}, h('td', { colspan: 5, class: 'mut' }, 'امروز هنوز ترافیکی شمرده نشده.')),
    rows.length ? h('tr', {}, h('td', {}, h('b', {}, 'جمع')), h('td', {}, num(fmtB(tot[0]))), h('td', {}, num(fmtB(tot[1]))), h('td', {}, h('b', {}, num(fmtB(tot[0] + tot[1])))), h('td', {})) : null));
}
function trafficCard() {
  const T = S.traffic;
  if (!T) return h('div', { class: 'sec card' }, h('h2', {}, 'آمار حجم'), h('div', { class: 'mut' }, S.trafficErr || 'در حال خواندن…'));
  const view = S.trView || 'days', tag = S.trOut || '', src = T[view] || {};
  const keys = Object.keys(src).sort().reverse().slice(0, view === 'days' ? 31 : 24);
  const tags = [...new Set([...Object.values(T.days || {}), ...Object.values(T.months || {})].flatMap((x) => Object.keys(x)))].filter((k) => !TR_SKIP.includes(k)).sort();
  const rows = keys.map((k) => [k, trSum(src[k], tag)]), tot = rows.reduce((a, [, v]) => ({ d: a.d + v.d, u: a.u + v.u }), { d: 0, u: 0 });
  const max = Math.max(1, ...rows.map(([, v]) => v.d + v.u));
  const lab = (k) => view === 'days' ? new Date(k + 'T12:00:00').toLocaleDateString(FA, { weekday: 'short', day: 'numeric', month: 'long' })
    : new Date(k + '-15T12:00:00').toLocaleDateString(FA + '-ca-gregory', { year: 'numeric', month: 'long' });
  return h('div', { class: 'sec card' },
    h('h2', {}, 'آمار حجم', h('span', { class: 'spacer' }),
      h('select', { onchange: (e) => { S.trOut = e.target.value; render(); } }, h('option', { value: '' }, 'همه خروجی‌ها'),
        tags.map((t) => h('option', { value: t, selected: t === tag }, outName(t) + ' · ' + t))), ' ',
      seg([['days', 'روزانه'], ['months', 'ماهانه']], view, (v) => { S.trView = v; render(); })),
    h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' },
      h('tr', {}, [view === 'days' ? 'روز' : 'ماه (میلادی)', '↓ دانلود', '↑ آپلود', 'جمع', ''].map((x) => h('th', {}, x))),
      rows.length ? (openBox.has('days') ? rows : rows.slice(0, 10)).map(([k, v]) => h('tr', { class: k === T.today || k === T.today.slice(0, 7) ? 'cur' : '' }, h('td', { title: k }, lab(k)),
        h('td', {}, num(fmtB(v.d))), h('td', {}, num(fmtB(v.u))), h('td', {}, h('b', {}, num(fmtB(v.d + v.u)))),
        h('td', { style: 'width:30%' }, h('div', { class: 'meter' }, h('i', { style: 'width:' + Math.round((v.d + v.u) * 100 / max) + '%;background:var(--acc)' })))))
        : h('tr', {}, h('td', { colspan: 5, class: 'mut' }, 'هنوز آماری جمع نشده (عامل روتر هر دقیقه می‌شمارد).')),
      rows.length ? h('tr', {}, h('td', {}, h('b', {}, 'جمع ' + rows.length + (view === 'days' ? ' روز' : ' ماه'))), h('td', {}, num(fmtB(tot.d))), h('td', {}, num(fmtB(tot.u))),
        h('td', {}, h('b', {}, num(fmtB(tot.d + tot.u)))), h('td', {})) : null)),
    h('div', { class: 'mut small' }, 'ترافیکی که از xray روتر رد می‌شود؛ روز به وقت تهران. روزها ۹۰ روز و ماه‌ها همیشه نگه داشته می‌شوند.'),
    rows.length > 10 ? moreBtn('days', 'همه ' + rows.length + ' ردیف', 'فقط ده ردیف') : null);
}
// ---------- real paths: live = conntrack of the router joined with the xray log (also Iran traffic that skips xray), log = xray access log ----------
const exitCls = (k) => k === 'block' ? 'bad' : k === 'bypass' || k === 'direct' || k.startsWith('line ') ? '' : 'acc';
const connOut = (r) => r.out === 'xray' ? 'xray (خروجی نامعلوم)' : r.out === 'bypass' ? 'ایران مستقیم' + (r.modem ? ' · ' + (MN[r.modem] || r.modem) : '') : outName(r.out);
const fmtSz = (b) => !b ? '—' : b < 1024 ? b + ' B' : fmtB(b);
const baseDom = (x) => {   // a.b.example.com -> example.com, x.digikala.co.ir -> digikala.co.ir
  const p = x.split('.'); if (p.length <= 2 || /^[0-9.]+$/.test(x)) return x;
  return p.slice(/^(co|com|ac|gov|org|net|edu|sch|id)$/.test(p[p.length - 2]) && p[p.length - 1].length === 2 ? -3 : -2).join('.');
};
const isPubIP = (x) => /^\d+\.\d+\.\d+\.\d+$/.test(x) && !/^(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(x);
async function loadOwners(ips) {   // owner network of bare-IP destinations (v2ray-api /ipowner, iptoasn table), once per IP
  const O = S.owners = S.owners || {}, need = [...new Set(ips)].filter((x) => isPubIP(x) && !(x in O)).slice(0, 500);
  if (!need.length) return;
  for (const x of need) O[x] = '';
  try { const j = await api('/ipowner?ips=' + need.join(',')); if (!j.ready) throw 0; for (const x of need) O[x] = j.owners[x] || ''; }
  catch (e) { for (const x of need) delete O[x]; return; }
  rerender(['paths']);
}
const ownOf = (ip) => ((S.owners || {})[ip] || {}).name || '';
const ownTag = (ip) => { const o = (S.owners || {})[ip]; return o ? h('span', { class: 'own', dir: 'auto', title: 'AS' + o.asn + ' · ' + o.cc }, o.name) : null; };
async function loadConns(draw = true) {
  try { S.conns = await api('/router/paths?live=1'); S.conns.at = Date.now(); S.connsErr = null; S.macs = { ...S.macs, ...S.conns.macs }; loadOwners(S.conns.rows.filter((r) => !r.host).map((r) => r.dst)); } catch (e) { S.connsErr = e.message; }
  if (draw) rerender(['paths']);
}
// modem a connection leaves through, the way the map draws it: Iran-direct by its masquerade interface, xray direct
// through the router's active modem, line X through that modem, a tunnel through the line its V2ray server uses now
function rowModem(r) {
  const R = S.router || {}, ms = R.modems || [], act = (ms.find((m) => m.active) || ms[0] || {}).id, LM = Object.fromEntries(Object.entries(IFL).map(([i, l]) => [l, i]));
  if (r.out === 'bypass') return r.modem;
  if (r.out === 'direct' || r.out === 'xray') return act;
  if (/^line /.test(r.out)) return LM[r.out.slice(5)];
  if (/^tunnel /.test(r.out)) { const t = tunById((R.v2 || {})[r.out.slice(7).toLowerCase()]), a = t && t.active; return a && a.line !== LAN ? LM[a.line] || act : ''; }
  return '';
}
function connRows() {   // filtered rows, grouped per S.pf.g (conn | host | dev)
  const f = S.pf, q = f.q.trim().toLowerCase();
  const rows = ((S.conns || {}).rows || []).filter((r) => (!f.dev || r.src === f.dev) && (!f.m || rowModem(r) === f.m) && (!f.out || r.out === f.out || (f.out === 'any-direct' && (r.out === 'direct' || r.out === 'bypass'))) && (!f.p || r.p === f.p) &&
    (!q || (r.host || '').toLowerCase().includes(q) || r.dst.includes(q) || r.src.includes(q) || devName(r.src).toLowerCase().includes(q) || (!r.host && ownOf(r.dst).toLowerCase().includes(q))));
  if (f.g === 'conn') return rows.map((r) => ({ ...r, key: r.host || r.dst }));
  const G = {};
  for (const r of rows) {
    const k = f.g === 'host' ? baseDom(r.host || r.dst) : r.src, g = G[k] = G[k] || { key: k, n: 0, up: 0, down: 0, outs: {}, set: new Set() };
    g.n++; g.up += r.up; g.down += r.down; g.outs[r.out] = (g.outs[r.out] || 0) + 1; g.set.add(f.g === 'host' ? r.src : baseDom(r.host || r.dst));
  }
  return Object.values(G).map((g) => ({ ...g, cnt: g.set.size }));
}
// phone (tables are cards): the first 30 rows and a button for the next ones; id = the table shown, another one starts at 30 again
const PHONE = matchMedia('(max-width: 600px)');
function pageRows(id, rows, redraw) {
  if (!PHONE.matches) return [rows, null];
  if (!S.pn || S.pn.id !== id) S.pn = { id, n: 30 };
  const left = rows.length - S.pn.n;
  return [rows.slice(0, S.pn.n), left > 0 ? btn('نمایش بیشتر (' + left + ' سطر مانده)', () => { S.pn.n += 30; redraw(); }, 'wide') : null];
}
function connBody() {
  const C = S.conns, f = S.pf, s = S.ps;
  if (!C) return [h('div', { class: 'mut' }, S.connsErr || 'در حال خواندن…')];
  const all = C.rows, rows = connRows(), by = {};
  for (const r of all) { const b = by[r.out] = by[r.out] || { n: 0, v: 0 }; b.n++; b.v += r.up + r.down; }
  const val = (r, k) => k === 'vol' ? r.up + r.down : r[k] ?? '';
  rows.sort((a, b) => { const x = val(a, s.k), y = val(b, s.k); return (typeof x === 'number' ? y - x : String(x).localeCompare(String(y))) * s.d; });
  const th = (k, tx) => sortTh(tx, s.k === k ? s.d : 0, () => { S.ps = { k, d: s.k === k ? -s.d : 1 }; drawConns(); }, ['▾', '▴']);
  const outChips = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => chip(connOut({ out: k }) + ' ' + n, exitCls(k)));
  const st = (r) => r.p === 'udp' ? h('span', { class: 'mut' }, 'UDP') : r.st === 'ESTABLISHED' ? chip('باز', 'ok') : r.st === 'UNREPLIED' || r.st === 'SYN_SENT' ? chip('بی‌پاسخ', 'warn') : h('span', { class: 'mut' }, 'بسته‌شده');
  const vols = (r) => [h('td', {}, num(fmtSz(r.down))), h('td', {}, num(fmtSz(r.up)))];
  const head = f.g === 'conn' ? [th('src', 'دستگاه'), th('key', 'مقصد'), th('out', 'خروجی'), th('down', '↓'), th('up', '↑'), th('st', 'وضعیت')]
    : f.g === 'host' ? [th('key', 'دامنه'), h('th', {}, 'خروجی‌ها'), th('cnt', 'دستگاه'), th('n', 'اتصال'), th('down', '↓'), th('up', '↑')]
      : [th('key', 'دستگاه'), h('th', {}, 'خروجی‌ها'), th('cnt', 'دامنه'), th('n', 'اتصال'), th('down', '↓'), th('up', '↑')];
  const pick = (k, v) => () => { S.pf[k] = S.pf[k] === v ? '' : v; render(); };
  const line = (r) => f.g === 'conn'
    ? h('tr', {}, h('td', {}, h('a', { href: '#', title: r.src, onclick: (e) => { e.preventDefault(); pick('dev', r.src)(); } }, devName(r.src))),
      h('td', { class: 'ltr wrap dest', title: r.p + ' ' + r.dst + ':' + r.port }, r.host || r.dst, ' ', h('span', { class: 'mut' }, (r.host ? r.dst + ':' : ':') + r.port), r.host ? null : ownTag(r.dst)),
      h('td', {}, chip(connOut(r), exitCls(r.out))), ...vols(r), h('td', {}, st(r)))
    : h('tr', {}, h('td', { class: f.g === 'dev' ? '' : 'ltr dest' }, f.g === 'dev' ? h('a', { href: '#', title: r.key, onclick: (e) => { e.preventDefault(); S.pf.g = 'conn'; pick('dev', r.key)(); } }, devLabel(r.key))
      : h('a', { href: '#', onclick: (e) => { e.preventDefault(); S.pf.g = 'conn'; S.pf.q = r.key; render(); } }, r.key), ownTag(r.key)),
      h('td', { class: 'wrap' }, outChips(r.outs), f.g === 'dev' ? devRuleChips((S.macs || {})[r.key]) : null), h('td', {}, num(r.cnt)), h('td', {}, num(r.n)), ...vols(r));
  const tot = rows.reduce((a, r) => ({ d: a.d + r.down, u: a.u + r.up }), { d: 0, u: 0 });
  const [page, more] = pageRows('live ' + f.g, rows.slice(0, 300), drawConns);
  return [
    h('div', { class: 'row' }, Object.entries(by).sort((a, b) => b[1].n - a[1].n).map(([k, b]) =>
      h('button', { type: 'button', class: 'chip ' + exitCls(k), style: 'cursor:pointer;border:0' + (f.out === k ? ';outline:2px solid currentColor' : ''), onclick: pick('out', k), title: 'فیلتر روی این خروجی' },
        connOut({ out: k }) + ' · ' + b.n + (b.v ? ' · ' + fmtSz(b.v) : '')))),
    h('div', { class: 'mut small' }, rows.length + (f.g === 'conn' ? ' اتصال' : f.g === 'host' ? ' دامنه' : ' دستگاه') + ' از ' + all.length + ' اتصال · ↓ ' + fmtSz(tot.d) + ' ↑ ' + fmtSz(tot.u) +
      (rows.length > 300 ? ' · ۳۰۰ سطر اول نشان داده می‌شود' : '')),
    h('div', { class: 'tblwrap tall' }, h('table', { class: 'tbl cmp' }, h('tr', {}, head),
      rows.length ? page.map(line) : h('tr', {}, h('td', { colspan: 6, class: 'mut' }, 'اتصالی با این فیلترها نیست.')))), more];
}
function drawConns() { const b = $('#pbody'); if (b) b.replaceChildren(...connBody().filter(Boolean)); }
function pathsCard() {
  S.pf = S.pf || { q: '', dev: '', out: '', m: '', p: '', g: PHONE.matches ? 'host' : 'conn' }; S.ps = S.ps || { k: 'vol', d: 1 };
  S.hq = S.hq || { day: 0, dev: '', g: 'host', q: '' }; S.histDevs = S.histDevs || {};
  const view = S.pv || 'live', live = view === 'live', C = S.conns, f = S.pf;
  const sel = (k, lab, opts) => h('select', { onchange: (e) => { S.pf[k] = e.target.value; drawConns(); } }, h('option', { value: '' }, lab),
    opts.map(([v, t]) => h('option', { value: v, selected: f[k] === v }, t)));
  const uniq = (fn) => [...new Set(((C || {}).rows || []).map(fn))].sort();
  return h('div', { class: 'sec card' }, h('h2', {}, 'مسیرهای واقعی اتصال‌ها', h('span', { class: 'spacer' }),
      seg([['live', 'اتصال‌های اکنون'], ['hist', 'تاریخچه'], ['find', 'یافتن دامنه‌ها'], ['log', 'گزارش xray']], view, (v) => { S.pv = v; if (v === 'live' && !S.conns) loadConns(); if (v === 'hist' && !S.hist) loadHist(); render(); })),
    live ? [
      h('div', { class: 'mut' }, 'همه اتصال‌های باز و تازه‌بسته‌شده دستگاه‌ها از جدول conntrack روتر، با ترافیکی که اصلاً به xray نمی‌رسد (ایران مستقیم). خروجی اتصال‌های تونل از گزارش xray و نام مقصد از گزارش DNS روتر یا نامی که دستگاه هنگام اتصال فرستاده (SNI) خوانده می‌شود.'),
      h('div', { class: 'row' },
        h('input', { type: 'search', class: 'ltr', placeholder: 'جست‌وجو: دامنه یا IP', value: f.q, oninput: (e) => { S.pf.q = e.target.value; drawConns(); } }),
        sel('dev', 'همه دستگاه‌ها', uniq((r) => r.src).map((x) => [x, devLabel(x)])),
        sel('out', 'همه خروجی‌ها', [...uniq((r) => r.out).map((x) => [x, connOut({ out: x })]), ['any-direct', 'مستقیم (با IP و با دامنه)']]),
        sel('m', 'همه مودم‌ها', Object.entries(MN)),
        sel('p', 'TCP و UDP', [['tcp', 'TCP'], ['udp', 'UDP']]),
        seg([['conn', 'اتصال'], ['host', 'دامنه'], ['dev', 'دستگاه']], f.g, (v) => { S.pf.g = v; S.ps = { k: 'vol', d: 1 }; render(); }),
        h('span', { class: 'spacer' }),
        h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: !!S.pAuto, onchange: (e) => { S.pAuto = e.target.checked; } }), 'نوسازی خودکار'),
        f.q || f.dev || f.out || f.m || f.p ? btn('حذف فیلترها', () => { S.pf = { ...S.pf, q: '', dev: '', out: '', m: '', p: '' }; render(); }, 'sm ghost') : null,
        btn('نام دستگاه‌ها', editDevNames, 'sm ghost'),
        btn('نوسازی', () => loadConns(), 'sm'),
        C && C.at ? h('span', { class: 'mut small' }, new Date(C.at).toLocaleTimeString(FA)) : null),
      h('div', { id: 'pbody' }, connBody()),
      h('div', { class: 'mut small' }, 'حجم هر اتصال از آخرین صفر شدن شمارنده‌های conntrack است (nlbwmon هر حدود یک دقیقه صفرشان می‌کند؛ حجم کامل اتصال‌های بسته‌شده در «تاریخچه» است). برای اتصال‌های تونل، میان دستگاه و روتر. روی دستگاه، دامنه یا خروجی بزنید تا فهرست فیلتر شود. کنار IPهای بی‌نام، شبکه صاحب IP آمده است (جدول iptoasn.com، هر دو هفته تازه می‌شود) و جست‌وجو آن را هم می‌گردد، مثلاً «تلگرام».')]
      : view === 'hist' ? pathsHist() : view === 'find' ? pathsFind() : pathsLog());
}
// ---------- domain finder: the domains of a program (recorded on the router: paths?find=1) or of a web site (v2ray-api
// /sitefind), ticked in a list and put into a rule ----------
// names shared by many sites: the whole domain in a rule would catch other sites too, so each host name stays on its own
const SHARED = /(^|\.)(googleapis\.com|gstatic\.com|google\.com|googleusercontent\.com|cloudfront\.net|amazonaws\.com|on\.aws|azureedge\.net|azurefd\.net|windows\.net|azure\.com|microsoft\.com|apple\.com|icloud\.com|akamaized\.net|akamaihd\.net|akamaiedge\.net|fastly\.net|cloudflare\.com|workers\.dev|pages\.dev|vercel\.app|netlify\.app|github\.io|jsdelivr\.net|unpkg\.com)$/;
const HELPERS = /(^|\.)(google-analytics\.com|googletagmanager\.com|doubleclick\.net|googlesyndication\.com|googleadservices\.com|facebook\.net|hotjar\.com|clarity\.ms|sentry\.io|segment\.(io|com)|stripe\.com|hcaptcha\.com|recaptcha\.net|vercel-insights\.com|vercel-scripts\.com|typekit\.net|fontawesome\.com)$/;
function ruleOf(host) {   // the first rule whose own domain or IP entries hold this name (geosite and ranges are not looked into)
  return ((S.rlists || {}).lists || []).find((l) => !l.off && !l.port && !l.devices && l.entries.some((e) => {
    const [, k, v] = /^(domain|full):(.+)$/.exec(e) || [null, '', e]; return v === host || (k === 'domain' && host.endsWith('.' + v)); }));
}
function findGroups(hosts, site) {   // one line per rule entry, with the lines that belong to the site or program ticked
  const G = {}, word = site ? baseDom(site).split('.')[0] : '';
  for (const x of hosts) {
    const ip = /^[0-9.]+$/.test(x.host), key = ip || SHARED.test(x.host) ? x.host : baseDom(x.host);
    const g = G[key] = G[key] || { key, ip, entry: ip ? key : (SHARED.test(x.host) ? 'full:' : 'domain:') + key, hosts: [], n: 0, bytes: 0, old: true, src: new Set(), outs: {} };
    g.hosts.push(x.host); g.n += (x.q || 0) + (x.n || 0); g.bytes += x.bytes || 0; g.old = g.old && !!x.old;
    for (const s of x.src || []) g.src.add(s);
    for (const o of x.outs || []) g.outs[connOut(o)] = exitCls(o.out);
  }
  return Object.values(G).map((g) => {
    const rule = ruleOf(g.key), help = SHARED.test(g.key) || HELPERS.test(g.key);
    return { ...g, rule, help, on: !rule && !help && !g.ip && (site ? g.key.split('.')[0].includes(word) : !g.old) };
  }).sort((a, b) => b.on - a.on || a.old - b.old || b.bytes - a.bytes || b.n - a.n || a.key.localeCompare(b.key));
}
async function findApp(secs) {
  const F = S.fd;
  try {
    const [r, live] = await Promise.all([api('/router/paths?find=1&src=' + F.dev + '&secs=' + Math.min(9999, Math.max(1, Math.round(secs)))), api('/router/paths?live=1')]);
    const H = Object.fromEntries(r.hosts.map((x) => [x.host, x]));
    for (const c of live.rows) {   // still open: not in the history yet; an open connection without a DNS query in this time is an older one
      if (c.src !== F.dev) continue;
      const k = (c.host || c.dst).toLowerCase(), x = H[k] = H[k] || { host: k, q: 0, n: 0, bytes: 0, old: true, outs: [] };
      x.n++; x.bytes += c.up + c.down; x.outs.push(c);
    }
    F.res = findGroups(Object.values(H)); F.at = null; F.name = '';
    loadOwners(F.res.filter((g) => g.ip).map((g) => g.key));
  } catch (e) { toast(e.message, true); }
  render();
}
function pathsFind() {
  const F = S.fd = S.fd || { by: 'app', dev: '', site: '', at: null, res: null, name: '' };
  if (!S.rlists) refreshRouter().then(() => rerender(['paths']));
  if (!S.conns && !S.connsErr) { S.connsErr = '…'; loadConns(); }
  const devs = [...new Set([...Object.keys(S.macs || {}), ...Object.keys(S.devNames || {}).filter((k) => !k.includes(':'))])].filter(isLan).sort((a, b) => a.split('.')[3] - b.split('.')[3]);
  if (!F.dev) F.dev = devs[0] || '';
  const byApp = F.by === 'app', rec = F.at != null, on = (F.res || []).filter((g) => g.on), SRC = { page: 'صفحه', code: 'کد', policy: 'فهرست مجاز سایت' };
  const pickDev = h('select', { 'aria-label': 'دستگاه', disabled: rec, onchange: (e) => { F.dev = e.target.value; } }, devs.map((d) => h('option', { value: d, selected: d === F.dev }, devLabel(d))));
  const search = async () => {
    const r = await act('/sitefind', { site: F.site, via: coreVia }); if (!r) return;
    F.res = findGroups(r.hosts, r.site); F.name = baseDom(r.site).split('.')[0].replace(/[^a-z0-9]/g, '_').slice(0, 24); render();
  };
  const row = (g) => h('label', { class: 'fd' }, h('input', { type: 'checkbox', checked: g.on, onchange: (e) => { g.on = e.target.checked; render(); } }),
    h('span', { class: 'nm' }, h('b', { class: 'ltr' }, g.key), g.ip ? ownTag(g.key) : null,
      g.hosts.length > 1 || g.hosts[0] !== g.key ? h('span', { class: 'mut small ltr', title: g.hosts.join('\n') }, g.hosts.slice(0, 4).join('  ') + (g.hosts.length > 4 ? '  +' + (g.hosts.length - 4) : '')) : null),
    h('span', { class: 'tags' }, g.rule ? chip('در قانون ' + g.rule.name, 'acc') : null, g.help ? chip('مشترک با سایت‌های دیگر', 'warn') : null, byApp && g.old ? chip('پیش از ضبط هم بود') : null,
      [...g.src].map((s) => chip('از ' + SRC[s])), Object.entries(g.outs).map(([t, c]) => chip(t, c))),
    byApp ? num(fmtSz(g.bytes), 'mut') : null);
  const add = () => ({ name: F.name, entries: on.map((g) => g.entry) });
  return [
    h('div', { class: 'row' }, seg([['app', 'از روی یک برنامه'], ['site', 'از روی آدرس سایت']], F.by, (v) => { F.by = v; F.res = F.at = null; render(); })),
    h('div', { class: 'mut' }, byApp ? 'دستگاه را انتخاب کنید و «شروع ضبط» را بزنید؛ بعد برنامه یا سایت را روی همان دستگاه باز کنید، وارد شوید و کمی با آن کار کنید. با «پایان ضبط» همه دامنه‌هایی که دستگاه در این مدت خواسته فهرست می‌شود. برنامه‌های دیگر دستگاه را ببندید تا فهرست تمیزتر باشد.'
      : 'سرور تونل صفحه سایت، کدها و فهرست سرورهای مجاز آن را می‌خواند. دامنه‌هایی که فقط پس از ورود به حساب یا در برنامه موبایل به کار می‌روند این‌جا دیده نمی‌شوند؛ برای آن‌ها «از روی یک برنامه» را به کار ببرید.'),
    byApp ? h('div', { class: 'row' }, pickDev,
        rec ? [btn('پایان ضبط و نمایش دامنه‌ها', () => findApp((Date.now() - F.at) / 1000 + 6), 'pri'), btn('لغو', () => { F.at = null; render(); }, 'ghost'), chip('ضبط از ساعت ' + new Date(F.at).toLocaleTimeString(FA), 'bad')]
          : [btn('شروع ضبط', () => { F.at = Date.now(); F.res = null; render(); }, 'pri', { disabled: !F.dev }), btn('۵ دقیقه گذشته', () => findApp(300), '', { disabled: !F.dev })])
      : h('div', { class: 'row' }, h('input', { type: 'text', class: 'ltr', placeholder: 'example.com', value: F.site, 'aria-label': 'آدرس سایت', oninput: (e) => { F.site = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') e.target.closest('.row').querySelector('.btn').click(); } }), viaSelect(), btn('پیدا کن', search, 'pri')),
    !F.res ? null : !F.res.length ? h('div', { class: 'empty' }, 'دامنه‌ای دیده نشد. اگر برنامه از پیش باز بود، آن را کامل ببندید و دوباره ضبط کنید.') : [
      h('div', { class: 'pick fdl' }, F.res.map(row)),
      h('div', { class: 'row' }, btn('قانون تازه با ' + on.length + ' مورد', () => editList(null, add()), 'pri', { disabled: !on.length }),
        h('select', { 'aria-label': 'افزودن به قانون موجود', disabled: !on.length, onchange: (e) => { const l = S.rlists.lists.find((x) => x.name === e.target.value); e.target.value = ''; if (l) editList(l, add()); } },
          h('option', { value: '' }, 'افزودن به قانون…'), ((S.rlists || {}).lists || []).map((l) => h('option', { value: l.name }, l.name))),
        h('span', { class: 'mut small' }, 'پیش از ذخیره، فهرست و مقصد را می‌بینید و می‌توانید عوض کنید.'))]];
}
// history of finished connections with their final volume (router daemon nuctun-hist, paths?hist=1): one Tehran day,
// optionally one device; top destinations (base domain) / devices / exits by volume, or the last 300 connections
async function loadHist(draw = true) {
  const q = S.hq, qs = new URLSearchParams({ hist: '1', day: String(q.day) }); if (q.dev) qs.set('src', q.dev);
  try { S.hist = await api('/router/paths?' + qs.toString()); S.hist.at = Date.now(); S.histErr = null; for (const d of S.hist.devs) S.histDevs[d.ip] = 1; loadOwners([...S.hist.hosts.map((x) => x.host), ...S.hist.rows.filter((r) => !r.host).map((r) => r.dst)]); }
  catch (e) { S.histErr = e.message; }
  if (draw) rerender(['paths']);
}
const histDay = (d, today) => d === today ? 'امروز' : d === today - 1 ? 'دیروز' : new Date(d * 864e5).toLocaleDateString(FA, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
function pathsHist() {
  const H = S.hist, q = S.hq;
  if (!H) return [h('div', { class: 'mut' }, S.histErr || 'در حال خواندن…')];
  const set = (k, v, reload) => { S.hq[k] = v; if (reload) loadHist(); else render(); };
  const days = H.days.some((d) => d.day === H.day) ? H.days : [{ day: H.day, bytes: 0, n: 0 }, ...H.days];
  const qq = q.q.trim().toLowerCase(), has = (...xs) => !qq || xs.some((x) => (x || '').toLowerCase().includes(qq));
  const vols = (r) => [h('td', {}, num(fmtSz(r.down))), h('td', {}, num(fmtSz(r.up)))];
  const hn = (ip, mac) => devName(ip, mac ? { [ip]: mac } : H.macs);   // name by the MAC logged with the line, else the day's MAC of that IP
  const devA = (ip, mac) => h('a', { href: '#', title: ip, onclick: (e) => { e.preventDefault(); set('dev', q.dev === ip ? '' : ip, true); } }, hn(ip, mac));
  const tot = H.outs.reduce((a, o) => ({ d: a.d + o.down, u: a.u + o.up, n: a.n + o.n }), { d: 0, u: 0, n: 0 });
  const tbl = (head, rows, line) => {
    const [page, more] = pageRows('hist ' + q.g, rows, render);
    return [h('div', { class: 'tblwrap tall' }, h('table', { class: 'tbl cmp' }, h('tr', {}, head.map((x) => h('th', {}, x))),
      rows.length ? page.map(line) : h('tr', {}, h('td', { colspan: head.length, class: 'mut' }, 'اتصالی ثبت نشده.')))), more];
  };
  const dur = (s) => s < 60 ? s + ' ث' : s < 3600 ? Math.round(s / 60) + ' د' : (s / 3600).toFixed(1) + ' س';
  const body = q.g === 'dev' ? tbl(['دستگاه', 'اتصال', '↓', '↑'], H.devs.filter((d) => has(d.ip, hn(d.ip))),
      (d) => h('tr', {}, h('td', {}, devA(d.ip), ' ', devRuleChips((H.macs || {})[d.ip])), h('td', {}, num(d.n)), ...vols(d)))
    : q.g === 'out' ? tbl(['خروجی', 'اتصال', '↓', '↑'], H.outs, (o) => h('tr', {}, h('td', {}, chip(connOut(o), exitCls(o.out))), h('td', {}, num(o.n)), ...vols(o)))
      : q.g === 'rows' ? tbl(['پایان', 'مدت', 'دستگاه', 'مقصد', 'خروجی', '↓', '↑'], H.rows.filter((r) => has(r.host, r.dst, r.src, hn(r.src, r.mac), r.host ? '' : ownOf(r.dst))).reverse(),
        (r) => h('tr', {}, h('td', { class: 'mut' }, num(new Date(r.t * 1000).toLocaleTimeString(FA, { hour: '2-digit', minute: '2-digit' }))), h('td', { class: 'mut' }, r.dur ? num(dur(r.dur)) : '—'),
          h('td', {}, devA(r.src, r.mac)), h('td', { class: 'ltr wrap dest', title: r.p + ' ' + r.dst + ':' + r.port }, r.host || r.dst, ' ', h('span', { class: 'mut' }, (r.host ? r.dst + ':' : ':') + r.port), r.host ? null : ownTag(r.dst)),
          h('td', {}, chip(connOut(r), exitCls(r.out))), ...vols(r)))
        : tbl(['دامنه', 'خروجی‌ها', 'دستگاه', 'اتصال', '↓', '↑'], H.hosts.filter((x) => has(x.host, ownOf(x.host))),
          (x) => h('tr', {}, h('td', { class: 'ltr dest' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); S.hq.q = x.host; set('g', 'rows'); } }, x.host), ownTag(x.host)),
            h('td', { class: 'wrap' }, x.outs.sort((a, b) => b.bytes - a.bytes).map((o) => chip(connOut(o) + ' ' + fmtSz(o.bytes), exitCls(o.out)))),
            h('td', {}, num(x.devs)), h('td', {}, num(x.n)), ...vols(x)));
  return [
    h('div', { class: 'mut' }, 'اتصال‌های بسته‌شده دستگاه‌ها با حجم نهایی هر کدام، از رخدادهای پایان اتصال conntrack روتر (ایران مستقیم هم هست). تاریخچه در حافظه روتر است: با راه‌اندازی دوباره روتر پاک می‌شود و حدود یک روز نگه داشته می‌شود.'),
    h('div', { class: 'row' },
      h('select', { onchange: (e) => set('day', +e.target.value, true) }, days.map((d) => h('option', { value: H.today - d.day, selected: d.day === H.day }, histDay(d.day, H.today) + (d.bytes ? ' · ' + fmtSz(d.bytes) : '')))),
      h('select', { onchange: (e) => set('dev', e.target.value, true) }, h('option', { value: '' }, 'همه دستگاه‌ها'),
        Object.keys(S.histDevs).sort((a, b) => a.split('.')[3] - b.split('.')[3]).map((ip) => h('option', { value: ip, selected: q.dev === ip }, devLabel(ip, H.macs)))),
      h('input', { type: 'search', class: 'ltr', placeholder: 'جست‌وجو: دامنه یا IP', value: q.q, oninput: (e) => { S.hq.q = e.target.value; clearTimeout(S.hqT); S.hqT = setTimeout(render, 300); } }),
      seg([['host', 'مقصدها'], ['dev', 'دستگاه‌ها'], ['out', 'خروجی‌ها'], ['rows', 'آخرین اتصال‌ها']], q.g, (v) => set('g', v)),
      h('span', { class: 'spacer' }),
      q.dev || q.q ? btn('حذف فیلترها', () => { S.hq.q = ''; set('dev', '', !!q.dev); }, 'sm ghost') : null,
      btn('نوسازی', () => loadHist(), 'sm'),
      H.at ? h('span', { class: 'mut small' }, new Date(H.at).toLocaleTimeString(FA)) : null),
    H.running ? null : h('div', { class: 'bad' }, 'سرویس تاریخچه روی روتر در حال اجرا نیست (sh /etc/nuctun/nuctun-hist.sh start).'),
    h('div', { class: 'mut small' }, num(tot.n), ' اتصال · ↓ ' + fmtSz(tot.d) + ' ↑ ' + fmtSz(tot.u) + (q.dev ? ' · ' + devLabel(q.dev, H.macs) : '') +
      (H.first && Math.floor((H.first + 12600) / 86400) === H.day ? ' · ثبت از ساعت ' + new Date(H.first * 1000).toLocaleTimeString(FA, { hour: '2-digit', minute: '2-digit' }) : '') +
      (q.g === 'host' && H.hosts.length >= 400 ? ' · ۴۰۰ مقصد پرحجم' : q.g === 'rows' ? ' · ۳۰۰ اتصال آخر' : '')),
    body,
    h('div', { class: 'mut small' }, 'حجم اتصال‌های تونل میان دستگاه و روتر است. روی دستگاه بزنید تا فقط همان دستگاه دیده شود، روی دامنه تا اتصال‌هایش.')];
}
function editDevNames() {   // names of the LAN devices, by MAC when the router's ARP table knows it, else by IP
  const N = S.devNames || {}, M = S.macs || {};
  const ips = [...new Set([...Object.keys(M), ...((S.conns || {}).rows || []).map((r) => r.src), ...((S.devs || {}).devs || []).map((d) => d.ip)])]
    .filter(isLan).sort((a, b) => a.split('.')[3] - b.split('.')[3]);
  dialog('نام دستگاه‌ها', (f, close) => {
    const macs = new Set(ips.map((ip) => M[ip]).filter(Boolean)), off = Object.keys(N).filter((k) => k.includes(':') ? !macs.has(k) : !ips.includes(k));   // named but not seen now
    const rows = [...ips.map((ip) => ({ ip, mac: M[ip] })), ...off.map((k) => k.includes(':') ? { mac: k } : { ip: k })]
      .map((r) => ({ ...r, inp: h('input', { type: 'text', value: (r.mac && N[r.mac]) || (r.ip && N[r.ip]) || '', placeholder: (r.mac && (S.devAuto || {})[r.mac]) || 'بی‌نام', maxlength: 40 }) }));
    f.append(h('div', { class: 'mut' }, 'روتر نام دستگاه‌ها را نمی‌داند، پس نام‌ها را این‌جا بنویسید. نام با MAC ذخیره می‌شود اگر روتر آن را می‌شناسد، تا با عوض شدن IP از دست نرود. دستگاه نام‌داری که اکنون روشن نیست هم در فهرست هست؛ نامش را پاک کنید تا حذف شود. نام کم‌رنگ نامی است که خود دستگاه اعلام می‌کند (ویندوز، گوشی) و تا نامی ننویسید همان نشان داده می‌شود.'),
      h('div', { class: 'tblwrap mid' }, h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, 'IP'), h('th', {}, 'MAC'), h('th', {}, 'نام')),
        rows.length ? rows.map((r) => h('tr', {}, h('td', { class: r.ip ? 'ltr' : 'mut' }, r.ip || 'اکنون دیده نمی‌شود'), h('td', { class: 'ltr mut' }, r.mac || '—'), h('td', { class: 'wrap' }, r.inp, h('div', {}, devRuleChips(r.mac)))))
          : h('tr', {}, h('td', { colspan: 3, class: 'mut' }, 'هنوز دستگاهی دیده نشده.')))),
      h('div', { class: 'row' }, h('span', { class: 'spacer' }), btn('انصراف', close, 'ghost'), btn('ذخیره', async () => {
        const names = { ...N };
        for (const r of rows) { if (r.ip) delete names[r.ip]; if (r.mac) delete names[r.mac]; const v = r.inp.value.trim(); if (v) names[r.mac || r.ip] = v; }
        const j = await act('/devnames', { names }, 'نام دستگاه‌ها ذخیره شد');
        if (j) { S.devNames = j.names; close(); render(); }
      }, 'pri')));
  });
}
function pathsLog() {   // the xray access log view: recent lines and a summary by exit
  const P = S.paths;
  const src = h('input', { type: 'text', class: 'ltr', placeholder: 'IP دستگاه (اختیاری)', value: S.pathsQ ? S.pathsQ.src : '' });
  const q = h('input', { type: 'text', class: 'ltr', placeholder: 'دامنه یا IP مقصد (اختیاری)', value: S.pathsQ ? S.pathsQ.q : '' });
  const load = async () => {
    S.pathsQ = { src: src.value.trim(), q: q.value.trim() };
    const qs = new URLSearchParams({ n: '300' }); if (S.pathsQ.src) qs.set('src', S.pathsQ.src); if (S.pathsQ.q) qs.set('q', S.pathsQ.q);
    try { S.paths = await api('/router/paths?' + qs.toString()); render(); } catch (e) { toast(e.message, true); }
  };
  for (const i of [src, q]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); load(); } });
  const [page, more] = pageRows('log', P ? P.rows.slice(0, 150) : [], render);
  return [
    h('div', { class: 'mut' }, 'از گزارش دسترسی xray روتر: آخرین اتصال‌ها، هر کدام از کدام خروجی رفته است (ترافیک ایران مستقیم این‌جا نیست).'),
    h('div', { class: 'row' }, src, q, btn('نمایش', load, 'pri sm')),
    P ? [h('div', { class: 'row' }, num(P.count), ' اتصال · ', Object.keys(P.by_exit).map((k) => chip(outName(k) + ': ' + P.by_exit[k], exitCls(k)))),
      h('div', { class: 'grid2' },
        h('div', {}, h('h2', {}, 'پرتکرارها'), h('div', { class: 'tblwrap' }, h('table', { class: 'tbl cmp' }, h('tr', {}, ['مقصد', 'خروجی', 'تعداد'].map((x) => h('th', {}, x))),
          P.top.map((t) => h('tr', {}, h('td', { class: 'ltr dest' }, t.dest), h('td', {}, outName(t.out)), h('td', {}, num(t.n))))))),
        h('div', {}, h('h2', {}, 'آخرین‌ها'), h('div', { class: 'tblwrap mid' }, h('table', { class: 'tbl cmp' }, h('tr', {}, ['زمان', 'دستگاه', 'مقصد', 'خروجی'].map((x) => h('th', {}, x))),
          page.map((x) => h('tr', {}, h('td', { class: 'ltr mut' }, x.time), h('td', { class: 'ltr' }, x.src), h('td', { class: 'ltr dest' }, x.name ? x.name + ' ' : '', h('span', { class: 'mut' }, x.net + ':' + x.dest)), h('td', {}, outName(x.out)))))), more))]
      : null];
}
const fmtB = (b) => b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round((b || 0) / 1024) + ' KB';
function ksCard() {   // kill switch: services that may leave the router only through a tunnel (/usr/sbin/killswitch, nft sets)
  const k = S.ks;
  const head = h('h2', {}, 'Kill switch', h('span', { class: 'spacer' }), btn('گروه تازه', () => editKs(null), 'sm', { disabled: !k }));
  if (!k) return h('div', { class: 'sec card' }, head, h('div', { class: 'mut' }, S.ksErr || 'در حال خواندن…'));
  if (!k.installed) return h('div', { class: 'sec card' }, head, h('div', { class: 'bad' }, 'kill switch روی روتر نصب نیست (install-nucpanel.sh).'));
  const toggle = (g) => seg([['1', 'روشن'], ['0', 'خاموش']], g.enabled ? '1' : '0', async (v) => {
    if (v === '0' && !await ask('kill switch «' + g.name + '» خاموش شود؟ اگر تونل قطع شود، این سرویس با IP ایران باز می‌شود.')) return render();
    toast('در حال اعمال…');
    if (!await pAct('killswitch?group=' + g.id + '&on=' + v, {}, g.name + (v === '1' ? ' روشن شد' : ' خاموش شد'))) render();
  });
  const ev = (S.revents || []).filter((e) => e.kind === 'killswitch').slice(-10).reverse();
  return h('div', { class: 'sec card' }, head,
    h('div', { class: 'mut' }, 'این سرویس‌ها فقط از راه تونل بیرون می‌روند؛ هر اتصال مستقیم به نشانی‌هایشان در فایروال روتر رد و شمرده می‌شود.'),
    h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' },
      h('tr', {}, ['سرویس', 'وضعیت', 'ردشده', 'نشانی‌های شناخته', 'دامنه / بازه', ''].map((x) => h('th', {}, x))),
      k.groups.map((g) => h('tr', {}, h('td', {}, h('b', {}, g.name), ' ', h('span', { class: 'mut ltr' }, g.id)),
        h('td', {}, toggle(g), g.enabled !== g.active ? chip('قاعده‌ها ' + (g.active ? 'فعال' : 'غیرفعال'), 'warn') : null),
        h('td', {}, num(g.blocked, g.blocked ? 'bad' : 'mut')),
        h('td', {}, num(g.ips4), ' IPv4 · ', num(g.ips6), ' IPv6'),
        h('td', {}, num(g.domains.length), ' / ', num(g.cidr4.length + g.cidr6.length), ' ', h('span', { class: 'mut ltr' }, (g.domains[0] || g.cidr4[0] || '').slice(0, 24))),
        h('td', {}, btn('ویرایش', () => editKs(g), 'sm'), ' ', btn('حذف', async () => {
          if (await ask('گروه «' + g.name + '» حذف شود؟')) await pAct('killswitch_delete?group=' + g.id, {}, 'حذف شد');
        }, 'sm danger')))))),
    h('h2', { class: 'mt3' }, 'آخرین رویدادهای kill switch'),
    h('div', { class: 'ev' }, ev.length ? ev.map((e) => h('div', {}, h('time', {}, fmtEvT(e.t)), h('span', {}, rEvText(e)))) : h('div', { class: 'mut' }, 'رویدادی نیست.')));
}
function editKs(g) {
  dialog(g ? 'ویرایش kill switch «' + g.name + '»' : 'گروه تازه kill switch', (f, close) => {
    const id = h('input', { type: 'text', class: 'ltr', value: g ? g.id : '', disabled: !!g, placeholder: 'a-z 0-9 _' });
    const name = h('input', { type: 'text', class: 'ltr', value: g ? g.name : '', placeholder: 'Claude' });
    const to = h('input', { type: 'text', class: 'ltr', value: g ? g.timeout : '1d', placeholder: '1d' });
    const ta = (v, ph) => { const t = h('textarea', { class: 'ltr', style: 'min-height:90px', placeholder: ph }); t.value = (v || []).join('\n'); return t; };
    const dom = ta(g && g.domains, 'claude.ai'), c4 = ta(g && g.cidr4, '160.79.104.0/23'), c6 = ta(g && g.cidr6, '2607:6bc0::/48');
    const lines = (t) => t.value.split(/\s+/).map((x) => x.trim()).filter(Boolean);
    f.append(h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'شناسه'), id), h('label', { class: 'field' }, h('span', {}, 'نام'), name)),
      h('label', { class: 'field' }, h('span', {}, 'دامنه‌ها، هر خط یکی (زیردامنه‌ها هم شامل می‌شوند؛ هر نشانی که DNS برایشان بدهد یاد گرفته می‌شود)'), dom),
      h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'بازه‌های IPv4 فقط از آن سرویس'), c4), h('label', { class: 'field' }, h('span', {}, 'بازه‌های IPv6'), c6)),
      h('label', { class: 'field' }, h('span', {}, 'عمر نشانی‌های یادگرفته (مثلاً 1d یا 12h)'), to),
      h('div', { class: 'mut' }, 'بازه CDN مشترک (Cloudflare، Google) نگذارید: سایت‌های ایرانی پشت همان CDN هم بسته می‌شوند. گروه تازه خاموش ساخته می‌شود. با ذخیره، DNS روتر یک لحظه دوباره بارگذاری می‌شود.'),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => {
        const body = { id: g ? g.id : id.value.trim(), name: name.value.trim(), timeout: to.value.trim() || '1d', domains: lines(dom), cidr4: lines(c4), cidr6: lines(c6) };
        if (!/^[a-z0-9_]{1,20}$/.test(body.id)) return toast('شناسه: a-z 0-9 _ تا ۲۰ نویسه', true);
        if (!body.name) return toast('نام لازم است', true);
        close(); toast('در حال ذخیره روی روتر…'); await pAct('killswitch_save', body, 'ذخیره شد');
      }, 'pri'), btn('انصراف', close, 'ghost')));
  });
}

// ---------- modems: the lines of the tunnel server (net.json) and the interfaces of the router they use ----------
const MODEM_T = { none: 'خوانده نشود', zlt: 'ZLT', hilink: 'Huawei HiLink' };
const IPM = { system: 'تنظیم سیستم', dhcp: 'خودکار (DHCP)', static: 'ثابت' };
async function refreshLines() {
  try { S.net = await api('/lines', undefined, { key: 'lines', timeout: 20000 }); S.netCfgErr = null; } catch (e) { if (e && e.aborted) return; S.netCfgErr = e.message; }
  if (S.net && (S.net.pending != null || S.net.router_pending)) setTimeout(() => { if (S.tab === 'lines') refreshLines(); }, 4000);   // the countdown
  rerender(['lines']);
}
const lineBody = (l) => ({ id: l.id, name: l.name, dev: l.dev, enabled: l.enabled, modem: l.modem, host: l.host, iface: l.iface, ip: l.ip });
async function saveLines(ch, okMsg) {   // ch: {lines} and/or {dns, router}; true = saved
  const j = await act('/lines/save', { lines: S.net.lines.map(lineBody), ...ch });
  if (j) {
    if (j.router && !j.router.ok) toast('ذخیره شد، ولی روتر به‌روز نشد: ' + (j.router.error || ''), true);
    else toast(j.confirm ? 'اعمال شد؛ اگر همه چیز کار می‌کند آن را تأیید کنید' : okMsg);
    refreshStatus(); refreshTunnels(); refreshNodes(); refreshRouter();
  }
  await refreshLines();
  return !!j;
}
function pendCard(title, sub, confirm) {
  return h('div', { class: 'lead warn' }, h('div', { class: 'lead-body' }, h('b', {}, title), h('small', {}, sub)),
    h('div', { class: 'lead-acts' }, btn('کار می‌کند، نگه دار', confirm, 'pri sm')));
}
function renderLines(b) {
  const N = S.net;
  if (!N) { b.replaceChildren(h('div', { class: 'empty' }, S.netCfgErr || 'در حال خواندن…')); return; }
  const ls = N.lines, wait = N.pending != null || N.router_pending, dis = { disabled: wait };
  const move = (i, d) => { const a = ls.map(lineBody); a.splice(i + d, 0, a.splice(i, 1)[0]); return saveLines({ lines: a }, 'اولویت مودم‌ها عوض شد'); };
  const cards = ls.map((l, i) => {
    const c = N.nics.find((x) => x.dev === l.dev), r = (N.ifaces || []).find((x) => x.iface === l.iface), m = ((S.router && S.router.modems) || []).find((x) => x.id === l.iface);
    return h('div', { class: 'card' },
      h('h2', {}, l.name, h('span', { class: 'spacer' }), !l.enabled ? chip('خاموش') : !c ? chip('کارت شبکه نیست', 'bad') : !c.up ? chip('کابل قطع است', 'bad') : m ? chip(modemT(m), modemCls(m)) : chip('روشن', 'ok')),
      h('div', { class: 'kv' },
        'اولویت', h('span', {}, String(i + 1)), 'شناسه', h('span', { class: 'ltr' }, l.id),
        'کارت شبکه سرور', h('span', { class: 'ltr' }, l.dev + (c && c.addr ? ' · ' + c.addr : '')),
        'آدرس IP', h('span', {}, IPM[(l.ip || {}).mode || 'system']),
        'رابط روتر', h('span', { class: 'ltr' }, !l.iface ? '—' : l.iface + (r ? ' · ' + r.device + (r.addr ? ' · ' + r.addr : '') : '')),
        'آنتن مودم', h('span', {}, MODEM_T[l.modem] + (l.modem !== 'none' && l.host ? ' · ' + lri(l.host) : ''))),
      h('div', { class: 'acts' },
        btn('ویرایش', () => lineDlg(l), 'sm', dis),
        i ? btn('بالاتر', () => move(i, -1), 'sm', dis) : null, i < ls.length - 1 ? btn('پایین‌تر', () => move(i, 1), 'sm', dis) : null,
        btn(l.enabled ? 'خاموش' : 'روشن', async () => {
          if (l.enabled && !await ask('«' + l.name + '» خاموش شود؟ تونل‌ها دیگر از آن نمی‌روند.')) return;
          await saveLines({ lines: ls.map((x) => ({ ...lineBody(x), enabled: x === l ? !l.enabled : x.enabled })) }, l.enabled ? 'خاموش شد' : 'روشن شد');
        }, 'sm', dis),
        ls.length > 1 ? btn('حذف', async () => { if (await ask('«' + l.name + '» حذف شود؟ آمار گذشته‌اش می‌ماند.')) await saveLines({ lines: ls.filter((x) => x !== l).map(lineBody) }, 'حذف شد'); }, 'sm danger', dis) : null));
  });
  const dns = h('input', { type: 'text', class: 'ltr', value: N.dns.join(', ') }), rt = h('input', { type: 'text', class: 'ltr', value: N.router, placeholder: 'خالی = بی روتر' });
  b.replaceChildren(h('div', { class: 'lead-wrap' },
      N.pending != null ? pendCard('آدرس شبکه سرور عوض شد', 'اگر تا ' + N.pending + ' ثانیه دیگر تأیید نکنید، تنظیم قبلی خودش برمی‌گردد.', async () => { await act('/lines/confirm', {}, 'نگه داشته شد'); await refreshLines(); }) : null,
      N.router_pending ? pendCard('رابط روتر عوض شد', 'اگر تا حدود ۹۰ ثانیه تأیید نکنید، تنظیم قبلی روتر خودش برمی‌گردد.', async () => { await pAct('iface_confirm', {}, 'نگه داشته شد'); await refreshLines(); }) : null),
    h('div', { class: 'row' }, btn('افزودن مودم', () => lineDlg(null), 'pri', { disabled: wait || ls.length >= N.max }),
      h('span', { class: 'mut small' }, 'تا ' + N.max + ' مودم. ترتیب یعنی اولویت: وقتی مودم اصلی قطع شود، نخستین مودم سالم فهرست جایش را می‌گیرد.')),
    h('div', { class: 'grid2' }, cards), ...[foCard(), lhCard()].filter(Boolean),
    h('div', { class: 'grid2 mt2' },
      h('div', { class: 'card' }, h('h2', {}, 'شبکه سرور تونل'),
        h('div', { class: 'kv' }, 'آدرس پنل و تونل‌ها', h('span', { class: 'ltr' }, N.lan.ip + ' · ' + N.lan.dev)),
        h('label', { class: 'field' }, h('span', {}, 'DNS برای نام گره‌ها (تا ۴ آدرس، با ویرگول)'), dns),
        h('label', { class: 'field' }, h('span', {}, 'آدرس روتر OpenWrt'), rt),
        h('div', { class: 'row' }, btn('ذخیره', () => saveLines({ dns: dns.value.split(/[\s,،]+/).filter(Boolean), router: rt.value.trim() }, 'ذخیره شد'), 'pri sm', dis))),
      !N.router ? S.step == null && routerLinkCard() : h('div', { class: 'card' }, h('h2', {}, 'رابط‌های روتر'), !N.ifaces ? h('div', { class: 'mut' }, 'روتر پاسخ نداد' + (N.router_error ? ': ' + N.router_error : '')) : [
        h('div', { class: 'mut small' }, 'هر مودم روی روتر یک رابط شبکه است. رابط «lan» شبکه خانه است و از این‌جا عوض نمی‌شود.'),
        N.ifaces.map((x) => h('div', { class: 'row' }, h('span', { class: 'dot ' + (x.up ? 'ok' : 'bad') }), h('b', { class: 'ltr' }, x.iface), h('span', { class: 'mut small ltr' }, [x.device, x.addr].filter(Boolean).join(' · ')), h('span', { class: 'spacer' }),
          x.iface === 'lan' || !['dhcp', 'static'].includes(x.proto) ? null : [btn('ویرایش', () => ifaceDlg(x), 'sm', dis),
            ls.some((l) => l.iface === x.iface) ? null : btn('حذف', async () => { if (await ask('رابط ' + x.iface + ' از روتر حذف شود؟')) { await pAct('iface_delete?iface=' + x.iface, {}, 'حذف شد؛ اگر همه چیز کار می‌کند تأیید کنید'); await refreshLines(); } }, 'sm danger', dis)])),
        h('div', { class: 'row' }, btn('رابط تازه', () => ifaceDlg(null), 'sm', { disabled: wait || !N.router_free.length }), N.router_free.length ? null : h('span', { class: 'mut small' }, 'روتر کارت شبکه آزاد ندارد.'))])));
}
// switching between the modems (wanfailover on the router): its numbers with their limits come from the router
const FO_T = [['check', 'فاصله دو پینگ مودم فعال (ثانیه)', 'مودم خراب حدود ۳ ثانیه پس از پینگ گم‌شده کنار می‌رود'], ['web', 'فاصله دو آزمون وب (ثانیه، ۰ = خاموش)', 'بسته تمام‌شده را می‌یابد: پینگ هست ولی صفحه نمی‌آید'],
  ['stable', 'آرامش لازم پیش از برگشت (ثانیه)', 'مودم اصلی باید این مدت بی قطعی باشد'], ['stable_max', 'بیشترین آرامش لازم (ثانیه)', 'هر برگشت ناموفق زمان بالا را دو برابر می‌کند، تا این سقف؛ دو ساعت آرامش آن را عادی می‌کند'],
  ['loss', 'پینگ گم‌شده مجاز در این مدت (٪)', '']];
async function refreshFo() { if (noRouter()) return; try { S.fo = await api('/rpanel/failover', undefined, { key: 'fo' }); } catch (e) { S.fo = null; } rerender(['lines']); }
function foCard() {
  const F = S.fo; if (!F || !F.cfg || LINES.length < 2) return null;
  const nm = (l) => LN[l.id] || l.id, act = F.lines.find((l) => l.id === F.active), first = F.lines.find((l) => l.id === F.primary);
  const why = !F.running ? 'سرویس wanfailover روی روتر خاموش است' : !act ? 'هیچ مودمی کار نمی‌کند' : act === first ? 'روتر روی مودم اصلی، ' + nm(act) + '، است.'
    : 'روتر روی ' + nm(act) + ' است: ' + (first.state !== 'up' ? nm(first) + ' ' + ({ down: 'قطع است', noext: 'اینترنت خارجی ندارد', noweb: 'وب باز نمی‌کند، شاید بسته‌اش تمام شده' })[first.state]
      : first.wait ? 'منتظر پایدار شدن ' + nm(first) + '، ' + leftT(first.wait) + ' مانده' : 'در حال برگشت به ' + nm(first)) + '.';
  return h('div', { class: 'card mt2' }, h('h2', {}, 'جابه‌جایی خودکار مودم‌ها', h('span', { class: 'spacer' }), btn('زمان‌ها', foDlg, 'sm')), h('div', {}, why),
    h('div', { class: 'mut small' }, 'آرامش لازم پیش از برگشت: ' + leftT(F.cfg.stable.v) + (first && first.hold > F.cfg.stable.v ? '، اکنون ' + leftT(first.hold) + ' چون برگشت قبلی دوام نیاورد' : '') +
      ' · آزمون وب ' + (F.cfg.web.v ? 'هر ' + leftT(F.cfg.web.v) : 'خاموش') + ' · تونل‌های «' + autoLine() + '»' + (S.status && S.status.follow ? ' همان لحظه با روتر می‌روند' : ' به مودم ثابت بسته‌اند (صفحه تنظیمات)')));
}
function foDlg() {
  const C = S.fo.cfg;
  dialog('زمان‌های جابه‌جایی مودم', (f, close) => {
    const I = FO_T.map(([k, t, why]) => [k, h('input', { type: 'number', class: 'ltr', min: C[k].min, max: C[k].max, value: C[k].v }), t, why]);
    f.append(h('div', { class: 'grid2' }, I.map(([k, el, t, why]) => h('label', { class: 'field' }, h('span', {}, t), el, h('small', { class: 'mut' }, C[k].min + ' تا ' + C[k].max + '، پیش‌فرض ' + C[k].def + (why ? ' · ' + why : ''))))),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => {
        const j = await pAct('failover?' + new URLSearchParams(I.map(([k, el]) => [k, el.value])), {}, 'ذخیره شد');
        if (j) { S.fo = j; close(); render(); }
      }, 'pri'), btn('پیش‌فرض‌ها', () => I.forEach(([k, el]) => { el.value = C[k].def; }), 'ghost'), btn('انصراف', close, 'ghost')));
  });
}
// history of the modems and the default tunnel (v2ray-api GET /linehist): kept as one element, redrawn only with new data or another choice
const LH_DAYS = [[1, '۱ روز', 900, 96], [7, '۷ روز', 7200, 84], [30, '۳۰ روز', 21600, 120]];
const LH_KIND = { down: ['قطع', 'bad'], noext: ['بی اینترنت خارجی', 'warn'], noweb: ['وب باز نمی‌شد', 'warn'] };
const LHV = { days: 1, line: '', all: false, data: null, el: null };
const durS = (s) => s < 5400 ? leftT(Math.max(1, s)) : s < 86400 ? Math.floor(s / 3600) + ' ساعت و ' + Math.floor(s % 3600 / 60) + ' دقیقه' : fmtDurFa(s);
async function refreshLh() {
  if (noRouter()) return;
  const days = LHV.days, j = await api('/linehist?days=' + days, undefined, { key: 'linehist' });   // an older v2ray-api: 404, no card
  LHV.data = j; LHV.el = null; rerender(['lines']);
}
function lhCard() {
  const D = LHV.data; if (!D || noRouter()) return null;
  if (LHV.el) return LHV.el;
  const keys = [...LINES, 'tun'].filter((k) => D.lines[k]), nm = (k) => k === 'tun' ? 'تونل پیش‌فرض' : LN[k];
  if (!keys.includes(LHV.line)) LHV.line = keys[0];
  const again = () => { LHV.el = null; rerender(['lines']); }, L = D.lines[LHV.line], last = LHV.all ? L.last : L.last.slice(0, 8);
  const pct = (x) => x.known ? Math.floor(1000 * x.up / x.known) / 10 : null, span = D.days * 86400;
  return LHV.el = h('div', { class: 'card mt2', id: 'linehist' },
    h('h2', {}, 'تاریخچه مودم‌ها و تونل', h('span', { class: 'spacer' }), seg(LH_DAYS, D.days, (d) => { LHV.days = d; LHV.all = false; refreshLh().catch((e) => { if (!e.aborted) toast(e.message, true); }); })),
    h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' }, h('tr', {}, ['', 'کار کرده', 'تعداد قطعی', 'طولانی‌ترین', 'داده موجود'].map((t) => h('th', {}, t))),
      keys.map((k) => { const x = D.lines[k]; return h('tr', {}, h('td', {}, h('b', {}, nm(k))), h('td', {}, pctNum(pct(x))), h('td', {}, x.known ? num(String(x.n), x.n ? 'warn' : 'ok') : '—'),
        h('td', {}, x.n ? durS(x.longest) : '—'), h('td', { class: 'mut' }, num(Math.min(100, Math.round(100 * x.known / span)) + '%'))); }))),
    h('div', { class: 'hc-bar mt2' }, seg(keys.map((k) => [k, nm(k)]), LHV.line, (k) => { LHV.line = k; LHV.all = false; again(); })),
    buildHistChart(L.rows.map(([t, n, up, ms, max, lost]) => ({ t, n, up, ms, max, lost })), LH_DAYS.find((x) => x[0] === D.days), true),
    h('h3', { class: 'mt2' }, 'آخرین قطعی‌های ' + nm(LHV.line)),
    h('div', { class: 'ev' }, last.length ? last.map(([t, e, kind, going]) => h('div', {}, h('time', {}, fmtT(t)), chip(...LH_KIND[kind]), h('span', {}, going ? 'هنوز ادامه دارد، تا اکنون ' + durS(D.now - t) : durS(e - t))))
      : h('div', { class: 'mut' }, L.known ? 'در این بازه قطعی ثبت نشده است.' : 'هنوز داده‌ای نیست.')),
    L.last.length > last.length ? h('div', { class: 'row' }, btn('همه (' + L.last.length + ')', () => { LHV.all = true; again(); }, 'sm ghost')) : null,
    h('div', { class: 'mut small mt2' }, 'سهم کار کرده فقط از زمانی حساب می‌شود که داده هست؛ «بی‌داده» یعنی سرور تونل یا روتر خاموش بوده یا به هم نرسیده‌اند، نه اینکه مودم قطع بوده.'));
}
const rlIn = { address: h('input', { type: 'text', class: 'ltr', placeholder: '192.168.1.1', autocomplete: 'off' }), token: h('input', { type: 'text', class: 'ltr', placeholder: 'TOKEN', autocomplete: 'off', spellcheck: 'false' }) };   // kept over redraws
let routerSha = '';   // of router.tgz: the router gets the archive over plain HTTP and compares
function routerLinkCard() {   // connect an OpenWrt router: its installer comes from this server (router.tgz), its TOKEN goes in here
  if (!routerSha) fetch('/app/router.sha256').then((r) => r.ok ? r.text() : '').then((t) => { if (t) { routerSha = t.trim(); render(); } }).catch(() => {});
  const cmd = 'cd /tmp && wget -qO router.tgz http://' + location.host + '/app/router.tgz && echo "' + routerSha + '  router.tgz" | sha256sum -c && tar xzf router.tgz && sh nucpanel-inst/install-nucpanel.sh';
  return h('div', { class: 'card' }, h('h2', {}, 'اتصال روتر OpenWrt'),
    h('div', { class: 'mut' }, 'اختیاری. با روتر، همه دستگاه‌های خانه خودکار از تونل می‌روند، سایت‌های ایرانی مستقیم می‌مانند و قطع شدن مودم جبران می‌شود. OpenWrt 25.12 یا تازه‌تر لازم است.'),
    h('div', { class: 'field' }, h('span', {}, '۱. این دستور را با کاربر root روی روتر اجرا کنید:'), h('pre', { class: 'ltr cmd' }, cmd)),
    h('div', { class: 'field' }, h('span', {}, '۲. آدرس روتر و کدی را که نصب‌کننده در پایان جلوی TOKEN نشان می‌دهد وارد کنید:'),
      h('div', { class: 'grid2' }, h('label', { class: 'field m0' }, h('span', {}, 'آدرس روتر'), rlIn.address), h('label', { class: 'field m0' }, h('span', {}, 'کد اتصال (TOKEN)'), rlIn.token))),
    btn('اتصال', async () => {
      const j = await act('/routerlink', { address: rlIn.address.value.trim(), token: rlIn.token.value.trim() });
      await refreshStatus();
      if (j) { rlIn.token.value = ''; toast(j.lines ? 'روتر وصل شد' : 'روتر وصل شد؛ رابط هر مودم روی روتر را در صفحه مودم‌ها انتخاب کنید'); }
      await Promise.all([refreshRouter(), refreshLines()]); render();
    }, 'pri'));
}
// the address part shared by both forms: seg of the modes, and address + gateway for «ثابت»
function ipFields(modes, ip) {
  const v = { mode: ip.mode, addr: h('input', { type: 'text', class: 'ltr', placeholder: '192.168.3.2/24', value: ip.addr || '' }), gw: h('input', { type: 'text', class: 'ltr', placeholder: '192.168.3.1', value: ip.gw || '' }) };
  const st = h('div', { class: 'grid2' + (ip.mode === 'static' ? '' : ' hide') }, h('label', { class: 'field' }, h('span', {}, 'آدرس با پیشوند'), v.addr), h('label', { class: 'field' }, h('span', {}, 'gateway (آدرس مودم)'), v.gw));
  v.box = h('div', { class: 'field' }, h('span', {}, 'آدرس IP'), seg(modes.map((m) => [m, IPM[m]]), ip.mode, (m) => { v.mode = m; st.classList.toggle('hide', m !== 'static'); }), st);
  v.bad = () => v.mode === 'static' && !(/^\d+(\.\d+){3}\/\d+$/.test(v.addr.value.trim()) && /^\d+(\.\d+){3}$/.test(v.gw.value.trim())) && 'برای آدرس ثابت، آدرس با پیشوند (مثل 192.168.3.2/24) و gateway لازم است';
  return v;
}
function lineDlg(l) {
  const N = S.net, others = N.lines.filter((x) => x !== l), cards = N.nics.filter((c) => !others.some((x) => x.dev === c.dev));
  if (l && !cards.some((c) => c.dev === l.dev)) cards.push({ dev: l.dev, addr: 'پیدا نشد' });
  if (!cards.length) return toast('کارت شبکه آزادی روی سرور نیست؛ اول یک کارت شبکه به سرور تونل اضافه کنید', true);
  dialog(l ? 'ویرایش «' + l.name + '»' : 'مودم تازه', (f, close) => {
    const name = h('input', { type: 'text', value: l ? l.name : '', maxlength: 24, placeholder: 'مثلاً همراه اول' }), id = h('input', { type: 'text', class: 'ltr', maxlength: 16, placeholder: 'mci' });
    const dev = h('select', { class: 'ltr' }, cards.map((c) => h('option', { value: c.dev, selected: l && l.dev === c.dev }, c.dev + (c.addr ? ' · ' + c.addr : ''))));
    const ip = ipFields(['system', 'dhcp', 'static'], { mode: cards[0].gw ? 'system' : 'dhcp', ...(l && l.ip) });   // no gateway: the system gives one only to the first card
    const own = h('div', { class: 'mut small' }, 'این کارت آدرس خود پنل را دارد؛ آدرسش از این‌جا عوض نمی‌شود تا دسترسی به پنل از دست نرود.');
    const syncDev = () => { const o = dev.value === N.lan.dev; ip.box.classList.toggle('hide', o); own.classList.toggle('hide', !o); };
    dev.addEventListener('change', syncDev); syncDev();
    const host = h('input', { type: 'text', class: 'ltr', value: l ? l.host : '', placeholder: '192.168.3.1' }), hostBox = h('label', { class: 'field' }, h('span', {}, 'آدرس صفحه مودم'), host);
    let modem = l ? l.modem : 'none';
    const syncModem = () => hostBox.classList.toggle('hide', modem === 'none'); syncModem();
    const ifs = (N.ifaces || (l && l.iface ? [{ iface: l.iface }] : [])).filter((x) => !others.some((o) => o.iface === x.iface));
    const iface = h('select', { class: 'ltr' }, h('option', { value: '' }, '—'), ifs.map((x) => h('option', { value: x.iface, selected: l && l.iface === x.iface }, x.iface + (x.device ? ' · ' + x.device : ''))));
    f.append(...[h('div', { class: 'grid2' }, h('label', { class: 'field' }, h('span', {}, 'نام'), name),
        l ? null : h('label', { class: 'field' }, h('span', {}, 'شناسه (انگلیسی کوچک، بعداً عوض نمی‌شود)'), id)),
      h('label', { class: 'field' }, h('span', {}, 'کارت شبکه سرور تونل'), dev), own, ip.box,
      N.router ? h('label', { class: 'field' }, h('span', {}, 'رابط همین مودم روی روتر (برای ترافیک مستقیم و جابه‌جایی خودکار)'), iface) : null,
      h('div', { class: 'field' }, h('span', {}, 'خواندن آنتن و سیگنال'), seg(Object.entries(MODEM_T), modem, (v) => { modem = v; syncModem(); }), hostBox),
      h('div', { class: 'dlg-foot' }, btn('ذخیره و اعمال', async () => {
        const x = { ...(l ? lineBody(l) : { id: id.value.trim(), enabled: true }), name: name.value.trim(), dev: dev.value, modem, host: modem === 'none' ? '' : host.value.trim(), iface: N.router ? iface.value : l ? l.iface : '' };
        x.ip = dev.value === N.lan.dev || ip.mode === 'system' ? { mode: 'system' } : ip.mode === 'dhcp' ? { mode: 'dhcp' } : { mode: 'static', addr: ip.addr.value.trim(), gw: ip.gw.value.trim() };
        if (!x.name) return toast('نام لازم است', true);
        if (!/^[a-z][a-z0-9]{0,15}$/.test(x.id)) return toast('شناسه: حرف کوچک و رقم انگلیسی، با حرف آغاز شود', true);
        if (others.some((o) => o.id === x.id)) return toast('این شناسه را مودم دیگری دارد', true);
        if (modem !== 'none' && !/^\d+(\.\d+){3}$/.test(x.host)) return toast('آدرس صفحه مودم لازم است', true);
        if (x.ip.mode === 'static' && ip.bad()) return toast(ip.bad(), true);
        if (await saveLines({ lines: l ? N.lines.map((o) => o === l ? x : lineBody(o)) : [...N.lines.map(lineBody), x] }, 'ذخیره شد')) { close(); render(); }
      }, 'pri'), btn('انصراف', close, 'ghost'))].filter(Boolean));
  });
}
function ifaceDlg(x) {   // interface of a modem on the router (nucpanel-iface): undone by the router without a confirmation
  const N = S.net;
  dialog(x ? 'رابط ' + x.iface + ' روتر' : 'رابط تازه روی روتر', (f, close) => {
    const name = h('input', { type: 'text', class: 'ltr', maxlength: 15, placeholder: 'wan3' });
    const dev = h('select', { class: 'ltr' }, [...(x ? [x.device] : []), ...N.router_free].map((d) => h('option', { value: d }, d)));
    const ip = ipFields(['dhcp', 'static'], x ? { mode: x.proto, addr: x.addr, gw: x.gw } : { mode: 'dhcp' });
    f.append(...[x ? null : h('label', { class: 'field' }, h('span', {}, 'نام رابط (انگلیسی کوچک)'), name), h('label', { class: 'field' }, h('span', {}, 'کارت شبکه روتر'), dev), ip.box,
      h('div', { class: 'mut small' }, 'پس از ذخیره حدود ۹۰ ثانیه وقت دارید آن را تأیید کنید؛ وگرنه تنظیم قبلی روتر خودش برمی‌گردد.'),
      h('div', { class: 'dlg-foot' }, btn('ذخیره و اعمال', async () => {
        const n = x ? x.iface : name.value.trim();
        if (!/^[a-z][a-z0-9_]{0,14}$/.test(n)) return toast('نام رابط: حرف کوچک و رقم انگلیسی', true);
        if (ip.bad()) return toast(ip.bad(), true);
        const q = new URLSearchParams({ iface: n, device: dev.value, proto: ip.mode, ...(ip.mode === 'static' ? { addr: ip.addr.value.trim(), gw: ip.gw.value.trim() } : {}) });
        if (await pAct('iface_save?' + q, {}, 'روی روتر اعمال شد؛ اگر همه چیز کار می‌کند تأیید کنید')) { close(); await refreshLines(); }
      }, 'pri'), btn('انصراف', close, 'ghost'))].filter(Boolean));
  });
}

// ---------- settings: preferred line (the full update and its log are on the subscriptions tab) ----------
function renderSettings(b) {
  const pre = S.status ? S.status.follow ? 'router' : S.status.prefer : null;
  b.replaceChildren(h('div', { class: 'grid2' },
    h('div', { class: 'card' }, h('h2', {}, 'مودم ترجیحی تونل‌ها'),
      h('div', { class: 'mut' }, 'برای تونل‌هایی که به مودم خاصی بسته نشده‌اند. «همراه روتر» یعنی هر وقت روتر، خودکار یا دستی، مودم عوض کند این تونل‌ها هم همان لحظه می‌روند. مودمی که قطع است، وب ندارد یا هنوز پایدار نشده در هیچ حالتی به کار نمی‌رود، جز برای تونلی که فقط به همان بسته شده است.'),
      h('div', { class: 'row' }, seg([...(noRouter() ? [] : [['router', 'همراه مودم فعال روتر']]), ...lineOpts()], pre, (l) => setPrefer(l))),
      pre === 'router' && S.status.modems ? h('div', { class: 'mut small' }, S.status.modems.router ? 'اکنون: ' + LN[S.status.prefer] : 'روتر پاسخ نمی‌دهد؛ تا برگشتش تونل‌ها خودشان مودم سالم را پیدا می‌کنند. اکنون: ' + LN[S.status.prefer]) : null)),   // theme: the side bar (phone: «بیشتر»)
  hideCard(), ...(vis('core') ? [coreCard()] : []), ...[notifyCard(), backupCard(), reportCard(), certCard(), passCard()].filter(Boolean));
}
function certCard() {   // the private CA of this server: installed once per device, the browser stops warning
  const v = S.ver || {};
  return !v.ca ? null : h('div', { class: 'sec card' }, h('h2', {}, 'گواهی امن پنل', h('span', { class: 'spacer' }), chip(location.protocol === 'https:' ? 'HTTPS' : 'بدون رمزنگاری', location.protocol === 'https:' ? 'ok' : 'warn')),
    location.protocol === 'https:' ? null : h('div', { class: 'row' }, h('a', { class: 'btn', href: 'https://' + location.host + '/app/' }, 'باز کردن نشانی امن پنل')),
    h('div', { class: 'mut' }, 'این گواهی را یک بار روی هر رایانه و گوشی نصب کنید تا مرورگر دیگر هشدار ندهد. فقط برای نشانی‌های شبکه خانگی اعتبار دارد. اثر انگشت فایل باید همین خط باشد که نصب‌کننده سرور هم در پایان نشان داده است.'),
    h('pre', { class: 'ltr cmd' }, 'SHA-256 ' + v.ca),
    h('ul', { class: 'mut' }, [['ویندوز', 'فایل را باز کنید، Install Certificate، Current User، و مخزن Trusted Root Certification Authorities.'],
      ['اندروید', 'تنظیمات، امنیت، رمزگذاری و اطلاعات کاربری، نصب گواهی، گواهی CA.'],
      ['آیفون', 'فایل را با Safari بگیرید، نمایه را در تنظیمات نصب کنید، سپس در General، About، Certificate Trust Settings آن را روشن کنید.']].map(([t, x]) => h('li', {}, h('b', {}, t), ': ' + x))),
    h('div', { class: 'row' }, h('a', { class: 'btn pri', href: '/app/ca.crt', download: 'polrah-ca.crt' }, 'دریافت گواهی')));
}
// ---------- alerts on the phone (v2ray-api /notify): bots, kinds, limits ----------
const BOT_T = { bale: ['بله', 'ربات را در بله با @botfather بسازید. مستقیم از خط مودم می‌رود، پس با تونل خراب هم می‌رسد.'],
  telegram: ['تلگرام', 'ربات را در تلگرام با @BotFather بسازید. از راه تونل‌های سالم می‌رود؛ اگر هیچ تونلی کار نکند پیام پس از برگشت آن می‌رسد.'] };
const NKIND = { modem: 'قطع و وصل مودم، اینترنت خارجی و وب (بسته تمام‌شده)', tunnel: 'تونل‌هایی که روتر به کار می‌برد', router: 'در دسترس نبودن روتر', ks: 'بسته‌هایی که kill switch گرفت', quota: 'بسته رو به پایان', usage: 'مصرف غیرعادی دستگاه' };
async function refreshNotify() { try { S.nt = await api('/notify', undefined, { key: 'notify' }); } catch (e) { return; } rerender(['settings']); }
async function refreshQuota() { try { S.quota = await api('/quota', undefined, { key: 'quota' }); } catch (e) { return; } rerender(['subs']); }
async function ntSave(b, msg) { const j = await act('/notify', b, msg || 'ذخیره شد'); if (j) S.nt = j; render(); return j; }
const flip = (list, k, on) => on ? list.filter((x) => x !== k) : [...new Set([...list, k])];   // the lists hold what is switched off
function notifyCard() {
  const n = S.nt; if (!n) return null;
  const bots = Object.entries(BOT_T).map(([k, [name]]) => { const b = n.bots[k]; return h('div', { class: 'row' }, h('b', {}, name), chip(b.on ? 'روشن' : 'خاموش', b.on ? b.err ? 'warn' : 'ok' : ''),
    b.on && b.wait ? h('span', { class: 'mut small' }, b.wait + ' خبر در صف') : null, b.on && b.err ? h('span', { class: 'bad small' }, b.err) : null, h('span', { class: 'spacer' }),
    b.token && b.chat ? btn('پیام آزمایشی', () => act('/notify/test', { bot: k }, 'پیام آزمایشی فرستاده شد'), 'sm') : null, btn('تنظیم', () => botDlg(k), 'sm')); });
  return h('div', { class: 'sec card' }, h('h2', {}, 'هشدار روی گوشی'),
    h('div', { class: 'mut' }, 'خبر قطعی‌ها با ربات بله یا تلگرام، از خود این سرور؛ رایانه لازم نیست روشن باشد. خبری که هنگام قطعی نرسد پس از وصل شدن با زمان شروع و مدت می‌آید.'), bots,
    !n.set ? null : [h('div', { class: 'sws my2' }, Object.entries(NKIND).map(([k, t]) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', class: 'sw', role: 'switch', checked: !n.off.includes(k), onchange: (e) => ntSave({ off: flip(n.off, k, e.target.checked) }) }), t))),
      h('div', { class: 'row' }, h('span', { class: 'mut' }, 'قطعی پس از ' + n.hold + ' دقیقه خبر داده می‌شود · ' + (n.quiet.length ? 'سکوت از ' + n.quiet.join(' تا ') : 'بی ساعت سکوت') + ' · بسته: کمتر از ' + n.low_gb + ' گیگ یا ' + n.low_days + ' روز · مصرف: بیش از ' + n.use_times + ' برابر معمول و ' + n.use_gb + ' گیگ'),
        h('span', { class: 'spacer' }), btn('زمان و حدها', limitDlg, 'sm'))]);
}
const secretInp = (has) => h('input', { type: 'password', class: 'ltr', autocomplete: 'off', maxlength: '128', placeholder: has ? 'ذخیره شده؛ برای عوض کردن بنویسید' : '' });
const fldOf = (lab, el) => h('label', { class: 'field' }, h('span', {}, lab), el);
function botDlg(k) {
  const b = S.nt.bots[k], [name, how] = BOT_T[k];
  dialog('ربات ' + name, (f, close) => {
    const tok = secretInp(b.token), chat = h('input', { type: 'text', class: 'ltr', value: b.chat }), on = h('input', { type: 'checkbox', class: 'sw', role: 'switch', checked: b.on || !b.token }), found = h('div', { class: 'row' });
    const save = (x) => ntSave({ bots: { [k]: { token: tok.value.trim(), chat: chat.value.trim(), ...x } } });
    const find = async () => {
      if (tok.value.trim() && !await save({ on: false })) return;
      const j = await act('/notify/chats', { bot: k }); if (!j) return;
      found.replaceChildren(...(j.chats.length ? j.chats.map((c) => btn((c.name || 'گفتگو') + ' · ' + c.id, () => { chat.value = c.id; }, 'sm')) : [h('span', { class: 'warn' }, 'پیامی نبود: اول در گوشی به ربات یک پیام بدهید، بعد دوباره بزنید.')]));
    };
    f.append(h('div', { class: 'mut' }, how), fldOf('توکن ربات (فقط روی همین سرور می‌ماند)', tok), fldOf('شناسه چت (فقط به همین گفتگو فرستاده می‌شود)', chat),
      h('div', { class: 'row' }, btn('پیدا کردن شناسه', find, 'sm'), h('span', { class: 'mut small' }, 'پیش از آن در گوشی به ربات یک پیام بدهید.')), found,
      h('label', { class: 'chk' }, on, 'فرستادن هشدار با این ربات'),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => { if (await save({ on: on.checked })) close(); }, 'pri'),
        b.token ? btn('پاک کردن توکن', async () => { if (await ask('توکن ربات ' + name + ' حذف شود؟') && await save({ token: null, on: false })) close(); }, 'danger') : null, btn('انصراف', close, 'ghost')));
  });
}
function limitDlg() {
  const n = S.nt;
  dialog('زمان و حد هشدارها', (f, close) => {
    const F = [['hold', 'خبر قطعی پس از چند دقیقه', 1, 60], ['max', 'بیشترین پیام در ساعت', 1, 60], ['low_gb', 'حجم بسته کمتر از (گیگ)', 0, 1000], ['low_days', 'روز مانده بسته تا', 0, 60], ['use_times', 'مصرف دستگاه، چند برابر روز معمول', 1.5, 100], ['use_gb', 'و دست‌کم (گیگ در روز)', 0.1, 1000]]
      .map(([k, t, min, max]) => [k, h('input', { type: 'number', class: 'ltr', step: 'any', min, max, value: n[k] }), t]);
    const q = [0, 1].map((i) => h('input', { type: 'text', class: 'ltr', maxlength: '5', placeholder: ['23:00', '07:00'][i], value: n.quiet[i] || '' }));
    f.append(h('div', { class: 'grid2' }, F.map(([, el, t]) => fldOf(t, el)), fldOf('سکوت از ساعت (خالی: بی سکوت)', q[0]), fldOf('تا ساعت', q[1])),
      h('div', { class: 'mut' }, 'خبرهای ساعت سکوت و بیش از حد ساعت گم نمی‌شوند و بعد در یک پیام می‌آیند. روز معمول هر دستگاه میانگین ۱۴ روز گذشته خودش است و دست‌کم ۳ روز داده می‌خواهد.'),
      h('div', { class: 'dlg-foot' }, btn('ذخیره', async () => { const v = q.map((x) => x.value.trim()); if (await ntSave({ ...Object.fromEntries(F.map(([k, el]) => [k, +el.value])), quiet: v[0] || v[1] ? v : [] })) close(); }, 'pri'), btn('انصراف', close, 'ghost')));
  });
}
function quotaCard() {   // subscriptions page: remaining volume, expiry and forecast of every package; read only while the alerts are set up
  const q = S.quota; if (!q || !q.rows.length) return null;
  const days = (r) => r.days == null ? h('span', { class: 'mut' }, '—') : h('span', { class: r.days <= 3 ? 'warn' : '' }, r.days ? 'حدود ' + r.days + ' روز دیگر' : 'امروز');
  return h('div', { class: 'sec card' }, h('h2', {}, 'پایان بسته‌ها'), q.err ? h('div', { class: 'bad' }, q.err) : null,
    h('div', { class: 'tblwrap' }, h('table', { class: 'tbl' }, h('tr', {}, ['بسته', 'مانده', 'پایان اعتبار', 'با این روند تمام می‌شود', 'هشدار'].map((x) => h('th', {}, x))),
      q.rows.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, r.mb == null ? '—' : num((r.mb / 1024).toFixed(1) + ' GB')),
        h('td', {}, r.expire ? [num(r.expire), r.exp_days == null ? '' : h('span', { class: 'mut small' }, ' (' + (r.exp_days < 0 ? 'تمام شده' : r.exp_days + ' روز') + ')')] : '—'), h('td', {}, days(r)),
        h('td', {}, h('input', { type: 'checkbox', class: 'sw', role: 'switch', 'aria-label': 'هشدار ' + r.name, checked: r.alert, onchange: async (e) => { if (await ntSave({ skip: flip(q.rows.filter((x) => !x.alert).map((x) => x.key), r.key, e.target.checked) })) refreshQuota(); } })))))),
    h('div', { class: 'mut small mt2' }, 'روند از مصرف ۷ روز گذشته حساب می‌شود و دست‌کم ۲ روز داده می‌خواهد؛ خرید بسته تازه مصرف به شمار نمی‌آید.'));
}
function hideCard() {
  const row = ([k, tx]) => h('label', { class: 'chk' }, h('input', { type: 'checkbox', class: 'sw', role: 'switch', checked: vis(k), onchange: async (e) => {
    const hide = !e.target.checked, j = await act('/hide', { key: k, hide }, tx + (hide ? ' پنهان شد' : ' نمایش داده می‌شود'));
    if (j) S.status.hide = j.hide;
    render(); liveLast.clear(); runLive(true);   // a part shown again is read at once
  } }), tx);
  return h('div', { class: 'sec card' }, h('h2', {}, 'بخش‌های پنل'),
    h('div', { class: 'mut' }, 'بخش خاموش فقط از صفحه پنهان می‌شود و کارش ادامه دارد (مثلاً Kill switch فعال می‌ماند). هشدارها همیشه نمایش داده می‌شوند. برای همه مرورگرها یکی است.'),
    !S.status ? null : h('div', { class: 'grid2 my2' }, HIDE.map(([pg, L]) => h('div', { class: 'sws' }, h('b', {}, pg), L.map(row)))));
}

// ---------- backup / restore of the settings (phase 3): plain JSON with secrets (subscription URLs, node links, socks logins) ----------
const BK_SEC = { subs: 'اشتراک‌ها', manual: 'گره‌های دستی', tunnels: 'تونل‌ها', ports: 'درگاه تونل‌ها', listeners: 'ورود socks تونل‌ها',
  prefer: 'مودم ترجیحی', hide: 'بخش‌های پنهان پنل', srvtests: 'آزمون‌های سرور', lists: 'قانون‌های مسیریابی روتر', router: 'روتر' };
const BK_KEY = { order: 'ترتیب قانون‌ها', dns: 'DNS', tunnel: 'تونل پیش‌فرض', prefer: 'مودم ترجیحی' };
function reportCard() {
  return h('div', { class: 'sec card', id: 'report' }, h('h2', {}, 'گزارش عیب‌یابی'),
    h('div', { class: 'mut' }, 'یک فایل برای وقتی که از کسی کمک می‌خواهید: وضعیت سرویس‌ها، مودم‌ها و تونل‌ها، قطعی‌های ۳۰ روز، رویدادها و شمار خطاها. ' +
      'توکن، رمز، نشانی اشتراک و گره، IP خروجی، نام گره‌ها و دستگاه‌ها در آن نیست و نام‌ها عوض شده‌اند (modem1، tunnel2). ساختنش چند ثانیه طول می‌کشد.'),
    h('div', { class: 'row' }, h('a', { class: 'btn pri', href: '/report', download: '' }, 'دریافت گزارش')));
}
function backupCard() {
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true,
    onchange: (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreFile(f); } });
  return h('div', { class: 'sec card' }, h('h2', {}, 'پشتیبان و بازگردانی تنظیمات'),
    h('div', { class: 'mut' }, 'اشتراک‌ها، گره‌های دستی، تونل‌ها (با درگاه و ورود socks)، مودم ترجیحی، بخش‌های پنهان پنل، آزمون‌های سرور، و قانون‌ها، DNS و تونل پیش‌فرض روتر در یک فایل JSON. ' +
      'فایل رمزگذاری نشده و نشانی اشتراک‌ها و لینک کامل گره‌ها را دارد: جای امنی نگهش دارید. تنظیم و توکن هشدار گوشی در آن نیست.'),
    h('div', { class: 'row' }, h('a', { class: 'btn pri', href: '/backup', download: '' }, 'دریافت فایل پشتیبان'), btn('بازگردانی از فایل…', () => file.click()), file));
}
async function restoreFile(file) {
  let bk; try { bk = JSON.parse(await file.text()); } catch (e) { toast('این فایل JSON نیست', true); return; }
  const chk = await act('/restore/check', { backup: bk }); if (!chk) return;
  if (!chk.diff.length) { toast('فایل با تنظیمات فعلی یکی است؛ چیزی عوض نمی‌شود.'); return; }
  const keys = (a, m = BK_KEY) => a.map((k) => m[k] || k).join('، '), hideN = Object.fromEntries(HIDE.flatMap((x) => x[1]));
  dialog('بازگردانی تنظیمات', (f, close) => {
    const go = btn('بازگردانی', async () => {
      go.disabled = true; go.textContent = 'در حال بازگردانی… (تا چند دقیقه)';
      const r = await act('/restore/apply', { backup: bk });
      if (!r) { go.disabled = false; go.textContent = 'بازگردانی'; return; }
      f.replaceChildren(h('h2', {}, r.failed.length ? 'بازگردانی با خطا: ' + r.failed.join('، ') : 'بازگردانی انجام شد'),
        h('pre', {}, r.steps.join('\n')), h('div', { class: 'row' }, btn('بستن', close)));
      refreshAll();
    }, 'pri');
    f.append(h('div', { class: 'mut' }, 'فایل ' + fmtT(chk.t) + '. این‌ها عوض می‌شود (+ تازه، − حذف، ~ تغییر):'),
      h('div', { class: 'kv my2' }, chk.diff.map((s) => [BK_SEC[s.name] || s.name, s.name === 'hide' ? h('span', {}, 'پنهان: ' + (keys(s.added, hideN) || '—') + ' · نمایان: ' + (keys(s.removed, hideN) || '—')) : h('span', {},
        s.added.length ? h('div', { class: 'ok' }, '+ ' + keys(s.added)) : null, s.removed.length ? h('div', { class: 'bad' }, '− ' + keys(s.removed)) : null,
        s.changed.length ? h('div', { class: 'warn' }, '~ ' + keys(s.changed)) : null)])),
      h('div', { class: 'mut' }, 'پیش از تغییر، تنظیمات فعلی روی ' + HOST + ' نگه داشته و اگر روتر روی Proxmox باشد از آن snapshot گرفته می‌شود. ' + BUILD_WARN +
        ' هر قانون روتر که عوض شود xray روتر را یک بار از نو راه می‌اندازد.'),
      h('div', { class: 'row' }, go, btn('انصراف', close, 'ghost')));
  });
}

// ---------- xray core of the tunnel server: version, GitHub releases, update with automatic rollback (v2ray-core) ----------
const CORE_WARN = 'xray این سرور حدود یک ثانیه از نو راه می‌افتد و اتصال‌های باز همه تونل‌ها یک بار قطع می‌شوند.';
const verCmp = (a, b) => { const x = a.replace(/^v/, '').split('.').map(Number), y = b.replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
let corePre = false, coreVia = null, corePick = null;
try { corePre = localStorage.getItem('v2p_core_pre') === '1'; } catch (e) {}
function viaSelect(last) {   // download path of the tunnel server (GitHub, a web site): one choice for the whole panel
  const tuns = S.tunnels || [];
  if (!coreVia) coreVia = last || ((tuns.find((t) => !t.off && linesOf(t.alive).some((l) => t.alive[l])) || {}).id) || 'direct';
  return h('select', { 'aria-label': 'مسیر دریافت', onchange: (e) => { coreVia = e.target.value; } },
    h('option', { value: 'direct', selected: coreVia === 'direct' }, 'مستقیم (بی تونل)'),
    tuns.filter((t) => !t.off || t.id === coreVia).map((t) => h('option', { value: t.id, selected: coreVia === t.id }, 'از راه تونل ' + tunName(t))));
}
function coreCard() {
  const c = S.core, j = S.job, busy = !!(j && j.running), card = (...k) => h('div', { class: 'sec card' }, h('h2', {}, 'هسته xray'), k);
  if (!c) return card(h('div', { class: 'mut' }, 'در حال خواندن…'));
  const ck = c.check;
  const via = viaSelect(ck && ck.via);
  const rel = ck ? ck.releases.filter((r) => corePre || !r.pre) : [], top = rel[0];
  const newer = top && c.current && verCmp(top.tag, c.current) > 0;
  const want = rel.some((r) => r.tag === corePick) ? corePick : top && top.tag;   // the version picked here stays through a refresh
  const pick = h('select', { onchange: (e) => { corePick = e.target.value; } }, rel.map((r) => h('option', { value: r.tag, selected: r.tag === want },
    r.tag + (r.pre ? ' (پیش‌انتشار)' : '') + ' · ' + r.date + (r.tag === 'v' + c.current ? ' · نصب‌شده' : ''))));
  const check = async () => { const r = await act('/core/check', { via: coreVia }); if (r) { S.core = r; render(); } };
  const install = async () => {
    const tag = pick.value; if (!tag) return;
    if (!await ask('xray از ' + c.current + ' به ' + tag.slice(1) + ' تغییر کند؟\nفایل دریافت و با checksum سنجیده می‌شود و پیش از تعویض با پیکربندی فعلی آزموده می‌شود؛ اگر xray سالم بالا نیامد نسخه قبلی خودکار برمی‌گردد.\n' + CORE_WARN)) return;
    startJob('core_install', { tag, via: coreVia });
  };
  const back = async () => { if (await ask('xray به نسخه قبلی (' + c.prev + ') برگردد؟\n' + CORE_WARN)) startJob('core_rollback'); };
  return card(
    h('div', { class: 'row' }, 'نسخه نصب‌شده ', h('b', { class: 'ltr' }, c.current || '?'),
      ck ? (newer ? chip('نسخه تازه: ' + top.tag.slice(1), 'warn') : top ? chip('به‌روز است', 'ok') : null) : null,
      h('span', { class: 'mut' }, ck ? 'آخرین بررسی ' + fmtT(ck.checked) : 'هنوز بررسی نشده')),
    h('div', { class: 'row' }, h('span', { class: 'mut' }, 'دریافت'), via,
      h('label', { class: 'chk' }, h('input', { type: 'checkbox', checked: corePre, onchange: (e) => {
        corePre = e.target.checked; try { localStorage.setItem('v2p_core_pre', corePre ? '1' : ''); } catch (x) {} render(); } }), 'نسخه‌های پیش‌انتشار هم'),
      btn('بررسی نسخه‌ها', check, 'sm', { disabled: busy })),
    rel.length || c.prev ? h('div', { class: 'row' }, rel.length ? [pick, btn('نصب این نسخه', install, newer ? 'sm pri' : 'sm', { disabled: busy })] : null,
      c.prev ? btn('برگشت به ' + c.prev, back, 'sm ghost', { disabled: busy }) : null) : null,
    j && j.mode.startsWith('core_') ? h('div', {}, busy ? chip('در حال اجرا…', 'warn') : j.rc != null ? chip(j.rc === 0 ? 'انجام شد' : 'ناموفق (کد ' + j.rc + ')', j.rc === 0 ? 'ok' : 'bad') : null,
      h('pre', {}, j.log || '(بدون خروجی)')) : null);
}
async function refreshCore() { if (!vis('core')) return; try { S.core = await api('/core'); } catch (e) {} rerender(['settings']); }
let pwCard;   // built once: settings re-renders every few seconds and must not wipe what is being typed
function passCard(cur) {   // cur: the password of this login (wizard)
  if (pwCard) return pwCard;
  const inp = (ac) => h('input', { type: 'password', class: 'ltr', autocomplete: ac, required: true, maxlength: '128' });
  const old = inp('current-password'), n1 = inp('new-password'), n2 = inp('new-password');
  if (cur) old.value = cur;
  const err = h('div', { class: 'bad', role: 'alert' });
  const go = h('button', { type: 'submit', class: 'btn pri' }, 'تغییر رمز');
  const f = h('form', { class: 'pwform' },
    h('input', { type: 'text', name: 'username', value: 'admin', autocomplete: 'username', class: 'hide' }),
    h('label', { class: 'field' }, h('span', {}, 'رمز فعلی'), old),
    h('label', { class: 'field' }, h('span', {}, 'رمز تازه (دست‌کم ۸ نویسه)'), n1),
    h('label', { class: 'field' }, h('span', {}, 'تکرار رمز تازه'), n2),
    err, h('div', { class: 'row' }, go));
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = '';
    if (n1.value.length < 8) { err.textContent = 'رمز تازه دست‌کم ۸ نویسه باشد.'; return n1.focus(); }
    if (n1.value !== n2.value) { err.textContent = 'رمز تازه و تکرارش یکی نیستند.'; return n2.focus(); }
    go.disabled = true;
    try { await api('/passwd', { old: old.value, new: n1.value }); f.reset(); toast('رمز عوض شد. نشست‌های دیگر بیرون رفتند.'); if (S.step === 0) setupGo(1); }
    catch (x) { err.textContent = x.message; }
    go.disabled = false;
  });
  return (pwCard = h('div', { class: 'sec card' }, h('h2', {}, 'رمز پنل'),
    h('div', { class: 'mut' }, 'کاربر admin. پس از تغییر، این مرورگر وارد می‌ماند و همه نشست‌های دیگر بیرون می‌روند.'), f));
}
async function setPrefer(l) {
  const t = l === 'router' ? 'همراه مودم فعال روتر' : LN[l];
  if (!await ask('مودم ترجیحی تونل‌ها «' + t + '» شود؟ همان لحظه جابه‌جا می‌شوند.')) return render();
  if (await act('/prefer?line=' + l, {}, 'مودم ترجیحی: ' + t)) { refreshStatus(); setTimeout(refreshTunnels, 1500); }
}
function setTheme(v) {
  if (v) document.documentElement.dataset.theme = v; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem('v2p_theme', v); } catch (e) {}
}
const manualJob = () => startJob('manual', {}, true);   // a manual node added, changed, renamed or deleted: no subscription is fetched, the page stays
async function startJob(mode, extra, stay) {   // the tab that shows the job log: settings (core card) or subscriptions; stay = already there
  const j = await act('/job/start', { mode, ...extra });
  if (!j) return;
  toast(j.queued ? 'در نوبت بررسی؛ پس از کار جاری خودکار انجام می‌شود' : 'شروع شد');
  if (!stay) switchTab(mode.startsWith('core_') ? 'settings' : 'subs');
  pollJob();
}
let pollT;
async function pollJob() {
  clearTimeout(pollT);
  const was = !!(S.job && S.job.running), t0 = S.job && S.job.started;
  try { S.job = await api('/job'); } catch (e) { return; }
  if (was && !S.job.running && S.job.mode === 'manual') toast(S.job.rc === 0 ? 'گره‌های دستی به کار گرفته شدند' : 'به کار گرفتن گره‌های دستی ناموفق بود؛ گزارش در صفحه اشتراک‌ها', S.job.rc !== 0);
  if (S.tab === 'settings' || S.tab === 'subs') render(); else renderTop();
  if (S.job.running) { pollT = setTimeout(pollJob, 2000); if (was && S.job.started !== t0) refreshNodes(); }   // a waiting job began: the results of the one before are there
  else if (S.job.rc != null) { if (S.job.mode.startsWith('core_')) refreshCore(); else { refreshNodes(); refreshSubs(); refreshTunnels(); } }
}

// ---------- first-login wizard: on a new server only (status.setup, written by install.sh) ----------
// A bar with the step above the usual page of that step (lines, subs); the password and the router have no page of their own.
const STEPS = [
  ['رمز پنل', null, 'رمزی که نصب‌کننده ساخته موقت است. رمز خودتان را بگذارید؛ بی این گام ادامه ممکن نیست.'],
  ['مودم‌ها', 'lines', 'این مودم‌ها از روی کارت‌های شبکه سرور پیدا شده‌اند. نام دلخواه بگذارید و ترتیب را درست کنید: اولی مودم اصلی است. اگر مودم دیگری هم به سرور وصل است و این‌جا نیست، با «افزودن مودم» اضافه‌اش کنید. اگر یک مودم دارید و نامش مهم نیست، همین را نگه دارید.'],
  ['اشتراک یا گره', 'subs', 'آدرس اشتراک را با «اشتراک تازه» یا یک لینک را با «افزودن گره» بدهید. گره‌ها دریافت و آزموده می‌شوند و برای هر کشور یک تونل ساخته می‌شود؛ چند دقیقه طول می‌کشد.'],
  ['روتر', null, 'اگر روتر OpenWrt دارید آن را وصل کنید. بی روتر هم تونل‌ها کار می‌کنند: آدرس و رمز SOCKS5 هر تونل را در برنامه‌ها بگذارید.'],
];
function setupGo(i) { S.step = i; if (STEPS[i][1]) switchTab(STEPS[i][1]); else { render(); scrollTo(0, 0); } }
async function setupEnd() {
  if (!await act('/setup/done', {})) return;
  S.step = null; await refreshStatus(); switchTab('dash');
}
function renderSetup() {
  const box = $('#setup'), i = S.step, on = i != null, a = document.activeElement;
  document.body.classList.toggle('setup', on); document.body.classList.toggle('solo', on && !STEPS[i][1]);
  if (!on) { box.replaceChildren(); return; }
  if (box.contains(a) && a.tagName === 'INPUT' && box.dataset.step === String(i)) return;   // do not disturb the typing
  box.dataset.step = i;
  const tuns = (S.tunnels || []).length, rd = S.router && S.router.redirect;
  box.replaceChildren(h('div', { class: 'card' },
    h('ol', { class: 'steps' }, STEPS.map(([t], n) => h('li', { class: n === i ? 'on' : n < i ? 'done' : '', 'aria-current': n === i ? 'step' : null }, h('span', { class: 'num' }, String(n + 1)), t))),
    h('div', { class: 'mut' }, STEPS[i][2]),
    i === 0 ? null : h('div', { class: 'row mt3' },
      i === 2 ? [btn('افزودن گره', addNodeDlg), chip(tuns ? tuns + ' تونل آماده است' : 'هنوز تونلی ساخته نشده', tuns ? 'ok' : '')] : null,
      h('span', { class: 'spacer' }),
      i > 1 ? btn('قبلی', () => setupGo(i - 1), 'ghost') : null,
      i < 3 ? btn('بعدی', () => setupGo(i + 1), 'pri') : btn('پایان', setupEnd, 'pri'))),
    ...(i === 0 ? [passCard()] : i === 3 ? [noRouter() ? routerLinkCard() : h('div', { class: 'card' }, h('h2', {}, 'روتر وصل است', h('span', { class: 'spacer' }), chip(lri(S.status ? S.status.router : ''), 'ok')),
      h('div', { class: 'mut' }, rd ? 'اینترنت همه دستگاه‌ها از تونل می‌رود.' : 'هنوز هیچ دستگاهی از تونل نمی‌رود. هر وقت آماده بودید روشن کنید؛ بعداً هم از صفحه «روتر» می‌شود.'),
      rd || !S.router ? null : h('div', { class: 'row' }, btn('هدایت همه دستگاه‌ها', redirectAll, 'pri')))] : []));
}

// ---------- shell ----------
// [id, title, icon, render, phone bottom bar order (1..4, 0 = under «بیشتر»), desktop sidebar group]
const TAB_GRPS = [['mon', 'پایش'], ['mgr', 'مدیریت'], ['sys', 'سیستم']];
const TABS = [
  ['dash', 'داشبورد', 'dash', renderDash, 1, 'mon'], ['paths', 'اتصال‌ها', 'paths', renderPaths, 4, 'mon'], ['events', 'رویدادها', 'events', renderEvents, 0, 'mon'],
  ['tunnels', 'تونل‌ها', 'tunnels', renderTunnels, 2, 'mgr'], ['routing', 'مسیریابی', 'routing', renderRouting, 0, 'mgr'], ['nodes', 'گره‌ها', 'nodes', renderNodes, 3, 'mgr'], ['subs', 'اشتراک‌ها', 'subs', renderSubs, 0, 'mgr'],
  ['lines', 'مودم‌ها', 'modem', renderLines, 0, 'mgr'],
  ['router', 'روتر', 'router', renderRouter, 0, 'sys'], ['settings', 'تنظیمات', 'settings', renderSettings, 0, 'sys'],
];
const panes = {};
// The open tab lives in the address (#nodes …): each browser tab keeps its own page, back/forward work and a link opens that page.
const tabOf = (hs) => { const t = decodeURIComponent((hs || '').replace(/^#\/?/, '')); return TABS.some((x) => x[0] === t) ? t : null; };
function switchTab(t) {
  S.tab = t;
  if (tabOf(location.hash) !== t) history.pushState(null, '', '#' + t);
  $('#side').classList.remove('more');
  render();
  scrollTo(0, 0);
  if (t === 'routing' && !S.geo) refreshGeo();
  runLive(true);
}
const onAddr = () => { if (S.step != null) return; const t = tabOf(location.hash) || 'dash'; if (t !== S.tab) switchTab(t); };
addEventListener('popstate', onAddr); addEventListener('hashchange', onAddr);

// Live data: what each tab shows is read again every N seconds while it is open, at once when the tab is opened, and when the
// browser tab or window comes back. Nothing is read while the page is hidden, a dialog is open or the login screen shows.
const LIVE = {
  dash: [[refreshTunnels, 10], [refreshRouter, 10], [refreshDevs, 10], [refreshNodes, 30], [refreshStatus, 30], [refreshHealth, 60], [refreshTraffic, 60], [refreshDevNames, 300], [refreshStats, 60]],
  tunnels: [[refreshTunnels, 10], [refreshRouter, 10], [refreshNodes, 30], [refreshStatus, 30], [refreshStats, 60]],
  routing: [[refreshRouter, 10], [refreshTunnels, 30]],
  nodes: [[refreshNodes, 30], [refreshTunnels, 30], [refreshStats, 60]],
  paths: [[refreshPtab, 15], [refreshDevNames, 300]],
  router: [[refreshRtab, 15], [refreshSrv, 300]],
  events: [[refreshTunnels, 10], [refreshRouter, 15], [refreshHealth, 60], [refreshRevents, 15]],
  subs: [[refreshSubs, 20], [refreshNodes, 60], [refreshTunnels, 60], [refreshQuota, 60]],
  lines: [[refreshLines, 15], [refreshRouter, 15], [refreshFo, 10], [refreshLh, 60], [refreshStatus, 30]],
  settings: [[refreshStatus, 20], [refreshCore, 60], [refreshNotify, 30]],
};
const liveLast = new Map(), liveBusy = new Set();
function runLive(now, force) {   // now: tab opened / window returned; force: explicit manual refresh button
  if (document.hidden || locked() || dlgOpen() || document.body.classList.contains('wait') || (S.paused && !force)) return;
  if (force) S.errCnt = 0;
  const t = Date.now(), mul = force ? 1 : Math.min(8, 2 ** Math.min(S.errCnt || 0, 3));
  for (const [fn, sec] of [...(LIVE[S.tab] || []), [pollJob, 15]]) {   // pollJob: an update started from another browser shows too
    if (liveBusy.has(fn) || (fn === refreshNodes && S.testing) || (fn === pollJob && S.job && S.job.running)) continue;
    if (t - (liveLast.get(fn) || 0) < (now ? 3 : sec) * mul * 1000) continue;
    liveLast.set(fn, t); liveBusy.add(fn);
    Promise.resolve().then(fn).catch(() => {}).finally(() => liveBusy.delete(fn));
  }
}
function drawLive() {   // header: when the data was last read, paused state, or stale/error; updates body.stale
  const el = $('#live'); if (!el) return;
  const stale = isStale();
  document.body.classList.toggle('stale', stale);
  const s = S.okAt ? Math.round((Date.now() - S.okAt) / 1000) : null;
  const txt = S.paused ? 'مکث نمایش' : S.netErr ? 'سرور پاسخ نمی‌دهد' : stale ? 'داده کهنه · ' + (s < 60 ? s + ' ثانیه' : Math.round(s / 60) + ' دقیقه') + ' پیش'
    : s == null ? '' : s < 5 ? 'زنده' : 'به‌روز: ' + (s < 60 ? s + ' ثانیه' : Math.round(s / 60) + ' دقیقه') + ' پیش';
  el.className = 'live ' + (S.paused ? 'paused' : S.netErr ? 'bad' : stale ? 'warn' : 'ok');
  el.firstChild.lastChild.textContent = txt;
  const pb = el.querySelector('[data-pause]');
  if (pb) {
    pb.title = S.paused ? 'ادامه نمایش زنده' : 'مکث نمایش (پایش سرور ادامه دارد)';
    pb.setAttribute('aria-label', pb.title);
    pb.setAttribute('aria-pressed', String(S.paused));
    pb.replaceChildren(icon(S.paused ? 'play' : 'pause'));
  }
}
function togglePause() {
  S.paused = !S.paused;
  drawLive(); renderTop();
  if (!S.paused) { liveLast.clear(); runLive(true); }
}
addEventListener('visibilitychange', () => { if (document.hidden) abortPolls('hidden'); else runLive(true); });
addEventListener('focus', () => runLive(true));
setInterval(() => { runLive(false); drawLive(); }, 1000);
function renderTop() {
  const top = $('#top'); top.replaceChildren();
  const on = (S.tunnels || []).filter((t) => !t.off), down = on.filter((t) => !t.group).length, fb = on.filter((t) => t.group && !['own', 'manual', 'both'].includes(t.group)).length;
  if (down) top.append(chip(down + ' تونل بسته', 'bad'));
  if (fb) top.append(chip(fb + ' تونل روی پشتیبان', 'warn'));
  if (S.tunnels && !down && !fb) top.append(chip('همه تونل‌ها سالم', 'ok'));
  if (S.job && S.job.running) top.append(chip('به‌روزرسانی در جریان است', 'warn'));
}
const icon = (ic) => sv('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'ic' }, sv('path', { d: ICONS[ic] }));
// ---------- version of PolRah: shown in the side bar; a click compares it with the public repository ----------
const REPO = 'https://github.com/akmfad1/polrah';
async function refreshVer() { try { S.ver = await api('/update'); } catch (e) { return; } drawVer(); }
function drawVer() {
  const v = S.ver; if (!v) return;
  const b = $('#ver'); b.hidden = false; b.classList.toggle('new', v.newer);
  b.textContent = 'نسخه ' + v.version + (v.newer ? ' · نسخه ' + v.check.latest + ' آمده' : ''); b.title = 'بررسی نسخه تازه';
}
const VER_END = { ok: ['نصب شد', 'ok'], unchanged: ['نصب نشد؛ چیزی عوض نشد', 'bad'], back: ['سالم بالا نیامد؛ نسخه قبلی برگشت', 'bad'], broken: ['ناموفق؛ برگشت هم کامل نشد', 'bad'], '': ['نیمه‌کاره قطع شد', 'bad'] };
let verT, verDraw = () => {};   // verDraw: redraws the open version dialog
async function pollVer() {   // while a version is being installed; the panel itself restarts meanwhile, so no answer only means: ask again
  clearTimeout(verT);
  if (locked()) return;
  await refreshVer(); verDraw();
  if (S.ver.busy) verT = setTimeout(pollVer, 2000);
  else if ((S.ver.last || {}).end === 'ok') location.reload();   // the page of the new version
}
function verDlg() {
  dialog('نسخه پُل‌راه', (f, close) => {
    const box = h('div', {});
    const draw = () => {
      const v = S.ver || {}, c = v.check, l = v.last, end = l && !v.busy && VER_END[l.end];
      box.replaceChildren(h('div', { class: 'kv' }, 'نسخه نصب‌شده', num(v.version || '—'), 'نسخه مخزن', c ? num(c.latest || 'بی شماره') : h('span', { class: 'mut' }, 'هنوز بررسی نشده'),
          ...(c ? ['آخرین بررسی', h('span', {}, fmtEvT(c.t))] : [])),
        h('p', { class: v.newer ? 'warn' : c ? 'ok' : 'mut' }, v.newer ? 'نسخه تازه‌ای آمده است.' : !c ? 'برای دیدن آخرین نسخه «بررسی کن» را بزنید.' : c.latest ? 'نسخه تازه‌تری در مخزن نیست.' : 'مخزن هنوز شماره نسخه ندارد؛ یعنی از نسخه نصب‌شده قدیمی‌تر است.'),
        v.newer && v.own ? h('div', { class: 'mut' }, 'این نصب بخش‌های ویژه خودش را دارد و از مخزن عمومی به‌روز نمی‌شود.') : '',
        v.newer && !v.own ? h('div', { class: 'mut' }, 'تنظیم‌ها، تونل‌ها و رمز می‌مانند. روتر جدا به‌روز می‌شود؛ روش آن در راهنمای مخزن است.') : '',
        v.busy ? chip('در حال نصب نسخه ' + ((c || {}).latest || '') + '…', 'warn') : end ? h('div', { class: end[1] }, 'آخرین نصب، نسخه ' + l.to + ' (' + fmtT(l.t) + '): ' + end[0]) : '',
        v.busy || (end && l.end !== 'ok') ? h('pre', { class: 'ltr' }, v.log || '…') : '');
      check.disabled = !!v.busy; check.classList.toggle('pri', !v.newer || !!v.own);
      inst.hidden = !v.newer || !!v.own; inst.disabled = !!v.busy; inst.textContent = 'نصب نسخه ' + ((c || {}).latest || '');
    };
    const check = btn('بررسی کن', async () => { const r = await act('/update/check', { via: coreVia }); if (r) { S.ver = r; drawVer(); draw(); } });
    const inst = btn('', async () => {
      if (!await ask('نسخه ' + S.ver.check.latest + ' نصب شود؟\nپنل و شاید تونل‌ها چند ثانیه قطع می‌شوند. اگر نسخه تازه سالم بالا نیامد، نسخه و تنظیم‌های فعلی خودکار برمی‌گردند.', 'نصب کن')) return;
      const r = await act('/update/install', { via: coreVia }); if (r) { S.ver = r; pollVer(); }
    }, 'pri');
    draw(); verDraw = draw;
    if ((S.ver || {}).busy) pollVer();
    f.append(box, h('div', { class: 'dlg-foot' }, inst, check, viaSelect(), h('a', { class: 'btn', href: REPO, target: '_blank', rel: 'noopener' }, 'صفحه مخزن'), btn('بستن', close, 'ghost')));
  });
}
const THEMES = { '': 'خودکار', light: 'روشن', dark: 'تیره' };
// A redraw replaces the controls: the keyboard focus goes back to the same one (tag, row or card, label without its numbers).
const focusKey = (e) => [e.tagName, ((e.closest('tr, .card') || e).querySelector('b, .name') || {}).textContent, (e.getAttribute('aria-label') || e.title || e.textContent).replace(/[\d.%—]+/g, '')].join('|');
function keepFocus(draw) {
  const a = document.activeElement, box = a && a.closest('#nav, #more, .pane'); if (!box) return draw();
  const all = () => [...box.querySelectorAll('a, button, input, select, textarea, [tabindex]')], i = all().indexOf(a), key = focusKey(a);
  draw();
  if (document.activeElement === a) return;
  const now = all(), same = (e) => e && focusKey(e) === key, to = a.isConnected ? a : same(now[i]) ? now[i] : now.find(same);
  if (to) to.focus({ preventScroll: true });
}
const render = () => keepFocus(draw);
function draw() {
  const iss = visibleIssues(), onT = (S.tunnels || []).filter((t) => !t.off);
  const tunBad = onT.filter((t) => !t.group).length, tunWarn = onT.filter((t) => t.group && (!['own', 'manual', 'both'].includes(t.group) || t.manual_dead)).length;
  const badgeOf = (id) => {
    if ((id === 'dash' || id === 'events') && iss.length) return h('span', { class: 'nav-badge' + (iss.some((x) => x.cls === 'bad') ? '' : ' warn'), title: iss.length + ' مورد نیازمند توجه' }, String(iss.length));
    if (id === 'tunnels' && (tunBad || tunWarn)) return h('span', { class: 'nav-badge' + (tunBad ? '' : ' warn'), title: (tunBad ? tunBad + ' بسته ' : '') + (tunWarn ? tunWarn + ' پشتیبان/هشدار' : '') }, String(tunBad + tunWarn));
    return null;
  };
  const link = ([id, title, ic, , main]) => h('a', { href: '#' + id, class: (S.tab === id ? 'on ' : '') + (main ? 'main' : 'extra'), 'data-ord': main ? String(main) : null, 'aria-current': S.tab === id ? 'page' : null }, icon(ic), h('span', {}, title), badgeOf(id));
  const secOn = TABS.some((t) => t[0] === S.tab && !t[4]);
  const navNodes = [];
  for (const [gk, gl] of TAB_GRPS) {
    navNodes.push(h('div', { class: 'nav-grp', 'aria-hidden': 'true' }, gl));
    for (const tab of TABS.filter((t) => t[5] === gk)) navNodes.push(link(tab));
  }
  $('#nav').replaceChildren(...navNodes,
    h('button', { type: 'button', class: 'morebtn' + (secOn ? ' on' : ''), 'aria-expanded': String($('#side').classList.contains('more')), 'aria-controls': 'more',
      onclick: (e) => { e.stopPropagation(); const o = $('#side').classList.toggle('more'); e.currentTarget.setAttribute('aria-expanded', String(o)); } }, icon('more'), h('span', {}, 'بیشتر')));
  const th = document.documentElement.dataset.theme || '';
  const thIc = th === 'light' ? 'sun' : th === 'dark' ? 'moon' : 'theme', thTip = 'تم: ' + THEMES[th] + ' (کلیک برای تغییر)';
  $('#more').replaceChildren(...TABS.filter((t) => !t[4]).map(link),
    h('button', { type: 'button', onclick: verDlg }, icon('refresh'), h('span', {}, 'نسخه ' + ((S.ver || {}).version || ''))),
    h('button', { type: 'button', onclick: logout }, icon('logout'), h('span', {}, 'خروج')));
  const thBtn = $('#theme');
  thBtn.replaceChildren(icon(thIc)); thBtn.title = thTip; thBtn.setAttribute('aria-label', thTip);
  const tt = TABS.find((t) => t[0] === S.tab)[1];
  $('#title').textContent = tt; document.title = tt + ' · پُل‌راه';
  for (const [id, , , fn] of TABS) { panes[id].classList.toggle('show', S.tab === id); if (S.tab === id) fn(panes[id]); }
  renderSetup();
  renderTop();
}
let nmRz;   // window resized: redraw the map when its scale k changed (constant text size)
addEventListener('resize', () => { clearTimeout(nmRz); nmRz = setTimeout(() => { const s = document.querySelector('.nm svg');
  if (s && ((innerWidth < 600) !== !!S.nmV || (!S.nmV && S.nmK && Math.abs(s.viewBox.baseVal.width / Math.max(720, s.clientWidth) / S.nmK - 1) > 0.03))) rerender(['dash']); }, 250); });
let selAt = 0;   // a list was pressed: taken as open until a choice, Escape or a press elsewhere, 30 s at most
for (const ev of ['pointerdown', 'keydown', 'change']) document.addEventListener(ev, (e) => { selAt = ev !== 'change' && e.key !== 'Escape' && e.target.tagName === 'SELECT' ? Date.now() : 0; }, true);
const typing = () => { const e = document.activeElement; return !!(e && (/^(INPUT|TEXTAREA)$/.test(e.tagName) || (e.tagName === 'SELECT' && Date.now() - selAt < 30000)) && e.closest('.pane.show')); };   // a timed refresh must not wipe what is being typed or close an open list
const rerender = (tabs) => {   // a hovered network map is not redrawn (its tooltip would jump): once the mouse leaves
  if (S.tab === 'dash' && (S.nmHover || S.nmDrag) && tabs.includes('dash')) { S.nmPend = true; renderTop(); return; }
  if (tabs.includes(S.tab) && !dlgOpen() && !typing() && rDrag == null) render(); else renderTop();
};
async function refreshTunnels() { try { const j = await api('/tunnels', undefined, { key: 'tunnels' }); S.tunnels = j.tunnels; S.events = j.events || []; S.nics = j.nics || null; } catch (e) { if (e && e.aborted) return; } rerender(['dash', 'tunnels', 'nodes', 'events']); }
async function refreshStatus() { try { S.status = await api('/status', undefined, { key: 'status' }); } catch (e) { if (e && e.aborted) return; } rerender(S.status && useLines(S.status) ? TABS.map((t) => t[0]) : ['dash', 'settings']); }
async function refreshSubs() { try { const r = await api('/subscriptions', undefined, { key: 'subs' }); S.subs = r.subscriptions; S.subsVia = r.via; } catch (e) { if (e && e.aborted) return; } rerender(['subs']); }
async function refreshNodes() { try { S.nodes = await api('/nodes', undefined, { key: 'nodes' }); } catch (e) { if (e && e.aborted) return; } rerender(['dash', 'nodes']); }
async function refreshStats() { try { S.stats = await api('/stats?days=' + S.sdays, undefined, { key: 'stats' }); } catch (e) { if (e && e.aborted) return; } rerender(['dash', 'tunnels', 'nodes']); }
async function refreshRouter() {   // also feeds the live speed of the dashboard (and the map's device rates)
  if (noRouter()) { S.router = S.routerErr = null; return; }
  try { const [st, ls] = await Promise.all([api('/router/status', undefined, { key: 'router_st' }), api('/router/lists', undefined, { key: 'router_ls' })]); S.router = st; S.rlists = ls; S.routerErr = null; }
  catch (e) { if (e && e.aborted) return; S.routerErr = 'روتر پاسخ نداد: ' + e.message; }
  if (S.tab === 'routing' && !S.macs) try { S.macs = (await api('/router/paths?devs=1')).macs; } catch (e) {}   // the devices a rule can be limited to
  if (S.tab === 'routing') await refreshGeo(false);
  rerender(['routing', 'dash', 'tunnels', 'events']);
}
async function refreshDevs() {   // map device column, apart from refreshRouter so a slow conntrack pass does not hold the rest; the first
  // reading after a pause has no rate (no snapshot of the last 120 s: dt 0), so the next one comes in 4 s instead of 10
  if (!vis('map')) return;
  try { const dv = await api('/router/paths?devs=1', undefined, { key: 'devs' }); S.devs = dv; S.macs = { ...S.macs, ...dv.macs }; if (!dv.dt) setTimeout(() => { if (S.tab === 'dash' && !S.paused) { liveLast.set(refreshDevs, Date.now()); refreshDevs(); } }, 4000); } catch (e) { if (e && e.aborted) return; }
  rerender(['dash']);
}
async function refreshTraffic() { if (!vis('map')) return; try { S.traffic = await api('/rpanel/traffic', undefined, { key: 'traffic' }); S.trafficErr = null; } catch (e) { if (e && e.aborted) return; S.trafficErr = 'روتر پاسخ نداد: ' + e.message; } rerender(['dash']); }
async function refreshHealth() { try { S.health = await api('/health', undefined, { key: 'health' }); S.healthErr = null; } catch (e) { if (e && e.aborted) return; S.healthErr = 'سلامت سیستم خوانده نشد: ' + e.message; } rerender(['dash', 'events']); }
async function refreshGeo(draw = true) { try { S.geo = await api('/router/geo', undefined, { key: 'geo' }); } catch (e) { if (e && e.aborted) return; } if (draw) rerender(['routing']); }
function refreshPtab() { const v = S.pv || 'live'; if (v === 'live' && (S.pAuto || !S.conns)) loadConns(); else if (v === 'hist' && !S.hist) loadHist(); }
async function refreshRtab() {   // router tab: kill switch, router events (and nuctun status)
  const get = (p) => api(p, undefined, { key: 'rt:' + p }).then((j) => [j, null], (e) => e && e.aborted ? [null, null] : [null, 'روتر پاسخ نداد: ' + e.message]);
  const [[ks, ke], [ev], [st], [tr, te], [v6, v6e]] = await Promise.all([vis('ks') ? get('/rpanel/killswitch') : [], get('/rpanel/events'), get('/router/status'), get('/rpanel/traffic'), vis('ip6') ? get('/rpanel/ipv6') : []]);
  if (tr || te) { S.traffic = tr || S.traffic; S.trafficErr = te; }
  if (ks || ke) { S.ks = ks || S.ks; S.ksErr = ke; }
  if (v6 || v6e) { S.ip6 = v6 || S.ip6; S.ip6Err = v6e; }
  if (ev) S.revents = ev.events;
  if (st) S.router = st;
  rerender(['router']);
}
async function refreshRevents() {   // events tab: router events only
  try { S.revents = (await api('/rpanel/events', undefined, { key: 'revents' })).events || []; S.reventsErr = null; } catch (e) { if (e && e.aborted) return; S.reventsErr = 'رویدادهای روتر خوانده نشد: ' + e.message; }
  rerender(['events']);
}
async function refreshDevNames() { try { const j = await api('/devnames'); S.devNames = j.names || {}; S.devAuto = j.auto || {}; } catch (e) {} }
async function refreshAll() {   // after login / on load: everything the tabs share, then what the open tab needs
  const fns = [refreshStatus, refreshDevNames, refreshTunnels, refreshSubs, refreshNodes, refreshRouter, refreshHealth, refreshTraffic, refreshStats, refreshVer, pollJob], t = Date.now();
  fns.forEach((f) => liveLast.set(f, t));
  await fns.shift()();   // the status first: it says which parts are hidden
  if (S.status && S.status.setup && S.step == null) { const first = S.status.setup === 'pass'; if (first) passCard(S.pw); setupGo(first ? 0 : 1); }
  S.pw = null;
  await Promise.all(fns.map((f) => f()));
  runLive(true);
}

for (const [id] of TABS) { panes[id] = h('section', { class: 'pane', id: 'p-' + id }); $('#app').append(panes[id]); }
async function logout() { try { await api('/logout', {}); } catch (e) {} showLogin(); }
function cycleTheme() { const c = document.documentElement.dataset.theme; setTheme(c === 'dark' ? 'light' : c === 'light' ? '' : 'dark'); render(); }
$('#logout').addEventListener('click', logout);
$('#ver').addEventListener('click', verDlg);
$('#theme').addEventListener('click', cycleTheme);
$('#toast').addEventListener('click', () => $('#toast').classList.remove('show'));
document.addEventListener('click', (e) => { if (!e.target.closest('#more')) $('#side').classList.remove('more'); });   // a tap outside closes «بیشتر»
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#side').classList.remove('more'); });
$('#live').replaceChildren(h('span', { class: 'lv' }, h('i', { class: 'dot' }), h('span', {})),
  h('button', { type: 'button', class: 'btn ico', 'data-pause': '1', 'aria-pressed': 'false', title: 'مکث نمایش (پایش سرور ادامه دارد)', 'aria-label': 'مکث نمایش (پایش سرور ادامه دارد)', onclick: togglePause }, icon('pause')),
  h('button', { type: 'button', class: 'btn ico', title: 'خواندن دوباره همین صفحه', 'aria-label': 'خواندن دوباره همین صفحه', onclick: () => { liveLast.clear(); runLive(true, true); } }, icon('refresh')));
// Phone: each table row becomes a card (style.css); every cell gets its column's title as data-label for that.
let labT;
new MutationObserver(() => { if (labT) return; labT = requestAnimationFrame(() => { labT = 0;
  for (const t of document.querySelectorAll('#app table.tbl')) {
    const head = t.querySelector('tr'); if (!head || !head.querySelector('th')) continue;
    const names = [...head.children].map((c) => c.querySelector('input') ? '' : c.textContent.replace(/[▴▾]/g, '').trim());
    for (const r of t.querySelectorAll('tr')) if (r !== head) { let i = 0; for (const c of r.children) { if (c.dataset.label === undefined) c.dataset.label = names[i] || ''; i += c.colSpan; } }
  } }); }).observe($('#app'), { childList: true, subtree: true });
try { const th = localStorage.getItem('v2p_theme'); if (th) document.documentElement.dataset.theme = th; } catch (e) {}
try { localStorage.removeItem('v2p_tab'); } catch (e) {}   // the open tab used to be shared by every browser tab; it is in the address now
S.tab = tabOf(location.hash) || 'dash';
history.replaceState(null, '', '#' + S.tab);
render();
(async () => { const w = await fetch('/whoami', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({})); if (w.ok) { document.body.classList.remove('wait'); refreshAll(); } else showLogin(); })();
