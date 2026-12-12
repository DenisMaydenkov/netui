import type { UciConfig, UciSection } from '../api/types';
import { sectionsOfType } from '../api/uci';
import { isIPv4 } from '../lib/ip';

// Names and addresses, and the per-network DHCP options for DNS (6) and
// domain (15). dnsmasq's settings and the local DNS records are in
// model/dnsLocal.ts (Routing & DNS only, loaded with it).

const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;

/** A DNS name: dot-separated labels of letters, digits and hyphens. */
export function isHostname(v: string): boolean {
  if (!v || v.length > 253) return false;
  return v.replace(/\.$/, '').split('.').every((l) => HOST_LABEL.test(l));
}

/** Loose IPv6 check: hex groups and colons, at most one "::". */
export function isIPv6(v: string): boolean {
  if (!/^[0-9a-f:]+$/i.test(v) || !v.includes(':')) return false;
  const dbl = v.split('::').length - 1;
  if (dbl > 1) return false;
  const groups = v.split(':').filter(Boolean);
  return groups.every((g) => g.length <= 4) && (dbl ? groups.length < 8 : groups.length === 8);
}

export const isIP = (v: string) => isIPv4(v) || isIPv6(v);

// ---------------------------------------------------------------------------
// DHCP options 6 (DNS servers) and 15 (domain name)
//
// A pool's `dhcp_option` list may hold entries other features own (content
// filtering, NTP, tagged options). Only the entry for the one option being
// edited is ever replaced; every other entry keeps its value and position.

const OPTION_NAMES: Record<number, string> = { 6: 'dns-server', 15: 'domain-name' };

function optionCode(entry: string): number | null {
  const m = /^(?:(\d+)|option:([a-z0-9-]+)),/.exec(entry.trim());
  if (!m) return null;
  if (m[1]) return Number(m[1]);
  const hit = Object.entries(OPTION_NAMES).find(([, n]) => n === m[2]);
  return hit ? Number(hit[0]) : null;
}

/** The untagged entries for `code`, as written in UCI. */
export function findDhcpOption(options: string[], code: number): string[] {
  return options.filter((o) => optionCode(o) === code);
}

/**
 * Replace the untagged entries for `code` with `code,values...`, or drop them
 * when `values` is empty. Other entries are preserved in order; the new entry
 * takes the place of the first one it replaces.
 */
export function setDhcpOption(options: string[], code: number, values: string[]): string[] {
  const entry = values.length ? `${code},${values.join(',')}` : null;
  const out: string[] = [];
  let placed = false;
  for (const o of options) {
    if (optionCode(o) !== code) out.push(o);
    else if (!placed && entry) {
      out.push(entry);
      placed = true;
    }
  }
  if (entry && !placed) out.push(entry);
  return out;
}

export interface DhcpDns {
  /** "auto": clients use the router. "manual": up to two plain IPv4 servers. "custom": an entry netui did not write. */
  mode: 'auto' | 'manual' | 'custom';
  servers: string[];
  /** The raw entries, shown as-is in custom mode. */
  raw: string[];
}

/** DNS servers a pool hands out, from its option 6. */
export function readDhcpDns(options: string[]): DhcpDns {
  const raw = findDhcpOption(options, 6);
  if (raw.length === 0) return { mode: 'auto', servers: [], raw };
  const m = raw.length === 1 ? /^6,(.+)$/.exec(raw[0]!) : null;
  const servers = m ? m[1]!.split(',') : [];
  if (m && servers.length <= 2 && servers.every(isIPv4)) return { mode: 'manual', servers, raw };
  return { mode: 'custom', servers: [], raw };
}

/** The domain a pool hands out via option 15, if any. */
export function readDhcpDomain(options: string[]): string {
  const e = findDhcpOption(options, 15)[0];
  return e ? e.slice(e.indexOf(',') + 1) : '';
}

/** The first dnsmasq section: dnsmasq's own settings. */
export function dnsmasqSection(dhcp: UciConfig): UciSection | undefined {
  return sectionsOfType(dhcp, 'dnsmasq')[0];
}

/** Split a typed list ("a, b c") into entries. */
export const splitList = (s: string): string[] => s.split(/[\s,]+/).filter(Boolean);
