// Editing multi-WAN: the editor's draft, its checks and the ops that write it
// (model/multiwan.ts reads it). Loaded with the editor.

import type { UciConfig } from '../api/types';
import { diffSection, list, str, type UciOp } from '../api/uci';
import { isIPv4, inSubnet } from '../lib/ip';
import { currentPlan, switchOps, vlanOf, type Switch } from './ports';
import { SQM_WAN2 } from './sqm';
import { tailnetRuleOps } from './wanRules';
import { FLUSH_CONNTRACK, MMX_MASK, ipv6RuleOps, POLICY, RULES, STA, STA_DEVICE, USB_DEVICE, WAN1, WAN2, wanZone, type MultiWan, type MultiWanMode, type StaSecurity, type Wan2Source } from './multiwan';

export interface MultiWanDraft {
  source: Wan2Source;
  port: string;
  radio: string;
  ssid: string;
  security: StaSecurity;
  key: string;
  proto: 'dhcp' | 'static';
  address: string;
  prefix: string;
  gateway: string;
  /** Comma or space separated; static only. */
  dns: string;
  mode: MultiWanMode;
  /** Repeater with failover only: idle while WAN1 works. */
  standby: boolean;
}

export function multiWanDraft(m: MultiWan, ports: string[], radios: string[] = []): MultiWanDraft {
  return {
    source: m.enabled ? m.source : 'port',
    port: m.port ?? ports[ports.length - 1] ?? '',
    radio: m.radio ?? radios[0] ?? '',
    ssid: m.ssid ?? '',
    security: m.security,
    key: m.key ?? '',
    proto: m.proto,
    address: m.address ?? '',
    prefix: String(m.prefix ?? 24),
    gateway: m.gateway ?? '',
    dns: m.dns.join(', '),
    mode: m.mode === 'balance' ? 'balance' : 'failover',
    standby: m.standby,
  };
}

const splitList = (v: string) => v.split(/[\s,]+/).filter(Boolean);

export function validateMultiWan(d: MultiWanDraft): Partial<Record<keyof MultiWanDraft, string>> {
  const e: Partial<Record<keyof MultiWanDraft, string>> = {};
  if (d.source === 'port' && !d.port) e.port = 'Choose a port for the second connection.';
  if (d.source === 'wifi') {
    if (!d.radio) e.radio = 'Choose a radio.';
    const bytes = new TextEncoder().encode(d.ssid).length;
    if (bytes < 1 || bytes > 32) e.ssid = 'A network name of 1 to 32 bytes.';
    if (needsKey(d.security) && !/^([\x20-\x7e]{8,63}|[0-9a-fA-F]{64})$/.test(d.key))
      e.key = 'A password of 8 to 63 characters.';
  }
  if (d.proto === 'static') {
    const prefix = Number(d.prefix);
    if (!isIPv4(d.address)) e.address = 'Enter an IPv4 address.';
    if (!/^\d{1,2}$/.test(d.prefix) || prefix < 1 || prefix > 32) e.prefix = 'A prefix length from 1 to 32.';
    if (!isIPv4(d.gateway)) e.gateway = 'Enter the gateway’s IPv4 address.';
    else if (!e.address && !e.prefix && !inSubnet(d.gateway, d.address, prefix)) e.gateway = 'Not in this connection’s subnet.';
    const bad = splitList(d.dns).find((x) => !isIPv4(x));
    if (bad) e.dns = `${bad} is not an IPv4 address.`;
    else if (splitList(d.dns).length === 0) e.dns = 'Enter at least one DNS server.';
  }
  return e;
}

export const needsKey = (s: StaSecurity) => s === 'psk2' || s === 'sae' || s === 'sae-mixed';

/**
 * The client setting for a network found in a scan (rf.ts scanSecurity()).
 * WPA2/WPA3 networks get sae-mixed, so the link uses WPA3 when it can.
 */
export function staSecurityFor(security: string): StaSecurity | undefined {
  if (security === 'Open') return 'none';
  if (security === 'OWE') return 'owe';
  if (security === 'WPA3') return 'sae';
  if (security === 'WPA2/WPA3' || security === 'WPA3/WPA2') return 'sae-mixed';
  if (security === 'WPA2' || security === 'WPA/WPA2') return 'psk2';
  return undefined; // WEP, WPA1 only, Enterprise: not offered
}

/**
 * Set up or change WAN2. The port leaves the LAN bridge (and its VLANs), each
 * WAN gets its own route metric (mwan3 needs them distinct), WAN2 joins the
 * wan firewall zone, and mwan3 enables it with the chosen policy.
 */
