// The VPN client's interface and section names, apart from model/vpnClient.ts
// so the eagerly loaded screens (Firewall) can use them without the VPN model.

export const CLIENT_IFACE = 'vpnclient';
// Past mwan3's own tables: stopping or restarting mwan3 flushes every table
// up to its iface_max (60 with the stock mark mask), which wiped the
// tunnel's routes when the table was 51.
export const CLIENT_TABLE = '1051';

export const clientSection = {
  peer: 'netui_vpnclient_peer',
  route: 'netui_vpnclient_route',
  device: (n: number) => `netui_vpnclient_dev${n}`,
  zone: 'netui_vpnclient_zone',
  lan: 'netui_vpnclient_lan',
  kill: 'netui_vpnclient_kill',
  /** In dhcp: the domains dnsmasq fills the skip sets for. */
  sites: 'netui_vpnclient_skip',
  /** In dhcp: the domains dnsmasq fills the chosen-sites sets for. */
  vpnSites: 'netui_vpnclient_sites',
};
