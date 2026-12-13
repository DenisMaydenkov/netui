#!/bin/sh
# Inside the OpenWrt rootfs container (scripts/test-fw.sh): the tools the
# image lacks, then the probes.
set -e
mkdir -p /var/lock /var/run
apk update >/dev/null 2>&1 || { echo 'apk update failed' >&2; exit 1; }
apk add ip-full python3-light >/dev/null 2>&1 || { echo 'apk add ip-full python3-light failed' >&2; exit 1; }
NETUI_FW_TEST=container exec python3 /src/test/fw/probe.py /out/plan.json "$@"
