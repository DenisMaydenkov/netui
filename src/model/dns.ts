import type { UciConfig, UciSection } from '../api/types';
import { bool, diffSection, list, sectionsOfType, str, type UciOp } from '../api/uci';
import { isIPv4 } from '../lib/ip';

// dnsmasq settings (the first `dnsmasq` section), local DNS records (`domain`
// and `cname` sections) and the per-network DHCP options for DNS (6) and
// domain (15). Everything here reads and writes the dhcp package.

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

// ---------------------------------------------------------------------------
// dnsmasq settings

export interface DnsSettings {
  section: string;
  /** Plain upstream servers (no "/domain/" forwarding entries). Empty = the ISP's. */
  servers: string[];
  domain: string;
  rebindProtection: boolean;
  /** Domains allowed to resolve to private addresses. */
  rebindAllowed: string[];
  /** https-dns-proxy is running and owns the upstream servers (model/doh). */
  encrypted?: boolean;
}

export function dnsmasqSection(dhcp: UciConfig): UciSection | undefined {
  return sectionsOfType(dhcp, 'dnsmasq')[0];
}

const isForwarding = (s: string) => s.startsWith('/');

export function normalizeDnsSettings(dhcp: UciConfig): DnsSettings | undefined {
  const s = dnsmasqSection(dhcp);
  if (!s) return undefined;
  const doh = list(s.doh_server);
  return {
    section: s['.name'],
    servers: list(s.server).filter((x) => !isForwarding(x) && !doh.includes(x)),
    encrypted: doh.length > 0,
    domain: str(s.domain) ?? '',
    rebindProtection: bool(s.rebind_protection, false),
    rebindAllowed: list(s.rebind_domain),
  };
}

/** Upstream server: an IP with an optional #port. */
function isUpstream(v: string): boolean {
  const [ip, port, ...rest] = v.split('#');
  if (rest.length || !ip || !isIP(ip)) return false;
  return port === undefined || (/^\d{1,5}$/.test(port) && Number(port) <= 65535);
}

export function validateDnsSettings(d: DnsSettings): Partial<Record<keyof DnsSettings, string>> {
  const e: Partial<Record<keyof DnsSettings, string>> = {};
  const bad = d.servers.find((s) => !isUpstream(s));
  if (bad !== undefined) e.servers = `"${bad}" is not an IP address.`;
  if (d.domain && !isHostname(d.domain)) e.domain = 'Use letters, digits, hyphens and dots, e.g. lan or home.arpa.';
  const badDomain = d.rebindAllowed.find((x) => !isHostname(x));
  if (badDomain !== undefined) e.rebindAllowed = `"${badDomain}" is not a domain name.`;
  return e;
}

/**
 * Ops for the dnsmasq section. Manual servers also set `noresolv` so the
 * ISP's servers stop being used; clearing them restores the default.
 * Conditional forwarding entries ("/domain/ip") in `server` are kept.
 */
export function dnsSettingsOps(d: DnsSettings, dhcp: UciConfig): UciOp[] {
  const s = dhcp[d.section];
  const doh = list(s?.doh_server);
  const forwarding = list(s?.server).filter(isForwarding);
  const prevDomain = str(s?.domain) ?? '';
  const local = str(s?.local);
  const plain = list(s?.server).filter((x) => !isForwarding(x) && !doh.includes(x));
  const after: Record<string, string | string[]> = {
    domain: d.domain,
    rebind_protection: d.rebindProtection ? '1' : '0',
    rebind_domain: d.rebindAllowed,
  };
  // While DNS over HTTPS runs, its proxy owns `server` and `noresolv`.
  if (!doh.length) after.server = [...d.servers, ...forwarding];
  // Only touch noresolv when the servers change, so editing the domain does
  // not stop a hand-made "ISP plus extra servers" setup from using the ISP.
  if (!doh.length && plain.join(' ') !== d.servers.join(' ')) after.noresolv = d.servers.length ? '1' : '';
  // `local` normally mirrors the domain ("/lan/"); follow it unless customized.
  if (d.domain !== prevDomain && (!local || local === `/${prevDomain}/`)) after.local = d.domain ? `/${d.domain}/` : '';
  return diffSection('dhcp', d.section, s, after);
}

// ---------------------------------------------------------------------------
// Local DNS records

// A wildcard host (*.home.lan) is dnsmasq's address=/home.lan/<ip>, an entry
// in the dnsmasq section's address list: the name and everything under it.
// The hosts file that domain sections go to has no wildcards, and dnsmasq has
// no wildcard CNAME (tried on 2.93: refused), so a wildcard needs an address.
// `section` is then WILD + the entry, to tell records apart.

export type DnsRecord =
  | { kind: 'A'; section?: string; name: string; value: string }
  | { kind: 'CNAME'; section?: string; name: string; value: string };

