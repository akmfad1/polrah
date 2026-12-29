# Core of nuctun-hist.sh: stdin = conntrack DESTROY events ("[epoch.us]	[DESTROY] tcp ...") and ticks "T <epoch>".
# Events are held until the next tick. A tick first reads the router addresses (D/hist.ifs), the new dnsmasq log lines
# (D/hist.dns: ip -> name) and the new xray access log lines (D/hist.acc: device socket -> outbound and host), so a
# short flow that ended before its log line was read still gets its exit; then it writes the held events; then the
# conntrack sample (D/hist.ct) updates the counters of each LAN flow. nlbwmon zeroes the counters about once a minute:
# a counter below the last sample means zeroed, and the last sample is banked in A (final = bank + event bytes).
# LAN flows only: src in br-lan /24, not the router, not port 53, dst not private; tcp and udp.
# Output D/hist.log, one line per finished flow with any bytes:
#   <end epoch> <seconds seen> <proto> <device> <dst> <dport> <up> <down> <exit> <host|-> <device MAC|->
# device MAC: from the router's ARP table (br-lan) at that tick, so a later IP reuse does not rename old lines
# exit: xray outbound tag (o-de, direct, block, l-<line> ...), xray = no log line, b:<interface> = Iran direct on that modem
#   awk -v lan=192.168.1. -v me=192.168.1.2 -v mods="eth1=wan2" -v D=/tmp/nuctun -v W=<bytes in hist.log> -f nuctun-hist.awk
BEGIN { LOG = D "/hist.log"; CAP = 6000000; W += 0; MOD["br-lan"] = "lan"; mn = split(mods, ma, " "); for (mi = 1; mi <= mn; mi++) { split(ma[mi], mb, "="); MOD[mb[1]] = mb[2] } SNL = D "/sni.log"; SW = -1 }

# fields of a conntrack line into P S SP DS DP U DN (original tuple) and R1 R1P R2 (reply tuple; never RS, awk's record separator); key K; 0 = not ours
function parse(l,   n, a, i, e, k, v, ns, nd, np, nb) {
	n = split(l, a, " "); P = S = SP = DS = DP = R1 = R1P = R2 = ""; U = DN = 0; ns = nd = np = nb = 0
	for (i = 1; i <= n; i++) {
		if (P == "" && (a[i] == "tcp" || a[i] == "udp")) { P = a[i]; continue }
		e = index(a[i], "="); if (!e) continue
		k = substr(a[i], 1, e - 1); v = substr(a[i], e + 1)
		if (k == "src") { if (++ns == 1) S = v; else R1 = v }
		else if (k == "dst") { if (++nd == 1) DS = v; else R2 = v }
		else if (k == "sport") { if (++np == 1) SP = v; else R1P = v }
		else if (k == "dport") { if (DP == "") DP = v }
		else if (k == "bytes") { if (++nb == 1) U = v + 0; else DN = v + 0 }
	}
	if (P == "" || index(S, lan) != 1 || S == me || DP == 53) return 0
	# 2107 / 2108 on the router: its direct socks ports (host and exit come from the access log)
	if (!(DS == me && (DP == 2107 || DP == 2108)) && DS ~ /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2[0-9]|3[01])|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])|22[4-9]|2[3-5][0-9])\./) return 0
	K = P "_" S "_" SP "_" DS "_" DP
	return 1
}
# redirected TCP answers from router port 2101 (2110-2199: devices with a rule of their own), tproxy UDP is not NATed (reply dst = device): through xray
function exitof(   x) {
	if (((R1 in IF) && R1P ~ /^21(0[178]|[1-9][0-9])$/) || R2 == S) { x = XO[P " " S ":" SP]; return x == "" ? "xray" : x }
	return "b:" ((R2 in IF) ? ((IF[R2] in MOD) ? MOD[IF[R2]] : IF[R2]) : "?")
}
function emit(t, u, d,   s, h, ln) {
	if (u + d == 0) return
	s = P " " S ":" SP; h = XH[s]
	if (h == "" || h ~ /^[0-9.]+$/) h = ((S ":" SP) in SNS) ? SNS[S ":" SP] : NM[DS]
	ln = int(t) " " ((K in F) ? int(t) - F[K] : 0) " " P " " S " " DS " " DP " " u " " d " " exitof() " " (h == "" ? "-" : h) " " ((S in MAC) ? MAC[S] : "-")
	print ln >> LOG; W += length(ln) + 1; wrote = 1
	delete XO[s]; delete XH[s]; delete SNS[S ":" SP]
}
function gone(k, t) { delete AU[k]; delete AD[k]; delete LU[k]; delete LD[k]; delete F[k]; delete MS[k]; delete LL[k]; DONE[k] = t }

