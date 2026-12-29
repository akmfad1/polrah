-- Shared helpers for the PolRah router agent and CGI (OpenWrt side).
-- Data lives in /tmp/nucpanel (RAM); the daily usage baseline in /etc/nucpanel.
local jsonc = require "luci.jsonc"

local M = {}
M.DIR = "/tmp/nucpanel"
M.ETC = "/etc/nucpanel"
M.VERSION = "1.6"

function M.exec(cmd)
	local p = io.popen(cmd .. " 2>/dev/null")
	if not p then return "" end
	local out = p:read("*a") or ""
	p:close()
	return out
end

-- One shell word: outside or free text goes into a command only through this (%q leaves $( ) and backticks alive).
function M.q1(s) return "'" .. tostring(s):gsub("'", "'\\''") .. "'" end

function M.trim(s) return (s or ""):gsub("^%s+", ""):gsub("%s+$", "") end

function M.readfile(path)
	local f = io.open(path, "r")
	if not f then return nil end
	local s = f:read("*a")
	f:close()
	return s
end

function M.writefile(path, data)
	local tmp = path .. ".tmp"
	local f = io.open(tmp, "w")
	if not f then return false end
	-- On a full /tmp the write fails; never replace a good file with an empty one.
	local ok = f:write(data)
	ok = f:close() and ok
	if not ok then os.remove(tmp) return false end
	return os.rename(tmp, path)
end

function M.readjson(path)
	local s = M.readfile(path)
	if not s or s == "" then return nil end
	return jsonc.parse(s)
end

function M.writejson(path, tbl) return M.writefile(path, jsonc.stringify(tbl)) end

function M.uci_get(cfg, sec, opt)
	local v = M.trim(M.exec("uci -q get " .. M.q1(cfg .. "." .. sec .. "." .. opt)))
	if v == "" then return nil end
	return v
end

