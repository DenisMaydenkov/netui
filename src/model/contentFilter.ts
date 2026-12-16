// Content filtering per network through public filtering resolvers
// (Cloudflare for Families). Three pieces:
//   dhcp <pool>.dhcp_option  "6,<v4>,<v4>"    dnsmasq hands these out over DHCPv4.
//                                             Written with dns.ts setDhcpOption, so
//                                             it replaces a custom DNS entry from the
//                                             Networks page rather than adding a
//                                             second option 6; switching off removes
//                                             option 6 only while it is still ours.
//   dhcp <pool>.dns          <v6> <v6>        odhcpd (and dnsmasq DHCPv6) announce
//                                             these instead of the router over RA and
//                                             DHCPv6. Same override/remove rule.
//   firewall rule "netui: filter <net>"      REJECT tcp/udp 53 and 853 from the
//                                             network to the internet unless the
//                                             destination is one of the resolvers.
//                                             One rule per way out (the WAN zone, a
//                                             VPN service's, ...), all by that name:
//                                             a rule names one destination zone, and
//                                             DNS leaving through another would pass.
// Every other dhcp_option entry is kept in place.

import type { UciConfig, UciValue } from '../api/types';
import { bool, diffSection, list, sectionsOfType, str, type UciOp } from '../api/uci';
import { findDhcpOption, setDhcpOption } from './dns';
import type { Subnet } from './network';
import { policyMatrix, zoneList, zoneOfNetwork } from './policy';

export type FilterLevel = 'none' | 'malware' | 'family';

export const RESOLVERS: Record<Exclude<FilterLevel, 'none'>, { v4: [string, string]; v6: [string, string] }> = {
  malware: { v4: ['1.1.1.2', '1.0.0.2'], v6: ['2606:4700:4700::1112', '2606:4700:4700::1002'] },
  family: { v4: ['1.1.1.3', '1.0.0.3'], v6: ['2606:4700:4700::1113', '2606:4700:4700::1003'] },
};

export const FILTER_PREFIX = 'netui: filter ';

