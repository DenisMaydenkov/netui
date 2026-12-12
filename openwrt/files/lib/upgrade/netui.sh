# netui is not in the OpenWrt feeds, so an image from attended sysupgrade
# (owut, LuCI's Attended Sysupgrade) does not have it: keep its program files
# over a firmware upgrade. sysupgrade sources this file and runs the hook
# when it gathers the files to keep. Backups (sysupgrade -b, LuCI's Backup)
# and their listing (-l) leave them out: they are not settings, and
# restoring an old backup would put back an older netui. netui's own data,
# /etc/netui, is in keep.d/netui, so backups have it.

netui_upgrade_files() {
	[ -z "$CONF_BACKUP" ] && [ "$CONF_BACKUP_LIST" != 1 ] || return 0
	find /www/netui/ /usr/share/netui/ /usr/share/ucode/netui/ \
		/usr/share/rpcd/acl.d/netui.json \
		/usr/share/rpcd/ucode/netui-devices /usr/share/rpcd/ucode/netui-firmware \
		/usr/share/rpcd/ucode/netui-packages /usr/share/rpcd/ucode/netui-speedtest \
		/usr/share/rpcd/ucode/netui-services /usr/share/rpcd/ucode/netui-users \
		/usr/share/rpcd/ucode/netui-tailscale /usr/share/rpcd/ucode/netui-history \
		/usr/share/rpcd/ucode/netui-config /usr/share/rpcd/ucode/netui-traffic \
		/etc/hotplug.d/net/30-netui-usbwan /etc/hotplug.d/iface/30-netui-standby \
		/usr/share/rpcd/ucode/netui-ssh \
		/usr/sbin/netui-passwd /lib/upgrade/keep.d/netui /lib/upgrade/netui.sh \
		\( -type f -o -type l \) 2>/dev/null >>"$1"
	return 0
}

sysupgrade_init_conffiles="$sysupgrade_init_conffiles netui_upgrade_files"
