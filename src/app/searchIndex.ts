// What search finds inside pages: settings and features by name and by the
// words people use for them ("tailscale", "port forward", "reservation"),
// each with the page, the tab and the heading or setting it lives under.
// A lazy chunk: loaded when the search box opens (vite.config.ts LAZY).

import type { SearchItem } from './Search';

// [label, href, page (shown beside it), tab, text of the heading or setting to land on, keywords]
type Entry = [string, string, string, string | undefined, string | undefined, string];

// One row per setting; kept as a table.
// prettier-ignore
const ENTRIES: Entry[] = [
  // WiFi
  ['Radios', '/settings/wifi', 'WiFi', undefined, 'Radios', 'channel width transmit power txpower country band 2.4 5 6 ghz'],
  ['Wireless Mesh', '/settings/wifi', 'WiFi', undefined, 'Wireless mesh', 'mesh backhaul 802.11s wireless uplink access points'],
  ['Client Steering', '/settings/wifi', 'WiFi', undefined, 'Client steering', 'band steering roaming assistant minimum signal usteer'],
  ['Band Steering', '/settings/wifi', 'WiFi', undefined, 'Band steering', 'steer 5 ghz dual band'],
  ['Roaming Assistant', '/settings/wifi', 'WiFi', undefined, 'Roaming assistant', 'roam bss transition 802.11k 802.11v'],
  ['WiFi Schedule', '/settings/wifi', 'WiFi', undefined, 'WiFi Schedule', 'turn off wifi at night timer hours'],
  ['Guest WiFi', '/settings/wifi', 'WiFi', undefined, undefined, 'guest network visitors isolation'],
  ['Share WiFi with a QR Code', '/settings/wifi', 'WiFi', undefined, undefined, 'qr code share password join'],
  // Networks and ports
  ['Fixed IP Addresses', '/settings/networks', 'Networks', undefined, 'Fixed IP addresses', 'dhcp reservation static lease reserve keep address'],
  ['Guest Portal', '/settings/networks', 'Networks', undefined, 'Guest portal', 'captive portal sign-in splash page hotspot opennds'],
  ['DHCP and Address Range', '/settings/networks', 'Networks', undefined, undefined, 'dhcp pool range lease time subnet router ip'],
  ['VLANs', '/settings/ports', 'Ports', undefined, undefined, 'vlan tagged untagged trunk 802.1q port network'],
  // Internet
  ['Internet Connection', '/settings/internet', 'Internet', undefined, 'Primary (WAN1)', 'wan pppoe dhcp static ip mtu modem isp'],
  ['Second Internet Line', '/settings/internet', 'Internet', undefined, 'Multi-WAN', 'multi-wan failover load balancing wan2 backup lte 4g 5g mwan3'],
  ['Smart Queues', '/settings/internet', 'Internet', undefined, 'Smart Queues', 'sqm bufferbloat qos latency lag cake'],
  ['UPnP', '/settings/internet', 'Internet', undefined, 'UPnP', 'nat-pmp pcp port mapping gaming consoles'],
  ['Dynamic DNS', '/settings/internet', 'Internet', undefined, 'Dynamic DNS', 'ddns hostname changing ip address'],
  ['Speed Test', '/settings/internet', 'Internet', undefined, 'Speed test', 'speedtest bandwidth download upload ping'],
  ['Shared Provider Address (CGNAT)', '/settings/internet', 'Internet', undefined, undefined, 'cgnat carrier-grade nat double nat public ip'],
  // Firewall & Security
  ['Access Map', '/settings/security', 'Firewall & Security', 'Access Map', undefined, 'who can reach what dmz isolated exposed open ports reachable server visualize'],
  ['Network Checks', '/settings/security', 'Firewall & Security', 'Access Map', 'Checks', 'is my dmz right isolated servers guests cameras smart home purpose'],
  ['Zone Policies', '/settings/security', 'Firewall & Security', 'Policies', 'Zone Policies', 'zones isolation guest lan wan between networks'],
  ['Router Access from the Internet', '/settings/security', 'Firewall & Security', 'Policies', 'Router Access from the Internet', 'ping wan ssh remote admin'],
  ['Traffic Rules', '/settings/security', 'Firewall & Security', 'Traffic Rules', undefined, 'firewall rule allow block schedule'],
  ['Port Forwarding', '/settings/security', 'Firewall & Security', 'Port Forwarding', undefined, 'port forward open port nat redirect server game'],
  ['DMZ', '/settings/security', 'Firewall & Security', 'Port Forwarding', 'DMZ', 'expose a device exposed host'],
  ['Ad Blocking', '/settings/security', 'Firewall & Security', 'Ad Blocking & Filtering', 'Ad blocking', 'adblock ads trackers block lists'],
  ['Content Filtering', '/settings/security', 'Firewall & Security', 'Ad Blocking & Filtering', 'Content Filtering', 'family filter adult malware safe parental'],
  ['Blocked Devices', '/settings/security', 'Firewall & Security', 'Blocked Devices', undefined, 'block a device internet access ban'],
  // VPN
  ['VPN Server', '/settings/vpn', 'VPN', undefined, undefined, 'wireguard server remote access home away phone qr'],
  ['VPN Service', '/settings/vpn', 'VPN', undefined, 'VPN service', 'vpn provider client kill switch skip split tunnel wireguard configuration file'],
  ['Tailscale', '/settings/vpn', 'VPN', undefined, 'Tailscale', 'tailnet exit node remote access cgnat'],
  ['Cloudflare Tunnel', '/settings/vpn', 'VPN', undefined, 'Cloudflare Tunnel', 'tunnel publish website self-host cloudflared'],
  // Routing & DNS
  ['Static Routes', '/settings/routing', 'Routing & DNS', 'Routing', 'Static Routes', 'route next hop gateway destination'],
  ['Local DNS Records', '/settings/routing', 'Routing & DNS', 'DNS', 'Local DNS Records', 'hostname a record cname alias local domain hosts'],
  ['DNS Servers', '/settings/routing', 'Routing & DNS', 'DNS', 'DNS Settings', 'upstream dns resolver rebind protection'],
  ['DNS over HTTPS', '/settings/routing', 'Routing & DNS', 'DNS', 'DNS over HTTPS', 'doh encrypted dns privacy'],
  // System
  ['Device Name and Time Zone', '/settings/system', 'System', undefined, 'General', 'hostname timezone time clock ntp'],
  ['Router Password', '/settings/system', 'System', undefined, 'Router password', 'root password ssh luci'],
  ['Admins and Read-Only Users', '/settings/system', 'System', undefined, 'Users', 'users accounts viewer roles login'],
  ['Secure Access (HTTPS)', '/settings/system', 'System', undefined, 'Secure access (HTTPS)', 'https ssl tls certificate redirect'],
  ['Firmware Updates', '/settings/system', 'System', undefined, 'Firmware', 'update upgrade sysupgrade flash image'],
  ['Backup and Restore', '/settings/system', 'System', undefined, 'Backup', 'backup restore export import settings'],
  ['Add-ons', '/settings/system', 'System', undefined, 'Add-ons', 'install packages optional features'],
  ['Restart the Router', '/settings/system', 'System', undefined, 'Maintenance', 'reboot restart'],
  ['netui Version and Updates', '/settings/system', 'System', undefined, 'About netui', 'about version update check'],
  ['Theme', '/settings/interface', 'Interface', undefined, undefined, 'color scheme colours dark light amoled dmworks appearance'],
  // Elsewhere
  ['Ping, Traceroute, DNS Lookup', '/settings/diagnostics', 'Diagnostics', undefined, 'Tools', 'ping traceroute nslookup dns lookup'],
  ['Speed Limit for a Device', '/clients', 'Client Devices', undefined, undefined, 'bandwidth limit throttle cap slow down'],
  ['Wake-on-LAN', '/clients', 'Client Devices', undefined, undefined, 'wol wake magic packet turn on computer'],
  ['Pause the Internet for Someone', '/people', 'People', undefined, undefined, 'pause bedtime kids parental schedule'],
  ['Adopt an Access Point', '/devices', 'Devices', undefined, undefined, 'adopt access point extender satellite mesh node'],
  ['WiFi Channel Scan', '/insights', 'Insights', 'WiFi Environment', undefined, 'neighbors nearby networks interference channel utilization'],
  ['Usage History', '/insights', 'Insights', 'Usage history', undefined, 'monthly data usage per device nlbwmon'],
];