const LEVELS = ['malware', 'family'] as const;
type Level = (typeof LEVELS)[number];
const dhcpOption = (l: Level) => `6,${RESOLVERS[l].v4.join(',')}`;
const sameList = (a: string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export interface NetworkFilter {
  network: string;
  level: FilterLevel;
  /** dhcp section serving the network. */
  pool?: string;
  zone?: string;
  /** netui's firewall rule for this network (the first, when there are several ways out). */
  rule?: string;
  /** Every rule of this network's filter. */
  rules: string[];
  /** Ways out (zone names) the rules do not cover: DNS to any server passes there. */
  uncovered: string[];
  /** Custom DNS servers (Networks page or LuCI) a filter would override. */
  foreignDns: string[];
  /** The DHCP and firewall halves disagree (edited elsewhere, or half-applied), or a way out is not covered. */
  incomplete: boolean;
  /** Why filtering cannot be switched on. */
  blocker?: string;
}

function levelFromOptions(opts: string[]): FilterLevel {
  const six = findDhcpOption(opts, 6);
  return LEVELS.find((l) => sameList(six, [dhcpOption(l)])) ?? 'none';
}

function levelFromRule(dest: string[]): FilterLevel {
  return LEVELS.find((l) => dest.includes(`!${RESOLVERS[l].v4[0]}`)) ?? 'none';
}

/**
 * The zones the filtered network's DNS can leave through: internet zones its
 * zone may forward to (a forwarding, or the default forward policy), the one
 * called wan first. A VPN service only the LAN uses is no way out for the IoT
 * network. With none (or no zone), the first internet zone, as before.
 */
function waysOut(fw: UciConfig, network: UciConfig | undefined, zone: string | undefined): string[] {
  const inet = zoneList(fw, network).filter((z) => z.internet).map((z) => z.name);
  const sorted = [...inet.filter((n) => n === 'wan'), ...inet.filter((n) => n !== 'wan')];
  const m = zone ? policyMatrix(fw, undefined, network) : undefined;
  const open = m ? sorted.filter((z) => z !== zone && m.cell(zone!, z).verdict === 'allow') : [];
  return open.length ? open : sorted.slice(0, 1).concat(sorted.length ? [] : ['wan']);
}

/** `network` (the network config) tells a VPN server's zone from a way out; without it the firewall config alone decides. */
export function normalizeFilters(networks: string[], dhcp: UciConfig, fw: UciConfig, netConfig?: UciConfig): NetworkFilter[] {
  const pools = sectionsOfType(dhcp, 'dhcp');
  const rules = sectionsOfType(fw, 'rule');
  return networks.map((network) => {
    const out = waysOut(fw, netConfig, zoneOfNetwork(fw, network)?.name);
    const pool = pools.find((p) => str(p.interface) === network);
    const opts = list(pool?.dhcp_option);
    const mine = rules.filter((r) => str(r.name) === `${FILTER_PREFIX}${network}`);
    const rule = mine[0];
    const fromDhcp = levelFromOptions(opts);
    // Every rule has to be for the same level: one left at another level is a hole.
    const levels = new Set(mine.map((r) => levelFromRule(list(r.dest_ip))));
    const fromRule = levels.size === 1 ? [...levels][0]! : 'none';
    const live = mine.filter((r) => bool(r.enabled, true));
    const dests = new Set(live.map((r) => str(r.dest)));
    const uncovered = !mine.length || dests.has('*') ? [] : out.filter((z) => !dests.has(z));
    const v6 = list(pool?.dns);
    const zone = zoneOfNetwork(fw, network)?.name;
    const f: NetworkFilter = {
      network,
      level: fromDhcp !== 'none' ? fromDhcp : fromRule,
      pool: pool?.['.name'],
      zone,
      rule: rule?.['.name'],
      rules: mine.map((r) => r['.name']),
      uncovered,
      foreignDns:
        fromDhcp === 'none'
          ? [...findDhcpOption(opts, 6).flatMap((o) => o.split(',').slice(1)), ...v6]
          : v6.filter((a) => !RESOLVERS[fromDhcp].v6.includes(a)),
      incomplete: fromDhcp !== fromRule || uncovered.length > 0,
    };
    if (!pool || str(pool.ignore) === '1') f.blocker = 'DHCP is off on this network.';
    else if (!zone) f.blocker = 'This network has no firewall zone.';
    return f;
  });
}

/** The rules for `level`: one per way out. */
export function filterRules(level: Level, f: NetworkFilter, ctx: { fw: UciConfig; subnets: Subnet[]; network?: UciConfig }): Record<string, UciValue>[] {
  const zone = zoneOfNetwork(ctx.fw, f.network);
  const subnet = ctx.subnets.find((s) => s.network === f.network);
  // A zone shared with other networks is narrowed by IPv4 subnet, which makes
  // the rule IPv4-only: leave out the IPv6 exceptions fw4 could not pair.
  const shared = !!zone && zone.networks.length > 1 && !!subnet;
  const allowed = [...RESOLVERS[level].v4, ...(shared ? [] : RESOLVERS[level].v6)];
  return waysOut(ctx.fw, ctx.network, zone?.name).map((dest) => ({
    name: `${FILTER_PREFIX}${f.network}`,
    src: f.zone ?? '',
    src_ip: shared ? `${subnet!.address}/${subnet!.prefix}` : '',
    dest,
    dest_ip: allowed.map((a) => `!${a}`),
    proto: ['tcp', 'udp'],
    dest_port: ['53', '853'],
    target: 'REJECT',
  }));
}

/**
 * Ops to move a network to `level`. Turning a filter on overrides the pool's
 * DNS servers; turning it off removes them only while they are still the
 * filter's own, so a custom server set since then survives.
 */
export function filterOps(
  f: NetworkFilter,
  level: FilterLevel,
  ctx: { dhcp: UciConfig; fw: UciConfig; subnets: Subnet[]; network?: UciConfig },
): UciOp[] {
  const ops: UciOp[] = [];
  if (f.pool) {
    const pool = ctx.dhcp[f.pool];
    const opts = list(pool?.dhcp_option);
    const dns = list(pool?.dns);
    const was = levelFromOptions(opts);
    const own = LEVELS.flatMap((l) => RESOLVERS[l].v6);
    ops.push(
      ...diffSection(
        'dhcp',
        f.pool,
        pool,
        level !== 'none'
          ? { dhcp_option: setDhcpOption(opts, 6, RESOLVERS[level].v4), dns: RESOLVERS[level].v6 }
          : { dhcp_option: was !== 'none' ? setDhcpOption(opts, 6, []) : opts, dns: dns.filter((a) => !own.includes(a)) },
      ),
    );
  }
  const wanted = level === 'none' ? [] : filterRules(level, f, ctx);
  wanted.forEach((values, i) => {
    const section = f.rules[i];
    // A rule switched off by hand would leave its way out open.
    if (section) ops.push(...diffSection('firewall', section, ctx.fw[section], { ...values, enabled: '' }));
    else {
      const set = Object.fromEntries(Object.entries(values).filter(([, v]) => v.length > 0));
      ops.push({ op: 'add', config: 'firewall', type: 'rule', values: set });
    }
  });
  for (const section of f.rules.slice(wanted.length)) ops.push({ op: 'delete', config: 'firewall', section });
  return ops;
}
