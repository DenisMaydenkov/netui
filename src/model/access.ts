// Who can reach what. Every path between the internet, this router, each
// local network and each device, worked out from the firewall config the way
// fw4 decides it:
//
//   - Devices on one network reach each other directly (a bridge); the
//     firewall never sees that traffic.
//   - Otherwise rules for the pair are read in config order and the first
//     one that covers the whole path decides. Rules covering part of it (some
//     ports, some devices, some hours) are collected on the way.
//   - With no deciding rule, the zone policy decides (model/policy: input for
//     the router, the zone's forward policy within a zone, a forwarding or
//     the default between zones).
//   - From the internet, port forwards (DNAT) open single ports to a device;
//     fw4 accepts forwarded connections without a rule.
//
// Arrows point the way a connection starts; replies always come back.
//
// What netui cannot read (address sets filled while the router runs, marks,
// raw nftables in `extra`, firewall include files) never shows as blocked: a
// path that only such a rule could open is "unknown", "Can't tell" in the UI.

import type { UciConfig, UciSection } from '../api/types';
import { bool, list, sectionsOfType, str, type UciOp } from '../api/uci';
import { inSubnet, isIPv4, parseCidr } from '../lib/ip';
import { displayName, type Client } from './clients';
import { DMZ_NAME } from './firewall';
import { networkLabel, type Subnet } from './network';
import { cellOps, policyMatrix, ROUTER, zoneList, type PolicyCell, type PolicyMatrix, type Zone } from './policy';

// ---------------------------------------------------------------------------
// Places and paths

export type Place =
  | { kind: 'internet' }
  | { kind: 'router' }
  | { kind: 'network'; network: string }
  | { kind: 'device'; mac: string };

export const INTERNET: Place = { kind: 'internet' };
export const THE_ROUTER: Place = { kind: 'router' };
export const net = (network: string): Place => ({ kind: 'network', network });
export const dev = (mac: string): Place => ({ kind: 'device', mac });

export function placeKey(p: Place): string {
  return p.kind === 'network' ? `network:${p.network}` : p.kind === 'device' ? `device:${p.mac}` : p.kind;
}

export function parsePlace(key: string): Place | undefined {
  if (key === 'internet') return INTERNET;
  if (key === 'router') return THE_ROUTER;
  const m = /^(network|device):(.+)$/.exec(key);
  if (!m) return undefined;
  return m[1] === 'network' ? net(m[2]!) : dev(m[2]!.toLowerCase());
}

/**
 * all: everything; some: some services, devices or hours; none: blocked;
 * same: the same network, not filtered; unknown: depends on something netui
 * cannot read.
 */
export type Level = 'all' | 'some' | 'none' | 'same' | 'unknown';

/** What a rule or port forward opens: "tcp" + "22 443", "" ports = every port. */
export interface Opening {
  proto: string;
  ports: string;
}

/** One reason behind a path, as a sentence, with the section it comes from. */
export interface Why {
  text: string;
  section?: string;
  /** Where it is edited: a Firewall & Security tab. */
  tab?: 'rules' | 'forwards' | 'policies';
}

export interface ForwardInfo {
  section: string;
  name: string;
  proto: string;
  /** External port(s), "443" or "8080-8089". */
  external: string;
  /** Internal port(s) on the device. */
  internal: string;
  destIp: string;
  /** Only from these addresses, when set. */
  srcIp?: string;
  /** Ports an earlier forward takes first: they never reach this one. */
  shadowed?: { ports: string; by: string }[];
}

export interface Path {
  level: Level;
  /** The arrow's label: "Everything", "DNS, DHCP", "Ports 22, 443", "Blocked", "Can't tell". */
  label: string;
  /** What decided the base answer, so a check can offer a fix. */
  decided: 'same' | 'rule' | 'policy' | 'forward' | 'none';
  /** The policy cell, when the zone policy decided. */
  cell?: PolicyCell;
  openings: Opening[];
  forwards: ForwardInfo[];
  why: Why[];
  /** Rules netui cannot evaluate that touch this path. */
  unsure: Why[];
  /** Services open to anyone on the internet that are commonly attacked. */
  risky: string[];
  /** From the internet: only some sender addresses may use it. */
  restricted?: boolean;
  /** Number of TCP/UDP ports a 'some' path from the internet opens; Infinity for every port. */
  portCount?: number;
}

export interface AccessContext {
  fw: UciConfig;
  subnets: Subnet[];
  clients: Client[];
  /** The zone this browser reaches the router through: fixes never cut it off. */
  uiZone?: string;
  /** The wireless config, for WiFi client isolation between devices on one network. */
  wireless?: UciConfig;
}

// ---------------------------------------------------------------------------
// Services

const SERVICE_PORTS: Record<string, string> = {
  '20': 'File transfer (FTP)',
  '21': 'File transfer (FTP)',
  '22': 'SSH',
  '23': 'Telnet',
  '25': 'Mail',
  '53': 'DNS',
  '67': 'DHCP',
  '68': 'DHCP',
  '67-68': 'DHCP',
  '80': 'Web',
  '110': 'Mail',
  '123': 'Time (NTP)',
  '137-139': 'File sharing',
  '139': 'File sharing',
  '143': 'Mail',
  '443': 'Web',
  '445': 'File sharing',
  '465': 'Mail',
  '515': 'Printing',
  '546': 'DHCPv6',
  '548': 'File sharing',
  '554': 'Camera streams',
  '587': 'Mail',
  '631': 'Printing',
  '853': 'DNS',
  '993': 'Mail',
  '995': 'Mail',
  '1194': 'OpenVPN',
  '1883': 'MQTT',
  '1900': 'Discovery (SSDP)',
  '3306': 'Database',
  '3389': 'Remote desktop',
  '5353': 'Discovery (mDNS)',
  '5432': 'Database',
  '5900': 'Screen sharing',
  '6379': 'Database',
  '8080': 'Web',
  '8443': 'Web',
  '8883': 'MQTT',
  '9100': 'Printing',
  '27017': 'Database',
  '51820': 'WireGuard',
};

/** Open to anyone, these are what scanners try first. */
const RISKY = new Set(['File transfer (FTP)', 'Telnet', 'File sharing', 'Remote desktop', 'Screen sharing', 'Database', 'MQTT']);

/** The service a port or range is known for. */
export function serviceOf(spec: string): string | undefined {
  return SERVICE_PORTS[spec.replace(':', '-')];
}

function ranges(spec: string): [number, number][] {
  return spec
    .split(/[\s,]+/)
    .map((p) => /^(\d+)(?:[-:](\d+))?$/.exec(p))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => [Number(m[1]), Number(m[2] ?? m[1])] as [number, number])
    .filter(([a, b]) => a <= b);
}

/** How many ports an opening covers; Infinity for "every port". */
export function portCount(openings: Opening[]): number {
  let n = 0;
  const seen = new Set<string>();
  for (const o of openings) {
    if (!o.ports) return Infinity;
    for (const [a, b] of ranges(o.ports)) {
      for (let p = a; p <= b && n < 70000; p++) {
        if (!seen.has(String(p))) {
          seen.add(String(p));
          n++;
        }
      }
    }
  }
  return n;
}

