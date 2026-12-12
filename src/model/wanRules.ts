// Multi-WAN rule names and what they say (model/wanChoice.ts has the rest:
// changing a device's connection). Apart so the eager screens stay small.

import type { UciConfig } from '../api/types';
import { sectionsOfType, str, type UciOp } from '../api/uci';

export type WanChoice = 'auto' | 'wan1' | 'wan1_only' | 'wan2' | 'wan2_only';

export const WAN_CHOICES: Record<WanChoice, { label: string; hint: string; policy?: string }> = {
  auto: { label: 'Automatic', hint: 'Follows the multi-WAN mode (failover or load balancing).' },
  wan1: { label: 'WAN1', hint: 'Uses WAN1; moves to WAN2 while WAN1 is down.', policy: 'wan_wanb' },
  wan1_only: { label: 'WAN1 only', hint: 'Uses WAN1 only: no internet while WAN1 is down.', policy: 'wan_only' },
  wan2: { label: 'WAN2', hint: 'Uses WAN2; moves to WAN1 while WAN2 is down.', policy: 'wanb_wan' },
  wan2_only: { label: 'WAN2 only', hint: 'Uses WAN2 only: no internet while WAN2 is down.', policy: 'wanb_only' },
};

const hex = (mac: string) => mac.toLowerCase().replace(/[^0-9a-f]/g, '');

const PREFIX = 'dev';

export const ruleName = (mac: string) => PREFIX + hex(mac);

export const isDeviceRule = (name: string) => /^dev[0-9a-f]{12}$/.test(name);

const macOfRule = (name: string) => name.slice(PREFIX.length);

/**
 * Tailscale's bypass rules: traffic to tailnet addresses uses the normal
 * routing (Tailscale's own table), not a WAN. First of all rules.
 */
export const TAILNET_RULES = { v4: 'netui_tailnet4', v6: 'netui_tailnet6' };

export const isTailnetRule = (name: string) => name === TAILNET_RULES.v4 || name === TAILNET_RULES.v6;

const V6_PREFIX = 'netui_dev6_';

/** The firewall rule that keeps a device sent to WAN2 off IPv6 to the internet. */
export const v6RuleName = (mac: string) => V6_PREFIX + hex(mac);

/** Rules that keep devices off IPv6 for their WAN (removed with WAN2). */
export function v6RuleSections(fw: UciConfig): string[] {
  return sectionsOfType(fw, 'rule')
    .map((r) => r['.name'])
    .filter((n) => n.startsWith(V6_PREFIX));
}

export interface DeviceWan {
  choice: WanChoice;
  /** The address the rule matches. */
  ip?: string;
}

export function readWanChoice(mwan3: UciConfig, mac: string): DeviceWan {
  const r = mwan3[ruleName(mac)];
  if (!r) return { choice: 'auto' };
  const policy = str(r.use_policy);
  const choice = (Object.keys(WAN_CHOICES) as WanChoice[]).find((k) => WAN_CHOICES[k].policy === policy) ?? 'auto';
  return { choice, ip: str(r.src_ip) };
}

/** Devices with a WAN of their own: rule name -> choice and address. */
export function assignedDevices(mwan3: UciConfig): { section: string; mac: string; choice: WanChoice; ip?: string }[] {
  const seen = new Set<string>();
  return sectionsOfType(mwan3, 'rule')
    .filter((r) => isDeviceRule(r['.name']))
    .flatMap((r) => {
      const h = macOfRule(r['.name']);
      if (seen.has(h)) return [];
      seen.add(h);
      const mac = h.match(/../g)?.join(':') ?? h;
      return [{ section: r['.name'], mac, ...readWanChoice(mwan3, mac) }];
    });
}

/**
 * Ops that add the tailnet rules where they are missing, ahead of every other
 * rule (those move behind, keeping their order).
 */
export function tailnetRuleOps(mwan3: UciConfig): UciOp[] {
  const add: UciOp[] = [];
  const rule = (name: string, family: string, dest_ip: string) => {
    if (!mwan3[name]) add.push({ op: 'add', config: 'mwan3', type: 'rule', name, values: { family, dest_ip, proto: 'all', use_policy: 'default' } });
  };
  rule(TAILNET_RULES.v4, 'ipv4', '100.64.0.0/10');
  rule(TAILNET_RULES.v6, 'ipv6', 'fd7a:115c:a1e0::/48');
  return add.length ? [...add, ...keepRulesFirst(mwan3, isTailnetRule, true)] : [];
}

/**
 * Delete-and-add ops that put every rule not `ours` behind ours, keeping their
 * order and values. `adding`: a rule of ours was just added at the end.
 */
export function keepRulesFirst(mwan3: UciConfig, ours: (name: string) => boolean, adding: boolean): UciOp[] {
  const rules = sectionsOfType(mwan3, 'rule');
  const lastOurs = rules.reduce((n, r, i) => (ours(r['.name']) ? i : n), -1);
  const firstOther = rules.findIndex((r) => !ours(r['.name']));
  if (firstOther < 0 || (!adding && firstOther > lastOurs)) return [];
  const ops: UciOp[] = [];
  for (const r of rules.slice(firstOther)) {
    if (ours(r['.name'])) continue;
    const values = Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('.'))) as Record<string, string | string[]>;
    ops.push({ op: 'delete', config: 'mwan3', section: r['.name'] });
    ops.push({ op: 'add', config: 'mwan3', type: 'rule', name: r['.name'], values });
  }
  return ops;
}
