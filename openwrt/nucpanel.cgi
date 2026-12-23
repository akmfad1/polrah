#!/usr/bin/lua
-- PolRah router API (uhttpd CGI): /cgi-bin/nucpanel?a=<action>
-- Every request needs the header "Authorization: Bearer <nucpanel.main.token>"
-- (uhttpd passes only a fixed set of headers to CGI; Authorization is one of them).
package.path = "/usr/lib/nucpanel/?.lua;" .. package.path
local np = require "nucpanel"
local jsonc = require "luci.jsonc"

local function reply(code, tbl)
	io.write("Status: " .. code .. "\r\n")
	io.write("Content-Type: application/json; charset=utf-8\r\n")
	io.write("Cache-Control: no-store\r\n\r\n")
	io.write(type(tbl) == "string" and tbl or jsonc.stringify(tbl))
end

local function urldecode(s)
	return (s:gsub("+", " "):gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end))
end

local q = {}
for k, v in (os.getenv("QUERY_STRING") or ""):gmatch("([^&=]+)=([^&]*)") do q[k] = urldecode(v) end

local token = np.cfg("token")
local auth = (os.getenv("HTTP_AUTHORIZATION") or ""):match("^Bearer%s+(%S+)$")
if not token or auth ~= token then
	reply("403 Forbidden", { ok = false, error = "bad token" })
	return
end

local a = q.a or "status"
local post = (os.getenv("REQUEST_METHOD") or "") == "POST"
local function need_post()
	if not post then reply("405 Method Not Allowed", { ok = false, error = "POST required" }) return false end
	return true
end
local function bg(cmd) os.execute("( " .. cmd .. " ) >/dev/null 2>&1 </dev/null &") end
local function safe_id(s) return s and s:match("^[%w_]+$") end
-- Passwall2 actions that would (re)start it: refused while nuctun serves the traffic (both would redirect it).
local function pw_blocked()
	if not np.nuctun_active() then return false end
	reply("409 Conflict", { ok = false, error = "nuctun is active: Passwall2 is retired (rollback: sh /etc/nuctun/nuctun-cutover.sh rollback)" })
	return true
end

if a == "status" then
	local s = np.readfile(np.DIR .. "/status.json")
	if not s then reply("503 Service Unavailable", { ok = false, error = "agent not ready" }) return end
	if s == "" then reply("503 Service Unavailable", { ok = false, error = "status file empty (is /tmp full?)" }) return end
	reply("200 OK", s)

elseif a == "latency" then
	reply("200 OK", np.readfile(np.DIR .. "/latency.json") or "[]")

elseif a == "events" then
	reply("200 OK", { ok = true, events = np.events_since(tonumber(q.since or "0") or 0) })

elseif a == "clear_events" then
	if not need_post() then return end
	if not np.clear_events() then reply("500 Internal Server Error", { ok = false, error = "could not clear event log" }) return end
	reply("200 OK", { ok = true })

elseif a == "nodes" then
	local profile = np.active_profile()
	reply("200 OK", { ok = true, profile = profile,
		current = np.profile_destination(profile), auto = "blc_main",
		nodes = np.nodes(false), profiles = np.nodes(true) })