/** "DNS, DHCP", "Ports 22, 8080", "41 ports", "Every port". */
export function openingsLabel(openings: Opening[]): string {
  if (!openings.length) return 'Some services';
  if (openings.some((o) => !o.ports)) {
    const protos = new Set(openings.filter((o) => !o.ports).flatMap((o) => o.proto.split(' ')));
    return protos.has('tcp') && protos.has('udp') ? 'Every port' : `Every ${[...protos].join('/').toUpperCase()} port`;
  }
  const names: string[] = [];
  const others: string[] = [];
  for (const o of openings) {
    for (const spec of o.ports.split(/[\s,]+/).filter(Boolean)) {
      const s = serviceOf(spec);
      if (s) {
        if (!names.includes(s)) names.push(s);
      } else if (!others.includes(spec)) others.push(spec);
    }
  }
  const count = portCount(openings);
  if (names.length + Math.min(others.length, 1) > 3 || others.length > 3) return `${count} ports`;
  const parts = [...names];
  if (others.length) parts.push(`${others.length === 1 && !others[0]!.includes('-') ? 'Port' : 'Ports'} ${others.join(', ')}`);
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// Endpoints

interface End {
  place: Place;
  label: string;
  /** Zones it lives in: one for a network or device, the uplink zones for the internet. */
  zones: Zone[];
  network?: string;
  subnet?: Subnet;
  mac?: string;
  ip?: string;
  ip6?: string[];
  client?: Client;
}

/** Everything computed once per config. */
interface Model {
  ctx: AccessContext;
  zones: Zone[];
  uplinks: Zone[];
  matrix: PolicyMatrix;
  rules: UciSection[];
  forwards: ForwardInfo[];
  dmz: UciSection[];
  /** Forwards to the router itself (no dest_ip). */
  routerForwards: ForwardInfo[];
  /** Include files and zone options netui does not interpret. */
  unread: Why[];
  wifi: WifiIface[];
}

// ---------------------------------------------------------------------------
// WiFi client isolation
//
// Two wifi-iface options keep devices on one network apart (netifd 25.12,
// system_bridge_set_wireless / system_bridge_addif):
//   isolate         hostapd's ap_isolate plus no hairpin on the bridge port:
//                   devices on the same WiFi interface (one SSID on one band
//                   of one router) cannot reach each other. Wired devices,
//                   the other band and other routers' WiFi still can.
//   bridge_isolate  the bridge port is isolated: no traffic between two
//                   isolated ports (or back out the same one).
// Access points get the gateway's wifi-iface options with sync, so the
// gateway's settings stand for theirs.

interface WifiIface {
  ssid: string;
  /** "2.4 GHz", "5 GHz", "6 GHz" (as clients carry it), when known. */
  band?: string;
  networks: string[];
  isolate: boolean;
  bridgeIsolate: boolean;
}

const BAND_NAME: Record<string, string> = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };

function wifiIfaces(wireless: UciConfig | undefined): WifiIface[] {
  if (!wireless) return [];
  const radios = new Map(sectionsOfType(wireless, 'wifi-device').map((d) => [d['.name'], d]));
  return sectionsOfType(wireless, 'wifi-iface')
    .filter((s) => (str(s.mode) ?? 'ap') === 'ap' && str(s.disabled) !== '1' && str(s.ssid))
    .map((s) => {
      const dev = str(s.device) ?? '';
      const r = radios.get(dev);
      const hw = str(r?.hwmode);
      const code = str(r?.band) ?? /^netui_aps_(\w+)$/.exec(dev)?.[1] ?? (hw === '11a' ? '5g' : hw === '11g' || hw === '11b' ? '2g' : undefined);
      return {
        ssid: str(s.ssid)!,
        band: code ? BAND_NAME[code] : undefined,
        networks: list(s.network),
        isolate: bool(s.isolate, false),
        bridgeIsolate: bool(s.bridge_isolate, false),
      };
    });
}

function ifaceOf(m: Model, c: Client): WifiIface | undefined {
  const w = c.wireless;
  if (!w?.ssid) return undefined;
  const same = m.wifi.filter((i) => i.ssid === w.ssid);
  return same.find((i) => i.band && i.band === w.band) ?? (same.length === 1 ? same[0] : undefined);
}

/** Why two devices on one network cannot reach each other, or undefined when they can. */
function keptApart(m: Model, a: Client, b: Client): string | undefined {
  const ia = ifaceOf(m, a);
  const ib = ifaceOf(m, b);
  if (!ia || !ib || !a.wireless || !b.wireless) return undefined;
  // Different routers: the access point's uplink is a wired port.
  if ((a.wireless.ap?.mac ?? '') !== (b.wireless.ap?.mac ?? '')) return undefined;
  if (ia === ib && ia.isolate) return `WiFi isolation on ${ia.ssid}${ia.band ? ` (${ia.band})` : ''} keeps devices on it apart.`;
  if (ia.bridgeIsolate && ib.bridgeIsolate) return `Bridge isolation on ${ia === ib ? ia.ssid : `${ia.ssid} and ${ib.ssid}`} keeps them apart.`;
  return undefined;
}

/** The isolated WiFi on a network, as a sentence, or undefined. */
function isolationNote(m: Model, network: string): string | undefined {
  const on = m.wifi.filter((i) => i.networks.includes(network) && (i.isolate || i.bridgeIsolate));
  if (!on.length) return undefined;
  const names = [...new Set(on.map((i) => i.ssid))];
  return `WiFi isolation is on for ${names.join(', ')}: devices on the same WiFi band of one router can't reach each other. Wired devices, the other band and devices on other access points still can.`;
}

const VERDICTS = new Set(['ACCEPT', 'REJECT', 'DROP']);
const enabled = (s: UciSection) => bool(s.enabled, true);

function forwardOf(s: UciSection): ForwardInfo {
  const external = str(s.src_dport) ?? '';
  return {
    section: s['.name'],
    name: str(s.name) ?? 'Port forward',
    proto: list(s.proto).join(' ') || 'tcp udp',
    external,
    internal: str(s.dest_port) ?? external,
    destIp: str(s.dest_ip) ?? '',
    srcIp: list(s.src_ip).join(' ') || undefined,
  };
}

function protosOverlap(a: string, b: string): boolean {
  const pa = new Set(a.replace('all', 'tcp udp').split(' '));
  return b
    .replace('all', 'tcp udp')
    .split(' ')
    .some((p) => pa.has(p));
}

/** Ports of `b` that `a` covers too, as a spec. */
function overlap(a: string, b: string): string {
  const out: string[] = [];
  for (const [x1, x2] of ranges(b)) {
    for (const [y1, y2] of ranges(a)) {
      const lo = Math.max(x1, y1);
      const hi = Math.min(x2, y2);
      if (lo <= hi) out.push(lo === hi ? String(lo) : `${lo}-${hi}`);
    }
  }
  return out.join(' ');
}

const models = new WeakMap<AccessContext, Model>();

function model(ctx: AccessContext): Model {
  const cached = models.get(ctx);
  if (cached) return cached;
  const zones = zoneList(ctx.fw);
  const uplinks = zones.filter((z) => z.internet);
  const uplinkNames = new Set(uplinks.map((z) => z.name));
  const rules = sectionsOfType(ctx.fw, 'rule').filter((r) => enabled(r) && VERDICTS.has((str(r.target) ?? 'DROP').toUpperCase()));

  const redirects = sectionsOfType(ctx.fw, 'redirect').filter(
    (s) => enabled(s) && (str(s.target) ?? 'DNAT').toUpperCase() === 'DNAT' && uplinkNames.has(str(s.src) ?? 'wan'),
  );
  const dmz = redirects.filter((s) => str(s.name) === DMZ_NAME);
  const forwards: ForwardInfo[] = [];
  const routerForwards: ForwardInfo[] = [];
  const earlier: ForwardInfo[] = [];
  for (const s of redirects) {
    if (str(s.name) === DMZ_NAME) continue;
    const f = forwardOf(s);
    // fw4 adds DNAT rules in config order; the first one for a port takes it.
    for (const e of earlier) {
      if (!protosOverlap(e.proto, f.proto) || (e.srcIp && e.srcIp !== f.srcIp)) continue;
      const o = overlap(e.external, f.external);
      if (o) f.shadowed = [...(f.shadowed ?? []), { ports: o, by: e.name }];
    }
    earlier.push(f);
    (f.destIp ? forwards : routerForwards).push(f);
  }

  const unread: Why[] = [];
  for (const inc of sectionsOfType(ctx.fw, 'include')) {
    if (!enabled(inc)) continue;
    const path = str(inc.path) ?? '';
    // netui's own include builds speed limits and pauses, nothing that opens a path.
    if (inc['.name'] === 'netui_limits' || path.startsWith('/usr/share/netui/')) continue;
    unread.push({ text: `The firewall loads ${path || 'an include file'}, which netui does not read.`, section: inc['.name'] });
  }
  for (const z of sectionsOfType(ctx.fw, 'zone')) {
    for (const k of ['extra', 'extra_src', 'extra_dest']) {
      if (z[k] !== undefined) {
        unread.push({ text: `The zone ${str(z.name)} has hand-written nftables matches (${k}).`, section: z['.name'] });
      }
    }
  }
  const m: Model = { ctx, zones, uplinks, matrix: policyMatrix(ctx.fw, ctx.uiZone), rules, forwards, dmz, routerForwards, unread, wifi: wifiIfaces(ctx.wireless) };
  models.set(ctx, m);
  return m;
}

