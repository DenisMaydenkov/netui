// Force every device to use the router's DNS. Per local zone, a redirect
// netui_dns_<zone>: DNAT tcp/udp 53 arriving from the zone to the router
// itself, IPv4 and IPv6 (family any). Conntrack rewrites the answers back, so
// a device that asked 8.8.8.8 gets the router's answer "from" 8.8.8.8 and
// never notices; local names, ad blocking and the VPN's chosen sites then
// work for it too. The router's own lookups leave through the output chain
// and are not affected. Not caught: DNS over TLS or HTTPS, and VPNs.
//
// Local zones: not an uplink, not Tailscale's (tailnet devices choose their
// own DNS), and not one holding a network with Content Filtering (its devices
// use Cloudflare's filtering servers on purpose, and the filter already
// blocks the others).
//
// Not caught either: the router's own upstream DNS servers when they sit on a
// local network (an ad blocker on a Raspberry Pi, say). Their lookups to the
// internet would come back to the router, which asks them: a loop, and no DNS.
// Seen on the Flint 2 after a failover, when the ad blocker looked up its
// DNS-over-HTTPS servers again. An IPv4 exception makes fw4 drop the rule's
// IPv6 half, so IPv6 then has its own redirect (netui_dns_<zone>_6).

import type { UciConfig, UciValue } from '../api/types';
import { diffSection, sectionsOfType, str, type UciOp } from '../api/uci';
import { ipv4Scope } from '../lib/ip';
import { FILTER_PREFIX } from './contentFilter';
import { zoneList, zoneOfNetwork } from './policy';

const PREFIX = 'netui_dns_';
const sectionName = (zone: string) => PREFIX + zone.replace(/[^A-Za-z0-9_]/g, '_');

export interface ForceDns {
  /** Some local zone has the redirect. */
  on: boolean;
  /** Local zones without it while on (a network added since): applying covers them. */
  missing: string[];
}

export function forceDnsZones(fw: UciConfig): string[] {
  const filtered = new Set(
    sectionsOfType(fw, 'rule')
      .map((r) => str(r.name) ?? '')
      .filter((n) => n.startsWith(FILTER_PREFIX))
      .map((n) => zoneOfNetwork(fw, n.slice(FILTER_PREFIX.length))?.name)
      .filter((z): z is string => !!z),
  );
  return zoneList(fw)
    .filter((z) => !z.internet && z.section !== 'netui_tailscale_zone' && z.name !== 'tailscale' && !filtered.has(z.name))
    .map((z) => z.name);
}

export function readForceDns(fw: UciConfig): ForceDns {
  const zones = forceDnsZones(fw);
  const on = Object.keys(fw).some((n) => n.startsWith(PREFIX));
  return { on, missing: on ? zones.filter((z) => !fw[sectionName(z)]) : [] };
}

/** Upstream servers on a local network (address, or address#port): left out of the redirect. */
export function localServers(servers: string[]): { v4: string[]; v6: string[] } {
  const hosts = [...new Set(servers.filter((s) => !s.startsWith('/')).map((s) => s.split('#')[0]!))];
  return {
    v4: hosts.filter((h) => ipv4Scope(h) === 'private'),
    v6: hosts.filter((h) => /^f[cd][0-9a-f]{2}:/i.test(h)),
  };
}

/** Add, update or delete the redirects to match `on`; nothing when they already do. */
const defined = (v: Record<string, UciValue | undefined>) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as Record<string, UciValue>;

export function forceDnsOps(fw: UciConfig, on: boolean, servers: string[] = []): UciOp[] {
  const want = new Map<string, Record<string, UciValue | undefined>>();
  const skip = localServers(servers);
  // undefined: an exception dropped since is removed from the section.
  const not = (hosts: string[]) => ({ src_ip: hosts.length ? hosts.map((h) => '!' + h) : undefined });
  if (on)
    for (const zone of forceDnsZones(fw)) {
      const base = { name: `netui: router DNS (${zone})`, src: zone, src_dport: '53', dest_port: '53', proto: ['tcp', 'udp'], target: 'DNAT' };
      if (!skip.v4.length && !skip.v6.length) {
        want.set(sectionName(zone), { ...base, family: 'any', src_ip: undefined });
        continue;
      }
      want.set(sectionName(zone), { ...base, family: 'ipv4', ...not(skip.v4) });
      want.set(sectionName(zone) + '_6', { ...base, name: `netui: router DNS (${zone}, IPv6)`, family: 'ipv6', ...not(skip.v6) });
    }
  const ops: UciOp[] = Object.keys(fw)
    .filter((n) => n.startsWith(PREFIX) && !want.has(n))
    .map((section): UciOp => ({ op: 'delete', config: 'firewall', section }));
  for (const [name, values] of want)
    ops.push(...(fw[name] ? diffSection('firewall', name, fw[name], values) : [{ op: 'add', config: 'firewall', type: 'redirect', name, values: defined(values) } as UciOp]));
  return ops;
}
