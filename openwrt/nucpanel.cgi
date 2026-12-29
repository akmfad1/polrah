#!/usr/bin/lua
-- PolRah router API (uhttpd CGI): /cgi-bin/nucpanel?a=<action>
-- Every request needs the header "Authorization: Bearer <nucpanel.main.token>"
-- (uhttpd passes only a fixed set of headers to CGI; Authorization is one of them).
package.path = "/usr/lib/nucpanel/?.lua;" .. package.path
local np = require "nucpanel"
local jsonc = require "luci.jsonc"
local ip = require "luci.ip"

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

local token, why = np.auth()
if not token then
	reply("403 Forbidden", { ok = false, error = why })
	return
end

local a = q.a or "status"
local post = (os.getenv("REQUEST_METHOD") or "") == "POST"
local function need_post()
	if not post then reply("405 Method Not Allowed", { ok = false, error = "POST required" }) return false end
	return true
end
local function safe_id(s) return s and s:match("^[%w_]+$") end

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

elseif a == "usage" then
	local base = np.readjson(np.ETC .. "/usage_base.json") or {}
	local hosts = np.usage()
	for _, h in ipairs(hosts) do
		local b = (base.hosts or {})[h.ip .. " " .. h.mac] or (base.hosts or {})[h.ip] or { rx = 0, tx = 0 }   -- IP alone: file of an older agent
		h.today_rx, h.today_tx = h.rx - b.rx, h.tx - b.tx
		if h.today_rx < 0 or h.today_tx < 0 then h.today_rx, h.today_tx = h.rx, h.tx end   -- nlbwmon started a new month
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
	-- then "killswitch apply" (firewall sets live, dnsmasq nftset lines, nuctun client dnsmasq respawns), which commits the
	-- uci changes, or undoes them when nft refuses the rules.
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
				if type(v) ~= "string" or #v > 100 or not v:match(p) or (k ~= "domains" and not ip.new(v)) then bad(k .. ": bad entry " .. tostring(v):sub(1, 60)) return end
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
		os.execute(table.concat(c, " && "))
	end
	if a == "killswitch_delete" then os.execute("uci delete killswitch." .. id) end
	local out = np.exec("/usr/sbin/killswitch apply 2>&1; echo \"[exit $?]\"")
	if not out:match("%[exit 0%]") then bad("refused, nothing changed: " .. np.trim(out):sub(1, 300)) return end
	if a == "killswitch_delete" then   -- no rule uses its sets any more (apply rebuilt the chains); a firewall reload would keep them
		for _, s in ipairs({ "d4", "d6", "s4", "s6" }) do os.execute("nft delete set inet fw4 ks_" .. id .. "_" .. s .. " 2>/dev/null") end
	end
	np.event("killswitch", "kill switch group " .. id .. (a == "killswitch_delete" and " deleted" or " saved"))
	reply("200 OK", { ok = true, output = out, group = id })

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
	g = np.ks_group(np.killswitch(), g.id)
	if not g or g.active ~= (q.on == "1") then
		reply("500 Internal Server Error", { ok = false, error = np.trim(out) }) return
	end
	np.event("killswitch", "kill switch " .. g.name .. (q.on == "1" and " on" or " off"))
	reply("200 OK", { ok = true, output = out, group = g })

elseif a == "modem" then
	if not need_post() then return end
	local line
	for _, l in ipairs(np.lines()) do if l.id == q.p then line = l end end
	if not line then reply("400 Bad Request", { ok = false, error = "p=<line id>" }) return end
	local out = np.exec("/usr/sbin/wan-primary " .. line.id)
	np.event("primary", "primary modem: " .. line.label)
	reply("200 OK", { ok = true, output = out })