function zoneOf(m: Model, network: string): Zone | undefined {
  return m.zones.find((z) => z.networks.includes(network));
}

/** Local networks netui shows: every network in a zone that is not an uplink. */
export function localNetworks(ctx: AccessContext): string[] {
  const m = model(ctx);
  const known = new Set(ctx.subnets.map((s) => s.network));
  const out: string[] = [];
  for (const z of m.zones) {
    if (z.internet) continue;
    for (const n of z.networks) if (!out.includes(n) && (known.has(n) || !n.endsWith('6'))) out.push(n);
  }
  // Networks with an address but no zone are still networks (the firewall's defaults apply).
  for (const s of ctx.subnets) if (!out.includes(s.network) && !m.uplinks.some((z) => z.networks.includes(s.network))) out.push(s.network);
  return out;
}

function clientIp(c: Client): string | undefined {
  return c.reservation?.ip ?? c.ip;
}

function resolve(m: Model, p: Place): End {
  const { ctx } = m;
  switch (p.kind) {
    case 'internet':
      return { place: p, label: 'Internet', zones: m.uplinks };
    case 'router':
      return { place: p, label: 'This router', zones: [] };
    case 'network': {
      const z = zoneOf(m, p.network);
      return {
        place: p,
        label: networkLabel(p.network),
        zones: z ? [z] : [],
        network: p.network,
        subnet: ctx.subnets.find((s) => s.network === p.network),
      };
    }
    case 'device': {
      const c = ctx.clients.find((x) => x.mac === p.mac);
      const ip = c ? clientIp(c) : undefined;
      const network = c?.network ?? (ip ? ctx.subnets.find((s) => inSubnet(ip, s.address, s.prefix))?.network : undefined);
      const z = network ? zoneOf(m, network) : undefined;
      return {
        place: p,
        label: c ? displayName(c) : p.mac,
        zones: z ? [z] : [],
        network,
        mac: p.mac,
        ip,
        ip6: c?.ip6,
        client: c,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Rule matching

type Match = 'full' | 'partial' | 'none' | 'unsure';

/** How an address condition covers an endpoint. */
function addrMatch(values: string[], e: End): Match {
  if (!values.length) return 'full';
  if (e.place.kind === 'internet') return 'partial';
  let some = false;
  let unsure = false;
  for (const v of values) {
    if (v.startsWith('!')) return 'partial';
    if (v.includes(':')) {
      // IPv6: only a device's own known addresses can be matched.
      if (e.ip6?.some((a) => a.toLowerCase() === v.toLowerCase().split('/')[0])) return 'full';
      unsure = true;
      continue;
    }
    const c = parseCidr(v) ?? (isIPv4(v) ? { address: v, prefix: 32 } : null);
    if (!c) {
      unsure = true;
      continue;
    }
    if (e.place.kind === 'network') {
      if (!e.subnet) {
        unsure = true;
        continue;
      }
      if (c.prefix <= e.subnet.prefix && inSubnet(e.subnet.address, c.address, c.prefix)) return 'full';
      if (inSubnet(c.address, e.subnet.address, e.subnet.prefix)) some = true;
    } else if (e.ip && inSubnet(e.ip, c.address, c.prefix)) return 'full';
  }
  return some ? 'partial' : unsure ? 'unsure' : 'none';
}

/** Options that limit a rule to some hours or some packets; known, so the rule is partial. */
const NARROWING = ['src_port', 'start_time', 'stop_time', 'start_date', 'stop_date', 'weekdays', 'monthdays', 'limit', 'dscp', 'icmp_type'];
/** Options whose effect netui cannot know from the config. */
const RUNTIME = ['mark', 'extra', 'helper'];

const isNetuiSet = (v: string) => /^!?netui_/.test(v);

interface RuleHit {
  rule: UciSection;
  match: Match;
  accept: boolean;
  opening?: Opening;
  /** Partial only because of ports or protocol: the label can name the service. */
  byPort: boolean;
}

function ruleHit(r: UciSection, src: End, srcZone: Zone | undefined, dest: End, destZone: Zone | undefined): RuleHit | undefined {
  const s = str(r.src);
  if (!s) return undefined; // output rules: the router's own traffic
  if (s !== '*' && s !== srcZone?.name) return undefined;
  const d = str(r.dest);
  if (dest.place.kind === 'router') {
    if (d) return undefined;
  } else if (!d || (d !== '*' && d !== destZone?.name)) return undefined;

  const proto = (list(r.proto).join(' ') || 'tcp udp').toLowerCase().replace('all', 'tcp udp');
  const tcpUdp = proto.split(' ').filter((p) => p === 'tcp' || p === 'udp');
  if (!tcpUdp.length) return undefined; // ICMP and friends: not what "reach" means here

  let m = 'full' as Match;
  const narrow = (x: Match) => {
    const rank = { none: 3, unsure: 2, partial: 1, full: 0 } as const;
    if (rank[x] > rank[m]) m = x;
  };
  const macs = list(r.src_mac).map((x) => x.toLowerCase());
  if (macs.length) {
    if (src.place.kind === 'internet') return undefined;
    narrow(src.mac ? (macs.includes(src.mac) ? 'full' : 'none') : 'partial');
  }
  const srcIp = addrMatch(list(r.src_ip), src);
  const destIp = addrMatch(list(r.dest_ip), dest);
  narrow(srcIp);
  narrow(destIp);
  if (m === 'none') return undefined;
  const addressed = m !== 'full';

  const ports = list(r.dest_port).join(' ');
  if (ports || tcpUdp.length < 2) narrow('partial');
  const otherwise = m === 'full';
  if (str(r.family) && str(r.family) !== 'any') narrow('partial');
  if (NARROWING.some((k) => r[k] !== undefined)) narrow('partial');
  const sets = list(r.ipset);
  if (sets.length) narrow(sets.every(isNetuiSet) ? 'partial' : 'unsure');
  if (RUNTIME.some((k) => r[k] !== undefined)) narrow('unsure');
  const conditioned = !otherwise && m === 'partial' && !(ports || tcpUdp.length < 2);

  return {
    rule: r,
    match: m,
    accept: (str(r.target) ?? 'DROP').toUpperCase() === 'ACCEPT',
    opening: { proto: tcpUdp.join(' '), ports },
    byPort: !addressed && !conditioned && !!(ports || tcpUdp.length < 2) && !NARROWING.some((k) => r[k] !== undefined) && !sets.length,
  };
}

const ruleName = (r: UciSection) => str(r.name) ?? r['.name'];
function ruleWhy(r: UciSection, what: string): Why {
  return { text: `Rule "${ruleName(r)}": ${what}`, section: r['.name'], tab: 'rules' };
}

/** A partial rule in plain words, for the list behind an arrow. */
function partialText(h: RuleHit, src: End): string {
  const r = h.rule;
  const bits: string[] = [];
  if (h.opening?.ports) bits.push(openingsLabel([h.opening]));
  if (r.src_mac && src.place.kind !== 'device') bits.push(`from ${list(r.src_mac).length} device${list(r.src_mac).length === 1 ? '' : 's'}`);
  if (r.src_ip && src.place.kind === 'network') bits.push('from some addresses');
  if (r.dest_ip) bits.push('to some addresses');
  if (r.start_time || r.weekdays || r.stop_time) bits.push('on a schedule');
  if (r.ipset) bits.push('for an address list');
  if (str(r.family) === 'ipv4' || str(r.family) === 'ipv6') bits.push(`${str(r.family) === 'ipv4' ? 'IPv4' : 'IPv6'} only`);
  const what = bits.join(', ') || 'part of the traffic';
  return `${h.accept ? 'allows' : 'blocks'} ${what}`;
}

// ---------------------------------------------------------------------------
// One zone pair

interface Walk {
  level: Level;
  decided: Path['decided'];
  cell?: PolicyCell;
  openings: Opening[];
  why: Why[];
  unsure: Why[];
  /** Partial allow rules, for the label. */
  allows: RuleHit[];
  blocks: RuleHit[];
}

function walk(m: Model, src: End, srcZone: Zone | undefined, dest: End, destZone: Zone | undefined): Walk {
  const allows: RuleHit[] = [];
  const blocks: RuleHit[] = [];
  const unsure: Why[] = [];
  const why: Why[] = [];
  const fromInternet = src.place.kind === 'internet';

  for (const r of m.rules) {
    const h = ruleHit(r, src, srcZone, dest, destZone);
    if (!h) continue;
    // From the internet to the router: the WAN's own DHCP client replies are
    // not something anyone "reaches".
    if (fromInternet && dest.place.kind === 'router' && /^(68|546|547)$/.test(h.opening?.ports ?? '')) continue;
    if (h.match === 'unsure') {
      unsure.push(ruleWhy(r, `${h.accept ? 'may allow' : 'may block'} this, depending on ${r.ipset ? `the address list ${list(r.ipset).join(', ')}` : 'options netui cannot read'}.`));
      if (h.accept) allows.push(h);
      continue;
    }
    if (h.match === 'partial') {
      (h.accept ? allows : blocks).push(h);
      why.push(ruleWhy(r, `${partialText(h, src)}.`));
      continue;
    }
    // The first rule covering the whole path decides.
    why.push(ruleWhy(r, h.accept ? 'allows everything here.' : 'blocks everything else.'));
    const known = allows.filter((a) => a.match !== 'unsure');
    if (h.accept) {
      return { level: blocks.length ? 'some' : 'all', decided: 'rule', openings: [], why, unsure, allows: known, blocks };
    }
    return {
      level: known.length ? 'some' : allows.length ? 'unknown' : 'none',
      decided: 'rule',
      openings: known.flatMap((a) => (a.opening ? [a.opening] : [])),
      why,
      unsure,
      allows: known,
      blocks,
    };
  }

  // No rule decided: the zone policy does.
  if (!srcZone || (dest.place.kind !== 'router' && !destZone)) {
    const which = !srcZone ? src.label : dest.label;
    unsure.push({ text: `${which} is in no firewall zone, so the firewall's defaults decide.`, tab: 'policies' });
    return { level: 'unknown', decided: 'none', openings: [], why, unsure, allows, blocks };
  }
  const cell = m.matrix.cell(srcZone.name, dest.place.kind === 'router' ? ROUTER : destZone!.name);
  const known = allows.filter((a) => a.match !== 'unsure');
  why.push({ text: policyText(cell, src, dest, srcZone, destZone), tab: 'policies' });
  if (cell.verdict === 'allow') {
    return { level: blocks.length ? 'some' : 'all', decided: 'policy', cell, openings: [], why, unsure, allows: known, blocks };
  }
  return {
    level: known.length ? 'some' : allows.length ? 'unknown' : 'none',
    decided: 'policy',
    cell,
    openings: known.flatMap((a) => (a.opening ? [a.opening] : [])),
    why,
    unsure,
    allows: known,
    blocks,
  };
}

function policyText(c: PolicyCell, src: End, dest: End, sz: Zone, dz: Zone | undefined): string {
  const allow = c.verdict === 'allow';
  const s = src.place.kind === 'internet' ? 'The internet' : `${networkLabel(src.network ?? sz.name)}`;
  switch (c.via) {
    case 'input':
      return allow
        ? `${s} may use everything on the router, its settings page and SSH included (incoming policy Accept).`
        : `Everything else to the router is refused (incoming policy ${src.place.kind === 'internet' ? 'Drop/Reject' : 'Reject'}).`;
    case 'zone-forward':
      return allow
        ? `${s} and ${dest.label} share a firewall zone that lets its networks talk.`
        : `${s} and ${dest.label} share a firewall zone that keeps its networks apart.`;
    case 'forwarding':
      return allow
        ? `${s} is allowed to start connections to ${dz?.internet ? `the internet${dz.name !== 'wan' ? ` (${networkLabel(dz.networks[0] ?? dz.name)})` : ''}` : (dz ? networkLabel(dz.networks[0] ?? dz.name) : dest.label)}.`
        : `Everything else is blocked: no forwarding from ${s} to ${dz?.internet ? 'the internet' : dest.label}.`;
    case 'default':
      return allow ? 'The firewall’s default forward policy allows it.' : 'The firewall’s default forward policy blocks it.';
  }
}

// ---------------------------------------------------------------------------
// Paths

const RANK: Record<Level, number> = { all: 4, some: 3, unknown: 2, none: 1, same: 5 };

function blank(level: Level, label: string, decided: Path['decided'], why: Why[] = []): Path {
  return { level, label, decided, openings: [], forwards: [], why, unsure: [], risky: [] };
}

function labelFor(w: Walk, src: End, dest: End): string {
  switch (w.level) {
    case 'all':
      return 'Everything';
    case 'none':
      return 'Blocked';
    case 'unknown':
      return 'Can’t tell';
    case 'same':
      return 'Same network';
    case 'some': {
      if (w.blocks.length && !w.allows.length) {
        const ports = w.blocks.filter((b) => b.opening?.ports).flatMap((b) => [b.opening!]);
        return ports.length === w.blocks.length ? `All but ${openingsLabel(ports)}` : 'Partly';
      }
      const byPort = w.allows.every((a) => a.byPort && a.opening?.ports);
      if (byPort && w.openings.length) return openingsLabel(w.openings);
      if (dest.place.kind === 'internet' && w.allows.every((a) => a.rule.dest_ip || a.rule.ipset)) return 'Some sites';
      void src;
      return `${w.allows.length} exception${w.allows.length === 1 ? '' : 's'}`;
    }
  }
}

function fromWalk(w: Walk, src: End, dest: End): Path {
  return {
    level: w.level,
    label: labelFor(w, src, dest),
    decided: w.decided,
    cell: w.cell,
    openings: w.openings,
    forwards: [],
    why: w.why,
    unsure: w.unsure,
    risky: [],
  };
}

/** The most open of several paths (the internet through several uplinks). */
function best(paths: { p: Path; zone: Zone }[]): { p: Path; zone: Zone } | undefined {
  return paths.reduce<{ p: Path; zone: Zone } | undefined>((a, b) => (!a || RANK[b.p.level] > RANK[a.p.level] ? b : a), undefined);
}

function riskyOf(openings: Opening[], forwards: ForwardInfo[]): string[] {
  const out = new Set<string>();
  for (const f of forwards) {
    if (f.srcIp) continue;
    for (const spec of f.external.split(/[\s,]+/)) {
      const s = serviceOf(spec);
      if (s && RISKY.has(s)) out.add(s);
    }
  }
  for (const o of openings) {
    for (const spec of o.ports.split(/[\s,]+/).filter(Boolean)) {
      const s = serviceOf(spec);
      if (s && RISKY.has(s)) out.add(s);
    }
  }
  return [...out];
}

function forwardMatches(f: ForwardInfo, dest: End): boolean {
  if (!isIPv4(f.destIp)) return false;
  if (dest.place.kind === 'device') return !!dest.ip && dest.ip === f.destIp;
  return !!dest.subnet && inSubnet(f.destIp, dest.subnet.address, dest.subnet.prefix);
}

function internetIn(m: Model, src: End, dest: End): Path {
  const destZone = dest.zones[0];
  const forwards = m.forwards.filter((f) => forwardMatches(f, dest));
  const dmz = m.dmz.find((s) => {
    const ip = str(s.dest_ip) ?? '';
    return forwardMatches({ destIp: ip } as ForwardInfo, dest);
  });
  const walks = m.uplinks.map((z) => ({ zone: z, w: walk(m, src, z, dest, destZone) }));
  const top = walks.reduce<(typeof walks)[number] | undefined>((a, b) => (!a || RANK[b.w.level] > RANK[a.w.level] ? b : a), undefined);
  const w = top?.w;
  const why: Why[] = [];
  const unsure: Why[] = [...(w?.unsure ?? [])];
  for (const f of forwards) {
    const to = f.internal === f.external ? `port ${f.external}` : `port ${f.internal}`;
    why.push({
      text: `Port forward "${f.name}" sends internet ${f.external.includes('-') ? 'ports' : 'port'} ${f.external} to ${dest.place.kind === 'device' ? 'this device' : `${f.destIp}`}'s ${to}${f.srcIp ? `, only from ${f.srcIp}` : ', from anyone'}.`,
      section: f.section,
      tab: 'forwards',
    });
    for (const sh of f.shadowed ?? []) {
      const many = /[ -]/.test(sh.ports);
      why.push({ text: `${many ? 'Ports' : 'Port'} ${sh.ports} of "${f.name}" never ${many ? 'apply' : 'applies'}: "${sh.by}" takes ${many ? 'them' : 'it'} first.`, section: f.section, tab: 'forwards' });
    }
  }
  if (dmz) why.push({ text: 'The DMZ sends every port no other forward uses to this device.', section: dmz['.name'], tab: 'forwards' });
  // Rules the walk found (IPv6 openings, an explicit accept from the internet).
  for (const y of w?.why ?? []) if (y.tab !== 'policies' || w?.level === 'all') why.push(y);

  const openings: Opening[] = forwards.filter((f) => !f.shadowed?.some((sh) => sh.ports === f.external)).map((f) => ({ proto: f.proto, ports: f.external }));
  if (w?.level === 'some') openings.push(...w.openings);
  const anyone = forwards.some((f) => !f.srcIp) || (w?.level === 'some' && w.allows.some((a) => !a.rule.src_ip));

  let level: Level;
  if (dmz || w?.level === 'all') level = 'all';
  else if (openings.length || w?.level === 'some') level = 'some';
  else if (w?.level === 'unknown' || unsure.length) level = forwards.length ? 'some' : 'unknown';
  else level = 'none';
  if (level === 'none') why.push({ text: 'Nothing from the internet is let through: no port forwards or rules for it.', tab: 'forwards' });

  if (level === 'some' && forwards.length) why.push({ text: 'Everything else from the internet is dropped.', tab: 'policies' });

  const count = level === 'all' ? Infinity : portCount(openings);
  const label =
    level === 'all'
      ? dmz
        ? 'Every port (DMZ)'
        : 'Everything'
      : level === 'some'
        ? openings.length
          ? count > 3
            ? `${count} ports`
            : openingsLabel(openings)
          : 'Some services'
        : level === 'unknown'
          ? 'Can’t tell'
          : 'Blocked';
  return {
    level,
    label,
    restricted: level === 'some' && !anyone,
    decided: forwards.length || dmz ? 'forward' : (w?.decided ?? 'none'),
    cell: w?.cell,
    openings,
    forwards,
    why,
    unsure,
    risky: level === 'none' ? [] : riskyOf(w?.level === 'some' ? w.openings : [], forwards),
    portCount: count,
  };
}

/** The path from one place to another. */
export function pathBetween(from: Place, to: Place, ctx: AccessContext): Path {
  const m = model(ctx);
  const src = resolve(m, from);
  const dest = resolve(m, to);

  if (from.kind === 'device' && !src.network) {
    return blank('unknown', 'Can’t tell', 'none', [{ text: `${src.label} is not connected, so netui cannot tell which network it is on.` }]);
  }
  if (to.kind === 'device' && !dest.ip) {
    return blank('unknown', 'Can’t tell', 'none', [{ text: `${dest.label} has no address right now.` }]);
  }
  if (from.kind === 'device' && src.client?.block?.enabled) {
    return blank('none', 'Blocked', 'rule', [{ text: `${src.label} is blocked from the network (Blocked Devices).`, section: src.client.block.section, tab: 'rules' }]);
  }
  if (src.network && src.network === dest.network) {
    const apart = src.client && dest.client ? keptApart(m, src.client, dest.client) : undefined;
    if (apart) return blank('none', 'Kept apart', 'same', [{ text: `Both are on ${networkLabel(src.network)}. ${apart}` }]);
    return blank('same', 'Same network', 'same', [
      { text: `Both are on ${networkLabel(src.network)}. Devices on one network reach each other directly; the firewall is not involved.` },
    ]);
  }

  let p: Path;
  if (from.kind === 'internet') {
    if (to.kind === 'router') {
      const w = best(m.uplinks.map((z) => ({ zone: z, p: fromWalk(walk(m, src, z, dest, undefined), src, dest) })));
      p = w?.p ?? blank('none', 'Blocked', 'none');
      const rf = m.routerForwards;
      if (rf.length) {
        p = {
          ...p,
          level: p.level === 'all' ? 'all' : 'some',
          forwards: rf,
          openings: [...p.openings, ...rf.map((f) => ({ proto: f.proto, ports: f.external }))],
          why: [...rf.map((f) => ({ text: `Port forward "${f.name}" sends port ${f.external} to the router itself.`, section: f.section, tab: 'forwards' as const })), ...p.why],
        };
        if (p.level === 'some') p.label = openingsLabel(p.openings);
      }
      p.risky = p.level === 'none' ? [] : riskyOf(p.openings, p.forwards);
      p.portCount = p.level === 'all' ? Infinity : portCount(p.openings);
    } else {
      p = internetIn(m, src, dest);
    }
  } else if (to.kind === 'internet') {
    const w = best(m.uplinks.map((z) => ({ zone: z, p: fromWalk(walk(m, src, src.zones[0], dest, z), src, dest) })));
    p = w?.p ?? blank('none', 'Blocked', 'none', [{ text: 'This router has no internet zone.' }]);
    if (w && w.zone.name !== 'wan' && w.p.level !== 'none' && m.uplinks.length > 1) {
      p.why = [{ text: `Through ${networkLabel(w.zone.networks[0] ?? w.zone.name)}.` }, ...p.why];
    }
  } else if (to.kind === 'router') {
    p = fromWalk(walk(m, src, src.zones[0], dest, undefined), src, dest);
  } else {
    p = fromWalk(walk(m, src, src.zones[0], dest, dest.zones[0]), src, dest);
  }
  if (m.unread.length && p.level !== 'same') p = { ...p, unsure: [...p.unsure, ...m.unread] };
  return p;
}

// ---------------------------------------------------------------------------
// Views: one device or one network, everything in and out

export interface Row {
  place: Place;
  title: string;
  /** "9 devices", "Same network", ... */
  sub?: string;
  path: Path;
  /** The focus's own network: devices next to it, not a network of its own. */
  peers?: boolean;
}

export interface FocusView {
  place: Place;
  title: string;
  network?: string;
  /** Reaching the focus. */
  incoming: Row[];
  /** What the focus reaches. */
  outgoing: Row[];
  summary: Summary;
}

export interface Summary {
  /** One sentence. */
  title: string;
  detail: string;
  facts: { tone: 'warn' | 'neutral' | 'ok'; text: string }[];
}

function devicesOn(ctx: AccessContext, network: string): Client[] {
  return ctx.clients.filter((c) => c.network === network);
}

function countText(n: number): string {
  return `${n} device${n === 1 ? '' : 's'}`;
}

function networkRow(ctx: AccessContext, network: string, path: Path): Row {
  return { place: net(network), title: networkLabel(network), sub: countText(devicesOn(ctx, network).length), path };
}

export function focusView(place: Place, ctx: AccessContext): FocusView {
  const m = model(ctx);
  const self = resolve(m, place);
  const nets = localNetworks(ctx);
  const others = nets.filter((n) => n !== self.network);
  const incoming: Row[] = [];
  const outgoing: Row[] = [];

  if (place.kind === 'device' || place.kind === 'network') {
    // Devices on the same network as the focus: past the firewall, both ways.
    const peers = self.network ? devicesOn(ctx, self.network).filter((c) => place.kind !== 'device' || c.mac !== place.mac) : [];
    const peerRow = (): Row | undefined => {
      if (!self.network || !peers.length) return undefined;
      const name = networkLabel(self.network);
      const first = displayName(peers[0]!);
      const why: Why[] = [{ text: `Devices on ${name} talk to each other directly, without the firewall.` }];
      let path: Path;
      if (place.kind === 'device' && self.client) {
        const apart = peers.map((p) => ({ p, why: keptApart(m, self.client!, p) })).filter((x) => x.why);
        if (!apart.length) path = blank('same', 'Not filtered', 'same', why);
        else {
          const reach = peers.length - apart.length;
          const who = apart.length === 1 ? displayName(apart[0]!.p) : reach ? `${apart.length} of them` : `the other ${apart.length}`;
          why.push({ text: `${apart[0]!.why} ${self.label} and ${who} can't reach each other${reach ? `; the other ${reach} can` : ''}.` });
          path = reach
            ? blank('some', `${reach} of ${peers.length} devices`, 'same', why)
            : blank('none', 'Kept apart', 'same', why);
        }
      } else {
        const note = isolationNote(m, self.network);
        path = note ? blank('some', 'Partly', 'same', [...why, { text: note }]) : blank('same', 'Not filtered', 'same', why);
      }
      path.why.push({ text: 'To keep a device apart from the others, give it a network of its own.' });
      return {
        place: net(self.network),
        title: place.kind === 'device' ? `Other ${name} devices` : 'Each other',
        sub:
          place.kind === 'device'
            ? peers.length === 1
              ? first
              : `${first} and ${peers.length - 1} other${peers.length === 2 ? '' : 's'}`
            : `${countText(peers.length)} on ${name}`,
        path,
        peers: true,
      };
    };
    incoming.push({ place: INTERNET, title: 'Internet', sub: 'Anyone', path: pathBetween(INTERNET, place, ctx) });
    const inPeer = place.kind === 'device' ? peerRow() : undefined;
    if (inPeer) incoming.push(inPeer);
    for (const n of others) incoming.push(networkRow(ctx, n, pathBetween(net(n), place, ctx)));
    outgoing.push({ place: INTERNET, title: 'Internet', path: pathBetween(place, INTERNET, ctx) });
    outgoing.push({ place: THE_ROUTER, title: 'This router', path: pathBetween(place, THE_ROUTER, ctx) });
    const outPeer = peerRow();
    if (outPeer) outgoing.push(outPeer);
    for (const n of others) outgoing.push(networkRow(ctx, n, pathBetween(place, net(n), ctx)));
  }

  const title =
    place.kind === 'device' ? self.label : place.kind === 'network' ? networkLabel(place.network) : place.kind === 'router' ? 'This router' : 'Internet';
  return { place, title, network: self.network, incoming, outgoing, summary: summarize(place, self, incoming, outgoing) };
}

function summarize(place: Place, self: End, incoming: Row[], outgoing: Row[]): Summary {
  const inet = incoming.find((r) => r.place.kind === 'internet')?.path;
  const facts: Summary['facts'] = [];
  let first: string;
  if (!inet || inet.level === 'none') first = 'Closed to the internet';
  else if (inet.level === 'all') first = 'Open to the internet on every port';
  else if (inet.level === 'unknown') first = 'Internet access not checked';
  else {
    const n = inet.portCount ?? 0;
    first = `Open to the internet on ${Number.isFinite(n) ? `${n} port${n === 1 ? '' : 's'}` : 'every port'}`;
  }
  if (inet && (inet.level === 'some' || inet.level === 'all')) facts.push({ tone: 'warn', text: inet.level === 'all' ? 'Open to the internet · every port' : `Open to the internet · ${inet.label}` });
  for (const r of inet?.risky ?? []) facts.push({ tone: 'warn', text: `${r} open to anyone` });

  const locals = outgoing.filter((r) => r.place.kind === 'network' && !r.peers);
  const reach = locals.filter((r) => r.path.level === 'all' || r.path.level === 'some');
  const unknown = [...incoming, ...outgoing].filter((r) => r.path.level === 'unknown' || r.path.unsure.length);
  let second: string;
  if (!locals.length) second = 'the only network';
  else if (!reach.length) second = locals.length === 1 ? `can’t reach ${locals[0]!.title}` : 'can’t reach your other networks';
  else if (reach.length === locals.length) second = locals.length === 1 ? `reaches ${locals[0]!.title}` : 'reaches all your other networks';
  else second = `reaches ${reach.length} of ${locals.length} other networks`;
  if (locals.length && !reach.length) facts.push({ tone: 'neutral', text: `Can’t reach ${locals.length === 1 ? locals[0]!.title : `${locals.length} networks`}` });
  const router = outgoing.find((r) => r.place.kind === 'router')?.path;
  if (router) facts.push({ tone: 'neutral', text: router.level === 'all' ? 'Router: everything, settings included' : router.level === 'none' ? 'Router: nothing' : `Router: ${router.label}` });
  if (unknown.length) {
    const n = new Set(unknown.flatMap((r) => (r.path.level === 'unknown' ? [placeKey(r.place) + r.title] : []))).size;
    if (n) facts.push({ tone: 'neutral', text: `${n} path${n === 1 ? '' : 's'} not checked` });
  }

  const who = place.kind === 'device' ? 'It' : 'Its devices';
  const reachers = incoming.filter((r) => r.place.kind === 'network' && !r.peers && r.path.level !== 'none' && r.path.level !== 'unknown');
  const detail = [
    reachers.length ? `${joinNames(reachers.map((r) => r.title))} can reach ${place.kind === 'device' ? 'it' : 'them'}.` : 'None of your other networks can reach it.',
    locals.length && !reach.length
      ? `${who} cannot start connections to your other networks, so if one were ever taken over, the rest stay out of its reach.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  void self;
  return { title: locals.length ? `${first}, ${second}` : first, detail, facts };
}

function joinNames(xs: string[]): string {
  return xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}

// ---------------------------------------------------------------------------
// The grid: every network against every other

export interface GridAxis {
  key: string;
  place: Place;
  label: string;
  /** Networks folded into this one because their row and column read the same. */
  members?: string[];
}

export interface Grid {
  rows: GridAxis[];
  cols: GridAxis[];
  cell(row: GridAxis, col: GridAxis): Path;
  /** How many networks were folded away. */
  folded: number;
}

const cellSig = (p: Path) => `${p.level}|${p.label}`;

/**
 * Rows: local networks, then the internet. Columns: the internet, this
 * router, local networks. With more than `foldAbove` networks, networks
 * whose row and column read the same in every cell, and the same between
 * each other, fold into one entry (unless listed in `unfold`).
 */
export function accessGrid(ctx: AccessContext, opts: { foldAbove?: number; unfold?: string[] } = {}): Grid {
  const nets = localNetworks(ctx);
  const cache = new Map<string, Path>();
  const path = (a: Place, b: Place) => {
    const k = `${placeKey(a)}>${placeKey(b)}`;
    let p = cache.get(k);
    if (!p) cache.set(k, (p = pathBetween(a, b, ctx)));
    return p;
  };

  let groups: string[][] = nets.map((n) => [n]);
  const foldAbove = opts.foldAbove ?? 8;
  if (nets.length > foldAbove) {
    const others = (n: string) => [INTERNET, THE_ROUTER, ...nets.map(net)].filter((p) => !(p.kind === 'network' && p.network === n));
    const sig = (n: string, skip: Set<string>) =>
      others(n)
        .filter((p) => p.kind !== 'network' || !skip.has(p.network))
        .map((p) => `${cellSig(path(net(n), p))}/${p.kind === 'router' ? '' : cellSig(path(p, net(n)))}`)
        .join(';');
    groups = [];
    const used = new Set<string>();
    for (const n of nets) {
      if (used.has(n)) continue;
      const group = [n];
      used.add(n);
      if (!opts.unfold?.includes(n)) {
        for (const o of nets) {
          if (used.has(o) || opts.unfold?.includes(o)) continue;
          const skip = new Set([...group, o]);
          if (sig(n, skip) !== sig(o, skip)) continue;
          // Within the group, every pair must read the same both ways.
          const inner = cellSig(path(net(n), net(o)));
          if (group.some((g) => cellSig(path(net(g), net(o))) !== inner || cellSig(path(net(o), net(g))) !== inner)) continue;
          group.push(o);
          used.add(o);
        }
      }
      groups.push(group);
    }
  }

  const axis = (g: string[]): GridAxis => ({
    key: `network:${g[0]}`,
    place: net(g[0]!),
    label: networkLabel(g[0]!),
    members: g.length > 1 ? g : undefined,
  });
  const locals = groups.map(axis);
  const inet: GridAxis = { key: 'internet', place: INTERNET, label: 'Internet' };
  const router: GridAxis = { key: 'router', place: THE_ROUTER, label: 'This router' };
  return {
    rows: [...locals, inet],
    cols: [inet, router, ...locals],
    folded: nets.length - groups.length,
    cell(row, col) {
      if (row.key === col.key) {
        if (row.place.kind === 'internet') return blank('same', '—', 'same');
        if (row.members) {
          const inner = path(net(row.members[0]!), net(row.members[1]!));
          return { ...inner, label: inner.level === 'none' ? 'Kept apart' : inner.label };
        }
        const note = row.place.kind === 'network' ? isolationNote(model(ctx), row.place.network) : undefined;
        return note ? blank('same', 'WiFi kept apart', 'same', [{ text: note }]) : blank('same', 'Same network', 'same');
      }
      return path(row.place, col.place);
    },
  };
}

// ---------------------------------------------------------------------------
// What a network is for, and whether the firewall agrees

export type Purpose = 'trusted' | 'servers' | 'guests' | 'smart' | 'cameras';

export const PURPOSES: { value: Purpose; label: string; hint: string }[] = [
  { value: 'trusted', label: 'Trusted', hint: 'Reaches everything, router settings included' },
  { value: 'servers', label: 'Isolated servers', hint: 'Reachable from trusted networks and chosen internet ports; can’t reach them' },
  { value: 'guests', label: 'Guests', hint: 'Internet only' },
  { value: 'smart', label: 'Smart home', hint: 'Trusted networks can control them; they can’t reach back' },
  { value: 'cameras', label: 'Cameras', hint: 'No internet; trusted networks can watch them' },
];

/** A best guess from the network's name and zone, until someone picks one. */
export function guessPurpose(network: string, ctx: AccessContext): Purpose | undefined {
  const m = model(ctx);
  const z = zoneOf(m, network);
  if (/guest/i.test(network)) return 'guests';
  if (/cam/i.test(network)) return 'cameras';
  if (/iot|smart/i.test(network)) return 'smart';
  if (/dmz|serv|srv/i.test(network)) return 'servers';
  if (z && (z.name === 'lan' || (str(m.ctx.fw[z.section]?.input) ?? '').toUpperCase() === 'ACCEPT')) return 'trusted';
  return undefined;
}

/** Networks with the trusted purpose, by the guesses (or the given choices). */
function trustedNetworks(ctx: AccessContext, purposes: Record<string, Purpose | undefined>): string[] {
  return localNetworks(ctx).filter((n) => (purposes[n] ?? guessPurpose(n, ctx)) === 'trusted');
}

export interface Check {
  id: string;
  status: 'ok' | 'warn' | 'info';
  title: string;
  detail: string;
  /** "Should be X, is Y". */
  expected?: { should: string; is: string };
  fix?: { label: string; ops: UciOp[]; disruptive?: boolean };
  /** Where to change it when there is no one-click fix. */
  tab?: Why['tab'];
}

const NOT_REACHABLE: Level[] = ['none'];

function blockFix(p: Path, fw: UciConfig, label: string): Check['fix'] | undefined {
  // Within one zone, the zone's forward policy keeps both directions apart.
  if (p.decided !== 'policy' || !p.cell || p.cell.locked || p.cell.via === 'zone-forward') return undefined;
  const ops = cellOps(p.cell, 'block', fw);
  return ops.length ? { label, ops, disruptive: true } : undefined;
}

function allowFix(p: Path, fw: UciConfig, label: string): Check['fix'] | undefined {
  if (p.decided !== 'policy' || !p.cell || p.cell.locked) return undefined;
  const ops = cellOps(p.cell, 'allow', fw);
  return ops.length ? { label, ops } : undefined;
}

/** Why a path could not be fixed in one click. */
function noFixText(p: Path, from: string, to: string): string {
  if (p.decided === 'rule') {
    const r = p.why.find((w) => w.tab === 'rules');
    return r ? `${r.text} Change it under Traffic Rules.` : 'A traffic rule decides this.';
  }
  if (p.cell?.via === 'zone-forward') return `${from} and ${to} share a firewall zone. Give ${from} a zone of its own to keep them apart.`;
  if (p.cell?.locked) return p.cell.locked;
  return '';
}

export function isolationChecks(
  network: string,
  purpose: Purpose,
  ctx: AccessContext,
  opts: { purposes?: Record<string, Purpose | undefined> } = {},
): Check[] {
  const me = net(network);
  const name = networkLabel(network);
  const others = localNetworks(ctx).filter((n) => n !== network);
  const trusted = trustedNetworks(ctx, opts.purposes ?? {}).filter((n) => n !== network);
  const untrusted = others.filter((n) => !trusted.includes(n));
  const checks: Check[] = [];
  const fw = ctx.fw;

  const inet = pathBetween(INTERNET, me, ctx);
  const out = pathBetween(me, INTERNET, ctx);
  const router = pathBetween(me, THE_ROUTER, ctx);

  // Reaching other networks.
  const reachOut = (targets: string[], id: string, title: string) => {
    if (!targets.length) return;
    const paths = targets.map((n) => ({ n, p: pathBetween(me, net(n), ctx) }));
    const open = paths.filter((x) => x.p.level === 'all');
    const partly = paths.filter((x) => x.p.level === 'some');
    const unknown = paths.filter((x) => x.p.level === 'unknown');
    if (open.length) {
      const x = open[0]!;
      const fixes = open.map((o) => blockFix(o.p, fw, '')).filter((f): f is NonNullable<Check['fix']> => !!f);
      checks.push({
        id,
        status: 'warn',
        title: `${name} can start connections to ${joinNames(open.map((o) => networkLabel(o.n)))}`,
        detail:
          fixes.length === open.length
            ? `A device on ${name} that was taken over could reach everything there.`
            : `A device on ${name} that was taken over could reach everything there. ${noFixText(x.p, name, networkLabel(x.n))}`,
        expected: { should: 'Blocked', is: 'Everything' },
        fix:
          fixes.length === open.length
            ? { label: `Block ${name} → ${open.length === 1 ? networkLabel(x.n) : `${open.length} Networks`}`, ops: fixes.flatMap((f) => f.ops), disruptive: true }
            : undefined,
        tab: x.p.decided === 'rule' ? 'rules' : 'policies',
      });
    } else {
      const ex = partly.map((x) => `${networkLabel(x.n)}: ${x.p.label}`);
      checks.push({
        id,
        status: unknown.length ? 'info' : 'ok',
        title,
        detail: [
          ex.length ? `Blocked except what you allowed: ${ex.join('; ')}.` : `Blocked by ${name}'s firewall policy.`,
          unknown.length ? `Not checked for ${joinNames(unknown.map((u) => networkLabel(u.n)))}: it depends on rules netui can't read.` : '',
        ]
          .filter(Boolean)
          .join(' '),
        tab: ex.length ? 'rules' : undefined,
      });
    }
  };

  const routerCheck = () => {
    if (router.level === 'all') {
      checks.push({
        id: 'router',
        status: 'warn',
        title: `${name} can open this router's settings page and SSH`,
        detail: `${name} may use everything on the router. A device that was taken over could try to sign in to the router, and from there reach everything.`,
        expected: { should: 'DNS, DHCP', is: 'Everything' },
        fix: blockFix(router, fw, 'Allow Only DNS and DHCP'),
        tab: 'policies',
      });
      if (!checks.at(-1)!.fix) checks.at(-1)!.detail += ` ${noFixText(router, name, 'the router')}`;
    } else {
      checks.push({
        id: 'router',
        status: 'ok',
        title: `${name} can't open this router's settings`,
        detail: router.level === 'none' ? 'Nothing on the router is open to it, not even DNS.' : `It may use ${router.label} on the router, nothing else.`,
      });
    }
  };

  const inetInCheck = (allowForwards: boolean) => {
    if (inet.level === 'none') {
      checks.push({ id: 'inbound', status: 'ok', title: 'Nothing from the internet gets in', detail: 'No port forwards or rules open it to the internet.' });
      return;
    }
    if (inet.level === 'unknown') {
      checks.push({ id: 'inbound', status: 'info', title: 'From the internet: not checked', detail: inet.unsure.map((u) => u.text).join(' ') });
      return;
    }
    const risky = inet.risky.length ? ` ${joinNames(inet.risky)} ${inet.risky.length === 1 ? 'is' : 'are'} open to anyone; these are what scanners try first.` : '';
    if (inet.level === 'all') {
      checks.push({
        id: 'inbound',
        status: 'warn',
        title: 'The internet can reach every port',
        detail: `${inet.why[0]?.text ?? ''} Forward only the ports a service needs.`,
        expected: { should: allowForwards ? 'Forwarded ports' : 'Nothing', is: 'Everything' },
        tab: 'forwards',
      });
      return;
    }
    const devices = new Set(inet.forwards.map((f) => f.destIp)).size;
    checks.push({
      id: 'inbound',
      status: allowForwards && !inet.risky.length ? 'ok' : 'warn',
      title: allowForwards ? 'From the internet, only the ports you forwarded get in' : `The internet can reach ${name}`,
      detail: `${inet.label} to ${devices || 'some'} device${devices === 1 ? '' : 's'}.${risky}${allowForwards ? '' : ` A ${PURPOSES.find((p) => p.value === purpose)!.label.toLowerCase()} network should not be reachable from outside.`}`,
      expected: allowForwards ? undefined : { should: 'Nothing', is: inet.label },
      tab: 'forwards',
    });
  };

  switch (purpose) {
    case 'trusted':
      checks.push(
        out.level === 'all' || out.level === 'some'
          ? { id: 'internet', status: 'ok', title: `${name} reaches the internet`, detail: out.why[0]?.text ?? '' }
          : {
              id: 'internet',
              status: 'warn',
              title: `${name} can't reach the internet`,
              detail: out.why.map((w) => w.text).join(' '),
              fix: allowFix(out, fw, 'Allow Internet'),
              tab: 'policies',
            },
      );
      inetInCheck(true);
      break;
    case 'servers':
      reachOut(trusted, 'trusted', `${name} can't start connections to ${trusted.length ? joinNames(trusted.map(networkLabel)) : 'your trusted networks'}`);
      reachOut(untrusted, 'others', `${name} can't reach ${joinNames(untrusted.map(networkLabel))}`);
      routerCheck();
      inetInCheck(true);
      for (const t of trusted) {
        const p = pathBetween(net(t), me, ctx);
        checks.push(
          NOT_REACHABLE.includes(p.level)
            ? {
                id: `manage-${t}`,
                status: 'warn',
                title: `${networkLabel(t)} can't manage the servers`,
                detail: `Nothing on ${networkLabel(t)} can reach ${name}, so you can't open the servers' pages or SSH from there.`,
                fix: allowFix(p, fw, `Allow ${networkLabel(t)} → ${name}`),
                tab: 'policies',
              }
            : { id: `manage-${t}`, status: 'ok', title: `${networkLabel(t)} can manage the servers`, detail: `${networkLabel(t)} → ${name}: ${p.label}.` },
        );
      }
      break;
    case 'guests':
      reachOut(others, 'others', `${name} can't reach your other networks`);
      routerCheck();
      inetInCheck(false);
      checks.push(
        out.level === 'none'
          ? { id: 'internet', status: 'warn', title: `${name} can't reach the internet`, detail: out.why.map((w) => w.text).join(' '), fix: allowFix(out, fw, 'Allow Internet'), tab: 'policies' }
          : { id: 'internet', status: 'ok', title: `${name} reaches the internet`, detail: out.why[0]?.text ?? '' },
      );
      break;
    case 'smart':
      reachOut(trusted, 'trusted', `${name} can't start connections to ${trusted.length ? joinNames(trusted.map(networkLabel)) : 'your trusted networks'}`);
      reachOut(untrusted, 'others', `${name} can't reach ${joinNames(untrusted.map(networkLabel))}`);
      routerCheck();
      inetInCheck(false);
      for (const t of trusted) {
        const p = pathBetween(net(t), me, ctx);
        if (p.level === 'none') {
          checks.push({
            id: `manage-${t}`,
            status: 'info',
            title: `${networkLabel(t)} can't reach ${name}`,
            detail: `Phones and computers on ${networkLabel(t)} can't control the devices directly; apps that go through the internet still work.`,
            fix: allowFix(p, fw, `Allow ${networkLabel(t)} → ${name}`),
          });
        }
      }
      break;
    case 'cameras':
      checks.push(
        out.level === 'none'
          ? { id: 'internet', status: 'ok', title: `${name} can't reach the internet`, detail: 'The cameras cannot send anything out.' }
          : {
              id: 'internet',
              status: 'warn',
              title: `${name} can reach the internet`,
              detail: `Cameras that reach the internet can send video out. ${out.why[0]?.text ?? ''}`,
              expected: { should: 'Blocked', is: out.label },
              fix: blockFix(out, fw, 'Block Internet'),
              tab: 'policies',
            },
      );
      reachOut(others, 'others', `${name} can't reach your other networks`);
      routerCheck();
      inetInCheck(false);
      break;
  }

  // IPv6 and unread rules.
  const unsure = [...new Map([...inet.unsure, ...out.unsure, ...router.unsure].map((u) => [u.text, u])).values()];
  if (unsure.length) {
    checks.push({ id: 'unsure', status: 'info', title: 'Some rules were not checked', detail: unsure.map((u) => u.text).join(' ') });
  }
  if (purpose !== 'trusted') {
    checks.push({
      id: 'peers',
      status: 'info',
      title: isolationNote(model(ctx), network) ? `Devices on ${name} can partly reach each other` : `Devices on ${name} can reach each other`,
      detail: [
        'Devices on one network talk directly, past the firewall. Give a device its own network if it must be kept apart from the others.',
        isolationNote(model(ctx), network),
      ]
        .filter(Boolean)
        .join(' '),
    });
  }
  return checks;
}