substr($0, 1, 1) == "[" && index($0, "DESTROY") { Q[++nq] = $0; next }
$1 != "T" { next }
{
	t = $2 + 0; wrote = 0
	f = "/proc/net/arp"   # device IP -> MAC; the last known MAC is kept when an entry expires
	while ((getline l < f) > 0) { split(l, a, " "); if (a[6] == "br-lan" && a[3] != "0x0") MAC[a[1]] = a[4] }
	close(f)
	f = D "/hist.ifs"; ni = 0
	while ((getline l < f) > 0) { split(l, a, " "); if (!ni++) split("", IF); IF[a[1]] = a[2] }
	close(f)
	if (nn > 50000) { split("", NM); nn = 0 }
	f = D "/hist.dns"
	while ((getline l < f) > 0) {   # "... reply host is 1.2.3.4" / "cached host is ..."
		n = split(l, a, " ")
		if (a[n - 1] == "is" && (a[n - 3] == "reply" || a[n - 3] == "cached") && a[n] ~ /^[0-9.]+$/) { NM[a[n]] = a[n - 2]; nn++ }
	}
	close(f)
	if (nx > 20000) { split("", XO); split("", XH); nx = 0 }
	f = D "/hist.acc"
	while ((getline l < f) > 0) {   # "<date> <time> from [tcp:]1.2.3.4:5 accepted tcp:host:443 [in -> o-de]"
		n = split(l, a, " ")
		if (a[3] != "from" || a[5] != "accepted" || n < 9) continue
		s = a[4]; sub(/^(tcp|udp):/, "", s); p = substr(a[6], 1, 3); h = substr(a[6], 5); sub(/:[0-9]+$/, "", h)
		x = a[9]; sub(/\]$/, "", x)
		XO[p " " s] = x; XH[p " " s] = h; nx++
	}
	close(f)
	# xray info log (D/hist.sni): "[id] proxy/dokodemo: received request for <device socket>" then
	# "[id] app/dispatcher: sniffed domain: <TLS SNI or HTTP Host>"; joined to the access log by device socket, so a
	# destination known only by IP gets the name the device asked for: D/sni.log "sni reply <name> is <ip>" (read like dns.log)
	if (ns > 20000) { split("", SK); split("", SNS); ns = 0 }
	f = D "/hist.sni"
	while ((getline l < f) > 0) {
		n = split(l, a, " ")
		if (a[5] == "proxy/dokodemo:" && a[8] == "for") { SK[a[4]] = a[9]; ns++ }
		else if (a[5] == "app/dispatcher:" && a[6] == "sniffed" && (a[4] in SK)) { SNS[SK[a[4]]] = a[8]; delete SK[a[4]]; ns++ }
	}
	close(f)
	if (SW < 0) { SW = 0; while ((getline l < SNL) > 0) SW += length(l) + 1; close(SNL) }
	nw = 0
	for (k in SNS) {
		h = (("tcp " k) in XH) ? XH["tcp " k] : (("udp " k) in XH) ? XH["udp " k] : ""
		if (h !~ /^[0-9.]+$/ || ((h in NM) && NM[h] == SNS[k]) || ((h in SD) && SD[h] == SNS[k])) continue
		SD[h] = SNS[k]; ln = "sni reply " SNS[k] " is " h; print ln >> SNL; SW += length(ln) + 1; nw = 1
	}
	if (nw) { close(SNL); if (SW > 1000000) { system("tail -c 300000 " SNL " > " SNL ".t && mv " SNL ".t " SNL); SW = 300000; split("", SD) } }
	for (i = 1; i <= nq; i++) {
		if (!parse(Q[i])) continue
		u = U; d = DN
		if (K in LU) { if (u < LU[K] || d < LD[K]) { u += LU[K]; d += LD[K] } u += AU[K]; d += AD[K] }
		emit(substr(Q[i], 2, 10) + 0, u, d); gone(K, t)
	}
	split("", Q); nq = 0
	split("", SEEN)
	f = D "/hist.ct"
	while ((getline l < f) > 0) {
		if (!parse(l) || (K in DONE)) continue
		SEEN[K] = 1
		if (K in LU) { if (U < LU[K] || DN < LD[K]) { AU[K] += LU[K]; AD[K] += LD[K] } }
		else { F[K] = t; AU[K] = AD[K] = 0 }
		LU[K] = U; LD[K] = DN; MS[K] = 0; LL[K] = l
	}
	close(f)
	nl = 0; for (k in LU) if (!(k in SEEN) && ++MS[k] >= 2) L2[++nl] = k   # gone for two samples without an event (lost)
	for (i = 1; i <= nl; i++) { k = L2[i]; a1 = AU[k] + LU[k]; a2 = AD[k] + LD[k]; if (parse(LL[k])) emit(t, a1, a2); gone(k, t) }
	nl = 0; for (k in DONE) if (t - DONE[k] > 12) L2[++nl] = k
	for (i = 1; i <= nl; i++) delete DONE[L2[i]]
	if (wrote) { close(LOG); if (W > CAP) { system("mv " LOG " " LOG ".1"); W = 0 } }
}