elseif a == "failover" then   -- GET: state of the modems and the numbers of wanfailover; POST check=&stable=&stable_max=&loss=&web= sets some of them
	if post then
		local set = {}
		for k, d in pairs(np.FAILOVER_NUM) do
			local v = q[k] and tonumber(q[k])
			if q[k] and not (v and v == math.floor(v) and v >= d[2] and v <= d[3]) then
				reply("400 Bad Request", { ok = false, error = string.format("%s: %d to %d", k, d[2], d[3]) }) return
			end
			if v then set[#set + 1] = "set wanfailover.main." .. k .. "=" .. v end
		end
		if #set == 0 then reply("400 Bad Request", { ok = false, error = "nothing to set" }) return end
		os.execute("uci -q batch <<E\n" .. table.concat(set, "\n") .. "\ncommit wanfailover\nE\n")
	end
	local s, cfg, num = np.failover(), np.failover_cfg(), {}
	for k, d in pairs(np.FAILOVER_NUM) do num[k] = { v = cfg[k], def = d[1], min = d[2], max = d[3] } end
	reply("200 OK", { ok = true, running = s ~= nil, active = s and s.active, primary = s and s.primary, lines = s and s.lines or {}, cfg = num })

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

elseif a == "snapshot" then
	if not need_post() then return end
	local host = np.cfg("proxmox")
	if not host then reply("409 Conflict", { ok = false, error = "no Proxmox host set (uci nucpanel.main.proxmox)" }) return end
	local out = np.exec("dbclient -y -i " .. np.ETC .. "/id_proxmox " .. np.q1("root@" .. host) .. " snapshot 2>&1")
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

elseif a == "v2ray_link" then   -- POST {address, port, token, ca, newtoken?}: where the tunnel server is (sent by its panel: /routerlink, /token)
	if not need_post() then return end
	local b = jsonc.parse(io.read("*a") or "")
	if type(b) ~= "table" or not tostring(b.address):match("^%d+%.%d+%.%d+%.%d+$") or not tostring(b.port):match("^%d+$")
		or not tostring(b.token):match("^[%w_-]+$") or (b.newtoken and not tostring(b.newtoken):match("^[%w_-]+$"))
		or (b.ca and not tostring(b.ca):match("^%-%-%-%-%-BEGIN CERTIFICATE%-%-%-%-%-[%w+/=%s]+%-%-%-%-%-END CERTIFICATE%-%-%-%-%-%s*$"))
		then reply("400 Bad Request", { ok = false, error = "address, port and token" }) return end
	local set = { "nucpanel.v2ray=v2ray", "nucpanel.v2ray.address=" .. b.address, "nucpanel.v2ray.port=" .. b.port, "nucpanel.v2ray.token=" .. b.token }
	if b.newtoken then   -- our own token changes too; the one of this request stays good until token_done
		set[#set + 1] = "nucpanel.main.token=" .. b.newtoken
		set[#set + 1] = "nucpanel.main.token_old=" .. (b.newtoken ~= token and token or "")
	end
	if b.ca and not np.writefile(np.PANEL_CA, b.ca) or not np.uci_set(set) then
		reply("500 Internal Server Error", { ok = false, error = "settings not saved (is the disk full?)" }) return
	end
	reply("200 OK", { ok = true })

elseif a == "token_done" then   -- POST: every client has the new token and comes over HTTPS: the old token and plain HTTP end
	if not need_post() then return end
	if os.getenv("HTTPS") ~= "on" or token ~= np.cfg("token") then reply("409 Conflict", { ok = false, error = "only with the new token over HTTPS" }) return end
	if not np.uci_set({ "nucpanel.main.token_old=", "nucpanel.main.https_only=1" }) then reply("500 Internal Server Error", { ok = false, error = "settings not saved" }) return end
	reply("200 OK", { ok = true })

elseif a == "v2ray" then
	local code, d = np.v2ray_call("GET", "status", 12)
	if code ~= 200 or type(d) ~= "table" then reply("502 Bad Gateway", { ok = false, error = "V2ray service: HTTP " .. code }) return end
	reply("200 OK", d)

else
	reply("400 Bad Request", { ok = false, error = "unknown action" })
end
