// Sharing between networks, in plain terms: "Guests can cast to Living room
// TV". Each share is one fw4 rule from a network or device to a device or
// network, named netui_share_<verb>_<n> so netui can read it back as a
// sentence (fw4 warns about unknown options, not about section names).
//
// And the question people actually ask: "why can't X reach Y?", answered
// from the zone policies and the rules that name the pair.

import type { UciConfig, UciSection, UciValue } from '../api/types';
import { list, sectionsOfType, str, type UciOp } from '../api/uci';
import { inSubnet, isIPv4, parseCidr } from '../lib/ip';
import { clientSettings, clientSettingsOps, displayName, type Client } from './clients';
import { networkLabel, type Subnet } from './network';
import { policyMatrix, zoneList, zoneOfNetwork, type Zone } from './policy';

export type ShareVerb = 'cast' | 'print' | 'files' | 'all';

export interface VerbInfo {
  /** Completes "<who> can ... <what>". */
  phrase: string;
  /** For a list of what is allowed: "casting and streaming". */
  noun: string;
  hint: string;
  proto?: string;
  ports?: string[];
}

export const VERBS: Record<ShareVerb, VerbInfo> = {
  cast: {
    phrase: 'cast and stream to',
    noun: 'casting and streaming',
    hint: 'Streaming opens changing ports, so the device can be reached on any port from there.',
  },
  print: {
    phrase: 'print and scan on',
    noun: 'printing and scanning',
    hint: 'Printing and scanning ports only (web page, IPP, raw printing).',
    proto: 'tcp',
    ports: ['80', '443', '515', '631', '9100'],
  },
  files: {
    phrase: 'open shared folders on',
    noun: 'shared folders',
    hint: 'File sharing ports only.',
    proto: 'tcp',
    ports: ['139', '445', '548'],
  },
  all: {
    phrase: 'reach everything on',
    noun: 'everything',
    hint: 'Every port and protocol.',
    proto: 'all',
  },
};

export const VERB_ORDER: ShareVerb[] = ['cast', 'print', 'files', 'all'];

/** A side of a share or a reachability question. */
export type Party = { kind: 'network'; network: string } | { kind: 'device'; mac?: string; ip?: string };

export interface Share {
  section: string;
  name: string;
  verb: ShareVerb;
  enabled: boolean;
  src: Party;
  dest: Party;
}

export interface ShareContext {
  fw: UciConfig;
  dhcp?: UciConfig;
  subnets: Subnet[];
  clients: Client[];
}

const SECTION = /^netui_share_(cast|print|files|all)_\d+$/;

const cidr = (s: Subnet) => `${s.address}/${s.prefix}`;

/** The subnet a CIDR string names exactly, if any. */
function subnetByCidr(v: string, subnets: Subnet[]): Subnet | undefined {
  const c = parseCidr(v);
  return c ? subnets.find((s) => s.address === c.address && s.prefix === c.prefix) : undefined;
}

function partyOf(addr: string | undefined, mac: string | undefined, zone: Zone | undefined, subnets: Subnet[]): Party {
  if (mac) return { kind: 'device', mac: mac.toLowerCase() };
  if (addr) {
    const net = subnetByCidr(addr, subnets);
    if (net) return { kind: 'network', network: net.network };
    return { kind: 'device', ip: addr.split('/')[0] };
  }
  return { kind: 'network', network: zone?.networks[0] ?? '' };
}

/** netui's shares, in config order. */
export function sharesOf(fw: UciConfig, subnets: Subnet[]): Share[] {
  const zones = zoneList(fw);
  const zone = (n: string | undefined) => zones.find((z) => z.name === n);
  return sectionsOfType(fw, 'rule').flatMap((s) => {
    const m = SECTION.exec(s['.name']);
    if (!m) return [];
    return [
      {
        section: s['.name'],
        name: str(s.name) ?? s['.name'],
        verb: m[1] as ShareVerb,
        enabled: str(s.enabled) !== '0',
        src: partyOf(list(s.src_ip)[0], list(s.src_mac)[0], zone(str(s.src)), subnets),
        dest: partyOf(list(s.dest_ip)[0], undefined, zone(str(s.dest)), subnets),
      },
    ];
  });
}

// ---------------------------------------------------------------------------
// Resolving a party to what the firewall sees

