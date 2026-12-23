-- Shared helpers for the PolRah router agent and CGI (OpenWrt side).
-- Data lives in /tmp/nucpanel (RAM); the daily usage baseline in /etc/nucpanel.
local jsonc = require "luci.jsonc"

local M = {}
M.DIR = "/tmp/nucpanel"
M.ETC = "/etc/nucpanel"
M.VERSION = "1.5"

function M.exec(cmd)
	local p = io.popen(cmd .. " 2>/dev/null")
	if not p then return "" end
	local out = p:read("*a") or ""
	p:close()
	return out
end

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
	local v = M.trim(M.exec(string.format("uci -q get %s.%s.%s", cfg, sec, opt)))
	if v == "" then return nil end
	return v
end

-- uci list -> Lua array (uci prints list items space separated and quoted with -q show)
function M.uci_list(cfg, sec, opt)
	local res = {}
	local out = M.exec(string.format("uci -q show %s.%s.%s", cfg, sec, opt))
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
	os.execute(string.format("logger -t nucpanel %q", kind .. ": " .. text))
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

-- Is the nuctun tunnel service serving traffic (its nft redirect table exists or its xray runs)?
-- While it is, Passwall2 must not be started: both would redirect the same traffic.
function M.nuctun_active()
	local r = os.execute("nft list table inet nuctun >/dev/null 2>&1 || " ..
		"{ test -s /tmp/nuctun/xray.pid && kill -0 $(cat /tmp/nuctun/xray.pid); } >/dev/null 2>&1")
	return r == 0 or r == true
end

-- Passwall2 nodes, without credentials. Shunt profiles are separate from
-- their fallback destination nodes and are only included when requested.
function M.nodes(include_shunt)
	local res = {}
	local out = M.exec("uci -q show passwall2 | grep '=nodes$'")
	for sec in out:gmatch("passwall2%.([%w_]+)=nodes") do
		local proto = M.uci_get("passwall2", sec, "protocol") or ""
		local shunt = proto == "_shunt"
		if sec ~= "examplenode" and proto ~= "" and (include_shunt or not shunt) then
			res[#res + 1] = {
				id = sec,
				name = M.uci_get("passwall2", sec, "remarks") or sec,
				protocol = proto,
				address = M.uci_get("passwall2", sec, "address") or "",
				port = M.uci_get("passwall2", sec, "port") or "",
				group = M.uci_get("passwall2", sec, "group") or "",
				balancer = (proto == "_balancing"),
				shunt = shunt,
			}
		end
	end
	return res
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

-- Shunt rule destinations: "" = rule off, "_default" = the profile's default
-- node, "_direct", "_blackhole", or a node id.
M.SPECIAL_TARGETS = { _default = true, _direct = true, _blackhole = true }

-- Rules of a shunt profile in uci order (= priority), limited to the profile's
-- shunt_group when it has one.
function M.shunt_rules(profile, pw, order)
	if not pw then pw, order = M.uci_show("passwall2") end
	local res = {}
	local p = pw[profile or ""]
	if not p or p.protocol ~= "_shunt" then return res end
	for _, sec in ipairs(order) do
		local r = pw[sec]
		if r and r[".type"] == "shunt_rules" and
			((p.shunt_group or "") == "" or (r.group or "") == p.shunt_group) then
			local target = p[sec] or ""
			local tname = target
			if pw[target] then tname = pw[target].remarks or target end
			res[#res + 1] = { id = sec, name = r.remarks or sec, target = target, target_name = tname }
		end
	end
	return res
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

-- Local VPN cores with a socks port, one per uplink: managed in their own program; here only their Passwall2 nodes for setnode.
-- /etc/config/nucpanel: config mozilla '<id>' with address, user or token, node (Passwall2 node) and route (balancer of
-- this line with the other line as fallback).
function M.mozilla_list()
	local cfg, order = M.uci_show("nucpanel")
	local res = {}
	for _, sec in ipairs(order) do
		local m = cfg[sec]
		if m[".type"] == "mozilla" and m.address and (m.user or m.token) then
			res[#res + 1] = { node = m.node or "", route = m.route or "" }
		end
	end
	return res
end

-- Is this Passwall2 node one of the Mozilla destinations (both-lines balancer, a line's
-- balancer or a line's own node)?
function M.mozilla_node(node)
	if not node or node == "" then return false end
	if node == M.cfg("mozilla_balancer", "blc_mozilla") then return true end
	for _, m in ipairs(M.mozilla_list()) do
		if node == m.node or node == m.route then return true end
	end
	return false
end

-- Mozilla carries TCP 80/443/8080/8443 only: while a Mozilla destination is the default node,
-- the shunt rule mozilla_nonweb_rule (other ports) goes to mozilla_nonweb_target; otherwise it is off.
-- Changes uci only (the caller restarts Passwall2).
function M.mozilla_nonweb(profile, node)
	local rule = M.cfg("mozilla_nonweb_rule", "")
	if rule == "" or M.trim(M.exec("uci -q get passwall2." .. rule)) ~= "shunt_rules" then return end
	if M.mozilla_node(node) then
		os.execute("uci set passwall2." .. profile .. "." .. rule .. "=" .. M.cfg("mozilla_nonweb_target", "blc_main") ..
			" && uci commit passwall2")
	else
		os.execute("uci -q delete passwall2." .. profile .. "." .. rule .. "; uci commit passwall2")
	end
end

-- V2ray service (the tunnel server, xray): its small status/control API (v2ray-api).
-- /etc/config/nucpanel: config v2ray 'v2ray' with address, port, token. Returns HTTP status (0 = unreachable) and parsed JSON.
function M.v2ray_call(method, path, timeout)
	local cfg = M.uci_show("nucpanel")
	local v = cfg.v2ray
	if not v or not v.address or not v.token then return 0, nil end
	local out = M.exec(string.format("curl -s -m %d --connect-timeout 2 -X %s -H 'Authorization: Bearer %s' -w '\\n%%{http_code}' 'http://%s:%s/%s'",
		timeout or 8, method, v.token, v.address, v.port or "8780", path))
	local data, code = out:match("^(.*)\n(%d+)$")
	return tonumber(code or "") or 0, (data and data ~= "") and jsonc.parse(data) or nil
end

return M
