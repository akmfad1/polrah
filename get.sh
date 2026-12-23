#!/bin/bash
# PolRah: download the source and install (or update) the tunnel server. As root on Debian or Ubuntu:
#   curl -fsSL https://raw.githubusercontent.com/akmfad1/polrah/main/get.sh | bash
# GitHub not reachable: ALL_PROXY=socks5h://host:port, or POLRAH_URL=<address of the source .tar.gz>
set -euo pipefail

main() {   # a function: a download that breaks off in the middle runs nothing
	[ "$(id -u)" = 0 ] || { echo "ERROR: run as root" >&2; exit 1; }
	T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
	curl -fsSL --connect-timeout 15 -m 300 "${POLRAH_URL:-https://codeload.github.com/akmfad1/polrah/tar.gz/refs/heads/main}" | tar xz -C "$T" --strip-components=1
	bash "$T/mihomo/xray/install.sh" </dev/null
}
main
