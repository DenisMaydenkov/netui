#!/usr/bin/env bash
# netui on real OpenWrt, in a VM: the official x86-64 images of each release
# netui supports, booted in QEMU inside a privileged container, with this
# checkout's files installed as the package would, then the scenario tests in
# test/vm (real netifd, firewall, dnsmasq, procd and package manager, which the
# rootfs containers of scripts/test-plugins.sh do not run).
#
#   scripts/test-vm.sh [24.10.8|25.12.6 ...]     (default: both)
#
# Needs Docker with --privileged (tap devices, a bridge, network namespaces,
# WireGuard from the host's kernel) and, for speed, /dev/kvm. Images are
# cached in $NETUI_VM_CACHE (default ~/.cache/netui-vm), checked against the
# hashes below. Builds dist/ first if it is missing.

set -euo pipefail
cd "$(dirname "$0")/.."

declare -A IMAGES=(
	[24.10.8]='8e5baa948e3244a2a5d3fd1a70557c3fcd7ded7cf5e5d5fe12e90bc685326a41'
	[25.12.6]='56cf27d6f76aa582eea4c5ea18bc5f76065df48e87bf3d84e1dec82ab7f7ead4'
)
CACHE=${NETUI_VM_CACHE:-$HOME/.cache/netui-vm}
TAG=netui-vm-host
versions=("$@")
[ ${#versions[@]} -gt 0 ] || versions=(24.10.8 25.12.6)

mkdir -p "$CACHE"
[ -f dist/index.html ] || npx vite build >/dev/null
docker build -q -t "$TAG" test/vm >/dev/null

kvm=()
[ -e /dev/kvm ] && kvm=(--device /dev/kvm)

status=0
# A worktree that links node_modules to another checkout: mount it where the
# link points inside the container too.
modules=()
if [ -L node_modules ]; then
	modules=(-v "$(readlink -f node_modules):$(realpath -m "/src/$(readlink node_modules)"):ro")
fi

for v in "${versions[@]}"; do
	sum=${IMAGES[$v]:-}
	[ -n "$sum" ] || { echo "unknown release $v" >&2; exit 2; }
	img="openwrt-$v-x86-64-generic-squashfs-combined.img.gz"
	if ! echo "$sum  $CACHE/$img" | sha256sum -c --quiet >/dev/null 2>&1; then
		curl -fsS -o "$CACHE/$img" "https://downloads.openwrt.org/releases/$v/targets/x86/64/$img"
		echo "$sum  $CACHE/$img" | sha256sum -c --quiet
	fi
	echo "=== OpenWrt $v"
	docker run --rm --privileged "${kvm[@]}" \
		-v "$PWD:/src:ro" "${modules[@]}" -v "$CACHE/$img:/image.img.gz:ro" \
		-e NETUI_VM_RELEASE="$v" -e NETUI_VM_ONLY="${NETUI_VM_ONLY:-}" -e NETUI_VM_HOLD="${NETUI_VM_HOLD:-}" --name "netui-vm-$v" \
		"$TAG" bash /src/test/vm/run.sh || status=1
done
exit $status