const WILD = '@address';
const WILD_ENTRY = /^\/([^/#]+)\/([^/]+)$/;
export const isWildcard = (name: string) => name.startsWith('*.');
const wildEntry = (r: DnsRecord) => `/${r.name.slice(2)}/${r.value}`;
const entryOf = (r: DnsRecord | undefined) => (r?.section?.startsWith(WILD) ? r.section.slice(WILD.length) : undefined);

export function normalizeDnsRecords(dhcp: UciConfig): DnsRecord[] {
  const a = sectionsOfType(dhcp, 'domain').map(
    (s): DnsRecord => ({ kind: 'A', section: s['.name'], name: str(s.name) ?? '', value: str(s.ip) ?? '' }),
  );
  const c = sectionsOfType(dhcp, 'cname').map(
    (s): DnsRecord => ({ kind: 'CNAME', section: s['.name'], name: str(s.cname) ?? '', value: str(s.target) ?? '' }),
  );
  // One domain and one address: other address entries (several domains, none) are not records.
  const w = list(dnsmasqSection(dhcp)?.address).flatMap((entry): DnsRecord[] => {
    const m = WILD_ENTRY.exec(entry);
    return m && isHostname(m[1]!) && isIP(m[2]!) ? [{ kind: 'A', section: WILD + entry, name: `*.${m[1]}`, value: m[2]! }] : [];
  });
  return [...a, ...w, ...c];
}

export function validateDnsRecord(r: DnsRecord, all: DnsRecord[]): Partial<Record<'name' | 'value', string>> {
  const e: Partial<Record<'name' | 'value', string>> = {};
  const wild = isWildcard(r.name);
  if (!isHostname(wild ? r.name.slice(2) : r.name)) e.name = 'Enter a host name, e.g. nas.lan, or *.home.lan for everything under it.';
  else if (wild && r.kind === 'CNAME') e.name = 'A wildcard needs an IP address: choose Host.';
  else if (all.some((o) => o.section !== r.section && o.name.toLowerCase() === r.name.toLowerCase() && (o.kind === 'CNAME' || r.kind === 'CNAME'))) {
    e.name = `${r.name} already has a record; an alias cannot share its name.`;
  }
  if (r.kind === 'A' && !isIP(r.value)) e.value = 'Enter an IPv4 or IPv6 address.';
  if (r.kind === 'CNAME') {
    if (!isHostname(r.value)) e.value = 'Enter the host name this alias points to.';
    else if (r.value.toLowerCase() === r.name.toLowerCase()) e.value = 'An alias cannot point to itself.';
  }
  return e;
}

/** The dnsmasq section's address list with `drop` taken out and `add` put in. */
function addressOps(dhcp: UciConfig, drop: string | undefined, add: string | undefined): UciOp[] {
  const s = dnsmasqSection(dhcp);
  if (!s) return [];
  const before = list(s.address);
  const after = before.filter((e) => e !== drop);
  if (add && !after.includes(add)) after.push(add);
  if (after.length === before.length && after.every((e, i) => e === before[i])) return [];
  return after.length
    ? [{ op: 'set', config: 'dhcp', section: s['.name'], values: { address: after } }]
    : [{ op: 'unset', config: 'dhcp', section: s['.name'], options: ['address'] }];
}

export function removeDnsRecordOps(r: DnsRecord, dhcp: UciConfig): UciOp[] {
  const entry = entryOf(r);
  if (entry) return addressOps(dhcp, entry, undefined);
  return r.section ? [{ op: 'delete', config: 'dhcp', section: r.section }] : [];
}

export function dnsRecordOps(r: DnsRecord, prev: DnsRecord | undefined, dhcp: UciConfig): UciOp[] {
  const prevEntry = entryOf(prev);
  if (r.kind === 'A' && isWildcard(r.name)) {
    const ops = prev?.section && !prevEntry ? [{ op: 'delete', config: 'dhcp', section: prev.section } as UciOp] : [];
    return [...ops, ...addressOps(dhcp, prevEntry, wildEntry(r))];
  }
  if (prevEntry) return [...addressOps(dhcp, prevEntry, undefined), ...dnsRecordOps(r, undefined, dhcp)];
  const values: Record<string, string> = r.kind === 'A' ? { name: r.name, ip: r.value } : { cname: r.name, target: r.value };
  const type = r.kind === 'A' ? 'domain' : 'cname';
  if (prev?.section && prev.kind === r.kind) return diffSection('dhcp', prev.section, dhcp[prev.section], values);
  const ops: UciOp[] = prev?.section ? [{ op: 'delete', config: 'dhcp', section: prev.section }] : [];
  return [...ops, { op: 'add', config: 'dhcp', type, values }];
}

/** Split a typed list ("a, b c") into entries. */
export const splitList = (s: string): string[] => s.split(/[\s,]+/).filter(Boolean);