export const SETTINGS: SearchItem[] = ENTRIES.map(([label, href, page, tab, find, keywords]) => ({
  group: 'Settings',
  label,
  detail: tab && tab !== label ? `${page} › ${tab}` : page,
  href,
  keywords: [keywords],
  ...(tab ? { tab } : {}),
  ...(find ? { find } : {}),
}));

/** The first element in `root` whose own text is `text` (any case). */
function findText(root: Element, text: string): HTMLElement | undefined {
  const want = text.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.textContent?.trim().toLowerCase() === want && n.parentElement) return n.parentElement;
  }
  return undefined;
}

/**
 * After navigating to a result: open its tab, wait for the page to show the
 * heading or setting, then scroll it into view and outline it for a moment.
 * Pages load lazily and read the router first, so it keeps looking for a while.
 */
export function seek({ tab, find }: { tab?: string; find?: string }, timeout = 6000): void {
  if (!tab && !find) return;
  const until = Date.now() + timeout;
  let onTab = !tab;
  const step = () => {
    const main = document.querySelector('main');
    if (main && !onTab) {
      const t = [...main.querySelectorAll<HTMLElement>('[role="tab"]')].find((e) => e.textContent?.trim() === tab);
      if (t) {
        if (t.getAttribute('aria-selected') !== 'true') t.click();
        onTab = true;
      }
    }
    if (main && onTab) {
      if (!find) return;
      const hit = findText(main, find);
      if (hit) {
        const box = hit.closest<HTMLElement>('section, label, tr, li') ?? hit;
        box.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        box.classList.add('search-hit');
        setTimeout(() => box.classList.remove('search-hit'), 2600);
        return;
      }
    }
    if (Date.now() < until) setTimeout(step, 120);
  };
  setTimeout(step, 60);
}