// ---------------------------------------------------------------------------
// Port forwards to a place, grouped by service

export interface ForwardGroup {
  service: string;
  forwards: ForwardInfo[];
  ports: string;
  count: number;
  risky: boolean;
}

export function forwardGroups(forwards: ForwardInfo[]): ForwardGroup[] {
  const groups = new Map<string, ForwardInfo[]>();
  for (const f of forwards) {
    const first = f.external.split(/[\s,]+/)[0] ?? '';
    const s = serviceOf(f.external) ?? serviceOf(first.split(/[-:]/)[0] ?? '') ?? 'Other';
    groups.set(s, [...(groups.get(s) ?? []), f]);
  }
  return [...groups.entries()]
    .map(([service, fs]) => {
      const openings = fs.map((f) => ({ proto: f.proto, ports: f.external }));
      const specs = [...new Set(fs.map((f) => f.external))];
      return {
        service,
        forwards: fs,
        ports: specs.length > 4 ? `${specs.slice(0, 3).join(', ')}, …` : specs.join(', '),
        count: portCount(openings),
        risky: RISKY.has(service) && fs.some((f) => !f.srcIp),
      };
    })
    .sort((a, b) => (a.service === 'Other' ? 1 : b.service === 'Other' ? -1 : b.count - a.count));
}
