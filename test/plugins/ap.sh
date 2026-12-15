#!/bin/sh
# Runs inside a second OpenWrt rootfs container (scripts/test-plugins.sh): an
# access point for the gateway's relay to reach (test/plugins/relay.uc). A
# real ubusd, rpcd with netui-agent and uhttpd, set up as adoption leaves
# them. The gateway's container asks for changes on this side by name through
# /shared/todo.
set -e
SRC=${1:-/src}
KEY=k1234567890abcdefghijklmnopqrstuv
PW=a-long-enough-password

mkdir -p /var/run/ubus /var/lock /usr/share/ucode/netui /usr/libexec/netui-agent /etc/netui-agent
sed -e 's/@VERSION@/0.0.0-test/' "$SRC"/openwrt/agent/files/usr/share/rpcd/ucode/netui-agent >/usr/share/rpcd/ucode/netui-agent
cp "$SRC"/openwrt/agent/files/usr/share/rpcd/acl.d/netui-agent.json /usr/share/rpcd/acl.d/
cp "$SRC"/openwrt/agent/files/usr/libexec/netui-agent/* /usr/libexec/netui-agent/
cp "$SRC"/openwrt/files/usr/share/ucode/netui/* /usr/share/ucode/netui/

# No procd here: a stand-in for uhttpd's init script, which netui-agent calls
# after making a certificate. HTTPS once there is one, as on a router.
cat >/etc/init.d/uhttpd <<'INIT'
#!/bin/sh
old=$(cat /var/run/uhttpd.pid 2>/dev/null)
[ -n "$old" ] && kill "$old" 2>/dev/null
while [ -n "$old" ] && kill -0 "$old" 2>/dev/null; do :; done
tls=
[ -s /etc/uhttpd.crt ] && [ -s /etc/uhttpd.key ] && tls='-s 0.0.0.0:443 -C /etc/uhttpd.crt -K /etc/uhttpd.key'
uhttpd -f -h /www -u /ubus -p 0.0.0.0:80 $tls >/dev/null 2>&1 &
echo $! >/var/run/uhttpd.pid
INIT
chmod +x /etc/init.d/uhttpd

# What adopting it leaves: the gateway's login and the shared key.
uci -q batch <<UCI
set rpcd.netui_gw=login
set rpcd.netui_gw.username=netui_gw
set rpcd.netui_gw.password='$(uhttpd -m "$PW")'
add_list rpcd.netui_gw.read=netui-agent
add_list rpcd.netui_gw.write=netui-agent
commit rpcd
UCI
printf '{"gateway":"02:4e:55:00:00:fe","username":"netui_gw","key":"%s"}\n' "$KEY" >/etc/netui-agent/adopted.json
rm -f /etc/uhttpd.crt /etc/uhttpd.key

ubusd &
sleep 1
rpcd &
sleep 2
/etc/init.d/uhttpd restart

IP=$(ip -4 -o addr show dev eth0 | awk '{print $4}' | cut -d/ -f1 | head -1)
HEX=$(printf '%02x%02x%02x%02x' $(echo "$IP" | tr . ' '))
cert() {
	px5g selfsigned -der -days 3650 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -keyout /etc/uhttpd.key -out /etc/uhttpd.crt \
		-subj /CN=netui-ap -addext extendedKeyUsage=serverAuth "$@" >/dev/null 2>&1
}
echo "$IP" >/shared/ip

while :; do
	if [ -f /shared/todo ]; then
		todo=$(cat /shared/todo)
		rm /shared/todo
		case "$todo" in
			# The certificate netui-agent up to 0.6.1 made, with its note of it.
			legacy)
				cert -addext "subjectAltName=DNS:$IP"
				printf '{"ips":"%s"}\n' "$IP" >/etc/netui-agent/cert.json
				;;
			# The same, on an access point whose netui-agent leaves it at that.
			stuck)
				cert -addext "subjectAltName=DNS:$IP"
				printf '{"ips":"%s","names":2}\n' "$IP" >/etc/netui-agent/cert.json
				;;
			# Another certificate than the gateway pinned, made behind
			# netui-agent's back, naming the address as a name only.
			replaced)
				cert -addext "subjectAltName=DNS:$IP" -addext "subjectAltName=DNS:0x$HEX"
				;;
		esac
		/etc/init.d/uhttpd restart
		sleep 1
		echo "$todo" >/shared/done
	fi
	sleep 1
done