elseif a == "usage" then
	local nl = jsonc.parse(np.exec("nlbw -c json -g ip,mac")) or {}
	local base = np.readjson(np.ETC .. "/usage_base.json") or { hosts = {} }
	local hosts = {}
	-- columns: ip, mac, conns, rx_bytes, rx_pkts, tx_bytes, tx_pkts
	local idx = {}
	for i, c in ipairs(nl.columns or {}) do idx[c] = i end
	for _, row in ipairs(nl.data or {}) do
		local ip, mac = row[idx.ip or 1], row[idx.mac or 2]
		local rx, tx = row[idx.rx_bytes] or 0, row[idx.tx_bytes] or 0
		local b = (base.hosts or {})[ip] or { rx = 0, tx = 0 }
		local trx, ttx = rx - (b.rx or 0), tx - (b.tx or 0)
		if trx < 0 or ttx < 0 then trx, ttx = rx, tx end
		hosts[#hosts + 1] = { ip = ip, mac = mac, rx = rx, tx = tx, today_rx = trx, today_tx = ttx }
	end
	local names = {}
	for _, m in ipairs(np.uci_list("nucpanel", "main", "host")) do
		local ip, n = m:match("^(.-)=(.*)$")
		if ip then names[ip] = n end
	end
	for _, h in ipairs(hosts) do h.name = names[h.ip] or "" end
	reply("200 OK", { ok = true, day = base.day, hosts = hosts })

elseif a == "traffic" then   -- nuctun outbound volume per day (90 days) and per month, kept by the agent
	local t = np.readjson(np.DIR .. "/traffic.json") or np.readjson(np.ETC .. "/traffic.json") or {}
	reply("200 OK", { ok = true, t = t.t, today = os.date("!%Y-%m-%d", os.time() + 12600), days = t.days or {}, months = t.months or {} })

elseif a == "commands" then
	local cmds = {}
	local out = np.exec("uci -q show luci | grep '=command$'")
	local i = 0
	for sec in out:gmatch("luci%.([@%w%[%]_]+)=command") do
		cmds[#cmds + 1] = { id = i, name = np.uci_get("luci", sec, "name") or "", command = np.uci_get("luci", sec, "command") or "" }
		i = i + 1
	end
	reply("200 OK", { ok = true, commands = cmds })

elseif a == "run" then
	if not need_post() then return end
	local id = tonumber(q.id or "")
	local cmd = id and np.uci_get("luci", "@command[" .. id .. "]", "command")
	if not cmd then reply("404 Not Found", { ok = false, error = "no such command" }) return end
	local out = np.exec("timeout 50 sh -c " .. string.format("%q", cmd) .. " 2>&1; echo \"[exit $?]\"")
	np.event("command", np.uci_get("luci", "@command[" .. id .. "]", "name") or cmd)
	reply("200 OK", { ok = true, output = out })

elseif a == "setnode" then
	if not need_post() then return end
	if pw_blocked() then return end
	local node = q.node == "auto" and "blc_main" or safe_id(q.node)
	local profile = np.active_profile()
	if np.uci_get("passwall2", profile, "protocol") ~= "_shunt" then
		reply("409 Conflict", { ok = false, error = "active profile is not a shunt" }) return
	end
	if not node or not np.uci_get("passwall2", node, "protocol") or
		np.uci_get("passwall2", node, "protocol") == "_shunt" then
		reply("404 Not Found", { ok = false, error = "no such destination node" }) return
	end
	os.execute("uci set passwall2." .. profile .. ".default_node=" .. node .. " && uci commit passwall2")
	np.mozilla_nonweb(profile, node)
	np.event("node", "node set to " .. np.node_name(node))
	bg("/etc/init.d/passwall2 restart; sleep 8; touch " .. np.DIR .. "/refresh_exit")
	reply("200 OK", { ok = true, node = node })

elseif a == "tunnel" then
	-- everything the Tunnel tab shows: Passwall2 on/off, profile, default node,
	-- shunt rules with their destination and the Claude kill switch
	local pw, order = np.uci_show("passwall2")
	local profile = np.active_profile()
	local p = pw[profile] or {}
	local default_node = p.protocol == "_shunt" and (p.default_node or "") or ""
	local ks = np.killswitch()
	local rules = np.shunt_rules(profile, pw, order)
	-- where each guarded service goes: its own shunt rule, else the default node
	for _, g in ipairs(ks.groups) do
		g.rule_target, g.rule_target_name = "", ""
		for _, r in ipairs(rules) do
			if g.rule ~= "" and r.id == g.rule then g.rule_target, g.rule_target_name = r.target, r.target_name end
		end
	end
	reply("200 OK", { ok = true,
		pw_enabled = np.uci_get("passwall2", "@global[0]", "enabled") == "1",
		pw_running = np.trim(np.exec("pgrep -f passwall2/bin/xray")) ~= "",
		profile = profile, profile_name = (p.remarks or profile), shunt = (p.protocol == "_shunt"),
		default_node = default_node, default_name = np.node_name(default_node),
		rules = rules, killswitch = ks })

elseif a == "passwall" then
	if not need_post() then return end
	if q.on ~= "0" and q.on ~= "1" then reply("400 Bad Request", { ok = false, error = "on=0|1" }) return end
	if q.on == "1" and pw_blocked() then return end
	os.execute("uci set passwall2.@global[0].enabled=" .. q.on .. " && uci commit passwall2")
	if q.on == "1" then
		np.event("passwall", "enable requested")
		bg("/etc/init.d/passwall2 restart; sleep 8; touch " .. np.DIR .. "/refresh_exit")
	else
		np.event("passwall", "disable requested")
		bg("/etc/init.d/passwall2 stop")
	end
	reply("200 OK", { ok = true })

elseif a == "setrule" then
	if not need_post() then return end
	if pw_blocked() then return end
	local profile = np.active_profile()
	if np.uci_get("passwall2", profile, "protocol") ~= "_shunt" then
		reply("409 Conflict", { ok = false, error = "active profile is not a shunt" }) return
	end
	local rule = safe_id(q.rule)
	if not rule or np.trim(np.exec("uci -q get passwall2." .. rule)) ~= "shunt_rules" then
		reply("404 Not Found", { ok = false, error = "no such shunt rule" }) return
	end
	local node = q.node or ""
	if node ~= "" and not np.SPECIAL_TARGETS[node] then
		local proto = safe_id(node) and np.uci_get("passwall2", node, "protocol")
		if not proto or proto == "_shunt" then
			reply("404 Not Found", { ok = false, error = "no such destination node" }) return
		end
	end
	if node == "_direct" then
		for _, g in ipairs(np.killswitch().groups) do
			if g.enabled and g.rule == rule then
				reply("409 Conflict", { ok = false, error = "kill switch " .. g.name .. " is on: its rule cannot go direct" }) return
			end
		end
	end
	if node == "" then
		os.execute("uci -q delete passwall2." .. profile .. "." .. rule .. "; uci commit passwall2")
	else
		os.execute("uci set passwall2." .. profile .. "." .. rule .. "=" .. node .. " && uci commit passwall2")
	end
	np.event("rule", (np.uci_get("passwall2", rule, "remarks") or rule) .. " -> " ..
		(node == "" and "off" or (np.SPECIAL_TARGETS[node] and node or np.node_name(node))))
	bg("/etc/init.d/passwall2 restart; sleep 8; touch " .. np.DIR .. "/refresh_exit")
	reply("200 OK", { ok = true, rule = rule, node = node })

elseif a == "killswitch" and not post then
	-- groups with their config (domains, ranges, timeout) for the web panel; the POST below switches one on/off
	local ks = np.killswitch()
	for _, g in ipairs(ks.groups) do
		g.domains = np.uci_list("killswitch", g.id, "domain")
		g.cidr4, g.cidr6 = np.uci_list("killswitch", g.id, "cidr4"), np.uci_list("killswitch", g.id, "cidr6")
		g.timeout = np.uci_get("killswitch", g.id, "timeout") or "1d"
	end
	reply("200 OK", { ok = true, installed = ks.installed, groups = ks.groups })

elseif a == "killswitch_save" or a == "killswitch_delete" then
	-- killswitch_save: POST JSON {id, name, domains[], cidr4[], cidr6[], timeout}; creates (off) or replaces a group,
	-- then "killswitch apply" (firewall sets live, dnsmasq nftset lines, nuctun client dnsmasq respawns).
	-- killswitch_delete?group=<id>
	if not need_post() then return end
	local function bad(msg) reply("400 Bad Request", { ok = false, error = msg }) end
	local id, b
	local function sectype(i) return np.trim(np.exec("uci -q get killswitch." .. i)) end
	if a == "killswitch_delete" then
		id = q.group or ""
		if not id:match("^[a-z0-9_]+$") or sectype(id) ~= "group" then bad("no such group") return end
	else
		if tonumber(os.getenv("CONTENT_LENGTH") or "0") > 65536 then bad("body too large") return end
		b = jsonc.parse(io.read("*a") or "")
		if type(b) ~= "table" then bad("JSON object expected") return end
		id = type(b.id) == "string" and b.id or ""
		if not id:match("^[a-z0-9_]+$") or #id > 20 then bad("id: a-z 0-9 _ (up to 20)") return end
		local name = type(b.name) == "string" and b.name or ""
		if not name:match("^[%w _.%-]+$") or #name > 30 then bad("name: letters, digits, space . _ - (up to 30)") return end
		local timeout = type(b.timeout) == "string" and b.timeout or "1d"
		if not timeout:match("^%d+[smhd]$") then bad("timeout: e.g. 1d, 12h") return end
		local pats = { domains = "^[%w%-]+%.[%w%-%.]+$", cidr4 = "^%d+%.%d+%.%d+%.%d+/?%d*$", cidr6 = "^[%x:]+:[%x:]*/?%d*$" }
		local total = 0
		for k, p in pairs(pats) do
			if b[k] ~= nil and type(b[k]) ~= "table" then bad(k .. ": array expected") return end
			b[k] = b[k] or {}
			for _, v in ipairs(b[k]) do
				if type(v) ~= "string" or #v > 100 or not v:match(p) then bad(k .. ": bad entry " .. tostring(v):sub(1, 60)) return end
			end
			total = total + #b[k]
		end
		if #b.domains + #b.cidr4 + #b.cidr6 == 0 then bad("a group needs at least one domain or range") return end
		if total > 200 then bad("at most 200 entries") return end
		local new = sectype(id) ~= "group"
		if new and sectype(id) ~= "" then bad("id in use") return end
		local c = { "uci set killswitch." .. id .. "=group", "uci set killswitch." .. id .. ".name='" .. name .. "'",
			"uci set killswitch." .. id .. ".timeout=" .. timeout }
		if new then c[#c + 1] = "uci set killswitch." .. id .. ".enabled=0" end
		for opt, k in pairs({ domain = "domains", cidr4 = "cidr4", cidr6 = "cidr6" }) do
			c[#c + 1] = "uci -q delete killswitch." .. id .. "." .. opt .. "; true"
			for _, v in ipairs(b[k]) do c[#c + 1] = "uci add_list killswitch." .. id .. "." .. opt .. "=" .. v end
		end
		os.execute(table.concat(c, " && ") .. " && uci commit killswitch")
	end
	if a == "killswitch_delete" then os.execute("uci delete killswitch." .. id .. " && uci commit killswitch") end
	local out = np.exec("/usr/sbin/killswitch apply 2>&1; echo \"[exit $?]\"")
	if a == "killswitch_delete" then   -- no rule uses its sets any more (apply rebuilt the chains); a firewall reload would keep them
		for _, s in ipairs({ "d4", "d6", "s4", "s6" }) do os.execute("nft delete set inet fw4 ks_" .. id .. "_" .. s .. " 2>/dev/null") end
	end
	np.event("killswitch", "kill switch group " .. id .. (a == "killswitch_delete" and " deleted" or " saved"))
	reply("200 OK", { ok = out:match("%[exit 0%]") ~= nil, output = out, group = id })

elseif a == "killswitch" then
	if not need_post() then return end
	if q.on ~= "0" and q.on ~= "1" then reply("400 Bad Request", { ok = false, error = "on=0|1" }) return end
	local ks = np.killswitch()
	if not ks.installed then
		reply("404 Not Found", { ok = false, error = "kill switch not installed (run install-nucpanel.sh)" }) return
	end
	local g = np.ks_group(ks, safe_id(q.group) or "")
	if not g then reply("404 Not Found", { ok = false, error = "no such kill switch group" }) return end
	local out = np.exec("/usr/sbin/killswitch " .. (q.on == "1" and "on " or "off ") .. g.id .. " 2>&1; echo \"[exit $?]\"")
	np.event("killswitch", "kill switch " .. g.name .. (q.on == "1" and " on" or " off"))
	g = np.ks_group(np.killswitch(), g.id)
	if not g or g.active ~= (q.on == "1") then
		reply("500 Internal Server Error", { ok = false, error = np.trim(out) }) return
	end
	reply("200 OK", { ok = true, output = out, group = g })

elseif a == "setprofile" then
	if not need_post() then return end
	if pw_blocked() then return end
	local profile = safe_id(q.profile)
	local protocol = profile and np.uci_get("passwall2", profile, "protocol")
	if not profile or profile == "examplenode" or not protocol then
		reply("404 Not Found", { ok = false, error = "no such profile" }) return
	end
	os.execute("uci set passwall2.@global[0].node=" .. profile .. " && uci commit passwall2")
	np.event("profile", "profile set to " .. np.node_name(profile))
	bg("/etc/init.d/passwall2 restart; sleep 8; touch " .. np.DIR .. "/refresh_exit")
	reply("200 OK", { ok = true, profile = profile })

elseif a == "modem" then
	if not need_post() then return end
	local line
	for _, l in ipairs(np.lines()) do if l.id == q.p then line = l end end
	if not line then reply("400 Bad Request", { ok = false, error = "p=<line id>" }) return end
	local out = np.exec("/usr/sbin/wan-primary " .. line.id)
	np.event("primary", "primary modem: " .. line.label)
	reply("200 OK", { ok = true, output = out })

elseif a == "lines" then   -- the lines, every interface that can be one, and the cards without an interface
	local ifaces, used = {}, { lo = true }
	for _, i in ipairs((jsonc.parse(np.exec("ubus call network.interface dump")) or {}).interface or {}) do
		local dev, gw = i.l3_device or i.device or "", ""
		used[dev] = true; used[i.device or ""] = true
		for _, r in ipairs(i.route or {}) do if r.target == "0.0.0.0" then gw = r.nexthop end end
		local ip = (i["ipv4-address"] or {})[1]
		if i.interface ~= "loopback" and i.proto ~= "dhcpv6" then
			ifaces[#ifaces + 1] = { iface = i.interface, proto = i.proto, device = dev, up = i.up == true,
				addr = ip and (ip.address .. "/" .. ip.mask) or "", gw = gw }
		end
	end
	local free = {}
	for dev in np.exec("ls /sys/class/net"):gmatch("%S+") do   -- real cards only, not in a bridge
		if not used[dev] and np.trim(np.exec("[ -e /sys/class/net/" .. dev .. "/device ] && [ ! -e /sys/class/net/" .. dev .. "/brport ] && echo 1")) == "1" then
			free[#free + 1] = dev
		end
	end
	reply("200 OK", { ok = true, lines = np.lines(), ifaces = ifaces, free = free,
		pending = np.trim(np.exec("/usr/sbin/nucpanel-iface pending")) == "1" })

elseif a == "lines_save" then   -- POST {lines: [{id, iface, modem, host}]} in the order of priority; labels are kept
	if not need_post() then return end
	local b = jsonc.parse(io.read("*a") or "")
	local function bad(msg) reply("400 Bad Request", { ok = false, error = msg }) end
	if type(b) ~= "table" or type(b.lines) ~= "table" or #b.lines == 0 or #b.lines > 4 then bad("lines: 1 to 4") return end
	local label, seen, cmd, primary = {}, {}, {}, np.uci_get("wanfailover", "main", "primary")
	for _, l in ipairs(np.lines()) do label[l.id] = l.label; cmd[#cmd + 1] = "delete wanfailover." .. l.id end
	for _, l in ipairs(b.lines) do
		local id, iface, modem, host = l.id, l.iface, l.modem or "none", l.host or ""
		if type(id) ~= "string" or not id:match("^[a-z][a-z0-9]*$") or #id > 16 or id == "main" or seen[id] then bad("bad line id") return end
		if type(iface) ~= "string" or not iface:match("^[%w_]+$") or seen["/" .. iface] or np.trim(np.exec("uci -q get network." .. iface)) ~= "interface" then
			bad("line " .. id .. ": no interface " .. tostring(iface)) return
		end
		if (modem ~= "none" and modem ~= "zlt" and modem ~= "hilink") or type(host) ~= "string" or not (host == "" or host:match("^%d+%.%d+%.%d+%.%d+$")) then
			bad("line " .. id .. ": bad modem") return
		end
		seen[id], seen["/" .. iface] = true, true
		cmd[#cmd + 1] = "set wanfailover." .. id .. "=line"
		for k, v in pairs({ iface = iface, modem = modem, host = host, label = (label[id] or id):gsub("[^%w _-]", "") }) do
			cmd[#cmd + 1] = "set wanfailover." .. id .. "." .. k .. "='" .. v .. "'"
		end
	end
	if not seen["/" .. (primary or "")] then cmd[#cmd + 1] = "set wanfailover.main.primary=" .. b.lines[1].iface end
	cmd[#cmd + 1] = "commit wanfailover"
	local p = io.popen("uci -q batch", "w")
	p:write(table.concat(cmd, "\n") .. "\n")
	p:close()
	np.event("lines", "lines saved")
	reply("200 OK", { ok = true, lines = np.lines() })

elseif a == "iface_save" or a == "iface_delete" or a == "iface_confirm" then
	-- iface_save?iface=&device=&proto=dhcp|static&addr=&gw= ; undone after 90 s without iface_confirm (nucpanel-iface)
	if not need_post() then return end
	local args = a == "iface_confirm" and "confirm" or a == "iface_delete" and ("delete " .. (q.iface or "")) or
		table.concat({ "set", q.iface or "", q.device or "", q.proto or "", q.addr or "", q.gw or "" }, " ")
	if not args:match("^[%w_%.@/ -]+$") then reply("400 Bad Request", { ok = false, error = "bad value" }) return end
	local out = np.trim(np.exec("/usr/sbin/nucpanel-iface " .. args .. " 2>&1; echo \" rc=$?\""))
	local msg, rc = out:match("^(.-)%s*rc=(%d+)$")
	if rc ~= "0" then reply("400 Bad Request", { ok = false, error = msg or out }) return end
	np.event("lines", a:gsub("_", " ") .. " " .. (q.iface or ""))
	reply("200 OK", { ok = true, confirm = tonumber(msg) or 0 })

elseif a == "ipv6" then   -- GET: state; POST mode=off|router|lan: switch, then the new state
	if post then
		if q.mode ~= "off" and q.mode ~= "router" and q.mode ~= "lan" then reply("400 Bad Request", { ok = false, error = "mode=off|router|lan" }) return end
		local out = np.trim(np.exec("/usr/sbin/ipv6-mode " .. q.mode .. " 2>&1"))
		np.event("ipv6", out)
		if not out:find("-> " .. q.mode, 1, true) then reply("500 Internal Server Error", { ok = false, error = out }) return end
	end
	reply("200 OK", jsonc.parse(np.exec("/usr/sbin/ipv6-mode status")))

elseif a == "restart_passwall" then
	if not need_post() then return end
	if pw_blocked() then return end
	np.event("passwall", "restart requested")
	bg("/etc/init.d/passwall2 restart; sleep 8; touch " .. np.DIR .. "/refresh_exit")
	reply("200 OK", { ok = true })

elseif a == "sub_update" then
	if not need_post() then return end
	if pw_blocked() then return end
	np.event("subscription", "update requested")
	bg("lua /usr/share/passwall2/subscribe.lua start all manual")
	reply("200 OK", { ok = true })

elseif a == "refresh_exit" then
	if not need_post() then return end
	os.execute("touch " .. np.DIR .. "/refresh_exit")
	reply("200 OK", { ok = true })

elseif a == "snapshot" then
	if not need_post() then return end
	local host = np.cfg("proxmox")
	if not host then reply("409 Conflict", { ok = false, error = "no Proxmox host set (uci nucpanel.main.proxmox)" }) return end
	local out = np.exec("dbclient -y -i " .. np.ETC .. "/id_proxmox root@" .. host .. " snapshot 2>&1")
	np.event("snapshot", np.trim(out):sub(1, 120))
	reply("200 OK", { ok = true, output = out })

elseif a == "health" then   -- system health card of the web panel (phase 3): services and resources of OpenWrt
	local function running(s) local r = os.execute("/etc/init.d/" .. s .. " running >/dev/null 2>&1") return r == 0 or r == true end
	local function df(p)
		local tot, used = np.exec("df -k " .. p .. " | tail -1"):match("^%S+%s+(%d+)%s+(%d+)")
		return { total = tonumber(tot) or 0, used = tonumber(used) or 0 }
	end
	local mem = {}
	for k, v in (np.readfile("/proc/meminfo") or ""):gmatch("(%w+):%s+(%d+)") do mem[k] = tonumber(v) end
	local ks, on, act = np.killswitch(), 0, 0
	for _, g in ipairs(ks.groups) do
		if g.enabled then on = on + 1 if g.active then act = act + 1 end end
	end
	reply("200 OK", { ok = true, t = os.time(), version = np.VERSION, proxmox = np.cfg("proxmox") ~= nil, openwrt = (np.trim(np.readfile("/etc/openwrt_version"))),
		services = { nuctun = running("nuctun"), wanfailover = running("wanfailover"), nucpanel = running("nucpanel") },
		agent_t = tonumber((np.exec("date -r " .. np.DIR .. "/status.json +%s 2>/dev/null"):match("%d+"))) or 0,
		failover = (np.trim(np.readfile("/tmp/wanfailover.status"))),
		killswitch = { installed = ks.installed, enabled = on, active = act },
		mem = { total = mem.MemTotal or 0, avail = mem.MemAvailable or 0 }, disk = df("/overlay"), tmp = df("/tmp"),
		load = (np.readfile("/proc/loadavg") or ""):match("^(%S+ %S+ %S+)") or "",
		uptime = tonumber((np.readfile("/proc/uptime") or ""):match("^(%d+)")) or 0 })

elseif a == "v2ray_link" then   -- POST {address, port, token}: where the tunnel server is (sent by its panel, /routerlink)
	if not need_post() then return end
	local b = jsonc.parse(io.read("*a") or "")
	if type(b) ~= "table" or not tostring(b.address):match("^%d+%.%d+%.%d+%.%d+$") or not tostring(b.port):match("^%d+$")
		or not tostring(b.token):match("^[%w_-]+$") then reply("400 Bad Request", { ok = false, error = "address, port and token" }) return end
	for _, c in ipairs({ "set nucpanel.v2ray=v2ray", "set nucpanel.v2ray.address=" .. b.address, "set nucpanel.v2ray.port=" .. b.port,
		"set nucpanel.v2ray.token=" .. b.token, "commit nucpanel" }) do os.execute("uci " .. c) end
	reply("200 OK", { ok = true })

elseif a == "v2ray" then
	local code, d = np.v2ray_call("GET", "status", 12)
	if code ~= 200 or type(d) ~= "table" then reply("502 Bad Gateway", { ok = false, error = "V2ray service: HTTP " .. code }) return end
	reply("200 OK", d)

elseif a == "v2ray_prefer" then
	if not need_post() then return end
	local line = q.line or ""
	if not line:match("^[a-z][a-z0-9]*$") then reply("400 Bad Request", { ok = false, error = "line=<line id>" }) return end
	local code, d = np.v2ray_call("POST", "prefer?line=" .. line, 100)
	if code ~= 200 or type(d) ~= "table" or d.ok ~= true then
		reply("502 Bad Gateway", { ok = false, error = (type(d) == "table" and d.error) or ("V2ray service: HTTP " .. code) }) return
	end
	np.event("v2ray", "preferred line -> " .. line)
	reply("200 OK", { ok = true, prefer = line })

else
	reply("400 Bad Request", { ok = false, error = "unknown action" })
end
