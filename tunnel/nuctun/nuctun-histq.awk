# Day summary of the connection history (nuctun.cgi paths?hist=1) over hist.log.1 + hist.log (lines of nuctun-hist.awk).
# Day = Tehran day number int((epoch + 12600) / 86400); src = one device or empty. Prints
#   Y <day> <bytes> <conns>                           every day present (all devices)
#   F <first epoch>                                   oldest line kept
#   H <base domain|ip> <up> <down> <conns> <devices> <exit=bytes,...>
#   V <device> <up> <down> <conns>      X <exit> <up> <down> <conns>      R <line>  (last 300, oldest first)
#   M <device> <MAC>                    last MAC of the device IP that day (lines from before the MAC field have none)
#   awk -v day=20791 -v src= -f nuctun-histq.awk hist.log.1 hist.log
function base(x,   p, n) {   # a.b.example.com -> example.com, x.digikala.co.ir -> digikala.co.ir (as the panel's baseDom)
	if (x ~ /^[0-9.]+$/) return x
	n = split(x, p, ".")
	if (n <= 2) return x
	if (p[n - 1] ~ /^(co|com|ac|gov|org|net|edu|sch|id)$/ && length(p[n]) == 2) return p[n - 2] "." p[n - 1] "." p[n]
	return p[n - 1] "." p[n]
}
NF < 10 { next }
{
	if (first == "") first = $1
	d = int(($1 + 12600) / 86400); YB[d] += $7 + $8; YN[d]++
	if (d != day || (src != "" && $4 != src)) next
	h = base($10 == "-" ? $5 : $10)
	HU[h] += $7; HD[h] += $8; HN[h]++; if (!((h, $4) in HV)) { HV[h, $4] = 1; HC[h]++ }
	HO[h, $9] += $7 + $8; if (!((h, $9) in HX)) { HX[h, $9] = 1; HL[h] = HL[h] (HL[h] == "" ? "" : " ") $9 }
	VU[$4] += $7; VD[$4] += $8; VN[$4]++; if ($11 ~ /:/) MC[$4] = $11
	XU[$9] += $7; XD[$9] += $8; XN[$9]++
	R[nr++ % 300] = $0
}
END {
	for (d in YB) print "Y", d, YB[d], YN[d]
	if (first != "") print "F", first
	for (h in HU) {
		n = split(HL[h], o, " "); s = ""
		for (i = 1; i <= n; i++) s = s (i > 1 ? "," : "") o[i] "=" HO[h, o[i]]
		print "H", h, HU[h], HD[h], HN[h], HC[h], s
	}
	for (v in VU) print "V", v, VU[v], VD[v], VN[v]
	for (v in MC) print "M", v, MC[v]
	for (x in XU) print "X", x, XU[x], XD[x], XN[x]
	for (i = (nr > 300 ? nr - 300 : 0); i < nr; i++) print "R", R[i % 300]
}