-- { "nucpanel.main.x=value", ... } into /etc/config/nucpanel, empty value = delete the option. All or nothing: on a full disk
-- "uci commit" leaves an EMPTY file and reports success, so a copy is kept and moved back when the result is not what was set.
function M.uci_set(set)
	local cmd = {}
	for _, s in ipairs(set) do cmd[#cmd + 1] = "uci -q set " .. M.q1(s) end
	local r = os.execute("cd /etc/config && K=.nucpanel.keep && { cp -p nucpanel $K && cmp -s nucpanel $K || { rm -f $K; exit 1; }; } && { " ..
		table.concat(cmd, " && ") .. ' && W=$(uci show nucpanel) && uci commit nucpanel && [ "$(uci show nucpanel)" = "$W" ] && rm $K' ..
		" || { uci -q revert nucpanel; mv $K nucpanel; exit 1; }; } >/dev/null 2>&1")
	return r == 0 or r == true
end

-- uci list -> Lua array (uci prints list items space separated and quoted with -q show)
function M.uci_list(cfg, sec, opt)
	local res = {}
	local out = M.exec("uci -q show " .. M.q1(cfg .. "." .. sec .. "." .. opt))
	for item in out:gmatch("'([^']*)'") do res[#res + 1] = item end
	return res
end

function M.cfg(opt, default) return M.uci_get("nucpanel", "main", opt) or default end

-- Events: JSON lines with an increasing id, newest last; trimmed to the last 300.
function M.event(kind, text)
	os.execute("mkdir -p " .. M.DIR)
	local idf = M.DIR .. "/event.id"
	local id = tonumber(M.readfile(idf) or "0") or 0
	id = id + 1
	M.writefile(idf, tostring(id))
	local f = io.open(M.DIR .. "/events.jsonl", "a")
	if f then
		f:write(jsonc.stringify({ id = id, t = os.time(), kind = kind, text = text }) .. "\n")
		f:close()
	end
	if id % 50 == 0 then
		os.execute("tail -n 300 " .. M.DIR .. "/events.jsonl > " .. M.DIR .. "/events.tmp && mv " ..
			M.DIR .. "/events.tmp " .. M.DIR .. "/events.jsonl")
	end
	os.execute("logger -t nucpanel -- " .. M.q1(kind .. ": " .. text))
end

function M.events_since(since)
	local res = {}
	local s = M.readfile(M.DIR .. "/events.jsonl") or ""
	for line in s:gmatch("[^\n]+") do
		local e = jsonc.parse(line)
		if e and (e.id or 0) > since then res[#res + 1] = e end
	end
	return res
end

function M.clear_events()
	return M.writefile(M.DIR .. "/events.jsonl", "")
end

function M.active_profile()
	return M.uci_get("passwall2", "@global[0]", "node") or ""
end

function M.profile_destination(profile)
	if not profile or profile == "" then return "" end
	if M.uci_get("passwall2", profile, "protocol") == "_shunt" then
		return M.uci_get("passwall2", profile, "default_node") or ""
	end
	return ""
end

function M.node_name(id)
	if not id or id == "" then return "" end
	return M.uci_get("passwall2", id, "remarks") or id
end

-- One "uci show" parsed into sections: res[sec] = { [".type"] = type, opt = value }.
-- Only single-line values (multi-line lists such as domain_list are skipped).
function M.uci_show(cfg)
	local res, order = {}, {}
	for line in M.exec("uci -q show " .. cfg):gmatch("[^\n]+") do
		local sec, typ = line:match("^" .. cfg .. "%.([%w_]+)=([%w_]+)$")
		if sec then
			res[sec] = res[sec] or {}
			res[sec][".type"] = typ
			order[#order + 1] = sec
		else
			local s2, opt, val = line:match("^" .. cfg .. "%.([%w_]+)%.([%w_]+)='(.*)'$")
			if s2 and res[s2] then res[s2][opt] = (val:gsub("'\\''", "'")) end
		end
	end
	return res, order
end

-- Lines (modems) in the order of their priority: "config line '<id>'" of /etc/config/wanfailover with iface (netifd interface),
-- label (name in the events), modem (none|zlt|hilink: how the signal is read) and host (address of the modem).
function M.lines()
	local cfg, order = M.uci_show("wanfailover")
	local res = {}
	for _, id in ipairs(order) do
		local l = cfg[id]
		if l[".type"] == "line" and l.iface then
			res[#res + 1] = { id = id, iface = l.iface, label = l.label or id, modem = l.modem or "none", host = l.host or "" }
		end
	end
	return res
end

-- Failover (/usr/sbin/wanfailover). Its last word: { active, primary = line ids, lines = { { id, iface, state, wait, hold } }, cfg };
-- nil = stopped, unreadable, or older than a minute (the daemon writes it every few seconds).
M.FAILOVER = "/tmp/wanfailover.json"
function M.failover()
	local j = M.readjson(M.FAILOVER)
	local up = tonumber((M.readfile("/proc/uptime") or ""):match("^[%d.]+"))
	if type(j) ~= "table" or type(j.lines) ~= "table" or not up or not j.up or j.up > up + 1 or up - j.up > 60 then return nil end
	return j
end

-- its numbers: { default, lowest, highest }. check = seconds between two pings of the active modem; stable, stable_max = calm seconds before
-- going back and the most it grows to after failed returns; loss = % of lost pings allowed meanwhile; web = seconds between two web checks, 0 = none
M.FAILOVER_NUM = { check = { 2, 1, 10 }, stable = { 300, 30, 3600 }, stable_max = { 3600, 30, 43200 }, loss = { 10, 0, 50 }, web = { 60, 0, 3600 } }
local FO_LIST = {
	ext_ip = "", track_ip = "",
	web_ext = "http://www.gstatic.com/generate_204 http://cp.cloudflare.com/generate_204",
	web_ir = "https://www.shaparak.ir/ https://www.aparat.com/robots.txt",
}
-- those numbers and lists, order = interfaces (the primary first, then the lines in their order), id = line id by interface
function M.failover_cfg()
	local cfg, secs = M.uci_show("wanfailover")
	local m, r = cfg.main or {}, { order = {}, id = {} }
	for k, d in pairs(M.FAILOVER_NUM) do r[k] = math.max(d[2], math.min(d[3], math.floor(tonumber(m[k]) or d[1]))) end
	for k, d in pairs(FO_LIST) do
		r[k] = {}
		for v in (m[k] or d):gsub("'", " "):gmatch("%S+") do table.insert(r[k], v) end   -- uci shows a list as 'a' 'b'
	end
	local function add(i, id)
		if i and i ~= "" and not r.id[i] then r.order[#r.order + 1] = i; r.id[i] = id end
	end
	local ids = {}
	for _, s in ipairs(secs) do if cfg[s][".type"] == "line" and cfg[s].iface then ids[cfg[s].iface] = s end end
	add(m.primary, ids[m.primary or ""] or m.primary)
	for _, s in ipairs(secs) do if cfg[s][".type"] == "line" then add(cfg[s].iface, s) end end
	if not next(ids) then for i in (m.backup or ""):gsub("'", " "):gmatch("%S+") do add(i, i) end end   -- written before there were lines
	return r
end

-- Kill switch state from /usr/sbin/killswitch (absent = not installed):
-- { installed, groups = { { id, name, enabled, active, blocked, ips4, ips6, overlap, rule } } }
function M.killswitch()
	local ks = { installed = false, groups = {} }
	local f = io.open("/usr/sbin/killswitch", "r")
	if not f then return ks end
	f:close()
	for line in M.exec("/usr/sbin/killswitch status"):gmatch("[^\n]+") do
		if line:match("^installed=") then
			ks.installed = line == "installed=1"
		elseif line:match("^group=") then
			local function num(k) return tonumber(line:match(" " .. k .. "=(%d+)") or "") or 0 end
			ks.groups[#ks.groups + 1] = {
				id = line:match("^group=(%S+)"),
				name = line:match(" name=(.*)$") or "",
				enabled = line:match(" enabled=1") ~= nil,
				active = line:match(" active=1") ~= nil,
				blocked = num("blocked"), ips4 = num("ips4"), ips6 = num("ips6"), overlap = num("overlap"),
				rule = line:match(" rule=(%S*)") or "",
			}
		end
	end
	return ks
end

function M.ks_group(ks, id)
	for _, g in ipairs(ks.groups or {}) do
		if g.id == id then return g end
	end
	return nil
end

-- Volume of every LAN device since the start of nlbwmon's month: { { ip, mac, rx, tx } }
function M.usage()
	local nl, idx, res = jsonc.parse(M.exec("nlbw -c json -g ip,mac")) or {}, {}, {}
	for i, c in ipairs(nl.columns or {}) do idx[c] = i end
	for _, row in ipairs(nl.data or {}) do
		res[#res + 1] = { ip = row[idx.ip], mac = row[idx.mac], rx = row[idx.rx_bytes] or 0, tx = row[idx.tx_bytes] or 0 }
	end
	return res
end

-- CA of the tunnel server's panel, sent by it (v2ray_link): from then on it is called over HTTPS and must prove itself.
M.PANEL_CA = M.ETC .. "/panel-ca.crt"

-- The token of the request is the one of uci, or the old one while a change is not finished (token_done);
-- with https_only nothing is accepted over plain HTTP. Returns the token, or nil and the reason.
function M.auth()
	local got = (os.getenv("HTTP_AUTHORIZATION") or ""):match("^Bearer%s+(%S+)$")
	if M.cfg("https_only") == "1" and os.getenv("HTTPS") ~= "on" then return nil, "HTTPS only" end
	if got and (got == M.cfg("token") or got == M.cfg("token_old")) then return got end
	return nil, "bad token"
end

-- V2ray service (the tunnel server, xray): its small status/control API (v2ray-api).
-- /etc/config/nucpanel: config v2ray 'v2ray' with address, port, token. Returns HTTP status (0 = unreachable) and parsed JSON.
function M.v2ray_call(method, path, timeout)
	local cfg = M.uci_show("nucpanel")
	local v = cfg.v2ray
	if not v or not v.address or not v.token then return 0, nil end
	local tls = M.readfile(M.PANEL_CA) ~= nil
	local out = M.exec(string.format("curl -s -m %d --connect-timeout 2 %s -X %s -H %s -w '\\n%%{http_code}' %s",
		timeout or 8, tls and "--cacert " .. M.PANEL_CA or "", method, M.q1("Authorization: Bearer " .. v.token),
		M.q1((tls and "https://" or "http://") .. v.address .. ":" .. (v.port or "8780") .. "/" .. path)))
	local data, code = out:match("^(.*)\n(%d+)$")
	return tonumber(code or "") or 0, (data and data ~= "") and jsonc.parse(data) or nil
end

return M