export function multiWanOps(
  d: MultiWanDraft,
  ctx: { network: UciConfig; firewall: UciConfig; mwan3: UciConfig; sw: Switch; wireless?: UciConfig; sqm?: UciConfig },
): UciOp[] {
  const { network, firewall, mwan3, sw, wireless, sqm } = ctx;
  const ops: UciOp[] = [];
  const before = str(network[WAN2]?.device);
  const port = d.source === 'port' ? d.port : '';

  // Ports: the new one leaves the bridge; a previous WAN2 port goes back to the LAN.
  // (A port already used as WAN2 is not in the plan: it is a WAN port now.)
  const physical = (p: string | undefined) => !!p && sw.ports.some((x) => x.name === p);
  const plan = currentPlan(sw);
  if (physical(port)) plan.profiles[port] = { tagged: [] };
  if (before !== port && physical(before)) plan.profiles[before!] = { native: vlanOf(sw, 'lan')?.vid ?? 1, tagged: [] };
  ops.push(...switchOps(sw, plan, network));

  const wanMetric = Number(str(network[WAN1]?.metric) ?? '') || 10;
  if (!str(network[WAN1]?.metric)) ops.push({ op: 'set', config: 'network', section: WAN1, values: { metric: String(wanMetric) } });
  const values = {
    proto: d.proto,
    device: d.source === 'port' ? d.port : d.source === 'usb' ? USB_DEVICE : '',
    metric: String(wanMetric + 10),
    ipaddr: d.proto === 'static' ? `${d.address}/${d.prefix}` : '',
    netmask: '',
    gateway: d.proto === 'static' ? d.gateway : '',
    dns: d.proto === 'static' ? splitList(d.dns) : [],
  };
  if (network[WAN2]) ops.push(...diffSection('network', WAN2, network[WAN2], values));
  else
    ops.push({
      op: 'add',
      config: 'network',
      type: 'interface',
      name: WAN2,
      values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '' && !(Array.isArray(v) && v.length === 0))),
    });

  ops.push(...staOps(d, wireless));

  // WAN2's own Smart Queues limits follow it to its new device: left on the
  // old port, they would shape a port that is back on the LAN.
  const queue = sqm?.[SQM_WAN2];
  if (queue) {
    const device = d.source === 'wifi' ? STA_DEVICE : values.device;
    if (device && str(queue.interface) !== device) ops.push({ op: 'set', config: 'sqm', section: SQM_WAN2, values: { interface: device } });
  }

  const zone = wanZone(firewall);
  if (zone && !list(zone.network).includes(WAN2)) {
    ops.push({ op: 'set', config: 'firewall', section: zone['.name'], values: { network: [...list(zone.network), WAN2] } });
  }

  // mwan3 flushes the whole connection table, not just that WAN's. WAN1
  // going away should move everything to WAN2; WAN2 going away in failover
  // (a backup dropping, a repeater going idle) should not cut WAN1's
  // connections. Load balancing spreads connections over both, so there
  // WAN2 flushes too.
  ops.push(
    ...diffSection('mwan3', WAN2, mwan3[WAN2], { enabled: '1', flush_conntrack: d.mode === 'balance' ? FLUSH_CONNTRACK : [] }),
  );
  if (mwan3[WAN1]) ops.push(...diffSection('mwan3', WAN1, mwan3[WAN1], { flush_conntrack: FLUSH_CONNTRACK }));
  // Traffic to tailnet addresses (Tailscale) keeps the normal routing, which
  // holds Tailscale's own table, instead of going out a WAN. First: moving the
  // other rules behind them re-adds them with their current values.
  ops.push(
    ...(mwan3.globals
      ? diffSection('mwan3', 'globals', mwan3.globals, { mmx_mask: MMX_MASK })
      : [{ op: 'add', config: 'mwan3', type: 'globals', name: 'globals', values: { mmx_mask: MMX_MASK } } as UciOp]),
  );
  ops.push(...tailnetRuleOps(mwan3));
  for (const r of RULES) if (mwan3[r]) ops.push(...diffSection('mwan3', r, mwan3[r], { use_policy: POLICY[d.mode] }));
  ops.push(...ipv6RuleOps(mwan3, POLICY[d.mode]));
  return ops;
}

/** Standby needs both: a repeater, used for failover. */
export const standbyOn = (d: Pick<MultiWanDraft, 'source' | 'mode' | 'standby'>) => d.source === 'wifi' && d.mode === 'failover' && d.standby;

/** The repeater's wifi-iface: added, changed, or removed when WAN2 uses another source. */
function staOps(d: MultiWanDraft, wireless: UciConfig | undefined): UciOp[] {
  const sta = wireless?.[STA];
  if (d.source !== 'wifi') return sta ? [{ op: 'delete', config: 'wireless', section: STA }] : [];
  const values = {
    device: d.radio,
    mode: 'sta',
    network: WAN2,
    // A fixed device name, so Smart Queues can shape it before it connects.
    ifname: STA_DEVICE,
    ssid: d.ssid,
    encryption: d.security,
    key: needsKey(d.security) ? d.key : '',
    // Standby idles it at runtime (iface hotplug script), never in the config:
    // `disabled` is unset either way (an earlier version set it).
    netui_standby: standbyOn(d) ? '1' : '',
    disabled: '',
  };
  if (sta) return diffSection('wireless', STA, sta, values);
  return [
    {
      op: 'add',
      config: 'wireless',
      type: 'wifi-iface',
      name: STA,
      values: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '')),
    },
  ];
}

/** Ports WAN2 can use: on the LAN bridge or unused, never the primary WAN's. */
export function wan2Ports(sw: Switch, current?: string): Switch['ports'] {
  return sw.ports.filter((p) => p.role !== 'wan' || p.name === current);
}