interface Endpoint {
  label: string;
  /** Network id, when known. */
  network?: string;
  zone?: Zone;
  client?: Client;
  mac?: string;
  ip?: string;
  /** For a network: its subnet. */
  subnet?: Subnet;
}

function clientFor(p: Party, clients: Client[]): Client | undefined {
  if (p.kind !== 'device') return undefined;
  if (p.mac) return clients.find((c) => c.mac === p.mac);
  return clients.find((c) => c.reservation?.ip === p.ip) ?? clients.find((c) => c.ip === p.ip);
}

function resolve(p: Party, ctx: ShareContext): Endpoint {
  if (p.kind === 'network') {
    const subnet = ctx.subnets.find((s) => s.network === p.network);
    return { label: networkLabel(p.network), network: p.network, zone: zoneOfNetwork(ctx.fw, p.network), subnet };
  }
  const client = clientFor(p, ctx.clients);
  const ip = client?.reservation?.ip ?? client?.ip ?? p.ip;
  const network = client?.network ?? (ip ? ctx.subnets.find((s) => inSubnet(ip, s.address, s.prefix))?.network : undefined);
  return {
    label: client ? displayName(client) : (p.mac ?? p.ip ?? 'Unknown device'),
    network,
    zone: network ? zoneOfNetwork(ctx.fw, network) : undefined,
    client,
    mac: client?.mac ?? p.mac,
    ip,
  };
}

export function partyLabel(p: Party, ctx: ShareContext): string {
  return resolve(p, ctx).label;
}

// ---------------------------------------------------------------------------
// Adding and removing

export interface ShareDraft {
  verb: ShareVerb;
  src: Party;
  dest: Party;
}

export type SharePlan =
  | { ok: true; ops: UciOp[]; sentence: string; notes: string[] }
  | { ok: false; error: string };

function nextSection(fw: UciConfig, verb: ShareVerb): string {
  for (let n = 1; ; n++) if (!fw[`netui_share_${verb}_${n}`]) return `netui_share_${verb}_${n}`;
}

/** Whether a zone holds networks besides this one, so a rule needs its subnet. */
const shared = (z: Zone, network: string) => z.networks.some((n) => n !== network);

export function sentence(d: ShareDraft, ctx: ShareContext): string {
  return `${partyLabel(d.src, ctx)} can ${VERBS[d.verb].phrase} ${partyLabel(d.dest, ctx)}`;
}

export function planShare(d: ShareDraft, ctx: ShareContext): SharePlan {
  const src = resolve(d.src, ctx);
  const dest = resolve(d.dest, ctx);
  const info = VERBS[d.verb];
  const notes: string[] = [];
  const ops: UciOp[] = [];

  if (d.src.kind === 'device' && !src.network) return { ok: false, error: `${src.label} is not connected right now.` };
  if (d.dest.kind === 'device' && !dest.ip) return { ok: false, error: `${dest.label} has no address yet.` };
  if (!src.zone) return { ok: false, error: `${src.label} is not in any firewall zone.` };
  if (!dest.zone) return { ok: false, error: `${dest.label} is not in any firewall zone.` };
  if (src.zone.internet || dest.zone.internet) return { ok: false, error: 'Sharing is between local networks only.' };
  if (src.network === dest.network) {
    return {
      ok: false,
      error: `Both are on ${networkLabel(src.network!)}. Devices on the same network reach each other directly.`,
    };
  }

  const values: Record<string, UciValue> = { name: sentence(d, ctx), src: src.zone.name, dest: dest.zone.name, target: 'ACCEPT' };
  if (d.src.kind === 'device') {
    values.src_mac = [src.mac!.toUpperCase()];
    if (src.client?.randomMac) {
      notes.push(`${src.label} uses a private address that can change. If it stops working, share with its whole network instead.`);
    }
  } else if (shared(src.zone, src.network!) && src.subnet) {
    values.src_ip = [cidr(src.subnet)];
  }
  if (d.dest.kind === 'device') {
    values.dest_ip = [dest.ip!];
    const c = dest.client;
    if (c && !c.reservation?.ip && ctx.dhcp) {
      ops.push(...clientSettingsOps({ ...clientSettings(c), fixedIp: true, ip: dest.ip! }, c, ctx.dhcp));
      notes.push(`${dest.label} keeps the address ${dest.ip} from now on, so the rule keeps pointing at it.`);
    }
  } else if (shared(dest.zone, dest.network!) && dest.subnet) {
    values.dest_ip = [cidr(dest.subnet)];
  }
  if (info.proto) values.proto = info.proto;
  if (info.ports) values.dest_port = info.ports;
  if (d.verb === 'cast' || d.verb === 'print') {
    notes.push(
      `Devices on ${src.network ? networkLabel(src.network) : 'the other network'} may not find ${dest.label} on their own yet: discovery does not cross networks.`,
    );
  }

  ops.unshift({ op: 'add', config: 'firewall', type: 'rule', name: nextSection(ctx.fw, d.verb), values });
  return { ok: true, ops, sentence: values.name as string, notes };
}

