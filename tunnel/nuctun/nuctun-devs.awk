# Live rate per LAN device for the panel map (nuctun.cgi paths?devs=1), one pass over `conntrack -L -f ipv4`.
# Each flow's bytes since the previous snapshot P (lines "T <uptime>" and "<flow key> <up> <down>"); a flow not in P
# started in between and counts whole, one that ended in between simply drops out (a plain sum would go negative).
# Writes the new snapshot to O. Prints "dt <seconds>" (0 = no usable previous snapshot) and "<ip> <up> <down> <flows>".
#   awk -v T=<uptime> -v lan=192.168.1. -v me=192.168.1.2 -v P=prev -v O=new -f nuctun-devs.awk
#
# Payload, not packets: conntrack counts whole IP packets, xray (the exits in the map) only the data inside them. A
# download's ACKs alone made the upload 4x the exit's, so the headers (packets x 52 for TCP, x 28 for UDP) are taken off,
# and ICMP (never reaches xray) is left out. Measured against xray's own counters the two now agree within a few percent.
BEGIN {
	while ((getline l < P) > 0) { split(l, a, " "); if (a[1] == "T") T0 = a[2]; else if (a[5] != "") { U[a[1]] = a[2]; D[a[1]] = a[3]; PU[a[1]] = a[4]; PD[a[1]] = a[5] } }
	close(P); print "T " T > O
}
{
	s = ""; d = ""; sp = ""; dp = ""; ns = 0; nb = 0; np = 0; u = 0; dn = 0; pu = 0; pd = 0
	for (i = 2; i <= NF; i++) {
		e = index($i, "="); if (!e) continue
		k = substr($i, 1, e - 1); v = substr($i, e + 1)
		if (k == "src") { if (++ns == 1) s = v }
		else if (k == "dst") { if (d == "") d = v }
		else if (k == "sport") { if (sp == "") sp = v }
		else if (k == "dport") { if (dp == "") dp = v }
		else if (k == "bytes") { if (++nb == 1) u = v; else dn = v }
		else if (k == "packets") { if (++np == 1) pu = v; else pd = v }
	}
	if (index(s, lan) != 1 || s == me || dp == 53 || $1 == "icmp") next
	# 2107 / 2108 on the router: the direct socks ports, real traffic of the device
	if (!(d == me && (dp == 2107 || dp == 2108)) && d ~ /^(10|127|192\.168|172\.(1[6-9]|2[0-9]|3[01])|22[4-9]|2[3-5][0-9])\./) next
	key = $1 "_" s "_" sp "_" d "_" dp
	print key, u, dn, pu, pd > O
	N[s]++
	if (T0 == "") next
	h = ($1 == "tcp") ? 52 : 28
	if (key in U) { du = u - U[key]; dd = dn - D[key]; qu = pu - PU[key]; qd = pd - PD[key] } else { du = u; dd = dn; qu = pu; qd = pd }
	if (du < 0 || qu < 0) { du = u; qu = pu } if (dd < 0 || qd < 0) { dd = dn; qd = pd }
	du -= qu * h; dd -= qd * h
	DU[s] += (du > 0 ? du : 0); DD[s] += (dd > 0 ? dd : 0)
}
END {
	close(O)
	print "dt", (T0 == "" ? 0 : T - T0)
	for (s in N) print s, DU[s] + 0, DD[s] + 0, N[s]
}
