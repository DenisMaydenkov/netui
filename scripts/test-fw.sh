#!/usr/bin/env bash
# The Access Map's model against real packets: every scenario in
# test/fw/scenarios.ts is compiled by fw4 in the official OpenWrt rootfs
# image, loaded into a kernel, and probed between network namespaces
# (test/fw/probe.py). A probe fails when the model said otherwise.
#
#   scripts/test-fw.sh [scenario name filter]
set -euo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
# Pinned like scripts/test-plugins.sh.
IMAGE='openwrt/rootfs:x86-64-25.12.6@sha256:14401c04218c2e0da0448f099710ada2460636a92395f353351cc616cf3f67af'
cd "$REPO"
npx --no-install vitest run --config test/fw/vitest.config.ts >/dev/null
docker run --rm --privileged -v "$REPO:/src:ro" -v "$REPO/out/fw:/out" "$IMAGE" sh /src/test/fw/run.sh "$@"