export function removeShareOps(s: Share): UciOp[] {
  return [{ op: 'delete', config: 'firewall', section: s.section }];
}

// ---------------------------------------------------------------------------
// Can X reach Y?

export type Reach = 'yes' | 'some' | 'no' | 'unknown';

export interface ReachAnswer {
  reach: Reach;
  /** One plain sentence. */
  reason: string;
  /** Rules that decided or narrowed the answer. */
  rules: { section: string; name: string; share?: ShareVerb }[];
  /** A share would make a difference. */
  fixable: boolean;
}

/** Options that make a rule apply only sometimes, or to part of the traffic. */
const CONDITIONS = ['src_port', 'start_time', 'stop_time', 'start_date', 'stop_date', 'weekdays', 'monthdays', 'limit', 'ipset', 'extra', 'mark', 'helper', 'dscp', 'icmp_type'];

type Match = 'full' | 'partial' | 'none';

/** How an address condition covers an endpoint: every address, some, or none. */
function addrMatch(values: string[], e: Endpoint): Match {
  if (!values.length) return 'full';
  let some = false;
  for (const v of values) {
    const neg = v.startsWith('!');
    if (neg) return 'partial';
    const c = parseCidr(v) ?? (isIPv4(v) ? { address: v, prefix: 32 } : null);
    if (!c) return 'partial';
    if (e.subnet) {
      // A rule for the whole subnet (or wider) covers the network.
      if (c.prefix <= e.subnet.prefix && inSubnet(e.subnet.address, c.address, c.prefix)) return 'full';
      if (inSubnet(c.address, e.subnet.address, e.subnet.prefix)) some = true;
    } else if (e.ip && inSubnet(e.ip, c.address, c.prefix)) return 'full';
  }
  return some ? 'partial' : 'none';
}

function ruleMatch(r: UciSection, src: Endpoint, dest: Endpoint): Match {
  if (str(r.enabled) === '0') return 'none';
  const s = str(r.src);
  const d = str(r.dest);
  if (!s || !d) return 'none';
  if (s !== '*' && s !== src.zone?.name) return 'none';
  if (d !== '*' && d !== dest.zone?.name) return 'none';
  if (str(r.family) === 'ipv6') return 'none';
  const proto = list(r.proto).join(' ') || 'tcp udp';
  if (/^(icmp|igmp|esp|ah|gre)$/.test(proto)) return 'none';

  let m = 'full' as Match;
  const narrow = (x: Match) => {
    if (x === 'none') m = 'none';
    else if (x === 'partial' && m === 'full') m = 'partial';
  };
  const macs = list(r.src_mac).map((x) => x.toLowerCase());
  if (macs.length) narrow(src.mac ? (macs.includes(src.mac) ? 'full' : 'none') : 'partial');
  narrow(addrMatch(list(r.src_ip), src));
  narrow(addrMatch(list(r.dest_ip), dest));
  if (m === 'none') return m;
  if (r.dest_port || !/\btcp\b/.test(proto.replace('all', 'tcp udp')) || !/\budp\b/.test(proto.replace('all', 'tcp udp'))) narrow('partial');
  if (CONDITIONS.some((k) => r[k] !== undefined)) narrow('partial');
  return m;
}

const isAccept = (r: UciSection) => (str(r.target) ?? 'DROP').toUpperCase() === 'ACCEPT';

/** "casting and streaming", or the rule's name. */
function ruleLabel(r: UciSection): string {
  const m = SECTION.exec(r['.name']);
  return m ? VERBS[m[1] as ShareVerb].noun : (str(r.name) ?? r['.name']);
}

function joinAnd(xs: string[]): string {
  const u = [...new Set(xs)];
  return u.length <= 1 ? (u[0] ?? '') : `${u.slice(0, -1).join(', ')} and ${u.at(-1)}`;
}

