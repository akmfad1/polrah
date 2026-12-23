#!/usr/bin/perl
# Convert share links (stdin: base64 subscription body or plain links, one per line, or a JSON array of full xray
# configs) into Xray outbounds
# (JSON array on stdout), in the same shape Passwall2 26.11 generates for xray-core 26.11.
# Supports vless, vmess (v2rayN JSON) and trojan (transports raw/ws/httpupgrade/grpc/xhttp incl. extra, tls/reality),
# ss (SIP002), hysteria2, wireguard (v2rayN wireguard:// or wg://), socks, amneziawg (vpn:// via mihomo bridge).
# Panel-only query keys (the node form; v2rayN ignores them): x-frag=packets,length,delay (TLS ClientHello
# fragment, xray finalmask) and x-mux=<concurrency> (Mux), for vless/vmess/trojan/ss.
# Arg 1: tag prefix (e.g. "VIP|"). Pseudo-nodes (Remaining/Expiration) are skipped.
# Run with LC_ALL=C. Unknown links are reported on stderr and skipped.
use strict; use warnings; use JSON::PP; use MIME::Base64;
my $prefix = shift // '';
my $infofile = shift;   # optional: the Remaining/Expiration pseudo-nodes are written here as JSON
my $linkfile = shift;   # optional: {tag: share link} of every node (panel: copy link)
my (%info, %links);
sub line_n {   # n of a line id in net.json (netcfg.py), undef = any line
  my $id = shift // ''; return undef unless length $id;
  open my $f, '<', ($ENV{V2_ETC} // '/etc/mihomo') . '/net.json' or return undef;
  local $/; my $c = eval { decode_json(<$f>) } or return undef;
  my ($l) = grep { $_->{id} eq $id } @{$c->{lines}}; return $l ? $l->{n} : undef;
}
sub pd { my $s = shift // ''; $s =~ s/%([0-9a-fA-F]{2})/chr hex $1/ge; utf8::decode($s); return $s; }   # userinfo: + stays +
sub ud { my $s = shift // ''; $s =~ s/\+/ /g; return pd($s); }
sub b64 { my $s = shift // ''; $s =~ tr/-_/+\//; $s .= '=' x ((4 - length($s) % 4) % 4); return decode_base64($s); }
sub qs { my %p; for (split /&/, shift // '') { my ($k, $v) = split /=/, $_, 2; $p{$k} = ud($v) } return %p; }
sub hostport { my $hp = shift; return $hp =~ /^\[([^\]]+)\]:(\d+)$/ ? ($1, $2 + 0) : $hp =~ /^([^:]+):(\d+)$/ ? ($1, $2 + 0) : (); }

sub tls_settings {
  my %p = @_; my %t = (fingerprint => $p{fp} || 'chrome');
  $t{serverName} = $p{sni} if $p{sni};
  $t{alpn} = [split /,/, $p{alpn}] if $p{alpn};
  $t{pinnedPeerCertSha256} = $p{pcs} if $p{pcs};
  # xray 26 rejects allowInsecure; kept only as a mark: v2ray-update pins the server's certificate instead
  $t{allowInsecure} = JSON::PP::true if !$p{pcs} && grep { ($p{$_} // '') =~ /^(1|true)$/ } qw(allowInsecure insecure);
  return \%t;
}

sub stream {   # common transport part for vless/vmess; %p uses share-link keys
  my %p = @_;
  my $net = lc($p{type} // 'raw'); $net = 'raw' if $net eq 'tcp';
  my %s = (method => $net);
  my $sec = $p{security} // 'none';
  if ($sec eq 'tls') { $s{security} = 'tls'; $s{tlsSettings} = tls_settings(%p); }
  elsif ($sec eq 'reality') {
    $s{security} = 'reality';
    $s{realitySettings} = { serverName => $p{sni} // '', fingerprint => $p{fp} || 'chrome', publicKey => $p{pbk} // '',
                            shortId => $p{sid} // '', spiderX => $p{spx} || '/' };
  }
  if ($net eq 'ws') { $s{wsSettings} = { path => $p{path} // '/', ($p{host} ? (host => $p{host}) : ()) }; }
  elsif ($net eq 'xhttp') {
    my %x = (path => $p{path} // '/', mode => $p{mode} || 'auto');
    $x{host} = $p{host} if $p{host};
    if ($p{extra}) { my $e = eval { JSON::PP->new->decode($p{extra}) }; $x{extra} = $e if ref $e; }
    $s{xhttpSettings} = \%x;
  }
  elsif ($net eq 'grpc') {
    $s{grpcSettings} = { serviceName => $p{serviceName} // '', ($p{authority} ? (authority => $p{authority}) : ()),
                         (($p{mode} // '') eq 'multi' ? (multiMode => JSON::PP::true) : ()) };
  }
  elsif ($net eq 'httpupgrade') { $s{httpupgradeSettings} = { path => $p{path} // '/', ($p{host} ? (host => $p{host}) : ()) }; }
  elsif ($net ne 'raw') { return undef; }
  return \%s;
}

my @out; my %seen;
my $in = do { local $/; <STDIN> };
if ($in =~ /^\s*\[/) {   # a JSON array of full xray configs (Happ, Marzban v2ray-json): one node per config
  my $cfgs = eval { decode_json($in) };
  die "bad JSON subscription\n" unless ref $cfgs eq 'ARRAY';
  my $js = JSON::PP->new->canonical;
  my @c;
  for my $c (grep { ref $_ eq 'HASH' } @$cfgs) {
    my @obs = @{$c->{outbounds} // []};
    my ($o) = grep { ($_->{tag} // '') eq 'proxy' } @obs;
    ($o) = grep { ($_->{protocol} // '') !~ /^(freedom|blackhole|dns|loopback)$/ } @obs unless $o;
    next unless $o && $o->{settings};
    my $s = $o->{settings};   # flat settings like the links above (everything else reads settings.address/port)
    if ($s->{vnext}) { my $v = $s->{vnext}[0]; my $u = $v->{users}[0] // {}; $s = { %$u, address => $v->{address}, port => $v->{port} }; }
    elsif ($s->{servers} && $o->{protocol} ne 'socks') { $s = { %{$s->{servers}[0]} }; }
    delete @$o{qw(tag sendThrough)};
    $o->{settings} = $s;
    push @c, [$c->{remarks} // 'node', $o, $js->encode($o)];
  }
  # info entries (quota, "update if it does not connect") repeat a real server's outbound before it: keep the last copy
  my %last; $last{$_->[2]} = $_ for @c;
  for my $e (grep { $last{$_->[2]} == $_ } @c) {
    my $tag = $prefix . $e->[0];
    if ($seen{$tag}++) { $tag .= '~' . $seen{$tag}; }
    $e->[1]{tag} = $tag;
    push @out, $e->[1];
  }
  $in = '';
}
$in = b64($in) unless $in eq '' || $in =~ m{://};
for my $l (split /\r?\n/, $in) {
  $l =~ s/^\s+|\s+$//g; next unless $l =~ m{^([a-z0-9]+)://(.*)$};
  my ($scheme, $rest) = ($1, $2);
  my ($o, $name, %p);
  if ($scheme eq 'vless' && $rest =~ m{^([^@]+)@([^/?#]+)[^?#]*(?:\?([^#]*))?(?:#(.*))?$}) {
    my ($id, $hp) = ($1, $2); %p = qs($3); $name = ud($4);
    my ($a, $port) = hostport($hp) or next;
    my $s = stream(%p) or do { warn "skip (transport $p{type}): $name\n"; next };
    $o = { protocol => 'vless', settings => { address => $a, port => $port, id => $id, encryption => $p{encryption} || 'none',
           level => 0, ($p{flow} ? (flow => $p{flow}) : ()) }, streamSettings => $s };
  } elsif ($scheme eq 'vmess') {
    my $j = eval { decode_json(b64($rest)) } or do { warn "skip vmess (not v2rayN JSON)\n"; next };
    $name = $j->{ps} // '';
    # v2rayN keeps the gRPC serviceName in path, its authority in host and the gRPC/xhttp mode in type
    %p = (type => $j->{net} || 'raw', security => ($j->{tls} // '') eq 'tls' ? 'tls' : 'none', sni => $j->{sni},
          host => $j->{host}, path => $j->{path}, fp => $j->{fp}, alpn => $j->{alpn}, serviceName => $j->{path},
          authority => $j->{host}, mode => ($j->{type} // 'none') ne 'none' ? $j->{type} : undef,
          'x-frag' => $j->{'x-frag'}, 'x-mux' => $j->{'x-mux'});
    $p{type} = 'raw' if $p{type} eq 'tcp';
    my $s = stream(%p) or do { warn "skip vmess (transport $p{type}): $name\n"; next };
    $o = { protocol => 'vmess', settings => { address => $j->{add}, port => $j->{port} + 0, id => $j->{id}, level => 0,
           security => $j->{scy} || 'auto' }, streamSettings => $s };
  } elsif ($scheme eq 'ss' && $rest =~ m{^([^@#]+)@([^/?#]+)[^?#]*(?:\?([^#]*))?(?:#(.*))?$}) {
    my ($ui, $hp) = ($1, $2); %p = qs($3); $name = ud($4);
    my $mp = $ui =~ /:/ ? ud($ui) : b64(ud($ui));
    my ($method, $pw) = split /:/, $mp, 2;
    my ($a, $port) = hostport($hp) or next;
    $o = { protocol => 'shadowsocks', settings => { address => $a, port => $port, method => $method, password => $pw, level => 0 },
           streamSettings => { method => 'raw' } };
  } elsif ($scheme =~ /^(hysteria2|hy2)$/ && $rest =~ m{^([^@]+)@([^/?#]+)[^?#]*(?:\?([^#]*))?(?:#(.*))?$}) {
    my ($auth, $hp, %p) = (ud($1), $2, qs($3)); $name = ud($4);
    my ($a, $port) = hostport($hp) or next;
    my %t = (serverName => $p{sni} || $a);
    $t{pinnedPeerCertSha256} = $p{pinSHA256} if $p{pinSHA256};
    $t{alpn} = [split /,/, $p{alpn}] if $p{alpn};
    my %s = (method => 'hysteria', security => 'tls', tlsSettings => \%t, hysteriaSettings => { version => 2, auth => $auth });
    $s{finalmask} = { udp => [ { type => 'salamander', settings => { password => $p{'obfs-password'} // '' } } ] }
      if ($p{obfs} // '') eq 'salamander';
    $o = { protocol => 'hysteria', settings => { address => $a, port => $port, version => 2, level => 0 }, streamSettings => \%s };
  } elsif ($scheme eq 'trojan' && $rest =~ m{^([^@]+)@([^/?#]+)[^?#]*(?:\?([^#]*))?(?:#(.*))?$}) {
    my ($pw, $hp) = (pd($1), $2); %p = qs($3); $name = ud($4);
    my ($a, $port) = hostport($hp) or next;
    $p{security} ||= 'tls';   # trojan without a security key is TLS
    my $s = stream(%p) or do { warn "skip trojan (transport $p{type}): $name\n"; next };
    $o = { protocol => 'trojan', settings => { address => $a, port => $port, password => $pw, level => 0 }, streamSettings => $s };
  } elsif ($scheme =~ /^(wireguard|wg)$/ && $rest =~ m{^([^@]+)@([^/?#]+)[^?#]*(?:\?([^#]*))?(?:#(.*))?$}) {
    # v2rayN: wireguard://<private key>@host:port?publickey=&presharedkey=&address=a,b&reserved=1,2,3&mtu=#name
    my ($key, $hp) = (pd($1), $2); %p = qs($3); $name = ud($4);
    hostport($hp) or next;
    tr/ /+/ for grep defined, @p{qw(publickey presharedkey)};   # base64 keys sent without %2B
    $o = { protocol => 'wireguard', settings => { secretKey => $key, noKernelTun => JSON::PP::true,   # userspace: no TUN in the CT
           address => [split /,/, $p{address} || '172.16.0.2/32'],
           peers => [{ endpoint => $hp, publicKey => $p{publickey} // '', allowedIPs => ['0.0.0.0/0', '::/0'],
                       ($p{presharedkey} ? (preSharedKey => $p{presharedkey}) : ()) }],
           ($p{mtu} ? (mtu => $p{mtu} + 0) : ()), ($p{reserved} ? (reserved => [map { $_ + 0 } split /,/, $p{reserved}]) : ()) } };
  } elsif ($scheme eq 'socks' && $rest =~ m{^(?:([^@#]*)@)?([^/?#]+)[^#]*(?:#(.*))?$}) {
    # socks://base64(user:pass)@host:port#name (v2rayN) or socks://user:pass@host:port#name (any SOCKS5 proxy)
    my ($ui, $hp) = ($1 // '', $2); $name = ud($3);
    my $dec = b64(pd($ui)); utf8::decode($dec);   # pd, not ud: the + of base64 is no space
    my ($user, $pw) = $ui =~ /^([^:]*):(.*)$/ ? (pd($1), pd($2)) : split(/:/, $dec, 2);
    my ($a, $port) = hostport($hp) or next;
    $o = { protocol => 'socks', settings => { address => $a, port => $port, level => 0,
           (length($user // '') ? (user => $user, pass => $pw // '') : ()) }, streamSettings => { method => 'raw' } };
  } elsif ($scheme eq 'vpn' && $rest =~ m{^([A-Za-z0-9_+=/\-]+)(?:\?([^#]*))?(?:#(.*))?$}) {
    # AmneziaWG (3x-ui / AmneziaVPN): vpn://<base64url(.conf)>[?line=<line id>][#name], bridged via local mihomo socks
    my ($body, $qs, $frag) = ($1, $2 // '', $3 // '');
    my $conf = b64($body);
    my %kv; my $cname = '';
    for my $cl (split /\r?\n/, $conf) {
      $cl =~ s/^\s+|\s+$//g; next unless length $cl;
      if ($cl =~ /^#\s*(.+)$/) { $cname ||= $1; next; }
      next if $cl =~ /^\[/;
      if ($cl =~ /^([^=]+?)=(.*)$/) { my ($k, $v) = ($1, $2); $k =~ s/\s+$//; $v =~ s/^\s+//; $kv{$k} = $v; }
    }
    next unless $kv{PrivateKey} && $kv{PublicKey} && $kv{Endpoint} && $kv{Address};
    my ($a, $port) = hostport($kv{Endpoint}) or next;
    %p = qs($qs);
    my $only_line = line_n($p{line});
    $name = length($frag) ? ud($frag) : ($cname || "AWG-$a");
    $name =~ s/[|#\x00-\x1f]/_/g;
    $o = { protocol => 'socks', settings => { address => '127.0.0.1', port => 1, level => 0 },
           streamSettings => { method => 'raw' },
           _awg => { link => $l, host => $a, port => $port, only_line => $only_line } };
  } else { warn "skip (scheme $scheme)\n"; next; }
  if ($o->{protocol} =~ /^(vless|vmess|trojan|shadowsocks)$/) {   # Fragment and Mux of the node form
    if ($p{'x-frag'}) {
      my ($pk, $len, $dl) = split /,/, $p{'x-frag'};
      $o->{streamSettings}{finalmask}{tcp} = [{ type => 'fragment', settings => { packets => $pk || 'tlshello',
        lengths => [$len || '100-200'], delays => [$dl || '10-20'] } }];
    }
    if (($p{'x-mux'} // '') =~ /^([1-9]\d{0,3})$/) {
      if ($o->{settings}{flow}) { warn "mux ignored (flow $o->{settings}{flow}): $name\n"; }
      else { $o->{mux} = { enabled => JSON::PP::true, concurrency => $1 + 0 }; }
    }
  }
  if ($name =~ /Remaining|Expiration|\x{1F4CA}|\x{1F4C5}/) {
    $info{remaining} = $1 if $name =~ /Remaining:\s*(.+?)\s*$/;
    $info{expire} = $1 if $name =~ /Expiration:\s*(.+?)\s*$/;
    next;
  }
  my $tag = $prefix . $name;
  if ($seen{$tag}++) { $tag .= '~' . $seen{$tag}; }
  $o->{tag} = $tag;
  $links{$tag} = $l;
  push @out, $o;
}
print JSON::PP->new->utf8->canonical->encode(\@out), "\n";
if (defined $infofile) {
  open(my $fh, '>', $infofile) or die "$infofile: $!";
  print $fh JSON::PP->new->utf8->canonical->encode(\%info), "\n";
  close $fh;
}
if (defined $linkfile) {
  open(my $fh, '>', $linkfile) or die "$linkfile: $!";
  print $fh JSON::PP->new->utf8->canonical->encode(\%links), "\n";
  close $fh;
}