export function canReach(from: Party, to: Party, ctx: ShareContext): ReachAnswer {
  const src = resolve(from, ctx);
  const dest = resolve(to, ctx);
  const none = { rules: [], fixable: false };
  const S = src.label;
  const D = dest.label;

  if (from.kind === 'device' && !src.network) return { reach: 'unknown', reason: `${S} is not connected right now.`, ...none };
  if (to.kind === 'device' && !dest.network) return { reach: 'unknown', reason: `${D} is not connected right now.`, ...none };
  if (src.client?.block?.enabled) {
    return { reach: 'no', reason: `${S} is blocked from the network (Blocked Devices).`, ...none };
  }
  if (src.network === dest.network) {
    return {
      reach: 'yes',
      reason: `Both are on ${networkLabel(src.network!)}. Devices on the same network reach each other directly; the firewall is not involved.`,
      ...none,
    };
  }
  if (!src.zone || !dest.zone) {
    const which = !src.zone ? S : D;
    return { reach: 'unknown', reason: `${which} is not in any firewall zone, so the firewall's defaults decide.`, ...none };
  }

  const srcNet = networkLabel(src.network!);
  const destNet = networkLabel(dest.network!);
  const partialAllow: UciSection[] = [];
  const partialBlock: UciSection[] = [];
  const used = (rs: UciSection[]) =>
    rs.map((r) => ({ section: r['.name'], name: str(r.name) ?? r['.name'], share: SECTION.exec(r['.name'])?.[1] as ShareVerb | undefined }));

  for (const r of sectionsOfType(ctx.fw, 'rule')) {
    const m = ruleMatch(r, src, dest);
    if (m === 'none') continue;
    if (m === 'partial') {
      (isAccept(r) ? partialAllow : partialBlock).push(r);
      continue;
    }
    // First rule that covers everything decides.
    if (isAccept(r)) {
      const share = SECTION.test(r['.name']);
      return {
        reach: partialBlock.length ? 'some' : 'yes',
        reason: partialBlock.length
          ? `${S} can reach ${D}, except what ${joinAnd(partialBlock.map(ruleLabel))} blocks.`
          : share
            ? `${S} can reach ${D}: shared for ${ruleLabel(r)}.`
            : `${S} can reach ${D}: the rule "${str(r.name) ?? r['.name']}" allows it.`,
        rules: used([...partialBlock, r]),
        fixable: false,
      };
    }
    return {
      reach: partialAllow.length ? 'some' : 'no',
      reason: partialAllow.length
        ? `${S} can reach ${D} only for ${joinAnd(partialAllow.map(ruleLabel))}; the rule "${str(r.name) ?? r['.name']}" blocks the rest.`
        : `${S} cannot reach ${D}: the rule "${str(r.name) ?? r['.name']}" blocks it.`,
      rules: used([...partialAllow, r]),
      fixable: false,
    };
  }

  const cell = policyMatrix(ctx.fw).cell(src.zone.name, dest.zone.name);
  if (cell.verdict === 'allow') {
    return partialBlock.length
      ? {
          reach: 'some',
          reason: `${srcNet} may reach ${destNet}, but ${joinAnd(partialBlock.map(ruleLabel))} blocks part of it.`,
          rules: used(partialBlock),
          fixable: false,
        }
      : {
          reach: 'yes',
          reason:
            src.zone === dest.zone
              ? `${S} can reach ${D}: ${srcNet} and ${destNet} share a firewall zone that lets its networks talk.`
              : `${S} can reach ${D}: devices on ${srcNet} are allowed to start connections to ${destNet}.`,
          rules: [],
          fixable: false,
        };
  }
  if (partialAllow.length) {
    return {
      reach: 'some',
      reason: `${S} can reach ${D} only for ${joinAnd(partialAllow.map(ruleLabel))}.`,
      rules: used(partialAllow),
      fixable: true,
    };
  }
  const internetOnly = zoneList(ctx.fw)
    .filter((z) => z.name !== src.zone!.name && !z.internet)
    .every((z) => policyMatrix(ctx.fw).cell(src.zone!.name, z.name).verdict === 'block');
  return {
    reach: 'no',
    reason: internetOnly
      ? `${S} cannot reach ${D}: devices on ${srcNet} may only use the internet.`
      : `${S} cannot reach ${D}: devices on ${srcNet} are not allowed to start connections to ${destNet}.`,
    rules: [],
    fixable: true,
  };
}
